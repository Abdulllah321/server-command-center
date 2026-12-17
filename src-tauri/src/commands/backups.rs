use base64::engine::general_purpose::STANDARD as b64;
use base64::Engine as _;
use std::fmt;
use zeroize::Zeroize;
use crate::AppState;
use crate::error::{CommandError, CommandResult};
use crate::db::{log_activity, ActivityEntry, actions};
use crate::commands::confirmation::consume_token;
use crate::ssh::sudo::{exec_privileged_bash, resolve_sudo_context, stream_privileged_file};
use serde::{Deserialize, Serialize};
use uuid::Uuid;
use std::time::Instant;
use russh::ChannelMsg;
use tokio::time::{timeout, Duration};
use tokio::io::AsyncWriteExt;
use tauri::Manager;
use crate::ssh::client::SshClientHandler;
use russh::client::Handle;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRecord {
    pub id: String,
    pub server_id: String,
    pub target: String,
    pub destination: String,
    pub size_bytes: Option<i64>,
    pub status: String,
    pub created_at: String,
    #[serde(default)]
    pub cloud_uploaded: bool,
    #[serde(default)]
    pub cloud_provider: Option<String>,
    #[serde(default)]
    pub cloud_remote_path: Option<String>,
    #[serde(default)]
    pub cloud_uploaded_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadBackupResult {
    pub local_path: String,
    pub bytes_written: u64,
}

#[derive(Deserialize)]
pub struct CreateBackupOptions {
    pub target_type: String, // "postgres", "mysql", "redis", "directory", "custom"
    pub target_name: String,
    pub destination_dir: Option<String>,
    pub db_user: Option<String>,
    pub db_password: Option<String>,
    pub db_host: Option<String>,
    pub db_port: Option<u16>,
    pub custom_command: Option<String>,
}

impl fmt::Debug for CreateBackupOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreateBackupOptions")
            .field("target_type", &self.target_type)
            .field("target_name", &self.target_name)
            .field("destination_dir", &self.destination_dir)
            .field("db_user", &self.db_user)
            .field("db_password", &self.db_password.as_ref().map(|_| "***REDACTED***"))
            .field("db_host", &self.db_host)
            .field("db_port", &self.db_port)
            .finish()
    }
}

fn redact_non_empty_secrets(raw: &str, extra_secrets: &[&str]) -> String {
    let mut cleaned = raw.to_string();
    for secret in extra_secrets {
        let trimmed = secret.trim();
        if !trimmed.is_empty() {
            cleaned = cleaned.replace(trimmed, "***REDACTED***");
        }
    }
    crate::secrets::redact::redact_secrets(&cleaned).trim().to_string()
}

fn sanitize_backup_error_with_secrets(
    raw: &str,
    sudo: &crate::ssh::sudo::ResolvedSudo,
    extra_secrets: &[&str],
) -> String {
    let cleaned = sudo.sanitize_text(raw);
    redact_non_empty_secrets(&cleaned, extra_secrets)
}

fn sanitize_backup_error(raw: &str, sudo: &crate::ssh::sudo::ResolvedSudo, db_pass: Option<&str>) -> String {
    match db_pass {
        Some(p) if !p.trim().is_empty() => sanitize_backup_error_with_secrets(raw, sudo, &[p]),
        _ => sanitize_backup_error_with_secrets(raw, sudo, &[]),
    }
}

fn normalize_server_slug(name: &str) -> String {
    let mut slug = String::with_capacity(name.len());
    let mut prev_dash = false;
    for ch in name.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            slug.push(ch);
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "server".to_string()
    } else {
        trimmed
    }
}

fn normalize_dropbox_prefix(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{}", trimmed)
    }
}

fn pg_dump_helpers_bash() -> &'static str {
    r#"
scc_pg_list_dbs() {
    local SQL="SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;"
    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        export PGPASSWORD="$SCC_PASS"
        local H_ARG="${SCC_HOST:-127.0.0.1}"
        local U_ARG="${SCC_USER:-postgres}"
        psql -h "$H_ARG" -p "$SCC_PORT" -U "$U_ARG" -d postgres -Atc "$SQL" 2>/dev/null && return 0
        [ -z "$SCC_HOST" ] && psql -p "$SCC_PORT" -U "$U_ARG" -d postgres -Atc "$SQL" 2>/dev/null && return 0
        return 1
    fi
    if [ -n "$SCC_USER" ] && command -v psql >/dev/null 2>&1; then
        if id -u "$SCC_USER" >/dev/null 2>&1; then
            if command -v sudo >/dev/null 2>&1; then
                (cd /tmp && sudo -n -u "$SCC_USER" psql -p "$SCC_PORT" -d postgres -Atc "$SQL") 2>/dev/null && return 0
            fi
            if [ "$(id -u)" -eq 0 ]; then
                (cd /tmp && su -s /bin/bash "$SCC_USER" -c "psql -p \"$SCC_PORT\" -d postgres -Atc \"$SQL\"") 2>/dev/null && return 0
            fi
        fi
        psql -p "$SCC_PORT" -U "$SCC_USER" -d postgres -Atc "$SQL" 2>/dev/null && return 0
    fi
    if command -v psql >/dev/null 2>&1 && id -u postgres >/dev/null 2>&1; then
        if command -v sudo >/dev/null 2>&1; then
            (cd /tmp && sudo -n -u postgres psql -p "$SCC_PORT" -d postgres -Atc "$SQL") 2>/dev/null && return 0
        fi
        if [ "$(id -u)" -eq 0 ]; then
            (cd /tmp && su -s /bin/bash postgres -c "psql -p \"$SCC_PORT\" -d postgres -Atc \"$SQL\"") 2>/dev/null && return 0
        fi
    fi
    if command -v psql >/dev/null 2>&1; then
        psql -p "$SCC_PORT" -d postgres -Atc "$SQL" 2>/dev/null && return 0
    fi
    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
        local DOCKER_PG
        DOCKER_PG=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_PG" ]; then
            local DK_ENV DK_USER DK_PASS
            DK_ENV=$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_PG" 2>/dev/null || true)
            DK_USER="${SCC_USER:-$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_USER=//p' | head -n1)}"
            DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1)
            [ -z "$DK_USER" ] && DK_USER="postgres"
            $DKR exec -e PGPASSWORD="$DK_PASS" "$DOCKER_PG" psql -U "$DK_USER" -d postgres -Atc "$SQL" 2>/dev/null && return 0
        fi
    fi
    return 1
}

scc_pg_dump_one() {
    local TARGET_DB="$1"
    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        export PGPASSWORD="$SCC_PASS"
        local H_ARG="${SCC_HOST:-127.0.0.1}"
        local U_ARG="${SCC_USER:-postgres}"
        pg_dump -h "$H_ARG" -p "$SCC_PORT" -U "$U_ARG" "$TARGET_DB" && return 0
        if [ -z "$SCC_HOST" ]; then
            pg_dump -p "$SCC_PORT" -U "$U_ARG" "$TARGET_DB" && return 0
        fi
        return 1
    fi
    if [ -n "$SCC_USER" ] && command -v pg_dump >/dev/null 2>&1; then
        if id -u "$SCC_USER" >/dev/null 2>&1; then
            if command -v sudo >/dev/null 2>&1; then
                (cd /tmp && sudo -n -u "$SCC_USER" pg_dump -p "$SCC_PORT" "$TARGET_DB") && return 0
            fi
            if [ "$(id -u)" -eq 0 ]; then
                (cd /tmp && su -s /bin/bash "$SCC_USER" -c "pg_dump -p \"$SCC_PORT\" \"$TARGET_DB\"") && return 0
            fi
        fi
        pg_dump -p "$SCC_PORT" -U "$SCC_USER" "$TARGET_DB" 2>/dev/null && return 0
    fi
    if command -v pg_dump >/dev/null 2>&1 && id -u postgres >/dev/null 2>&1; then
        if command -v sudo >/dev/null 2>&1; then
            (cd /tmp && sudo -n -u postgres pg_dump -p "$SCC_PORT" "$TARGET_DB") && return 0
        fi
        if [ "$(id -u)" -eq 0 ]; then
            (cd /tmp && su -s /bin/bash postgres -c "pg_dump -p \"$SCC_PORT\" \"$TARGET_DB\"") && return 0
        fi
    fi
    if command -v pg_dump >/dev/null 2>&1; then
        pg_dump -p "$SCC_PORT" "$TARGET_DB" 2>/dev/null && return 0
    fi
    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
        local DOCKER_PG
        DOCKER_PG=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_PG" ]; then
            local DK_ENV DK_USER DK_PASS
            DK_ENV=$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_PG" 2>/dev/null || true)
            DK_USER="${SCC_USER:-$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_USER=//p' | head -n1)}"
            DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1)
            [ -z "$DK_USER" ] && DK_USER="postgres"
            $DKR exec -e PGPASSWORD="$DK_PASS" "$DOCKER_PG" pg_dump -U "$DK_USER" "$TARGET_DB" && return 0
        fi
    fi
    pg_dump -p "$SCC_PORT" -U "${SCC_USER:-postgres}" "$TARGET_DB"
}
"#
}

fn mysql_dump_helpers_bash() -> &'static str {
    r#"
scc_mysql_list_dbs() {
    local SQL="SHOW DATABASES;"
    local MY_BIN
    MY_BIN=$(command -v mysql || command -v mariadb || true)
    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        if [ -n "$MY_BIN" ]; then
            MYSQL_PWD="$SCC_PASS" "$MY_BIN" -N -B -u "${SCC_USER:-root}" ${SCC_HOST:+-h "$SCC_HOST"} -P "$SCC_PORT" -e "$SQL" 2>/dev/null && return 0
            [ -z "$SCC_HOST" ] && MYSQL_PWD="$SCC_PASS" "$MY_BIN" -N -B -u "${SCC_USER:-root}" -h 127.0.0.1 -P "$SCC_PORT" -e "$SQL" 2>/dev/null && return 0
        fi
        return 1
    fi
    if [ -n "$MY_BIN" ]; then
        if [ -r /etc/mysql/debian.cnf ]; then
            "$MY_BIN" --defaults-file=/etc/mysql/debian.cnf -N -B -e "$SQL" 2>/dev/null && return 0
        fi
        if command -v sudo >/dev/null 2>&1; then
            sudo -n "$MY_BIN" --defaults-file=/etc/mysql/debian.cnf -N -B -e "$SQL" 2>/dev/null && return 0
            sudo -n "$MY_BIN" -N -B -P "$SCC_PORT" -e "$SQL" 2>/dev/null && return 0
        fi
        "$MY_BIN" -N -B -u "${SCC_USER:-root}" -P "$SCC_PORT" -e "$SQL" 2>/dev/null && return 0
    fi
    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
        local DOCKER_MY
        DOCKER_MY=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_MY" ]; then
            local DK_ENV DK_PASS DK_USER
            DK_ENV=$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_MY" 2>/dev/null || true)
            DK_PASS="${SCC_PASS:-$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_ROOT_PASSWORD=//p' -e 's/^MARIADB_ROOT_PASSWORD=//p' | head -n1)}"
            DK_USER="root"
            if [ -z "$DK_PASS" ]; then
                DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_PASSWORD=//p' -e 's/^MARIADB_PASSWORD=//p' | head -n1)
                local ALT_U
                ALT_U=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_USER=//p' -e 's/^MARIADB_USER=//p' | head -n1)
                [ -n "$ALT_U" ] && DK_USER="$ALT_U"
            fi
            [ -n "$SCC_USER" ] && DK_USER="$SCC_USER"
            $DKR exec -e MYSQL_PWD="$DK_PASS" "$DOCKER_MY" sh -c 'BIN=$(command -v mysql || command -v mariadb); "$BIN" -N -B -u "$1" -e "$2"' _ "$DK_USER" "$SQL" 2>/dev/null && return 0
        fi
    fi
    return 1
}

scc_mysql_dump_one() {
    local TARGET_DB="$1"
    local DUMP_BIN
    DUMP_BIN=$(command -v mysqldump || command -v mariadb-dump || true)
    local FLAGS="--skip-lock-tables --single-transaction --routines --triggers --no-tablespaces"
    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        if [ -n "$DUMP_BIN" ]; then
            MYSQL_PWD="$SCC_PASS" "$DUMP_BIN" $FLAGS -u "${SCC_USER:-root}" ${SCC_HOST:+-h "$SCC_HOST"} -P "$SCC_PORT" "$TARGET_DB" && return 0
            [ -z "$SCC_HOST" ] && MYSQL_PWD="$SCC_PASS" "$DUMP_BIN" $FLAGS -u "${SCC_USER:-root}" -h 127.0.0.1 -P "$SCC_PORT" "$TARGET_DB" && return 0
        fi
        return 1
    fi
    if [ -n "$DUMP_BIN" ]; then
        if [ -r /etc/mysql/debian.cnf ]; then
            "$DUMP_BIN" --defaults-file=/etc/mysql/debian.cnf $FLAGS "$TARGET_DB" && return 0
        fi
        if command -v sudo >/dev/null 2>&1; then
            sudo -n "$DUMP_BIN" --defaults-file=/etc/mysql/debian.cnf $FLAGS "$TARGET_DB" 2>/dev/null && return 0
            sudo -n "$DUMP_BIN" $FLAGS -P "$SCC_PORT" "$TARGET_DB" 2>/dev/null && return 0
        fi
        "$DUMP_BIN" $FLAGS -u "${SCC_USER:-root}" -P "$SCC_PORT" "$TARGET_DB" 2>/dev/null && return 0
    fi
    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
        local DOCKER_MY
        DOCKER_MY=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_MY" ]; then
            local DK_ENV DK_PASS DK_USER
            DK_ENV=$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_MY" 2>/dev/null || true)
            DK_PASS="${SCC_PASS:-$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_ROOT_PASSWORD=//p' -e 's/^MARIADB_ROOT_PASSWORD=//p' | head -n1)}"
            DK_USER="root"
            if [ -z "$DK_PASS" ]; then
                DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_PASSWORD=//p' -e 's/^MARIADB_PASSWORD=//p' | head -n1)
                local ALT_U
                ALT_U=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_USER=//p' -e 's/^MARIADB_USER=//p' | head -n1)
                [ -n "$ALT_U" ] && DK_USER="$ALT_U"
            fi
            [ -n "$SCC_USER" ] && DK_USER="$SCC_USER"
            $DKR exec -e MYSQL_PWD="$DK_PASS" "$DOCKER_MY" sh -c 'BIN=$(command -v mysqldump || command -v mariadb-dump); "$BIN" --skip-lock-tables --single-transaction --routines --triggers --no-tablespaces -u "$1" "$2"' _ "$DK_USER" "$TARGET_DB" && return 0
        fi
    fi
    "${DUMP_BIN:-mysqldump}" $FLAGS -u "${SCC_USER:-root}" -P "$SCC_PORT" "$TARGET_DB"
}
"#
}

#[derive(Debug, Default)]
pub struct SshCommandOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_status: Option<u32>,
}

async fn exec_ssh_command_full(
    session: &mut Handle<SshClientHandler>,
    cmd: &str,
    timeout_duration: Duration,
) -> Result<SshCommandOutput, CommandError> {
    let mut channel = session.channel_open_session().await
        .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {}", e)))?;

    channel.exec(true, cmd).await
        .map_err(|e| CommandError::Internal(format!("Failed to exec command '{}': {}", cmd, e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code = None;
    
    loop {
        let msg_future = channel.wait();
        let msg_opt = match timeout(timeout_duration, msg_future).await {
            Ok(opt) => opt,
            Err(_) => {
                let _ = channel.close().await;
                return Err(CommandError::Internal("SSH command timed out".into()));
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
            Some(ChannelMsg::Close) | None => {
                break;
            }
            _ => {}
        }
    }
    
    let _ = channel.close().await;
    if exit_code.is_none() {
        exit_code = Some(0);
    }
    Ok(SshCommandOutput { stdout, stderr, exit_status: exit_code })
}

#[tauri::command]
pub async fn list_backups(
    state: tauri::State<'_, AppState>,
    server_id: String,
) -> CommandResult<Vec<BackupRecord>> {
    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, server_id, target, destination, size_bytes, status, created_at,
                cloud_uploaded, cloud_provider, cloud_remote_path, cloud_uploaded_at
         FROM backups
         WHERE server_id = ?1
         ORDER BY created_at DESC"
    ).map_err(|e| CommandError::Database(e.to_string()))?;

    let rows = stmt.query_map([&server_id], |row| {
        let is_uploaded_val: i32 = row.get(7).unwrap_or(0);
        Ok(BackupRecord {
            id: row.get(0)?,
            server_id: row.get(1)?,
            target: row.get(2)?,
            destination: row.get(3)?,
            size_bytes: row.get(4)?,
            status: row.get(5)?,
            created_at: row.get(6)?,
            cloud_uploaded: is_uploaded_val == 1,
            cloud_provider: row.get(8).unwrap_or(None),
            cloud_remote_path: row.get(9).unwrap_or(None),
            cloud_uploaded_at: row.get(10).unwrap_or(None),
        })
    }).map_err(|e| CommandError::Database(e.to_string()))?;

    let mut results = Vec::new();
    for r in rows {
        if let Ok(mut item) = r {
            // Retroactively detect cloud sync from activity log if not flagged in DB yet
            if !item.cloud_uploaded {
                if let Ok(mut act_stmt) = conn.prepare(
                    "SELECT detail, created_at FROM activity_log 
                     WHERE action = ?1 AND target = ?2 AND status = 'success' 
                     ORDER BY rowid DESC LIMIT 1"
                ) {
                    if let Ok(row) = act_stmt.query_row(rusqlite::params![actions::UPLOAD_BACKUP_CLOUD, item.destination], |r| {
                        Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?))
                    }) {
                        if let Some(detail) = row.0 {
                            item.cloud_uploaded = true;
                            if detail.to_lowercase().contains("dropbox") {
                                item.cloud_provider = Some("dropbox".into());
                            } else {
                                item.cloud_provider = Some("s3".into());
                            }
                            if let Some(idx) = detail.find("at ") {
                                item.cloud_remote_path = Some(detail[idx + 3..].trim().to_string());
                            }
                            item.cloud_uploaded_at = row.1;
                        }
                    }
                }
            }
            results.push(item);
        }
    }

    Ok(results)
}

#[tauri::command]
pub async fn create_backup(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    options: CreateBackupOptions,
) -> CommandResult<BackupRecord> {
    let target_type = options.target_type.trim().to_string();
    let effective_target_name = if target_type == "all_mysql" && options.target_name.trim().is_empty() {
        "All MySQL Databases".to_string()
    } else if target_type == "all_postgres" && options.target_name.trim().is_empty() {
        "All PostgreSQL Databases".to_string()
    } else {
        options.target_name.trim().to_string()
    };

    if effective_target_name.is_empty() {
        return Err(CommandError::Validation("Target name/path cannot be empty".into()));
    }

    let backup_id = Uuid::new_v4().to_string();
    let dest_dir = options.destination_dir.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("/var/backups");
    let timestamp_str = chrono::Utc::now().format("%Y%m%d_%H%M%S").to_string();
    let sanitized_target = effective_target_name.replace(['/', '\\', ' '], "_");

    let dest_file = match target_type.as_str() {
        "postgres" => format!("{}/pg_{}_{}.sql.gz", dest_dir.trim_end_matches('/'), sanitized_target, timestamp_str),
        "all_postgres" => format!("{}/all_postgres_{}.tar.gz", dest_dir.trim_end_matches('/'), timestamp_str),
        "mysql" => format!("{}/mysql_{}_{}.sql.gz", dest_dir.trim_end_matches('/'), sanitized_target, timestamp_str),
        "all_mysql" => format!("{}/all_mysql_{}.tar.gz", dest_dir.trim_end_matches('/'), timestamp_str),
        "redis" => format!("{}/redis_{}_{}.rdb", dest_dir.trim_end_matches('/'), sanitized_target, timestamp_str),
        _ => format!("{}/backup_{}_{}.tar.gz", dest_dir.trim_end_matches('/'), sanitized_target, timestamp_str),
    };

    let start_time = Instant::now();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let mut pass_for_redact = options.db_password.clone().unwrap_or_default();

    // 1. Acquire pooled SSH session
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // 2. Build self-contained base64-decoded backup script (executed with root elevation when needed)
    let default_port = match target_type.as_str() {
        "mysql" | "all_mysql" => 3306,
        "redis" => 6379,
        _ => 5432,
    };
    let port_num = options.db_port.unwrap_or(default_port);
    let user_b64 = b64.encode(options.db_user.as_deref().unwrap_or("").trim().as_bytes());
    let pass_b64 = b64.encode(options.db_password.as_deref().unwrap_or("").trim().as_bytes());
    let host_b64 = b64.encode(options.db_host.as_deref().unwrap_or("").trim().as_bytes());
    let dest_dir_b64 = b64.encode(dest_dir.trim().as_bytes());
    let dest_file_b64 = b64.encode(dest_file.as_bytes());
    let stage_dir_b64 = b64.encode(format!("{}/.scc_stage_{}", dest_dir.trim_end_matches('/'), backup_id).as_bytes());
    let target_b64 = b64.encode(effective_target_name.as_bytes());
    let custom_raw = options
        .custom_command
        .as_deref()
        .unwrap_or("")
        .replace("{{dest}}", "\"$SCC_DEST_FILE\"");
    let custom_b64 = b64.encode(custom_raw.as_bytes());

    let mode_body = match target_type.as_str() {
        "postgres" => format!(
            "{}\nscc_pg_dump_one \"$SCC_TARGET\" | gzip -c > \"$SCC_DEST_FILE\"\n",
            pg_dump_helpers_bash()
        ),
        "all_postgres" => format!(
            r#"{}
DB_LIST=$(scc_pg_list_dbs | sed '/^[[:space:]]*$/d' || true)
if [ -z "$DB_LIST" ]; then
    echo "ERROR: No user PostgreSQL databases discovered to back up" >&2
    exit 1
fi
mkdir -p "$SCC_STAGE_DIR"
trap 'rm -rf "$SCC_STAGE_DIR"' EXIT
DB_COUNT=0
while IFS= read -r DB_NAME; do
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "Dumping PostgreSQL database: $DB_NAME..."
    scc_pg_dump_one "$DB_NAME" | gzip -c > "$SCC_STAGE_DIR/${{SAFE_DB}}.sql.gz"
    DB_COUNT=$((DB_COUNT + 1))
done <<< "$DB_LIST"
echo "Dumped $DB_COUNT PostgreSQL database(s)."
tar -czf "$SCC_DEST_FILE" -C "$SCC_STAGE_DIR" .
"#,
            pg_dump_helpers_bash()
        ),
        "mysql" => format!(
            "{}\nscc_mysql_dump_one \"$SCC_TARGET\" | gzip -c > \"$SCC_DEST_FILE\"\n",
            mysql_dump_helpers_bash()
        ),
        "all_mysql" => format!(
            r#"{}
DB_LIST=$(scc_mysql_list_dbs | grep -vE '^(Database|information_schema|performance_schema|mysql|sys)$' | sed '/^[[:space:]]*$/d' || true)
if [ -z "$DB_LIST" ]; then
    echo "ERROR: No user MySQL/MariaDB databases discovered to back up" >&2
    exit 1
fi
mkdir -p "$SCC_STAGE_DIR"
trap 'rm -rf "$SCC_STAGE_DIR"' EXIT
DB_COUNT=0
while IFS= read -r DB_NAME; do
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "Dumping MySQL database: $DB_NAME..."
    scc_mysql_dump_one "$DB_NAME" | gzip -c > "$SCC_STAGE_DIR/${{SAFE_DB}}.sql.gz"
    DB_COUNT=$((DB_COUNT + 1))
done <<< "$DB_LIST"
echo "Dumped $DB_COUNT MySQL database(s)."
tar -czf "$SCC_DEST_FILE" -C "$SCC_STAGE_DIR" .
"#,
            mysql_dump_helpers_bash()
        ),
        "redis" => r#"
REDIS_BIN=$(command -v redis-cli || command -v valkey-cli || true)
H_ARG=""
[ -n "$SCC_HOST" ] && H_ARG="-h $SCC_HOST"
if [ -n "$SCC_PASS" ]; then
    export REDISCLI_AUTH="$SCC_PASS"
else
    for CF in /etc/redis/redis.conf /etc/redis.conf /etc/valkey/valkey.conf /etc/redis/valkey.conf; do
        if [ -r "$CF" ]; then
            CONF_PW=$(grep -E '^[[:space:]]*requirepass[[:space:]]+' "$CF" 2>/dev/null | head -n1 | awk '{print $2}' | tr -d '"' | tr -d "'")
            if [ -n "$CONF_PW" ]; then
                export REDISCLI_AUTH="$CONF_PW"
                break
            fi
        fi
    done
fi
[ -n "$REDIS_BIN" ] && "$REDIS_BIN" $H_ARG -p "$SCC_PORT" --no-auth-warning bgsave >/dev/null 2>&1 || true
sleep 2
RDB_FILE=""
for CAND in /var/lib/redis/dump.rdb /var/lib/redis/6379/dump.rdb /var/lib/valkey/dump.rdb; do
    if [ -f "$CAND" ]; then
        RDB_FILE="$CAND"
        break
    fi
done
if [ -n "$RDB_FILE" ]; then
    cp "$RDB_FILE" "$SCC_DEST_FILE"
elif command -v docker >/dev/null 2>&1; then
    DKR="docker"
    ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
    DOCKER_RD=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'redis|valkey|keydb' | cut -f1 | head -n 1)
    if [ -n "$DOCKER_RD" ]; then
        DK_PW="${SCC_PASS:-$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_RD" 2>/dev/null | sed -n 's/^REDIS_PASSWORD=//p' | head -n1)}"
        $DKR exec -e REDISCLI_AUTH="$DK_PW" "$DOCKER_RD" sh -c 'BIN=$(command -v redis-cli || command -v valkey-cli); "$BIN" --no-auth-warning bgsave' >/dev/null 2>&1 || true
        sleep 2
        $DKR cp "$DOCKER_RD:/data/dump.rdb" "$SCC_DEST_FILE" 2>/dev/null || $DKR cp "$DOCKER_RD:/var/lib/redis/dump.rdb" "$SCC_DEST_FILE"
    fi
fi
if [ ! -f "$SCC_DEST_FILE" ] || [ "$(wc -c < "$SCC_DEST_FILE" | tr -d ' ')" -le 10 ]; then
    echo "ERROR: Redis dump.rdb could not be located or copied" >&2
    exit 1
fi
"#.to_string(),
        "directory" => r#"
if [ ! -d "$SCC_TARGET" ]; then
    echo "ERROR: Directory \"$SCC_TARGET\" does not exist or is inaccessible" >&2
    exit 1
fi
tar -czf "$SCC_DEST_FILE" -C "$(dirname "$SCC_TARGET")" "$(basename "$SCC_TARGET")"
"#.to_string(),
        "custom" => r#"
if [ -n "$SCC_CUSTOM_CMD" ]; then
    eval "$SCC_CUSTOM_CMD"
else
    tar -czf "$SCC_DEST_FILE" "$SCC_TARGET"
fi
"#.to_string(),
        _ => r#"
tar -czf "$SCC_DEST_FILE" "$SCC_TARGET"
"#.to_string(),
    };

    let mut dump_script = format!(
        r#"set -e
set -o pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
SCC_USER=$(printf '%s' '{user_b64}' | base64 -d)
SCC_PASS=$(printf '%s' '{pass_b64}' | base64 -d)
SCC_HOST=$(printf '%s' '{host_b64}' | base64 -d)
SCC_PORT='{port_num}'
SCC_DEST_DIR=$(printf '%s' '{dest_dir_b64}' | base64 -d)
SCC_DEST_FILE=$(printf '%s' '{dest_file_b64}' | base64 -d)
SCC_STAGE_DIR=$(printf '%s' '{stage_dir_b64}' | base64 -d)
SCC_TARGET=$(printf '%s' '{target_b64}' | base64 -d)
SCC_CUSTOM_CMD=$(printf '%s' '{custom_b64}' | base64 -d)

mkdir -p "$SCC_DEST_DIR"
{mode_body}
if [ ! -f "$SCC_DEST_FILE" ]; then
    echo "ERROR: Backup archive was not created on disk" >&2
    exit 1
fi
SIZE=$(stat -c %s "$SCC_DEST_FILE" 2>/dev/null || stat -f %z "$SCC_DEST_FILE" 2>/dev/null || wc -c < "$SCC_DEST_FILE" | tr -d " ")
if [ -z "$SIZE" ] || [ "$SIZE" -le 40 ]; then
    rm -f "$SCC_DEST_FILE"
    echo "ERROR: Backup produced 0 data bytes (empty archive). Verify target \"$SCC_TARGET\" exists and is accessible." >&2
    exit 1
fi
echo "SCC_SIZE:$SIZE"
"#
    );

    let exec_res = exec_privileged_bash(&mut session, &sudo, &dump_script, Duration::from_secs(600)).await;
    dump_script.zeroize();

    // 4. Determine file size & validate outcome
    let mut size_bytes = None;
    let mut status = "success";
    let mut error_detail = None;

    match exec_res {
        Ok(out) => {
            if out.exit_status.unwrap_or(0) != 0 {
                status = "failed";
                let combined = out.combined();
                let sanitized = sanitize_backup_error(&combined, &sudo, Some(&pass_for_redact));
                error_detail = Some(if sanitized.is_empty() {
                    format!("Command exited with non-zero exit status {:?}", out.exit_status)
                } else {
                    sanitized
                });
            } else {
                for line in out.stdout.lines() {
                    if let Some(val) = line.trim().strip_prefix("SCC_SIZE:") {
                        if let Ok(bytes) = val.trim().parse::<i64>() {
                            if bytes > 40 {
                                size_bytes = Some(bytes);
                            }
                        }
                    }
                }
                if size_bytes.is_none() {
                    let check_cmd = format!(
                        "DEST=$(printf '%s' '{}' | base64 -d); stat -c %s \"$DEST\" 2>/dev/null || stat -f %z \"$DEST\" 2>/dev/null || wc -c < \"$DEST\"",
                        b64.encode(dest_file.as_bytes())
                    );
                    if let Ok(size_out) = exec_privileged_bash(&mut session, &sudo, &check_cmd, Duration::from_secs(10)).await {
                        if let Ok(bytes) = size_out.stdout.trim().parse::<i64>() {
                            if bytes > 40 {
                                size_bytes = Some(bytes);
                            } else {
                                status = "failed";
                                error_detail = Some("Backup file is empty (<= 40 bytes)".into());
                                let rm_cmd = format!("rm -f \"$(printf '%s' '{}' | base64 -d)\"", b64.encode(dest_file.as_bytes()));
                                let _ = exec_privileged_bash(&mut session, &sudo, &rm_cmd, Duration::from_secs(10)).await;
                            }
                        }
                    }
                }
            }
        }
        Err(e) => {
            status = "failed";
            error_detail = Some(sanitize_backup_error(&e.to_string(), &sudo, Some(&pass_for_redact)));
        }
    }
    pass_for_redact.zeroize();

    let now_iso = chrono::Utc::now().to_rfc3339();

    // 5. Store in DB
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        if status == "success" {
            conn.execute(
                "INSERT INTO backups (id, server_id, target, destination, size_bytes, status, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                rusqlite::params![
                    backup_id,
                    server_id,
                    effective_target_name,
                    dest_file,
                    size_bytes,
                    status,
                    now_iso
                ],
            ).map_err(|e| CommandError::Database(e.to_string()))?;
        }

        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id.clone()),
            action: actions::CREATE_BACKUP.into(),
            target: Some(effective_target_name.clone()),
            status: status.into(),
            detail: error_detail.clone().or_else(|| Some(format!("Created backup: {} ({} bytes)", dest_file, size_bytes.unwrap_or(0)))),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    if status == "failed" {
        let msg = error_detail.unwrap_or_else(|| "Backup command execution failed on remote server".into());
        return Err(CommandError::Internal(msg));
    }

    Ok(BackupRecord {
        id: backup_id,
        server_id,
        target: effective_target_name,
        destination: dest_file,
        size_bytes,
        status: status.into(),
        created_at: now_iso,
        cloud_uploaded: false,
        cloud_provider: None,
        cloud_remote_path: None,
        cloud_uploaded_at: None,
    })
}

