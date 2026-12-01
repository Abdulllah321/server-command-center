use crate::AppState;
use crate::error::{CommandError, CommandResult};
use crate::models::{Server, ServerPayload, ServerUpdatePayload};
use crate::db::{log_activity, ActivityEntry};
use uuid::Uuid;
use std::time::Instant;

#[tauri::command]
pub async fn list_servers(state: tauri::State<'_, AppState>) -> CommandResult<Vec<Server>> {
    let conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;
    
    // 1. Fetch servers
    let mut stmt = conn.prepare("SELECT id, name, hostname, ssh_port, username, os, provider, environment, description, status, last_checked_at, created_at, updated_at, COALESCE(sudo_mode, 'auto'), COALESCE(has_sudo_password, 0) FROM servers")?;
    
    let mut servers: Vec<Server> = stmt.query_map([], |row| {
        let has_sudo_int: i64 = row.get(14)?;
        Ok(Server {
            id: row.get(0)?,
            name: row.get(1)?,
            hostname: row.get(2)?,
            ssh_port: row.get(3)?,
            username: row.get(4)?,
            os: row.get(5)?,
            provider: row.get(6)?,
            environment: row.get(7)?,
            description: row.get(8)?,
            status: row.get(9)?,
            last_checked_at: row.get(10)?,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
            tags: Some(Vec::new()),
            sudo_mode: row.get(13)?,
            has_sudo_password: has_sudo_int != 0,
        })
    })?.filter_map(Result::ok).collect();

    // 2. Fetch tags in one roundtrip
    let mut tag_stmt = conn.prepare("SELECT server_id, tag FROM server_tags")?;
    let tags_iter = tag_stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    for tag_res in tags_iter {
        if let Ok((server_id, tag)) = tag_res {
            if let Some(server) = servers.iter_mut().find(|s| s.id == server_id) {
                if let Some(tags) = &mut server.tags {
                    tags.push(tag);
                }
            }
        }
    }

    Ok(servers)
}

#[tauri::command]
pub async fn get_server(state: tauri::State<'_, AppState>, id: String) -> CommandResult<Server> {
    if id.is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }

    let conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;
    
    let mut stmt = conn.prepare("SELECT id, name, hostname, ssh_port, username, os, provider, environment, description, status, last_checked_at, created_at, updated_at, COALESCE(sudo_mode, 'auto'), COALESCE(has_sudo_password, 0) FROM servers WHERE id = ?1")?;
    
    let mut server = stmt.query_row([&id], |row| {
        let has_sudo_int: i64 = row.get(14)?;
        Ok(Server {
            id: row.get(0)?,
            name: row.get(1)?,
            hostname: row.get(2)?,
            ssh_port: row.get(3)?,
            username: row.get(4)?,
            os: row.get(5)?,
            provider: row.get(6)?,
            environment: row.get(7)?,
            description: row.get(8)?,
            status: row.get(9)?,
            last_checked_at: row.get(10)?,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
            tags: Some(Vec::new()),
            sudo_mode: row.get(13)?,
            has_sudo_password: has_sudo_int != 0,
        })
    }).map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => CommandError::NotFound(format!("Server {} not found", id)),
        _ => CommandError::Database(e.to_string())
    })?;

    let mut tag_stmt = conn.prepare("SELECT tag FROM server_tags WHERE server_id = ?1")?;
    let tags: Vec<String> = tag_stmt.query_map([&id], |row| row.get(0))?
        .filter_map(Result::ok)
        .collect();

    server.tags = Some(tags);

    Ok(server)
}

