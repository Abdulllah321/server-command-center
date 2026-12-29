use std::time::Instant;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::time::Duration;

use crate::AppState;
use crate::db::{log_activity, ActivityEntry};
use crate::error::{CommandError, CommandResult};
use crate::secrets::redact::redact_secrets;
use crate::ssh::sudo::{exec_privileged_bash, resolve_sudo_context};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApacheSite {
    pub name: String,
    pub path: String,
    pub is_enabled: bool,
    pub server_names: Vec<String>,
    pub document_root: String,
    pub proxy_pass: String,
    pub has_ssl: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApacheOverview {
    pub installed: bool,
    pub service_status: String,
    pub version: String,
    pub sites: Vec<ApacheSite>,
    pub enabled_modules: Vec<String>,
}

fn validate_site_name(name: &str) -> CommandResult<String> {
    let clean = name.trim();
    if clean.is_empty()
        || clean.contains("..")
        || clean.contains('/')
        || clean.contains('\\')
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
    {
        return Err(CommandError::InvalidInput(
            "Invalid site config name (use letters, numbers, dots, hyphens, underscores)".into(),
        ));
    }
    Ok(clean.to_string())
}

#[tauri::command]
pub async fn get_apache_status_and_sites(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<ApacheOverview> {
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = r#"
INSTALLED="0"
SVC="not-installed"
VER=""
if command -v apache2 >/dev/null 2>&1 || command -v apache2ctl >/dev/null 2>&1; then
  INSTALLED="1"
  SVC=$(systemctl is-active apache2 2>/dev/null || echo "inactive")
  VER=$(apache2 -v 2>/dev/null | head -n1 | sed 's/Server version: //')
elif command -v httpd >/dev/null 2>&1; then
  INSTALLED="1"
  SVC=$(systemctl is-active httpd 2>/dev/null || echo "inactive")
  VER=$(httpd -v 2>/dev/null | head -n1 | sed 's/Server version: //')
fi

MODS=""
if [ "$INSTALLED" = "1" ] && command -v apache2ctl >/dev/null 2>&1; then
  MODS=$(apache2ctl -M 2>/dev/null | awk '/_module/ {sub(/_module$/,"",$1); print $1}' | paste -sd ',' - || true)
fi

printf "META\t%s\t%s\t%s\t%s\n" "$INSTALLED" "$SVC" "$VER" "$MODS"

if [ -d /etc/apache2/sites-available ]; then
  for f in /etc/apache2/sites-available/*.conf; do
    [ -f "$f" ] || continue
    NAME=$(basename "$f")
    ENABLED="0"
    [ -e "/etc/apache2/sites-enabled/$NAME" ] && ENABLED="1"
    SNAMES=$(grep -iE '^\s*(ServerName|ServerAlias)\s+' "$f" 2>/dev/null | awk '{for(i=2;i<=NF;i++) printf "%s ", $i}' | sed 's/ $//')
    DOCROOT=$(grep -iE '^\s*DocumentRoot\s+' "$f" 2>/dev/null | head -n1 | awk '{print $2}' | tr -d '"')
    PROXY=$(grep -iE '^\s*ProxyPass\s+' "$f" 2>/dev/null | head -n1 | awk '{print $3}')
    SSL="0"
    grep -qiE 'SSLEngine\s+on|443' "$f" 2>/dev/null && SSL="1"
    printf "SITE\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n" "$NAME" "$f" "$ENABLED" "$SNAMES" "$DOCROOT" "$PROXY" "$SSL"
  done
fi
"#;

    let out = exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(20)).await?;

    let mut overview = ApacheOverview {
        installed: false,
        service_status: "not-installed".into(),
        version: String::new(),
        sites: Vec::new(),
        enabled_modules: Vec::new(),
    };

    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        match parts.first().copied() {
            Some("META") if parts.len() >= 5 => {
                overview.installed = parts[1] == "1";
                overview.service_status = parts[2].to_string();
                overview.version = parts[3].trim().to_string();
                overview.enabled_modules = parts[4]
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            Some("SITE") if parts.len() >= 8 => {
                overview.sites.push(ApacheSite {
                    name: parts[1].to_string(),
                    path: parts[2].to_string(),
                    is_enabled: parts[3] == "1",
                    server_names: parts[4]
                        .split_whitespace()
                        .map(String::from)
                        .collect(),
                    document_root: parts[5].to_string(),
                    proxy_pass: parts[6].to_string(),
                    has_ssl: parts[7] == "1",
                });
            }
            _ => {}
        }
    }

    Ok(overview)
}

#[tauri::command]
pub async fn get_apache_config(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    site_name: String,
) -> CommandResult<String> {
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_site = validate_site_name(&site_name)?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = format!("cat \"/etc/apache2/sites-available/{}\"", clean_site);
    let out = exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(15)).await?;
    if out.exit_status.unwrap_or(1) != 0 {
        return Err(CommandError::NotFound(format!(
            "Failed to read Apache site config '{}': {}",
            clean_site,
            out.stderr.trim()
        )));
    }
    Ok(out.stdout)
}

#[tauri::command]
pub async fn save_apache_config(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    site_name: String,
    content: String,
    enable_after_save: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let mut clean_site = validate_site_name(&site_name)?;
    if !clean_site.ends_with(".conf") {
        clean_site.push_str(".conf");
    }

    let b64 = B64.encode(content.as_bytes());
    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
TARGET="/etc/apache2/sites-available/{site}"
BAK="/tmp/apache_{site}.bak"
[ -f "$TARGET" ] && cp "$TARGET" "$BAK" || rm -f "$BAK"

printf "%s" "{b64}" | base64 -d > "$TARGET"
if [ "{enable}" = "1" ]; then
  a2ensite "{site}" >/dev/null 2>&1 || true
fi

if ! apache2ctl configtest 2>&1; then
  if [ -f "$BAK" ]; then
    mv "$BAK" "$TARGET"
  else
    a2dissite "{site}" >/dev/null 2>&1 || true
    rm -f "$TARGET"
  fi
  echo "APACHE_SYNTAX_ERROR" >&2
  exit 1
fi

rm -f "$BAK"
systemctl reload apache2
echo "APACHE_SAVED"
"#,
        site = clean_site,
        b64 = b64,
        enable = if enable_after_save { "1" } else { "0" },
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(30)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Saved & validated Apache config {} (reloaded)", clean_site))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Apache config validation failed (reverted): {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "SAVE_APACHE_CONFIG".into(),
                target: Some(clean_site),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn toggle_apache_site(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    site_name: String,
    enable: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_site = validate_site_name(&site_name)?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let cmd_verb = if enable { "a2ensite" } else { "a2dissite" };
    let script = format!(
        "set -euo pipefail; {verb} \"{site}\" && apache2ctl configtest && systemctl reload apache2",
        verb = cmd_verb,
        site = clean_site,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(25)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok(format!(
            "Apache site {} {} and reloaded",
            clean_site,
            if enable { "enabled" } else { "disabled" }
        )),
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to toggle Apache site: {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "TOGGLE_APACHE_SITE".into(),
                target: Some(clean_site),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn test_apache_config(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<String> {
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let out = exec_privileged_bash(&mut session, &sudo, "apache2ctl configtest 2>&1", Duration::from_secs(15)).await?;
    Ok(redact_secrets(out.combined().trim()))
}

#[tauri::command]
pub async fn reload_apache(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, "apache2ctl configtest && systemctl reload apache2", Duration::from_secs(20)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok("Apache2 reloaded cleanly".into()),
        Ok(o) => Err(CommandError::Internal(format!(
            "Apache reload failed: {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "RELOAD_APACHE".into(),
                target: Some("apache2".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn toggle_apache_module(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    module_name: String,
    enable: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let allowed = ["rewrite", "ssl", "proxy", "proxy_http", "proxy_wstunnel", "headers", "deflate", "expires"];
    let clean_mod = module_name.trim().to_ascii_lowercase();
    if !allowed.contains(&clean_mod.as_str()) {
        return Err(CommandError::InvalidInput(format!(
            "Unsupported Apache module '{}'",
            clean_mod
        )));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let verb = if enable { "a2enmod" } else { "a2dismod" };
    let script = format!("set -euo pipefail; {verb} {m} && systemctl restart apache2", verb = verb, m = clean_mod);

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(30)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok(format!(
            "Apache module '{}' {} & Apache restarted",
            clean_mod,
            if enable { "enabled" } else { "disabled" }
        )),
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to toggle Apache module: {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "TOGGLE_APACHE_MODULE".into(),
                target: Some(clean_mod),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn issue_apache_ssl(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    domain: String,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    let clean_domain = domain.trim().to_ascii_lowercase();
    if clean_server.is_empty()
        || clean_domain.is_empty()
        || !clean_domain.contains('.')
        || !clean_domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(CommandError::InvalidInput("Valid Server ID and domain are required".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if ! command -v certbot >/dev/null 2>&1 || ! dpkg -s python3-certbot-apache >/dev/null 2>&1; then
  apt-get update -qq && apt-get install -y -qq certbot python3-certbot-apache
fi
certbot --apache -d "{dom}" --non-interactive --agree-tos --register-unsafely-without-email --redirect
"#,
        dom = clean_domain
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(90)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Issued Let's Encrypt HTTPS certificate for {} (Apache)", clean_domain))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Certbot Apache SSL failed: {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "ISSUE_APACHE_SSL".into(),
                target: Some(clean_domain),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}