#[tauri::command]
pub async fn restore_backup(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    backup_id: String,
    confirmation_token: Option<String>,
) -> CommandResult<()> {
    // 1. Authorize - Verify confirmation token for destructive restore
    consume_token(confirmation_token.as_deref()).await?;

    let start_time = Instant::now();
    let (target, destination) = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut stmt = conn.prepare("SELECT target, destination FROM backups WHERE id = ?1 AND server_id = ?2")
            .map_err(|e| CommandError::Database(e.to_string()))?;
        stmt.query_row([&backup_id, &server_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        }).map_err(|_| CommandError::NotFound(format!("Backup {} not found", backup_id)))?
    };

    // 2. Acquire SSH Session
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // 3. Build restore script (base64-safe, executed via sudo if non-root)
    let dest_b64 = b64.encode(destination.as_bytes());
    let target_b64 = b64.encode(target.as_bytes());
    let restore_body = if destination.ends_with(".sql.gz") {
        if destination.contains("pg_") {
            r#"
if command -v sudo >/dev/null 2>&1 && id -u postgres >/dev/null 2>&1; then
    gunzip -c "$SCC_DEST" | sudo -n -u postgres psql "$SCC_TARGET"
elif [ "$(id -u)" -eq 0 ] && id -u postgres >/dev/null 2>&1; then
    gunzip -c "$SCC_DEST" | su -s /bin/bash postgres -c "psql \"$SCC_TARGET\""
elif command -v docker >/dev/null 2>&1 && [ -n "$(docker ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)" ]; then
    D_PG=$(docker ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)
    DK_ENV=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$D_PG" 2>/dev/null || true)
    DK_USER=$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_USER=//p' | head -n1)
    DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1)
    gunzip -c "$SCC_DEST" | docker exec -i -e PGPASSWORD="$DK_PASS" "$D_PG" psql -U "${DK_USER:-postgres}" "$SCC_TARGET"
else
    gunzip -c "$SCC_DEST" | (psql -U postgres "$SCC_TARGET" 2>/dev/null || psql "$SCC_TARGET")
fi
"#
        } else {
            r#"
MYSQL_BIN=$(command -v mysql || command -v mariadb || true)
if [ -r /etc/mysql/debian.cnf ] && [ -n "$MYSQL_BIN" ]; then
    gunzip -c "$SCC_DEST" | "$MYSQL_BIN" --defaults-file=/etc/mysql/debian.cnf "$SCC_TARGET"
elif command -v docker >/dev/null 2>&1 && [ -n "$(docker ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)" ]; then
    D_MY=$(docker ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)
    DK_ENV=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$D_MY" 2>/dev/null || true)
    DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_ROOT_PASSWORD=//p' -e 's/^MARIADB_ROOT_PASSWORD=//p' | head -n1)
    gunzip -c "$SCC_DEST" | docker exec -i -e MYSQL_PWD="$DK_PASS" "$D_MY" sh -c 'BIN=$(command -v mysql || command -v mariadb); "$BIN" -u root "$1"' _ "$SCC_TARGET"
elif [ -n "$MYSQL_BIN" ]; then
    gunzip -c "$SCC_DEST" | ("$MYSQL_BIN" -u root "$SCC_TARGET" 2>/dev/null || "$MYSQL_BIN" "$SCC_TARGET")
else
    echo "mysql/mariadb client not found" >&2
    exit 1
fi
"#
        }
    } else if destination.ends_with(".rdb") {
        r#"
SVC=$(systemctl list-unit-files --type=service 2>/dev/null | awk '/^(redis|valkey).*\.service/{print $1; exit}')
[ -z "$SVC" ] && SVC="redis-server"
systemctl stop "$SVC" 2>/dev/null || true
if [ -d /var/lib/redis ]; then
    cp "$SCC_DEST" /var/lib/redis/dump.rdb
    chown redis:redis /var/lib/redis/dump.rdb 2>/dev/null || true
elif [ -d /var/lib/valkey ]; then
    cp "$SCC_DEST" /var/lib/valkey/dump.rdb
    chown valkey:valkey /var/lib/valkey/dump.rdb 2>/dev/null || true
else
    echo "Redis data directory not found" >&2
    exit 1
fi
systemctl start "$SVC" 2>/dev/null || true
"#
    } else {
        r#"tar -xzf "$SCC_DEST" -C /"#
    };

    let restore_script = format!(
        r#"set -e
set -o pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
SCC_DEST=$(printf '%s' '{dest_b64}' | base64 -d)
SCC_TARGET=$(printf '%s' '{target_b64}' | base64 -d)
{restore_body}
"#
    );

    let exec_res = exec_privileged_bash(&mut session, &sudo, &restore_script, Duration::from_secs(300)).await;
    drop(session);

    let result: CommandResult<()> = match exec_res {
        Ok(out) if out.exit_status.unwrap_or(0) == 0 => Ok(()),
        Ok(out) => {
            let msg = sudo.sanitize_text(&out.combined());
            Err(CommandError::Internal(if msg.trim().is_empty() {
                format!("Restore exited with status {:?}", out.exit_status)
            } else {
                msg.trim().to_string()
            }))
        }
        Err(e) => Err(e),
    };

    // 4. Audit
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id.clone()),
            action: actions::RESTORE_BACKUP.into(),
            target: Some(target),
            status: if result.is_ok() { "success".into() } else { "failed".into() },
            detail: result.as_ref().err().map(|e| e.to_string()),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    result
}

#[tauri::command]
pub async fn delete_backup(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    backup_id: String,
) -> CommandResult<()> {
    let start_time = Instant::now();
    let destination: Option<String> = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut stmt = conn.prepare("SELECT destination FROM backups WHERE id = ?1 AND server_id = ?2")
            .map_err(|e| CommandError::Database(e.to_string()))?;
        stmt.query_row([&backup_id, &server_id], |r| r.get(0)).ok()
    };

    if let Some(dest_file) = destination {
        if let Ok(sudo) = resolve_sudo_context(&state.db, &server_id) {
            if let Ok(session_arc) = state.session_manager.get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone()).await {
                let mut session = session_arc.lock().await;
                let rm_script = format!("rm -f \"$(printf '%s' '{}' | base64 -d)\"", b64.encode(dest_file.as_bytes()));
                let _ = exec_privileged_bash(&mut session, &sudo, &rm_script, Duration::from_secs(15)).await;
            }
        }
    }

    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute("DELETE FROM backups WHERE id = ?1 AND server_id = ?2", rusqlite::params![backup_id, server_id])
            .map_err(|e| CommandError::Database(e.to_string()))?;

        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DELETE_BACKUP.into(),
            target: Some(backup_id),
            status: "success".into(),
            detail: Some("Deleted remote backup archive and database record".into()),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    Ok(())
}

#[tauri::command]
pub async fn download_backup(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    backup_id: String,
    target_local_dir: Option<String>,
) -> CommandResult<DownloadBackupResult> {
    let start_time = Instant::now();

    // 1. Validate & fetch backup record
    let destination = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut stmt = conn.prepare("SELECT destination FROM backups WHERE id = ?1 AND server_id = ?2")
            .map_err(|e| CommandError::Database(e.to_string()))?;
        stmt.query_row([&backup_id, &server_id], |r| r.get::<_, String>(0))
            .map_err(|_| CommandError::NotFound(format!("Backup {} not found", backup_id)))?
    };

    // 2. Resolve destination local folder & file path
    let filename = std::path::Path::new(&destination)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("backup_archive.tar.gz");

    let local_dir = if let Some(custom) = target_local_dir.filter(|s| !s.trim().is_empty()) {
        std::path::PathBuf::from(custom)
    } else {
        app_handle.path().download_dir()
            .map_err(|e| CommandError::Internal(format!("Failed to locate downloads folder: {}", e)))?
    };

    tokio::fs::create_dir_all(&local_dir).await
        .map_err(|e| CommandError::Internal(format!("Failed to create directory {:?}: {}", local_dir, e)))?;

    let local_file_path = local_dir.join(filename);

    // 3. Resolve sudo context & acquire pooled SSH session
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;

    // 4. Stream remote file cleanly (elevates via sudo only if needed)
    let mut file = tokio::fs::File::create(&local_file_path).await
        .map_err(|e| CommandError::Internal(format!("Failed to create local file {:?}: {}", local_file_path, e)))?;

    let stream_res = {
        let mut session = session_arc.lock().await;
        stream_privileged_file(&mut session, &sudo, &destination, &mut file, Duration::from_secs(300)).await
    };

    let bytes_written = match stream_res {
        Ok(b) => b,
        Err(e) => {
            let _ = tokio::fs::remove_file(&local_file_path).await;
            return Err(e);
        }
    };

    // 5. Audit log
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DOWNLOAD_BACKUP.into(),
            target: Some(destination),
            status: "success".into(),
            detail: Some(format!("Downloaded backup to {:?} ({} bytes)", local_file_path, bytes_written)),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    Ok(DownloadBackupResult {
        local_path: local_file_path.to_string_lossy().to_string(),
        bytes_written,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// Backup Schedules (Server-Side Native Cron Jobs) & Cloud Storage Integration
// ─────────────────────────────────────────────────────────────────────────────

const CLOUD_SECRET_FIELDS: &[&str] = &[
    "refresh_token",
    "app_secret",
    "access_token",
    "secret_access_key",
    "secret_key",
];

fn cloud_keychain_ref(config_id: &str) -> String {
    format!("scc:cloud:{}", config_id)
}

fn schedule_db_keychain_ref(schedule_id: &str) -> String {
    format!("scc:sched_db:{}", schedule_id)
}

fn schedule_cloud_keychain_ref(schedule_id: &str) -> String {
    format!("scc:sched_cloud:{}", schedule_id)
}

fn is_masked_secret(s: &str) -> bool {
    let trimmed = s.trim();
    trimmed.is_empty()
        || trimmed == "***REDACTED***"
        || trimmed == "__SCC_KEYCHAIN__"
        || trimmed == "__SCC_MASKED__"
}

fn default_cloud_retention() -> i64 {
    7
}

fn default_true() -> bool {
    true
}

fn default_utc_tz() -> String {
    "UTC".to_string()
}

fn default_cloud_path_template() -> String {
    "{root}/{server}/{datetime}".to_string()
}

fn default_dump_format() -> String {
    "sql".to_string()
}

fn sanitize_cloud_path_template(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.is_empty() {
        default_cloud_path_template()
    } else {
        trimmed.to_string()
    }
}

fn normalize_dump_format(raw: Option<&str>) -> &'static str {
    match raw.unwrap_or("").trim().to_lowercase().as_str() {
        "sql.gz" | "gz" | "gzip" => "sql.gz",
        _ => "sql",
    }
}

fn render_cloud_path_preview(
    template: &str,
    root: &str,
    server: &str,
    env: &str,
    policy: &str,
    date: &str,
    time: &str,
) -> String {
    let clean_root = normalize_dropbox_prefix(root);
    let root_token = if clean_root.is_empty() { "" } else { clean_root.as_str() };
    let datetime = format!("{}_{}", date, time);
    let rendered = sanitize_cloud_path_template(Some(template))
        .replace("{root}", root_token)
        .replace("{server}", server)
        .replace("{env}", env)
        .replace("{policy}", policy)
        .replace("{datetime}", &datetime)
        .replace("{date}", date)
        .replace("{time}", time);
    let mut parts = Vec::new();
    for seg in rendered.split('/') {
        let s = seg.trim();
        if !s.is_empty() {
            parts.push(s);
        }
    }
    if parts.is_empty() {
        "/".to_string()
    } else {
        format!("/{}", parts.join("/"))
    }
}

/// Splits incoming cloud config JSON into `(masked_public_json, secrets_only_json, secret_values_for_zeroize)`.
/// Preserves existing Keychain/legacy secrets for fields left empty or masked unless `clear_<field>` is true.
fn split_and_mask_cloud_config(
    incoming_json: &str,
    previous_hydrated_json: Option<&str>,
) -> CommandResult<(String, String, Vec<String>)> {
    let incoming_val: serde_json::Value = serde_json::from_str(incoming_json)
        .map_err(|e| CommandError::Validation(format!("Invalid cloud configuration JSON: {}", e)))?;
    let incoming_obj = incoming_val
        .as_object()
        .ok_or_else(|| CommandError::Validation("Cloud configuration must be a JSON object".into()))?;

    let prev_obj = previous_hydrated_json
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    let mut masked_map = incoming_obj.clone();
    let mut secrets_map = serde_json::Map::new();
    let mut secret_values = Vec::new();

    for field in CLOUD_SECRET_FIELDS {
        let clear_flag_key = format!("clear_{}", field);
        let should_clear = incoming_obj
            .get(&clear_flag_key)
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        masked_map.remove(&clear_flag_key);
        masked_map.remove(*field);

        if should_clear {
            continue;
        }

        let incoming_secret = incoming_obj
            .get(*field)
            .and_then(|v| v.as_str())
            .map(|s| s.trim())
            .filter(|s| !is_masked_secret(s));

        let resolved = incoming_secret.or_else(|| {
            prev_obj
                .get(*field)
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !is_masked_secret(s))
        });

        if let Some(val) = resolved {
            let owned = val.to_string();
            secret_values.push(owned.clone());
            secrets_map.insert((*field).to_string(), serde_json::Value::String(owned));
        }
    }

    let has_refresh = secrets_map.contains_key("refresh_token");
    let has_app_secret = secrets_map.contains_key("app_secret");
    let has_access = secrets_map.contains_key("access_token");
    let has_secret_key = secrets_map.contains_key("secret_key") || secrets_map.contains_key("secret_access_key");

    masked_map.insert("has_refresh_token".into(), serde_json::Value::Bool(has_refresh));
    masked_map.insert("has_app_secret".into(), serde_json::Value::Bool(has_app_secret));
    masked_map.insert("has_access_token".into(), serde_json::Value::Bool(has_access));
    masked_map.insert("has_secret_key".into(), serde_json::Value::Bool(has_secret_key));

    let masked_json = serde_json::to_string(&masked_map)
        .map_err(|e| CommandError::Internal(format!("Failed to serialize masked cloud config: {}", e)))?;
    let secrets_json = serde_json::to_string(&secrets_map)
        .map_err(|e| CommandError::Internal(format!("Failed to serialize cloud secrets: {}", e)))?;

    Ok((masked_json, secrets_json, secret_values))
}

fn hydrate_cloud_config_json(stored_json: &str, keychain_secrets_json: Option<&str>) -> String {
    let mut base_map = serde_json::from_str::<serde_json::Value>(stored_json)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    if let Some(kc_raw) = keychain_secrets_json {
        if let Some(kc_obj) = serde_json::from_str::<serde_json::Value>(kc_raw)
            .ok()
            .and_then(|v| v.as_object().cloned())
        {
            for field in CLOUD_SECRET_FIELDS {
                if let Some(val) = kc_obj.get(*field).and_then(|v| v.as_str()) {
                    if !is_masked_secret(val) {
                        base_map.insert((*field).to_string(), serde_json::Value::String(val.to_string()));
                    }
                }
            }
        }
    }

    serde_json::to_string(&base_map).unwrap_or_else(|_| stored_json.to_string())
}

fn mask_cloud_config_for_ui(stored_json: &str, keychain_secrets_json: Option<&str>) -> String {
    let hydrated = hydrate_cloud_config_json(stored_json, keychain_secrets_json);
    let mut map = serde_json::from_str::<serde_json::Value>(&hydrated)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();

    let has_refresh = map.get("refresh_token").and_then(|v| v.as_str()).map(|s| !is_masked_secret(s)).unwrap_or(false);
    let has_app_secret = map.get("app_secret").and_then(|v| v.as_str()).map(|s| !is_masked_secret(s)).unwrap_or(false);
    let has_access = map.get("access_token").and_then(|v| v.as_str()).map(|s| !is_masked_secret(s)).unwrap_or(false);
    let has_secret_key = map.get("secret_key").and_then(|v| v.as_str()).map(|s| !is_masked_secret(s)).unwrap_or(false)
        || map.get("secret_access_key").and_then(|v| v.as_str()).map(|s| !is_masked_secret(s)).unwrap_or(false);

    for field in CLOUD_SECRET_FIELDS {
        map.remove(*field);
    }
    map.insert("has_refresh_token".into(), serde_json::Value::Bool(has_refresh));
    map.insert("has_app_secret".into(), serde_json::Value::Bool(has_app_secret));
    map.insert("has_access_token".into(), serde_json::Value::Bool(has_access));
    map.insert("has_secret_key".into(), serde_json::Value::Bool(has_secret_key));

    serde_json::to_string(&map).unwrap_or_else(|_| "{}".to_string())
}

fn load_hydrated_cloud_config(
    conn: &rusqlite::Connection,
    cloud_config_id: &str,
) -> CommandResult<(String, String)> {
    let mut stmt = conn.prepare("SELECT provider, config_json FROM cloud_storage_configs WHERE id = ?1")
        .map_err(|e| CommandError::Database(e.to_string()))?;
    let (provider, stored_json) = stmt.query_row(rusqlite::params![cloud_config_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    }).map_err(|_| CommandError::NotFound(format!("Cloud configuration '{}' not found", cloud_config_id)))?;

    let kc = crate::secrets::keychain::read_secret(&cloud_keychain_ref(cloud_config_id)).ok();
    let hydrated = hydrate_cloud_config_json(&stored_json, kc.as_deref());
    if let Some(mut kc_s) = kc {
        kc_s.zeroize();
    }
    Ok((provider, hydrated))
}

struct DropboxCreds {
    auth_mode: String,
    app_key: String,
    app_secret: String,
    refresh_token: String,
    access_token: String,
    prefix: String,
}

impl DropboxCreds {
    fn from_json(v: &serde_json::Value) -> CommandResult<Self> {
        let auth_mode_raw = v["auth_mode"].as_str().unwrap_or("").trim().to_lowercase();
        let app_key = v["app_key"].as_str()
            .or_else(|| v["client_id"].as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let app_secret = v["app_secret"].as_str()
            .or_else(|| v["client_secret"].as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let refresh_token = v["refresh_token"].as_str().unwrap_or("").trim().to_string();
        let access_token = v["access_token"].as_str().unwrap_or("").trim().to_string();
        let prefix = normalize_dropbox_prefix(
            v["path"].as_str()
                .or_else(|| v["prefix"].as_str())
                .unwrap_or("/backups")
        );

        let use_refresh = if auth_mode_raw == "oauth_refresh" {
            true
        } else if auth_mode_raw == "access_token" {
            false
        } else {
            !refresh_token.is_empty()
        };

        if use_refresh {
            if refresh_token.is_empty() || app_key.is_empty() {
                return Err(CommandError::Validation(
                    "Dropbox OAuth2 Refresh Token mode requires App Key and Refresh Token".into(),
                ));
            }
        } else if access_token.is_empty() {
            return Err(CommandError::Validation(
                "Dropbox requires either a Refresh Token + App Key or a direct Access Token".into(),
            ));
        }

        Ok(Self {
            auth_mode: if use_refresh { "oauth_refresh".into() } else { "access_token".into() },
            app_key,
            app_secret,
            refresh_token,
            access_token,
            prefix,
        })
    }

    fn zeroize_all(&mut self) {
        self.app_secret.zeroize();
        self.refresh_token.zeroize();
        self.access_token.zeroize();
    }
}

fn dropbox_token_bash_preamble(creds: &DropboxCreds) -> String {
    format!(
        r#"DBX_AUTH_MODE="{auth_mode}"
DBX_APP_KEY=$(printf '%s' '{app_key_b64}' | base64 -d)
DBX_APP_SECRET=$(printf '%s' '{app_secret_b64}' | base64 -d)
DBX_REFRESH_TOKEN=$(printf '%s' '{refresh_b64}' | base64 -d)
DBX_ACCESS_TOKEN=$(printf '%s' '{access_b64}' | base64 -d)
DBX_PREFIX=$(printf '%s' '{prefix_b64}' | base64 -d)
DBX_LIVE_TOKEN=""

dbx_resolve_token() {{
    if [ "$DBX_AUTH_MODE" = "oauth_refresh" ] || {{ [ -n "$DBX_REFRESH_TOKEN" ] && [ -n "$DBX_APP_KEY" ] && [ "$DBX_AUTH_MODE" != "access_token" ]; }}; then
        local OAUTH_RESP
        if [ -n "$DBX_APP_SECRET" ]; then
            OAUTH_RESP=$(curl -sS -X POST https://api.dropboxapi.com/oauth2/token \
                --data-urlencode "grant_type=refresh_token" \
                --data-urlencode "refresh_token=$DBX_REFRESH_TOKEN" \
                --data-urlencode "client_id=$DBX_APP_KEY" \
                --data-urlencode "client_secret=$DBX_APP_SECRET" 2>&1) || true
        else
            OAUTH_RESP=$(curl -sS -X POST https://api.dropboxapi.com/oauth2/token \
                --data-urlencode "grant_type=refresh_token" \
                --data-urlencode "refresh_token=$DBX_REFRESH_TOKEN" \
                --data-urlencode "client_id=$DBX_APP_KEY" 2>&1) || true
        fi
        if command -v python3 >/dev/null 2>&1; then
            DBX_LIVE_TOKEN=$(printf '%s' "$OAUTH_RESP" | python3 -c 'import sys,json
try:
 d=json.load(sys.stdin)
 print(d.get("access_token",""))
except Exception:
 print("")')
        else
            DBX_LIVE_TOKEN=$(printf '%s' "$OAUTH_RESP" | sed -n 's/.*"access_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
        fi
        if [ -z "$DBX_LIVE_TOKEN" ]; then
            echo "ERROR: Dropbox OAuth2 refresh failed: $OAUTH_RESP" >&2
            return 1
        fi
    else
        DBX_LIVE_TOKEN="$DBX_ACCESS_TOKEN"
    fi
    if [ -z "$DBX_LIVE_TOKEN" ]; then
        echo "ERROR: Dropbox access token is empty" >&2
        return 1
    fi
    export DBX_LIVE_TOKEN
    return 0
}}
"#,
        auth_mode = creds.auth_mode,
        app_key_b64 = b64.encode(creds.app_key.as_bytes()),
        app_secret_b64 = b64.encode(creds.app_secret.as_bytes()),
        refresh_b64 = b64.encode(creds.refresh_token.as_bytes()),
        access_b64 = b64.encode(creds.access_token.as_bytes()),
        prefix_b64 = b64.encode(creds.prefix.as_bytes()),
    )
}

fn dropbox_python_sync_script() -> &'static str {
    r#"import sys, os, re, json, datetime, urllib.request, urllib.error

token = os.environ.get("DBX_LIVE_TOKEN", "")
source_path = os.environ.get("DBX_SOURCE_PATH", "")
remote_dir = "/" + os.environ.get("DBX_REMOTE_DIR", "").strip("/")
if remote_dir == "/":
    remote_dir = ""
prune_parent_dir = os.environ.get("DBX_PRUNE_PARENT_DIR", "").strip()
if prune_parent_dir:
    prune_parent_dir = "/" + prune_parent_dir.strip("/")
retention = int(os.environ.get("DBX_RETENTION", "0") or "0")

if not token or not source_path or not os.path.exists(source_path):
    print("ERROR: Missing Dropbox token or source path", file=sys.stderr)
    sys.exit(1)

def rpc_post(url, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))

def ensure_folder(path):
    clean = "/" + path.strip("/")
    if clean == "/":
        return
    try:
        rpc_post("https://api.dropboxapi.com/2/files/create_folder_v2", {"path": clean, "autorename": False})
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        if e.code == 409 and "conflict" in body:
            return
        raise RuntimeError(f"create_folder_v2 HTTP {e.code}: {body}")

def upload_one_file(local_file, target_path):
    file_size = os.path.getsize(local_file)
    SINGLE_LIMIT = 140 * 1024 * 1024
    CHUNK_SIZE = 8 * 1024 * 1024
    if file_size <= SINGLE_LIMIT:
        with open(local_file, "rb") as f:
            payload = f.read()
        req = urllib.request.Request(
            "https://content.dropboxapi.com/2/files/upload",
            data=payload,
            headers={
                "Authorization": f"Bearer {token}",
                "Dropbox-API-Arg": json.dumps({
                    "path": target_path,
                    "mode": "overwrite",
                    "autorename": False,
                    "mute": False,
                }),
                "Content-Type": "application/octet-stream",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=600) as resp:
            return json.loads(resp.read().decode("utf-8"))

    with open(local_file, "rb") as f:
        first_chunk = f.read(CHUNK_SIZE)
        req = urllib.request.Request(
            "https://content.dropboxapi.com/2/files/upload_session/start",
            data=first_chunk,
            headers={
                "Authorization": f"Bearer {token}",
                "Dropbox-API-Arg": json.dumps({"close": False}),
                "Content-Type": "application/octet-stream",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=300) as resp:
            session_id = json.loads(resp.read().decode("utf-8"))["session_id"]

        offset = len(first_chunk)
        while offset < file_size:
            chunk = f.read(CHUNK_SIZE)
            if not chunk:
                break
            is_last = (offset + len(chunk)) >= file_size
            if not is_last:
                req = urllib.request.Request(
                    "https://content.dropboxapi.com/2/files/upload_session/append_v2",
                    data=chunk,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Dropbox-API-Arg": json.dumps({
                            "cursor": {"session_id": session_id, "offset": offset},
                            "close": False,
                        }),
                        "Content-Type": "application/octet-stream",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=300) as resp:
                    resp.read()
            else:
                req = urllib.request.Request(
                    "https://content.dropboxapi.com/2/files/upload_session/finish",
                    data=chunk,
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Dropbox-API-Arg": json.dumps({
                            "cursor": {"session_id": session_id, "offset": offset},
                            "commit": {
                                "path": target_path,
                                "mode": "overwrite",
                                "autorename": False,
                                "mute": False,
                            },
                        }),
                        "Content-Type": "application/octet-stream",
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=600) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            offset += len(chunk)

TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}[AP]M$")

def sort_key_entry(entry):
    name = entry.get("name", "")
    if TS_RE.match(name):
        try:
            return (1, datetime.datetime.strptime(name, "%Y-%m-%d_%I-%M%p").timestamp(), name)
        except Exception:
            pass
    return (0, 0.0, entry.get("server_modified") or name)

def prune_old_folders(parent_path, keep_count):
    if not parent_path or keep_count <= 0:
        return
    try:
        res = rpc_post("https://api.dropboxapi.com/2/files/list_folder", {
            "path": parent_path,
            "recursive": False,
        })
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        if e.code == 409 and "not_found" in body:
            return
        raise RuntimeError(f"list_folder HTTP {e.code}: {body}")

    entries = list(res.get("entries", []))
    while res.get("has_more"):
        res = rpc_post("https://api.dropboxapi.com/2/files/list_folder/continue", {
            "cursor": res.get("cursor"),
        })
        entries.extend(res.get("entries", []))

    folders = [e for e in entries if e.get(".tag") == "folder" and (TS_RE.match(e.get("name", "")) or re.match(r"^\d{4}-\d{2}-\d{2}$", e.get("name", "")) or re.match(r"^\d{2}-\d{2}[AP]M$", e.get("name", "")))]
    if len(folders) <= keep_count:
        return
    folders.sort(key=sort_key_entry, reverse=True)
    to_delete = folders[keep_count:]
    for old_entry in to_delete:
        path_del = old_entry.get("path_lower") or old_entry.get("path_display")
        if path_del:
            rpc_post("https://api.dropboxapi.com/2/files/delete_v2", {"path": path_del})
            print(f"Pruned old Dropbox folder: {old_entry.get('name', path_del)}")

try:
    if remote_dir:
        ensure_folder(remote_dir)

    if os.path.isdir(source_path):
        files = sorted(
            f for f in os.listdir(source_path)
            if not f.startswith(".") and os.path.isfile(os.path.join(source_path, f))
        )
        if not files:
            raise RuntimeError(f"No dump files found in directory {source_path}")
        uploaded = 0
        for fname in files:
            local_f = os.path.join(source_path, fname)
            t_path = f"{remote_dir}/{fname}" if remote_dir else f"/{fname}"
            upload_one_file(local_f, t_path)
            uploaded += 1
            print(f"Uploaded to Dropbox: {t_path}")
        if prune_parent_dir and retention > 0:
            prune_old_folders(prune_parent_dir, retention)
        print(f"DBX_UPLOAD_COUNT={uploaded}")
        print(f"SUCCESS:{remote_dir or '/'}")
    else:
        fname = os.path.basename(source_path)
        t_path = f"{remote_dir}/{fname}" if remote_dir else f"/{fname}"
        upload_one_file(source_path, t_path)
        print(f"Uploaded to Dropbox: {t_path}")
        if prune_parent_dir and retention > 0:
            prune_old_folders(prune_parent_dir, retention)
        print("DBX_UPLOAD_COUNT=1")
        print(f"SUCCESS:{t_path}")
except urllib.error.HTTPError as e:
    body = e.read().decode("utf-8", errors="replace")
    print(f"ERROR:Dropbox HTTP {e.code}: {body}", file=sys.stderr)
    sys.exit(1)
except Exception as e:
    print(f"ERROR:{e}", file=sys.stderr)
    sys.exit(1)
"#
}

fn s3_python_sync_script() -> &'static str {
    r#"import sys, os, datetime, hashlib, hmac, urllib.request, urllib.error

bucket = os.environ.get("S3_BUCKET", "")
region = os.environ.get("S3_REGION", "us-east-1") or "us-east-1"
endpoint = os.environ.get("S3_ENDPOINT", "")
access_key = os.environ.get("S3_ACCESS_KEY", "")
secret_key = os.environ.get("S3_SECRET_KEY", "")
source_path = os.environ.get("S3_SOURCE_PATH", "")
remote_prefix = os.environ.get("S3_REMOTE_PREFIX", "").strip("/")

if not bucket or not access_key or not secret_key or not source_path or not os.path.exists(source_path):
    print("ERROR: Missing S3 configuration or source file", file=sys.stderr)
    sys.exit(1)

def sign(k, m):
    return hmac.new(k, m.encode("utf-8"), hashlib.sha256).digest()

