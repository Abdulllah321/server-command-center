use std::fmt;
use std::sync::{Arc, Mutex};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use russh::client::Handle;
use russh::ChannelMsg;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::time::{timeout, Duration};
use zeroize::Zeroize;

use crate::error::{CommandError, CommandResult};
use crate::secrets::{keychain, redact::redact_secrets};
use crate::ssh::client::SshClientHandler;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SudoMode {
    Auto,
    Always,
    Off,
}

impl SudoMode {
    pub fn from_str(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "always" => Self::Always,
            "off" | "disabled" | "none" => Self::Off,
            _ => Self::Auto,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Always => "always",
            Self::Off => "off",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SudoPasswordSource {
    None,
    Dedicated,
    SshLoginFallback,
}

pub struct ResolvedSudo {
    pub ssh_username: String,
    pub mode: SudoMode,
    pub password: Option<String>,
    pub password_source: SudoPasswordSource,
}

impl ResolvedSudo {
    pub fn is_root_ssh(&self) -> bool {
        self.ssh_username.trim() == "root"
    }

    pub fn should_try_elevate(&self) -> bool {
        !self.is_root_ssh() && self.mode != SudoMode::Off
    }

    pub fn sanitize_text(&self, raw: &str) -> String {
        let mut cleaned = redact_secrets(raw);
        if let Some(ref pw) = self.password {
            if !pw.is_empty() {
                cleaned = cleaned.replace(pw.as_str(), "***REDACTED***");
            }
        }
        cleaned
    }
}

impl fmt::Debug for ResolvedSudo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResolvedSudo")
            .field("ssh_username", &self.ssh_username)
            .field("mode", &self.mode)
            .field("password_source", &self.password_source)
            .field("password", &self.password.as_ref().map(|_| "***REDACTED***"))
            .finish()
    }
}

