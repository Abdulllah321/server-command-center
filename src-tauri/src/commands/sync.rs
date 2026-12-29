use std::collections::HashMap;
use std::process::Stdio;
use std::time::Instant;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use rand::RngCore;
use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::io::AsyncWriteExt;
use tokio::time::{timeout, Duration};
use zeroize::Zeroize;

use crate::AppState;
use crate::db::{log_activity, ActivityEntry};
use crate::error::{CommandError, CommandResult};
use crate::secrets::keychain::{read_secret, store_secret};
use crate::secrets::redact::redact_secrets;

const SYNC_GIST_FILENAME: &str = "scc-encrypted-sync.json";
const SYNC_GH_PAT_KEYCHAIN_REF: &str = "scc_sync_github_pat";

const SYNC_TABLES: &[&str] = &[
    "server_groups",
    "servers",
    "server_tags",
    "server_group_members",
    "rebuild_profiles",
    "credentials",
    "applications",
    "commands",
    "known_hosts",
    "alert_rules",
    "scheduled_rebuilds",
    "cloud_storage_configs",
    "backup_schedules",
    "cloudflare_accounts",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EncryptedEnvelope {
    format: String,
    version: u32,
    exported_at: String,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncPayload {
    version: u32,
    exported_at: String,
    tables: HashMap<String, Vec<Map<String, Value>>>,
    secrets: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncMergeSummary {
    pub servers_merged: usize,
    pub backup_schedules_merged: usize,
    pub applications_merged: usize,
    pub secrets_restored: usize,
    pub total_rows_merged: usize,
    pub gist_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncConfigStatus {
    pub has_github_token: bool,
    pub local_servers: usize,
    pub local_backup_schedules: usize,
    pub local_applications: usize,
}

fn derive_key(passphrase: &str, salt: &[u8; 16]) -> CommandResult<[u8; 32]> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|e| CommandError::Internal(format!("Key derivation failed: {}", e)))?;
    Ok(key)
}

fn encrypt_payload(payload: &SyncPayload, passphrase: &str) -> CommandResult<String> {
    if passphrase.len() < 8 {
        return Err(CommandError::InvalidInput(
            "Sync passphrase must be at least 8 characters".into(),
        ));
    }
    let mut plain = serde_json::to_vec(payload)
        .map_err(|e| CommandError::Internal(format!("Failed to serialize sync payload: {}", e)))?;

    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);

    let mut key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| CommandError::Internal("Failed to initialize AES-256-GCM cipher".into()))?;
    key.zeroize();

    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plain.as_ref())
        .map_err(|_| CommandError::Internal("Failed to encrypt sync payload".into()))?;
    plain.zeroize();

    let env = EncryptedEnvelope {
        format: "scc-e2ee-sync".into(),
        version: 1,
        exported_at: payload.exported_at.clone(),
        salt_b64: B64.encode(salt),
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(ciphertext),
    };

    serde_json::to_string_pretty(&env)
        .map_err(|e| CommandError::Internal(format!("Failed to encode envelope: {}", e)))
}

fn decrypt_payload(envelope_json: &str, passphrase: &str) -> CommandResult<SyncPayload> {
    let env: EncryptedEnvelope = serde_json::from_str(envelope_json.trim())
        .map_err(|_| CommandError::InvalidInput("Invalid encrypted sync bundle format".into()))?;
    if env.format != "scc-e2ee-sync" {
        return Err(CommandError::InvalidInput("Unsupported sync bundle format".into()));
    }

    let salt_vec = B64
        .decode(&env.salt_b64)
        .map_err(|_| CommandError::InvalidInput("Corrupted salt in sync bundle".into()))?;
    let nonce_vec = B64
        .decode(&env.nonce_b64)
        .map_err(|_| CommandError::InvalidInput("Corrupted nonce in sync bundle".into()))?;
    let ciphertext = B64
        .decode(&env.ciphertext_b64)
        .map_err(|_| CommandError::InvalidInput("Corrupted ciphertext in sync bundle".into()))?;

    if salt_vec.len() != 16 || nonce_vec.len() != 12 {
        return Err(CommandError::InvalidInput("Invalid cryptographic parameters in sync bundle".into()));
    }

    let mut salt = [0u8; 16];
    salt.copy_from_slice(&salt_vec);
    let mut key = derive_key(passphrase, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|_| CommandError::Internal("Failed to initialize cipher".into()))?;
    key.zeroize();

    let nonce = Nonce::from_slice(&nonce_vec);
    let mut plain = cipher.decrypt(nonce, ciphertext.as_ref()).map_err(|_| {
        CommandError::InvalidInput("Decryption failed — wrong Sync Passphrase or corrupted bundle".into())
    })?;

    let payload: SyncPayload = serde_json::from_slice(&plain)
        .map_err(|e| CommandError::Internal(format!("Failed to parse decrypted sync data: {}", e)))?;
    plain.zeroize();
    Ok(payload)
}