#[tauri::command]
pub async fn create_server(state: tauri::State<'_, AppState>, mut server: ServerPayload) -> CommandResult<Server> {
    // 1. Validate
    if server.name.is_empty() {
        return Err(CommandError::Validation("Server name cannot be empty".into()));
    }
    if server.hostname.is_empty() {
        return Err(CommandError::Validation("Hostname cannot be empty".into()));
    }

    let start = Instant::now();
    let id = Uuid::new_v4().to_string();
    let sudo_mode = crate::ssh::sudo::SudoMode::from_str(server.sudo_mode.as_deref().unwrap_or("auto")).as_str().to_string();
    let sudo_pw_opt = server.sudo_password.take().filter(|p| !p.is_empty());
    let mut has_sudo_password = false;

    if let Some(mut sudo_pw) = sudo_pw_opt {
        let store_res = crate::secrets::keychain::store_secret(&crate::ssh::sudo::sudo_keychain_ref(&id), &sudo_pw);
        zeroize::Zeroize::zeroize(&mut sudo_pw);
        store_res?;
        has_sudo_password = true;
    }

    {
        let mut conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;
        let tx = conn.transaction()?;

        let res = (|| -> Result<(), rusqlite::Error> {
            tx.execute(
                "INSERT INTO servers (id, name, hostname, ssh_port, username, os, provider, environment, description, sudo_mode, has_sudo_password, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, datetime('now'), datetime('now'))",
                rusqlite::params![
                    &id,
                    &server.name,
                    &server.hostname,
                    &server.ssh_port,
                    &server.username,
                    &server.os,
                    &server.provider,
                    &server.environment,
                    &server.description,
                    &sudo_mode,
                    if has_sudo_password { 1 } else { 0 },
                ],
            )?;

            for tag in &server.tags {
                tx.execute(
                    "INSERT INTO server_tags (server_id, tag) VALUES (?1, ?2)",
                    rusqlite::params![&id, tag],
                )?;
            }
            
            Ok(())
        })();

        let status = if res.is_ok() { "success" } else { "failed" };
        let detail = res.as_ref().err().map(|e| e.to_string());

        if res.is_ok() {
            tx.commit()?;

            // If the host key was verified during "Test Connection", pin it permanently for this server
            let host_key_addr = format!("{}:{}", server.hostname, server.ssh_port);
            let cached_fp = {
                let trusted = state.session_manager.trusted_host_keys.lock().ok();
                trusted.and_then(|t| t.get(&host_key_addr).cloned())
            };
            if let Some(fp) = cached_fp {
                let _ = conn.execute(
                    "INSERT OR REPLACE INTO known_hosts (server_id, fingerprint, created_at) VALUES (?1, ?2, datetime('now'))",
                    rusqlite::params![&id, fp],
                );
            }
        } else {
            let _ = tx.rollback();
            if has_sudo_password {
                let _ = crate::secrets::keychain::delete_secret(&crate::ssh::sudo::sudo_keychain_ref(&id));
            }
        }
        
        // Audit log
        log_activity(&conn, ActivityEntry {
            server_id: Some(id.clone()),
            action: "create_server".into(),
            target: Some(server.name.clone()),
            status: status.into(),
            detail,
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });

        if status == "failed" {
            return Err(CommandError::Database("Failed to create server".into()));
        }
    }

    get_server(state, id).await
}

#[tauri::command]
pub async fn update_server(state: tauri::State<'_, AppState>, id: String, mut updates: ServerUpdatePayload) -> CommandResult<Server> {
    if id.is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }

    let start = Instant::now();
    let clear_sudo_pw = updates.clear_sudo_password.unwrap_or(false);
    let new_sudo_pw = updates.sudo_password.take().filter(|p| !p.is_empty());
    let mut updated_has_sudo_pw: Option<i64> = None;

    if clear_sudo_pw {
        let _ = crate::secrets::keychain::delete_secret(&crate::ssh::sudo::sudo_keychain_ref(&id));
        updated_has_sudo_pw = Some(0);
    } else if let Some(mut sudo_pw) = new_sudo_pw {
        let store_res = crate::secrets::keychain::store_secret(&crate::ssh::sudo::sudo_keychain_ref(&id), &sudo_pw);
        zeroize::Zeroize::zeroize(&mut sudo_pw);
        store_res?;
        updated_has_sudo_pw = Some(1);
    }

    {
        let mut conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;
        let tx = conn.transaction()?;

        let res = (|| -> Result<(), rusqlite::Error> {
            if let Some(name) = &updates.name {
                tx.execute("UPDATE servers SET name = ?1, updated_at = datetime('now') WHERE id = ?2", [&name, &id])?;
            }
            if let Some(hostname) = &updates.hostname {
                tx.execute("UPDATE servers SET hostname = ?1, updated_at = datetime('now') WHERE id = ?2", [&hostname, &id])?;
            }
            if let Some(ssh_port) = updates.ssh_port {
                tx.execute("UPDATE servers SET ssh_port = ?1, updated_at = datetime('now') WHERE id = ?2", rusqlite::params![ssh_port, &id])?;
            }
            if let Some(username) = &updates.username {
                tx.execute("UPDATE servers SET username = ?1, updated_at = datetime('now') WHERE id = ?2", [&username, &id])?;
            }
            if let Some(os) = &updates.os {
                tx.execute("UPDATE servers SET os = ?1, updated_at = datetime('now') WHERE id = ?2", [&os, &id])?;
            }
            if let Some(provider) = &updates.provider {
                tx.execute("UPDATE servers SET provider = ?1, updated_at = datetime('now') WHERE id = ?2", [&provider, &id])?;
            }
            if let Some(env) = &updates.environment {
                tx.execute("UPDATE servers SET environment = ?1, updated_at = datetime('now') WHERE id = ?2", [&env, &id])?;
            }
            if let Some(desc) = &updates.description {
                tx.execute("UPDATE servers SET description = ?1, updated_at = datetime('now') WHERE id = ?2", [&desc, &id])?;
            }
            if let Some(sudo_mode) = &updates.sudo_mode {
                let normalized_mode = crate::ssh::sudo::SudoMode::from_str(sudo_mode).as_str();
                tx.execute("UPDATE servers SET sudo_mode = ?1, updated_at = datetime('now') WHERE id = ?2", [normalized_mode, &id])?;
            }
            if let Some(has_pw) = updated_has_sudo_pw {
                tx.execute("UPDATE servers SET has_sudo_password = ?1, updated_at = datetime('now') WHERE id = ?2", rusqlite::params![has_pw, &id])?;
            }

            if let Some(tags) = &updates.tags {
                tx.execute("DELETE FROM server_tags WHERE server_id = ?1", [&id])?;
                for tag in tags {
                    tx.execute("INSERT INTO server_tags (server_id, tag) VALUES (?1, ?2)", rusqlite::params![&id, tag])?;
                }
            }
            
            Ok(())
        })();

        let status = if res.is_ok() { "success" } else { "failed" };
        let detail = res.as_ref().err().map(|e| e.to_string());

        if res.is_ok() {
            tx.commit()?;
        } else {
            let _ = tx.rollback();
        }
        
        // Audit log
        log_activity(&conn, ActivityEntry {
            server_id: Some(id.clone()),
            action: "update_server".into(),
            target: None,
            status: status.into(),
            detail,
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });

        if status == "failed" {
            return Err(CommandError::Database("Failed to update server".into()));
        }
    }

    get_server(state, id).await
}

