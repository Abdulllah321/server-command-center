use crate::AppState;
use crate::db::{log_activity, ActivityEntry};
use crate::error::{CommandError, CommandResult};
use crate::secrets::keychain::{delete_secret, read_secret, store_secret};
use crate::secrets::redact::redact_secrets;
use base64::Engine as _;
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Instant;
use tokio::io::AsyncWriteExt;
use tokio::time::{timeout, Duration};
use zeroize::Zeroize;

const CF_API_BASE: &str = "https://api.cloudflare.com/client/v4";

fn cf_keychain_ref(account_id: &str) -> String {
    format!("cf_token_{}", account_id.trim())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareAccount {
    pub id: String,
    pub label: String,
    pub cf_account_id: Option<String>,
    pub email: Option<String>,
    pub has_token: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveCloudflareAccountOptions {
    pub id: Option<String>,
    pub label: String,
    pub api_token: String,
    pub cf_account_id: Option<String>,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareZone {
    pub id: String,
    pub name: String,
    pub status: String,
    pub paused: bool,
    pub plan_name: String,
    pub name_servers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareDnsRecord {
    pub id: String,
    pub record_type: String,
    pub name: String,
    pub content: String,
    pub proxied: bool,
    pub proxiable: bool,
    pub ttl: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareWafRule {
    pub id: String,
    pub ruleset_id: String,
    pub description: String,
    pub expression: String,
    pub action: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareZoneOverview {
    pub zone_id: String,
    pub dns_records: Vec<CloudflareDnsRecord>,
    pub settings: Value,
    pub waf_ruleset_id: Option<String>,
    pub waf_rules: Vec<CloudflareWafRule>,
    pub waf_error: Option<String>,
}

pub(crate) fn load_cf_token(account_id: &str) -> CommandResult<String> {
    let clean = account_id.trim();
    if clean.is_empty() {
        return Err(CommandError::Validation("Cloudflare account ID is required".into()));
    }
    let token = read_secret(&cf_keychain_ref(clean))
        .map_err(|e| CommandError::Internal(format!("Cloudflare token missing in OS Keychain: {}", e)))?;
    if token.trim().is_empty() {
        return Err(CommandError::Validation("Stored Cloudflare API token is empty".into()));
    }
    Ok(token)
}

pub(crate) async fn cf_api_request(
    method: &str,
    path: &str,
    token: &str,
    body: Option<&Value>,
) -> CommandResult<Value> {
    let url = if path.starts_with("http") {
        path.to_string()
    } else {
        format!("{}{}", CF_API_BASE, path)
    };

    let curl_bin = if cfg!(windows) { "curl.exe" } else { "curl" };
    let mut cmd = tokio::process::Command::new(curl_bin);
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }

    // Keep Bearer token out of argv by passing header via stdin (`-K -`)
    let mut body_file_guard: Option<tempfile::NamedTempFile> = None;
    cmd.args([
        "-sS",
        "--max-time",
        "25",
        "-X",
        method,
        "-H",
        "Content-Type: application/json",
        "-K",
        "-",
    ]);

    if let Some(json_val) = body {
        let serialized = serde_json::to_string(json_val)
            .map_err(|e| CommandError::Internal(format!("Failed to serialize request body: {}", e)))?;
        let mut tmp = tempfile::NamedTempFile::new()
            .map_err(|e| CommandError::Internal(format!("Failed to create temp payload file: {}", e)))?;
        std::io::Write::write_all(&mut tmp, serialized.as_bytes())
            .map_err(|e| CommandError::Internal(format!("Failed to write temp payload: {}", e)))?;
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
        .map_err(|e| CommandError::Internal(format!("Failed to invoke curl for Cloudflare API: {}", e)))?;

    if let Some(mut stdin) = child.stdin.take() {
        let mut cfg = format!("header = \"Authorization: Bearer {}\"\n", token.trim());
        let write_res = stdin.write_all(cfg.as_bytes()).await;
        cfg.zeroize();
        write_res.map_err(|e| CommandError::Internal(format!("Failed to pass auth header: {}", e)))?;
        let _ = stdin.shutdown().await;
    }

    let output = timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .map_err(|_| CommandError::Internal("Cloudflare API request timed out".into()))?
        .map_err(|e| CommandError::Internal(format!("Cloudflare API process error: {}", e)))?;

    drop(body_file_guard);

    if !output.status.success() {
        let stderr = redact_secrets(&String::from_utf8_lossy(&output.stderr));
        return Err(CommandError::Internal(format!("Cloudflare HTTP call failed: {}", stderr)));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| CommandError::Internal(format!("Invalid Cloudflare JSON response: {}", e)))?;

    let success = parsed.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
    if !success {
        let err_msg = parsed
            .get("errors")
            .and_then(|e| e.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| item.get("message").and_then(|m| m.as_str()))
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Cloudflare API returned success=false".to_string());
        return Err(CommandError::Internal(redact_secrets(&err_msg)));
    }

    Ok(parsed)
}

#[tauri::command]
pub async fn list_cloudflare_accounts(
    state: tauri::State<'_, AppState>,
) -> CommandResult<Vec<CloudflareAccount>> {
    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    let mut stmt = conn.prepare(
        "SELECT id, label, cf_account_id, email, created_at, updated_at
         FROM cloudflare_accounts
         ORDER BY created_at DESC",
    )?;

    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let has_token = read_secret(&cf_keychain_ref(&id))
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            Ok(CloudflareAccount {
                id,
                label: row.get(1)?,
                cf_account_id: row.get(2)?,
                email: row.get(3)?,
                has_token,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

#[tauri::command]
pub async fn save_cloudflare_account(
    state: tauri::State<'_, AppState>,
    mut options: SaveCloudflareAccountOptions,
) -> CommandResult<CloudflareAccount> {
    let label = options.label.trim().to_string();
    if label.is_empty() {
        options.api_token.zeroize();
        return Err(CommandError::Validation("Account label is required".into()));
    }

    let token_clean = options.api_token.trim().to_string();
    if token_clean.is_empty() {
        options.api_token.zeroize();
        return Err(CommandError::Validation("Cloudflare API Token is required".into()));
    }

    // Verify token against Cloudflare API before saving
    let verify_res = cf_api_request("GET", "/zones?per_page=1", &token_clean, None).await;
    if let Err(e) = verify_res {
        options.api_token.zeroize();
        return Err(CommandError::Validation(format!(
            "Cloudflare API Token verification failed: {}",
            e
        )));
    }

    let id = options
        .id
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let store_res = store_secret(&cf_keychain_ref(&id), &token_clean);
    options.api_token.zeroize();
    store_res.map_err(|e| CommandError::Internal(format!("Failed to store token in OS Keychain: {}", e)))?;

    let now = chrono::Utc::now().to_rfc3339();
    let cf_acc_id = options.cf_account_id.as_deref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let email = options.email.as_deref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    {
        let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
        conn.execute(
            "INSERT INTO cloudflare_accounts (id, label, cf_account_id, email, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET
                label = excluded.label,
                cf_account_id = excluded.cf_account_id,
                email = excluded.email,
                updated_at = excluded.updated_at",
            rusqlite::params![id, label, cf_acc_id, email, now],
        )?;
    }

    Ok(CloudflareAccount {
        id,
        label,
        cf_account_id: cf_acc_id,
        email,
        has_token: true,
        created_at: now.clone(),
        updated_at: now,
    })
}

#[tauri::command]
pub async fn delete_cloudflare_account(
    state: tauri::State<'_, AppState>,
    account_id: String,
) -> CommandResult<()> {
    let clean = account_id.trim().to_string();
    if clean.is_empty() {
        return Err(CommandError::Validation("Account ID is required".into()));
    }
    let _ = delete_secret(&cf_keychain_ref(&clean));
    let conn = state.db.lock().map_err(|e| CommandError::Database(e.to_string()))?;
    conn.execute("DELETE FROM cloudflare_accounts WHERE id = ?1", rusqlite::params![clean])?;
    Ok(())
}

#[tauri::command]
pub async fn list_cloudflare_zones(account_id: String) -> CommandResult<Vec<CloudflareZone>> {
    let mut token = load_cf_token(&account_id)?;
    let res = cf_api_request("GET", "/zones?per_page=50", &token, None).await;
    token.zeroize();
    let data = res?;

    let zones = data
        .get("result")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|z| {
                    let id = z.get("id")?.as_str()?.to_string();
                    let name = z.get("name")?.as_str()?.to_string();
                    let status = z.get("status").and_then(|s| s.as_str()).unwrap_or("unknown").to_string();
                    let paused = z.get("paused").and_then(|p| p.as_bool()).unwrap_or(false);
                    let plan_name = z
                        .get("plan")
                        .and_then(|p| p.get("name"))
                        .and_then(|n| n.as_str())
                        .unwrap_or("Free")
                        .to_string();
                    let name_servers = z
                        .get("name_servers")
                        .and_then(|ns| ns.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                        .unwrap_or_default();
                    Some(CloudflareZone {
                        id,
                        name,
                        status,
                        paused,
                        plan_name,
                        name_servers,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(zones)
}

#[tauri::command]
pub async fn get_cloudflare_zone_overview(
    account_id: String,
    zone_id: String,
) -> CommandResult<CloudflareZoneOverview> {
    let clean_zone = zone_id.trim();
    if clean_zone.is_empty() {
        return Err(CommandError::Validation("Zone ID is required".into()));
    }
    let mut token = load_cf_token(&account_id)?;

    let dns_path = format!("/zones/{}/dns_records?per_page=100", clean_zone);
    let settings_path = format!("/zones/{}/settings", clean_zone);
    let waf_path = format!(
        "/zones/{}/rulesets/phases/http_request_firewall_custom/entrypoint",
        clean_zone
    );

    let (dns_res, settings_res, waf_res) = tokio::join!(
        cf_api_request("GET", &dns_path, &token, None),
        cf_api_request("GET", &settings_path, &token, None),
        cf_api_request("GET", &waf_path, &token, None),
    );
    token.zeroize();

    let dns_data = dns_res?;
    let dns_records: Vec<CloudflareDnsRecord> = dns_data
        .get("result")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|r| {
                    Some(CloudflareDnsRecord {
                        id: r.get("id")?.as_str()?.to_string(),
                        record_type: r.get("type")?.as_str()?.to_string(),
                        name: r.get("name")?.as_str()?.to_string(),
                        content: r.get("content")?.as_str()?.to_string(),
                        proxied: r.get("proxied").and_then(|p| p.as_bool()).unwrap_or(false),
                        proxiable: r.get("proxiable").and_then(|p| p.as_bool()).unwrap_or(false),
                        ttl: r.get("ttl").and_then(|t| t.as_i64()).unwrap_or(1),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let settings_data = settings_res?;
    let mut settings_map = serde_json::Map::new();
    if let Some(arr) = settings_data.get("result").and_then(|v| v.as_array()) {
        for item in arr {
            if let (Some(k), Some(val)) = (
                item.get("id").and_then(|s| s.as_str()),
                item.get("value"),
            ) {
                settings_map.insert(k.to_string(), val.clone());
            }
        }
    }

    let mut waf_ruleset_id: Option<String> = None;
    let mut waf_rules: Vec<CloudflareWafRule> = Vec::new();
    let mut waf_error: Option<String> = None;

    match waf_res {
        Ok(waf_val) => {
            if let Some(res) = waf_val.get("result") {
                waf_ruleset_id = res.get("id").and_then(|s| s.as_str()).map(String::from);
                let rs_id = waf_ruleset_id.clone().unwrap_or_default();
                if let Some(rules) = res.get("rules").and_then(|r| r.as_array()) {
                    for rule in rules {
                        if let (Some(id), Some(expr), Some(action)) = (
                            rule.get("id").and_then(|s| s.as_str()),
                            rule.get("expression").and_then(|s| s.as_str()),
                            rule.get("action").and_then(|s| s.as_str()),
                        ) {
                            waf_rules.push(CloudflareWafRule {
                                id: id.to_string(),
                                ruleset_id: rs_id.clone(),
                                description: rule
                                    .get("description")
                                    .and_then(|d| d.as_str())
                                    .unwrap_or("Custom WAF Rule")
                                    .to_string(),
                                expression: expr.to_string(),
                                action: action.to_string(),
                                enabled: rule.get("enabled").and_then(|e| e.as_bool()).unwrap_or(true),
                            });
                        }
                    }
                }
            }
        }
        Err(e) => {
            let msg = e.to_string();
            // 404 / entrypoint not created yet simply means 0 custom WAF rules so far
            if !msg.to_lowercase().contains("not found") && !msg.contains("10003") {
                waf_error = Some(msg);
            }
        }
    }

    Ok(CloudflareZoneOverview {
        zone_id: clean_zone.to_string(),
        dns_records,
        settings: Value::Object(settings_map),
        waf_ruleset_id,
        waf_rules,
        waf_error,
    })
}

#[tauri::command]
pub async fn update_cloudflare_zone_setting(
    account_id: String,
    zone_id: String,
    setting_id: String,
    value: Value,
) -> CommandResult<Value> {
    let clean_zone = zone_id.trim();
    let clean_setting = setting_id.trim();
    if clean_zone.is_empty() || clean_setting.is_empty() {
        return Err(CommandError::Validation("Zone ID and setting ID are required".into()));
    }
    let mut token = load_cf_token(&account_id)?;
    let path = format!("/zones/{}/settings/{}", clean_zone, clean_setting);
    let body = json!({ "value": value });
    let res = cf_api_request("PATCH", &path, &token, Some(&body)).await;
    token.zeroize();
    res
}

#[tauri::command]
pub async fn toggle_cloudflare_dns_proxy(
    account_id: String,
    zone_id: String,
    record_id: String,
    proxied: bool,
) -> CommandResult<()> {
    let mut token = load_cf_token(&account_id)?;
    let path = format!("/zones/{}/dns_records/{}", zone_id.trim(), record_id.trim());
    let body = json!({ "proxied": proxied });
    let res = cf_api_request("PATCH", &path, &token, Some(&body)).await;
    token.zeroize();
    res?;
    Ok(())
}

#[tauri::command]
pub async fn upsert_cloudflare_dns_record(
    account_id: String,
    zone_id: String,
    record_type: String,
    name: String,
    content: String,
    proxied: bool,
) -> CommandResult<()> {
    let clean_name = name.trim();
    let clean_content = content.trim();
    if clean_name.is_empty() || clean_content.is_empty() {
        return Err(CommandError::Validation("DNS record name and target IP/host are required".into()));
    }
    let mut token = load_cf_token(&account_id)?;
    let path = format!("/zones/{}/dns_records", zone_id.trim());
    let body = json!({
        "type": record_type.trim().to_uppercase(),
        "name": clean_name,
        "content": clean_content,
        "proxied": proxied,
        "ttl": 1
    });
    let res = cf_api_request("POST", &path, &token, Some(&body)).await;
    token.zeroize();
    res?;
    Ok(())
}

#[tauri::command]
pub async fn purge_cloudflare_cache(
    account_id: String,
    zone_id: String,
    purge_everything: bool,
    files: Option<Vec<String>>,
) -> CommandResult<()> {
    let mut token = load_cf_token(&account_id)?;
    let path = format!("/zones/{}/purge_cache", zone_id.trim());
    let body = if purge_everything {
        json!({ "purge_everything": true })
    } else {
        let list = files.unwrap_or_default();
        if list.is_empty() {
            token.zeroize();
            return Err(CommandError::Validation("Provide at least one URL or choose Purge Everything".into()));
        }
        json!({ "files": list })
    };
    let res = cf_api_request("POST", &path, &token, Some(&body)).await;
    token.zeroize();
    res?;
    Ok(())
}

#[tauri::command]
pub async fn apply_cloudflare_preset(
    account_id: String,
    zone_id: String,
    preset: String,
) -> CommandResult<String> {
    let clean_zone = zone_id.trim();
    let mut token = load_cf_token(&account_id)?;

    let items: Vec<Value> = match preset.as_str() {
        "recommended_free" => vec![
            json!({ "id": "ssl", "value": "full" }),
            json!({ "id": "always_use_https", "value": "on" }),
            json!({ "id": "automatic_https_rewrites", "value": "on" }),
            json!({ "id": "tls_1_3", "value": "on" }),
            json!({ "id": "min_tls_version", "value": "1.2" }),
            json!({ "id": "security_level", "value": "medium" }),
            json!({ "id": "browser_check", "value": "on" }),
            json!({ "id": "cache_level", "value": "aggressive" }),
            json!({ "id": "brotli", "value": "on" }),
        ],
        "under_attack" => vec![
            json!({ "id": "security_level", "value": "under_attack" }),
            json!({ "id": "browser_check", "value": "on" }),
            json!({ "id": "challenge_ttl", "value": 1800 }),
        ],
        "normal_ddos" => vec![
            json!({ "id": "security_level", "value": "medium" }),
        ],
        "dev_bypass" => vec![
            json!({ "id": "development_mode", "value": "on" }),
        ],
        _ => {
            token.zeroize();
            return Err(CommandError::Validation(format!("Unknown Cloudflare preset: {}", preset)));
        }
    };

    let path = format!("/zones/{}/settings", clean_zone);
    let body = json!({ "items": items });
    let res = cf_api_request("PATCH", &path, &token, Some(&body)).await;
    token.zeroize();
    res?;
    Ok(format!("Applied preset '{}'", preset))
}

#[tauri::command]
pub async fn deploy_cloudflare_waf_preset(
    account_id: String,
    zone_id: String,
    preset: String,
    countries: Option<Vec<String>>,
) -> CommandResult<String> {
    let clean_zone = zone_id.trim();
    let (description, action, expression) = match preset.as_str() {
        "sqli_xss_traversal" => (
            "SCC Shield: Block SQLi, XSS & Path Traversal",
            "block",
            "(http.request.uri.query contains \"union select\" or http.request.uri.query contains \"<script\" or http.request.uri.path contains \"../\" or http.request.uri.query contains \"/etc/passwd\")".to_string(),
        ),
        "bad_bots_scanners" => (
            "SCC Shield: Block .env / .git / wp-login Scanners",
            "block",
            "(http.request.uri.path contains \"/.env\" or http.request.uri.path contains \"/.git\" or http.request.uri.path contains \"wp-login.php\" or http.request.uri.path contains \"xmlrpc.php\" or http.request.uri.path contains \"phpmyadmin\")".to_string(),
        ),
        "api_auth_challenge" => (
            "SCC Shield: Managed Challenge on Auth/Admin Endpoints",
            "managed_challenge",
            "(starts_with(http.request.uri.path, \"/admin\") or starts_with(http.request.uri.path, \"/api/auth\"))".to_string(),
        ),
        "challenge_countries" => {
            let codes: Vec<String> = countries
                .unwrap_or_default()
                .into_iter()
                .map(|c| c.trim().to_uppercase())
                .filter(|c| c.len() == 2 && c.chars().all(|ch| ch.is_ascii_alphabetic()))
                .collect();
            if codes.is_empty() {
                return Err(CommandError::Validation(
                    "Provide at least one 2-letter ISO country code (e.g. RU, CN)".into(),
                ));
            }
            let quoted = codes.iter().map(|c| format!("\"{}\"", c)).collect::<Vec<_>>().join(" ");
            (
                "SCC Shield: Country Managed Challenge",
                "managed_challenge",
                format!("(ip.geoip.country in {{{}}})", quoted),
            )
        }
        _ => {
            return Err(CommandError::Validation(format!("Unknown WAF preset: {}", preset)));
        }
    };

    let mut token = load_cf_token(&account_id)?;
    let entrypoint_path = format!(
        "/zones/{}/rulesets/phases/http_request_firewall_custom/entrypoint",
        clean_zone
    );

    let existing = cf_api_request("GET", &entrypoint_path, &token, None).await;
    let body = json!({
        "description": description,
        "expression": expression,
        "action": action,
        "enabled": true
    });

    match existing {
        Ok(val) => {
            let ruleset_id = val
                .get("result")
                .and_then(|r| r.get("id"))
                .and_then(|s| s.as_str())
                .ok_or_else(|| CommandError::Internal("Missing custom WAF ruleset ID".into()))?;
            let add_path = format!("/zones/{}/rulesets/{}/rules", clean_zone, ruleset_id);
            let res = cf_api_request("POST", &add_path, &token, Some(&body)).await;
            token.zeroize();
            res?;
        }
        Err(_) => {
            // Create entrypoint ruleset if zone doesn't have one yet
            let create_body = json!({
                "name": "SCC Custom WAF Ruleset",
                "kind": "zone",
                "phase": "http_request_firewall_custom",
                "rules": [body]
            });
            let create_path = format!("/zones/{}/rulesets", clean_zone);
            let res = cf_api_request("POST", &create_path, &token, Some(&create_body)).await;
            token.zeroize();
            res?;
        }
    }

    Ok(format!("Deployed WAF rule: {}", description))
}

#[tauri::command]
pub async fn delete_cloudflare_waf_rule(
    account_id: String,
    zone_id: String,
    ruleset_id: String,
    rule_id: String,
) -> CommandResult<()> {
    let mut token = load_cf_token(&account_id)?;
    let path = format!(
        "/zones/{}/rulesets/{}/rules/{}",
        zone_id.trim(),
        ruleset_id.trim(),
        rule_id.trim()
    );
    let res = cf_api_request("DELETE", &path, &token, None).await;
    token.zeroize();
    res?;
    Ok(())
}

#[tauri::command]
pub async fn sync_nginx_cloudflare_real_ip(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<String> {
    let start_time = Instant::now();
    let session_arc = state
        .session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    // Official Cloudflare IPv4 & IPv6 edge ranges so Nginx logs real visitor IPs
    let conf = r#"# Managed by Server Command Center - Cloudflare Real Visitor IP
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
set_real_ip_from 103.22.200.0/22;
set_real_ip_from 103.31.4.0/22;
set_real_ip_from 141.101.64.0/18;
set_real_ip_from 108.162.192.0/18;
set_real_ip_from 190.93.240.0/20;
set_real_ip_from 188.114.96.0/20;
set_real_ip_from 197.234.240.0/22;
set_real_ip_from 198.41.128.0/17;
set_real_ip_from 162.158.0.0/15;
set_real_ip_from 104.16.0.0/13;
set_real_ip_from 104.24.0.0/14;
set_real_ip_from 172.64.0.0/13;
set_real_ip_from 131.0.72.0/22;
set_real_ip_from 2400:cb00::/32;
set_real_ip_from 2606:4700::/32;
set_real_ip_from 2803:f800::/32;
set_real_ip_from 2405:b500::/32;
set_real_ip_from 2405:8100::/32;
set_real_ip_from 2a06:98c0::/29;
set_real_ip_from 2c0f:f248::/32;
real_ip_header CF-Connecting-IP;
"#;

    let b64 = base64::engine::general_purpose::STANDARD.encode(conf.as_bytes());
    let script = format!(
        r#"
TMP="/tmp/scc_cf_real_ip_$$.conf"
echo "{}" | base64 -d > "$TMP"
sudo cp "$TMP" /etc/nginx/conf.d/cloudflare-real-ip.conf
rm -f "$TMP"
if sudo nginx -t 2>&1; then
  sudo systemctl reload nginx 2>&1 || sudo nginx -s reload 2>&1
  echo "CF_REAL_IP_OK"
else
  sudo rm -f /etc/nginx/conf.d/cloudflare-real-ip.conf
  exit 1
fi
"#,
        b64
    );

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("SSH channel error: {}", e)))?;
    channel
        .exec(true, script)
        .await
        .map_err(|e| CommandError::Internal(format!("SSH exec error: {}", e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;

    let read_res = timeout(Duration::from_secs(20), async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExtendedData { data, .. } => stderr.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                _ => {}
            }
        }
    })
    .await;

    let res = match read_res {
        Err(_) => Err(CommandError::Internal("Timed out syncing Cloudflare Real-IP config".into())),
        Ok(_) if exit_code.unwrap_or(1) != 0 => Err(CommandError::Internal(format!(
            "Nginx Real-IP sync failed: {} {}",
            stdout.trim(),
            stderr.trim()
        ))),
        Ok(_) => Ok("Synced /etc/nginx/conf.d/cloudflare-real-ip.conf and reloaded Nginx".to_string()),
    };

    {
        if let Ok(conn) = state.db.lock() {
            log_activity(
                &conn,
                ActivityEntry {
                    server_id: Some(server_id),
                    action: "SYNC_CLOUDFLARE_REAL_IP".into(),
                    target: Some("/etc/nginx/conf.d/cloudflare-real-ip.conf".into()),
                    status: if res.is_ok() { "success".into() } else { "failed".into() },
                    detail: res.as_ref().err().map(|e| e.to_string()),
                    duration_ms: Some(start_time.elapsed().as_millis() as i64),
                },
            );
        }
    }

    res
}