impl Drop for ResolvedSudo {
    fn drop(&mut self) {
        self.ssh_username.zeroize();
        self.password.zeroize();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshExecOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_status: Option<u32>,
}

impl SshExecOutput {
    pub fn combined(&self) -> String {
        match (self.stdout.trim().is_empty(), self.stderr.trim().is_empty()) {
            (false, false) => format!("{}\n{}", self.stdout.trim(), self.stderr.trim()),
            (false, true) => self.stdout.trim().to_string(),
            (true, false) => self.stderr.trim().to_string(),
            (true, true) => String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SudoTestResult {
    pub can_elevate: bool,
    pub is_root: bool,
    pub method: String, // "root", "nopasswd", "password", "unavailable", "failed"
    pub sudo_mode: String,
    pub message: String,
}

pub fn sudo_keychain_ref(server_id: &str) -> String {
    format!("scc:sudo:{}", server_id.trim())
}

/// Resolves SSH user, sudo mode, and optional sudo password (strictly from OS keychain).
pub fn resolve_sudo_context(
    db: &Arc<Mutex<Connection>>,
    server_id: &str,
) -> CommandResult<ResolvedSudo> {
    let (username, mode_str, has_sudo_pw, cred_info) = {
        let conn = db.lock().map_err(|_| CommandError::Internal("Database lock poisoned".into()))?;
        let srv_row: (String, String, i64) = conn
            .query_row(
                "SELECT username, COALESCE(sudo_mode, 'auto'), COALESCE(has_sudo_password, 0) FROM servers WHERE id = ?1",
                [server_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|_| CommandError::NotFound(format!("Server {} not found", server_id)))?;

        let cred_info: Option<(String, String)> = conn
            .query_row(
                "SELECT auth_method, keychain_ref FROM credentials WHERE server_id = ?1 LIMIT 1",
                [server_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();

        (srv_row.0, srv_row.1, srv_row.2 != 0, cred_info)
    };

    let mode = SudoMode::from_str(&mode_str);
    if username.trim() == "root" || mode == SudoMode::Off {
        return Ok(ResolvedSudo {
            ssh_username: username,
            mode,
            password: None,
            password_source: SudoPasswordSource::None,
        });
    }

    if has_sudo_pw {
        if let Ok(pw) = keychain::read_secret(&sudo_keychain_ref(server_id)) {
            if !pw.is_empty() {
                return Ok(ResolvedSudo {
                    ssh_username: username,
                    mode,
                    password: Some(pw),
                    password_source: SudoPasswordSource::Dedicated,
                });
            }
        }
    }

    if let Some((auth_method, keychain_ref)) = cred_info {
        if auth_method == "password" {
            if let Ok(pw) = keychain::read_secret(&keychain_ref) {
                if !pw.is_empty() {
                    return Ok(ResolvedSudo {
                        ssh_username: username,
                        mode,
                        password: Some(pw),
                        password_source: SudoPasswordSource::SshLoginFallback,
                    });
                }
            }
        }
    }

    Ok(ResolvedSudo {
        ssh_username: username,
        mode,
        password: None,
        password_source: SudoPasswordSource::None,
    })
}

fn build_privileged_launcher(sudo: &ResolvedSudo, inner_script: &str) -> String {
    let script_b64 = B64.encode(inner_script.as_bytes());
    let mode_str = sudo.mode.as_str();
    let pw_source_str = match sudo.password_source {
        SudoPasswordSource::Dedicated => "explicit",
        SudoPasswordSource::SshLoginFallback => "ssh",
        SudoPasswordSource::None => "none",
    };
    let pw_b64 = sudo
        .password
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(|p| B64.encode(p.as_bytes()))
        .unwrap_or_default();

    format!(
        r#"export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
__SCC_MODE='{mode_str}'
__SCC_PW_SRC='{pw_source_str}'
__SCC_SCRIPT_B64='{script_b64}'
__SCC_PW_B64='{pw_b64}'

__scc_run_plain() {{
    printf '%s' "$__SCC_SCRIPT_B64" | base64 -d | bash -s
}}

if [ "$(id -u)" -eq 0 ] || [ "$__SCC_MODE" = "off" ]; then
    __scc_run_plain
    exit $?
fi

if command -v sudo >/dev/null 2>&1; then
    if sudo -n true 2>/dev/null; then
        printf '%s' "$__SCC_SCRIPT_B64" | base64 -d | sudo -n bash -s
        exit $?
    fi

    if [ -n "$__SCC_PW_B64" ]; then
        __SCC_PW=$(printf '%s' "$__SCC_PW_B64" | base64 -d)
        __SCC_PW_B64=""
        __SCC_SERR=$(printf '%s\n' "$__SCC_PW" | sudo -S -p '' -v 2>&1)
        __SCC_V_RC=$?
        if [ $__SCC_V_RC -eq 0 ]; then
            if sudo -n true 2>/dev/null; then
                unset __SCC_PW
                printf '%s' "$__SCC_SCRIPT_B64" | base64 -d | sudo -n bash -s
                exit $?
            fi
            __SCC_OLD_UMASK=$(umask)
            umask 077
            __SCC_TMPF=$(mktemp /tmp/.scc_priv_XXXXXX)
            umask "$__SCC_OLD_UMASK"
            trap 'rm -f "$__SCC_TMPF"' EXIT
            printf '%s' "$__SCC_SCRIPT_B64" | base64 -d > "$__SCC_TMPF"
            chmod 600 "$__SCC_TMPF"
            printf '%s\n' "$__SCC_PW" | sudo -S -p '' bash "$__SCC_TMPF"
            __SCC_RC=$?
            rm -f "$__SCC_TMPF"
            trap - EXIT
            unset __SCC_PW
            exit $__SCC_RC
        else
            unset __SCC_PW
            if [ "$__SCC_MODE" = "auto" ]; then
                __scc_run_plain
                __SCC_PLAIN_RC=$?
                if [ $__SCC_PLAIN_RC -eq 0 ]; then
                    exit 0
                fi
                if [ "$__SCC_PW_SRC" = "ssh" ]; then
                    printf '\n[Sudo elevation using your SSH login password failed for user '\''%s'\'' (%s). If your sudo password differs, set it in Edit Server -> Root Privilege Escalation.]\n' "$(id -un)" "$__SCC_SERR" >&2
                else
                    printf '\n[Sudo authentication failed for user '\''%s'\'' (%s). Verify your Sudo Password in Edit Server settings.]\n' "$(id -un)" "$__SCC_SERR" >&2
                fi
                exit $__SCC_PLAIN_RC
            fi
            printf 'SCC_SUDO_AUTH_FAILED: %s\n' "$__SCC_SERR" >&2
            exit 1
        fi
    else
        if [ "$__SCC_MODE" = "auto" ]; then
            __scc_run_plain
            __SCC_PLAIN_RC=$?
            if [ $__SCC_PLAIN_RC -eq 0 ]; then
                exit 0
            fi
            printf '\n[Permission Note: Logged in as non-root user '\''%s'\'' and sudo requires a password. Add your Sudo Password in Edit Server -> Root Privilege Escalation, or enable NOPASSWD sudo.]\n' "$(id -un)" >&2
            exit $__SCC_PLAIN_RC
        fi
        printf 'SCC_SUDO_PASSWORD_REQUIRED: Non-root user '\''%s'\'' requires a sudo password to elevate to root. Set a Sudo Password in Edit Server settings.\n' "$(id -un)" >&2
        exit 1
    fi
fi

if [ "$__SCC_MODE" = "always" ]; then
    printf 'SCC_SUDO_UNAVAILABLE: sudo command not found on remote server for user '\''%s'\''.\n' "$(id -un)" >&2
    exit 1
fi
__scc_run_plain
"#
    )
}

/// Executes a shell command by streaming the script via stdin to `bash -s`, avoiding secret/arg exposure in `ps`.
pub async fn exec_stdin_bash(
    session: &mut Handle<SshClientHandler>,
    script: &str,
    timeout_duration: Duration,
) -> Result<SshExecOutput, CommandError> {
    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {}", e)))?;

    channel
        .exec(true, "bash -s")
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to start remote bash shell: {}", e)))?;

    if !script.is_empty() {
        channel
            .data(script.as_bytes())
            .await
            .map_err(|e| CommandError::Internal(format!("Failed to stream script to remote shell: {}", e)))?;
    }
    channel
        .eof()
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to finalize stdin stream to remote shell: {}", e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code = None;

    loop {
        let msg_future = channel.wait();
        let msg_opt = match timeout(timeout_duration, msg_future).await {
            Ok(opt) => opt,
            Err(_) => {
                let _ = channel.close().await;
                return Err(CommandError::Internal("Remote command timed out".into()));
            }
        };

        match msg_opt {
            Some(ChannelMsg::Data { ref data }) => {
                stdout.push_str(&String::from_utf8_lossy(data));
            }
            Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                stderr.push_str(&String::from_utf8_lossy(data));
            }
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                exit_code = Some(exit_status);
            }
            Some(ChannelMsg::Eof) => {}
            Some(ChannelMsg::Close) | None => break,
            _ => {}
        }
    }

    let _ = channel.close().await;
    if exit_code.is_none() {
        exit_code = Some(0);
    }

    Ok(SshExecOutput {
        stdout,
        stderr,
        exit_status: exit_code,
    })
}

/// Executes `inner_script` on the remote host, automatically escalating to root via `sudo`
/// when logged in as a non-root user and `sudo.mode != SudoMode::Off`.
pub async fn exec_privileged_bash(
    session: &mut Handle<SshClientHandler>,
    sudo: &ResolvedSudo,
    inner_script: &str,
    timeout_duration: Duration,
) -> Result<SshExecOutput, CommandError> {
    let mut launcher = if sudo.should_try_elevate() {
        build_privileged_launcher(sudo, inner_script)
    } else {
        inner_script.to_string()
    };

    let res = exec_stdin_bash(session, &launcher, timeout_duration).await;
    launcher.zeroize();

    match res {
        Ok(out) => Ok(SshExecOutput {
            stdout: sudo.sanitize_text(&out.stdout),
            stderr: sudo.sanitize_text(&out.stderr),
            exit_status: out.exit_status,
        }),
        Err(e) => Err(CommandError::Internal(sudo.sanitize_text(&e.to_string()))),
    }
}

/// Streams a remote file (including root-owned files under `/root` or `/var/backups`) cleanly into `local_file`
/// without mixing sudo prompts or stderr text into the binary stdout stream.
pub async fn stream_privileged_file(
    session: &mut Handle<SshClientHandler>,
    sudo: &ResolvedSudo,
    remote_path: &str,
    local_file: &mut tokio::fs::File,
    timeout_duration: Duration,
) -> CommandResult<u64> {
    let path_b64 = B64.encode(remote_path.as_bytes());
    let mode_str = sudo.mode.as_str();
    let pw_b64 = sudo
        .password
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(|p| B64.encode(p.as_bytes()))
        .unwrap_or_default();

    let mut script = format!(
        r#"export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
DEST=$(printf '%s' '{path_b64}' | base64 -d)
MODE='{mode_str}'
PW_B64='{pw_b64}'

if [ "$(id -u)" -eq 0 ] || [ -r "$DEST" ]; then
    if [ ! -f "$DEST" ]; then
        printf 'Remote file not found: %s\n' "$DEST" >&2
        exit 2
    fi
    cat "$DEST"
    exit $?
fi

if [ "$MODE" != "off" ] && command -v sudo >/dev/null 2>&1; then
    if sudo -n true 2>/dev/null; then
        sudo -n cat "$DEST"
        exit $?
    fi
    if [ -n "$PW_B64" ]; then
        PW=$(printf '%s' "$PW_B64" | base64 -d)
        PW_B64=""
        if printf '%s\n' "$PW" | sudo -S -p '' -v 2>/dev/null; then
            if sudo -n true 2>/dev/null; then
                unset PW
                sudo -n cat "$DEST"
                exit $?
            fi
            printf '%s\n' "$PW" | sudo -S -p '' cat "$DEST"
            RC=$?
            unset PW
            exit $RC
        fi
        unset PW
    fi
fi

cat "$DEST"
"#
    );

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {}", e)))?;

    channel
        .exec(true, "bash -s")
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to stream file over SSH: {}", e)))?;

    channel
        .data(script.as_bytes())
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to send stream command over SSH: {}", e)))?;
    script.zeroize();

    channel
        .eof()
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to send EOF to SSH channel: {}", e)))?;

    let mut bytes_written: u64 = 0;
    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;

    loop {
        let msg_opt = match timeout(timeout_duration, channel.wait()).await {
            Ok(opt) => opt,
            Err(_) => {
                let _ = channel.close().await;
                return Err(CommandError::Internal("Timed out while streaming remote file".into()));
            }
        };

        match msg_opt {
            Some(ChannelMsg::Data { ref data }) => {
                local_file
                    .write_all(data)
                    .await
                    .map_err(|e| CommandError::Internal(format!("Failed writing to local file: {}", e)))?;
                bytes_written += data.len() as u64;
            }
            Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                stderr.push_str(&String::from_utf8_lossy(data));
            }
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                exit_code = Some(exit_status);
            }
            Some(ChannelMsg::Eof) => {}
            Some(ChannelMsg::Close) | None => break,
            _ => {}
        }
    }