#[tauri::command]
pub async fn delete_server(
    state: tauri::State<'_, AppState>,
    id: String,
    confirmation_token: Option<String>,
) -> CommandResult<()> {
    crate::commands::confirmation::consume_token(confirmation_token.as_deref()).await?;
    if id.is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }
    
    // TODO: Phase 2 - Authorize against confirm_gate

    let start = Instant::now();
    let conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;

    // Clean up OS keychain secrets for this server before deleting DB records
    let _ = crate::secrets::keychain::delete_secret(&crate::ssh::sudo::sudo_keychain_ref(&id));
    if let Ok(mut stmt) = conn.prepare("SELECT auth_method, keychain_ref FROM credentials WHERE server_id = ?1") {
        if let Ok(creds) = stmt.query_map([&id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
            for (auth_method, keychain_ref) in creds.filter_map(Result::ok) {
                if auth_method == "password" || auth_method == "ssh_agent" {
                    let _ = crate::secrets::keychain::delete_secret(&keychain_ref);
                }
            }
        }
    }
    
    let res = conn.execute("DELETE FROM servers WHERE id = ?1", [&id]);
    
    let status = if res.is_ok() { "success" } else { "failed" };
    let detail = res.as_ref().err().map(|e| e.to_string());
    
    // Audit log
    log_activity(&conn, ActivityEntry {
        server_id: Some(id.clone()),
        action: "delete_server".into(),
        target: None,
        status: status.into(),
        detail,
        duration_ms: Some(start.elapsed().as_millis() as i64),
    });

    res?;
    
    Ok(())
}

#[tauri::command]
pub async fn test_server_sudo(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<crate::ssh::sudo::SudoTestResult> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }

    let sudo = crate::ssh::sudo::resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;
    crate::ssh::sudo::test_sudo_access(&mut session, &sudo).await
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    fn setup_in_memory_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        // create tables
        let init_sql = include_str!("../db/migrations/0001_init.sql");
        conn.execute_batch(init_sql).unwrap();
        conn.execute_batch(include_str!("../db/migrations/0010_server_sudo_mode.sql")).unwrap();
        conn.execute("PRAGMA foreign_keys = ON", []).unwrap();
        
        conn.execute(
            "CREATE TABLE IF NOT EXISTS activity_log (
                id TEXT PRIMARY KEY,
                server_id TEXT,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                target TEXT,
                status TEXT NOT NULL,
                detail TEXT,
                duration_ms INTEGER,
                created_at TEXT NOT NULL
            )",
            []
        ).unwrap();
        
        conn
    }
    
    // Tauri states are tricky to mock fully since state isn't easily constructable in tests without a real app builder, 
    // but we can test the DB interactions directly by wrapping them in the logic above if we refactored slightly.
    // For now we'll do raw DB tests matching the command logic.

    #[test]
    fn test_crud_server() {
        let conn = setup_in_memory_db();
        // Since we can't easily mock tauri::State without spinning up the tauri builder in a test context,
        // we can test the SQLite behavior matches expectations for the CRUD operations.
        
        // Create server
        let id = "test-id-123";
        conn.execute(
            "INSERT INTO servers (id, name, hostname, ssh_port, username, environment, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, datetime('now'), datetime('now'))",
            rusqlite::params![id, "Test Server", "localhost", 22, "root", "dev"],
        ).unwrap();
        
        conn.execute("INSERT INTO server_tags (server_id, tag) VALUES (?1, ?2)", [id, "web"]).unwrap();
        
        // List servers
        let mut stmt = conn.prepare("SELECT name FROM servers WHERE id = ?1").unwrap();
        let name: String = stmt.query_row([id], |row| row.get(0)).unwrap();
        assert_eq!(name, "Test Server");
        
        // Cascade delete
        conn.execute("DELETE FROM servers WHERE id = ?1", [id]).unwrap();
        let tag_count: i64 = conn.query_row("SELECT COUNT(*) FROM server_tags WHERE server_id = ?1", [id], |row| row.get(0)).unwrap();
        assert_eq!(tag_count, 0); // Validates cascade works!
    }
}