def put_one(file_path, key):
    if not endpoint:
        host = f"{bucket}.s3.amazonaws.com" if region == "us-east-1" else f"{bucket}.s3.{region}.amazonaws.com"
        url = f"https://{host}/{key}"
        canonical_uri = f"/{key}"
    else:
        clean_ep = endpoint.replace("https://", "").replace("http://", "").rstrip("/")
        proto = "https" if "https" in endpoint else "http"
        host = clean_ep
        url = f"{proto}://{host}/{bucket}/{key}"
        canonical_uri = f"/{bucket}/{key}"

    file_size = os.path.getsize(file_path)
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        for chunk in iter(lambda: f.read(1048576), b""):
            h.update(chunk)
    payload_hash = h.hexdigest()

    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
    signed_headers = "host;x-amz-content-sha256;x-amz-date"
    canonical_request = f"PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    algorithm = "AWS4-HMAC-SHA256"
    credential_scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = f"{algorithm}\n{amz_date}\n{credential_scope}\n{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"

    k_date = sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = sign(k_date, region)
    k_service = sign(k_region, "s3")
    k_signing = sign(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    auth_header = f"{algorithm} Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"

    with open(file_path, "rb") as f:
        req = urllib.request.Request(url, data=f, method="PUT")
        req.add_header("Host", host)
        req.add_header("x-amz-date", amz_date)
        req.add_header("x-amz-content-sha256", payload_hash)
        req.add_header("Authorization", auth_header)
        req.add_header("Content-Type", "application/octet-stream")
        req.add_header("Content-Length", str(file_size))
        with urllib.request.urlopen(req, timeout=1800) as resp:
            if resp.status not in (200, 204):
                raise RuntimeError(f"HTTP {resp.status} for {key}")

try:
    if os.path.isdir(source_path):
        files = sorted(
            f for f in os.listdir(source_path)
            if not f.startswith(".") and os.path.isfile(os.path.join(source_path, f))
        )
        if not files:
            raise RuntimeError(f"No dump files found in directory {source_path}")
        for fname in files:
            key = f"{remote_prefix}/{fname}" if remote_prefix else fname
            put_one(os.path.join(source_path, fname), key)
            print(f"Uploaded to S3: s3://{bucket}/{key}")
        remote_target = f"s3://{bucket}/{remote_prefix}" if remote_prefix else f"s3://{bucket}"
        print(f"SUCCESS:{remote_target}")
    else:
        fname = os.path.basename(source_path)
        key = f"{remote_prefix}/{fname}" if remote_prefix else fname
        put_one(source_path, key)
        remote_target = f"s3://{bucket}/{key}"
        print(f"SUCCESS:{remote_target}")
except urllib.error.HTTPError as e:
    body = e.read().decode("utf-8", errors="replace")
    print(f"ERROR:S3 HTTP {e.code}: {body}", file=sys.stderr)
    sys.exit(1)
except Exception as e:
    print(f"ERROR:{e}", file=sys.stderr)
    sys.exit(1)
"#
}

fn parse_hhmm_offset_mins(raw: &str) -> Option<i32> {
    let s = raw.trim();
    if s.eq_ignore_ascii_case("Z") || s.eq_ignore_ascii_case("UTC") {
        return Some(0);
    }
    let clean = s.replace(':', "");
    if clean.len() == 5 && (clean.starts_with('+') || clean.starts_with('-')) {
        let sign = if clean.starts_with('-') { -1 } else { 1 };
        let hours = clean[1..3].parse::<i32>().ok()?;
        let mins = clean[3..5].parse::<i32>().ok()?;
        return Some(sign * (hours * 60 + mins));
    }
    None
}

/// Translates simple numeric cron hours/minutes (e.g. `0 3,15 * * *`) by `delta_mins`
/// (equal to `server_offset_mins - target_offset_mins`), leaving step/wildcard schedules untouched.
fn shift_cron_expression_by_mins(expr: &str, delta_mins: i32) -> String {
    if delta_mins == 0 {
        return expr.trim().to_string();
    }
    let parts: Vec<&str> = expr.trim().split_whitespace().collect();
    if parts.len() != 5 {
        return expr.trim().to_string();
    }
    let (min_f, hour_f, dom_f, mon_f, dow_f) = (parts[0], parts[1], parts[2], parts[3], parts[4]);
    let Ok(base_min) = min_f.parse::<i32>() else {
        return expr.trim().to_string();
    };
    if !(0..60).contains(&base_min) || hour_f == "*" || hour_f.contains('/') || hour_f.contains('-') {
        return expr.trim().to_string();
    }

    let mut parsed_hours = Vec::new();
    for tok in hour_f.split(',') {
        let Ok(h) = tok.trim().parse::<i32>() else {
            return expr.trim().to_string();
        };
        if !(0..24).contains(&h) {
            return expr.trim().to_string();
        }
        parsed_hours.push(h);
    }
    if parsed_hours.is_empty() {
        return expr.trim().to_string();
    }

    let total_delta = delta_mins;
    let shifted_first = (base_min + total_delta).rem_euclid(60);
    let mut shifted_hours = Vec::new();
    for h in parsed_hours {
        let total = h * 60 + base_min + total_delta;
        let new_min = total.rem_euclid(60);
        if new_min != shifted_first {
            return expr.trim().to_string();
        }
        let new_hour = total.div_euclid(60).rem_euclid(24);
        if !shifted_hours.contains(&new_hour) {
            shifted_hours.push(new_hour);
        }
    }

    let hours_str = shifted_hours
        .into_iter()
        .map(|h| h.to_string())
        .collect::<Vec<_>>()
        .join(",");
    format!("{} {} {} {} {}", shifted_first, hours_str, dom_f, mon_f, dow_f)
}

async fn resolve_server_cron_expression(
    session: &mut Handle<SshClientHandler>,
    sudo: &crate::ssh::sudo::ResolvedSudo,
    cron_expr: &str,
    timezone: &str,
) -> String {
    let tz = timezone.trim();
    if tz.is_empty() || tz.eq_ignore_ascii_case("LOCAL") {
        return cron_expr.trim().to_string();
    }
    let tz_b64 = b64.encode(tz.as_bytes());
    let probe = format!(
        r#"SRV_OFF=$(date +%z 2>/dev/null || echo "+0000")
TGT_TZ=$(printf '%s' '{tz_b64}' | base64 -d)
TGT_OFF=$(TZ="$TGT_TZ" date +%z 2>/dev/null || echo "")
echo "SCC_TZ_OFF:$SRV_OFF|$TGT_OFF""#
    );
    if let Ok(out) = exec_privileged_bash(session, sudo, &probe, Duration::from_secs(6)).await {
        for line in out.stdout.lines() {
            if let Some(rest) = line.trim().strip_prefix("SCC_TZ_OFF:") {
                if let Some((srv_str, tgt_str)) = rest.split_once('|') {
                    if let (Some(srv_mins), Some(tgt_mins)) = (
                        parse_hhmm_offset_mins(srv_str),
                        parse_hhmm_offset_mins(tgt_str),
                    ) {
                        return shift_cron_expression_by_mins(cron_expr, srv_mins - tgt_mins);
                    }
                }
            }
        }
    }
    cron_expr.trim().to_string()
}

#[derive(Clone, Serialize, Deserialize)]
pub struct BackupSchedule {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub target_type: String, // "postgres", "all_postgres", "mysql", "all_mysql", "redis", "directory", "custom"
    pub target_name: String,
    pub cron_expression: String,
    pub destination_dir: String,
    pub retention_count: i64,
    pub db_user: Option<String>,
    pub db_password: Option<String>,
    #[serde(default)]
    pub has_db_password: bool,
    pub db_host: Option<String>,
    pub db_port: Option<u16>,
    pub custom_command: Option<String>,
    pub storage_provider: String, // "none", "s3", "dropbox"
    #[serde(default)]
    pub cloud_provider: String,   // Alias for frontend compatibility
    pub storage_config: Option<String>,
    #[serde(default)]
    pub cloud_config_id: Option<String>,
    pub is_active: bool,
    #[serde(default)]
    pub enabled: bool,            // Alias for frontend compatibility
    pub remote_script_path: Option<String>,
    #[serde(default)]
    pub delete_local_after_upload: bool,
    #[serde(default = "default_cloud_retention")]
    pub cloud_retention_count: i64,
    #[serde(default = "default_true")]
    pub organize_by_server_date: bool,
    #[serde(default = "default_utc_tz")]
    pub timezone: String,
    #[serde(default = "default_cloud_path_template")]
    pub cloud_path_template: String,
    #[serde(default = "default_dump_format")]
    pub dump_format: String,
    #[serde(default)]
    pub server_name: Option<String>,
    #[serde(default)]
    pub server_hostname: Option<String>,
    pub last_run_at: Option<String>,
    pub last_status: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl fmt::Debug for BackupSchedule {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("BackupSchedule")
            .field("id", &self.id)
            .field("server_id", &self.server_id)
            .field("name", &self.name)
            .field("target_type", &self.target_type)
            .field("target_name", &self.target_name)
            .field("cron_expression", &self.cron_expression)
            .field("destination_dir", &self.destination_dir)
            .field("db_user", &self.db_user)
            .field("has_db_password", &self.has_db_password)
            .field("storage_provider", &self.storage_provider)
            .field("cloud_config_id", &self.cloud_config_id)
            .field("delete_local_after_upload", &self.delete_local_after_upload)
            .field("cloud_retention_count", &self.cloud_retention_count)
            .field("organize_by_server_date", &self.organize_by_server_date)
            .field("timezone", &self.timezone)
            .field("is_active", &self.is_active)
            .finish()
    }
}

fn sanitize_schedule_for_client(mut sched: BackupSchedule) -> BackupSchedule {
    let has_kc_pw = crate::secrets::keychain::read_secret(&schedule_db_keychain_ref(&sched.id))
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_legacy_pw = sched
        .db_password
        .as_deref()
        .map(|s| !is_masked_secret(s))
        .unwrap_or(false);
    sched.has_db_password = has_kc_pw || has_legacy_pw;
    if let Some(mut pw) = sched.db_password.take() {
        pw.zeroize();
    }
    if let Some(raw_cfg) = sched.storage_config.as_deref() {
        let kc_cfg = crate::secrets::keychain::read_secret(&schedule_cloud_keychain_ref(&sched.id)).ok();
        sched.storage_config = Some(mask_cloud_config_for_ui(raw_cfg, kc_cfg.as_deref()));
        if let Some(mut s) = kc_cfg {
            s.zeroize();
        }
    }
    sched
}

fn hydrate_schedule_execution_secrets(
    conn: &rusqlite::Connection,
    sched: &BackupSchedule,
) -> (Option<String>, Option<String>, String) {
    let db_pass = crate::secrets::keychain::read_secret(&schedule_db_keychain_ref(&sched.id))
        .ok()
        .filter(|s| !is_masked_secret(s))
        .or_else(|| {
            sched
                .db_password
                .as_deref()
                .filter(|s| !is_masked_secret(s))
                .map(|s| s.to_string())
        });

    let storage_cfg = if let Some(ref cid) = sched.cloud_config_id.as_ref().filter(|s| !s.trim().is_empty()) {
        load_hydrated_cloud_config(conn, cid)
            .map(|(_, cfg)| cfg)
            .ok()
            .or_else(|| {
                let kc_sched = crate::secrets::keychain::read_secret(&schedule_cloud_keychain_ref(&sched.id)).ok();
                sched.storage_config.as_deref().map(|raw| hydrate_cloud_config_json(raw, kc_sched.as_deref()))
            })
    } else {
        let kc_sched = crate::secrets::keychain::read_secret(&schedule_cloud_keychain_ref(&sched.id)).ok();
        sched.storage_config.as_deref().map(|raw| hydrate_cloud_config_json(raw, kc_sched.as_deref()))
    };

    let server_name = conn
        .query_row(
            "SELECT name FROM servers WHERE id = ?1",
            rusqlite::params![sched.server_id],
            |r| r.get::<_, String>(0),
        )
        .unwrap_or_else(|_| sched.server_name.clone().unwrap_or_else(|| "server".to_string()));

    (db_pass, storage_cfg, normalize_server_slug(&server_name))
}

const BACKUP_SCHEDULE_SELECT_COLS: &str = "id, server_id, name, target_type, target_name, cron_expression,
    destination_dir, retention_count, db_user, db_password, db_host,
    db_port, custom_command, storage_provider, storage_config,
    is_active, remote_script_path, last_run_at, last_status,
    created_at, updated_at, delete_local_after_upload, cloud_retention_count,
    organize_by_server_date, timezone, cloud_config_id, cloud_path_template, dump_format";

fn map_backup_schedule_row(r: &rusqlite::Row) -> rusqlite::Result<BackupSchedule> {
    let active_int: i32 = r.get(15)?;
    let storage_provider: String = r.get(13)?;
    let is_active = active_int != 0;
    let del_local: i32 = r.get(21).unwrap_or(0);
    let cloud_ret: i64 = r.get(22).unwrap_or(7);
    let org_by_date: i32 = r.get(23).unwrap_or(1);
    let tz: String = r.get::<_, Option<String>>(24).unwrap_or(None).unwrap_or_else(|| "UTC".to_string());
    let cloud_cfg_id: Option<String> = r.get(25).unwrap_or(None);
    let path_tpl: String = r.get::<_, Option<String>>(26).unwrap_or(None).unwrap_or_else(default_cloud_path_template);
    let dump_fmt: String = r.get::<_, Option<String>>(27).unwrap_or(None).unwrap_or_else(default_dump_format);

    Ok(BackupSchedule {
        id: r.get(0)?,
        server_id: r.get(1)?,
        name: r.get(2)?,
        target_type: r.get(3)?,
        target_name: r.get(4)?,
        cron_expression: r.get(5)?,
        destination_dir: r.get(6)?,
        retention_count: r.get(7)?,
        db_user: r.get(8)?,
        db_password: r.get(9)?,
        has_db_password: false,
        db_host: r.get(10)?,
        db_port: r.get(11)?,
        custom_command: r.get(12)?,
        cloud_provider: storage_provider.clone(),
        storage_provider,
        storage_config: r.get(14)?,
        cloud_config_id: cloud_cfg_id,
        enabled: is_active,
        is_active,
        remote_script_path: r.get(16)?,
        delete_local_after_upload: del_local != 0,
        cloud_retention_count: cloud_ret,
        organize_by_server_date: org_by_date != 0,
        timezone: if tz.trim().is_empty() { "UTC".to_string() } else { tz },
        cloud_path_template: if path_tpl.trim().is_empty() { default_cloud_path_template() } else { path_tpl },
        dump_format: normalize_dump_format(Some(&dump_fmt)).to_string(),
        server_name: None,
        server_hostname: None,
        last_run_at: r.get(17)?,
        last_status: r.get(18)?,
        created_at: r.get(19)?,
        updated_at: r.get(20)?,
    })
}

fn fetch_backup_schedule_by_id(
    conn: &rusqlite::Connection,
    schedule_id: &str,
    server_id: Option<&str>,
) -> CommandResult<BackupSchedule> {
    let sql = if server_id.is_some() {
        format!("SELECT {} FROM backup_schedules WHERE id = ?1 AND server_id = ?2", BACKUP_SCHEDULE_SELECT_COLS)
    } else {
        format!("SELECT {} FROM backup_schedules WHERE id = ?1", BACKUP_SCHEDULE_SELECT_COLS)
    };
    let mut stmt = conn.prepare(&sql).map_err(|e| CommandError::Database(e.to_string()))?;

    if let Some(sid) = server_id {
        stmt.query_row(rusqlite::params![schedule_id, sid], map_backup_schedule_row)
    } else {
        stmt.query_row(rusqlite::params![schedule_id], map_backup_schedule_row)
    }
    .map_err(|_| CommandError::NotFound(format!("Backup schedule {} not found", schedule_id)))
}

#[derive(Deserialize)]
pub struct CreateBackupScheduleOptions {
    pub server_id: Option<String>,
    pub name: String,
    pub target_type: String,
    pub target_name: String,
    pub cron_expression: String,
    pub destination_dir: Option<String>,
    pub retention_count: Option<i64>,
    pub db_user: Option<String>,
    pub db_password: Option<String>,
    pub db_host: Option<String>,
    pub db_port: Option<u16>,
    pub custom_command: Option<String>,
    pub storage_provider: Option<String>,
    pub storage_config: Option<String>,
    pub cloud_provider: Option<String>,
    pub cloud_config_id: Option<String>,
    pub delete_local_after_upload: Option<bool>,
    pub cloud_retention_count: Option<i64>,
    pub organize_by_server_date: Option<bool>,
    pub timezone: Option<String>,
    pub cloud_path_template: Option<String>,
    pub dump_format: Option<String>,
}

impl fmt::Debug for CreateBackupScheduleOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CreateBackupScheduleOptions")
            .field("server_id", &self.server_id)
            .field("name", &self.name)
            .field("target_type", &self.target_type)
            .field("target_name", &self.target_name)
            .field("cron_expression", &self.cron_expression)
            .field("destination_dir", &self.destination_dir)
            .field("db_user", &self.db_user)
            .field("db_password", &self.db_password.as_ref().map(|_| "***REDACTED***"))
            .field("storage_provider", &self.storage_provider)
            .field("cloud_config_id", &self.cloud_config_id)
            .field("delete_local_after_upload", &self.delete_local_after_upload)
            .field("cloud_retention_count", &self.cloud_retention_count)
            .field("timezone", &self.timezone)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudStorageConfig {
    pub id: String,
    pub name: String,
    pub provider: String, // "s3" or "dropbox"
    pub config_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize)]
pub struct SaveCloudStorageConfigOptions {
    pub id: Option<String>,
    pub name: String,
    pub provider: String,
    pub config_json: String,
}

impl fmt::Debug for SaveCloudStorageConfigOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SaveCloudStorageConfigOptions")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("provider", &self.provider)
            .field("config_json", &"***REDACTED***")
            .finish()
    }
}

#[derive(Debug, Serialize)]
pub struct TestCloudStorageResult {
    pub success: bool,
    pub message: String,
    pub details: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct CloudUploadResult {
    pub success: bool,
    pub message: String,
    pub remote_path: String,
}

#[derive(Debug, Serialize)]
pub struct ScheduleRunResult {
    pub success: bool,
    pub message: String,
    pub output: String,
    pub archive_file: Option<String>,
    pub backup_record: Option<BackupRecord>,
}

struct CronScriptParams<'a> {
    schedule_id: &'a str,
    name: &'a str,
    server_slug: &'a str,
    server_env: &'a str,
    target_type: &'a str,
    target_name: &'a str,
    destination_dir: &'a str,
    retention_count: i64,
    delete_local_after_upload: bool,
    cloud_retention_count: i64,
    organize_by_server_date: bool,
    timezone: &'a str,
    cloud_path_template: &'a str,
    dump_format: &'a str,
    db_user: Option<&'a str>,
    db_password: Option<&'a str>,
    db_host: Option<&'a str>,
    db_port: Option<u16>,
    custom_command: Option<&'a str>,
    storage_provider: &'a str,
    storage_config_json: Option<&'a str>,
    script_dir: &'a str,
}