fn sql_to_json(val: SqlValue) -> Value {
    match val {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(i) => Value::from(i),
        SqlValue::Real(f) => Value::from(f),
        SqlValue::Text(s) => Value::from(s),
        SqlValue::Blob(b) => json!({ "__scc_blob_b64__": B64.encode(b) }),
    }
}

fn json_to_sql(val: &Value) -> SqlValue {
    match val {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if let Some(f) = n.as_f64() {
                SqlValue::Real(f)
            } else {
                SqlValue::Null
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Object(map) => {
            if let Some(b64) = map.get("__scc_blob_b64__").and_then(|v| v.as_str()) {
                if let Ok(bytes) = B64.decode(b64) {
                    return SqlValue::Blob(bytes);
                }
            }
            SqlValue::Text(val.to_string())
        }
        Value::Array(_) => SqlValue::Text(val.to_string()),
    }
}

fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
    let mut stmt = match conn.prepare(&format!("PRAGMA table_info({})", table)) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    let rows = match stmt.query_map([], |row| row.get::<_, String>(1)) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    rows.filter_map(Result::ok).collect()
}

fn collect_local_payload(conn: &Connection, include_secrets: bool) -> CommandResult<SyncPayload> {
    let mut tables: HashMap<String, Vec<Map<String, Value>>> = HashMap::new();
    let mut secret_keys: Vec<String> = Vec::new();

    for &table in SYNC_TABLES {
        let cols = table_columns(conn, table);
        if cols.is_empty() {
            continue;
        }
        let col_list = cols.join(", ");
        let query = if table == "rebuild_profiles" {
            format!("SELECT {} FROM {} WHERE COALESCE(is_builtin, 0) = 0", col_list, table)
        } else {
            format!("SELECT {} FROM {}", col_list, table)
        };

        let mut stmt = match conn.prepare(&query) {
            Ok(s) => s,
            Err(_) => continue,
        };

        let mut table_rows = Vec::new();
        let mapped = stmt.query_map([], |row| {
            let mut obj = Map::new();
            for (i, col) in cols.iter().enumerate() {
                let v: SqlValue = row.get(i)?;
                obj.insert(col.clone(), sql_to_json(v));
            }
            Ok(obj)
        });

        if let Ok(iter) = mapped {
            for r in iter.flatten() {
                if include_secrets {
                    if table == "credentials" {
                        if let Some(kref) = r.get("keychain_ref").and_then(|v| v.as_str()) {
                            secret_keys.push(kref.to_string());
                        }
                    } else if table == "servers" {
                        if let Some(sid) = r.get("id").and_then(|v| v.as_str()) {
                            secret_keys.push(format!("sudo_pw_{}", sid));
                            secret_keys.push(format!("gh_pat_{}", sid));
                        }
                    } else if table == "cloudflare_accounts" {
                        if let Some(cid) = r.get("id").and_then(|v| v.as_str()) {
                            secret_keys.push(format!("cf_token_{}", cid));
                        }
                    } else if table == "cloud_storage_configs" {
                        if let Some(cid) = r.get("id").and_then(|v| v.as_str()) {
                            secret_keys.push(format!("cloud_cfg_{}", cid));
                        }
                    } else if table == "backup_schedules" {
                        if let Some(bid) = r.get("id").and_then(|v| v.as_str()) {
                            secret_keys.push(format!("bkp_db_{}", bid));
                        }
                    }
                }
                table_rows.push(r);
            }
        }
        tables.insert(table.to_string(), table_rows);
    }

    let mut secrets = HashMap::new();
    if include_secrets {
        for kref in secret_keys {
            if let Ok(val) = read_secret(&kref) {
                if !val.is_empty() {
                    secrets.insert(kref, val);
                }
            }
        }
    }

    Ok(SyncPayload {
        version: 1,
        exported_at: chrono::Utc::now().to_rfc3339(),
        tables,
        secrets,
    })
}

