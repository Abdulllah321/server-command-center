use crate::AppState;
use crate::error::{CommandError, CommandResult};
use crate::db::{log_activity, ActivityEntry};
use std::time::Instant;

#[tauri::command]
pub async fn open_terminal(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    cols: u32,
    rows: u32,
) -> CommandResult<String> {
    if server_id.is_empty() {
        return Err(CommandError::Validation("Server ID required".into()));
    }

    let start = Instant::now();

    // Re-use existing session from SessionManager, or connect if needed (with auto-reconnect on channel failure)
    let (pty_id, mut rx) = {
        let session_arc = state
            .session_manager
            .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
            .await?;
            
        let pty_res = {
            let mut session_handle = session_arc.lock().await;
            state.pty_manager.open_pty(&mut session_handle, cols, rows, None).await
        };
        
        match pty_res {
            Ok(res) => res,
            Err(e) => {
                log::warn!("Failed to open terminal PTY channel ({}), evicting session and reconnecting...", e);
                state.session_manager.evict_session(&server_id).await;
                let new_session_arc = state
                    .session_manager
                    .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
                    .await?;
                let mut new_handle = new_session_arc.lock().await;
                state.pty_manager.open_pty(&mut new_handle, cols, rows, None).await?
            }
        }
    };

    let pty_id_clone = pty_id.clone();
    let app_handle_clone = app_handle.clone();

    tokio::spawn(async move {
        let mut close_reason = "closed";
        while let Some(msg) = rx.recv().await {
            use russh::ChannelMsg;
            use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
            use tauri::Emitter;

            match msg {
                ChannelMsg::Data { ref data } | ChannelMsg::ExtendedData { ref data, .. } => {
                    let base64_str = BASE64.encode(data);
                    let _ = app_handle_clone.emit(&format!("terminal://data:{}", pty_id_clone), crate::ssh::pty::TerminalDataEvent {
                        pty_id: pty_id_clone.clone(),
                        data_base64: base64_str,
                    });
                }
                ChannelMsg::Eof | ChannelMsg::Close => {
                    close_reason = "closed";
                    break;
                }
                _ => {}
            }
        }

        use tauri::Emitter;
        let _ = app_handle_clone.emit(&format!("terminal://{}:{}", close_reason, pty_id_clone), crate::ssh::pty::TerminalStatusEvent {
            pty_id: pty_id_clone.clone(),
        });
    });

    // Audit Log: only log the initiation of the terminal session
    let conn = state.db.lock().map_err(|_| CommandError::Internal("Lock poisoned".into()))?;
    log_activity(&conn, ActivityEntry {
        server_id: Some(server_id.clone()),
        action: "open_terminal".into(),
        target: Some(pty_id.clone()), // Use pty_id as the target identifier
        status: "success".into(),
        detail: None,
        duration_ms: Some(start.elapsed().as_millis() as i64),
    });

    Ok(pty_id)
}

#[tauri::command]
pub async fn write_terminal(
    state: tauri::State<'_, AppState>,
    session_id: String, // Maps to pty_id
    data: Vec<u8>,
) -> CommandResult<()> {
    state.pty_manager.write(&session_id, &data).await?;
    Ok(())
}

#[tauri::command]
pub async fn resize_terminal(
    state: tauri::State<'_, AppState>,
    session_id: String,
    cols: u32,
    rows: u32,
) -> CommandResult<()> {
    state.pty_manager.resize(&session_id, cols, rows).await?;
    Ok(())
}

#[tauri::command]
pub async fn close_terminal(
    state: tauri::State<'_, AppState>,
    session_id: String,
) -> CommandResult<()> {
    state.pty_manager.close(&session_id).await?;
    Ok(())
}

#[derive(serde::Serialize)]
pub struct ElevateTerminalResult {
    pub already_root: bool,
    pub used_stored_password: bool,
}

#[tauri::command]
pub async fn elevate_terminal_sudo(
    state: tauri::State<'_, AppState>,
    server_id: String,
    session_id: String,
) -> CommandResult<ElevateTerminalResult> {
    use zeroize::Zeroize;

    if server_id.trim().is_empty() || session_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID and Terminal Session ID are required".into()));
    }

    let mut sudo = crate::ssh::sudo::resolve_sudo_context(&state.db, &server_id)?;
    if sudo.ssh_username.trim() == "root" {
        return Ok(ElevateTerminalResult {
            already_root: true,
            used_stored_password: false,
        });
    }

    if let Some(mut pw) = sudo.password.take() {
        // Leading space prevents bash/zsh history recording; read -s keeps password off terminal echo.
        let prep_cmd = " read -r -s _SCC_PW && printf '%s\\n' \"$_SCC_PW\" | sudo -S -v 2>/dev/null && unset _SCC_PW && sudo -i\n";
        state.pty_manager.write(&session_id, prep_cmd.as_bytes()).await?;
        tokio::time::sleep(tokio::time::Duration::from_millis(80)).await;
        let mut pw_line = format!("{}\n", pw);
        pw.zeroize();
        let write_res = state.pty_manager.write(&session_id, pw_line.as_bytes()).await;
        pw_line.zeroize();
        write_res?;

        if let Ok(conn) = state.db.lock() {
            log_activity(
                &conn,
                ActivityEntry {
                    server_id: Some(server_id),
                    action: "elevate_terminal_sudo".into(),
                    target: Some(session_id),
                    status: "success".into(),
                    detail: None,
                    duration_ms: None,
                },
            );
        }

        Ok(ElevateTerminalResult {
            already_root: false,
            used_stored_password: true,
        })
    } else {
        state.pty_manager.write(&session_id, b"sudo -i\n").await?;
        Ok(ElevateTerminalResult {
            already_root: false,
            used_stored_password: false,
        })
    }
}

#[tauri::command]
pub async fn get_server_terminal_password(
    state: tauri::State<'_, AppState>,
    server_id: String,
) -> CommandResult<Option<String>> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID is required".into()));
    }
    let mut sudo = crate::ssh::sudo::resolve_sudo_context(&state.db, &server_id)?;
    Ok(sudo.password.take())
}

#[tauri::command]
pub async fn save_server_sudo_password(
    state: tauri::State<'_, AppState>,
    server_id: String,
    mut sudo_password: String,
) -> CommandResult<()> {
    use zeroize::Zeroize;

    let clean_id = server_id.trim();
    let clean_pw = sudo_password.trim().to_string();
    if clean_id.is_empty() || clean_pw.is_empty() {
        sudo_password.zeroize();
        return Err(CommandError::Validation("Server ID and sudo password are required".into()));
    }

    let store_res = crate::secrets::keychain::store_secret(
        &crate::ssh::sudo::sudo_keychain_ref(clean_id),
        &clean_pw,
    );
    sudo_password.zeroize();
    store_res.map_err(|e| CommandError::Internal(format!("Failed to store sudo password in Keychain: {}", e)))?;

    let conn = state.db.lock().map_err(|_| CommandError::Internal("Database lock poisoned".into()))?;
    conn.execute(
        "UPDATE servers SET has_sudo_password = 1, updated_at = datetime('now') WHERE id = ?1",
        rusqlite::params![clean_id],
    )?;

    Ok(())
}