/// Generates a standalone, self-contained bash script that executes on the remote server
/// under Linux cron independently of whether Server Command Center is currently active.
fn generate_cron_backup_script(params: &CronScriptParams<'_>) -> String {
    let target_type = params.target_type.trim();
    let effective_target = if target_type == "all_mysql" && params.target_name.trim().is_empty() {
        "All MySQL Databases"
    } else if target_type == "all_postgres" && params.target_name.trim().is_empty() {
        "All PostgreSQL Databases"
    } else {
        params.target_name.trim()
    };
    let is_multi_selected = target_type == "selected_mysql"
        || target_type == "selected_postgres"
        || ((target_type == "mysql" || target_type == "postgres") && effective_target.contains(','));
    let is_batch_all = target_type == "all_mysql" || target_type == "all_postgres" || is_multi_selected;

    let dump_ext = normalize_dump_format(Some(params.dump_format));
    let dump_pipe_cmd = if dump_ext == "sql.gz" { "gzip -c" } else { "cat" };

    let sanitized_target = effective_target.replace(['/', '\\', ' ', ','], "_");
    let (prefix, ext) = match target_type {
        "postgres" | "all_postgres" | "selected_postgres" => ("pg", dump_ext),
        "mysql" | "all_mysql" | "selected_mysql" => ("mysql", dump_ext),
        "redis" => ("redis", "rdb"),
        _ => ("backup", "tar.gz"),
    };

    let default_port = match target_type {
        "mysql" | "all_mysql" | "selected_mysql" => 3306,
        "redis" => 6379,
        _ => 5432,
    };
    let port_num = params.db_port.unwrap_or(default_port);

    let db_user_b64 = b64.encode(params.db_user.unwrap_or("").trim().as_bytes());
    let db_pass_b64 = b64.encode(params.db_password.unwrap_or("").trim().as_bytes());
    let db_host_b64 = b64.encode(params.db_host.unwrap_or("").trim().as_bytes());
    let dest_dir_b64 = b64.encode(params.destination_dir.trim().as_bytes());
    let server_slug_b64 = b64.encode(params.server_slug.as_bytes());
    let server_env_b64 = b64.encode(if params.server_env.trim().is_empty() { "production" } else { params.server_env.trim() }.as_bytes());
    let policy_slug_b64 = b64.encode(normalize_server_slug(params.name).as_bytes());
    let path_tpl_b64 = b64.encode(sanitize_cloud_path_template(Some(params.cloud_path_template)).as_bytes());
    let target_b64 = b64.encode(effective_target.as_bytes());
    let tz_b64 = b64.encode(if params.timezone.trim().is_empty() { "UTC" } else { params.timezone.trim() }.as_bytes());
    let custom_raw = params.custom_command.unwrap_or("").replace("{{dest}}", "\"$DEST_FILE\"");
    let custom_b64 = b64.encode(custom_raw.as_bytes());

    let effective_delete_local = params.delete_local_after_upload && params.storage_provider != "none";

    let dump_logic = match target_type {
        "postgres" if !is_multi_selected => format!(
            "{}\nscc_pg_dump_one \"$SCC_TARGET\" | {} > \"$DEST_FILE\"\nCLOUD_SOURCE_PATH=\"$DEST_FILE\"",
            pg_dump_helpers_bash(),
            dump_pipe_cmd
        ),
        "selected_postgres" | "postgres" => format!(
            r#"{}
IFS=',' read -ra RAW_DBS <<< "$SCC_TARGET"
mkdir -p "$SCC_STAGE_DIR"
DB_COUNT=0
for RAW_DB in "${{RAW_DBS[@]}}"; do
    DB_NAME=$(printf '%s' "$RAW_DB" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Dumping selected PostgreSQL DB: $DB_NAME..."
    scc_pg_dump_one "$DB_NAME" | {pipe} > "$SCC_STAGE_DIR/${{SAFE_DB}}.{dext}"
    DB_COUNT=$((DB_COUNT + 1))
done
if [ "$DB_COUNT" -eq 0 ]; then
    echo "ERROR: No valid PostgreSQL database names specified" >&2
    exit 1
fi
echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Completed $DB_COUNT selected PostgreSQL dump(s) into $SCC_STAGE_DIR"
SIZE=$(python3 -c 'import glob,os; print(sum(os.path.getsize(p) for p in glob.glob(os.environ["SCC_STAGE_DIR"]+"/*.sql*")))' 2>/dev/null || cat "$SCC_STAGE_DIR"/*.sql* | wc -c | tr -d " ")
CLOUD_SOURCE_PATH="$SCC_STAGE_DIR"
if [ "$SCC_DELETE_LOCAL" -eq 0 ]; then
    DEST_FILE="${{DEST_DIR%/}}/selected_postgres_${{SCC_SERVER_SLUG}}_${{RUN_TS}}.tar.gz"
    tar -czf "$DEST_FILE" -C "$SCC_STAGE_DIR" .
fi"#,
            pg_dump_helpers_bash(),
            pipe = dump_pipe_cmd,
            dext = dump_ext,
        ),
        "all_postgres" => format!(
            r#"{}
DB_LIST=$(scc_pg_list_dbs | sed '/^[[:space:]]*$/d' || true)
if [ -z "$DB_LIST" ]; then
    echo "ERROR: No user PostgreSQL databases found to back up" >&2
    exit 1
fi
mkdir -p "$SCC_STAGE_DIR"
DB_COUNT=0
while IFS= read -r DB_NAME; do
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Dumping PostgreSQL DB: $DB_NAME..."
    scc_pg_dump_one "$DB_NAME" | {pipe} > "$SCC_STAGE_DIR/${{SAFE_DB}}.{dext}"
    DB_COUNT=$((DB_COUNT + 1))
done <<< "$DB_LIST"
echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Completed $DB_COUNT PostgreSQL dump(s) into $SCC_STAGE_DIR"
SIZE=$(python3 -c 'import glob,os; print(sum(os.path.getsize(p) for p in glob.glob(os.environ["SCC_STAGE_DIR"]+"/*.sql*")))' 2>/dev/null || cat "$SCC_STAGE_DIR"/*.sql* | wc -c | tr -d " ")
CLOUD_SOURCE_PATH="$SCC_STAGE_DIR"
if [ "$SCC_DELETE_LOCAL" -eq 0 ]; then
    DEST_FILE="${{DEST_DIR%/}}/all_postgres_${{SCC_SERVER_SLUG}}_${{RUN_TS}}.tar.gz"
    tar -czf "$DEST_FILE" -C "$SCC_STAGE_DIR" .
fi"#,
            pg_dump_helpers_bash(),
            pipe = dump_pipe_cmd,
            dext = dump_ext,
        ),
        "mysql" if !is_multi_selected => format!(
            "{}\nscc_mysql_dump_one \"$SCC_TARGET\" | {} > \"$DEST_FILE\"\nCLOUD_SOURCE_PATH=\"$DEST_FILE\"",
            mysql_dump_helpers_bash(),
            dump_pipe_cmd
        ),
        "selected_mysql" | "mysql" => format!(
            r#"{}
IFS=',' read -ra RAW_DBS <<< "$SCC_TARGET"
mkdir -p "$SCC_STAGE_DIR"
DB_COUNT=0
for RAW_DB in "${{RAW_DBS[@]}}"; do
    DB_NAME=$(printf '%s' "$RAW_DB" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Dumping selected MySQL DB: $DB_NAME..."
    scc_mysql_dump_one "$DB_NAME" | {pipe} > "$SCC_STAGE_DIR/${{SAFE_DB}}.{dext}"
    DB_COUNT=$((DB_COUNT + 1))
done
if [ "$DB_COUNT" -eq 0 ]; then
    echo "ERROR: No valid MySQL/MariaDB database names specified" >&2
    exit 1
fi
echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Completed $DB_COUNT selected MySQL dump(s) into $SCC_STAGE_DIR"
SIZE=$(python3 -c 'import glob,os; print(sum(os.path.getsize(p) for p in glob.glob(os.environ["SCC_STAGE_DIR"]+"/*.sql*")))' 2>/dev/null || cat "$SCC_STAGE_DIR"/*.sql* | wc -c | tr -d " ")
CLOUD_SOURCE_PATH="$SCC_STAGE_DIR"
if [ "$SCC_DELETE_LOCAL" -eq 0 ]; then
    DEST_FILE="${{DEST_DIR%/}}/selected_mysql_${{SCC_SERVER_SLUG}}_${{RUN_TS}}.tar.gz"
    tar -czf "$DEST_FILE" -C "$SCC_STAGE_DIR" .
fi"#,
            mysql_dump_helpers_bash(),
            pipe = dump_pipe_cmd,
            dext = dump_ext,
        ),
        "all_mysql" => format!(
            r#"{}
DB_LIST=$(scc_mysql_list_dbs | grep -vE '^(Database|information_schema|performance_schema|mysql|sys)$' | sed '/^[[:space:]]*$/d' || true)
if [ -z "$DB_LIST" ]; then
    echo "ERROR: No user MySQL/MariaDB databases found to back up" >&2
    exit 1
fi
mkdir -p "$SCC_STAGE_DIR"
DB_COUNT=0
while IFS= read -r DB_NAME; do
    [ -z "$DB_NAME" ] && continue
    SAFE_DB=$(printf '%s' "$DB_NAME" | tr '/\\ ' '___')
    echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Dumping MySQL DB: $DB_NAME..."
    scc_mysql_dump_one "$DB_NAME" | {pipe} > "$SCC_STAGE_DIR/${{SAFE_DB}}.{dext}"
    DB_COUNT=$((DB_COUNT + 1))
done <<< "$DB_LIST"
echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Completed $DB_COUNT MySQL dump(s) into $SCC_STAGE_DIR"
SIZE=$(python3 -c 'import glob,os; print(sum(os.path.getsize(p) for p in glob.glob(os.environ["SCC_STAGE_DIR"]+"/*.sql*")))' 2>/dev/null || cat "$SCC_STAGE_DIR"/*.sql* | wc -c | tr -d " ")
CLOUD_SOURCE_PATH="$SCC_STAGE_DIR"
if [ "$SCC_DELETE_LOCAL" -eq 0 ]; then
    DEST_FILE="${{DEST_DIR%/}}/all_mysql_${{SCC_SERVER_SLUG}}_${{RUN_TS}}.tar.gz"
    tar -czf "$DEST_FILE" -C "$SCC_STAGE_DIR" .
fi"#,
            mysql_dump_helpers_bash(),
            pipe = dump_pipe_cmd,
            dext = dump_ext,
        ),
        "redis" => r#"
REDIS_BIN=$(command -v redis-cli || command -v valkey-cli || true)
H_ARG=""
[ -n "$SCC_HOST" ] && H_ARG="-h $SCC_HOST"
if [ -n "$SCC_PASS" ]; then
    export REDISCLI_AUTH="$SCC_PASS"
else
    for CF in /etc/redis/redis.conf /etc/redis.conf /etc/valkey/valkey.conf /etc/redis/valkey.conf; do
        if [ -r "$CF" ]; then
            CONF_PW=$(grep -E '^[[:space:]]*requirepass[[:space:]]+' "$CF" 2>/dev/null | head -n1 | awk '{print $2}' | tr -d '"' | tr -d "'")
            [ -n "$CONF_PW" ] && export REDISCLI_AUTH="$CONF_PW" && break
        fi
    done
fi
[ -n "$REDIS_BIN" ] && "$REDIS_BIN" $H_ARG -p "$SCC_PORT" --no-auth-warning bgsave 2>/dev/null || true
sleep 2
RDB_FILE=""
for CAND in /var/lib/redis/dump.rdb /var/lib/redis/6379/dump.rdb /var/lib/valkey/dump.rdb; do
    if [ -f "$CAND" ]; then
        RDB_FILE="$CAND"
        break
    fi
done
if [ -n "$RDB_FILE" ]; then
    cp "$RDB_FILE" "$DEST_FILE"
elif command -v docker >/dev/null 2>&1; then
    DKR="docker"
    ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1 && DKR="sudo -n docker"
    DOCKER_REDIS=$($DKR ps --format '{{.Names}}\t{{.Image}}' 2>/dev/null | grep -iE 'redis|valkey|keydb' | cut -f1 | head -n 1)
    if [ -n "$DOCKER_REDIS" ]; then
        DK_PW="${SCC_PASS:-$($DKR inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DOCKER_REDIS" 2>/dev/null | sed -n 's/^REDIS_PASSWORD=//p' | head -n1)}"
        $DKR exec -e REDISCLI_AUTH="$DK_PW" "$DOCKER_REDIS" sh -c 'BIN=$(command -v redis-cli || command -v valkey-cli); "$BIN" --no-auth-warning bgsave' 2>/dev/null || true
        sleep 2
        $DKR cp "$DOCKER_REDIS:/data/dump.rdb" "$DEST_FILE" 2>/dev/null || $DKR cp "$DOCKER_REDIS:/var/lib/redis/dump.rdb" "$DEST_FILE"
    fi
fi
CLOUD_SOURCE_PATH="$DEST_FILE"
"#.to_string(),
        "directory" => r#"
if [ ! -d "$SCC_TARGET" ]; then
    echo "ERROR: Directory \"$SCC_TARGET\" does not exist" >&2
    exit 1
fi
tar -czf "$DEST_FILE" -C "$(dirname "$SCC_TARGET")" "$(basename "$SCC_TARGET")"
CLOUD_SOURCE_PATH="$DEST_FILE"
"#.to_string(),
        _ => r#"
if [ -n "$SCC_CUSTOM_CMD" ]; then
    eval "$SCC_CUSTOM_CMD"
else
    tar -czf "$DEST_FILE" "$SCC_TARGET"
fi
CLOUD_SOURCE_PATH="$DEST_FILE"
"#.to_string(),
    };

    let mut cloud_logic = String::new();
    if params.storage_provider == "dropbox" {
        if let Some(cfg_str) = params.storage_config_json {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(cfg_str) {
                if let Ok(mut creds) = DropboxCreds::from_json(&v) {
                    let preamble = dropbox_token_bash_preamble(&creds);
                    let py_sync = dropbox_python_sync_script();
                    creds.zeroize_all();
                    cloud_logic = format!(
                        r#"
# --- OFFSITE CLOUD: DROPBOX SYNC & PRUNE ---
{preamble}
dbx_resolve_token

if [ "$SCC_ORGANIZE_BY_DATE" -eq 1 ]; then
    export DBX_REMOTE_DIR="$(scc_render_cloud_path "$DBX_PREFIX")"
    case "$SCC_PATH_TEMPLATE" in
        *"{{datetime}}"*|*"{{date}}"*|*"{{time}}"*)
            DBX_PRUNE_PARENT_DIR=$(dirname "$DBX_REMOTE_DIR")
            [ "$DBX_PRUNE_PARENT_DIR" = "/" ] && DBX_PRUNE_PARENT_DIR=""
            export DBX_PRUNE_PARENT_DIR
            ;;
        *)
            export DBX_PRUNE_PARENT_DIR=""
            ;;
    esac
else
    export DBX_REMOTE_DIR="${{DBX_PREFIX%/}}"
    export DBX_PRUNE_PARENT_DIR=""
fi
export DBX_SOURCE_PATH="$CLOUD_SOURCE_PATH"
export DBX_RETENTION="{cloud_retention}"

echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Uploading backup to Dropbox path: $DBX_REMOTE_DIR..."
if command -v python3 >/dev/null 2>&1; then
    DBX_OUT=$(python3 - << 'SCC_DBX_PY'
{py_sync}
SCC_DBX_PY
)
else
    if [ -d "$DBX_SOURCE_PATH" ]; then
        echo "ERROR: python3 is required on server to upload multi-DB folder backups and prune Dropbox retention" >&2
        exit 1
    fi
    DBX_FSIZE=$(stat -c %s "$DBX_SOURCE_PATH" 2>/dev/null || wc -c < "$DBX_SOURCE_PATH" | tr -d " ")
    if [ "$DBX_FSIZE" -gt 146800640 ]; then
        echo "ERROR: python3 is required for Dropbox uploads larger than 140MB" >&2
        exit 1
    fi
    DBX_CLEAN_DIR="${{DBX_REMOTE_DIR%/}}"
    [[ "$DBX_CLEAN_DIR" != /* ]] && DBX_CLEAN_DIR="/$DBX_CLEAN_DIR"
    DBX_DEST_FILE="${{DBX_CLEAN_DIR%/}}/$(basename "$DBX_SOURCE_PATH")"
    DBX_RESP=$(printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -sS -K - -X POST https://content.dropboxapi.com/2/files/upload \
        --header "Dropbox-API-Arg: {{\"path\": \"$DBX_DEST_FILE\",\"mode\": \"overwrite\",\"autorename\": false,\"mute\": false}}" \
        --header "Content-Type: application/octet-stream" \
        --data-binary @"$DBX_SOURCE_PATH")
    if ! printf '%s' "$DBX_RESP" | grep -q '"id":'; then
        echo "ERROR: Dropbox upload failed: $DBX_RESP" >&2
        exit 1
    fi
    DBX_OUT="SUCCESS:$DBX_DEST_FILE"
fi
printf '%s\n' "$DBX_OUT"
CLOUD_REMOTE_PATH=$(printf '%s\n' "$DBX_OUT" | sed -n 's/^SUCCESS://p' | tail -n1)
[ -z "$CLOUD_REMOTE_PATH" ] && CLOUD_REMOTE_PATH="$DBX_REMOTE_DIR"
CLOUD_UPLOADED=true
CLOUD_PROVIDER="dropbox"
CLOUD_UPLOADED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
"#,
                        preamble = preamble,
                        cloud_retention = params.cloud_retention_count,
                        py_sync = py_sync,
                    );
                }
            }
        }
    } else if params.storage_provider == "s3" {
        if let Some(cfg_str) = params.storage_config_json {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(cfg_str) {
                let bucket = v["bucket"].as_str().unwrap_or("").trim();
                let region = v["region"].as_str().unwrap_or("us-east-1").trim();
                let endpoint = v["endpoint"].as_str().unwrap_or("").trim();
                let access_key = v["access_key_id"].as_str().or_else(|| v["access_key"].as_str()).unwrap_or("").trim();
                let secret_key = v["secret_access_key"].as_str().or_else(|| v["secret_key"].as_str()).unwrap_or("").trim();
                let prefix_val = v["prefix"].as_str().unwrap_or("").trim().trim_matches('/');

                if !bucket.is_empty() && !access_key.is_empty() && !secret_key.is_empty() {
                    let s3_py = s3_python_sync_script();
                    cloud_logic = format!(
                        r#"
# --- OFFSITE CLOUD: S3 SYNC ---
S3_BUCKET=$(printf '%s' '{bucket_b64}' | base64 -d)
S3_REGION=$(printf '%s' '{region_b64}' | base64 -d)
S3_ENDPOINT=$(printf '%s' '{endpoint_b64}' | base64 -d)
S3_ACCESS_KEY=$(printf '%s' '{ak_b64}' | base64 -d)
S3_SECRET_KEY=$(printf '%s' '{sk_b64}' | base64 -d)
S3_BASE_PREFIX=$(printf '%s' '{prefix_b64}' | base64 -d)
export S3_BUCKET S3_REGION S3_ENDPOINT S3_ACCESS_KEY S3_SECRET_KEY
export S3_SOURCE_PATH="$CLOUD_SOURCE_PATH"

if [ "$SCC_ORGANIZE_BY_DATE" -eq 1 ]; then
    S3_RENDERED="$(scc_render_cloud_path "$S3_BASE_PREFIX")"
    export S3_REMOTE_PREFIX="${{S3_RENDERED#/}}"
else
    export S3_REMOTE_PREFIX="$S3_BASE_PREFIX"
fi

echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Uploading backup to S3 bucket $S3_BUCKET (prefix: $S3_REMOTE_PREFIX)..."
if command -v aws >/dev/null 2>&1; then
    ENDPOINT_FLAG=""
    [ -n "$S3_ENDPOINT" ] && ENDPOINT_FLAG="--endpoint-url $S3_ENDPOINT"
    if [ -d "$S3_SOURCE_PATH" ]; then
        AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" AWS_DEFAULT_REGION="$S3_REGION" \
        aws s3 cp "$S3_SOURCE_PATH" "s3://${{S3_BUCKET}}/${{S3_REMOTE_PREFIX}}" --recursive $ENDPOINT_FLAG
        CLOUD_REMOTE_PATH="s3://${{S3_BUCKET}}/${{S3_REMOTE_PREFIX}}"
    else
        S3_FNAME="$(basename "$S3_SOURCE_PATH")"
        S3_KEY="${{S3_REMOTE_PREFIX:+$S3_REMOTE_PREFIX/}}${{S3_FNAME}}"
        AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" AWS_DEFAULT_REGION="$S3_REGION" \
        aws s3 cp "$S3_SOURCE_PATH" "s3://${{S3_BUCKET}}/${{S3_KEY}}" $ENDPOINT_FLAG
        CLOUD_REMOTE_PATH="s3://${{S3_BUCKET}}/${{S3_KEY}}"
    fi
else
    S3_OUT=$(python3 - << 'SCC_S3_PY'
{s3_py}
SCC_S3_PY
)
    printf '%s\n' "$S3_OUT"
    CLOUD_REMOTE_PATH=$(printf '%s\n' "$S3_OUT" | sed -n 's/^SUCCESS://p' | tail -n1)
fi
CLOUD_UPLOADED=true
CLOUD_PROVIDER="s3"
CLOUD_UPLOADED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
"#,
                        bucket_b64 = b64.encode(bucket.as_bytes()),
                        region_b64 = b64.encode(region.as_bytes()),
                        endpoint_b64 = b64.encode(endpoint.as_bytes()),
                        ak_b64 = b64.encode(access_key.as_bytes()),
                        sk_b64 = b64.encode(secret_key.as_bytes()),
                        prefix_b64 = b64.encode(prefix_val.as_bytes()),
                        s3_py = s3_py,
                    );
                }
            }
        }
    }

    let validate_single_file_block = if is_batch_all {
        r#"
if [ -z "$SIZE" ] || [ "$SIZE" -le 20 ]; then
    rm -rf "$SCC_STAGE_DIR" "$DEST_FILE"
    echo "ERROR: Batch database dump produced 0 data bytes" >&2
    echo "{\"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"status\": \"failed\", \"error\": \"Empty batch dump\"}" > "$STATUS_FILE"
    exit 1
fi"#
    } else {
        r#"
if [ ! -f "$DEST_FILE" ]; then
    echo "ERROR: Backup archive was not created on disk: $DEST_FILE" >&2
    echo "{\"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"status\": \"failed\", \"error\": \"Backup file not created\"}" > "$STATUS_FILE"
    exit 1
fi
SIZE=$(stat -c %s "$DEST_FILE" 2>/dev/null || wc -c < "$DEST_FILE" | tr -d " ")
if [ -z "$SIZE" ] || [ "$SIZE" -le 40 ]; then
    rm -f "$DEST_FILE"
    echo "ERROR: Backup produced 0 data bytes" >&2
    echo "{\"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"status\": \"failed\", \"error\": \"Empty backup file (<= 40 bytes)\"}" > "$STATUS_FILE"
    exit 1
fi"#
    };

    let local_prune_block = if is_batch_all {
        r#"
if [ "$SCC_DELETE_LOCAL" -eq 0 ] && [ "$RETENTION" -gt 0 ]; then
    echo "Pruning older local batch archives (retaining latest $RETENTION)..."
    ls -t "${DEST_DIR%/}/${PREFIX}_${SCC_SERVER_SLUG}_"*.tar.gz 2>/dev/null | tail -n +$((RETENTION + 1)) | while read -r old_file; do
        if [ -f "$old_file" ] && [ "$old_file" != "$DEST_FILE" ]; then
            echo "Removing expired local backup: $old_file"
            rm -f "$old_file"
        fi
    done
fi"#
    } else {
        r#"
if [ "$SCC_DELETE_LOCAL" -eq 0 ] && [ "$RETENTION" -gt 0 ]; then
    echo "Pruning older local backups (retaining latest $RETENTION)..."
    if [ "$SCC_ORGANIZE_BY_DATE" -eq 1 ]; then
        ls -1td "${DEST_DIR%/}/${SCC_SERVER_SLUG}/"* 2>/dev/null | tail -n +$((RETENTION + 1)) | while read -r old_dir; do
            if [ -d "$old_dir" ] && [ "$old_dir" != "$SCC_STAGE_DIR" ]; then
                echo "Removing expired local run folder: $old_dir"
                rm -rf "$old_dir"
            fi
        done
    else
        ls -t "${DEST_DIR%/}/${PREFIX}_${SANITIZED_TARGET}_"* 2>/dev/null | tail -n +$((RETENTION + 1)) | while read -r old_file; do
            if [ -f "$old_file" ] && [ "$old_file" != "$DEST_FILE" ]; then
                echo "Removing expired backup: $old_file"
                rm -f "$old_file"
            fi
        done
    fi
fi"#
    };

    format!(
        r#"#!/usr/bin/env bash
# ==============================================================================
# Server Command Center - Native Automated Cron Backup Script
# Schedule ID: {schedule_id}
# Schedule Name: {name}
# Target: {target_type} -> {effective_target}
# ==============================================================================
set -e
set -o pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"

SCC_USER=$(printf '%s' '{db_user_b64}' | base64 -d)
SCC_PASS=$(printf '%s' '{db_pass_b64}' | base64 -d)
SCC_HOST=$(printf '%s' '{db_host_b64}' | base64 -d)
SCC_PORT="{port_num}"
DEST_DIR=$(printf '%s' '{dest_dir_b64}' | base64 -d)
SCC_SERVER_SLUG=$(printf '%s' '{server_slug_b64}' | base64 -d)
[ -z "$SCC_SERVER_SLUG" ] && SCC_SERVER_SLUG="$(hostname -s 2>/dev/null || echo server)"
SCC_SERVER_ENV=$(printf '%s' '{server_env_b64}' | base64 -d)
SCC_POLICY_SLUG=$(printf '%s' '{policy_slug_b64}' | base64 -d)
SCC_PATH_TEMPLATE=$(printf '%s' '{path_tpl_b64}' | base64 -d)
SCC_TARGET=$(printf '%s' '{target_b64}' | base64 -d)
SCC_CUSTOM_CMD=$(printf '%s' '{custom_b64}' | base64 -d)
export SCC_TZ=$(printf '%s' '{tz_b64}' | base64 -d)
[ -z "$SCC_TZ" ] && export SCC_TZ="UTC"

SCC_DELETE_LOCAL={delete_local_int}
SCC_ORGANIZE_BY_DATE={organize_int}
RETENTION={retention_count}
PREFIX="{prefix}"
SANITIZED_TARGET="{sanitized_target}"

mkdir -p "$DEST_DIR"
RUN_DATE="$(TZ="$SCC_TZ" date +"%Y-%m-%d")"
RUN_TIME="$(TZ="$SCC_TZ" date +"%I-%M%p")"
RUN_TS="${{RUN_DATE}}_${{RUN_TIME}}"
RUN_ID="$(TZ="$SCC_TZ" date +%Y%m%d_%H%M%S)"
export SCC_STAGE_DIR="${{DEST_DIR%/}}/${{SCC_SERVER_SLUG}}/${{RUN_TS}}"

scc_render_cloud_path() {{
    local BASE_ROOT="$1"
    local P="$SCC_PATH_TEMPLATE"
    P="${{P//\{{root\}}/$BASE_ROOT}}"
    P="${{P//\{{server\}}/$SCC_SERVER_SLUG}}"
    P="${{P//\{{env\}}/$SCC_SERVER_ENV}}"
    P="${{P//\{{policy\}}/$SCC_POLICY_SLUG}}"
    P="${{P//\{{datetime\}}/$RUN_TS}}"
    P="${{P//\{{date\}}/$RUN_DATE}}"
    P="${{P//\{{time\}}/$RUN_TIME}}"
    P=$(printf '%s' "$P" | sed 's://*:/:g; s:/*$::')
    [[ "$P" != /* ]] && P="/$P"
    printf '%s' "$P"
}}

if [ "$SCC_ORGANIZE_BY_DATE" -eq 1 ]; then
    mkdir -p "$SCC_STAGE_DIR"
    DEST_FILE="${{SCC_STAGE_DIR}}/${{PREFIX}}_${{SANITIZED_TARGET}}_${{RUN_TS}}.{ext}"
else
    DEST_FILE="${{DEST_DIR%/}}/${{PREFIX}}_${{SANITIZED_TARGET}}_${{RUN_ID}}.{ext}"
fi

STATUS_FILE="{script_dir}/scc_backup_{schedule_id}.status"
MANIFEST_FILE="{script_dir}/scc_backup_manifest.jsonl"

trap 'ERR_CODE=$?; echo "{{\"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\", \"status\": \"failed\", \"error\": \"Command exited with code $ERR_CODE\"}}" > "$STATUS_FILE"' ERR

CLOUD_UPLOADED=false
CLOUD_PROVIDER=""
CLOUD_REMOTE_PATH=""
CLOUD_UPLOADED_AT=""
CLOUD_SOURCE_PATH="$DEST_FILE"
SIZE=0

echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Starting automated backup ({target_type}) for $SCC_TARGET..."

# 1. Execute database / filesystem dump
{dump_logic}

# 2. Verify creation and non-zero size
{validate_single_file_block}

echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Backup dump created successfully ($SIZE bytes)"

# 3. Offsite Cloud Sync + Retention Pruning
{cloud_logic}

# 4. Local Cleanup / Local Retention Policy
if [ -d "$SCC_STAGE_DIR" ] && [ "$SCC_DELETE_LOCAL" -eq 1 ] && [ "$CLOUD_UPLOADED" = "true" ]; then
    echo "Cleaning up local staging files after verified cloud upload..."
    rm -rf "$SCC_STAGE_DIR" "$DEST_FILE"
    rmdir "${{DEST_DIR%/}}/${{SCC_SERVER_SLUG}}" 2>/dev/null || true
elif [ -d "$SCC_STAGE_DIR" ] && [ "{is_batch_flag}" -eq 1 ] && [ "$SCC_DELETE_LOCAL" -eq 0 ]; then
    # Batch tarball already saved at $DEST_FILE; remove loose intermediate stage dir
    rm -rf "$SCC_STAGE_DIR"
fi
{local_prune_block}

RECORD_DEST="$DEST_FILE"
if [ "$SCC_DELETE_LOCAL" -eq 1 ] && [ "$CLOUD_UPLOADED" = "true" ] && [ -n "$CLOUD_REMOTE_PATH" ]; then
    RECORD_DEST="$CLOUD_REMOTE_PATH"
fi

# 5. Record final status and append to sync manifest
NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export RECORD_DEST SIZE NOW_ISO SCC_TARGET CLOUD_UPLOADED CLOUD_PROVIDER CLOUD_REMOTE_PATH CLOUD_UPLOADED_AT STATUS_FILE MANIFEST_FILE
if command -v python3 >/dev/null 2>&1; then
    python3 - << 'SCC_REC_PY'
import json, os
rec_st = {{
    "timestamp": os.environ.get("NOW_ISO", ""),
    "status": "success",
    "file": os.environ.get("RECORD_DEST", ""),
    "size": int(os.environ.get("SIZE", "0") or "0"),
    "cloud_uploaded": os.environ.get("CLOUD_UPLOADED") == "true",
    "cloud_provider": os.environ.get("CLOUD_PROVIDER") or None,
    "cloud_remote_path": os.environ.get("CLOUD_REMOTE_PATH") or None,
    "cloud_uploaded_at": os.environ.get("CLOUD_UPLOADED_AT") or None,
}}
with open(os.environ["STATUS_FILE"], "w", encoding="utf-8") as f:
    f.write(json.dumps(rec_st) + "\n")

rec_mf = {{
    "schedule_id": "{schedule_id}",
    "target": os.environ.get("SCC_TARGET", ""),
    "destination": os.environ.get("RECORD_DEST", ""),
    "size_bytes": int(os.environ.get("SIZE", "0") or "0"),
    "status": "success",
    "created_at": os.environ.get("NOW_ISO", ""),
    "cloud_uploaded": os.environ.get("CLOUD_UPLOADED") == "true",
    "cloud_provider": os.environ.get("CLOUD_PROVIDER") or None,
    "cloud_remote_path": os.environ.get("CLOUD_REMOTE_PATH") or None,
    "cloud_uploaded_at": os.environ.get("CLOUD_UPLOADED_AT") or None,
}}
with open(os.environ["MANIFEST_FILE"], "a", encoding="utf-8") as f:
    f.write(json.dumps(rec_mf) + "\n")
SCC_REC_PY
else
    echo "{{\"timestamp\": \"$NOW_ISO\", \"status\": \"success\", \"file\": \"$RECORD_DEST\", \"size\": $SIZE, \"cloud_uploaded\": $CLOUD_UPLOADED, \"cloud_provider\": \"$CLOUD_PROVIDER\", \"cloud_remote_path\": \"$CLOUD_REMOTE_PATH\"}}" > "$STATUS_FILE"
    echo "{{\"schedule_id\": \"{schedule_id}\", \"target\": \"$SCC_TARGET\", \"destination\": \"$RECORD_DEST\", \"size_bytes\": $SIZE, \"status\": \"success\", \"created_at\": \"$NOW_ISO\", \"cloud_uploaded\": $CLOUD_UPLOADED, \"cloud_provider\": \"$CLOUD_PROVIDER\", \"cloud_remote_path\": \"$CLOUD_REMOTE_PATH\", \"cloud_uploaded_at\": \"$CLOUD_UPLOADED_AT\"}}" >> "$MANIFEST_FILE"
fi

echo "[$(TZ="$SCC_TZ" date '+%Y-%m-%d %H:%M:%S')] Backup schedule execution complete."
"#,
        schedule_id = params.schedule_id,
        name = params.name,
        target_type = target_type,
        effective_target = effective_target,
        db_user_b64 = db_user_b64,
        db_pass_b64 = db_pass_b64,
        db_host_b64 = db_host_b64,
        port_num = port_num,
        dest_dir_b64 = dest_dir_b64,
        server_slug_b64 = server_slug_b64,
        server_env_b64 = server_env_b64,
        policy_slug_b64 = policy_slug_b64,
        path_tpl_b64 = path_tpl_b64,
        target_b64 = target_b64,
        custom_b64 = custom_b64,
        tz_b64 = tz_b64,
        delete_local_int = if effective_delete_local { 1 } else { 0 },
        organize_int = if params.organize_by_server_date { 1 } else { 0 },
        retention_count = params.retention_count,
        prefix = prefix,
        sanitized_target = sanitized_target,
        ext = ext,
        script_dir = params.script_dir,
        dump_logic = dump_logic,
        validate_single_file_block = validate_single_file_block,
        cloud_logic = cloud_logic,
        is_batch_flag = if is_batch_all { 1 } else { 0 },
        local_prune_block = local_prune_block,
    )
}

fn sync_manifest_value_into_db(
    conn: &rusqlite::Connection,
    server_id: &str,
    v: &serde_json::Value,
) {
    let Some(dest) = v["destination"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return;
    };
    let Some(tgt) = v["target"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return;
    };
    let Some(ts) = v["created_at"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return;
    };

    let size = v["size_bytes"].as_i64();
    let cloud_uploaded = v["cloud_uploaded"].as_bool().unwrap_or(false);
    let cloud_provider = v["cloud_provider"].as_str().filter(|s| !s.trim().is_empty());
    let cloud_remote_path = v["cloud_remote_path"].as_str().filter(|s| !s.trim().is_empty());
    let cloud_uploaded_at = v["cloud_uploaded_at"].as_str().filter(|s| !s.trim().is_empty());

    let existing_id: Option<String> = conn
        .query_row(
            "SELECT id FROM backups WHERE server_id = ?1 AND destination = ?2 LIMIT 1",
            rusqlite::params![server_id, dest],
            |r| r.get(0),
        )
        .ok();

    if let Some(eid) = existing_id {
        if cloud_uploaded {
            let _ = conn.execute(
                "UPDATE backups
                 SET cloud_uploaded = 1,
                     cloud_provider = COALESCE(?1, cloud_provider),
                     cloud_remote_path = COALESCE(?2, cloud_remote_path),
                     cloud_uploaded_at = COALESCE(?3, cloud_uploaded_at),
                     size_bytes = COALESCE(?4, size_bytes)
                 WHERE id = ?5",
                rusqlite::params![cloud_provider, cloud_remote_path, cloud_uploaded_at, size, eid],
            );
        }
    } else {
        let id = format!("cron_{}", Uuid::new_v4().simple());
        let _ = conn.execute(
            "INSERT OR IGNORE INTO backups
             (id, server_id, target, destination, size_bytes, status, created_at,
              cloud_uploaded, cloud_provider, cloud_remote_path, cloud_uploaded_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 'success', ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                id,
                server_id,
                tgt,
                dest,
                size,
                ts,
                if cloud_uploaded { 1 } else { 0 },
                cloud_provider,
                cloud_remote_path,
                cloud_uploaded_at,
            ],
        );
    }
}

fn cleanup_schedule_keychain_secrets(schedule_id: &str) {
    let _ = crate::secrets::keychain::delete_secret(&schedule_db_keychain_ref(schedule_id));
    let _ = crate::secrets::keychain::delete_secret(&schedule_cloud_keychain_ref(schedule_id));
}

#[tauri::command]
pub async fn list_backup_schedules(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<Vec<BackupSchedule>> {
    // 1. Fetch from SQLite
    let mut schedules = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let sql = format!(
            "SELECT {} FROM backup_schedules WHERE server_id = ?1 ORDER BY created_at DESC",
            BACKUP_SCHEDULE_SELECT_COLS
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| CommandError::Database(e.to_string()))?;
        let rows = stmt.query_map([&server_id], map_backup_schedule_row).map_err(|e| CommandError::Database(e.to_string()))?;

        let mut res = Vec::new();
        for row in rows {
            if let Ok(item) = row {
                res.push(sanitize_schedule_for_client(item));
            }
        }
        res
    };

    // 2. Synchronize real-time status and remote cron manifest from the server
    if let Ok(sudo) = resolve_sudo_context(&state.db, &server_id) {
        if let Ok(session_arc) = state.session_manager.get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone()).await {
            let mut session = session_arc.lock().await;

            // Sync manifest entries created by server cron into the backups table (including cloud_remote_path metadata)
            let sync_cmd = r#"
MANIFEST="/var/scripts/scc_backup_manifest.jsonl"
[ ! -f "$MANIFEST" ] && [ -f /root/.scc_backups/scc_backup_manifest.jsonl ] && MANIFEST="/root/.scc_backups/scc_backup_manifest.jsonl"
[ ! -f "$MANIFEST" ] && MANIFEST="$HOME/.scc_backups/scc_backup_manifest.jsonl"
if [ -f "$MANIFEST" ]; then
    tail -n 60 "$MANIFEST"
fi
"#;
            if let Ok(manifest_out) = exec_privileged_bash(&mut session, &sudo, sync_cmd, Duration::from_secs(8)).await {
                if !manifest_out.stdout.trim().is_empty() {
                    if let Ok(conn) = state.db.lock() {
                        for line in manifest_out.stdout.lines() {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            if let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) {
                                sync_manifest_value_into_db(&conn, &server_id, &v);
                            }
                        }
                    }
                }
            }

            // Read real-time status files for each schedule
            for sched in &mut schedules {
                let explicit_status = sched.remote_script_path.as_deref()
                    .map(|p| format!("{}.status", p.trim_end_matches(".sh")));
                let status_cmd = if let Some(ref exp) = explicit_status {
                    format!(
                        "cat \"{}\" 2>/dev/null || cat \"/var/scripts/scc_backup_{}.status\" 2>/dev/null || cat \"/root/.scc_backups/scc_backup_{}.status\" 2>/dev/null || cat \"$HOME/.scc_backups/scc_backup_{}.status\" 2>/dev/null || true",
                        exp, sched.id, sched.id, sched.id
                    )
                } else {
                    format!(
                        "cat \"/var/scripts/scc_backup_{}.status\" 2>/dev/null || cat \"/root/.scc_backups/scc_backup_{}.status\" 2>/dev/null || cat \"$HOME/.scc_backups/scc_backup_{}.status\" 2>/dev/null || true",
                        sched.id, sched.id, sched.id
                    )
                };
                if let Ok(status_out) = exec_privileged_bash(&mut session, &sudo, &status_cmd, Duration::from_secs(6)).await {
                    let txt = status_out.stdout.trim();
                    if !txt.is_empty() {
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(txt) {
                            if let Some(ts) = v["timestamp"].as_str() {
                                sched.last_run_at = Some(ts.to_string());
                            }
                            if let Some(st) = v["status"].as_str() {
                                sched.last_status = Some(st.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(schedules)
}

#[tauri::command]
pub async fn get_backup_schedule_log(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    schedule_id: String,
) -> CommandResult<String> {
    if server_id.trim().is_empty() || schedule_id.trim().is_empty() {
        return Err(CommandError::Validation(
            "Server ID and Schedule ID are required".into(),
        ));
    }

    let remote_script_path: Option<String> = {
        let conn = state
            .db
            .lock()
            .map_err(|e| CommandError::Database(e.to_string()))?;
        conn.query_row(
            "SELECT remote_script_path FROM backup_schedules WHERE id = ?1 AND server_id = ?2",
            rusqlite::params![schedule_id, server_id],
            |row| row.get(0),
        )
        .ok()
        .flatten()
    };

    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state
        .session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let explicit_base = remote_script_path
        .as_deref()
        .map(|p| p.trim_end_matches(".sh").to_string());

    let cmd = if let Some(base) = explicit_base {
        format!(
            r#"
echo "=== STATUS ==="
cat "{base}.status" 2>/dev/null || cat "/var/scripts/scc_backup_{id}.status" 2>/dev/null || cat "/root/.scc_backups/scc_backup_{id}.status" 2>/dev/null || cat "$HOME/.scc_backups/scc_backup_{id}.status" 2>/dev/null || echo "No status file yet"
echo ""
echo "=== CRON LOG (last 200 lines) ==="
(tail -n 200 "{base}.log" 2>/dev/null || tail -n 200 "/var/scripts/scc_backup_{id}.log" 2>/dev/null || tail -n 200 "/root/.scc_backups/scc_backup_{id}.log" 2>/dev/null || tail -n 200 "$HOME/.scc_backups/scc_backup_{id}.log" 2>/dev/null) || echo "No log output recorded yet. Click 'Run Now' to test immediately."
"#,
            base = base,
            id = schedule_id
        )
    } else {
        format!(
            r#"
echo "=== STATUS ==="
cat "/var/scripts/scc_backup_{id}.status" 2>/dev/null || cat "/root/.scc_backups/scc_backup_{id}.status" 2>/dev/null || cat "$HOME/.scc_backups/scc_backup_{id}.status" 2>/dev/null || echo "No status file yet"
echo ""
echo "=== CRON LOG (last 200 lines) ==="
(tail -n 200 "/var/scripts/scc_backup_{id}.log" 2>/dev/null || tail -n 200 "/root/.scc_backups/scc_backup_{id}.log" 2>/dev/null || tail -n 200 "$HOME/.scc_backups/scc_backup_{id}.log" 2>/dev/null) || echo "No log output recorded yet. Click 'Run Now' to test immediately."
"#,
            id = schedule_id
        )
    };

    let out = exec_privileged_bash(&mut session, &sudo, &cmd, Duration::from_secs(15)).await?;
    let combined = format!("{}\n{}", out.stdout.trim(), out.stderr.trim())
        .trim()
        .to_string();
    Ok(crate::secrets::redact::redact_secrets(&combined))
}

async fn install_schedule_on_server(
    db: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    session_manager: &crate::ssh::session_manager::SessionManager,
    app_handle: &tauri::AppHandle,
    target_server_id: &str,
    options: &CreateBackupScheduleOptions,
    existing_schedule_id: Option<&str>,
) -> CommandResult<BackupSchedule> {
    let name = options.name.trim();
    if name.is_empty() {
        return Err(CommandError::Validation("Schedule name cannot be empty".into()));
    }

    let target_type = options.target_type.trim();
    let effective_target_name = if target_type == "all_mysql" && options.target_name.trim().is_empty() {
        "All MySQL Databases".to_string()
    } else if target_type == "all_postgres" && options.target_name.trim().is_empty() {
        "All PostgreSQL Databases".to_string()
    } else {
        options.target_name.trim().to_string()
    };

    if effective_target_name.is_empty() {
        return Err(CommandError::Validation("Target name/path cannot be empty".into()));
    }

    let cron_expr = options.cron_expression.trim();
    let parts: Vec<&str> = cron_expr.split_whitespace().collect();
    if parts.len() != 5 {
        return Err(CommandError::Validation(
            "Cron expression must contain exactly 5 space-separated fields (minute, hour, day-of-month, month, day-of-week), e.g. '0 3,15 * * *' for twice daily.".into()
        ));
    }

    let cloud_config_id_clean = options
        .cloud_config_id
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // Resolve cloud config + server metadata briefly under DB lock (no lock held across SSH await)
    let (resolved_provider, mut hydrated_cloud_cfg, mut masked_cloud_cfg, server_name, server_hostname, server_env) = {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let (srv_name, srv_host, srv_env) = conn
            .query_row(
                "SELECT name, hostname, environment FROM servers WHERE id = ?1",
                rusqlite::params![target_server_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
            )
            .map_err(|_| CommandError::NotFound(format!("Server '{}' not found", target_server_id)))?;

        if let Some(ref cid) = cloud_config_id_clean {
            let (prov, hydrated) = load_hydrated_cloud_config(&conn, cid)?;
            let masked = mask_cloud_config_for_ui(&hydrated, None);
            (prov, Some(hydrated), Some(masked), srv_name, srv_host, srv_env)
        } else {
            let prov = options
                .storage_provider
                .as_deref()
                .or(options.cloud_provider.as_deref())
                .unwrap_or("none")
                .trim()
                .to_lowercase();
            let raw_cfg = options.storage_config.as_deref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            if let Some(ref raw) = raw_cfg {
                let (masked, _, _) = split_and_mask_cloud_config(raw, None)?;
                (prov, raw_cfg, Some(masked), srv_name, srv_host, srv_env)
            } else {
                (prov, None, None, srv_name, srv_host, srv_env)
            }
        }
    };

    let is_update = existing_schedule_id.is_some();
    let schedule_id = existing_schedule_id
        .map(|s| s.to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let existing_active: bool = if let Some(eid) = existing_schedule_id {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.query_row(
            "SELECT is_active FROM backup_schedules WHERE id = ?1",
            rusqlite::params![eid],
            |row| row.get::<_, i64>(0),
        )
        .map(|v| v == 1)
        .unwrap_or(true)
    } else {
        true
    };
    let keep_active = existing_active;
    let dest_dir = options
        .destination_dir
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("/var/backups");
    let retention = options.retention_count.unwrap_or(7).max(0);
    let cloud_retention = options.cloud_retention_count.unwrap_or(7).max(0);
    let delete_local = options.delete_local_after_upload.unwrap_or(false) && resolved_provider != "none";
    let organize_by_date = options.organize_by_server_date.unwrap_or(true);
    let timezone = options
        .timezone
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("UTC");
    let cloud_path_template = sanitize_cloud_path_template(options.cloud_path_template.as_deref());
    let dump_format = normalize_dump_format(options.dump_format.as_deref()).to_string();
    let start_time = Instant::now();
    let server_slug = normalize_server_slug(&server_name);

    // 1. Store secrets securely in OS Keychain before deploying (or load existing on edit)
    let db_pass_clean_opt: Option<String> = options
        .db_password
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !is_masked_secret(s));
    if let Some(ref pw) = db_pass_clean_opt {
        let mut pw_buf = pw.clone();
        let store_res = crate::secrets::keychain::store_secret(&schedule_db_keychain_ref(&schedule_id), &pw_buf);
        pw_buf.zeroize();
        store_res?;
    }
    let mut effective_db_pass: Option<String> = if db_pass_clean_opt.is_some() {
        db_pass_clean_opt.clone()
    } else if is_update {
        crate::secrets::keychain::read_secret(&schedule_db_keychain_ref(&schedule_id))
            .ok()
            .filter(|s| !s.is_empty())
    } else {
        None
    };
    if cloud_config_id_clean.is_none() {
        if let Some(ref raw) = hydrated_cloud_cfg {
            let (_, mut secrets_only, mut secret_vals) = split_and_mask_cloud_config(raw, None)?;
            let store_res = crate::secrets::keychain::store_secret(&schedule_cloud_keychain_ref(&schedule_id), &secrets_only);
            secrets_only.zeroize();
            for mut s in secret_vals.drain(..) {
                s.zeroize();
            }
            store_res?;
        }
    }

    // 2. Acquire pooled SSH session + sudo context
    let sudo = resolve_sudo_context(db, target_server_id)?;
    let session_arc = session_manager
        .get_or_connect(target_server_id.to_string(), db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // 3. Determine remote script directory & timezone-translated cron schedule
    let dir_detect_cmd = r#"
if [ -d /var/scripts ] || mkdir -p /var/scripts 2>/dev/null; then
    echo "/var/scripts"
else
    mkdir -p "$HOME/.scc_backups" && echo "$HOME/.scc_backups"
fi
"#;
    let dir_out = exec_privileged_bash(&mut session, &sudo, dir_detect_cmd, Duration::from_secs(12)).await?;
    if dir_out.exit_status.unwrap_or(0) != 0 {
        cleanup_schedule_keychain_secrets(&schedule_id);
        return Err(CommandError::Internal(format!(
            "Failed to prepare remote script directory: {}",
            sudo.sanitize_text(&dir_out.combined())
        )));
    }
    let script_dir = dir_out.stdout.trim().lines().last().unwrap_or("/var/scripts").to_string();
    let script_path = format!("{}/scc_backup_{}.sh", script_dir, schedule_id);
    let log_path = format!("{}/scc_backup_{}.log", script_dir, schedule_id);

    let effective_cron = resolve_server_cron_expression(&mut session, &sudo, cron_expr, timezone).await;

    // 4. Generate script content and write to remote server + install crontab atomically as elevated user
    let mut script_content = generate_cron_backup_script(&CronScriptParams {
        schedule_id: &schedule_id,
        name,
        server_slug: &server_slug,
        server_env: &server_env,
        target_type,
        target_name: &effective_target_name,
        destination_dir: dest_dir,
        retention_count: retention,
        delete_local_after_upload: delete_local,
        cloud_retention_count: cloud_retention,
        organize_by_server_date: organize_by_date,
        timezone,
        cloud_path_template: &cloud_path_template,
        dump_format: &dump_format,
        db_user: options.db_user.as_deref(),
        db_password: effective_db_pass.as_deref(),
        db_host: options.db_host.as_deref(),
        db_port: options.db_port,
        custom_command: options.custom_command.as_deref(),
        storage_provider: &resolved_provider,
        storage_config_json: hydrated_cloud_cfg.as_deref(),
        script_dir: &script_dir,
    });
    if let Some(ref mut cfg) = hydrated_cloud_cfg {
        cfg.zeroize();
    }
    let has_db_password_flag = effective_db_pass.is_some();
    if let Some(ref mut pw) = effective_db_pass {
        pw.zeroize();
    }

    let b64_script = b64.encode(script_content.as_bytes());
    script_content.zeroize();

    let mut install_cmd = if keep_active {
        format!(
            r#"set -e
printf '%s' '{b64_script}' | base64 -d > "{script_path}"
chmod 700 "{script_path}"
EXISTING=$(crontab -l 2>/dev/null | grep -v "SCC_BACKUP_{id}" || true)
NEW_CRON="{effective_cron} /bin/bash \"{script_path}\" >> \"{log_path}\" 2>&1 # SCC_BACKUP_{id}"
printf "%s\n%s\n" "$EXISTING" "$NEW_CRON" | sed "/^[[:space:]]*$/d" | crontab -
crontab -l 2>/dev/null | grep "SCC_BACKUP_{id}"
"#,
            b64_script = b64_script,
            id = schedule_id,
            effective_cron = effective_cron,
            script_path = script_path,
            log_path = log_path
        )
    } else {
        format!(
            r#"set -e
printf '%s' '{b64_script}' | base64 -d > "{script_path}"
chmod 700 "{script_path}"
EXISTING=$(crontab -l 2>/dev/null | grep -v "SCC_BACKUP_{id}" || true)
printf "%s\n" "$EXISTING" | sed "/^[[:space:]]*$/d" | crontab - || true
echo "PAUSED"
"#,
            b64_script = b64_script,
            id = schedule_id,
            script_path = script_path
        )
    };

    let cron_res = exec_privileged_bash(&mut session, &sudo, &install_cmd, Duration::from_secs(20)).await;
    install_cmd.zeroize();
    let cron_res = match cron_res {
        Ok(r) if r.exit_status.unwrap_or(0) == 0 && !r.stdout.trim().is_empty() => r,
        Ok(r) => {
            cleanup_schedule_keychain_secrets(&schedule_id);
            return Err(CommandError::Internal(format!(
                "Failed to register cron job on server crontab: {}",
                sudo.sanitize_text(&r.combined())
            )));
        }
        Err(e) => {
            cleanup_schedule_keychain_secrets(&schedule_id);
            return Err(e);
        }
    };
    let _ = cron_res;

    let now_iso = chrono::Utc::now().to_rfc3339();

    // 5. Store or update in local SQLite (NEVER store plaintext db_password or cloud secrets in SQLite)
    let active_flag = if keep_active { 1_i64 } else { 0_i64 };
    {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        if is_update {
            conn.execute(
                "UPDATE backup_schedules SET
                    name = ?2, target_type = ?3, target_name = ?4, cron_expression = ?5,
                    destination_dir = ?6, retention_count = ?7, db_user = ?8, db_host = ?9,
                    db_port = ?10, custom_command = ?11, storage_provider = ?12, storage_config = ?13,
                    is_active = ?14, remote_script_path = ?15, updated_at = ?16,
                    delete_local_after_upload = ?17, cloud_retention_count = ?18, organize_by_server_date = ?19,
                    timezone = ?20, cloud_config_id = ?21, cloud_path_template = ?22, dump_format = ?23
                 WHERE id = ?1",
                rusqlite::params![
                    schedule_id,
                    name,
                    target_type,
                    effective_target_name,
                    cron_expr,
                    dest_dir,
                    retention,
                    options.db_user,
                    options.db_host,
                    options.db_port,
                    options.custom_command,
                    resolved_provider,
                    masked_cloud_cfg,
                    active_flag,
                    script_path,
                    now_iso,
                    if delete_local { 1 } else { 0 },
                    cloud_retention,
                    if organize_by_date { 1 } else { 0 },
                    timezone,
                    cloud_config_id_clean,
                    cloud_path_template,
                    dump_format,
                ],
            ).map_err(|e| CommandError::Database(e.to_string()))?;
        } else {
            conn.execute(
                "INSERT INTO backup_schedules (
                    id, server_id, name, target_type, target_name, cron_expression,
                    destination_dir, retention_count, db_user, db_password, db_host,
                    db_port, custom_command, storage_provider, storage_config,
                    is_active, remote_script_path, last_status, created_at, updated_at,
                    delete_local_after_upload, cloud_retention_count, organize_by_server_date,
                    timezone, cloud_config_id, cloud_path_template, dump_format
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 'active', ?17, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                rusqlite::params![
                    schedule_id,
                    target_server_id,
                    name,
                    target_type,
                    effective_target_name,
                    cron_expr,
                    dest_dir,
                    retention,
                    options.db_user,
                    options.db_host,
                    options.db_port,
                    options.custom_command,
                    resolved_provider,
                    masked_cloud_cfg,
                    active_flag,
                    script_path,
                    now_iso,
                    if delete_local { 1 } else { 0 },
                    cloud_retention,
                    if organize_by_date { 1 } else { 0 },
                    timezone,
                    cloud_config_id_clean,
                    cloud_path_template,
                    dump_format,
                ],
            ).map_err(|e| CommandError::Database(e.to_string()))?;
        }

        log_activity(&conn, ActivityEntry {
            server_id: Some(target_server_id.to_string()),
            action: actions::CREATE_BACKUP_SCHEDULE.into(),
            target: Some(name.to_string()),
            status: "success".into(),
            detail: Some(format!(
                "{} server cron schedule '{}' (cron: '{}', tz: '{}', effective: '{}', provider: {}, del_local: {}, script: '{}')",
                if is_update { "Updated" } else { "Created" },
                name, cron_expr, timezone, effective_cron, resolved_provider, delete_local, script_path
            )),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    Ok(BackupSchedule {
        id: schedule_id,
        server_id: target_server_id.to_string(),
        name: name.to_string(),
        target_type: target_type.to_string(),
        target_name: effective_target_name,
        cron_expression: cron_expr.to_string(),
        destination_dir: dest_dir.to_string(),
        retention_count: retention,
        db_user: options.db_user.clone(),
        db_password: None,
        has_db_password: has_db_password_flag,
        db_host: options.db_host.clone(),
        db_port: options.db_port,
        custom_command: options.custom_command.clone(),
        cloud_provider: resolved_provider.clone(),
        storage_provider: resolved_provider,
        storage_config: masked_cloud_cfg.take(),
        cloud_config_id: cloud_config_id_clean,
        enabled: keep_active,
        is_active: keep_active,
        remote_script_path: Some(script_path),
        delete_local_after_upload: delete_local,
        cloud_retention_count: cloud_retention,
        organize_by_server_date: organize_by_date,
        timezone: timezone.to_string(),
        cloud_path_template,
        dump_format,
        server_name: Some(server_name),
        server_hostname: Some(server_hostname),
        last_run_at: None,
        last_status: Some(if keep_active { "active".into() } else { "paused".into() }),
        created_at: now_iso.clone(),
        updated_at: now_iso,
    })
}

#[tauri::command]
pub async fn create_backup_schedule(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    options: CreateBackupScheduleOptions,
) -> CommandResult<BackupSchedule> {
    let target_server_id = server_id
        .or_else(|| options.server_id.clone())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| CommandError::Validation("Server ID is required to create backup schedule".into()))?;

    install_schedule_on_server(
        &state.db,
        &state.session_manager,
        &app_handle,
        &target_server_id,
        &options,
        None,
    )
    .await
}

#[tauri::command]
pub async fn update_backup_schedule(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    schedule_id: String,
    options: CreateBackupScheduleOptions,
) -> CommandResult<BackupSchedule> {
    let resolved_server_id = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let db_sid: String = conn.query_row(
            "SELECT server_id FROM backup_schedules WHERE id = ?1",
            rusqlite::params![schedule_id],
            |row| row.get(0),
        ).map_err(|_| CommandError::NotFound(format!("Backup schedule {} not found", schedule_id)))?;
        server_id
            .or_else(|| options.server_id.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(db_sid)
    };

    install_schedule_on_server(
        &state.db,
        &state.session_manager,
        &app_handle,
        &resolved_server_id,
        &options,
        Some(&schedule_id),
    )
    .await
}

#[tauri::command]
pub async fn toggle_backup_schedule(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    schedule_id: String,
    enable: Option<bool>,
    enabled: Option<bool>,
) -> CommandResult<BackupSchedule> {
    let should_enable = enable.or(enabled).unwrap_or(true);
    let start_time = Instant::now();

    // 1. Fetch existing schedule from DB
    let sched = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        fetch_backup_schedule_by_id(&conn, &schedule_id, server_id.as_deref())?
    };

    let target_server_id = sched.server_id.clone();

    // 2. Connect to server
    let sudo = resolve_sudo_context(&state.db, &target_server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(target_server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // 3. Add or remove from elevated server crontab
    let script_path = sched.remote_script_path.clone().unwrap_or_else(|| format!("/var/scripts/scc_backup_{}.sh", schedule_id));
    let log_path = format!("{}.log", script_path.trim_end_matches(".sh"));

    if should_enable {
        let effective_cron = resolve_server_cron_expression(&mut session, &sudo, &sched.cron_expression, &sched.timezone).await;
        let install_cron_cmd = format!(
            r#"
EXISTING=$(crontab -l 2>/dev/null | grep -v "SCC_BACKUP_{id}" || true)
NEW_CRON="{effective_cron} /bin/bash \"{script_path}\" >> \"{log_path}\" 2>&1 # SCC_BACKUP_{id}"
printf "%s\n%s\n" "$EXISTING" "$NEW_CRON" | sed "/^[[:space:]]*$/d" | crontab -
"#,
            id = schedule_id,
            effective_cron = effective_cron,
            script_path = script_path,
            log_path = log_path
        );
        let out = exec_privileged_bash(&mut session, &sudo, &install_cron_cmd, Duration::from_secs(15)).await?;
        if out.exit_status.unwrap_or(0) != 0 {
            return Err(CommandError::Internal(sudo.sanitize_text(&out.combined())));
        }
    } else {
        let remove_cron_cmd = format!(
            r#"
REMAINING=$(crontab -l 2>/dev/null | grep -v "SCC_BACKUP_{id}" || true)
if [ -n "$REMAINING" ]; then
    printf "%s\n" "$REMAINING" | sed "/^[[:space:]]*$/d" | crontab -
else
    crontab -r 2>/dev/null || true
fi
"#,
            id = schedule_id
        );
        let out = exec_privileged_bash(&mut session, &sudo, &remove_cron_cmd, Duration::from_secs(15)).await?;
        if out.exit_status.unwrap_or(0) != 0 {
            return Err(CommandError::Internal(sudo.sanitize_text(&out.combined())));
        }
    }

    let now_iso = chrono::Utc::now().to_rfc3339();

    // 4. Update DB
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute(
            "UPDATE backup_schedules SET is_active = ?1, updated_at = ?2 WHERE id = ?3",
            rusqlite::params![if should_enable { 1 } else { 0 }, now_iso, schedule_id]
        ).map_err(|e| CommandError::Database(e.to_string()))?;

        log_activity(&conn, ActivityEntry {
            server_id: Some(target_server_id),
            action: actions::UPDATE_BACKUP_SCHEDULE.into(),
            target: Some(sched.name.clone()),
            status: "success".into(),
            detail: Some(format!(
                "{} backup schedule (cron: '{}')",
                if should_enable { "Enabled" } else { "Paused" },
                sched.cron_expression
            )),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    let mut updated = sanitize_schedule_for_client(sched);
    updated.is_active = should_enable;
    updated.enabled = should_enable;
    updated.updated_at = now_iso;
    Ok(updated)
}

async fn remove_schedule_internal(
    db: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    session_manager: &crate::ssh::session_manager::SessionManager,
    app_handle: &tauri::AppHandle,
    server_id: Option<&str>,
    schedule_id: &str,
) -> CommandResult<String> {
    let (target_server_id, script_path) = {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        if let Some(sid) = server_id {
            let mut stmt = conn.prepare("SELECT server_id, remote_script_path FROM backup_schedules WHERE id = ?1 AND server_id = ?2")
                .map_err(|e| CommandError::Database(e.to_string()))?;
            stmt.query_row(rusqlite::params![schedule_id, sid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
                .map_err(|e| CommandError::NotFound(format!("Schedule not found: {}", e)))?
        } else {
            let mut stmt = conn.prepare("SELECT server_id, remote_script_path FROM backup_schedules WHERE id = ?1")
                .map_err(|e| CommandError::Database(e.to_string()))?;
            stmt.query_row(rusqlite::params![schedule_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
                .map_err(|e| CommandError::NotFound(format!("Schedule not found: {}", e)))?
        }
    };

    if let Ok(sudo) = resolve_sudo_context(db, &target_server_id) {
        if let Ok(session_arc) = session_manager.get_or_connect(target_server_id.clone(), db.clone(), app_handle.clone()).await {
            let mut session = session_arc.lock().await;
            let script = script_path.unwrap_or_else(|| format!("/var/scripts/scc_backup_{}.sh", schedule_id));
            let log = format!("{}.log", script.trim_end_matches(".sh"));
            let status = format!("{}.status", script.trim_end_matches(".sh"));

            let cleanup_cmd = format!(
                r#"
REMAINING=$(crontab -l 2>/dev/null | grep -v "SCC_BACKUP_{id}" || true)
if [ -n "$REMAINING" ]; then
    printf "%s\n" "$REMAINING" | sed "/^[[:space:]]*$/d" | crontab -
else
    crontab -r 2>/dev/null || true
fi
rm -f "{script}" "{log}" "{status}"
"#,
                id = schedule_id,
                script = script,
                log = log,
                status = status
            );
            let _ = exec_privileged_bash(&mut session, &sudo, &cleanup_cmd, Duration::from_secs(15)).await;
        }
    }

    {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute("DELETE FROM backup_schedules WHERE id = ?1", rusqlite::params![schedule_id])
            .map_err(|e| CommandError::Database(e.to_string()))?;
    }
    cleanup_schedule_keychain_secrets(schedule_id);
    Ok(target_server_id)
}

#[tauri::command]
pub async fn delete_backup_schedule(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    schedule_id: String,
) -> CommandResult<()> {
    let start_time = Instant::now();
    let target_server_id = remove_schedule_internal(
        &state.db,
        &state.session_manager,
        &app_handle,
        server_id.as_deref(),
        &schedule_id,
    )
    .await?;

    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    log_activity(&conn, ActivityEntry {
        server_id: Some(target_server_id),
        action: actions::DELETE_BACKUP_SCHEDULE.into(),
        target: Some(schedule_id),
        status: "success".into(),
        detail: Some("Deleted server backup schedule, removed cron job, and cleaned Keychain secrets".into()),
        duration_ms: Some(start_time.elapsed().as_millis() as i64),
    });

    Ok(())
}

async fn execute_schedule_internal(
    db: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    session_manager: &crate::ssh::session_manager::SessionManager,
    app_handle: &tauri::AppHandle,
    sched: &BackupSchedule,
) -> CommandResult<ScheduleRunResult> {
    let start_time = Instant::now();
    let target_server_id = sched.server_id.clone();
    let script_path = sched
        .remote_script_path
        .clone()
        .unwrap_or_else(|| format!("/var/scripts/scc_backup_{}.sh", sched.id));

    let (mut db_pass_secret, _, _) = {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        hydrate_schedule_execution_secrets(&conn, sched)
    };

    let sudo = resolve_sudo_context(db, &target_server_id)?;
    let session_arc = session_manager
        .get_or_connect(target_server_id.clone(), db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let exec_cmd = format!("/bin/bash \"$(printf '%s' '{}' | base64 -d)\"", b64.encode(script_path.as_bytes()));
    let run_out = exec_privileged_bash(&mut session, &sudo, &exec_cmd, Duration::from_secs(600)).await?;

    let is_success = run_out.exit_status.unwrap_or(0) == 0;
    let output = match db_pass_secret.as_deref() {
        Some(pw) => sanitize_backup_error_with_secrets(&run_out.combined(), &sudo, &[pw]),
        None => sanitize_backup_error_with_secrets(&run_out.combined(), &sudo, &[]),
    };
    if let Some(ref mut pw) = db_pass_secret {
        pw.zeroize();
    }

    let status_label = if is_success { "success" } else { "failed" };
    let now_iso = chrono::Utc::now().to_rfc3339();

    let mut created_backup_record = None;
    let mut archive_file_path: Option<String> = None;
    let status_path = format!("{}.status", script_path.trim_end_matches(".sh"));
    let status_cmd = format!("cat \"$(printf '%s' '{}' | base64 -d)\" 2>/dev/null || true", b64.encode(status_path.as_bytes()));

    if let Ok(st_out) = exec_privileged_bash(&mut session, &sudo, &status_cmd, Duration::from_secs(6)).await {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(st_out.stdout.trim()) {
            if let Some(dest_file) = v["file"].as_str().filter(|s| !s.trim().is_empty()) {
                let size = v["size"].as_i64();
                let backup_id = Uuid::new_v4().to_string();
                let is_cloud = v["cloud_uploaded"].as_bool()
                    .unwrap_or_else(|| is_success && sched.storage_provider != "none" && !output.contains("WARNING:"));
                let cloud_provider = v["cloud_provider"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string())
                    .or_else(|| if is_cloud { Some(sched.storage_provider.clone()) } else { None });
                let cloud_remote_path = v["cloud_remote_path"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string());
                let cloud_uploaded_at = v["cloud_uploaded_at"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string())
                    .or_else(|| if is_cloud { Some(now_iso.clone()) } else { None });

                archive_file_path = Some(dest_file.to_string());

                if is_success {
                    if let Ok(conn) = db.lock() {
                        let _ = conn.execute(
                            "INSERT INTO backups (id, server_id, target, destination, size_bytes, status, created_at, cloud_uploaded, cloud_provider, cloud_remote_path, cloud_uploaded_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, 'success', ?6, ?7, ?8, ?9, ?10)",
                            rusqlite::params![
                                backup_id,
                                target_server_id,
                                sched.target_name,
                                dest_file,
                                size,
                                now_iso,
                                if is_cloud { 1 } else { 0 },
                                cloud_provider,
                                cloud_remote_path,
                                cloud_uploaded_at,
                            ]
                        );
                    }

                    created_backup_record = Some(BackupRecord {
                        id: backup_id,
                        server_id: target_server_id.clone(),
                        target: sched.target_name.clone(),
                        destination: dest_file.to_string(),
                        size_bytes: size,
                        status: "success".into(),
                        created_at: now_iso.clone(),
                        cloud_uploaded: is_cloud,
                        cloud_provider,
                        cloud_remote_path,
                        cloud_uploaded_at,
                    });
                }
            }
        }
    }

    {
        let conn = db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let _ = conn.execute(
            "UPDATE backup_schedules SET last_run_at = ?1, last_status = ?2, updated_at = ?1 WHERE id = ?3",
            rusqlite::params![now_iso, status_label, sched.id]
        );

        log_activity(&conn, ActivityEntry {
            server_id: Some(target_server_id),
            action: actions::RUN_BACKUP_SCHEDULE.into(),
            target: Some(sched.name.clone()),
            status: status_label.into(),
            detail: Some(format!("Executed scheduled backup manually. Status: {}", status_label)),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    Ok(ScheduleRunResult {
        success: is_success,
        message: if is_success {
            "Scheduled backup executed successfully on server!".into()
        } else {
            "Scheduled backup execution failed. Review output logs.".into()
        },
        output,
        archive_file: archive_file_path,
        backup_record: created_backup_record,
    })
}

#[tauri::command]
pub async fn run_backup_schedule_now(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    schedule_id: String,
) -> CommandResult<ScheduleRunResult> {
    let sched = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        fetch_backup_schedule_by_id(&conn, &schedule_id, server_id.as_deref())?
    };

    execute_schedule_internal(&state.db, &state.session_manager, &app_handle, &sched).await
}

fn merge_inline_with_optional_keychain(
    conn: &rusqlite::Connection,
    cloud_config_id: Option<&str>,
    raw_config_json: &str,
) -> CommandResult<String> {
    if let Some(cid) = cloud_config_id.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Ok((_, prev_hydrated)) = load_hydrated_cloud_config(conn, cid) {
            let (masked, mut secrets, mut secret_vals) = split_and_mask_cloud_config(raw_config_json, Some(&prev_hydrated))?;
            let combined = hydrate_cloud_config_json(&masked, Some(&secrets));
            secrets.zeroize();
            for mut s in secret_vals.drain(..) {
                s.zeroize();
            }
            return Ok(combined);
        }
    }
    Ok(raw_config_json.to_string())
}

#[tauri::command]
pub async fn test_cloud_storage_connection(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    provider: String,
    config_json: String,
    cloud_config_id: Option<String>,
) -> CommandResult<TestCloudStorageResult> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation(
            "Select an online managed server to verify cloud storage connectivity".into(),
        ));
    }

    let mut effective_json = if config_json.trim().is_empty() || config_json.trim() == "{}" {
        let cid = cloud_config_id
            .as_deref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| CommandError::Validation("Cloud storage configuration cannot be empty".into()))?;
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        load_hydrated_cloud_config(&conn, cid)?.1
    } else {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        merge_inline_with_optional_keychain(&conn, cloud_config_id.as_deref(), &config_json)?
    };

    let session_arc = state.session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let provider_clean = provider.trim().to_lowercase();
    if provider_clean == "dropbox" {
        let v: serde_json::Value = serde_json::from_str(&effective_json)
            .map_err(|e| CommandError::Validation(format!("Invalid Dropbox JSON config: {}", e)))?;
        effective_json.zeroize();
        let mut creds = DropboxCreds::from_json(&v)?;
        let preamble = dropbox_token_bash_preamble(&creds);
        let mut inner_cmd = format!(
            r#"{preamble}
dbx_resolve_token || exit 1
printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -sS -K - -X POST https://api.dropboxapi.com/2/users/get_current_account
"#,
            preamble = preamble
        );
        let mut test_cmd = format!(
            "printf '%s' '{}' | base64 -d | bash -s",
            b64.encode(inner_cmd.as_bytes())
        );
        inner_cmd.zeroize();
        let out = exec_ssh_command_full(&mut session, &test_cmd, Duration::from_secs(20)).await;
        test_cmd.zeroize();
        let mut red_app_sec = creds.app_secret.clone();
        let mut red_ref = creds.refresh_token.clone();
        let mut red_acc = creds.access_token.clone();
        creds.zeroize_all();

        let out = out?;
        let raw_combined = if out.stdout.trim().is_empty() {
            out.stderr.clone()
        } else if out.stderr.trim().is_empty() {
            out.stdout.clone()
        } else {
            format!("{}\n{}", out.stdout.trim(), out.stderr.trim())
        };
        let sanitized_details = redact_non_empty_secrets(&raw_combined, &[&red_app_sec, &red_ref, &red_acc]);
        red_app_sec.zeroize();
        red_ref.zeroize();
        red_acc.zeroize();
        let txt = out.stdout.trim();
        if out.exit_status.unwrap_or(0) == 0 && txt.contains("\"account_id\"") {
            let json: serde_json::Value = serde_json::from_str(txt).unwrap_or_default();
            let name = json["name"]["display_name"].as_str().unwrap_or("Authorized Account");
            let email = json["email"].as_str().unwrap_or("");
            Ok(TestCloudStorageResult {
                success: true,
                message: if email.is_empty() {
                    format!("Verified Dropbox access for {}", name)
                } else {
                    format!("Verified Dropbox access for {} ({})", name, email)
                },
                details: Some(sanitized_details),
            })
        } else {
            Ok(TestCloudStorageResult {
                success: false,
                message: format!(
                    "Dropbox authentication failed: {}",
                    sanitized_details.lines().next().unwrap_or("Check App Key, App Secret, and Refresh/Access Token.")
                ),
                details: Some(sanitized_details),
            })
        }
    } else if provider_clean == "s3" {
        let v: serde_json::Value = serde_json::from_str(&effective_json)
            .map_err(|e| CommandError::Validation(format!("Invalid S3 JSON config: {}", e)))?;
        effective_json.zeroize();
        let bucket = v["bucket"].as_str().unwrap_or("").trim().to_string();
        let region = v["region"].as_str().unwrap_or("us-east-1").trim().to_string();
        let endpoint = v["endpoint"].as_str().unwrap_or("").trim().to_string();
        let akey = v["access_key_id"].as_str().or_else(|| v["access_key"].as_str()).unwrap_or("").trim().to_string();
        let mut skey = v["secret_access_key"].as_str().or_else(|| v["secret_key"].as_str()).unwrap_or("").trim().to_string();

        if bucket.is_empty() {
            return Err(CommandError::Validation("Bucket name cannot be empty".into()));
        }
        if akey.is_empty() || skey.is_empty() {
            return Err(CommandError::Validation("Access Key ID and Secret Access Key are required".into()));
        }

        let py_script = r#"import sys, os, datetime, hashlib, hmac, urllib.request, urllib.error

bucket = os.environ.get("S3_BUCKET", "")
region = os.environ.get("S3_REGION", "us-east-1") or "us-east-1"
endpoint = os.environ.get("S3_ENDPOINT", "")
access_key = os.environ.get("S3_AKEY", "")
secret_key = os.environ.get("S3_SKEY", "")

if not endpoint:
    host = f"{bucket}.s3.amazonaws.com" if region in ("us-east-1", "") else f"{bucket}.s3.{region}.amazonaws.com"
    url = f"https://{host}/?list-type=2&max-keys=1"
    canonical_uri = "/"
else:
    clean_ep = endpoint.replace("https://", "").replace("http://", "").rstrip("/")
    proto = "https" if "https" in endpoint else "http"
    host = clean_ep
    url = f"{proto}://{host}/{bucket}?list-type=2&max-keys=1"
    canonical_uri = f"/{bucket}"

canonical_querystring = "list-type=2&max-keys=1"
payload_hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
now = datetime.datetime.now(datetime.timezone.utc)
amz_date = now.strftime('%Y%m%dT%H%M%SZ')
date_stamp = now.strftime('%Y%m%d')

canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
signed_headers = "host;x-amz-content-sha256;x-amz-date"
canonical_request = f"GET\n{canonical_uri}\n{canonical_querystring}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

algorithm = "AWS4-HMAC-SHA256"
effective_region = region if region else "us-east-1"
credential_scope = f"{date_stamp}/{effective_region}/s3/aws4_request"
string_to_sign = f"{algorithm}\n{amz_date}\n{credential_scope}\n{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"

def sign(k, m):
    return hmac.new(k, m.encode('utf-8'), hashlib.sha256).digest()

k_date = sign(('AWS4' + secret_key).encode('utf-8'), date_stamp)
k_region = sign(k_date, effective_region)
k_service = sign(k_region, "s3")
k_signing = sign(k_service, "aws4_request")
signature = hmac.new(k_signing, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()

auth_header = f"{algorithm} Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"

req = urllib.request.Request(url, method="GET")
req.add_header("Host", host)
req.add_header("x-amz-date", amz_date)
req.add_header("x-amz-content-sha256", payload_hash)
req.add_header("Authorization", auth_header)

try:
    with urllib.request.urlopen(req, timeout=15) as resp:
        if resp.status in (200, 204):
            print("S3_SUCCESS")
        else:
            print(f"S3_STATUS_{resp.status}")
except urllib.error.HTTPError as e:
    err_body = ""
    try:
        err_body = e.read().decode('utf-8', errors='replace')[:200]
    except Exception:
        pass
    if e.code in (200, 204):
        print("S3_SUCCESS")
    else:
        print(f"S3_HTTP_{e.code}: {err_body}")
except Exception as e:
    print(f"S3_ERR_{e}")
"#;

        let mut test_cmd = format!(
            r#"S3_BUCKET=$(printf '%s' '{bucket_b64}' | base64 -d)
S3_REGION=$(printf '%s' '{region_b64}' | base64 -d)
S3_ENDPOINT=$(printf '%s' '{endpoint_b64}' | base64 -d)
S3_AKEY=$(printf '%s' '{akey_b64}' | base64 -d)
S3_SKEY=$(printf '%s' '{skey_b64}' | base64 -d)
export S3_BUCKET S3_REGION S3_ENDPOINT S3_AKEY S3_SKEY
if command -v aws >/dev/null 2>&1; then
    ENDPOINT_FLAG=""
    [ -n "$S3_ENDPOINT" ] && ENDPOINT_FLAG="--endpoint-url $S3_ENDPOINT"
    AWS_ACCESS_KEY_ID="$S3_AKEY" AWS_SECRET_ACCESS_KEY="$S3_SKEY" AWS_DEFAULT_REGION="$S3_REGION" \
    aws s3 ls "s3://$S3_BUCKET" $ENDPOINT_FLAG >/dev/null 2>&1 && echo "S3_SUCCESS" || echo "S3_FAILED"
else
    python3 - << 'SCC_S3_TEST'
{py_script}
SCC_S3_TEST
fi"#,
            bucket_b64 = b64.encode(bucket.as_bytes()),
            region_b64 = b64.encode(region.as_bytes()),
            endpoint_b64 = b64.encode(endpoint.as_bytes()),
            akey_b64 = b64.encode(akey.as_bytes()),
            skey_b64 = b64.encode(skey.as_bytes()),
            py_script = py_script
        );

        let out = exec_ssh_command_full(&mut session, &test_cmd, Duration::from_secs(20)).await;
        test_cmd.zeroize();
        let mut skey_red = skey.clone();
        skey.zeroize();
        let out = out?;
        let txt = out.stdout.trim();
        let clean_err = redact_non_empty_secrets(&out.stderr, &[&skey_red]);
        skey_red.zeroize();
        if txt.contains("S3_SUCCESS") || txt.contains("S3_STATUS_200") {
            Ok(TestCloudStorageResult {
                success: true,
                message: format!("Successfully connected to S3 bucket '{}' ({})", bucket, if endpoint.is_empty() { region } else { endpoint }),
                details: Some(txt.to_string()),
            })
        } else if txt.contains("403") {
            Ok(TestCloudStorageResult {
                success: false,
                message: format!("Reached S3, but Access Denied (HTTP 403). Verify Access Key permissions for bucket '{}'.", bucket),
                details: Some(txt.to_string()),
            })
        } else if txt.contains("404") {
            Ok(TestCloudStorageResult {
                success: false,
                message: format!("Reached S3, but Bucket Not Found (HTTP 404). Check bucket name '{}'.", bucket),
                details: Some(txt.to_string()),
            })
        } else {
            Ok(TestCloudStorageResult {
                success: false,
                message: format!("Failed to connect to S3: {}", if txt.is_empty() { clean_err.trim() } else { txt }),
                details: Some(clean_err.trim().to_string()),
            })
        }
    } else {
        effective_json.zeroize();
        Err(CommandError::Validation(format!("Unsupported storage provider '{}'", provider)))
    }
}

#[tauri::command]
pub async fn upload_backup_to_cloud(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    backup_id: String,
    cloud_config_id: Option<String>,
    override_config_json: Option<String>,
    override_provider: Option<String>,
    provider: Option<String>,
    config_json: Option<String>,
) -> CommandResult<CloudUploadResult> {
    let start_time = Instant::now();

    // 0. Resolve provider & hydrated config_json from Keychain/SQLite
    let inline_provider = override_provider.or(provider);
    let inline_config = override_config_json.or(config_json);
    let (target_provider, mut target_config_json) = match (cloud_config_id.as_deref().filter(|s| !s.trim().is_empty()), inline_provider, inline_config) {
        (Some(cid), _, None) => {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            load_hydrated_cloud_config(&conn, cid)?
        }
        (cid_opt, Some(p), Some(c)) => {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            (p.trim().to_lowercase(), merge_inline_with_optional_keychain(&conn, cid_opt, &c)?)
        }
        _ => {
            return Err(CommandError::Validation("Cloud storage configuration is required".into()));
        }
    };

    // 1. Fetch backup destination path + server name from DB
    let (dest_file, server_slug) = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut stmt = conn.prepare("SELECT destination FROM backups WHERE id = ?1 AND server_id = ?2")
            .map_err(|e| CommandError::Database(e.to_string()))?;
        let dest = stmt.query_row([&backup_id, &server_id], |r| r.get::<_, String>(0))
            .map_err(|_| CommandError::NotFound(format!("Backup {} not found", backup_id)))?;
        let sname = conn
            .query_row("SELECT name FROM servers WHERE id = ?1", rusqlite::params![&server_id], |r| r.get::<_, String>(0))
            .unwrap_or_else(|_| "server".to_string());
        (dest, normalize_server_slug(&sname))
    };

    // 2. Resolve sudo context & connect via SSH
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    // 3. Perform upload
    if target_provider == "dropbox" {
        let v: serde_json::Value = serde_json::from_str(&target_config_json)
            .map_err(|e| CommandError::Validation(format!("Invalid Dropbox JSON config: {}", e)))?;
        target_config_json.zeroize();
        let mut creds = DropboxCreds::from_json(&v)?;
        let remote_base = if creds.prefix.is_empty() {
            format!("/{}", server_slug)
        } else {
            format!("{}/{}", creds.prefix, server_slug)
        };
        let preamble = dropbox_token_bash_preamble(&creds);
        let py_sync = dropbox_python_sync_script();
        let sec_app = creds.app_secret.clone();
        let sec_ref = creds.refresh_token.clone();
        let sec_acc = creds.access_token.clone();
        creds.zeroize_all();

        let mut upload_cmd = format!(
            r#"set -e
DEST=$(printf '%s' '{dest_b64}' | base64 -d)
if [ ! -e "$DEST" ]; then
    echo "ERROR: Backup path does not exist on server: $DEST" >&2
    exit 1
fi
{preamble}
dbx_resolve_token || exit 1
export DBX_SOURCE_PATH="$DEST"
export DBX_REMOTE_DIR=$(printf '%s' '{remote_b64}' | base64 -d)
export DBX_PRUNE_PARENT_DIR=""
export DBX_RETENTION="0"

if command -v python3 >/dev/null 2>&1; then
    python3 - << 'SCC_DBX_UP'
{py_sync}
SCC_DBX_UP
else
    if [ -d "$DEST" ]; then
        echo "ERROR: python3 is required to upload multi-file backup directories to Dropbox" >&2
        exit 1
    fi
    FSIZE=$(stat -c%s "$DEST" 2>/dev/null || wc -c < "$DEST" | tr -d " ")
    if [ "$FSIZE" -gt 146800640 ]; then
        echo "ERROR: python3 is required for Dropbox chunked upload (>140MB)" >&2
        exit 1
    fi
    FNAME=$(basename "$DEST")
    TARGET="${{DBX_REMOTE_DIR%/}}/$FNAME"
    [[ "$TARGET" != /* ]] && TARGET="/$TARGET"
    RESP=$(printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -sS -K - -X POST https://content.dropboxapi.com/2/files/upload \
      --header "Dropbox-API-Arg: {{\"path\": \"$TARGET\",\"mode\": \"overwrite\",\"autorename\": false,\"mute\": false}}" \
      --header "Content-Type: application/octet-stream" \
      --data-binary @"$DEST")
    if printf '%s' "$RESP" | grep -q '"id":'; then
        echo "SUCCESS:$TARGET"
    else
        echo "ERROR:$RESP" >&2
        exit 1
    fi
fi"#,
            dest_b64 = b64.encode(dest_file.as_bytes()),
            remote_b64 = b64.encode(remote_base.as_bytes()),
            preamble = preamble,
            py_sync = py_sync,
        );

        let out = exec_privileged_bash(&mut session, &sudo, &upload_cmd, Duration::from_secs(1800)).await?;
        upload_cmd.zeroize();
        if out.exit_status.unwrap_or(0) != 0 {
            let clean = sanitize_backup_error_with_secrets(&out.combined(), &sudo, &[&sec_app, &sec_ref, &sec_acc]);
            return Err(CommandError::Internal(format!("Dropbox upload failed: {}", clean)));
        }

        let remote_path = out
            .stdout
            .lines()
            .find_map(|l| l.trim().strip_prefix("SUCCESS:"))
            .unwrap_or(&remote_base)
            .to_string();

        {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            let now_iso = chrono::Utc::now().to_rfc3339();
            let _ = conn.execute(
                "UPDATE backups
                 SET cloud_uploaded = 1,
                     cloud_provider = 'dropbox',
                     cloud_remote_path = ?1,
                     cloud_uploaded_at = ?2
                 WHERE id = ?3",
                rusqlite::params![remote_path, now_iso, backup_id],
            );

            log_activity(&conn, ActivityEntry {
                server_id: Some(server_id),
                action: actions::UPLOAD_BACKUP_CLOUD.into(),
                target: Some(dest_file),
                status: "success".into(),
                detail: Some(format!("Uploaded backup archive to Dropbox at {}", remote_path)),
                duration_ms: Some(start_time.elapsed().as_millis() as i64),
            });
        }

        Ok(CloudUploadResult {
            success: true,
            message: format!("Backup successfully uploaded to Dropbox at {}", remote_path),
            remote_path,
        })
    } else if target_provider == "s3" {
        let v: serde_json::Value = serde_json::from_str(&target_config_json)
            .map_err(|e| CommandError::Validation(format!("Invalid S3 JSON config: {}", e)))?;
        target_config_json.zeroize();
        let bucket = v["bucket"].as_str().unwrap_or("").trim().to_string();
        let region = v["region"].as_str().unwrap_or("us-east-1").trim().to_string();
        let endpoint = v["endpoint"].as_str().unwrap_or("").trim().to_string();
        let akey = v["access_key_id"].as_str().or_else(|| v["access_key"].as_str()).unwrap_or("").trim().to_string();
        let mut skey = v["secret_access_key"].as_str().or_else(|| v["secret_key"].as_str()).unwrap_or("").trim().to_string();
        let prefix = v["prefix"].as_str().unwrap_or("").trim().trim_matches('/').to_string();

        if bucket.is_empty() || akey.is_empty() || skey.is_empty() {
            return Err(CommandError::Validation("Bucket, Access Key, and Secret Key are required for S3 upload".into()));
        }

        let s3_py = s3_python_sync_script();
        let mut upload_cmd = format!(
            r#"set -e
DEST=$(printf '%s' '{dest_b64}' | base64 -d)
S3_BUCKET=$(printf '%s' '{bucket_b64}' | base64 -d)
S3_REGION=$(printf '%s' '{region_b64}' | base64 -d)
S3_ENDPOINT=$(printf '%s' '{endpoint_b64}' | base64 -d)
S3_ACCESS_KEY=$(printf '%s' '{akey_b64}' | base64 -d)
S3_SECRET_KEY=$(printf '%s' '{skey_b64}' | base64 -d)
S3_REMOTE_PREFIX=$(printf '%s' '{prefix_b64}' | base64 -d)
export S3_BUCKET S3_REGION S3_ENDPOINT S3_ACCESS_KEY S3_SECRET_KEY S3_REMOTE_PREFIX
export S3_SOURCE_PATH="$DEST"

if command -v aws >/dev/null 2>&1; then
    ENDPOINT_FLAG=""
    [ -n "$S3_ENDPOINT" ] && ENDPOINT_FLAG="--endpoint-url $S3_ENDPOINT"
    FNAME="$(basename "$DEST")"
    SKEY_PATH="${{S3_REMOTE_PREFIX:+$S3_REMOTE_PREFIX/}}${{FNAME}}"
    AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" AWS_DEFAULT_REGION="$S3_REGION" \
    aws s3 cp "$DEST" "s3://${{S3_BUCKET}}/${{SKEY_PATH}}" $ENDPOINT_FLAG
    echo "SUCCESS:s3://${{S3_BUCKET}}/${{SKEY_PATH}}"
else
    python3 - << 'SCC_S3_UP'
{s3_py}
SCC_S3_UP
fi"#,
            dest_b64 = b64.encode(dest_file.as_bytes()),
            bucket_b64 = b64.encode(bucket.as_bytes()),
            region_b64 = b64.encode(region.as_bytes()),
            endpoint_b64 = b64.encode(endpoint.as_bytes()),
            akey_b64 = b64.encode(akey.as_bytes()),
            skey_b64 = b64.encode(skey.as_bytes()),
            prefix_b64 = b64.encode(prefix.as_bytes()),
            s3_py = s3_py
        );

        let out = exec_privileged_bash(&mut session, &sudo, &upload_cmd, Duration::from_secs(1800)).await?;
        upload_cmd.zeroize();
        let skey_red = skey.clone();
        skey.zeroize();
        if out.exit_status.unwrap_or(0) != 0 {
            let clean = sanitize_backup_error_with_secrets(&out.combined(), &sudo, &[&skey_red]);
            return Err(CommandError::Internal(format!("S3 upload failed: {}", clean)));
        }

        let remote_path = out
            .stdout
            .trim()
            .lines()
            .find_map(|l| l.strip_prefix("SUCCESS:"))
            .unwrap_or(&format!("s3://{}/{}", bucket, prefix))
            .to_string();

        {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            let now_iso = chrono::Utc::now().to_rfc3339();
            let _ = conn.execute(
                "UPDATE backups
                 SET cloud_uploaded = 1,
                     cloud_provider = 's3',
                     cloud_remote_path = ?1,
                     cloud_uploaded_at = ?2
                 WHERE id = ?3",
                rusqlite::params![remote_path, now_iso, backup_id],
            );

            log_activity(&conn, ActivityEntry {
                server_id: Some(server_id),
                action: actions::UPLOAD_BACKUP_CLOUD.into(),
                target: Some(dest_file),
                status: "success".into(),
                detail: Some(format!("Uploaded backup archive to S3 at {}", remote_path)),
                duration_ms: Some(start_time.elapsed().as_millis() as i64),
            });
        }

        Ok(CloudUploadResult {
            success: true,
            message: format!("Backup successfully uploaded to S3: {}", remote_path),
            remote_path,
        })
    } else {
        target_config_json.zeroize();
        Err(CommandError::Validation(format!("Unsupported storage provider '{}'", target_provider)))
    }
}

#[tauri::command]
pub async fn list_cloud_configs(
    state: tauri::State<'_, AppState>,
) -> CommandResult<Vec<CloudStorageConfig>> {
    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, name, provider, config_json, created_at, updated_at
         FROM cloud_storage_configs
         ORDER BY name ASC"
    ).map_err(|e| CommandError::Database(e.to_string()))?;

    let rows = stmt.query_map([], |r| {
        Ok(CloudStorageConfig {
            id: r.get(0)?,
            name: r.get(1)?,
            provider: r.get(2)?,
            config_json: r.get(3)?,
            created_at: r.get(4)?,
            updated_at: r.get(5)?,
        })
    }).map_err(|e| CommandError::Database(e.to_string()))?;

    let mut res = Vec::new();
    for row in rows {
        if let Ok(mut c) = row {
            let mut kc = crate::secrets::keychain::read_secret(&cloud_keychain_ref(&c.id)).ok();
            c.config_json = mask_cloud_config_for_ui(&c.config_json, kc.as_deref());
            if let Some(ref mut s) = kc {
                s.zeroize();
            }
            res.push(c);
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn save_cloud_config(
    state: tauri::State<'_, AppState>,
    options: SaveCloudStorageConfigOptions,
) -> CommandResult<CloudStorageConfig> {
    let name = options.name.trim().to_string();
    if name.is_empty() {
        return Err(CommandError::Validation("Cloud configuration name cannot be empty".into()));
    }
    let provider = options.provider.trim().to_lowercase();
    if provider != "dropbox" && provider != "s3" {
        return Err(CommandError::Validation(format!("Unsupported cloud provider '{}'", options.provider)));
    }

    let id = options
        .id
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let now_iso = chrono::Utc::now().to_rfc3339();

    let prev_hydrated = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        load_hydrated_cloud_config(&conn, &id).ok().map(|(_, j)| j)
    };

    let (masked_json, mut secrets_only_json, mut secret_vals) =
        split_and_mask_cloud_config(&options.config_json, prev_hydrated.as_deref())?;

    // Validate hydrated config before committing to Keychain/SQLite
    let mut hydrated_check = hydrate_cloud_config_json(&masked_json, Some(&secrets_only_json));
    if provider == "dropbox" {
        let v: serde_json::Value = serde_json::from_str(&hydrated_check)
            .map_err(|e| CommandError::Validation(format!("Invalid Dropbox JSON config: {}", e)))?;
        let mut creds = DropboxCreds::from_json(&v)?;
        creds.zeroize_all();
    } else if provider == "s3" {
        let v: serde_json::Value = serde_json::from_str(&hydrated_check)
            .map_err(|e| CommandError::Validation(format!("Invalid S3 JSON config: {}", e)))?;
        let bucket = v["bucket"].as_str().unwrap_or("").trim();
        let akey = v["access_key_id"].as_str().or_else(|| v["access_key"].as_str()).unwrap_or("").trim();
        let skey = v["secret_access_key"].as_str().or_else(|| v["secret_key"].as_str()).unwrap_or("").trim();
        if bucket.is_empty() || akey.is_empty() || skey.is_empty() {
            hydrated_check.zeroize();
            secrets_only_json.zeroize();
            return Err(CommandError::Validation("S3 Bucket, Access Key ID, and Secret Access Key are required".into()));
        }
    }
    hydrated_check.zeroize();

    // Store raw secrets exclusively in OS Keychain (zeroize temp buffers immediately)
    let kc_res = crate::secrets::keychain::store_secret(&cloud_keychain_ref(&id), &secrets_only_json);
    secrets_only_json.zeroize();
    for mut s in secret_vals.drain(..) {
        s.zeroize();
    }
    kc_res?;

    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute(
            "INSERT INTO cloud_storage_configs (id, name, provider, config_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                provider = excluded.provider,
                config_json = excluded.config_json,
                updated_at = excluded.updated_at",
            rusqlite::params![id, name, provider, masked_json, now_iso]
        ).map_err(|e| CommandError::Database(e.to_string()))?;
    }

    Ok(CloudStorageConfig {
        id,
        name,
        provider,
        config_json: masked_json,
        created_at: now_iso.clone(),
        updated_at: now_iso,
    })
}

#[tauri::command]
pub async fn delete_cloud_config(
    state: tauri::State<'_, AppState>,
    id: String,
) -> CommandResult<()> {
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute("DELETE FROM cloud_storage_configs WHERE id = ?1", rusqlite::params![id])
            .map_err(|e| CommandError::Database(e.to_string()))?;
    }
    let _ = crate::secrets::keychain::delete_secret(&cloud_keychain_ref(&id));
    Ok(())
}

#[derive(Deserialize, Default)]
pub struct ListServerDatabasesOptions {
    #[serde(default)]
    pub target_type: Option<String>,
    #[serde(default)]
    pub db_user: Option<String>,
    #[serde(default)]
    pub db_password: Option<String>,
    #[serde(default)]
    pub db_host: Option<String>,
    #[serde(default)]
    pub db_port: Option<u16>,
    #[serde(default)]
    pub server_id: Option<String>,
    #[serde(default, rename = "serverId")]
    pub server_id_camel: Option<String>,
}

impl fmt::Debug for ListServerDatabasesOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ListServerDatabasesOptions")
            .field("target_type", &self.target_type)
            .field("db_user", &self.db_user)
            .field("db_password", &self.db_password.as_ref().map(|_| "***REDACTED***"))
            .field("db_host", &self.db_host)
            .field("db_port", &self.db_port)
            .finish()
    }
}

#[tauri::command]
pub async fn list_server_databases(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: Option<String>,
    options: Option<ListServerDatabasesOptions>,
) -> CommandResult<Vec<String>> {
    let effective_server_id = server_id
        .or_else(|| options.as_ref().and_then(|o| o.server_id.clone()))
        .or_else(|| options.as_ref().and_then(|o| o.server_id_camel.clone()))
        .ok_or_else(|| CommandError::Validation("server_id is required".into()))?;

    let target_type = options.as_ref()
        .and_then(|o| o.target_type.as_deref())
        .unwrap_or("postgres");
    let user = options.as_ref().and_then(|o| o.db_user.as_deref()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let mut pass = options.as_ref().and_then(|o| o.db_password.as_deref()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let host = options.as_ref().and_then(|o| o.db_host.as_deref()).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let port = options.as_ref().and_then(|o| o.db_port);

    let creds = crate::commands::database::DatabaseCredentials {
        host,
        port,
        user,
        password: pass.clone(),
    };
    let sudo = crate::ssh::sudo::resolve_sudo_context(&state.db, &effective_server_id)?;

    let session_arc = state.session_manager
        .get_or_connect(effective_server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let (default_port, body) = match target_type {
        "mysql" => (
            3306,
            r#"__scc_run_mysql_tsv "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys') ORDER BY schema_name;""#,
        ),
        "redis" => (
            6379,
            r#"__scc_run_redis "INFO keyspace""#,
        ),
        "sqlite" => (
            0,
            r#"find /var/www /opt /srv /root /home -maxdepth 4 -type f \( -name '*.db' -o -name '*.sqlite' -o -name '*.sqlite3' \) 2>/dev/null | head -n 50"#,
        ),
        "mongodb" => (
            27017,
            r#"__scc_run_mongo_js "return db.adminCommand({ listDatabases: 1 }).databases.map(d => d.name);" | python3 -c "import json,sys; print('\n'.join(json.load(sys.stdin)))" 2>/dev/null || true"#,
        ),
        "clickhouse" => (
            9000,
            r#"__scc_run_clickhouse_tsv "SELECT name FROM system.databases WHERE name NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') ORDER BY name""#,
        ),
        _ => (
            5432,
            r#"__scc_run_pg_tsv "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;""#,
        ),
    };

    let script = crate::commands::database::build_db_script(&creds, default_port, "", "", body);
    let out_res = crate::commands::database::exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(15)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let mut err_str = sudo.sanitize_text(&e.to_string());
            if let Some(ref mut p) = pass {
                if !p.is_empty() {
                    err_str = err_str.replace(p.as_str(), "***REDACTED***");
                }
                zeroize::Zeroize::zeroize(p);
            }
            return Err(CommandError::Internal(err_str));
        }
    };

    if out.exit_status != Some(0) {
        let mut raw_err = if !out.stderr.trim().is_empty() { out.stderr } else { out.stdout };
        raw_err = sudo.sanitize_text(&raw_err);
        if let Some(ref mut p) = pass {
            if !p.is_empty() {
                raw_err = raw_err.replace(p.as_str(), "***REDACTED***");
            }
            zeroize::Zeroize::zeroize(p);
        }
        let msg = raw_err
            .lines()
            .filter(|l| !l.trim().starts_with("could not change directory to "))
            .collect::<Vec<_>>()
            .join("\n");
        return Err(CommandError::Internal(if msg.trim().is_empty() {
            format!("Failed to list {} databases on server", target_type)
        } else {
            msg.trim().to_string()
        }));
    }

    if let Some(ref mut p) = pass {
        zeroize::Zeroize::zeroize(p);
    }

    let mut dbs: Vec<String> = Vec::new();
    let mut first_data_line = true;
    for line in out.stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("could not change directory to ") {
            continue;
        }
        if target_type == "redis" {
            if let Some(db_key) = trimmed.split(':').next() {
                if db_key.starts_with("db") && db_key[2..].chars().all(|c| c.is_ascii_digit()) {
                    if !dbs.contains(&db_key.to_string()) {
                        dbs.push(db_key.to_string());
                    }
                }
            }
            continue;
        }
        let lower = trimmed.to_lowercase();
        if first_data_line {
            first_data_line = false;
            if lower == "datname" || lower == "schema_name" || lower == "database" {
                continue;
            }
        }
        if (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)")))
            || lower.starts_with("error:")
            || lower.starts_with("fatal:")
            || lower.starts_with("warning:")
        {
            continue;
        }
        if !dbs.contains(&trimmed.to_string()) {
            dbs.push(trimmed.to_string());
        }
    }

    if target_type == "redis" && !dbs.contains(&"dump.rdb".to_string()) {
        dbs.insert(0, "dump.rdb".to_string());
    }

    Ok(dbs)
}

#[tauri::command]
pub async fn download_backup_from_cloud(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    backup_id: String,
    target_local_dir: Option<String>,
) -> CommandResult<DownloadBackupResult> {
    let start_time = Instant::now();

    // 1. Fetch backup details from DB
    let (destination, provider, remote_path) = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT destination, cloud_provider, cloud_remote_path FROM backups WHERE id = ?1 AND server_id = ?2"
        ).map_err(|e| CommandError::Database(e.to_string()))?;

        stmt.query_row([&backup_id, &server_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        }).map_err(|_| CommandError::NotFound(format!("Backup {} not found", backup_id)))?
    };

    let target_provider = provider.unwrap_or_else(|| "s3".into());
    let remote_path = remote_path.ok_or_else(|| {
        CommandError::Validation("This backup has not been uploaded to cloud storage yet".into())
    })?;

    // 2. Fetch & hydrate cloud config matching provider from OS Keychain + SQLite
    let mut config_json = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let cid: String = conn.query_row(
            "SELECT id FROM cloud_storage_configs WHERE provider = ?1 ORDER BY updated_at DESC LIMIT 1",
            [&target_provider],
            |r| r.get(0),
        ).map_err(|_| CommandError::NotFound(format!("No saved cloud storage configuration found for provider '{}'", target_provider)))?;
        load_hydrated_cloud_config(&conn, &cid)?.1
    };

    // 3. Resolve local target file path (archive folder paths as .zip)
    let is_archive_file = remote_path.ends_with(".gz")
        || remote_path.ends_with(".sql")
        || remote_path.ends_with(".rdb")
        || remote_path.ends_with(".zip")
        || remote_path.ends_with(".tar");

    let base_name = std::path::Path::new(&destination)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("cloud_backup");

    let filename = if target_provider == "dropbox" && !is_archive_file && !base_name.contains('.') {
        let parts: Vec<&str> = remote_path.trim_matches('/').split('/').collect();
        if parts.len() >= 2 {
            format!("{}_{}.zip", parts[parts.len() - 2], parts[parts.len() - 1])
        } else {
            format!("{}.zip", base_name)
        }
    } else if !base_name.contains('.') && destination == remote_path {
        format!("{}.tar.gz", base_name)
    } else {
        base_name.to_string()
    };

    let local_dir = if let Some(custom) = target_local_dir.filter(|s| !s.trim().is_empty()) {
        std::path::PathBuf::from(custom)
    } else {
        app_handle.path().download_dir()
            .map_err(|e| CommandError::Internal(format!("Failed to locate downloads folder: {}", e)))?
    };

    tokio::fs::create_dir_all(&local_dir).await
        .map_err(|e| CommandError::Internal(format!("Failed to create directory {:?}: {}", local_dir, e)))?;

    let local_file_path = local_dir.join(&filename);

    // 4. Acquire pooled SSH session to execute streaming download
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;

    // 5. Build streaming download command (with OAuth2 refresh & Dropbox folder zip support)
    let mut download_cmd = if target_provider == "dropbox" {
        let v: serde_json::Value = serde_json::from_str(&config_json)
            .map_err(|e| CommandError::Validation(format!("Invalid Dropbox JSON config: {}", e)))?;
        config_json.zeroize();
        let mut creds = DropboxCreds::from_json(&v)?;
        let preamble = dropbox_token_bash_preamble(&creds);
        creds.zeroize_all();
        let target_path = if remote_path.starts_with('/') { remote_path.clone() } else { format!("/{}", remote_path) };

        format!(
            r#"{preamble}
dbx_resolve_token >&2 || exit 1
TARGET_PATH=$(printf '%s' '{target_b64}' | base64 -d)
META=$(printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -sS -K - -X POST https://api.dropboxapi.com/2/files/get_metadata \
  --header "Content-Type: application/json" \
  --data "{{\"path\": \"$TARGET_PATH\"}}" 2>/dev/null || true)
if printf '%s' "$META" | grep -q '"folder"'; then
    printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -fsS -K - -X POST https://content.dropboxapi.com/2/files/download_zip \
      --header "Dropbox-API-Arg: {{\"path\": \"$TARGET_PATH\"}}"
else
    printf 'header = "Authorization: Bearer %s"\n' "$DBX_LIVE_TOKEN" | curl -fsS -K - -X POST https://content.dropboxapi.com/2/files/download \
      --header "Dropbox-API-Arg: {{\"path\": \"$TARGET_PATH\"}}"
fi"#,
            preamble = preamble,
            target_b64 = b64.encode(target_path.as_bytes())
        )
    } else {
        let v: serde_json::Value = serde_json::from_str(&config_json)
            .map_err(|e| CommandError::Validation(format!("Invalid S3 JSON config: {}", e)))?;
        config_json.zeroize();
        let bucket = v["bucket"].as_str().unwrap_or("").trim().to_string();
        let region = v["region"].as_str().unwrap_or("us-east-1").trim().to_string();
        let endpoint = v["endpoint"].as_str().unwrap_or("").trim().to_string();
        let akey = v["access_key_id"].as_str().or_else(|| v["access_key"].as_str()).unwrap_or("").trim().to_string();
        let mut skey = v["secret_access_key"].as_str().or_else(|| v["secret_key"].as_str()).unwrap_or("").trim().to_string();

        let key = if let Some(stripped) = remote_path.strip_prefix(&format!("s3://{}/", bucket)) {
            stripped.to_string()
        } else if let Some(stripped) = remote_path.strip_prefix("s3://") {
            stripped.split_once('/').map(|x| x.1).unwrap_or(stripped).to_string()
        } else {
            remote_path.trim_start_matches('/').to_string()
        };

        let py_script = r#"import sys, os, datetime, hashlib, hmac, urllib.request

bucket = os.environ.get("S3_BUCKET", "")
region = os.environ.get("S3_REGION", "us-east-1") or "us-east-1"
endpoint = os.environ.get("S3_ENDPOINT", "")
access_key = os.environ.get("S3_AKEY", "")
secret_key = os.environ.get("S3_SKEY", "")
key = os.environ.get("S3_KEY", "")

if not endpoint:
    host = f"{bucket}.s3.amazonaws.com" if region in ("us-east-1", "") else f"{bucket}.s3.{region}.amazonaws.com"
    url = f"https://{host}/{key}"
    canonical_uri = f"/{key}"
else:
    clean_ep = endpoint.replace("https://", "").replace("http://", "").rstrip("/")
    proto = "https" if "https" in endpoint else "http"
    host = clean_ep
    url = f"{proto}://{host}/{bucket}/{key}"
    canonical_uri = f"/{bucket}/{key}"

now = datetime.datetime.now(datetime.timezone.utc)
amz_date = now.strftime('%Y%m%dT%H%M%SZ')
date_stamp = now.strftime('%Y%m%d')

payload_hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
canonical_headers = f"host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
signed_headers = "host;x-amz-content-sha256;x-amz-date"
canonical_request = f"GET\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

algorithm = "AWS4-HMAC-SHA256"
effective_region = region if region else "us-east-1"
credential_scope = f"{date_stamp}/{effective_region}/s3/aws4_request"
string_to_sign = f"{algorithm}\n{amz_date}\n{credential_scope}\n{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"

def sign(k, m):
    return hmac.new(k, m.encode('utf-8'), hashlib.sha256).digest()

k_date = sign(('AWS4' + secret_key).encode('utf-8'), date_stamp)
k_region = sign(k_date, effective_region)
k_service = sign(k_region, "s3")
k_signing = sign(k_service, "aws4_request")
signature = hmac.new(k_signing, string_to_sign.encode('utf-8'), hashlib.sha256).hexdigest()
auth_header = f"{algorithm} Credential={access_key}/{credential_scope}, SignedHeaders={signed_headers}, Signature={signature}"

req = urllib.request.Request(url, method="GET")
req.add_header("Host", host)
req.add_header("x-amz-date", amz_date)
req.add_header("x-amz-content-sha256", payload_hash)
req.add_header("Authorization", auth_header)

with urllib.request.urlopen(req, timeout=1800) as resp:
    while True:
        chunk = resp.read(1048576)
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
"#;

        let cmd = format!(
            r#"S3_BUCKET=$(printf '%s' '{bucket_b64}' | base64 -d)
S3_KEY=$(printf '%s' '{key_b64}' | base64 -d)
S3_ENDPOINT=$(printf '%s' '{endpoint_b64}' | base64 -d)
S3_AKEY=$(printf '%s' '{akey_b64}' | base64 -d)
S3_SKEY=$(printf '%s' '{skey_b64}' | base64 -d)
S3_REGION=$(printf '%s' '{region_b64}' | base64 -d)
export S3_BUCKET S3_KEY S3_ENDPOINT S3_AKEY S3_SKEY S3_REGION

if command -v aws >/dev/null 2>&1; then
    ENDPOINT_FLAG=""
    [ -n "$S3_ENDPOINT" ] && ENDPOINT_FLAG="--endpoint-url $S3_ENDPOINT"
    AWS_ACCESS_KEY_ID="$S3_AKEY" AWS_SECRET_ACCESS_KEY="$S3_SKEY" AWS_DEFAULT_REGION="$S3_REGION" \
    aws s3 cp "s3://${{S3_BUCKET}}/${{S3_KEY}}" - $ENDPOINT_FLAG
else
    python3 - << 'SCC_S3_DL'
{py_script}
SCC_S3_DL
fi"#,
            bucket_b64 = b64.encode(bucket.as_bytes()),
            key_b64 = b64.encode(key.as_bytes()),
            endpoint_b64 = b64.encode(endpoint.as_bytes()),
            akey_b64 = b64.encode(akey.as_bytes()),
            skey_b64 = b64.encode(skey.as_bytes()),
            region_b64 = b64.encode(region.as_bytes()),
            py_script = py_script,
        );
        skey.zeroize();
        cmd
    };

    // 6. Stream via SSH channel directly into local file
    let mut file = tokio::fs::File::create(&local_file_path).await
        .map_err(|e| CommandError::Internal(format!("Failed to create local file {:?}: {}", local_file_path, e)))?;

    let mut bytes_written: u64 = 0;
    let mut exit_err: Option<u32> = None;
    let mut remote_stderr = String::new();
    {
        let session = session_arc.lock().await;
        let mut channel = session.channel_open_session().await
            .map_err(|e| CommandError::Internal(format!("Failed to open SSH channel: {}", e)))?;

        let exec_res = channel.exec(true, download_cmd.as_str()).await;
        download_cmd.zeroize();
        exec_res.map_err(|e| CommandError::Internal(format!("Failed to start cloud download stream over SSH: {}", e)))?;

        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { ref data }) => {
                    file.write_all(data).await
                        .map_err(|e| CommandError::Internal(format!("Failed writing to local file: {}", e)))?;
                    bytes_written += data.len() as u64;
                }
                Some(ChannelMsg::ExtendedData { ref data, .. }) => {
                    let err_str = String::from_utf8_lossy(data);
                    if !err_str.trim().is_empty() {
                        remote_stderr.push_str(&err_str);
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    if exit_status != 0 {
                        exit_err = Some(exit_status);
                    }
                }
                Some(ChannelMsg::Eof) | Some(ChannelMsg::Close) | None => {
                    break;
                }
                _ => {}
            }
        }
        let _ = channel.close().await;
    }
    file.flush().await
        .map_err(|e| CommandError::Internal(format!("Failed to flush downloaded cloud backup: {}", e)))?;

    if exit_err.is_some() || bytes_written == 0 {
        let _ = tokio::fs::remove_file(&local_file_path).await;
        let clean_err = crate::secrets::redact::redact_secrets(remote_stderr.trim());
        return Err(CommandError::Internal(if clean_err.is_empty() {
            "Cloud backup download failed or returned 0 bytes. Verify cloud credentials and remote path.".into()
        } else {
            format!("Cloud backup download failed: {}", clean_err)
        }));
    }

    // 7. Audit log
    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        log_activity(&conn, ActivityEntry {
            server_id: Some(server_id),
            action: actions::DOWNLOAD_BACKUP.into(),
            target: Some(remote_path.clone()),
            status: "success".into(),
            detail: Some(format!("Downloaded backup from cloud ({}) to {:?} ({} bytes)", target_provider, local_file_path, bytes_written)),
            duration_ms: Some(start_time.elapsed().as_millis() as i64),
        });
    }

    Ok(DownloadBackupResult {
        local_path: local_file_path.to_string_lossy().to_string(),
        bytes_written,
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// System Configuration: Fleet-Wide Multi-Server Backup & Cloud Orchestration
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct DeployBackupScheduleOptions {
    pub server_ids: Vec<String>,
    pub name: String,
    pub target_type: String,
    pub target_name: String,
    pub cron_expression: String,
    pub destination_dir: Option<String>,
    pub db_user: Option<String>,
    pub db_password: Option<String>,
    pub db_host: Option<String>,
    pub db_port: Option<u16>,
    pub custom_command: Option<String>,
    pub retention_count: Option<i64>,
    pub cloud_config_id: Option<String>,
    pub cloud_provider: Option<String>,
    pub storage_provider: Option<String>,
    pub storage_config: Option<String>,
    pub delete_local_after_upload: Option<bool>,
    pub cloud_retention_count: Option<i64>,
    pub organize_by_server_date: Option<bool>,
    pub timezone: Option<String>,
    pub cloud_path_template: Option<String>,
    pub dump_format: Option<String>,
    pub replace_existing_by_name: Option<bool>,
}

impl fmt::Debug for DeployBackupScheduleOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeployBackupScheduleOptions")
            .field("server_ids", &self.server_ids)
            .field("name", &self.name)
            .field("target_type", &self.target_type)
            .field("target_name", &self.target_name)
            .field("cron_expression", &self.cron_expression)
            .field("cloud_config_id", &self.cloud_config_id)
            .field("db_password", &self.db_password.as_ref().map(|_| "***REDACTED***"))
            .field("storage_config", &self.storage_config.as_ref().map(|_| "***REDACTED***"))
            .field("delete_local_after_upload", &self.delete_local_after_upload)
            .field("cloud_retention_count", &self.cloud_retention_count)
            .field("timezone", &self.timezone)
            .finish()
    }
}

#[derive(Debug, Serialize)]
pub struct DeployServerResult {
    pub server_id: String,
    pub server_name: String,
    pub success: bool,
    pub message: String,
    pub schedule: Option<BackupSchedule>,
}

#[derive(Deserialize)]
pub struct RunAllBackupsOptions {
    pub server_ids: Option<Vec<String>>,
    pub schedule_ids: Option<Vec<String>>,
    pub target_type: Option<String>,
    pub target_name: Option<String>,
    pub destination_dir: Option<String>,
    pub db_user: Option<String>,
    pub db_password: Option<String>,
    pub db_host: Option<String>,
    pub db_port: Option<u16>,
    pub cloud_config_id: Option<String>,
    pub delete_local_after_upload: Option<bool>,
    pub cloud_retention_count: Option<i64>,
    pub organize_by_server_date: Option<bool>,
    pub timezone: Option<String>,
    pub cloud_path_template: Option<String>,
    pub dump_format: Option<String>,
}

impl fmt::Debug for RunAllBackupsOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RunAllBackupsOptions")
            .field("server_ids", &self.server_ids)
            .field("schedule_ids", &self.schedule_ids)
            .field("target_type", &self.target_type)
            .field("cloud_config_id", &self.cloud_config_id)
            .field("db_password", &self.db_password.as_ref().map(|_| "***REDACTED***"))
            .finish()
    }
}

#[derive(Debug, Serialize)]
pub struct ServerBackupRunResult {
    pub server_id: String,
    pub server_name: String,
    pub schedule_id: Option<String>,
    pub schedule_name: Option<String>,
    pub success: bool,
    pub message: String,
    pub archive_file: Option<String>,
    pub cloud_remote_path: Option<String>,
    pub output: String,
}

#[tauri::command]
pub async fn list_all_backup_schedules(
    state: tauri::State<'_, AppState>,
) -> CommandResult<Vec<BackupSchedule>> {
    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT bs.id, bs.server_id, bs.name, bs.target_type, bs.target_name, bs.cron_expression,
                bs.destination_dir, bs.retention_count, bs.db_user, bs.db_password, bs.db_host,
                bs.db_port, bs.custom_command, bs.storage_provider, bs.storage_config,
                bs.is_active, bs.remote_script_path, bs.last_run_at, bs.last_status,
                bs.created_at, bs.updated_at, bs.delete_local_after_upload, bs.cloud_retention_count,
                bs.organize_by_server_date, bs.timezone, bs.cloud_config_id,
                bs.cloud_path_template, bs.dump_format,
                s.name, s.hostname
         FROM backup_schedules bs
         LEFT JOIN servers s ON s.id = bs.server_id
         ORDER BY COALESCE(s.name, bs.server_id) ASC, bs.created_at DESC"
    ).map_err(|e| CommandError::Database(e.to_string()))?;

    let rows = stmt.query_map([], |r| {
        let mut sched = map_backup_schedule_row(r)?;
        sched.server_name = r.get(28).ok();
        sched.server_hostname = r.get(29).ok();
        Ok(sched)
    }).map_err(|e| CommandError::Database(e.to_string()))?;

    let mut res = Vec::new();
    for row in rows {
        if let Ok(item) = row {
            res.push(sanitize_schedule_for_client(item));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn deploy_backup_schedule_to_servers(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    options: DeployBackupScheduleOptions,
) -> CommandResult<Vec<DeployServerResult>> {
    let mut unique_server_ids = Vec::new();
    for sid in &options.server_ids {
        let clean = sid.trim().to_string();
        if !clean.is_empty() && !unique_server_ids.contains(&clean) {
            unique_server_ids.push(clean);
        }
    }
    if unique_server_ids.is_empty() {
        return Err(CommandError::Validation("Select at least one target server".into()));
    }
    if options.name.trim().is_empty() {
        return Err(CommandError::Validation("Schedule policy name cannot be empty".into()));
    }
    let cron_parts: Vec<&str> = options.cron_expression.trim().split_whitespace().collect();
    if cron_parts.len() != 5 {
        return Err(CommandError::Validation(
            "Cron expression must contain 5 space-separated fields (e.g. '0 3,15 * * *')".into(),
        ));
    }

    let server_names: std::collections::HashMap<String, String> = {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        let mut map = std::collections::HashMap::new();
        for sid in &unique_server_ids {
            if let Ok(sname) = conn.query_row("SELECT name FROM servers WHERE id = ?1", [sid], |r| r.get::<_, String>(0)) {
                map.insert(sid.clone(), sname);
            }
        }
        map
    };

    let replace_existing = options.replace_existing_by_name.unwrap_or(true);
    let base_template = CreateBackupScheduleOptions {
        server_id: None,
        name: options.name.clone(),
        target_type: options.target_type.clone(),
        target_name: options.target_name.clone(),
        cron_expression: options.cron_expression.clone(),
        destination_dir: options.destination_dir.clone(),
        retention_count: options.retention_count,
        db_user: options.db_user.clone(),
        db_password: options.db_password.clone(),
        db_host: options.db_host.clone(),
        db_port: options.db_port,
        custom_command: options.custom_command.clone(),
        storage_provider: options.storage_provider.clone(),
        storage_config: options.storage_config.clone(),
        cloud_provider: options.cloud_provider.clone(),
        cloud_config_id: options.cloud_config_id.clone(),
        delete_local_after_upload: options.delete_local_after_upload,
        cloud_retention_count: options.cloud_retention_count,
        organize_by_server_date: options.organize_by_server_date,
        timezone: options.timezone.clone(),
        cloud_path_template: options.cloud_path_template.clone(),
        dump_format: options.dump_format.clone(),
    };

    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(5));
    let mut join_set = tokio::task::JoinSet::new();

    for sid in unique_server_ids {
        let srv_name = server_names.get(&sid).cloned().unwrap_or_else(|| sid.clone());
        let db = state.db.clone();
        let sess_mgr = state.session_manager.clone();
        let handle = app_handle.clone();
        let sem_clone = sem.clone();
        let tpl = CreateBackupScheduleOptions {
            server_id: Some(sid.clone()),
            name: base_template.name.clone(),
            target_type: base_template.target_type.clone(),
            target_name: base_template.target_name.clone(),
            cron_expression: base_template.cron_expression.clone(),
            destination_dir: base_template.destination_dir.clone(),
            retention_count: base_template.retention_count,
            db_user: base_template.db_user.clone(),
            db_password: base_template.db_password.clone(),
            db_host: base_template.db_host.clone(),
            db_port: base_template.db_port,
            custom_command: base_template.custom_command.clone(),
            storage_provider: base_template.storage_provider.clone(),
            storage_config: base_template.storage_config.clone(),
            cloud_provider: base_template.cloud_provider.clone(),
            cloud_config_id: base_template.cloud_config_id.clone(),
            delete_local_after_upload: base_template.delete_local_after_upload,
            cloud_retention_count: base_template.cloud_retention_count,
            organize_by_server_date: base_template.organize_by_server_date,
            timezone: base_template.timezone.clone(),
            cloud_path_template: base_template.cloud_path_template.clone(),
            dump_format: base_template.dump_format.clone(),
        };

        join_set.spawn(async move {
            let _permit = sem_clone.acquire().await;
            if replace_existing {
                let existing_ids: Vec<String> = {
                    if let Ok(conn) = db.lock() {
                        conn.prepare("SELECT id FROM backup_schedules WHERE server_id = ?1 AND name = ?2")
                            .ok()
                            .and_then(|mut s| {
                                s.query_map(rusqlite::params![&sid, &tpl.name], |r| r.get::<_, String>(0))
                                    .ok()
                                    .map(|rows| rows.filter_map(|r| r.ok()).collect())
                            })
                            .unwrap_or_default()
                    } else {
                        Vec::new()
                    }
                };
                for old_id in existing_ids {
                    let _ = remove_schedule_internal(&db, &sess_mgr, &handle, Some(&sid), &old_id).await;
                }
            }

            match install_schedule_on_server(&db, &sess_mgr, &handle, &sid, &tpl, None).await {
                Ok(created) => DeployServerResult {
                    server_id: sid,
                    server_name: srv_name,
                    success: true,
                    message: format!("Deployed cron '{}' ({})", created.cron_expression, created.timezone),
                    schedule: Some(created),
                },
                Err(e) => DeployServerResult {
                    server_id: sid,
                    server_name: srv_name,
                    success: false,
                    message: e.to_string(),
                    schedule: None,
                },
            }
        });
    }

    let mut results = Vec::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok(item) = joined {
            results.push(item);
        }
    }
    results.sort_by(|a, b| a.server_name.cmp(&b.server_name));
    Ok(results)
}

async fn execute_adhoc_server_backup(
    db: &std::sync::Arc<std::sync::Mutex<rusqlite::Connection>>,
    session_manager: &crate::ssh::session_manager::SessionManager,
    app_handle: &tauri::AppHandle,
    server_id: &str,
    server_name: &str,
    options: &RunAllBackupsOptions,
) -> ServerBackupRunResult {
    let start_time = Instant::now();
    let target_type = options.target_type.as_deref().unwrap_or("all_mysql").trim();
    let effective_target = match options.target_name.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(t) => t.to_string(),
        None if target_type == "all_postgres" => "All PostgreSQL Databases".to_string(),
        None if target_type == "all_mysql" => "All MySQL Databases".to_string(),
        None => target_type.to_string(),
    };

    let (storage_provider, mut storage_config_json) = match options.cloud_config_id.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(cid) => {
            let loaded = {
                match db.lock() {
                    Ok(conn) => load_hydrated_cloud_config(&conn, cid),
                    Err(e) => Err(CommandError::Database(e.to_string())),
                }
            };
            match loaded {
                Ok((p, c)) => (p, Some(c)),
                Err(e) => {
                    return ServerBackupRunResult {
                        server_id: server_id.to_string(),
                        server_name: server_name.to_string(),
                        schedule_id: None,
                        schedule_name: None,
                        success: false,
                        message: e.to_string(),
                        archive_file: None,
                        cloud_remote_path: None,
                        output: e.to_string(),
                    };
                }
            }
        }
        None => ("none".to_string(), None),
    };

    let sudo = match resolve_sudo_context(db, server_id) {
        Ok(s) => s,
        Err(e) => {
            if let Some(ref mut c) = storage_config_json { c.zeroize(); }
            return ServerBackupRunResult {
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                schedule_id: None,
                schedule_name: None,
                success: false,
                message: e.to_string(),
                archive_file: None,
                cloud_remote_path: None,
                output: e.to_string(),
            };
        }
    };

    let session_arc = match session_manager.get_or_connect(server_id.to_string(), db.clone(), app_handle.clone()).await {
        Ok(s) => s,
        Err(e) => {
            if let Some(ref mut c) = storage_config_json { c.zeroize(); }
            return ServerBackupRunResult {
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                schedule_id: None,
                schedule_name: None,
                success: false,
                message: e.to_string(),
                archive_file: None,
                cloud_remote_path: None,
                output: e.to_string(),
            };
        }
    };
    let mut session = session_arc.lock().await;

    let adhoc_id = format!("adhoc_{}", Uuid::new_v4().simple());
    let dest_dir = options.destination_dir.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("/var/backups");
    let delete_local = options.delete_local_after_upload.unwrap_or(false) && storage_provider != "none";
    let cloud_retention = options.cloud_retention_count.unwrap_or(7).max(0);
    let organize_by_date = options.organize_by_server_date.unwrap_or(true);
    let timezone = options.timezone.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("UTC");
    let cloud_path_template = sanitize_cloud_path_template(options.cloud_path_template.as_deref());
    let dump_format = normalize_dump_format(options.dump_format.as_deref());
    let server_slug = normalize_server_slug(server_name);
    let server_env = db
        .lock()
        .ok()
        .and_then(|conn| {
            conn.query_row(
                "SELECT environment FROM servers WHERE id = ?1",
                rusqlite::params![server_id],
                |r| r.get::<_, String>(0),
            )
            .ok()
        })
        .unwrap_or_else(|| "production".to_string());

    let mut script = generate_cron_backup_script(&CronScriptParams {
        schedule_id: &adhoc_id,
        name: "Manual Fleet Sync",
        server_slug: &server_slug,
        server_env: &server_env,
        target_type,
        target_name: &effective_target,
        destination_dir: dest_dir,
        retention_count: 7,
        delete_local_after_upload: delete_local,
        cloud_retention_count: cloud_retention,
        organize_by_server_date: organize_by_date,
        timezone,
        cloud_path_template: &cloud_path_template,
        dump_format,
        db_user: options.db_user.as_deref(),
        db_password: options.db_password.as_deref(),
        db_host: options.db_host.as_deref(),
        db_port: options.db_port,
        custom_command: None,
        storage_provider: &storage_provider,
        storage_config_json: storage_config_json.as_deref(),
        script_dir: "/tmp",
    });
    if let Some(ref mut c) = storage_config_json {
        c.zeroize();
    }

    let script_b64 = b64.encode(script.as_bytes());
    script.zeroize();
    let script_path = format!("/tmp/scc_backup_{}.sh", adhoc_id);
    let status_path = format!("/tmp/scc_backup_{}.status", adhoc_id);
    let mut run_cmd = format!(
        r#"set -e
printf '%s' '{script_b64}' | base64 -d > "{script_path}"
chmod 700 "{script_path}"
/bin/bash "{script_path}"
EC=$?
echo "___SCC_STATUS_START___"
cat "{status_path}" 2>/dev/null || true
echo "___SCC_STATUS_END___"
rm -f "{script_path}" "{status_path}" /tmp/scc_backup_manifest.jsonl
exit $EC
"#,
        script_b64 = script_b64,
        script_path = script_path,
        status_path = status_path
    );
    let run_res = exec_privileged_bash(&mut session, &sudo, &run_cmd, Duration::from_secs(600)).await;
    run_cmd.zeroize();

    // Ensure cleanup even on non-zero early exit
    let cleanup_cmd = format!("rm -f \"{}\" \"{}\"", script_path, status_path);
    let _ = exec_privileged_bash(&mut session, &sudo, &cleanup_cmd, Duration::from_secs(8)).await;

    let pass_redact = options.db_password.as_deref();
    match run_res {
        Ok(out) => {
            let is_success = out.exit_status.unwrap_or(0) == 0;
            let raw_combined = out.combined();
            let mut archive_file = None;
            let mut cloud_remote_path = None;

            if let Some(st_block) = raw_combined
                .split("___SCC_STATUS_START___")
                .nth(1)
                .and_then(|s| s.split("___SCC_STATUS_END___").next())
            {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(st_block.trim()) {
                    archive_file = v["file"].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.to_string());
                    cloud_remote_path = v["cloud_remote_path"].as_str().filter(|s| !s.trim().is_empty()).map(|s| s.to_string());
                    if is_success {
                        if let Some(dest) = archive_file.as_deref() {
                            let now_iso = chrono::Utc::now().to_rfc3339();
                            let backup_id = Uuid::new_v4().to_string();
                            let size = v["size"].as_i64();
                            let is_cloud = v["cloud_uploaded"].as_bool().unwrap_or(false);
                            let cp = v["cloud_provider"].as_str().filter(|s| !s.trim().is_empty());
                            let cu = v["cloud_uploaded_at"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or(&now_iso);
                            if let Ok(conn) = db.lock() {
                                let _ = conn.execute(
                                    "INSERT INTO backups (id, server_id, target, destination, size_bytes, status, created_at, cloud_uploaded, cloud_provider, cloud_remote_path, cloud_uploaded_at)
                                     VALUES (?1, ?2, ?3, ?4, ?5, 'success', ?6, ?7, ?8, ?9, ?10)",
                                    rusqlite::params![
                                        backup_id,
                                        server_id,
                                        effective_target,
                                        dest,
                                        size,
                                        now_iso,
                                        if is_cloud { 1 } else { 0 },
                                        cp,
                                        cloud_remote_path.as_deref(),
                                        if is_cloud { Some(cu) } else { None },
                                    ],
                                );
                            }
                        }
                    }
                }
            }

            let sanitized_output = sanitize_backup_error(&raw_combined, &sudo, pass_redact);
            if let Ok(conn) = db.lock() {
                log_activity(&conn, ActivityEntry {
                    server_id: Some(server_id.to_string()),
                    action: actions::CREATE_BACKUP.into(),
                    target: Some(effective_target.clone()),
                    status: if is_success { "success".into() } else { "failed".into() },
                    detail: Some(if is_success {
                        cloud_remote_path
                            .as_deref()
                            .map(|rp| format!("Fleet backup completed & synced to {}", rp))
                            .unwrap_or_else(|| "Fleet backup completed".into())
                    } else {
                        sanitized_output.chars().take(300).collect()
                    }),
                    duration_ms: Some(start_time.elapsed().as_millis() as i64),
                });
            }

            ServerBackupRunResult {
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                schedule_id: None,
                schedule_name: Some(effective_target),
                success: is_success,
                message: if is_success {
                    cloud_remote_path
                        .as_deref()
                        .map(|rp| format!("Synced to {}", rp))
                        .or_else(|| archive_file.as_deref().map(|af| format!("Saved to {}", af)))
                        .unwrap_or_else(|| "Backup completed successfully".into())
                } else {
                    "Backup failed. Inspect output.".into()
                },
                archive_file,
                cloud_remote_path,
                output: sanitized_output,
            }
        }
        Err(e) => {
            let msg = sanitize_backup_error(&e.to_string(), &sudo, pass_redact);
            ServerBackupRunResult {
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                schedule_id: None,
                schedule_name: Some(effective_target),
                success: false,
                message: msg.clone(),
                archive_file: None,
                cloud_remote_path: None,
                output: msg,
            }
        }
    }
}

#[tauri::command]
pub async fn run_all_server_backups_now(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    options: RunAllBackupsOptions,
) -> CommandResult<Vec<ServerBackupRunResult>> {
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(5));
    let mut join_set = tokio::task::JoinSet::new();

    let schedule_ids: Vec<String> = options
        .schedule_ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if !schedule_ids.is_empty() {
        let schedules_with_names: Vec<(BackupSchedule, String)> = {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            let mut items = Vec::new();
            for sched_id in &schedule_ids {
                if let Ok(sched) = fetch_backup_schedule_by_id(&conn, sched_id, None) {
                    let sname = conn
                        .query_row("SELECT name FROM servers WHERE id = ?1", [&sched.server_id], |r| r.get::<_, String>(0))
                        .unwrap_or_else(|_| sched.server_id.clone());
                    items.push((sched, sname));
                }
            }
            items
        };

        if schedules_with_names.is_empty() {
            return Err(CommandError::NotFound("None of the selected backup schedules were found".into()));
        }

        for (sched, sname) in schedules_with_names {
            let db = state.db.clone();
            let sess_mgr = state.session_manager.clone();
            let handle = app_handle.clone();
            let sem_clone = sem.clone();

            join_set.spawn(async move {
                let _permit = sem_clone.acquire().await;
                match execute_schedule_internal(&db, &sess_mgr, &handle, &sched).await {
                    Ok(res) => ServerBackupRunResult {
                        server_id: sched.server_id.clone(),
                        server_name: sname,
                        schedule_id: Some(sched.id.clone()),
                        schedule_name: Some(sched.name.clone()),
                        success: res.success,
                        message: res.message,
                        archive_file: res.archive_file.clone(),
                        cloud_remote_path: res.backup_record.and_then(|r| r.cloud_remote_path),
                        output: res.output,
                    },
                    Err(e) => ServerBackupRunResult {
                        server_id: sched.server_id.clone(),
                        server_name: sname,
                        schedule_id: Some(sched.id.clone()),
                        schedule_name: Some(sched.name.clone()),
                        success: false,
                        message: e.to_string(),
                        archive_file: None,
                        cloud_remote_path: None,
                        output: e.to_string(),
                    },
                }
            });
        }
    } else {
        let mut unique_server_ids = Vec::new();
        for sid in options.server_ids.clone().unwrap_or_default() {
            let clean = sid.trim().to_string();
            if !clean.is_empty() && !unique_server_ids.contains(&clean) {
                unique_server_ids.push(clean);
            }
        }
        if unique_server_ids.is_empty() {
            return Err(CommandError::Validation("Select at least one server or schedule to run".into()));
        }

        let server_names: std::collections::HashMap<String, String> = {
            let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
            let mut map = std::collections::HashMap::new();
            for sid in &unique_server_ids {
                if let Ok(sname) = conn.query_row("SELECT name FROM servers WHERE id = ?1", [sid], |r| r.get::<_, String>(0)) {
                    map.insert(sid.clone(), sname);
                }
            }
            map
        };

        let shared_opts = std::sync::Arc::new(options);
        for sid in unique_server_ids {
            let sname = server_names.get(&sid).cloned().unwrap_or_else(|| sid.clone());
            let db = state.db.clone();
            let sess_mgr = state.session_manager.clone();
            let handle = app_handle.clone();
            let sem_clone = sem.clone();
            let opts_clone = shared_opts.clone();

            join_set.spawn(async move {
                let _permit = sem_clone.acquire().await;
                execute_adhoc_server_backup(&db, &sess_mgr, &handle, &sid, &sname, &opts_clone).await
            });
        }
    }

    let mut results = Vec::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok(item) = joined {
            results.push(item);
        }
    }
    results.sort_by(|a, b| a.server_name.cmp(&b.server_name));
    Ok(results)
}

#[derive(Clone, Deserialize)]
pub struct SyncDbToStagingOptions {
    pub source_server_id: String,
    pub target_server_id: String,
    pub engine: String, // "postgres" | "mysql"
    pub source_db: String,
    pub target_db: String,
    pub source_user: Option<String>,
    pub source_password: Option<String>,
    pub source_host: Option<String>,
    pub source_port: Option<u16>,
    pub target_user: Option<String>,
    pub target_password: Option<String>,
    pub target_host: Option<String>,
    pub target_port: Option<u16>,
    pub create_staging_safety_backup: Option<bool>,
    pub drop_and_recreate_target: Option<bool>,
    pub exclude_tables: Option<Vec<String>>,
    pub post_sync_sql: Option<String>,
}

impl std::fmt::Debug for SyncDbToStagingOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SyncDbToStagingOptions")
            .field("source_server_id", &self.source_server_id)
            .field("target_server_id", &self.target_server_id)
            .field("engine", &self.engine)
            .field("source_db", &self.source_db)
            .field("target_db", &self.target_db)
            .field("source_password", &"[REDACTED]")
            .field("target_password", &"[REDACTED]")
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncDbToStagingResult {
    pub success: bool,
    pub bytes_transferred: u64,
    pub safety_backup_path: Option<String>,
    pub duration_ms: u64,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
struct DbSyncProgressEvent {
    step: String,
    message: String,
}

fn validate_safe_db_ident(name: &str, label: &str) -> CommandResult<String> {
    let clean = name.trim();
    if clean.is_empty()
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(CommandError::Validation(format!(
            "Invalid {}: '{}'",
            label, name
        )));
    }
    Ok(clean.to_string())
}

#[tauri::command]
pub async fn sync_live_db_to_staging(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    mut options: SyncDbToStagingOptions,
) -> CommandResult<SyncDbToStagingResult> {
    use tauri::Emitter;
    let start_time = Instant::now();

    let engine = options.engine.trim().to_lowercase();
    if engine != "postgres" && engine != "mysql" {
        return Err(CommandError::Validation(
            "Live -> Staging DB Sync currently supports 'postgres' and 'mysql'".into(),
        ));
    }

    let source_db = validate_safe_db_ident(&options.source_db, "source database")?;
    let target_db = validate_safe_db_ident(&options.target_db, "target database")?;
    if options.source_server_id.trim().is_empty() || options.target_server_id.trim().is_empty() {
        return Err(CommandError::Validation(
            "Source and Target server IDs are required".into(),
        ));
    }
    if options.source_server_id == options.target_server_id && source_db == target_db {
        return Err(CommandError::Validation(
            "Source and Target cannot be the exact same database on the same server".into(),
        ));
    }

    let create_safety = options.create_staging_safety_backup.unwrap_or(true);
    let drop_recreate = options.drop_and_recreate_target.unwrap_or(true);
    let excluded: Vec<String> = options
        .exclude_tables
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|t| validate_safe_db_ident(&t, "exclude table").ok())
        .collect();

    let mut logs: Vec<String> = Vec::new();
    let emit_step = |step: &str, msg: &str, logs: &mut Vec<String>| {
        logs.push(format!("[{}] {}", step, msg));
        let _ = app_handle.emit(
            "db-sync://progress",
            DbSyncProgressEvent {
                step: step.to_string(),
                message: msg.to_string(),
            },
        );
    };

    let sync_id = Uuid::new_v4().to_string();
    let src_dump_remote = format!("/tmp/scc_sync_src_{}.sql.gz", sync_id);
    let tgt_dump_remote = format!("/tmp/scc_sync_tgt_{}.sql.gz", sync_id);

    // 1. Dump Source (Live) DB -> gzip on Source server
    emit_step("dumping", &format!("Dumping live {} database '{}'...", engine, source_db), &mut logs);

    let src_sudo = resolve_sudo_context(&state.db, &options.source_server_id)?;
    let src_session_arc = state
        .session_manager
        .get_or_connect(options.source_server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;

    let src_user = options.source_user.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let src_host = options.source_host.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let src_port = options.source_port;
    let src_pw = options.source_password.take().unwrap_or_default();

    let dump_script = if engine == "postgres" {
        let mut excl_flags = String::new();
        for t in &excluded {
            excl_flags.push_str(&format!(" --exclude-table={}", t));
        }
        let host_flag = src_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
        let port_flag = src_port.map(|p| format!(" -p {}", p)).unwrap_or_default();
        let user_flag = src_user.map(|u| format!(" -U {}", u)).unwrap_or_default();
        let pw_b64 = base64::engine::general_purpose::STANDARD.encode(src_pw.as_bytes());
        format!(
            r#"
set -e
PG_PW=$(echo "{pw_b64}" | base64 -d)
export PGPASSWORD="$PG_PW"
if [ -n "{user_flag}" ] || [ -n "{host_flag}" ]; then
  pg_dump --no-owner --no-acl{host_flag}{port_flag}{user_flag}{excl_flags} "{source_db}" | gzip -c > "{src_dump_remote}"
else
  sudo -u postgres pg_dump --no-owner --no-acl{excl_flags} "{source_db}" | gzip -c > "{src_dump_remote}"
fi
chmod 600 "{src_dump_remote}"
"#,
            pw_b64 = pw_b64,
            host_flag = host_flag,
            port_flag = port_flag,
            user_flag = user_flag,
            excl_flags = excl_flags,
            source_db = source_db,
            src_dump_remote = src_dump_remote
        )
    } else {
        let mut excl_flags = String::new();
        for t in &excluded {
            excl_flags.push_str(&format!(" --ignore-table={}.{}", source_db, t));
        }
        let host_flag = src_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
        let port_flag = src_port.map(|p| format!(" -P {}", p)).unwrap_or_default();
        let user_flag = src_user.map(|u| format!(" -u {}", u)).unwrap_or_else(|| " -u root".into());
        let pw_b64 = base64::engine::general_purpose::STANDARD.encode(src_pw.as_bytes());
        format!(
            r#"
set -e
MY_PW=$(echo "{pw_b64}" | base64 -d)
if [ -n "$MY_PW" ]; then
  export MYSQL_PWD="$MY_PW"
fi
mysqldump --single-transaction --routines --triggers{host_flag}{port_flag}{user_flag}{excl_flags} "{source_db}" | gzip -c > "{src_dump_remote}"
chmod 600 "{src_dump_remote}"
"#,
            pw_b64 = pw_b64,
            host_flag = host_flag,
            port_flag = port_flag,
            user_flag = user_flag,
            excl_flags = excl_flags,
            source_db = source_db,
            src_dump_remote = src_dump_remote
        )
    };

    let dump_b64 = base64::engine::general_purpose::STANDARD.encode(dump_script.as_bytes());
    let dump_exec = format!("echo \"{}\" | base64 -d | bash", dump_b64);
    {
        let mut src_sess = src_session_arc.lock().await;
        let out = exec_ssh_command_full(&mut src_sess, &dump_exec, Duration::from_secs(300)).await?;
        if out.exit_status.unwrap_or(1) != 0 {
            let _ = exec_ssh_command_full(&mut src_sess, &format!("rm -f \"{}\"", src_dump_remote), Duration::from_secs(10)).await;
            return Err(CommandError::Internal(format!(
                "Live DB dump failed: {}",
                crate::secrets::redact::redact_secrets(out.stderr.trim())
            )));
        }
    }

    // 2. Stream compressed dump to a local temporary file
    emit_step("transferring", "Streaming compressed snapshot from Live server...", &mut logs);
    let local_tmp = tempfile::NamedTempFile::new()
        .map_err(|e| CommandError::Internal(format!("Failed to create local temp file: {}", e)))?;
    let local_tmp_path = local_tmp.path().to_path_buf();

    let bytes_transferred = {
        let mut f = tokio::fs::File::create(&local_tmp_path)
            .await
            .map_err(|e| CommandError::Internal(format!("Failed to open temp file: {}", e)))?;
        let mut src_sess = src_session_arc.lock().await;
        let res = stream_privileged_file(&mut src_sess, &src_sudo, &src_dump_remote, &mut f, Duration::from_secs(300)).await;
        let _ = exec_ssh_command_full(&mut src_sess, &format!("rm -f \"{}\"", src_dump_remote), Duration::from_secs(10)).await;
        res?
    };
    emit_step(
        "transferring",
        &format!("Downloaded {:.2} MB compressed dump", (bytes_transferred as f64) / (1024.0 * 1024.0)),
        &mut logs,
    );

    // 3. Connect to Target (Staging) Server
    let tgt_session_arc = state
        .session_manager
        .get_or_connect(options.target_server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;

    let tgt_user = options.target_user.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let tgt_host = options.target_host.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty());
    let tgt_port = options.target_port;
    let tgt_pw = options.target_password.take().unwrap_or_default();
    let tgt_pw_b64 = base64::engine::general_purpose::STANDARD.encode(tgt_pw.as_bytes());

    // Optional Safety Backup of Staging DB before overwrite
    let mut safety_backup_path: Option<String> = None;
    if create_safety {
        let ts = chrono::Utc::now().format("%Y%m%d_%H%M%S");
        let safety_file = format!("/var/backups/pre_sync_{}_{}.sql.gz", target_db, ts);
        emit_step("safety_backup", &format!("Creating pre-sync Staging safety backup at {}...", safety_file), &mut logs);
        let safety_script = if engine == "postgres" {
            let host_flag = tgt_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
            let port_flag = tgt_port.map(|p| format!(" -p {}", p)).unwrap_or_default();
            let user_flag = tgt_user.map(|u| format!(" -U {}", u)).unwrap_or_default();
            format!(
                r#"
mkdir -p /var/backups
PG_PW=$(echo "{pw_b64}" | base64 -d)
export PGPASSWORD="$PG_PW"
if [ -n "{user_flag}" ] || [ -n "{host_flag}" ]; then
  pg_dump --no-owner --no-acl{host_flag}{port_flag}{user_flag} "{target_db}" 2>/dev/null | gzip -c > "{safety_file}" || rm -f "{safety_file}"
else
  sudo -u postgres pg_dump --no-owner --no-acl "{target_db}" 2>/dev/null | gzip -c > "{safety_file}" || rm -f "{safety_file}"
fi
[ -s "{safety_file}" ] && echo "SAFETY_OK" || rm -f "{safety_file}"
"#,
                pw_b64 = tgt_pw_b64,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db,
                safety_file = safety_file
            )
        } else {
            let host_flag = tgt_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
            let port_flag = tgt_port.map(|p| format!(" -P {}", p)).unwrap_or_default();
            let user_flag = tgt_user.map(|u| format!(" -u {}", u)).unwrap_or_else(|| " -u root".into());
            format!(
                r#"
mkdir -p /var/backups
MY_PW=$(echo "{pw_b64}" | base64 -d)
if [ -n "$MY_PW" ]; then export MYSQL_PWD="$MY_PW"; fi
mysqldump --single-transaction{host_flag}{port_flag}{user_flag} "{target_db}" 2>/dev/null | gzip -c > "{safety_file}" || rm -f "{safety_file}"
[ -s "{safety_file}" ] && echo "SAFETY_OK" || rm -f "{safety_file}"
"#,
                pw_b64 = tgt_pw_b64,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db,
                safety_file = safety_file
            )
        };
        let s_b64 = base64::engine::general_purpose::STANDARD.encode(safety_script.as_bytes());
        let mut tgt_sess = tgt_session_arc.lock().await;
        if let Ok(out) = exec_ssh_command_full(&mut tgt_sess, &format!("echo \"{}\" | base64 -d | bash", s_b64), Duration::from_secs(180)).await {
            if out.exit_status == Some(0) && out.stdout.contains("SAFETY_OK") {
                safety_backup_path = Some(safety_file);
            }
        }
    }

    // 4. Upload local dump to Target server via SSH stdin stream
    emit_step("restoring", "Uploading snapshot to Staging server and restoring...", &mut logs);
    {
        use tokio::io::AsyncReadExt;
        let mut f = tokio::fs::File::open(&local_tmp_path)
            .await
            .map_err(|e| CommandError::Internal(format!("Failed to read local temp dump: {}", e)))?;
        let mut tgt_sess = tgt_session_arc.lock().await;
        let mut channel = tgt_sess
            .channel_open_session()
            .await
            .map_err(|e| CommandError::Internal(format!("SSH upload channel error: {}", e)))?;
        channel
            .exec(true, format!("cat > \"{}\" && chmod 600 \"{}\"", tgt_dump_remote, tgt_dump_remote))
            .await
            .map_err(|e| CommandError::Internal(format!("SSH upload exec error: {}", e)))?;

        let mut buf = vec![0u8; 65536];
        loop {
            let n = f
                .read(&mut buf)
                .await
                .map_err(|e| CommandError::Internal(format!("Local temp read error: {}", e)))?;
            if n == 0 {
                break;
            }
            channel
                .data(&buf[..n])
                .await
                .map_err(|e| CommandError::Internal(format!("SSH upload write error: {}", e)))?;
        }
        channel
            .eof()
            .await
            .map_err(|e| CommandError::Internal(format!("SSH upload EOF error: {}", e)))?;

        let mut upload_exit: Option<u32> = None;
        let _ = timeout(Duration::from_secs(60), async {
            while let Some(msg) = channel.wait().await {
                if let russh::ChannelMsg::ExitStatus { exit_status } = msg {
                    upload_exit = Some(exit_status);
                }
            }
        })
        .await;
        if upload_exit.unwrap_or(1) != 0 {
            return Err(CommandError::Internal("Failed to upload snapshot to Staging server".into()));
        }
    }

    // Drop/Recreate & Restore on Staging
    let post_sql_b64 = options
        .post_sync_sql
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| base64::engine::general_purpose::STANDARD.encode(s.as_bytes()))
        .unwrap_or_default();

    let restore_script = if engine == "postgres" {
        let host_flag = tgt_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
        let port_flag = tgt_port.map(|p| format!(" -p {}", p)).unwrap_or_default();
        let user_flag = tgt_user.map(|u| format!(" -U {}", u)).unwrap_or_default();
        let drop_block = if drop_recreate {
            format!(
                r#"
if [ -n "{user_flag}" ] || [ -n "{host_flag}" ]; then
  psql{host_flag}{port_flag}{user_flag} -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{target_db}' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
  psql{host_flag}{port_flag}{user_flag} -d postgres -c "DROP DATABASE IF EXISTS \"{target_db}\";"
  psql{host_flag}{port_flag}{user_flag} -d postgres -c "CREATE DATABASE \"{target_db}\";"
else
  sudo -u postgres psql -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{target_db}' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
  sudo -u postgres psql -d postgres -c "DROP DATABASE IF EXISTS \"{target_db}\";"
  sudo -u postgres psql -d postgres -c "CREATE DATABASE \"{target_db}\";"
fi
"#,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db
            )
        } else {
            String::new()
        };

        let post_block = if !post_sql_b64.is_empty() {
            format!(
                r#"
POST_SQL=$(echo "{post_sql_b64}" | base64 -d)
if [ -n "{user_flag}" ] || [ -n "{host_flag}" ]; then
  printf "%s\n" "$POST_SQL" | psql{host_flag}{port_flag}{user_flag} -v ON_ERROR_STOP=1 -d "{target_db}"
else
  printf "%s\n" "$POST_SQL" | sudo -u postgres psql -v ON_ERROR_STOP=1 -d "{target_db}"
fi
"#,
                post_sql_b64 = post_sql_b64,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db
            )
        } else {
            String::new()
        };

        format!(
            r#"
set -e
PG_PW=$(echo "{pw_b64}" | base64 -d)
export PGPASSWORD="$PG_PW"
{drop_block}
if [ -n "{user_flag}" ] || [ -n "{host_flag}" ]; then
  gunzip -c "{tgt_dump_remote}" | psql{host_flag}{port_flag}{user_flag} -d "{target_db}" >/dev/null
else
  gunzip -c "{tgt_dump_remote}" | sudo -u postgres psql -d "{target_db}" >/dev/null
fi
{post_block}
rm -f "{tgt_dump_remote}"
echo "SYNC_RESTORE_OK"
"#,
            pw_b64 = tgt_pw_b64,
            drop_block = drop_block,
            host_flag = host_flag,
            port_flag = port_flag,
            user_flag = user_flag,
            tgt_dump_remote = tgt_dump_remote,
            target_db = target_db,
            post_block = post_block
        )
    } else {
        let host_flag = tgt_host.map(|h| format!(" -h {}", h)).unwrap_or_default();
        let port_flag = tgt_port.map(|p| format!(" -P {}", p)).unwrap_or_default();
        let user_flag = tgt_user.map(|u| format!(" -u {}", u)).unwrap_or_else(|| " -u root".into());
        let drop_block = if drop_recreate {
            format!(
                r#"mysql{host_flag}{port_flag}{user_flag} -e "DROP DATABASE IF EXISTS \`{target_db}\`; CREATE DATABASE \`{target_db}\`;""#,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db
            )
        } else {
            format!(
                r#"mysql{host_flag}{port_flag}{user_flag} -e "CREATE DATABASE IF NOT EXISTS \`{target_db}\`;""#,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db
            )
        };
        let post_block = if !post_sql_b64.is_empty() {
            format!(
                r#"echo "{post_sql_b64}" | base64 -d | mysql{host_flag}{port_flag}{user_flag} "{target_db}""#,
                post_sql_b64 = post_sql_b64,
                host_flag = host_flag,
                port_flag = port_flag,
                user_flag = user_flag,
                target_db = target_db
            )
        } else {
            String::new()
        };
        format!(
            r#"
set -e
MY_PW=$(echo "{pw_b64}" | base64 -d)
if [ -n "$MY_PW" ]; then export MYSQL_PWD="$MY_PW"; fi
{drop_block}
gunzip -c "{tgt_dump_remote}" | mysql{host_flag}{port_flag}{user_flag} "{target_db}"
{post_block}
rm -f "{tgt_dump_remote}"
echo "SYNC_RESTORE_OK"
"#,
            pw_b64 = tgt_pw_b64,
            drop_block = drop_block,
            host_flag = host_flag,
            port_flag = port_flag,
            user_flag = user_flag,
            tgt_dump_remote = tgt_dump_remote,
            target_db = target_db,
            post_block = post_block
        )
    };

    let r_b64 = base64::engine::general_purpose::STANDARD.encode(restore_script.as_bytes());
    let restore_res = {
        let mut tgt_sess = tgt_session_arc.lock().await;
        let res = exec_ssh_command_full(&mut tgt_sess, &format!("echo \"{}\" | base64 -d | bash", r_b64), Duration::from_secs(600)).await;
        let _ = exec_ssh_command_full(&mut tgt_sess, &format!("rm -f \"{}\"", tgt_dump_remote), Duration::from_secs(10)).await;
        res
    };

    let duration_ms = start_time.elapsed().as_millis() as u64;
    let final_res = match restore_res {
        Ok(out) if out.exit_status == Some(0) => {
            emit_step("done", &format!("Successfully synced '{}' -> '{}' in {} ms", source_db, target_db, duration_ms), &mut logs);
            Ok(SyncDbToStagingResult {
                success: true,
                bytes_transferred,
                safety_backup_path,
                duration_ms,
                logs,
            })
        }
        Ok(out) => Err(CommandError::Internal(format!(
            "Staging DB restore failed: {}",
            crate::secrets::redact::redact_secrets(out.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(options.target_server_id),
                action: "SYNC_LIVE_DB_TO_STAGING".into(),
                target: Some(format!("{} -> {}", source_db, target_db)),
                status: if final_res.is_ok() { "success".into() } else { "failed".into() },
                detail: final_res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(duration_ms as i64),
            },
        );
    }

    final_res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_split_mask_and_hydrate_cloud_config_preserves_and_strips_secrets() {
        let incoming = r#"{
            "auth_mode": "oauth_refresh",
            "app_key": "my_app_key",
            "app_secret": "super_secret_app",
            "refresh_token": "rt_secret_val",
            "prefix": "/backups"
        }"#;
        let (masked, secrets, vals) = split_and_mask_cloud_config(incoming, None).unwrap();
        assert_eq!(vals.len(), 2);

        let masked_val: serde_json::Value = serde_json::from_str(&masked).unwrap();
        assert_eq!(masked_val["app_key"], "my_app_key");
        assert!(masked_val.get("app_secret").is_none());
        assert!(masked_val.get("refresh_token").is_none());
        assert_eq!(masked_val["has_refresh_token"], true);
        assert_eq!(masked_val["has_app_secret"], true);
        assert_eq!(masked_val["has_access_token"], false);

        // Editing prefix with blank secret inputs preserves previous secrets
        let hydrated_prev = hydrate_cloud_config_json(&masked, Some(&secrets));
        let edit_incoming = r#"{
            "auth_mode": "oauth_refresh",
            "app_key": "my_app_key_v2",
            "app_secret": "",
            "refresh_token": "***REDACTED***",
            "prefix": "/prod-backups"
        }"#;
        let (masked2, secrets2, _) = split_and_mask_cloud_config(edit_incoming, Some(&hydrated_prev)).unwrap();
        let hydrated2: serde_json::Value = serde_json::from_str(&hydrate_cloud_config_json(&masked2, Some(&secrets2))).unwrap();
        assert_eq!(hydrated2["app_key"], "my_app_key_v2");
        assert_eq!(hydrated2["app_secret"], "super_secret_app");
        assert_eq!(hydrated2["refresh_token"], "rt_secret_val");
        assert_eq!(hydrated2["prefix"], "/prod-backups");
    }

    #[test]
    fn test_dropbox_creds_validation_and_prefix() {
        let oauth_ok = serde_json::json!({
            "auth_mode": "oauth_refresh",
            "app_key": "k123",
            "app_secret": "s456",
            "refresh_token": "rt789",
            "prefix": "backups/"
        });
        let c = DropboxCreds::from_json(&oauth_ok).unwrap();
        assert_eq!(c.auth_mode, "oauth_refresh");
        assert_eq!(c.prefix, "/backups");

        let oauth_missing_key = serde_json::json!({
            "auth_mode": "oauth_refresh",
            "refresh_token": "rt789"
        });
        assert!(DropboxCreds::from_json(&oauth_missing_key).is_err());

        let token_ok = serde_json::json!({
            "auth_mode": "access_token",
            "access_token": "sl.token123",
            "prefix": ""
        });
        let c2 = DropboxCreds::from_json(&token_ok).unwrap();
        assert_eq!(c2.auth_mode, "access_token");
        assert_eq!(c2.prefix, "");
    }

    #[test]
    fn test_cron_timezone_shifting() {
        // Asia/Karachi (+05:00 = +300) running on UTC (0) server -> delta = -300 mins (-5h)
        assert_eq!(shift_cron_expression_by_mins("0 3,15 * * *", -300), "0 22,10 * * *");
        assert_eq!(shift_cron_expression_by_mins("0 2,14 * * *", -300), "0 21,9 * * *");
        // Half-hour zone IST (+05:30 = +330) on UTC server -> delta = -330 mins
        assert_eq!(shift_cron_expression_by_mins("30 3 * * *", -330), "0 22 * * *");
        // Wildcard hours remain unchanged
        assert_eq!(shift_cron_expression_by_mins("0 */6 * * *", -300), "0 */6 * * *");
        assert_eq!(parse_hhmm_offset_mins("+0500"), Some(300));
        assert_eq!(parse_hhmm_offset_mins("-04:30"), Some(-270));
    }

    #[test]
    fn test_generate_cron_backup_script_all_mysql_and_dropbox_sync() {
        let dropbox_cfg = serde_json::json!({
            "auth_mode": "oauth_refresh",
            "app_key": "appkey1",
            "app_secret": "appsec1",
            "refresh_token": "reftok1",
            "prefix": "/backups"
        }).to_string();

        let script = generate_cron_backup_script(&CronScriptParams {
            schedule_id: "sched-test-1",
            name: "Twice Daily MySQL",
            server_slug: "Prod-API-1",
            server_env: "production",
            target_type: "all_mysql",
            target_name: "All MySQL Databases",
            destination_dir: "/var/backups",
            retention_count: 7,
            delete_local_after_upload: true,
            cloud_retention_count: 7,
            organize_by_server_date: true,
            timezone: "Asia/Karachi",
            cloud_path_template: "{root}/{server}/{datetime}",
            dump_format: "sql",
            db_user: Some("root"),
            db_password: Some("SuperDbPass!99"),
            db_host: Some("127.0.0.1"),
            db_port: Some(3306),
            custom_command: None,
            storage_provider: "dropbox",
            storage_config_json: Some(&dropbox_cfg),
            script_dir: "/var/scripts",
        });

        assert!(script.contains("scc_mysql_list_dbs"));
        assert!(script.contains("--skip-lock-tables --single-transaction --routines --triggers --no-tablespaces"));
        assert!(script.contains("https://api.dropboxapi.com/oauth2/token"));
        assert!(script.contains("create_folder_v2"));
        assert!(script.contains("upload_session/start"));
        assert!(script.contains("delete_v2"));
        assert!(script.contains("SCC_DELETE_LOCAL=1"));
        assert!(script.contains("cloud_remote_path"));
        assert!(script.contains("scc_render_cloud_path"));
        assert!(script.contains("${SAFE_DB}.sql"));
        // Verify secrets are base64 encoded rather than exposed raw in bash script
        assert!(!script.contains("SuperDbPass!99"));
        assert!(!script.contains("reftok1"));
    }

    #[test]
    fn test_render_cloud_path_preview_and_selected_tenants_sql() {
        assert_eq!(
            render_cloud_path_preview(
                "{root}/{server}/{datetime}",
                "/backups",
                "Dashi",
                "production",
                "Tenants",
                "2026-11-24",
                "03-00AM"
            ),
            "/backups/Dashi/2026-11-24_03-00AM"
        );
        assert_eq!(
            render_cloud_path_preview(
                "{root}/{env}/{server}/{date}/{time}",
                "backups/",
                "Daffy",
                "production",
                "Master",
                "2026-11-24",
                "03-00PM"
            ),
            "/backups/production/Daffy/2026-11-24/03-00PM"
        );

        let dropbox_cfg = serde_json::json!({
            "auth_mode": "oauth_refresh",
            "app_key": "appkey1",
            "app_secret": "appsec1",
            "refresh_token": "reftok1",
            "prefix": "/backups"
        }).to_string();

        let script = generate_cron_backup_script(&CronScriptParams {
            schedule_id: "sched-tenants",
            name: "Master + 4 Tenants",
            server_slug: "Dashi",
            server_env: "production",
            target_type: "selected_postgres",
            target_name: "master_db, tenant_1, tenant_2, tenant_3, tenant_4",
            destination_dir: "/var/backups",
            retention_count: 7,
            delete_local_after_upload: true,
            cloud_retention_count: 7,
            organize_by_server_date: true,
            timezone: "Asia/Karachi",
            cloud_path_template: "{root}/{server}/{datetime}",
            dump_format: "sql",
            db_user: None,
            db_password: None,
            db_host: None,
            db_port: None,
            custom_command: None,
            storage_provider: "dropbox",
            storage_config_json: Some(&dropbox_cfg),
            script_dir: "/var/scripts",
        });

        assert!(script.contains("scc_pg_dump_one \"$DB_NAME\" | cat > \"$SCC_STAGE_DIR/${SAFE_DB}.sql\""));
    }

    #[test]
    fn test_redacted_debug_structs_never_leak_secrets() {
        let save_opts = SaveCloudStorageConfigOptions {
            id: Some("c1".into()),
            name: "Dropbox Prod".into(),
            provider: "dropbox".into(),
            config_json: "{\"refresh_token\":\"TOP_SECRET_REFRESH\"}".into(),
        };
        assert!(!format!("{:?}", save_opts).contains("TOP_SECRET_REFRESH"));

        let deploy_opts = DeployBackupScheduleOptions {
            server_ids: vec!["s1".into()],
            name: "All DBs".into(),
            target_type: "all_mysql".into(),
            target_name: "All MySQL Databases".into(),
            cron_expression: "0 3,15 * * *".into(),
            destination_dir: None,
            db_user: Some("root".into()),
            db_password: Some("DB_SECRET_PW".into()),
            db_host: None,
            db_port: None,
            custom_command: None,
            retention_count: Some(7),
            cloud_config_id: Some("c1".into()),
            cloud_provider: None,
            storage_provider: None,
            storage_config: Some("{\"access_token\":\"SL_SECRET\"}".into()),
            delete_local_after_upload: Some(true),
            cloud_retention_count: Some(7),
            organize_by_server_date: Some(true),
            timezone: Some("Asia/Karachi".into()),
            cloud_path_template: Some("{root}/{server}/{datetime}".into()),
            dump_format: Some("sql".into()),
            replace_existing_by_name: Some(true),
        };
        let dbg = format!("{:?}", deploy_opts);
        assert!(!dbg.contains("DB_SECRET_PW"));
        assert!(!dbg.contains("SL_SECRET"));
    }

    #[test]
    fn test_sync_manifest_value_into_db_cloud_metadata() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE backups (
                id TEXT PRIMARY KEY,
                server_id TEXT NOT NULL,
                target TEXT NOT NULL,
                destination TEXT NOT NULL,
                size_bytes INTEGER,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                cloud_uploaded INTEGER NOT NULL DEFAULT 0,
                cloud_provider TEXT,
                cloud_remote_path TEXT,
                cloud_uploaded_at TEXT
            );"
        ).unwrap();

        let line1 = serde_json::json!({
            "schedule_id": "s1",
            "target": "All MySQL Databases",
            "destination": "/backups/Server-1/2026-12-01_03-00PM",
            "size_bytes": 102400,
            "status": "success",
            "created_at": "2026-12-01T10:00:00Z",
            "cloud_uploaded": true,
            "cloud_provider": "dropbox",
            "cloud_remote_path": "/backups/Server-1/2026-12-01_03-00PM",
            "cloud_uploaded_at": "2026-12-01T10:00:05Z"
        });
        sync_manifest_value_into_db(&conn, "srv-1", &line1);

        let (uploaded, prov, rpath): (i32, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT cloud_uploaded, cloud_provider, cloud_remote_path FROM backups WHERE server_id = 'srv-1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(uploaded, 1);
        assert_eq!(prov.as_deref(), Some("dropbox"));
        assert_eq!(rpath.as_deref(), Some("/backups/Server-1/2026-12-01_03-00PM"));
    }

    #[test]
    fn test_redact_non_empty_secrets_ignores_empty_strings() {
        let raw = "Error: unexpected error occurred for secret_val_123";
        let out = redact_non_empty_secrets(raw, &["", "   ", "secret_val_123"]);
        assert_eq!(out, "Error: unexpected error occurred for ***REDACTED***");
        assert!(!out.contains("***REDACTED***u"));
    }
}