    let _ = channel.close().await;
    local_file
        .flush()
        .await
        .map_err(|e| CommandError::Internal(format!("Failed to flush downloaded file: {}", e)))?;

    let clean_err = sudo.sanitize_text(&stderr);
    if exit_code.unwrap_or(0) != 0 {
        let msg = if clean_err.trim().is_empty() {
            format!("Failed to read remote file '{}' (exit status {:?})", remote_path, exit_code)
        } else {
            clean_err.trim().to_string()
        };
        return Err(CommandError::Internal(msg));
    }

    Ok(bytes_written)
}

/// Verifies whether root / sudo privilege escalation works on the remote host.
pub async fn test_sudo_access(
    session: &mut Handle<SshClientHandler>,
    sudo: &ResolvedSudo,
) -> CommandResult<SudoTestResult> {
    if sudo.is_root_ssh() {
        return Ok(SudoTestResult {
            can_elevate: true,
            is_root: true,
            method: "root".into(),
            sudo_mode: sudo.mode.as_str().to_string(),
            message: "Connected directly as root user (full privileges active).".into(),
        });
    }

    if sudo.mode == SudoMode::Off {
        return Ok(SudoTestResult {
            can_elevate: false,
            is_root: false,
            method: "disabled".into(),
            sudo_mode: sudo.mode.as_str().to_string(),
            message: format!(
                "Logged in as '{}' with sudo elevation disabled for this server.",
                sudo.ssh_username
            ),
        });
    }

    let pw_b64 = sudo
        .password
        .as_deref()
        .filter(|p| !p.is_empty())
        .map(|p| B64.encode(p.as_bytes()))
        .unwrap_or_default();

    let mut check_script = format!(
        r#"export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
if [ "$(id -u)" -eq 0 ]; then
    echo "METHOD:root"
    exit 0
fi
if ! command -v sudo >/dev/null 2>&1; then
    echo "METHOD:unavailable"
    exit 1
fi
if sudo -n id -u 2>/dev/null | grep -qx '0'; then
    echo "METHOD:nopasswd"
    exit 0
fi
PW_B64='{pw_b64}'
if [ -n "$PW_B64" ]; then
    PW=$(printf '%s' "$PW_B64" | base64 -d)
    PW_B64=""
    OUT=$(printf '%s\n' "$PW" | sudo -S -p '' id -u 2>&1)
    RC=$?
    unset PW
    if [ $RC -eq 0 ] && printf '%s' "$OUT" | grep -qx '0'; then
        echo "METHOD:password"
        exit 0
    fi
    printf 'ERR:%s\n' "$OUT" >&2
    echo "METHOD:failed"
    exit 1
fi
echo "METHOD:password_required"
exit 1
"#
    );

    let out = exec_stdin_bash(session, &check_script, Duration::from_secs(12)).await?;
    check_script.zeroize();

    let combined = format!("{}\n{}", out.stdout, out.stderr);
    let clean = sudo.sanitize_text(&combined);
    let method = clean
        .lines()
        .find_map(|l| l.trim().strip_prefix("METHOD:"))
        .unwrap_or("failed")
        .to_string();

    let msg = match method.as_str() {
        "root" => "Connected with root UID 0 privileges.".to_string(),
        "nopasswd" => format!(
            "Non-root user '{}' can elevate to root seamlessly via passwordless sudo (NOPASSWD).",
            sudo.ssh_username
        ),
        "password" => {
            let src_label = match sudo.password_source {
                SudoPasswordSource::Dedicated => "saved Sudo Password",
                SudoPasswordSource::SshLoginFallback => "saved SSH login password",
                SudoPasswordSource::None => "password",
            };
            format!(
                "Non-root user '{}' elevated to root cleanly using {}.",
                sudo.ssh_username, src_label
            )
        }
        "password_required" => format!(
            "User '{}' requires a sudo password for root access (sudo -i). Save your Sudo Password below or grant NOPASSWD sudo.",
            sudo.ssh_username
        ),
        "unavailable" => format!(
            "sudo command was not found on the server for user '{}'.",
            sudo.ssh_username
        ),
        _ => {
            let detail = clean
                .lines()
                .filter_map(|l| l.trim().strip_prefix("ERR:"))
                .collect::<Vec<_>>()
                .join(" ");
            if detail.is_empty() {
                format!("Sudo elevation check failed for user '{}'.", sudo.ssh_username)
            } else {
                format!("Sudo authentication failed for '{}': {}", sudo.ssh_username, detail)
            }
        }
    };

    Ok(SudoTestResult {
        can_elevate: matches!(method.as_str(), "root" | "nopasswd" | "password"),
        is_root: matches!(method.as_str(), "root"),
        method,
        sudo_mode: sudo.mode.as_str().to_string(),
        message: msg,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolved_sudo_debug_redacts_password() {
        let resolved = ResolvedSudo {
            ssh_username: "deploy".into(),
            mode: SudoMode::Auto,
            password: Some("SuperSecretSudo!99".into()),
            password_source: SudoPasswordSource::Dedicated,
        };
        let dbg = format!("{:?}", resolved);
        assert!(!dbg.contains("SuperSecretSudo!99"));
        assert!(dbg.contains("***REDACTED***"));
        assert!(dbg.contains("deploy"));
    }

    #[test]
    fn test_sudo_mode_parsing() {
        assert_eq!(SudoMode::from_str("auto"), SudoMode::Auto);
        assert_eq!(SudoMode::from_str("ALWAYS"), SudoMode::Always);
        assert_eq!(SudoMode::from_str("off"), SudoMode::Off);
        assert_eq!(SudoMode::from_str("disabled"), SudoMode::Off);
        assert_eq!(SudoMode::from_str("anything_else"), SudoMode::Auto);
    }

    #[test]
    fn test_privileged_launcher_hides_plaintext_password_and_script() {
        let resolved = ResolvedSudo {
            ssh_username: "ubuntu".into(),
            mode: SudoMode::Auto,
            password: Some("Sudo$Pass'123!".into()),
            password_source: SudoPasswordSource::Dedicated,
        };
        let inner = "ls -la /root && pg_dump 'app_db'";
        let launcher = build_privileged_launcher(&resolved, inner);
        assert!(!launcher.contains("Sudo$Pass'123!"));
        assert!(!launcher.contains("ls -la /root"));
        assert!(launcher.contains("__SCC_MODE='auto'"));
        assert!(launcher.contains("sudo -S -p ''"));
    }

    #[test]
    fn test_sanitize_text_redacts_sudo_password() {
        let resolved = ResolvedSudo {
            ssh_username: "ubuntu".into(),
            mode: SudoMode::Always,
            password: Some("MyExactSudoPw#42".into()),
            password_source: SudoPasswordSource::SshLoginFallback,
        };
        let dirty = "sudo error with password MyExactSudoPw#42 leaked in stderr";
        let clean = resolved.sanitize_text(dirty);
        assert!(!clean.contains("MyExactSudoPw#42"));
        assert!(clean.contains("***REDACTED***"));
    }
}