fn merge_payload_into_db(conn: &Connection, payload: &SyncPayload) -> CommandResult<SyncMergeSummary> {
    let mut servers_merged = 0usize;
    let mut backup_schedules_merged = 0usize;
    let mut applications_merged = 0usize;
    let mut total_rows_merged = 0usize;

    // Temporarily disable FK checks during ordered merge to handle cross-references cleanly
    let _ = conn.execute_batch("PRAGMA foreign_keys = OFF;");

    for &table in SYNC_TABLES {
        let Some(rows) = payload.tables.get(table) else {
            continue;
        };
        let local_cols = table_columns(conn, table);
        if local_cols.is_empty() {
            continue;
        }

        for row_map in rows {
            let valid_cols: Vec<&String> = local_cols
                .iter()
                .filter(|c| row_map.contains_key(*c))
                .collect();
            if valid_cols.is_empty() {
                continue;
            }

            let cols_sql = valid_cols.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ");
            let placeholders = (1..=valid_cols.len())
                .map(|i| format!("?{}", i))
                .collect::<Vec<_>>()
                .join(", ");

            // Non-destructive merge: INSERT OR IGNORE preserves existing local rows while adding
            // any servers, backup schedules, apps, groups, or configs from other devices!
            let sql = format!(
                "INSERT OR IGNORE INTO {} ({}) VALUES ({})",
                table, cols_sql, placeholders
            );

            let params: Vec<SqlValue> = valid_cols
                .iter()
                .map(|c| json_to_sql(&row_map[*c]))
                .collect();

            if let Ok(changed) = conn.execute(&sql, rusqlite::params_from_iter(params.iter())) {
                if changed > 0 {
                    total_rows_merged += changed;
                    match table {
                        "servers" => servers_merged += changed,
                        "backup_schedules" => backup_schedules_merged += changed,
                        "applications" => applications_merged += changed,
                        _ => {}
                    }
                }
            }
        }
    }

    let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");

    let mut secrets_restored = 0usize;
    for (kref, val) in &payload.secrets {
        if !val.is_empty() {
            // Only write if missing locally so we don't clobber existing local secrets
            let already_exists = read_secret(kref).map(|v| !v.is_empty()).unwrap_or(false);
            if !already_exists && store_secret(kref, val).is_ok() {
                secrets_restored += 1;
            }
        }
    }

    Ok(SyncMergeSummary {
        servers_merged,
        backup_schedules_merged,
        applications_merged,
        secrets_restored,
        total_rows_merged,
        gist_id: None,
        message: format!(
            "Merged {} new servers, {} backup schedules, {} apps & restored {} Keychain secrets.",
            servers_merged, backup_schedules_merged, applications_merged, secrets_restored
        ),
    })
}

