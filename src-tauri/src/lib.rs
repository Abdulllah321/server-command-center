pub mod commands;
pub mod ssh;
pub mod secrets;
pub mod db;
pub mod pipelines;
pub mod models;
pub mod health_poller;
pub mod error;

use std::sync::{Arc, Mutex};
use rusqlite::Connection;
use tauri::Manager;

pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub session_manager: ssh::session_manager::SessionManager,
    pub pty_manager: ssh::pty::PtyManager,
    pub tunnel_manager: commands::tunnels::TunnelManager,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        let payload = info.payload();
        let message = if let Some(s) = payload.downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = payload.downcast_ref::<String>() {
            s.clone()
        } else {
            "Box<dyn Any>".to_string()
        };

        let location = info.location().map(|loc| format!("{}:{}", loc.file(), loc.line())).unwrap_or_else(|| "unknown".to_string());
        
        let redacted_message = crate::secrets::redact::redact_secrets(&message);
        
        eprintln!("thread panicked at '{}', {}", redacted_message, location);
    }));

  tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Run database migrations
            let app_dir = app.path().app_data_dir().expect("failed to get app data dir");
            std::fs::create_dir_all(&app_dir).expect("failed to create app data dir");
            
            let db_path = app_dir.join("command_center.sqlite");
            let conn = db::init_db(&db_path).expect("failed to init database");
            
            // Seed builtin rebuild profiles
            commands::rebuild::seed_builtin_profiles(&conn).expect("failed to seed builtin profiles");
            
            let db_arc = Arc::new(Mutex::new(conn));

            // Start background ping loop for server statuses
            commands::health::start_ping_loop(db_arc.clone());

            let session_manager = ssh::session_manager::SessionManager::new();
            let pty_manager = ssh::pty::PtyManager::new();
            let tunnel_manager = commands::tunnels::TunnelManager::new();

            // Start background scheduler for nightly and scheduled rebuilds
            commands::scheduled_rebuilds::start_rebuild_scheduler(
                db_arc.clone(),
                app.handle().clone(),
                session_manager.clone()
            );
            
            app.manage(AppState { 
                db: db_arc,
                session_manager,
                pty_manager,
                tunnel_manager,
            });
      
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
        commands::servers::list_servers,
        commands::servers::get_server,
        commands::servers::create_server,
        commands::servers::update_server,
        commands::servers::delete_server,
        commands::servers::test_server_sudo,
        commands::credentials::create_credential,
        commands::credentials::get_credential_metadata,
        commands::credentials::list_credentials_metadata,
        commands::credentials::reveal_credential,
        commands::credentials::delete_credential,
        commands::credentials::is_vault_initialized,
        commands::credentials::unlock_vault,
        commands::credentials::setup_vault,
        commands::credentials::check_windows_hello,
        commands::credentials::enable_windows_hello,
        commands::credentials::disable_windows_hello,
        commands::credentials::unlock_vault_with_windows_hello,
        commands::ssh::test_connection,
        commands::ssh::test_direct_connection,
        commands::ssh::resolve_host_key_verification,
        commands::ssh::reconnect_server,
        commands::terminal::open_terminal,
        commands::terminal::write_terminal,
        commands::terminal::resize_terminal,
        commands::terminal::close_terminal,
        commands::terminal::elevate_terminal_sudo,
        commands::terminal::get_server_terminal_password,
        commands::terminal::save_server_sudo_password,
        commands::external_ssh::open_external_ssh,
        commands::health::get_health,
        commands::pm2::list_processes,
        commands::pm2::start_process,
        commands::pm2::stop_process,
        commands::pm2::restart_process,
        commands::pm2::reload_process,
        commands::pm2::delete_process,
        commands::pm2::save_processes,
        commands::pm2::tail_process_log,
        commands::logs::open_log_stream,
        commands::logs::close_log_stream,
        commands::logs::get_log_session_file,
        commands::logs::read_log_session_file,
        commands::rebuild::list_profiles,
        commands::rebuild::get_profile,
        commands::rebuild::create_profile,
        commands::rebuild::update_profile,
        commands::rebuild::delete_profile,
        commands::rebuild::scan_remote_projects,
        commands::rebuild::configure_server_github_pat,
        commands::rebuild::generate_server_github_ssh_key,
        commands::rebuild::convert_repo_remote_to_ssh,
        commands::rebuild::list_app_releases,
        commands::rebuild::rollback_app_release,
        commands::rebuild::cleanup_build_artifacts,
        commands::mail::get_mail_server_status,
        commands::mail::install_mail_server,
        commands::mail::create_mailbox,
        commands::mail::delete_mailbox,
        commands::mail::send_test_email,
        commands::mail::toggle_mail_services,
        commands::mail::sync_mail_dns_to_cloudflare,
        commands::mail::verify_mail_deliverability,
        commands::mail::list_mail_aliases,
        commands::mail::upsert_mail_alias,
        commands::mail::delete_mail_alias,
        commands::mail::get_mail_logs_and_queue,
        commands::mail::flush_mail_queue,
        commands::mail::install_webmail,
        commands::mail::configure_smtp_relay,
        commands::mail::add_mail_domain,
        commands::mail::enable_mail_fail2ban,
        commands::disk_guard::inspect_server_disk_usage,
        commands::disk_guard::reclaim_server_disk,
        commands::disk_guard::toggle_weekly_disk_guard_cron,
        commands::sync::get_sync_status,
        commands::sync::save_sync_github_token,
        commands::sync::export_encrypted_sync_bundle,
        commands::sync::import_encrypted_sync_bundle,
        commands::sync::sync_with_github_gist,
        commands::apache::get_apache_status_and_sites,
        commands::apache::get_apache_config,
        commands::apache::save_apache_config,
        commands::apache::toggle_apache_site,
        commands::apache::test_apache_config,
        commands::apache::reload_apache,
        commands::apache::toggle_apache_module,
        commands::apache::issue_apache_ssl,
        commands::applications::list_applications,
        commands::applications::create_application,
        commands::applications::delete_application,
        commands::commands::list_commands,
        commands::commands::reset_default_commands,
        commands::commands::get_command,
        commands::commands::create_command,
        commands::commands::update_command,
        commands::commands::delete_command,
        commands::commands::run_server_command,
        commands::confirmation::request_confirmation,
        commands::activity::get_activity_log,
        commands::activity::get_activity_action_types,
        commands::search::global_search,
        commands::groups::list_groups,
        commands::groups::get_group,
        commands::groups::create_group,
        commands::groups::update_group,
        commands::groups::delete_group,
        commands::groups::add_server_to_group,
        commands::known_hosts::list_known_hosts,
        commands::known_hosts::delete_known_host,
        commands::backups::list_backups,
        commands::backups::create_backup,
        commands::backups::restore_backup,
        commands::backups::delete_backup,
        commands::backups::download_backup,
        commands::backups::list_backup_schedules,
        commands::backups::get_backup_schedule_log,
        commands::backups::create_backup_schedule,
        commands::backups::update_backup_schedule,
        commands::backups::toggle_backup_schedule,
        commands::backups::delete_backup_schedule,
        commands::backups::run_backup_schedule_now,
        commands::backups::test_cloud_storage_connection,
        commands::backups::upload_backup_to_cloud,
        commands::backups::list_cloud_configs,
        commands::backups::save_cloud_config,
        commands::backups::delete_cloud_config,
        commands::backups::list_server_databases,
        commands::backups::download_backup_from_cloud,
        commands::backups::list_all_backup_schedules,
        commands::backups::deploy_backup_schedule_to_servers,
        commands::backups::run_all_server_backups_now,
        commands::backups::sync_live_db_to_staging,
        commands::tunnels::start_port_tunnel,
        commands::tunnels::stop_port_tunnel,
        commands::tunnels::list_active_tunnels,
        commands::tunnels::get_tunnel_cli_command,
        commands::nginx::list_nginx_sites,
        commands::nginx::get_nginx_config,
        commands::nginx::save_nginx_config,
        commands::nginx::toggle_nginx_site,
        commands::nginx::test_nginx_config,
        commands::nginx::reload_nginx,
        commands::nginx::get_ssl_certificates,
        commands::nginx::get_ssl_overview,
        commands::nginx::renew_ssl_certificates,
        commands::nginx::issue_ssl_certificate,
        commands::nginx::toggle_ssl_auto_renewal,
        commands::nginx::delete_ssl_certificate,
        commands::cloudflare::list_cloudflare_accounts,
        commands::cloudflare::save_cloudflare_account,
        commands::cloudflare::delete_cloudflare_account,
        commands::cloudflare::list_cloudflare_zones,
        commands::cloudflare::get_cloudflare_zone_overview,
        commands::cloudflare::update_cloudflare_zone_setting,
        commands::cloudflare::toggle_cloudflare_dns_proxy,
        commands::cloudflare::upsert_cloudflare_dns_record,
        commands::cloudflare::purge_cloudflare_cache,
        commands::cloudflare::apply_cloudflare_preset,
        commands::cloudflare::deploy_cloudflare_waf_preset,
        commands::cloudflare::delete_cloudflare_waf_rule,
        commands::cloudflare::sync_nginx_cloudflare_real_ip,
        commands::security_audit::get_security_audit,
        commands::security_audit::toggle_ufw,
        commands::security_audit::add_ufw_rule,
        commands::security_audit::delete_ufw_rule,
        commands::alerts::get_alert_rules,
        commands::alerts::save_alert_rule,
        commands::alerts::delete_alert_rule,
        commands::alerts::get_alert_history,
        commands::alerts::get_all_recent_alerts,
        commands::alerts::clear_alert_history,
        commands::alerts::evaluate_health_alerts,
        pipelines::rebuild_engine::trigger_rebuild,
        pipelines::rebuild_engine::abort_pipeline,
        commands::scheduled_rebuilds::schedule_rebuild,
        commands::scheduled_rebuilds::get_scheduled_rebuild,
        commands::scheduled_rebuilds::list_scheduled_rebuilds,
        commands::scheduled_rebuilds::cancel_scheduled_rebuild,
        commands::scheduled_rebuilds::run_scheduled_rebuild_now,
        commands::files::list_remote_files,
        commands::files::read_remote_file_content,
        commands::files::write_remote_file_content,
        commands::files::download_remote_file,
        commands::files::upload_remote_file,
        commands::files::upload_remote_file_chunk,
        commands::files::cancel_remote_file_upload,
        commands::files::create_remote_directory,
        commands::files::create_remote_file,
        commands::files::rename_remote_path,
        commands::files::delete_remote_paths,
        commands::files::change_remote_permissions,
        commands::files::search_remote_files,
        commands::files::move_remote_paths,
        commands::files::copy_remote_paths,
        commands::files::duplicate_remote_path,
        commands::files::compress_remote_paths,
        commands::files::extract_remote_archive,
        commands::env_vars::list_server_env_files,
        commands::env_vars::read_env_file,
        commands::env_vars::save_env_file,
        commands::env_vars::list_env_backups,
        commands::env_vars::restore_env_backup,
        commands::fleet::execute_fleet_command,
        commands::database::execute_database_query,
        commands::database::get_database_connections,
        commands::database::terminate_database_connection,
        commands::database::get_database_schema_tables,
        commands::database::get_table_structure,
        commands::database::get_database_erd,
        commands::database::get_redis_keys,
        commands::database::get_redis_key_value,
        commands::cron::list_server_cron_jobs,
        commands::cron::save_server_cron_job,
        commands::cron::toggle_server_cron_job,
        commands::cron::delete_server_cron_job,
        commands::cron::run_cron_job_now,
        commands::metrics::get_metrics_history,
        commands::metrics::record_metric_point,
        commands::metrics::get_top_processes,
        commands::metrics::kill_server_process,
        commands::provision::generate_provision_script,
        commands::provision::start_server_provisioning,
        commands::provision::cancel_server_provisioning,
        commands::provision::get_provision_history,
        commands::updater::download_and_install_update,
        commands::updater::open_external_url,
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
