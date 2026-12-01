use crate::AppState;
use crate::error::{CommandError, CommandResult};
use crate::db::{log_activity, ActivityEntry, actions};
use crate::commands::confirmation::consume_token;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use russh::ChannelMsg;
use rusqlite::Connection;
use tokio::time::{timeout, Duration};
use crate::ssh::client::SshClientHandler;
use crate::ssh::sudo::{exec_privileged_bash, exec_stdin_bash, resolve_sudo_context, SudoMode};
use russh::client::Handle;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified: i64,       // Unix timestamp in seconds
    pub permissions: String, // e.g. "drwxr-xr-x"
    pub mode: String,        // e.g. "0755"
    pub owner: String,       // owner username or UID
    pub group: String,       // group name or GID
    pub extension: String,   // lowercase extension (e.g. "sh", "env", "json")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDirectoryListing {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub entries: Vec<RemoteFileEntry>,
    pub total_files: usize,
    pub total_dirs: usize,
    pub total_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteFileContent {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub is_binary: bool,
    pub is_truncated: bool,
    pub encoding: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadedFilePayload {
    pub filename: String,
    pub base64_content: String,
    pub size: u64,
    pub is_archive: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct UploadFileChunkPayload {
    pub server_id: String,
    pub remote_dir: String,
    pub filename: String,
    pub upload_id: String,
    pub chunk_index: usize,
    pub total_chunks: usize,
    pub total_size: u64,
    pub base64_chunk: String,
}

impl<'de> Deserialize<'de> for UploadFileChunkPayload {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let val = serde_json::Value::deserialize(deserializer)?;

        let server_id = val.get("serverId")
            .or_else(|| val.get("server_id"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        let remote_dir = val.get("remoteDir")
            .or_else(|| val.get("remote_dir"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        let filename = val.get("filename")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        let upload_id = val.get("uploadId")
            .or_else(|| val.get("upload_id"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        let chunk_index = val.get("chunkIndex")
            .or_else(|| val.get("chunk_index"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;

        let total_chunks = val.get("totalChunks")
            .or_else(|| val.get("total_chunks"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0) as usize;

        let total_size = val.get("totalSize")
            .or_else(|| val.get("total_size"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);

        let base64_chunk = val.get("base64Chunk")
            .or_else(|| val.get("base64_chunk"))
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();

        Ok(UploadFileChunkPayload {
            server_id,
            remote_dir,
            filename,
            upload_id,
            chunk_index,
            total_chunks,
            total_size,
            base64_chunk,
        })
    }
}

fn is_root_sensitive_path(path: &str) -> bool {
    let p = path.trim();
    p == "/root"
        || p.starts_with("/root/")
        || p.starts_with("/etc/")
        || p.starts_with("/var/")
}

fn looks_like_permission_error(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("permission denied")
        || lower.contains("permissionerror")
        || lower.contains("[errno 13]")
        || lower.contains("operation not permitted")
        || lower.contains("directory not accessible")
}

/// Executes a remote file script and automatically elevates via `sudo` for `/root` paths or Permission Denied errors.
async fn exec_file_cmd(
    session: &mut Handle<SshClientHandler>,
    db: &Arc<Mutex<Connection>>,
    server_id: &str,
    path_hints: &[&str],
    script: &str,
    timeout_secs: u64,
) -> Result<String, CommandError> {
    let sudo = resolve_sudo_context(db, server_id)?;
    let force_elevate = sudo.mode == SudoMode::Always
        || (sudo.should_try_elevate() && path_hints.iter().any(|p| is_root_sensitive_path(p)));

    let dur = Duration::from_secs(timeout_secs);
    let mut out = if force_elevate {
        exec_privileged_bash(session, &sudo, script, dur).await?
    } else {
        exec_stdin_bash(session, script, dur).await?
    };

    if !force_elevate && sudo.should_try_elevate() {
        let combined = out.combined();
        if out.exit_status.unwrap_or(0) != 0 || looks_like_permission_error(&combined) {
            out = exec_privileged_bash(session, &sudo, script, dur).await?;
        }
    }

    let exit = out.exit_status.unwrap_or(0);
    let combined = out.combined();
    if exit != 0 && !out.stdout.contains("\"success\":") {
        let msg = if combined.trim().is_empty() {
            format!("Remote file command failed with exit status {}", exit)
        } else {
            combined
        };
        return Err(CommandError::Internal(msg));
    }

    if !out.stdout.is_empty() {
        Ok(out.stdout)
    } else {
        Ok(combined)
    }
}

/// Helper to execute a command over SSH and stream binary data into its STDIN
async fn write_stdin_ssh_command(
    session: &mut Handle<SshClientHandler>,
    cmd: &str,
    data: &[u8],
) -> Result<(), CommandError> {
    let mut channel = session.channel_open_session().await
        .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {}", e)))?;

    channel.exec(true, cmd).await
        .map_err(|e| CommandError::Internal(format!("Failed to exec command '{}': {}", cmd, e)))?;

    if !data.is_empty() {
        channel.data(data).await
            .map_err(|e| CommandError::Internal(format!("Failed to send data to SSH channel: {}", e)))?;
    }

    channel.eof().await
        .map_err(|e| CommandError::Internal(format!("Failed to send EOF to SSH channel: {}", e)))?;

    let timeout_duration = Duration::from_secs(60);
    let mut stderr_output = String::new();
    let mut exit_code: Option<u32> = None;

    loop {
        let msg_future = channel.wait();
        let msg_opt = match timeout(timeout_duration, msg_future).await {
            Ok(opt) => opt,
            Err(_) => {
                let _ = channel.close().await;
                return Err(CommandError::Internal("SSH stream timed out".into()));
            }
        };

        match msg_opt {
            Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                stderr_output.push_str(&String::from_utf8_lossy(data));
            }
            Some(ChannelMsg::ExitStatus { exit_status }) => {
                exit_code = Some(exit_status);
            }
            Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => break,
            _ => {}
        }
    }

    let _ = channel.close().await;

    if let Some(code) = exit_code {
        if code != 0 {
            return Err(CommandError::Internal(format!(
                "Command failed with exit code {}: {}",
                code,
                stderr_output.trim()
            )));
        }
    }

    Ok(())
}

/// Lists files and directories at `path` on the remote server
#[tauri::command]
pub async fn list_remote_files(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: Option<String>,
) -> CommandResult<RemoteDirectoryListing> {
    if server_id.is_empty() {
        return Err(CommandError::Validation("Server ID required".into()));
    }

    let target_path = path.unwrap_or_else(|| "~".to_string());
    
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // Zero-server-memory script: prefers Python 3 for high-speed, 100% strict JSON serialization;
    // seamlessly falls back to pure POSIX shell + stat/ls if Python is unavailable.
    let script = format!(
        r#"
TARGET="{}"
[ -z "$TARGET" ] && TARGET="~"

if command -v python3 >/dev/null 2>&1; then
python3 -c '
import os, sys, stat, json, pwd, grp

target = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else "~"
try:
    target = os.path.expanduser(target)
    target = os.path.abspath(target)
    entries = []
    total_files = 0
    total_dirs = 0
    total_size = 0
    
    with os.scandir(target) as it:
        for e in it:
            try:
                s = e.stat(follow_symlinks=False)
                is_dir = stat.S_ISDIR(s.st_mode)
                is_lnk = stat.S_ISLNK(s.st_mode)
                size = s.st_size if not is_dir else 0
                
                try: owner = pwd.getpwuid(s.st_uid).pw_name
                except: owner = str(s.st_uid)
                try: group = grp.getgrgid(s.st_gid).gr_name
                except: group = str(s.st_gid)
                
                ext = ""
                if not is_dir and "." in e.name and not e.name.startswith("."):
                    ext = e.name.rsplit(".", 1)[-1].lower()
                elif not is_dir and e.name.startswith("."):
                    ext = e.name[1:].lower()
                    
                entries.append({{
                    "name": e.name,
                    "path": os.path.join(target, e.name),
                    "is_dir": is_dir,
                    "is_symlink": is_lnk,
                    "size": size,
                    "modified": int(s.st_mtime),
                    "permissions": stat.filemode(s.st_mode),
                    "mode": oct(s.st_mode & 0o777)[2:].zfill(4),
                    "owner": owner,
                    "group": group,
                    "extension": ext
                }})
                if is_dir:
                    total_dirs += 1
                else:
                    total_files += 1
                    total_size += size
            except Exception:
                pass
                
    parent = os.path.dirname(target) if target != "/" else None
    print(json.dumps({{
        "success": True,
        "current_path": target,
        "parent_path": parent,
        "entries": entries,
        "total_files": total_files,
        "total_dirs": total_dirs,
        "total_size": total_size
    }}))
except Exception as err:
    print(json.dumps({{"success": False, "error": str(err)}}))
' "$TARGET"
else
  # Minimal pure POSIX fallback
  TARGET=$(eval echo "$TARGET")
  cd "$TARGET" 2>/dev/null || {{ echo '{{"success":false,"error":"Directory not accessible"}}'; exit 0; }}
  REAL_PATH=$(pwd -P)
  PARENT=$(dirname "$REAL_PATH")
  [ "$REAL_PATH" = "/" ] && PARENT=""
  echo -n '{{"success":true,"current_path":"'$REAL_PATH'","parent_path":'
  if [ -n "$PARENT" ]; then echo -n '"'$PARENT'",'; else echo -n 'null,'; fi
  echo -n '"entries":['
  FIRST=1
  TOTAL_FILES=0
  TOTAL_DIRS=0
  TOTAL_SIZE=0
  for f in .* *; do
    [ "$f" = "." ] || [ "$f" = ".." ] && continue
    [ -e "$f" ] || [ -L "$f" ] || continue
    [ "$FIRST" = "0" ] && echo -n ','
    FIRST=0
    IS_DIR=false; [ -d "$f" ] && IS_DIR=true
    IS_LNK=false; [ -L "$f" ] && IS_LNK=true
    SZ=$(stat -c%s "$f" 2>/dev/null || echo 0)
    [ "$IS_DIR" = "true" ] && SZ=0
    MT=$(stat -c%Y "$f" 2>/dev/null || echo 0)
    PERM=$(stat -c%A "$f" 2>/dev/null || echo "-rw-r--r--")
    MODE=$(stat -c%a "$f" 2>/dev/null || echo "0644")
    OWNER=$(stat -c%U "$f" 2>/dev/null || echo "root")
    GRP=$(stat -c%G "$f" 2>/dev/null || echo "root")
    EXT="${{f##*.}}"
    [ "$EXT" = "$f" ] && EXT=""
    [ "$IS_DIR" = "true" ] && TOTAL_DIRS=$((TOTAL_DIRS + 1)) || {{ TOTAL_FILES=$((TOTAL_FILES + 1)); TOTAL_SIZE=$((TOTAL_SIZE + SZ)); }}
    echo -n '{{"name":"'$f'","path":"'$REAL_PATH/$f'","is_dir":'$IS_DIR',"is_symlink":'$IS_LNK',"size":'$SZ',"modified":'$MT',"permissions":"'$PERM'","mode":"'$MODE'","owner":"'$OWNER'","group":"'$GRP'","extension":"'$EXT'"}}'
  done
  echo -n '],"total_files":'$TOTAL_FILES',"total_dirs":'$TOTAL_DIRS',"total_size":'$TOTAL_SIZE'}}'
fi
"#,
        target_path.replace('"', "\\\"")
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&target_path], &script, 45).await?;
    let trimmed = output.trim();
    
    // Parse JSON response
    #[derive(Deserialize)]
    struct ScriptResponse {
        success: bool,
        error: Option<String>,
        current_path: Option<String>,
        parent_path: Option<String>,
        entries: Option<Vec<RemoteFileEntry>>,
        total_files: Option<usize>,
        total_dirs: Option<usize>,
        total_size: Option<u64>,
    }

    let parsed: ScriptResponse = serde_json::from_str(trimmed)
        .map_err(|e| CommandError::Internal(format!("Failed to parse remote directory response: {} (Raw: {})", e, trimmed)))?;

    if !parsed.success {
        return Err(CommandError::NotFound(parsed.error.unwrap_or_else(|| "Failed to read directory".into())));
    }

    let mut entries = parsed.entries.unwrap_or_default();
    // Sort directories first, then alphabetically
    entries.sort_by(|a, b| {
        match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        }
    });

    let current_path = parsed.current_path.unwrap_or_else(|| target_path);
    let parent_path = parsed.parent_path.filter(|p| p != &current_path);

    Ok(RemoteDirectoryListing {
        current_path,
        parent_path,
        total_files: parsed.total_files.unwrap_or(entries.iter().filter(|e| !e.is_dir).count()),
        total_dirs: parsed.total_dirs.unwrap_or(entries.iter().filter(|e| e.is_dir).count()),
        total_size: parsed.total_size.unwrap_or(entries.iter().map(|e| e.size).sum()),
        entries,
    })
}

/// Reads the text or base64 content of a file for viewing or editing
#[tauri::command]
pub async fn read_remote_file_content(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
    max_bytes: Option<u64>,
) -> CommandResult<RemoteFileContent> {
    if server_id.is_empty() || path.is_empty() {
        return Err(CommandError::Validation("Server ID and file path required".into()));
    }

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let limit = max_bytes.unwrap_or(2 * 1024 * 1024); // Default 2 MB preview limit

    let script = format!(
        r#"
P="{}"
if [ ! -f "$P" ] && [ ! -L "$P" ]; then
    echo "FILE_NOT_FOUND"
    exit 0
fi

SIZE=$(stat -c%s "$P" 2>/dev/null || wc -c < "$P" 2>/dev/null || echo 0)
IS_BINARY=0
# Check if file has null byte in first 4KB
if head -c 4096 "$P" | grep -q $'\0' 2>/dev/null; then
    IS_BINARY=1
fi

LIMIT={}
TRUNCATED=0
if [ "$SIZE" -gt "$LIMIT" ]; then
    TRUNCATED=1
fi

echo "---META---"
echo "SIZE:$SIZE"
echo "IS_BINARY:$IS_BINARY"
echo "TRUNCATED:$TRUNCATED"
echo "---CONTENT---"
head -c "$LIMIT" "$P" | base64
"#,
        path.replace('"', "\\\""),
        limit
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await?;
    if output.contains("FILE_NOT_FOUND") {
        return Err(CommandError::NotFound(format!("File not found: {}", path)));
    }

    let mut size = 0u64;
    let mut is_binary = false;
    let mut is_truncated = false;
    let mut b64_content = String::new();

    if let Some((meta, content_part)) = output.split_once("---CONTENT---") {
        for line in meta.lines() {
            let l = line.trim();
            if let Some(s) = l.strip_prefix("SIZE:") {
                size = s.parse().unwrap_or(0);
            } else if let Some(b) = l.strip_prefix("IS_BINARY:") {
                is_binary = b == "1";
            } else if let Some(t) = l.strip_prefix("TRUNCATED:") {
                is_truncated = t == "1";
            }
        }
        b64_content = content_part.chars().filter(|c| !c.is_whitespace()).collect();
    }

    let decoded_bytes = B64.decode(&b64_content).unwrap_or_default();
    let text_content = if !is_binary {
        String::from_utf8_lossy(&decoded_bytes).to_string()
    } else {
        b64_content // Return base64 for binary
    };

    Ok(RemoteFileContent {
        path,
        content: text_content,
        size,
        is_binary,
        is_truncated,
        encoding: if is_binary { "base64".into() } else { "utf-8".into() },
    })
}

/// Atomically writes content to a remote file, with optional auto-backup (.bak)
#[tauri::command]
pub async fn write_remote_file_content(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
    content: String,
    create_backup: bool,
) -> CommandResult<()> {
    if server_id.is_empty() || path.is_empty() {
        return Err(CommandError::Validation("Server ID and file path required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let b64_payload = B64.encode(content.as_bytes());
    let tmp_file = format!("{}.tmp.{}", path, uuid::Uuid::new_v4().simple());

    let script = format!(
        r#"
P="{}"
TMP="{}"

# Optional backup
if [ "{}" = "1" ] && [ -f "$P" ]; then
    cp -p "$P" "$P.bak.$(date +%s)" 2>/dev/null || true
fi

# Write atomically via base64 decode
DIR=$(dirname "$P")
mkdir -p "$DIR" 2>/dev/null || true

printf '%s' "{}" | base64 -d > "$TMP" && mv "$TMP" "$P"
"#,
        path.replace('"', "\\\""),
        tmp_file.replace('"', "\\\""),
        if create_backup { "1" } else { "0" },
        b64_payload
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await;

    // Audit log
    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::WRITE_REMOTE_FILE.into(),
            target: Some(path),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Downloads a remote file or directory (compressed into tar.gz on the fly)
#[tauri::command]
pub async fn download_remote_file(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
) -> CommandResult<DownloadedFilePayload> {
    if server_id.is_empty() || path.is_empty() {
        return Err(CommandError::Validation("Server ID and path required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!(
        r#"
P="{}"
if [ ! -e "$P" ]; then
    echo "PATH_NOT_FOUND"
    exit 0
fi

BNAME=$(basename "$P")
if [ -d "$P" ]; then
    echo "---ARCHIVE---"
    echo "FILENAME:${{BNAME}}.tar.gz"
    echo "---DATA---"
    tar -czf - -C "$(dirname "$P")" "$BNAME" 2>/dev/null | base64
else
    echo "---FILE---"
    echo "FILENAME:$BNAME"
    echo "---DATA---"
    cat "$P" | base64
fi
"#,
        path.replace('"', "\\\"")
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 60).await?;
    if output.contains("PATH_NOT_FOUND") {
        return Err(CommandError::NotFound(format!("Remote path not found: {}", path)));
    }

    let is_archive = output.contains("---ARCHIVE---");
    let mut filename = "download".to_string();
    let mut base64_content = String::new();

    if let Some((meta, data_part)) = output.split_once("---DATA---") {
        for line in meta.lines() {
            if let Some(f) = line.strip_prefix("FILENAME:") {
                filename = f.trim().to_string();
            }
        }
        base64_content = data_part.chars().filter(|c| !c.is_whitespace()).collect();
    }

    let size = (base64_content.len() * 3 / 4) as u64;

    // Audit log
    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DOWNLOAD_REMOTE_FILE.into(),
            target: Some(path),
            status: "success".into(),
            detail: Some(format!("Downloaded {}, size ~{} bytes", filename, size)),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    Ok(DownloadedFilePayload {
        filename,
        base64_content,
        size,
        is_archive,
    })
}

/// Uploads a file to a remote directory via binary stream (zero daemon, atomic write)
#[tauri::command]
pub async fn upload_remote_file(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    remote_dir: String,
    filename: String,
    base64_content: String,
) -> CommandResult<()> {
    if server_id.is_empty() || remote_dir.is_empty() || filename.is_empty() {
        return Err(CommandError::Validation("Server ID, remote dir, and filename required".into()));
    }

    // Sanitize filename to prevent directory traversal
    let safe_filename = filename.replace('/', "").replace('\\', "").replace("..", "");
    if safe_filename.is_empty() {
        return Err(CommandError::Validation("Invalid filename".into()));
    }

    let file_bytes = B64.decode(&base64_content)
        .map_err(|e| CommandError::Validation(format!("Invalid base64 content: {}", e)))?;

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let target_dir = remote_dir.trim_end_matches('/');
    let target_path = format!("{}/{}", target_dir, safe_filename);
    let tmp_file = format!("/tmp/.scc_up_{}.{}", safe_filename, uuid::Uuid::new_v4().simple());

    let init_cmd = format!("mkdir -p \"{}\" 2>/dev/null || true", target_dir.replace('"', "\\\""));
    let _ = exec_file_cmd(&mut session, &state.db, &server_id, &[target_dir], &init_cmd, 15).await?;

    let write_cmd = format!("cat > \"{}\"", tmp_file.replace('"', "\\\""));
    let write_res = write_stdin_ssh_command(&mut session, &write_cmd, &file_bytes).await;

    let output = if write_res.is_ok() {
        let finalize_cmd = format!(
            "mv -f \"{}\" \"{}\" && chmod 644 \"{}\"",
            tmp_file.replace('"', "\\\""),
            target_path.replace('"', "\\\""),
            target_path.replace('"', "\\\"")
        );
        exec_file_cmd(&mut session, &state.db, &server_id, &[target_dir, &target_path], &finalize_cmd, 30).await
    } else {
        let _ = exec_file_cmd(&mut session, &state.db, &server_id, &[], &format!("rm -f \"{}\"", tmp_file.replace('"', "\\\"")), 15).await;
        Err(write_res.err().unwrap())
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::UPLOAD_REMOTE_FILE.into(),
            target: Some(target_path),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Uploads a single chunk of a large file (supporting 1 GB+ files with zero server memory footprint)
#[tauri::command]
pub async fn upload_remote_file_chunk(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    payload: Option<UploadFileChunkPayload>,
    server_id: Option<String>,
    remote_dir: Option<String>,
    filename: Option<String>,
    upload_id: Option<String>,
    chunk_index: Option<usize>,
    total_chunks: Option<usize>,
    total_size: Option<u64>,
    base64_chunk: Option<String>,
) -> CommandResult<()> {
    let payload = if let Some(p) = payload {
        p
    } else {
        UploadFileChunkPayload {
            server_id: server_id.unwrap_or_default(),
            remote_dir: remote_dir.unwrap_or_default(),
            filename: filename.unwrap_or_default(),
            upload_id: upload_id.unwrap_or_default(),
            chunk_index: chunk_index.unwrap_or(0),
            total_chunks: total_chunks.unwrap_or(1),
            total_size: total_size.unwrap_or(0),
            base64_chunk: base64_chunk.unwrap_or_default(),
        }
    };

    if payload.server_id.is_empty() || payload.remote_dir.is_empty() || payload.filename.is_empty() {
        return Err(CommandError::Validation("Server ID, remote dir, and filename required".into()));
    }
    if payload.upload_id.is_empty() {
        return Err(CommandError::Validation("Upload ID required".into()));
    }

    let safe_filename = payload.filename.replace('/', "").replace('\\', "").replace("..", "");
    if safe_filename.is_empty() {
        return Err(CommandError::Validation("Invalid filename".into()));
    }

    let safe_upload_id: String = payload.upload_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();

    let chunk_bytes = B64.decode(&payload.base64_chunk)
        .map_err(|e| CommandError::Validation(format!("Invalid base64 chunk: {}", e)))?;

    let session_arc = state.session_manager
        .get_or_connect(payload.server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let target_dir = payload.remote_dir.trim_end_matches('/');
    let target_path = format!("{}/{}", target_dir, safe_filename);
    let tmp_file = format!("/tmp/.scc_chunk_{}.{}", safe_filename, safe_upload_id);

    // If chunk 0: initialize target directory and clear any pre-existing tmp file
    if payload.chunk_index == 0 {
        let init_cmd = format!(
            "mkdir -p \"{}\" 2>/dev/null || true; rm -f \"{}\"",
            target_dir.replace('"', "\\\""),
            tmp_file.replace('"', "\\\"")
        );
        let _ = exec_file_cmd(&mut session, &state.db, &payload.server_id, &[target_dir], &init_cmd, 15).await?;
    }

    // Append chunk via SSH channel STDIN
    let append_cmd = format!("cat >> \"{}\"", tmp_file.replace('"', "\\\""));
    write_stdin_ssh_command(&mut session, &append_cmd, &chunk_bytes).await?;

    // If final chunk: atomically move tmp file to target (using sudo if needed) and set permissions
    if payload.chunk_index + 1 >= payload.total_chunks {
        let finalize_cmd = format!(
            "mv -f \"{}\" \"{}\" && chmod 644 \"{}\"",
            tmp_file.replace('"', "\\\""),
            target_path.replace('"', "\\\""),
            target_path.replace('"', "\\\"")
        );
        let output = exec_file_cmd(&mut session, &state.db, &payload.server_id, &[target_dir, &target_path], &finalize_cmd, 30).await;

        if let Ok(conn) = state.db.lock() {
            log_activity(&conn, ActivityEntry {
                server_id: Some(payload.server_id),
                action: actions::UPLOAD_REMOTE_FILE.into(),
                target: Some(target_path),
                status: if output.is_ok() { "success".into() } else { "failed".into() },
                detail: Some(format!("Completed chunked upload of {} bytes across {} chunks", payload.total_size, payload.total_chunks)),
                duration_ms: None,
            });
        }

        output.map(|_| ())
    } else {
        Ok(())
    }
}

/// Cancels an in-progress chunked upload and removes its temporary file
#[tauri::command]
pub async fn cancel_remote_file_upload(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    remote_dir: Option<String>,
    filename: Option<String>,
    upload_id: Option<String>,
) -> CommandResult<()> {
    let sid = server_id.unwrap_or_default();
    let rdir = remote_dir.unwrap_or_default();
    let fname = filename.unwrap_or_default();
    let uid = upload_id.unwrap_or_default();

    if sid.is_empty() || rdir.is_empty() || fname.is_empty() || uid.is_empty() {
        return Ok(());
    }

    let safe_filename = fname.replace('/', "").replace('\\', "").replace("..", "");
    let safe_upload_id: String = uid.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let target_dir = rdir.trim_end_matches('/');
    let tmp_file = format!("{}/.{}.tmp.{}", target_dir, safe_filename, safe_upload_id);
    let tmp_sys = format!("/tmp/.scc_chunk_{}.{}", safe_filename, safe_upload_id);

    let session_arc = state.session_manager
        .get_or_connect(sid.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let cleanup_cmd = format!("rm -f \"{}\" \"{}\"", tmp_file.replace('"', "\\\""), tmp_sys.replace('"', "\\\""));
    let _ = exec_file_cmd(&mut session, &state.db, &sid, &[target_dir], &cleanup_cmd, 15).await;

    Ok(())
}

/// Creates a new directory on the remote server
#[tauri::command]
pub async fn create_remote_directory(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
) -> CommandResult<()> {
    if server_id.is_empty() || path.is_empty() {
        return Err(CommandError::Validation("Server ID and directory path required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!("mkdir -p \"{}\"", path.replace('"', "\\\""));
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::CREATE_REMOTE_DIRECTORY.into(),
            target: Some(path),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Creates a new empty file on the remote server
#[tauri::command]
pub async fn create_remote_file(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
) -> CommandResult<()> {
    if server_id.is_empty() || path.is_empty() {
        return Err(CommandError::Validation("Server ID and file path required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!(
        "mkdir -p \"$(dirname \"{}\")\" && touch \"{}\"",
        path.replace('"', "\\\""),
        path.replace('"', "\\\"")
    );
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::CREATE_REMOTE_FILE.into(),
            target: Some(path),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Renames or moves a file or folder on the remote server
#[tauri::command]
pub async fn rename_remote_path(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    old_path: String,
    new_path: String,
) -> CommandResult<()> {
    if server_id.is_empty() || old_path.is_empty() || new_path.is_empty() {
        return Err(CommandError::Validation("Paths cannot be empty".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!(
        "mv \"{}\" \"{}\"",
        old_path.replace('"', "\\\""),
        new_path.replace('"', "\\\"")
    );
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&old_path, &new_path], &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::RENAME_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", old_path, new_path)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Deletes one or multiple files/directories, verified with confirmation token
#[tauri::command]
pub async fn delete_remote_paths(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    paths: Vec<String>,
    recursive: bool,
    confirmation_token: String,
) -> CommandResult<()> {
    if server_id.is_empty() || paths.is_empty() {
        return Err(CommandError::Validation("Server ID and paths required".into()));
    }

    // Verify confirmation token for destructive file deletion
    consume_token(Some(&confirmation_token)).await?;

    // Safety checks against deleting root system directories
    let forbidden_roots = ["/", "/etc", "/bin", "/boot", "/dev", "/lib", "/lib64", "/proc", "/sys", "/usr", "/root"];
    for p in &paths {
        let clean = p.trim().trim_end_matches('/');
        if forbidden_roots.contains(&clean) {
            return Err(CommandError::Forbidden(format!("Refusing to delete critical system path: {}", p)));
        }
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let mut escaped_paths = Vec::new();
    for p in &paths {
        escaped_paths.push(format!("\"{}\"", p.replace('"', "\\\"")));
    }

    let rm_cmd = if recursive { "rm -rf" } else { "rm -f" };
    let script = format!("{} {}", rm_cmd, escaped_paths.join(" "));
    let hints: Vec<&str> = paths.iter().map(|p| p.as_str()).collect();
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &hints, &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DELETE_REMOTE_PATH.into(),
            target: Some(paths.join(", ")),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Modifies file or folder permissions (chmod)
#[tauri::command]
pub async fn change_remote_permissions(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
    mode: String,
    recursive: bool,
) -> CommandResult<()> {
    if server_id.is_empty() || path.is_empty() || mode.is_empty() {
        return Err(CommandError::Validation("Server ID, path, and mode required".into()));
    }

    // Validate mode to prevent shell injection (octal like 0755 or symbolic like +x, u+rwx, go-w)
    let is_valid_mode = mode.chars().all(|c| c.is_ascii_digit() || "+-=ugoa rwxXst,".contains(c));
    if !is_valid_mode {
        return Err(CommandError::Validation("Invalid permissions mode format".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!(
        "chmod {} \"{}\" \"{}\"",
        if recursive { "-R" } else { "" },
        mode,
        path.replace('"', "\\\"")
    );
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::CHMOD_REMOTE_PATH.into(),
            target: Some(format!("chmod {} {}", mode, path)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Searches files and folders matching a query under `path`
#[tauri::command]
pub async fn search_remote_files(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    path: String,
    query: String,
) -> CommandResult<Vec<RemoteFileEntry>> {
    if server_id.is_empty() || path.is_empty() || query.is_empty() {
        return Ok(Vec::new());
    }

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!(
        r#"
P="{}"
Q="{}"

if command -v python3 >/dev/null 2>&1; then
python3 -c '
import os, sys, stat, json, pwd, grp

target = sys.argv[1]
query = sys.argv[2].lower()
entries = []

try:
    for root, dirs, files in os.walk(target):
        if len(entries) >= 100:
            break
        # Depth check: limit search depth to 4 levels
        rel_depth = root[len(target):].count(os.sep)
        if rel_depth > 4:
            dirs.clear()
            continue
            
        for name in dirs + files:
            if query in name.lower():
                full_path = os.path.join(root, name)
                try:
                    s = os.stat(full_path, follow_symlinks=False)
                    is_dir = stat.S_ISDIR(s.st_mode)
                    is_lnk = stat.S_ISLNK(s.st_mode)
                    size = s.st_size if not is_dir else 0
                    
                    try: owner = pwd.getpwuid(s.st_uid).pw_name
                    except: owner = str(s.st_uid)
                    try: group = grp.getgrgid(s.st_gid).gr_name
                    except: group = str(s.st_gid)
                    
                    ext = ""
                    if not is_dir and "." in name and not name.startswith("."):
                        ext = name.rsplit(".", 1)[-1].lower()
                    elif not is_dir and name.startswith("."):
                        ext = name[1:].lower()
                        
                    entries.append({{
                        "name": name,
                        "path": full_path,
                        "is_dir": is_dir,
                        "is_symlink": is_lnk,
                        "size": size,
                        "modified": int(s.st_mtime),
                        "permissions": stat.filemode(s.st_mode),
                        "mode": oct(s.st_mode & 0o777)[2:].zfill(4),
                        "owner": owner,
                        "group": group,
                        "extension": ext
                    }})
                    if len(entries) >= 100:
                        break
                except Exception:
                    pass
    print(json.dumps({{"entries": entries}}))
except Exception as err:
    print(json.dumps({{"entries": []}}))
' "$P" "$Q"
else
  # Fast find fallback
  find "$P" -maxdepth 4 -iname "*$Q*" 2>/dev/null | head -n 100
fi
"#,
        path.replace('"', "\\\""),
        query.replace('"', "\\\"")
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&path], &script, 45).await?;
    let trimmed = output.trim();

    #[derive(Deserialize)]
    struct SearchResponse {
        entries: Vec<RemoteFileEntry>,
    }

    if let Ok(res) = serde_json::from_str::<SearchResponse>(trimmed) {
        return Ok(res.entries);
    }

    Ok(Vec::new())
}

/// Moves remote files or directories into a target directory (Cut & Paste / Move)
#[tauri::command]
pub async fn move_remote_paths(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source_paths: Vec<String>,
    destination_dir: String,
) -> CommandResult<()> {
    if server_id.is_empty() || source_paths.is_empty() || destination_dir.is_empty() {
        return Err(CommandError::Validation("Server ID, source paths, and destination directory required".into()));
    }

    // Safety checks against moving root system directories
    let forbidden_roots = ["/", "/etc", "/bin", "/boot", "/dev", "/lib", "/lib64", "/proc", "/sys", "/usr", "/root"];
    for p in &source_paths {
        let clean = p.trim().trim_end_matches('/');
        if forbidden_roots.contains(&clean) {
            return Err(CommandError::Forbidden(format!("Refusing to move critical system path: {}", p)));
        }
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let dest_clean = destination_dir.replace('"', "\\\"");
    let mut src_escaped = Vec::new();
    for p in &source_paths {
        src_escaped.push(format!("\"{}\"", p.replace('"', "\\\"")));
    }

    let script = format!(
        r#"
DEST="{}"
mkdir -p "$DEST" 2>/dev/null || true
if mv -t "$DEST" {} 2>/dev/null; then
    exit 0
else
    for src in {}; do
        mv "$src" "$DEST/"
    done
fi
"#,
        dest_clean,
        src_escaped.join(" "),
        src_escaped.join(" ")
    );

    let mut hints: Vec<&str> = source_paths.iter().map(|s| s.as_str()).collect();
    hints.push(&destination_dir);
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &hints, &script, 45).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::MOVE_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", source_paths.join(", "), destination_dir)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Recursively copies remote files or directories into a target directory (Copy & Paste)
#[tauri::command]
pub async fn copy_remote_paths(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source_paths: Vec<String>,
    destination_dir: String,
) -> CommandResult<()> {
    if server_id.is_empty() || source_paths.is_empty() || destination_dir.is_empty() {
        return Err(CommandError::Validation("Server ID, source paths, and destination directory required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let dest_clean = destination_dir.replace('"', "\\\"");
    let mut src_escaped = Vec::new();
    for p in &source_paths {
        src_escaped.push(format!("\"{}\"", p.replace('"', "\\\"")));
    }

    let script = format!(
        r#"
DEST="{}"
mkdir -p "$DEST" 2>/dev/null || true
if cp -r -t "$DEST" {} 2>/dev/null; then
    exit 0
else
    for src in {}; do
        cp -r "$src" "$DEST/"
    done
fi
"#,
        dest_clean,
        src_escaped.join(" "),
        src_escaped.join(" ")
    );

    let mut hints: Vec<&str> = source_paths.iter().map(|s| s.as_str()).collect();
    hints.push(&destination_dir);
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &hints, &script, 60).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::COPY_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", source_paths.join(", "), destination_dir)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Creates a duplicate copy of a remote file or directory in place
#[tauri::command]
pub async fn duplicate_remote_path(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source_path: String,
) -> CommandResult<String> {
    if server_id.is_empty() || source_path.is_empty() {
        return Err(CommandError::Validation("Server ID and source path required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let src_clean = source_path.replace('"', "\\\"");
    let script = format!(
        r#"
P="{}"
if [ ! -e "$P" ]; then
    echo "ERROR: Source path does not exist" >&2
    exit 1
fi

DIR=$(dirname "$P")
BASE=$(basename "$P")

if [ -d "$P" ]; then
    C=1
    NEW_PATH="$DIR/${{BASE}}_copy"
    while [ -e "$NEW_PATH" ]; do
        C=$((C+1))
        NEW_PATH="$DIR/${{BASE}}_copy_$C"
    done
    cp -r "$P" "$NEW_PATH" && echo "$NEW_PATH"
else
    EXT="${{BASE##*.}}"
    NAME="${{BASE%.*}}"
    if [ "$EXT" = "$BASE" ] || [ -z "$EXT" ]; then
        C=1
        NEW_PATH="$DIR/${{BASE}}_copy"
        while [ -e "$NEW_PATH" ]; do
            C=$((C+1))
            NEW_PATH="$DIR/${{BASE}}_copy_$C"
        done
    else
        C=1
        NEW_PATH="$DIR/${{NAME}}_copy.$EXT"
        while [ -e "$NEW_PATH" ]; do
            C=$((C+1))
            NEW_PATH="$DIR/${{NAME}}_copy_${{C}}.$EXT"
        done
    fi
    cp -r "$P" "$NEW_PATH" && echo "$NEW_PATH"
fi
"#,
        src_clean
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&source_path], &script, 45).await?;
    let new_path = output.trim().lines().last().unwrap_or("").trim().to_string();

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DUPLICATE_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", source_path, new_path)),
            status: "success".into(),
            detail: None,
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    Ok(new_path)
}

/// Compresses selected remote files or directories into a target archive (.zip or .tar.gz)
#[tauri::command]
pub async fn compress_remote_paths(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source_paths: Vec<String>,
    destination_path: String,
    archive_type: String,
) -> CommandResult<()> {
    if server_id.is_empty() || source_paths.is_empty() || destination_path.is_empty() {
        return Err(CommandError::Validation("Server ID, sources, and destination archive required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let dest_clean = destination_path.replace('"', "\\\"");
    let mut src_escaped = Vec::new();
    for p in &source_paths {
        src_escaped.push(format!("\"{}\"", p.replace('"', "\\\"")));
    }

    let is_zip = archive_type.eq_ignore_ascii_case("zip") || destination_path.ends_with(".zip");

    let script = if is_zip {
        format!(
            r#"
DEST="{}"
DESTDIR=$(dirname "$DEST")
mkdir -p "$DESTDIR" 2>/dev/null || true

if command -v zip >/dev/null 2>&1; then
    zip -r -q "$DEST" {}
elif command -v python3 >/dev/null 2>&1; then
    python3 -c '
import zipfile, os, sys
dest = sys.argv[1]
sources = sys.argv[2:]
with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
    for src in sources:
        if os.path.isdir(src):
            base_dir = os.path.dirname(os.path.abspath(src))
            for root, dirs, files in os.walk(src):
                for f in files:
                    full = os.path.join(root, f)
                    rel = os.path.relpath(full, base_dir)
                    zf.write(full, rel)
        elif os.path.isfile(src):
            zf.write(src, os.path.basename(src))
' "$DEST" {}
else
    tar -czf "$DEST.tar.gz" {}
fi
"#,
            dest_clean,
            src_escaped.join(" "),
            src_escaped.join(" "),
            src_escaped.join(" ")
        )
    } else {
        format!(
            r#"
DEST="{}"
DESTDIR=$(dirname "$DEST")
mkdir -p "$DESTDIR" 2>/dev/null || true
tar -czf "$DEST" {}
"#,
            dest_clean,
            src_escaped.join(" ")
        )
    };

    let mut hints: Vec<&str> = source_paths.iter().map(|s| s.as_str()).collect();
    hints.push(&destination_path);
    let output = exec_file_cmd(&mut session, &state.db, &server_id, &hints, &script, 120).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::COMPRESS_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", source_paths.join(", "), destination_path)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

/// Extracts an archive (.zip, .tar.gz, .tgz, .tar.bz2, .tar.xz, .tar) into a destination directory
#[tauri::command]
pub async fn extract_remote_archive(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    archive_path: String,
    destination_dir: String,
) -> CommandResult<()> {
    if server_id.is_empty() || archive_path.is_empty() || destination_dir.is_empty() {
        return Err(CommandError::Validation("Server ID, archive path, and destination directory required".into()));
    }

    let start = Instant::now();
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let archive_clean = archive_path.replace('"', "\\\"");
    let dest_clean = destination_dir.replace('"', "\\\"");

    let script = format!(
        r#"
ARCHIVE="{}"
DEST="{}"
mkdir -p "$DEST" 2>/dev/null || true

case "$ARCHIVE" in
    *.tar.gz|*.tgz)
        tar -xzf "$ARCHIVE" -C "$DEST"
        ;;
    *.tar.bz2|*.tbz2)
        tar -xjf "$ARCHIVE" -C "$DEST"
        ;;
    *.tar.xz|*.txz)
        tar -xJf "$ARCHIVE" -C "$DEST"
        ;;
    *.tar)
        tar -xf "$ARCHIVE" -C "$DEST"
        ;;
    *.zip)
        if command -v unzip >/dev/null 2>&1; then
            unzip -q -o "$ARCHIVE" -d "$DEST"
        elif command -v python3 >/dev/null 2>&1; then
            python3 -c '
import zipfile, sys
zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])
' "$ARCHIVE" "$DEST"
        else
            echo "Neither unzip nor python3 found" >&2
            exit 1
        fi
        ;;
    *.gz)
        gunzip -c "$ARCHIVE" > "$DEST/$(basename "$ARCHIVE" .gz)"
        ;;
    *)
        tar -xf "$ARCHIVE" -C "$DEST" 2>/dev/null || unzip -q -o "$ARCHIVE" -d "$DEST"
        ;;
esac
"#,
        archive_clean,
        dest_clean
    );

    let output = exec_file_cmd(&mut session, &state.db, &server_id, &[&archive_path, &destination_dir], &script, 120).await;

    if let Ok(conn) = state.db.lock() {
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::EXTRACT_REMOTE_PATH.into(),
            target: Some(format!("{} -> {}", archive_path, destination_dir)),
            status: if output.is_ok() { "success".into() } else { "failed".into() },
            detail: output.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
    }

    output.map(|_| ())
}