async fn github_api_request(
    method: &str,
    path: &str,
    token: &str,
    body: Option<&Value>,
) -> CommandResult<Value> {
    let url = format!("https://api.github.com{}", path);
    let curl_bin = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = tokio::process::Command::new(curl_bin);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }

    let mut body_file_guard: Option<tempfile::NamedTempFile> = None;
    cmd.args([
        "-sS",
        "--max-time",
        "25",
        "-X",
        method,
        "-H",
        "Accept: application/vnd.github+json",
        "-H",
        "User-Agent: Server-Command-Center",
        "-H",
        "Content-Type: application/json",
        "-K",
        "-",
    ]);

    if let Some(json_val) = body {
        let serialized = serde_json::to_string(json_val)
            .map_err(|e| CommandError::Internal(format!("JSON serialize error: {}", e)))?;
        let mut tmp = tempfile::NamedTempFile::new()
            .map_err(|e| CommandError::Internal(format!("Temp file error: {}", e)))?;
        std::io::Write::write_all(&mut tmp, serialized.as_bytes())
            .map_err(|e| CommandError::Internal(format!("Temp write error: {}", e)))?;
        cmd.arg("--data-binary");
        cmd.arg(format!("@{}", tmp.path().display()));
        body_file_guard = Some(tmp);
    }

    cmd.arg(&url);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| CommandError::Internal(format!("Failed to run curl for GitHub API: {}", e)))?;

    if let Some(mut stdin) = child.stdin.take() {
        let mut cfg = format!("header = \"Authorization: Bearer {}\"\n", token.trim());
        let _ = stdin.write_all(cfg.as_bytes()).await;
        cfg.zeroize();
        let _ = stdin.shutdown().await;
    }

    let output = timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .map_err(|_| CommandError::Internal("GitHub Gist API request timed out".into()))?
        .map_err(|e| CommandError::Internal(format!("GitHub API error: {}", e)))?;

    drop(body_file_guard);

    if !output.status.success() {
        return Err(CommandError::Internal(format!(
            "GitHub API call failed: {}",
            redact_secrets(&String::from_utf8_lossy(&output.stderr))
        )));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| CommandError::Internal(format!("Invalid GitHub JSON response: {}", e)))?;

    if let Some(msg) = parsed.get("message").and_then(|v| v.as_str()) {
        if parsed.get("id").is_none() && !parsed.is_array() {
            return Err(CommandError::Internal(format!("GitHub API error: {}", msg)));
        }
    }

    Ok(parsed)
}

#[tauri::command]
pub async fn get_sync_status(state: tauri::State<'_, AppState>) -> CommandResult<SyncConfigStatus> {
    let has_github_token = read_secret(SYNC_GH_PAT_KEYCHAIN_REF)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);

    let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
    let local_servers: usize = conn
        .query_row("SELECT COUNT(*) FROM servers", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0) as usize;
    let local_backup_schedules: usize = conn
        .query_row("SELECT COUNT(*) FROM backup_schedules", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0) as usize;
    let local_applications: usize = conn
        .query_row("SELECT COUNT(*) FROM applications", [], |r| r.get::<_, i64>(0))
        .unwrap_or(0) as usize;

    Ok(SyncConfigStatus {
        has_github_token,
        local_servers,
        local_backup_schedules,
        local_applications,
    })
}

#[tauri::command]
pub async fn save_sync_github_token(mut github_token: String) -> CommandResult<String> {
    let clean = github_token.trim().to_string();
    github_token.zeroize();
    if clean.is_empty() {
        return Err(CommandError::InvalidInput("GitHub PAT cannot be empty".into()));
    }
    store_secret(SYNC_GH_PAT_KEYCHAIN_REF, &clean)
        .map_err(|e| CommandError::Internal(format!("Failed to save token in Keychain: {}", e)))?;
    Ok("Saved GitHub Sync PAT securely in OS Keychain".into())
}

#[tauri::command]
pub async fn export_encrypted_sync_bundle(
    state: tauri::State<'_, AppState>,
    mut passphrase: String,
    include_secrets: bool,
) -> CommandResult<String> {
    let payload = {
        let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
        collect_local_payload(&conn, include_secrets)?
    };
    let res = encrypt_payload(&payload, &passphrase);
    passphrase.zeroize();
    res
}

#[tauri::command]
pub async fn import_encrypted_sync_bundle(
    state: tauri::State<'_, AppState>,
    bundle_json: String,
    mut passphrase: String,
) -> CommandResult<SyncMergeSummary> {
    let started = Instant::now();
    let payload_res = decrypt_payload(&bundle_json, &passphrase);
    passphrase.zeroize();
    let payload = payload_res?;

    let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
    let summary = merge_payload_into_db(&conn, &payload)?;

    log_activity(
        &conn,
        ActivityEntry {
            server_id: None,
            action: "DEVICE_SYNC_IMPORT".into(),
            target: Some("encrypted_bundle".into()),
            status: "success".into(),
            detail: Some(summary.message.clone()),
            duration_ms: Some(started.elapsed().as_millis() as i64),
        },
    );

    Ok(summary)
}

async fn find_existing_sync_gist_id(token: &str) -> CommandResult<Option<String>> {
    let list = github_api_request("GET", "/gists?per_page=50", token, None).await?;
    if let Some(arr) = list.as_array() {
        for item in arr {
            if let Some(files) = item.get("files").and_then(|f| f.as_object()) {
                if files.contains_key(SYNC_GIST_FILENAME) {
                    if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                        return Ok(Some(id.to_string()));
                    }
                }
            }
        }
    }
    Ok(None)
}

#[tauri::command]
pub async fn sync_with_github_gist(
    state: tauri::State<'_, AppState>,
    mut passphrase: String,
    gist_id: Option<String>,
    include_secrets: bool,
) -> CommandResult<SyncMergeSummary> {
    let started = Instant::now();
    if passphrase.len() < 8 {
        passphrase.zeroize();
        return Err(CommandError::InvalidInput(
            "Sync passphrase must be at least 8 characters".into(),
        ));
    }

    let mut token = read_secret(SYNC_GH_PAT_KEYCHAIN_REF).map_err(|_| {
        CommandError::InvalidInput(
            "Save a GitHub PAT (with 'gist' scope) first to enable 1-click Cloud Sync".into(),
        )
    })?;

    // 1. Locate existing secret sync Gist (by provided ID or auto-discover)
    let resolved_gist_id = match gist_id.as_deref().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        Some(id) => Some(id.to_string()),
        None => find_existing_sync_gist_id(&token).await?,
    };

    // 2. If Gist exists, pull & merge remote state into local DB first (true 2-way merge!)
    let mut merge_summary = SyncMergeSummary {
        servers_merged: 0,
        backup_schedules_merged: 0,
        applications_merged: 0,
        secrets_restored: 0,
        total_rows_merged: 0,
        gist_id: resolved_gist_id.clone(),
        message: String::new(),
    };

    if let Some(ref gid) = resolved_gist_id {
        let gist_val = github_api_request("GET", &format!("/gists/{}", gid), &token, None).await?;
        if let Some(content) = gist_val
            .get("files")
            .and_then(|f| f.get(SYNC_GIST_FILENAME))
            .and_then(|f| f.get("content"))
            .and_then(|c| c.as_str())
        {
            if !content.trim().is_empty() {
                let remote_payload = decrypt_payload(content, &passphrase)?;
                let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
                merge_summary = merge_payload_into_db(&conn, &remote_payload)?;
            }
        }
    }

    // 3. Re-export combined local+remote state, encrypt with AES-256-GCM, and push to Secret Gist
    let combined_payload = {
        let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
        collect_local_payload(&conn, include_secrets)?
    };
    let encrypted_json = encrypt_payload(&combined_payload, &passphrase)?;
    passphrase.zeroize();

    let body = json!({
        "description": "Server Command Center — End-to-End Encrypted Multi-Device Sync (AES-256-GCM)",
        "public": false,
        "files": {
            SYNC_GIST_FILENAME: {
                "content": encrypted_json
            }
        }
    });

    let pushed = if let Some(ref gid) = resolved_gist_id {
        github_api_request("PATCH", &format!("/gists/{}", gid), &token, Some(&body)).await
    } else {
        github_api_request("POST", "/gists", &token, Some(&body)).await
    };
    token.zeroize();

    let pushed_val = pushed?;
    let final_gist_id = pushed_val
        .get("id")
        .and_then(|v| v.as_str())
        .map(String::from)
        .or(resolved_gist_id);

    merge_summary.gist_id = final_gist_id.clone();
    merge_summary.message = format!(
        "2-Way Cloud Sync complete! Pulled {} servers, {} backup crons, {} apps ({} secrets restored) & pushed unified encrypted vault.",
        merge_summary.servers_merged,
        merge_summary.backup_schedules_merged,
        merge_summary.applications_merged,
        merge_summary.secrets_restored
    );

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: None,
                action: "DEVICE_SYNC_GIST".into(),
                target: final_gist_id,
                status: "success".into(),
                detail: Some(merge_summary.message.clone()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    Ok(merge_summary)
}
