import { invoke } from '@tauri-apps/api/core';
import type { Server, AuthMethod, SudoMode, SudoTestResult, RebuildProfile, RebuildStep, CreateCredentialPayload, CredentialMetadataExtended, Application, CreateApplicationOptions, Command, ServerGroupTree, ServerGroup, UpdateGroupPayload, WindowsHelloStatus, RemoteFileEntry, RemoteDirectoryListing, RemoteFileContent, DownloadedFilePayload, UploadFileChunkPayload, EnvFileEntry, EnvVariableItem, EnvBackupEntry, EnvFileDetails, FleetServerResult, FleetExecutionSummary, DatabaseQueryResult, DatabaseConnectionStats, DatabaseSchemaSummary, DatabaseEngine, DatabaseCredentials, DatabaseConnectionItem, DatabaseTableInfo, DatabaseTableStructure, DatabaseErdGraph, RedisKeyEntry, RedisKeyValue, CronJobItem, SaveCronJobPayload, CronRunResult, MetricPoint, MetricsHistoryRange, ProcessItem, ProcessSortBy, SslCertificate, SslOverview, IssueCertPayload, ProvisionPlan, ProvisionSessionInfo, ProvisionStep, ProvisionRecord, NewServerDetails } from '../types';
export type { Server, AuthMethod, SudoMode, SudoTestResult, RebuildProfile, RebuildStep, CreateCredentialPayload, CredentialMetadataExtended, Application, CreateApplicationOptions, Command, ServerGroupTree, ServerGroup, UpdateGroupPayload, WindowsHelloStatus, RemoteFileEntry, RemoteDirectoryListing, RemoteFileContent, DownloadedFilePayload, UploadFileChunkPayload, EnvFileEntry, EnvVariableItem, EnvBackupEntry, EnvFileDetails, FleetServerResult, FleetExecutionSummary, DatabaseQueryResult, DatabaseConnectionStats, DatabaseSchemaSummary, DatabaseEngine, DatabaseCredentials, DatabaseConnectionItem, DatabaseTableInfo, DatabaseTableStructure, DatabaseErdGraph, RedisKeyEntry, RedisKeyValue, CronJobItem, SaveCronJobPayload, CronRunResult, MetricPoint, MetricsHistoryRange, ProcessItem, ProcessSortBy, SslCertificate, SslOverview, IssueCertPayload, ProvisionPlan, ProvisionSessionInfo, ProvisionStep, ProvisionRecord, NewServerDetails };

export type CreateServerPayload = Omit<Server, 'id' | 'status' | 'last_checked_at' | 'created_at' | 'updated_at'> & {
  sudo_mode?: SudoMode;
  sudo_password?: string;
};

export type UpdateServerPayload = Partial<Server> & {
  sudo_mode?: SudoMode;
  sudo_password?: string;
  clear_sudo_password?: boolean;
};

// Servers
export const listServers = async (): Promise<Server[]> => {
  return await invoke('list_servers');
};

export const getServer = async (id: string): Promise<Server> => {
  return await invoke('get_server', { id });
};

export const createServer = async (server: CreateServerPayload): Promise<Server> => {
  return await invoke('create_server', { server });
};

export const updateServer = async (id: string, updates: UpdateServerPayload): Promise<Server> => {
  return await invoke('update_server', { id, updates });
};

export const testServerSudo = async (serverId: string): Promise<SudoTestResult> => {
  return await invoke('test_server_sudo', { serverId });
};

export const requestConfirmation = async (actionDescription: string, targets?: string[]): Promise<string> => {
  const res = await invoke<{ token: string }>('request_confirmation', { payload: { action_description: actionDescription, targets: targets ?? null } });
  return res.token;
};

export const deleteServer = async (id: string, confirmationToken?: string): Promise<void> => {
  const token = confirmationToken || (await requestConfirmation(`Delete server ${id}`, [id]));
  return await invoke('delete_server', { id, confirmationToken: token });
};

export const createCredential = async (payload: CreateCredentialPayload): Promise<any> => {
  return await invoke('create_credential', { payload });
};

export const listCredentialsMetadata = async (): Promise<CredentialMetadataExtended[]> => {
  return await invoke('list_credentials_metadata');
};

export const revealCredential = async (id: string, masterPasswordIfNeeded?: string): Promise<string> => {
  return await invoke('reveal_credential', { id, masterPasswordIfNeeded });
};

export const testConnection = async (serverId: string, authMethod: AuthMethod, masterPasswordIfNeeded?: string): Promise<{ success: boolean; error?: string }> => {
  return await invoke('test_connection', { serverId, authMethod, masterPasswordIfNeeded });
};

export const reconnectServer = async (serverId: string): Promise<void> => {
  return await invoke('reconnect_server', { serverId });
};

export interface DirectTestConnectionPayload {
  server_id?: string;
  server_name?: string;
  hostname: string;
  ssh_port: number;
  username: string;
  auth_method: string;
  secret_payload: string;
}

export const testDirectConnection = async (payload: DirectTestConnectionPayload): Promise<void> => {
  return await invoke('test_direct_connection', { payload });
};

// Credentials Vault
export const isVaultInitialized = async (): Promise<boolean> => {
  return await invoke('is_vault_initialized');
};

export const unlockVault = async (password: string): Promise<boolean> => {
  return await invoke('unlock_vault', { password });
};

export const setupVault = async (password: string): Promise<void> => {
  return await invoke('setup_vault', { password });
};

export const checkWindowsHello = async (): Promise<WindowsHelloStatus> => {
  return await invoke('check_windows_hello');
};

export const enableWindowsHello = async (password: string): Promise<boolean> => {
  return await invoke('enable_windows_hello', { password });
};

export const disableWindowsHello = async (): Promise<void> => {
  return await invoke('disable_windows_hello');
};

export const unlockVaultWithWindowsHello = async (): Promise<string> => {
  return await invoke('unlock_vault_with_windows_hello');
};

// PM2 & Applications
export interface Pm2Process {
  pm_id: number;
  name: string;
  status: string;
  cpu: number;
  memory: number;
  restarts: number;
  uptime: number; // in seconds
  script_path: string;
  pm_cwd?: string;
  pm_err_log_path?: string;
  env?: any;
}

export const listPm2Processes = async (serverId: string): Promise<Pm2Process[]> => {
  return await invoke('list_processes', { serverId });
};

export const startPm2Process = async (serverId: string, processId: string): Promise<void> => {
  return await invoke('start_process', { serverId, processId });
};

export const stopPm2Process = async (serverId: string, processId: string): Promise<void> => {
  return await invoke('stop_process', { serverId, processId });
};

export const restartPm2Process = async (serverId: string, processId: string): Promise<void> => {
  return await invoke('restart_process', { serverId, processId });
};

export const reloadPm2Process = async (serverId: string, processId: string): Promise<void> => {
  return await invoke('reload_process', { serverId, processId });
};

export const deletePm2Process = async (serverId: string, processId: string, confirmationToken: string): Promise<void> => {
  return await invoke('delete_process', { serverId, processId, confirmationToken });
};

export const savePm2Processes = async (serverId: string): Promise<void> => {
  return await invoke('save_processes', { serverId });
};

export const tailProcessLog = async (serverId: string, logPath: string, lines: number): Promise<string> => {
  return await invoke('tail_process_log', { serverId, logPath, lines });
};

// Applications
export const listApplications = async (serverId: string): Promise<Application[]> => {
  return await invoke('list_applications', { serverId });
};

export const createApplication = async (opts: CreateApplicationOptions): Promise<Application> => {
  return await invoke('create_application', { opts });
};

export const deleteApplication = async (id: string): Promise<void> => {
  return await invoke('delete_application', { id });
};

// Rebuild Profiles
export const listProfiles = async (): Promise<RebuildProfile[]> => {
  return await invoke('list_profiles');
};

export const getProfile = async (id: string): Promise<RebuildProfile> => {
  return await invoke('get_profile', { id });
};

export const createProfile = async (opts: { name: string, steps: any[] }): Promise<RebuildProfile> => {
  return await invoke('create_profile', { opts });
};

export const updateProfile = async (id: string, opts: { name: string, steps: any[] }): Promise<RebuildProfile> => {
  return await invoke('update_profile', { id, opts });
};

export const deleteProfile = async (id: string): Promise<void> => {
  return await invoke('delete_profile', { id });
};

export const triggerRebuild = async (applicationId: string, profileId: string, retryFromStep?: number): Promise<string> => {
  return await invoke('trigger_rebuild', { applicationId, profileId, retryFromStep });
};

export const abortPipeline = async (pipelineId: string): Promise<void> => {
  return await invoke('abort_pipeline', { pipelineId });
};

// Health
export const getHealthSnapshot = async (serverId: string): Promise<any> => {
  return await invoke('get_health_snapshot', { serverId });
};

// Terminal
export const openTerminalSession = async (serverId: string): Promise<string> => {
  return await invoke('open_terminal_session', { serverId });
};

export const writeTerminal = async (sessionId: string, data: string): Promise<void> => {
  return await invoke('write_terminal', { sessionId, data });
};

export const closeTerminalSession = async (sessionId: string): Promise<void> => {
  return await invoke('close_terminal_session', { sessionId });
};

// Logs
export const openLogStream = async (serverId: string, pm2Name: string): Promise<string> => {
  return await invoke('open_log_stream', { serverId, pm2Name });
};

export const closeLogStream = async (sessionId: string): Promise<void> => {
  return await invoke('close_log_stream', { sessionId });
};

export const getLogSessionFile = async (sessionId: string): Promise<string> => {
  return await invoke('get_log_session_file', { sessionId });
};

export const readLogSessionFile = async (sessionId: string): Promise<string> => {
  return await invoke('read_log_session_file', { sessionId });
};

// Commands
export const listCommands = async (serverId?: string): Promise<Command[]> => {
  return await invoke('list_commands', { serverId });
};

export const getCommand = async (id: string): Promise<Command> => {
  return await invoke('get_command', { id });
};

export const createCommand = async (opts: { server_id?: string; name: string; command: string; category?: string; icon?: string; is_destructive: boolean }): Promise<Command> => {
  return await invoke('create_command', { opts });
};

export const updateCommand = async (id: string, opts: { name?: string; command?: string; category?: string; icon?: string; is_destructive?: boolean }): Promise<Command> => {
  return await invoke('update_command', { id, opts });
};

export const deleteCommand = async (id: string): Promise<void> => {
  return await invoke('delete_command', { id });
};

export const resetDefaultCommands = async (): Promise<void> => {
  return await invoke('reset_default_commands');
};

export interface CommandOutput {
  output: string;
  exit_code: number | null;
  duration_ms: number;
}

export const runServerCommand = async (
  serverId: string, 
  commandText: string, 
  commandName?: string,
  confirmationToken?: string
): Promise<CommandOutput> => {
  return await invoke('run_server_command', { serverId, commandText, commandName, confirmationToken });
};

// Confirmation Chokepoint
export const confirmAction = async (token: string): Promise<void> => {
  return await invoke('confirm_action', { token });
};

// Activity Log
export interface ActivityLogEntry {
  id: string;
  server_id: string | null;
  server_name: string | null;
  actor: string;
  action: string;
  target: string | null;
  status: 'success' | 'failed';
  detail: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface ActivityFilters {
  server_id?: string;
  action?: string;
  status?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
}

export const getActivityLog = async (filters: ActivityFilters = {}): Promise<ActivityLogEntry[]> => {
  return await invoke('get_activity_log', { filters });
};

export const getActivityActionTypes = async (): Promise<string[]> => {
  return await invoke('get_activity_action_types');
};

// Global Search
export interface SearchServer { id: string; name: string; hostname: string; environment: string; status: string; }
export interface SearchApplication { id: string; name: string; server_id: string; server_name: string | null; branch: string; }
export interface SearchRebuildProfile { id: string; name: string; is_builtin: boolean; step_count: number; }
export interface SearchCommand { id: string; name: string; command: string; is_destructive: boolean; server_id: string | null; server_name: string | null; }
export interface SearchResults {
  servers: SearchServer[];
  applications: SearchApplication[];
  rebuild_profiles: SearchRebuildProfile[];
  commands: SearchCommand[];
}

export const globalSearch = async (query: string): Promise<SearchResults> => {
  return await invoke('global_search', { query });
};

// Groups
export const listGroups = async (): Promise<ServerGroupTree[]> => await invoke('list_groups');
export const getGroup = async (id: string): Promise<ServerGroup> => await invoke('get_group', { id });
export const createGroup = async (name: string, parentId?: string | null): Promise<ServerGroup> => await invoke('create_group', { name, parentId });
export const updateGroup = async (id: string, updates: UpdateGroupPayload): Promise<ServerGroup> => await invoke('update_group', { id, updates });
export const deleteGroup = async (id: string): Promise<void> => await invoke('delete_group', { id });
export const addServerToGroup = async (groupId: string, serverId: string): Promise<void> => await invoke('add_server_to_group', { groupId, serverId });
export const removeServerFromGroup = async (groupId: string, serverId: string): Promise<void> => await invoke('remove_server_from_group', { groupId, serverId });

// Backups
export interface BackupRecord {
  id: string;
  server_id: string;
  target: string;
  destination: string;
  size_bytes: number | null;
  status: string;
  created_at: string;
  cloud_uploaded?: boolean;
  cloud_provider?: string | null;
  cloud_remote_path?: string | null;
  cloud_uploaded_at?: string | null;
}

export interface CreateBackupOptions {
  target_type: string;
  target_name: string;
  destination_dir?: string;
  db_user?: string;
  db_password?: string;
  db_host?: string;
  db_port?: number;
  custom_command?: string;
}

export const listBackups = async (serverId: string): Promise<BackupRecord[]> => {
  return await invoke('list_backups', { serverId });
};

export const createBackup = async (serverId: string, options: CreateBackupOptions): Promise<BackupRecord> => {
  return await invoke('create_backup', { serverId, options });
};

export const restoreBackup = async (serverId: string, backupId: string, confirmationToken?: string): Promise<void> => {
  return await invoke('restore_backup', { serverId, backupId, confirmationToken: confirmationToken ?? null });
};

export const deleteBackup = async (serverId: string, backupId: string): Promise<void> => {
  return await invoke('delete_backup', { serverId, backupId });
};

export interface DownloadBackupResult {
  local_path: string;
  bytes_written: number;
}

export const downloadBackup = async (
  serverId: string,
  backupId: string,
  targetLocalDir?: string
): Promise<DownloadBackupResult> => {
  return await invoke('download_backup', {
    serverId,
    backupId,
    targetLocalDir: targetLocalDir ?? null,
  });
};

export const downloadBackupFromCloud = async (
  serverId: string,
  backupId: string,
  targetLocalDir?: string
): Promise<DownloadBackupResult> => {
  return await invoke('download_backup_from_cloud', {
    serverId,
    backupId,
    targetLocalDir: targetLocalDir ?? null,
  });
};

export interface BackupSchedule {
  id: string;
  server_id: string;
  name: string;
  target_type: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name: string;
  cron_expression: string;
  destination_dir: string;
  retention_count: number;
  db_user?: string | null;
  has_db_password?: boolean;
  db_host?: string | null;
  db_port?: number | null;
  custom_command?: string | null;
  cloud_provider: 'none' | 's3' | 'dropbox';
  storage_provider?: 'none' | 's3' | 'dropbox' | string;
  storage_config?: string | null;
  cloud_config_id?: string | null;
  enabled: boolean;
  is_active?: boolean;
  remote_script_path?: string | null;
  delete_local_after_upload?: boolean;
  cloud_retention_count?: number;
  organize_by_server_date?: boolean;
  timezone?: string;
  cloud_path_template?: string;
  dump_format?: 'sql' | 'sql.gz' | string;
  server_name?: string | null;
  server_hostname?: string | null;
  last_run_at: string | null;
  last_status: 'success' | 'failed' | 'running' | 'active' | string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateBackupScheduleOptions {
  server_id: string;
  name: string;
  target_type: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name: string;
  cron_expression: string;
  destination_dir?: string;
  db_user?: string;
  db_password?: string;
  db_host?: string;
  db_port?: number;
  custom_command?: string;
  retention_count?: number;
  cloud_provider?: 'none' | 's3' | 'dropbox';
  cloud_config_id?: string;
  storage_provider?: string;
  storage_config?: string;
  enabled?: boolean;
  delete_local_after_upload?: boolean;
  cloud_retention_count?: number;
  organize_by_server_date?: boolean;
  timezone?: string;
  cloud_path_template?: string;
  dump_format?: 'sql' | 'sql.gz' | string;
}

export interface DeployBackupScheduleOptions {
  server_ids: string[];
  name: string;
  target_type: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name: string;
  cron_expression: string;
  destination_dir?: string;
  db_user?: string;
  db_password?: string;
  db_host?: string;
  db_port?: number;
  custom_command?: string;
  retention_count?: number;
  cloud_config_id?: string;
  cloud_provider?: 'none' | 's3' | 'dropbox';
  storage_provider?: string;
  storage_config?: string;
  delete_local_after_upload?: boolean;
  cloud_retention_count?: number;
  organize_by_server_date?: boolean;
  timezone?: string;
  cloud_path_template?: string;
  dump_format?: 'sql' | 'sql.gz' | string;
  replace_existing_by_name?: boolean;
}

export interface DeployServerResult {
  server_id: string;
  server_name: string;
  success: boolean;
  message: string;
  schedule: BackupSchedule | null;
}

export interface RunAllBackupsOptions {
  server_ids?: string[];
  schedule_ids?: string[];
  target_type?: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name?: string;
  destination_dir?: string;
  db_user?: string;
  db_password?: string;
  db_host?: string;
  db_port?: number;
  cloud_config_id?: string;
  delete_local_after_upload?: boolean;
  cloud_retention_count?: number;
  organize_by_server_date?: boolean;
  timezone?: string;
  cloud_path_template?: string;
  dump_format?: 'sql' | 'sql.gz' | string;
}

export interface ServerBackupRunResult {
  server_id: string;
  server_name: string;
  schedule_id: string | null;
  schedule_name: string | null;
  success: boolean;
  message: string;
  archive_file: string | null;
  cloud_remote_path: string | null;
  output: string;
}

export interface CloudStorageConfig {
  id: string;
  name: string;
  provider: 's3' | 'dropbox';
  config_json: string;
  created_at: string;
  updated_at: string;
}

export interface SaveCloudStorageConfigOptions {
  id?: string;
  name: string;
  provider: 's3' | 'dropbox';
  config_json: string;
}

export interface TestCloudStorageResult {
  success: boolean;
  message: string;
}

export interface CloudUploadResult {
  success: boolean;
  message: string;
  remote_path: string;
}

export interface ScheduleRunResult {
  success: boolean;
  message: string;
  output?: string;
  archive_file?: string | null;
  backup_record?: BackupRecord | null;
}

const normalizeBackupSchedule = (raw: any): BackupSchedule => {
  const provider = (raw?.cloud_provider ?? raw?.storage_provider ?? 'none') as 'none' | 's3' | 'dropbox';
  const active = typeof raw?.enabled === 'boolean' ? raw.enabled : Boolean(raw?.is_active);
  return {
    ...raw,
    cloud_provider: provider || 'none',
    storage_provider: raw?.storage_provider ?? provider ?? 'none',
    enabled: active,
    is_active: active,
  };
};

export const listBackupSchedules = async (serverId: string): Promise<BackupSchedule[]> => {
  const items = await invoke<any[]>('list_backup_schedules', { serverId, server_id: serverId });
  return Array.isArray(items) ? items.map(normalizeBackupSchedule) : [];
};

export const createBackupSchedule = async (options: CreateBackupScheduleOptions): Promise<BackupSchedule> => {
  const created = await invoke<any>('create_backup_schedule', { 
    serverId: options.server_id,
    server_id: options.server_id,
    options: {
      ...options,
      storage_provider: options.storage_provider || options.cloud_provider,
      storage_config: options.storage_config,
    }
  });
  return normalizeBackupSchedule(created);
};

export const updateBackupSchedule = async (
  scheduleId: string,
  options: CreateBackupScheduleOptions
): Promise<BackupSchedule> => {
  const updated = await invoke<any>('update_backup_schedule', {
    serverId: options.server_id,
    scheduleId,
    options: {
      ...options,
      storage_provider: options.storage_provider || options.cloud_provider,
      storage_config: options.storage_config,
    },
  });
  return normalizeBackupSchedule(updated);
};

export const toggleBackupSchedule = async (scheduleId: string, enabled: boolean, serverId?: string): Promise<BackupSchedule> => {
  const updated = await invoke<any>('toggle_backup_schedule', { 
    scheduleId, 
    schedule_id: scheduleId,
    enable: enabled,
    enabled,
    serverId: serverId ?? null,
    server_id: serverId ?? null,
  });
  return normalizeBackupSchedule(updated);
};

export const deleteBackupSchedule = async (scheduleId: string, serverId?: string): Promise<void> => {
  return await invoke('delete_backup_schedule', { 
    scheduleId, 
    schedule_id: scheduleId,
    serverId: serverId ?? null,
    server_id: serverId ?? null,
  });
};

export const runBackupScheduleNow = async (scheduleId: string, serverId?: string): Promise<ScheduleRunResult> => {
  return await invoke('run_backup_schedule_now', { 
    scheduleId, 
    schedule_id: scheduleId,
    serverId: serverId ?? null,
    server_id: serverId ?? null,
  });
};

export const testCloudStorageConnection = async (
  serverId: string,
  provider: 's3' | 'dropbox',
  configJson: string,
  cloudConfigId?: string,
): Promise<TestCloudStorageResult> => {
  return await invoke('test_cloud_storage_connection', {
    serverId,
    provider,
    configJson,
    cloudConfigId: cloudConfigId ?? null,
  });
};

export const listAllBackupSchedules = async (): Promise<BackupSchedule[]> => {
  const items = await invoke<any[]>('list_all_backup_schedules');
  return Array.isArray(items) ? items.map(normalizeBackupSchedule) : [];
};

export const deployBackupScheduleToServers = async (
  options: DeployBackupScheduleOptions,
): Promise<DeployServerResult[]> => {
  const results = await invoke<any[]>('deploy_backup_schedule_to_servers', { options });
  return Array.isArray(results)
    ? results.map((r) => ({
        ...r,
        schedule: r.schedule ? normalizeBackupSchedule(r.schedule) : null,
      }))
    : [];
};

export const runAllServerBackupsNow = async (
  options: RunAllBackupsOptions,
): Promise<ServerBackupRunResult[]> => {
  return await invoke('run_all_server_backups_now', { options });
};

export const uploadBackupToCloud = async (serverId: string, backupId: string, cloudConfigId?: string, overrideConfigJson?: string, overrideProvider?: string): Promise<CloudUploadResult> => {
  return await invoke('upload_backup_to_cloud', { serverId, backupId, cloudConfigId: cloudConfigId ?? null, overrideConfigJson: overrideConfigJson ?? null, overrideProvider: overrideProvider ?? null });
};

export const listCloudConfigs = async (): Promise<CloudStorageConfig[]> => {
  return await invoke('list_cloud_configs');
};

export const saveCloudConfig = async (options: SaveCloudStorageConfigOptions): Promise<CloudStorageConfig> => {
  return await invoke('save_cloud_config', { options });
};

export const deleteCloudConfig = async (id: string): Promise<void> => {
  return await invoke('delete_cloud_config', { id });
};

export interface ListServerDatabasesOptions {
  target_type?: string;
  db_user?: string;
  db_password?: string;
  db_host?: string;
  db_port?: number;
  server_id?: string;
  serverId?: string;
}

export const listServerDatabases = async (
  serverId: string,
  options?: ListServerDatabasesOptions
): Promise<string[]> => {
  return await invoke('list_server_databases', {
    serverId,
    server_id: serverId,
    options: {
      ...options,
      server_id: serverId,
      serverId,
    },
  });
};

// Port Tunnels & Local Forwarding
export interface PortTunnelInfo {
  id: string;
  server_id: string;
  server_name?: string;
  name: string;
  local_port: number;
  remote_host: string;
  remote_port: number;
  status: 'active' | 'stopped' | 'error';
  created_at: string;
}

export const startPortTunnel = async (
  serverId: string,
  name: string,
  localPort: number,
  remoteHost: string,
  remotePort: number
): Promise<PortTunnelInfo> => {
  return await invoke('start_port_tunnel', {
    serverId,
    name,
    localPort,
    remoteHost,
    remotePort,
  });
};

export const stopPortTunnel = async (tunnelId: string): Promise<void> => {
  return await invoke('stop_port_tunnel', { tunnelId });
};

export const listActiveTunnels = async (serverId?: string): Promise<PortTunnelInfo[]> => {
  return await invoke('list_active_tunnels', { serverId: serverId ?? null });
};

export const getTunnelCliCommand = async (
  serverId: string,
  localPort: number,
  remoteHost: string,
  remotePort: number
): Promise<string> => {
  return await invoke('get_tunnel_cli_command', {
    serverId,
    localPort,
    remoteHost,
    remotePort,
  });
};

// Nginx & Reverse Proxy
export interface NginxSite {
  name: string;
  domains: string[];
  proxy_pass: string | null;
  ssl_enabled: boolean;
  ssl_certificate: string | null;
  is_enabled: boolean;
  file_path: string;
}

export const listNginxSites = async (serverId: string): Promise<NginxSite[]> => {
  return await invoke('list_nginx_sites', { serverId });
};

export const getNginxConfig = async (serverId: string, siteName: string): Promise<string> => {
  return await invoke('get_nginx_config', { serverId, siteName });
};

export const saveNginxConfig = async (serverId: string, siteName: string, content: string): Promise<string> => {
  return await invoke('save_nginx_config', { serverId, siteName, content });
};

export const toggleNginxSite = async (serverId: string, siteName: string, enable: boolean): Promise<void> => {
  return await invoke('toggle_nginx_site', { serverId, siteName, enable });
};

export const testNginxConfig = async (serverId: string): Promise<string> => {
  return await invoke('test_nginx_config', { serverId });
};

export const reloadNginx = async (serverId: string): Promise<void> => {
  return await invoke('reload_nginx', { serverId });
};

export const getSslCertificates = async (serverId: string): Promise<SslCertificate[]> => {
  return await invoke('get_ssl_certificates', { serverId });
};

export const getSslOverview = async (serverId: string): Promise<SslOverview> => {
  return await invoke('get_ssl_overview', { serverId });
};

export interface CertRenewalResult {
  success: boolean;
  output: string;
}

export const renewSslCertificates = async (
  serverId: string,
  dryRun: boolean,
  certName?: string
): Promise<CertRenewalResult> => {
  return await invoke('renew_ssl_certificates', {
    serverId,
    dryRun,
    certName: certName || null,
  });
};

export const issueSslCertificate = async (
  serverId: string,
  payload: IssueCertPayload
): Promise<CertRenewalResult> => {
  return await invoke('issue_ssl_certificate', { serverId, payload });
};

export const toggleSslAutoRenewal = async (
  serverId: string,
  enable: boolean
): Promise<boolean> => {
  return await invoke('toggle_ssl_auto_renewal', { serverId, enable });
};

export const deleteSslCertificate = async (
  serverId: string,
  certName: string,
  confirmationToken?: string
): Promise<string> => {
  return await invoke('delete_ssl_certificate', {
    serverId,
    certName,
    confirmationToken: confirmationToken || null,
  });
};


// Security Audit & Port Scanner
export interface ListeningPort {
  protocol: string;
  local_port: number;
  bind_address: string;
  process_name: string;
  pid: number | null;
  is_public: boolean;
  risk_level: 'safe' | 'normal' | 'high';
  risk_description: string;
}

export interface UfwRule {
  number: number;
  to_port: string;
  action: string;
  from_ip: string;
}

export interface UfwStatus {
  is_installed: boolean;
  is_active: boolean;
  default_incoming: string;
  default_outgoing: string;
  rules: UfwRule[];
}

export interface SecurityRecommendation {
  severity: 'critical' | 'warning' | 'info' | 'good';
  title: string;
  description: string;
}

export interface SshHardeningAudit {
  permit_root_login: string;
  password_authentication: string;
  port: number;
  pubkey_authentication: string;
  max_auth_tries: number;
  score: number;
  recommendations: SecurityRecommendation[];
}

export interface SecurityOverview {
  fail2ban_active: boolean;
  banned_ips_count: number;
  pending_security_updates: number;
  total_listening_ports: number;
  public_ports_count: number;
  high_risk_ports_count: number;
  firewall_active: boolean;
  ssh_score: number;
}

export interface SecurityAuditReport {
  ports: ListeningPort[];
  ufw: UfwStatus;
  ssh: SshHardeningAudit;
  overview: SecurityOverview;
}

export const getSecurityAudit = async (serverId: string): Promise<SecurityAuditReport> => {
  return await invoke('get_security_audit', { serverId });
};

export const toggleUfw = async (serverId: string, enable: boolean): Promise<string> => {
  return await invoke('toggle_ufw', { serverId, enable });
};

export const addUfwRule = async (serverId: string, port: string, allow: boolean, proto?: string): Promise<string> => {
  return await invoke('add_ufw_rule', { serverId, port, allow, proto });
};

export const deleteUfwRule = async (serverId: string, ruleNumber: number): Promise<string> => {
  return await invoke('delete_ufw_rule', { serverId, ruleNumber });
};

// Threshold Alerts
export interface AlertRule {
  id: string;
  server_id: string;
  metric: string;
  threshold: number;
  operator: string;
  enabled: boolean;
  created_at: string;
}

export interface AlertHistoryEntry {
  id: string;
  server_id: string;
  server_name?: string;
  metric: string;
  value: number;
  message: string;
  triggered_at: string;
}

export interface SaveAlertRuleOptions {
  id?: string;
  server_id: string;
  metric: string;
  threshold: number;
  operator: string;
  enabled: boolean;
}

export const getAlertRules = async (serverId: string): Promise<AlertRule[]> => {
  return await invoke('get_alert_rules', { serverId });
};

export const saveAlertRule = async (rule: SaveAlertRuleOptions): Promise<AlertRule> => {
  return await invoke('save_alert_rule', { rule });
};

export const deleteAlertRule = async (ruleId: string): Promise<void> => {
  return await invoke('delete_alert_rule', { ruleId });
};

export const getAlertHistory = async (serverId: string, limit?: number): Promise<AlertHistoryEntry[]> => {
  return await invoke('get_alert_history', { serverId, limit: limit ?? null });
};

export const evaluateHealthAlerts = async (payload: {
  serverId: string;
  cpuPercent: number;
  memoryPercent: number;
  diskPercent: number;
  erroredPm2Count: number;
}): Promise<AlertHistoryEntry[]> => {
  return await invoke('evaluate_health_alerts', {
    payload: {
      server_id: payload.serverId,
      cpu_percent: payload.cpuPercent,
      memory_percent: payload.memoryPercent,
      disk_percent: payload.diskPercent,
      errored_pm2_count: payload.erroredPm2Count,
    },
  });
};

export const getAllRecentAlerts = async (limit?: number): Promise<AlertHistoryEntry[]> => {
  return await invoke('get_all_recent_alerts', { limit: limit ?? null });
};

export const clearAlertHistory = async (serverId?: string): Promise<void> => {
  return await invoke('clear_alert_history', { serverId: serverId ?? null });
};

// ── Scheduled Rebuilds & Deployments ─────────────────────────────
export interface ScheduledRebuild {
  id: string;
  server_id: string;
  application_id?: string;
  app_name: string;
  service_type: 'frontend' | 'backend' | 'both' | 'custom';
  mode: 'zero_downtime' | 'direct';
  profile_id?: string;
  scheduled_for: string;
  recurring?: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  last_run_at?: string;
  last_log?: string;
  created_at: string;
}

export interface ScheduleRebuildOptions {
  server_id: string;
  application_id?: string;
  app_name: string;
  service_type: 'frontend' | 'backend' | 'both' | 'custom';
  mode: 'zero_downtime' | 'direct';
  profile_id?: string;
  scheduled_for: string;
  recurring?: string;
}

export const scheduleRebuild = async (opts: ScheduleRebuildOptions): Promise<ScheduledRebuild> => {
  return await invoke('schedule_rebuild', { opts });
};

export const listScheduledRebuilds = async (serverId?: string): Promise<ScheduledRebuild[]> => {
  return await invoke('list_scheduled_rebuilds', { serverId: serverId ?? null });
};

export const cancelScheduledRebuild = async (id: string): Promise<void> => {
  return await invoke('cancel_scheduled_rebuild', { id });
};

export const runScheduledRebuildNow = async (id: string): Promise<string> => {
  return await invoke('run_scheduled_rebuild_now', { id });
};

// Remote File Manager (FileZilla Style - Zero Server RAM)
export const listRemoteFiles = async (serverId: string, path?: string): Promise<RemoteDirectoryListing> => {
  return await invoke('list_remote_files', { serverId, path: path ?? null });
};

export const readRemoteFileContent = async (serverId: string, path: string, maxBytes?: number): Promise<RemoteFileContent> => {
  return await invoke('read_remote_file_content', { serverId, path, maxBytes: maxBytes ?? null });
};

export const writeRemoteFileContent = async (serverId: string, path: string, content: string, createBackup = false): Promise<void> => {
  return await invoke('write_remote_file_content', { serverId, path, content, createBackup });
};

export const downloadRemoteFile = async (serverId: string, path: string): Promise<DownloadedFilePayload> => {
  return await invoke('download_remote_file', { serverId, path });
};

export const uploadRemoteFile = async (serverId: string, remoteDir: string, filename: string, base64Content: string): Promise<void> => {
  return await invoke('upload_remote_file', { serverId, remoteDir, filename, base64Content });
};

export const uploadRemoteFileChunk = async (payload: UploadFileChunkPayload): Promise<void> => {
  return await invoke('upload_remote_file_chunk', {
    payload: {
      serverId: payload.serverId,
      server_id: payload.serverId,
      remoteDir: payload.remoteDir,
      remote_dir: payload.remoteDir,
      filename: payload.filename,
      uploadId: payload.uploadId,
      upload_id: payload.uploadId,
      chunkIndex: payload.chunkIndex,
      chunk_index: payload.chunkIndex,
      totalChunks: payload.totalChunks,
      total_chunks: payload.totalChunks,
      totalSize: payload.totalSize,
      total_size: payload.totalSize,
      base64Chunk: payload.base64Chunk,
      base64_chunk: payload.base64Chunk,
    },
    serverId: payload.serverId,
    server_id: payload.serverId,
    remoteDir: payload.remoteDir,
    remote_dir: payload.remoteDir,
    filename: payload.filename,
    uploadId: payload.uploadId,
    upload_id: payload.uploadId,
    chunkIndex: payload.chunkIndex,
    chunk_index: payload.chunkIndex,
    totalChunks: payload.totalChunks,
    total_chunks: payload.totalChunks,
    totalSize: payload.totalSize,
    total_size: payload.totalSize,
    base64Chunk: payload.base64Chunk,
    base64_chunk: payload.base64Chunk,
  });
};

export const cancelRemoteFileUpload = async (serverId: string, remoteDir: string, filename: string, uploadId: string): Promise<void> => {
  return await invoke('cancel_remote_file_upload', {
    serverId,
    server_id: serverId,
    remoteDir,
    remote_dir: remoteDir,
    filename,
    uploadId,
    upload_id: uploadId,
  });
};

export const createRemoteDirectory = async (serverId: string, path: string): Promise<void> => {
  return await invoke('create_remote_directory', { serverId, path });
};

export const createRemoteFile = async (serverId: string, path: string): Promise<void> => {
  return await invoke('create_remote_file', { serverId, path });
};

export const renameRemotePath = async (serverId: string, oldPath: string, newPath: string): Promise<void> => {
  return await invoke('rename_remote_path', { serverId, oldPath, newPath });
};

export const deleteRemotePaths = async (serverId: string, paths: string[], recursive: boolean, confirmationToken: string): Promise<void> => {
  return await invoke('delete_remote_paths', { serverId, paths, recursive, confirmationToken });
};

export const changeRemotePermissions = async (serverId: string, path: string, mode: string, recursive: boolean): Promise<void> => {
  return await invoke('change_remote_permissions', { serverId, path, mode, recursive });
};

export const searchRemoteFiles = async (serverId: string, path: string, query: string): Promise<RemoteFileEntry[]> => {
  return await invoke('search_remote_files', { serverId, path, query });
};

export const moveRemotePaths = async (serverId: string, sourcePaths: string[], destinationDir: string): Promise<void> => {
  return await invoke('move_remote_paths', { serverId, sourcePaths, destinationDir });
};

export const copyRemotePaths = async (serverId: string, sourcePaths: string[], destinationDir: string): Promise<void> => {
  return await invoke('copy_remote_paths', { serverId, sourcePaths, destinationDir });
};

export const duplicateRemotePath = async (serverId: string, sourcePath: string): Promise<string> => {
  return await invoke('duplicate_remote_path', { serverId, sourcePath });
};

export const compressRemotePaths = async (serverId: string, sourcePaths: string[], destinationPath: string, archiveType: string = 'zip'): Promise<void> => {
  return await invoke('compress_remote_paths', { serverId, sourcePaths, destinationPath, archiveType });
};

export const extractRemoteArchive = async (serverId: string, archivePath: string, destinationDir: string): Promise<void> => {
  return await invoke('extract_remote_archive', { serverId, archivePath, destinationDir });
};

// Environment Variables & Secrets
export const listServerEnvFiles = async (serverId: string, customPaths?: string[]): Promise<EnvFileEntry[]> => {
  return await invoke('list_server_env_files', { serverId, customPaths: customPaths || null });
};

export const readEnvFile = async (serverId: string, filePath: string): Promise<EnvFileDetails> => {
  return await invoke('read_env_file', { serverId, filePath });
};

export const saveEnvFile = async (serverId: string, filePath: string, content: string, createBackup: boolean = true): Promise<string> => {
  return await invoke('save_env_file', { serverId, filePath, content, createBackup });
};

export const listEnvBackups = async (serverId: string, filePath: string): Promise<EnvBackupEntry[]> => {
  return await invoke('list_env_backups', { serverId, filePath });
};

export const restoreEnvBackup = async (serverId: string, filePath: string, backupPath: string): Promise<void> => {
  return await invoke('restore_env_backup', { serverId, filePath, backupPath });
};

// Fleet Commander (Multi-Server Bulk Execution)
export const executeFleetCommand = async (
  serverIds: string[], 
  command: string, 
  timeoutSeconds?: number, 
  confirmationToken?: string
): Promise<FleetExecutionSummary> => {
  return await invoke('execute_fleet_command', {
    serverIds,
    command,
    timeoutSeconds: timeoutSeconds || null,
    confirmationToken: confirmationToken || null,
  });
};

export interface InstallUpdatePayload {
  downloadUrl: string;
  filename: string;
  totalBytes: number;
}

export interface DownloadUpdateProgressPayload {
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
}

export const downloadAndInstallUpdate = async (payload: InstallUpdatePayload): Promise<void> => {
  return await invoke('download_and_install_update', { 
    payload: {
      downloadUrl: payload.downloadUrl,
      filename: payload.filename,
      totalBytes: payload.totalBytes,
    } 
  });
};

export const openExternalUrl = async (url: string): Promise<void> => {
  if (!url) return;
  try {
    await invoke('open_external_url', { url });
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
};

// ==========================================
// Database Query Runner & Connection Monitor
// ==========================================

export interface ExecuteDatabaseQueryOptions {
  serverId: string;
  engine: DatabaseEngine;
  database: string;
  query: string;
  credentials?: DatabaseCredentials;
  safeMode?: boolean;
  confirmationToken?: string;
}

export const executeDatabaseQuery = async (opts: ExecuteDatabaseQueryOptions): Promise<DatabaseQueryResult> => {
  return await invoke('execute_database_query', {
    serverId: opts.serverId,
    engine: opts.engine,
    database: opts.database,
    query: opts.query,
    credentials: opts.credentials || null,
    safeMode: opts.safeMode ?? true,
    confirmationToken: opts.confirmationToken || null,
  });
};

export const getDatabaseConnections = async (
  serverId: string,
  engine: DatabaseEngine,
  database?: string,
  credentials?: DatabaseCredentials
): Promise<DatabaseConnectionStats> => {
  return await invoke('get_database_connections', {
    serverId,
    engine,
    database: database || null,
    credentials: credentials || null,
  });
};

export const terminateDatabaseConnection = async (
  serverId: string,
  engine: DatabaseEngine,
  connectionId: string,
  credentials?: DatabaseCredentials,
  confirmationToken?: string
): Promise<string> => {
  return await invoke('terminate_database_connection', {
    serverId,
    engine,
    connectionId,
    credentials: credentials || null,
    confirmationToken: confirmationToken || null,
  });
};

export const getDatabaseSchemaTables = async (
  serverId: string,
  engine: DatabaseEngine,
  database: string,
  credentials?: DatabaseCredentials
): Promise<DatabaseSchemaSummary> => {
  return await invoke('get_database_schema_tables', {
    serverId,
    engine,
    database,
    credentials: credentials || null,
  });
};

export const getTableStructure = async (
  serverId: string,
  engine: DatabaseEngine,
  database: string,
  tableName: string,
  schema?: string,
  credentials?: DatabaseCredentials
): Promise<DatabaseTableStructure> => {
  return await invoke('get_table_structure', {
    serverId,
    engine,
    database,
    tableName,
    schema: schema || null,
    credentials: credentials || null,
  });
};

export const getDatabaseErd = async (
  serverId: string,
  engine: DatabaseEngine,
  database: string,
  credentials?: DatabaseCredentials
): Promise<DatabaseErdGraph> => {
  return await invoke('get_database_erd', {
    serverId,
    engine,
    database,
    credentials: credentials || null,
  });
};

export const getRedisKeys = async (
  serverId: string,
  database: string,
  pattern?: string,
  limit?: number,
  credentials?: DatabaseCredentials
): Promise<RedisKeyEntry[]> => {
  return await invoke('get_redis_keys', {
    serverId,
    database,
    pattern: pattern || '*',
    limit: limit || 100,
    credentials: credentials || null,
  });
};

export const getRedisKeyValue = async (
  serverId: string,
  database: string,
  key: string,
  credentials?: DatabaseCredentials
): Promise<RedisKeyValue> => {
  return await invoke('get_redis_key_value', {
    serverId,
    database,
    key,
    credentials: credentials || null,
  });
};

// ==========================================
// Crontab & Scheduled Automation Manager
// ==========================================

export const listServerCronJobs = async (serverId: string): Promise<CronJobItem[]> => {
  return await invoke('list_server_cron_jobs', { serverId });
};

export const saveServerCronJob = async (
  serverId: string,
  job: SaveCronJobPayload,
  confirmationToken?: string
): Promise<CronJobItem> => {
  return await invoke('save_server_cron_job', {
    serverId,
    job,
    confirmationToken: confirmationToken || null,
  });
};

export const toggleServerCronJob = async (
  serverId: string,
  jobId: string,
  enabled: boolean
): Promise<boolean> => {
  return await invoke('toggle_server_cron_job', {
    serverId,
    jobId,
    enabled,
  });
};

export const deleteServerCronJob = async (
  serverId: string,
  jobId: string,
  confirmationToken?: string
): Promise<boolean> => {
  return await invoke('delete_server_cron_job', {
    serverId,
    jobId,
    confirmationToken: confirmationToken || null,
  });
};

export const runCronJobNow = async (
  serverId: string,
  command: string
): Promise<CronRunResult> => {
  return await invoke('run_cron_job_now', {
    serverId,
    command,
  });
};

// Historical Metrics & Process Top Consumers
export const getMetricsHistory = async (
  serverId: string,
  timeRange: MetricsHistoryRange = '1h'
): Promise<MetricPoint[]> => {
  return await invoke('get_metrics_history', { serverId, timeRange });
};

export const recordMetricPoint = async (
  serverId: string,
  cpuPct: number,
  ramPct: number,
  diskPct: number,
  load1m: number
): Promise<void> => {
  return await invoke('record_metric_point', {
    serverId,
    cpuPct,
    ramPct,
    diskPct,
    load1m,
  });
};

export const getTopProcesses = async (
  serverId: string,
  sortBy: ProcessSortBy = 'cpu',
  limit: number = 35
): Promise<ProcessItem[]> => {
  return await invoke('get_top_processes', {
    serverId,
    sortBy,
    limit,
  });
};

export const killServerProcess = async (
  serverId: string,
  pid: number,
  signal: 'SIGTERM' | 'SIGKILL' | 'SIGHUP' = 'SIGTERM',
  confirmationToken?: string
): Promise<string> => {
  return await invoke('kill_server_process', {
    serverId,
    pid,
    signal,
    confirmationToken: confirmationToken || null,
  });
};

// Server Provisioning & Bootstrap Engine (Zero Docker)
export const generateProvisionScript = async (plan: ProvisionPlan): Promise<string> => {
  return await invoke('generate_provision_script', { plan });
};

export const startServerProvisioning = async (plan: ProvisionPlan): Promise<ProvisionSessionInfo> => {
  return await invoke('start_server_provisioning', { plan });
};

export const cancelServerProvisioning = async (sessionId: string): Promise<void> => {
  return await invoke('cancel_server_provisioning', { sessionId });
};

export const getProvisionHistory = async (serverId?: string): Promise<ProvisionRecord[]> => {
  return await invoke('get_provision_history', { serverId: serverId || null });
};

// ==========================================
// Cloudflare Edge, DDoS, WAF, Free SSL & Caching
// ==========================================

export interface CloudflareAccount {
  id: string;
  label: string;
  cf_account_id?: string | null;
  email?: string | null;
  has_token: boolean;
  created_at: string;
  updated_at: string;
}

export interface SaveCloudflareAccountOptions {
  id?: string;
  label: string;
  api_token: string;
  cf_account_id?: string;
  email?: string;
}

export interface CloudflareZone {
  id: string;
  name: string;
  status: string;
  paused: boolean;
  plan_name: string;
  name_servers: string[];
}

export interface CloudflareDnsRecord {
  id: string;
  record_type: string;
  name: string;
  content: string;
  proxied: boolean;
  proxiable: boolean;
  ttl: number;
}

export interface CloudflareWafRule {
  id: string;
  ruleset_id: string;
  description: string;
  expression: string;
  action: string;
  enabled: boolean;
}

export interface CloudflareZoneOverview {
  zone_id: string;
  dns_records: CloudflareDnsRecord[];
  settings: Record<string, any>;
  waf_ruleset_id?: string | null;
  waf_rules: CloudflareWafRule[];
  waf_error?: string | null;
}

export const listCloudflareAccounts = async (): Promise<CloudflareAccount[]> => {
  return await invoke('list_cloudflare_accounts');
};

export const saveCloudflareAccount = async (
  options: SaveCloudflareAccountOptions
): Promise<CloudflareAccount> => {
  return await invoke('save_cloudflare_account', { options });
};

export const deleteCloudflareAccount = async (accountId: string): Promise<void> => {
  return await invoke('delete_cloudflare_account', { accountId });
};

export const listCloudflareZones = async (accountId: string): Promise<CloudflareZone[]> => {
  return await invoke('list_cloudflare_zones', { accountId });
};

export const getCloudflareZoneOverview = async (
  accountId: string,
  zoneId: string
): Promise<CloudflareZoneOverview> => {
  return await invoke('get_cloudflare_zone_overview', { accountId, zoneId });
};

export const updateCloudflareZoneSetting = async (
  accountId: string,
  zoneId: string,
  settingId: string,
  value: unknown
): Promise<unknown> => {
  return await invoke('update_cloudflare_zone_setting', { accountId, zoneId, settingId, value });
};

export const toggleCloudflareDnsProxy = async (
  accountId: string,
  zoneId: string,
  recordId: string,
  proxied: boolean
): Promise<void> => {
  return await invoke('toggle_cloudflare_dns_proxy', { accountId, zoneId, recordId, proxied });
};

export const upsertCloudflareDnsRecord = async (
  accountId: string,
  zoneId: string,
  recordType: string,
  name: string,
  content: string,
  proxied: boolean
): Promise<void> => {
  return await invoke('upsert_cloudflare_dns_record', {
    accountId,
    zoneId,
    recordType,
    name,
    content,
    proxied,
  });
};

export const purgeCloudflareCache = async (
  accountId: string,
  zoneId: string,
  purgeEverything: boolean,
  files?: string[]
): Promise<void> => {
  return await invoke('purge_cloudflare_cache', {
    accountId,
    zoneId,
    purgeEverything,
    files: files || null,
  });
};

export const applyCloudflarePreset = async (
  accountId: string,
  zoneId: string,
  preset: 'recommended_free' | 'under_attack' | 'normal_ddos' | 'dev_bypass'
): Promise<string> => {
  return await invoke('apply_cloudflare_preset', { accountId, zoneId, preset });
};

export const deployCloudflareWafPreset = async (
  accountId: string,
  zoneId: string,
  preset: 'sqli_xss_traversal' | 'bad_bots_scanners' | 'api_auth_challenge' | 'challenge_countries',
  countries?: string[]
): Promise<string> => {
  return await invoke('deploy_cloudflare_waf_preset', {
    accountId,
    zoneId,
    preset,
    countries: countries || null,
  });
};

export const deleteCloudflareWafRule = async (
  accountId: string,
  zoneId: string,
  rulesetId: string,
  ruleId: string
): Promise<void> => {
  return await invoke('delete_cloudflare_waf_rule', { accountId, zoneId, rulesetId, ruleId });
};

export const syncNginxCloudflareRealIp = async (serverId: string): Promise<string> => {
  return await invoke('sync_nginx_cloudflare_real_ip', { serverId });
};

// ==========================================
// Smart Polyglot Project & Tech-Stack Scanner
// ==========================================

export interface DiscoveredProject {
  path: string;
  project_root: string;
  name: string;
  stack: 'turborepo' | 'nextjs' | 'nestjs' | 'vite' | 'node' | 'python' | 'go' | 'rust' | 'docker' | string;
  package_mgr: string;
  git_branch: string;
  is_git_repo: boolean;
  has_prisma: boolean;
  recommended_profile: string;
  suggested_pm2_name: string;
}

export const scanRemoteProjects = async (
  serverId: string,
  basePath?: string
): Promise<DiscoveredProject[]> => {
  return await invoke('scan_remote_projects', {
    serverId,
    basePath: basePath || null,
  });
};

export const configureServerGithubPat = async (
  serverId: string,
  githubToken: string
): Promise<string> => {
  return await invoke('configure_server_github_pat', { serverId, githubToken });
};

export const generateServerGithubSshKey = async (serverId: string): Promise<string> => {
  return await invoke('generate_server_github_ssh_key', { serverId });
};

export const convertRepoRemoteToSsh = async (
  serverId: string,
  repoPath: string
): Promise<string> => {
  return await invoke('convert_repo_remote_to_ssh', { serverId, repoPath });
};

// ==========================================
// 1-Click Live -> Staging Database Sync
// ==========================================

export interface SyncDbToStagingOptions {
  source_server_id: string;
  target_server_id: string;
  engine: 'postgres' | 'mysql';
  source_db: string;
  target_db: string;
  source_user?: string;
  source_password?: string;
  source_host?: string;
  source_port?: number;
  target_user?: string;
  target_password?: string;
  target_host?: string;
  target_port?: number;
  create_staging_safety_backup?: boolean;
  drop_and_recreate_target?: boolean;
  exclude_tables?: string[];
  post_sync_sql?: string;
}

export interface SyncDbToStagingResult {
  success: boolean;
  bytes_transferred: number;
  safety_backup_path?: string | null;
  duration_ms: number;
  logs: string[];
}

export const syncLiveDbToStaging = async (
  options: SyncDbToStagingOptions
): Promise<SyncDbToStagingResult> => {
  return await invoke('sync_live_db_to_staging', { options });
};

export const getBackupScheduleLog = async (
  serverId: string,
  scheduleId: string
): Promise<string> => {
  return await invoke('get_backup_schedule_log', { serverId, scheduleId });
};

// ==========================================
// Terminal Root Elevation (sudo -i) & Password Helpers
// ==========================================

export interface ElevateTerminalResult {
  already_root: boolean;
  used_stored_password: boolean;
}

export const elevateTerminalSudo = async (
  serverId: string,
  sessionId: string
): Promise<ElevateTerminalResult> => {
  return await invoke('elevate_terminal_sudo', { serverId, sessionId });
};

export const getServerTerminalPassword = async (
  serverId: string
): Promise<string | null> => {
  return await invoke('get_server_terminal_password', { serverId });
};

export const saveServerSudoPassword = async (
  serverId: string,
  sudoPassword: string
): Promise<void> => {
  return await invoke('save_server_sudo_password', { serverId, sudoPassword });
};






// ==========================================
// Immutable Releases, Instant Rollback & Temp Cleanup
// ==========================================

export interface AppRelease {
  id: string;
  commit: string;
  branch: string;
  message: string;
  artifact: string;
  created_at: string;
  size_mb: number;
  is_current: boolean;
}

export interface ReleaseOverview {
  releases: AppRelease[];
  stale_temp_mb: number;
  has_legacy_bak: boolean;
  disk_free_mb: number;
  disk_used_pct: number;
}

export interface CleanupResult {
  reclaimed_mb: number;
  disk_free_mb: number;
  message: string;
}

export const listAppReleases = async (
  serverId: string,
  repoPath: string
): Promise<ReleaseOverview> => {
  return await invoke('list_app_releases', { serverId, repoPath });
};

export const rollbackAppRelease = async (
  serverId: string,
  repoPath: string,
  pm2Name: string,
  releaseId: string,
  applicationId?: string
): Promise<string> => {
  return await invoke('rollback_app_release', {
    serverId,
    repoPath,
    pm2Name,
    releaseId,
    applicationId: applicationId || null,
  });
};

export const cleanupBuildArtifacts = async (
  serverId: string,
  repoPath: string,
  keepReleases?: number
): Promise<CleanupResult> => {
  return await invoke('cleanup_build_artifacts', {
    serverId,
    repoPath,
    keepReleases: keepReleases ?? 3,
  });
};

// ==========================================
// Instant Mail Server (Postfix + Dovecot + OpenDKIM)
// ==========================================

export interface MailboxInfo {
  email: string;
  domain: string;
  username: string;
  size_mb: number;
}

export interface MailDnsRecord {
  record_type: string;
  host: string;
  value: string;
  priority: number | null;
  note: string;
}

export interface MailServerStatus {
  installed: boolean;
  postfix_status: string;
  dovecot_status: string;
  opendkim_status: string;
  domain: string;
  mail_hostname: string;
  server_ip: string;
  has_tls_cert: boolean;
  tls_cert_path: string;
  queue_count: number;
  dkim_selector: string;
  dkim_public_record: string;
  domains: string[];
  relay_host: string;
  webmail_url: string;
  fail2ban_mail_active: boolean;
  mailboxes: MailboxInfo[];
  dns_records: MailDnsRecord[];
}

export interface InstallMailServerOptions {
  domain: string;
  mail_hostname: string;
  admin_email: string;
  admin_password: string;
  open_firewall: boolean;
  issue_ssl: boolean;
}

export interface MailInstallResult {
  success: boolean;
  message: string;
  log: string;
  status: MailServerStatus;
}

export const getMailServerStatus = async (serverId: string): Promise<MailServerStatus> => {
  return await invoke('get_mail_server_status', { serverId });
};

export const installMailServer = async (
  serverId: string,
  opts: InstallMailServerOptions
): Promise<MailInstallResult> => {
  return await invoke('install_mail_server', { serverId, opts });
};

export const createMailbox = async (
  serverId: string,
  email: string,
  password: string
): Promise<string> => {
  return await invoke('create_mailbox', { serverId, opts: { email, password } });
};

export const deleteMailbox = async (
  serverId: string,
  email: string,
  purgeData = false
): Promise<string> => {
  return await invoke('delete_mailbox', { serverId, email, purgeData });
};

export const sendTestEmail = async (
  serverId: string,
  fromEmail: string,
  toEmail: string,
  subject?: string,
  body?: string
): Promise<string> => {
  return await invoke('send_test_email', {
    serverId,
    fromEmail,
    toEmail,
    subject: subject || null,
    body: body || null,
  });
};

export const toggleMailServices = async (
  serverId: string,
  action: 'start' | 'stop' | 'restart'
): Promise<string> => {
  return await invoke('toggle_mail_services', { serverId, action });
};

export interface CloudflareMailDnsSyncResult {
  created: number;
  updated: number;
  details: string[];
}

export interface DeliverabilityCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  found: string;
  recommendation: string;
}

export interface DeliverabilityReport {
  score: number;
  port_25_open: boolean;
  checks: DeliverabilityCheck[];
}

export interface MailAlias {
  source: string;
  destination: string;
  is_catchall: boolean;
}

export interface MailLogsAndQueue {
  queue_output: string;
  mail_log: string;
}

export const syncMailDnsToCloudflare = async (
  serverId: string,
  accountId: string,
  zoneId: string
): Promise<CloudflareMailDnsSyncResult> => {
  return await invoke('sync_mail_dns_to_cloudflare', { serverId, accountId, zoneId });
};

export const verifyMailDeliverability = async (
  serverId: string
): Promise<DeliverabilityReport> => {
  return await invoke('verify_mail_deliverability', { serverId });
};

export const listMailAliases = async (serverId: string): Promise<MailAlias[]> => {
  return await invoke('list_mail_aliases', { serverId });
};

export const upsertMailAlias = async (
  serverId: string,
  source: string,
  destination: string
): Promise<string> => {
  return await invoke('upsert_mail_alias', { serverId, source, destination });
};

export const deleteMailAlias = async (
  serverId: string,
  source: string
): Promise<string> => {
  return await invoke('delete_mail_alias', { serverId, source });
};

export const getMailLogsAndQueue = async (serverId: string): Promise<MailLogsAndQueue> => {
  return await invoke('get_mail_logs_and_queue', { serverId });
};

export const flushMailQueue = async (serverId: string): Promise<string> => {
  return await invoke('flush_mail_queue', { serverId });
};

export interface ConfigureSmtpRelayOptions {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
}

export interface AddMailDomainResult {
  domain: string;
  dkim_public_record: string;
  dns_records: MailDnsRecord[];
}

export const installWebmail = async (
  serverId: string,
  webmailDomain: string,
  issueSsl = true
): Promise<string> => {
  return await invoke('install_webmail', { serverId, webmailDomain, issueSsl });
};

export const configureSmtpRelay = async (
  serverId: string,
  opts: ConfigureSmtpRelayOptions
): Promise<string> => {
  return await invoke('configure_smtp_relay', { serverId, opts });
};

export const addMailDomain = async (
  serverId: string,
  newDomain: string
): Promise<AddMailDomainResult> => {
  return await invoke('add_mail_domain', { serverId, newDomain });
};

export const enableMailFail2ban = async (serverId: string): Promise<string> => {
  return await invoke('enable_mail_fail2ban', { serverId });
};

// ==========================================
// Global Disk Guard & 1-Click Server Cleaner
// ==========================================

export interface DiskCategory {
  id: string;
  label: string;
  path_hint: string;
  size_mb: number;
  reclaimable: boolean;
}

export interface DiskGuardReport {
  total_mb: number;
  used_mb: number;
  free_mb: number;
  used_pct: number;
  weekly_auto_clean_enabled: boolean;
  categories: DiskCategory[];
}

export interface ReclaimDiskOptions {
  purge_build_temp: boolean;
  flush_pm2_logs: boolean;
  vacuum_journal: boolean;
  clean_apt_cache: boolean;
  prune_docker: boolean;
  prune_old_releases: boolean;
}

export interface ReclaimDiskResult {
  reclaimed_mb: number;
  free_mb_after: number;
  used_pct_after: number;
  actions_taken: string[];
}

export const inspectServerDiskUsage = async (serverId: string): Promise<DiskGuardReport> => {
  return await invoke('inspect_server_disk_usage', { serverId });
};

export const reclaimServerDisk = async (
  serverId: string,
  opts: ReclaimDiskOptions
): Promise<ReclaimDiskResult> => {
  return await invoke('reclaim_server_disk', { serverId, opts });
};

export const toggleWeeklyDiskGuardCron = async (
  serverId: string,
  enabled: boolean
): Promise<string> => {
  return await invoke('toggle_weekly_disk_guard_cron', { serverId, enabled });
};

// ==========================================
// End-to-End Encrypted Multi-Device Sync (Laptop <-> PC <-> Mobile)
// ==========================================

export interface SyncConfigStatus {
  has_github_token: boolean;
  local_servers: number;
  local_backup_schedules: number;
  local_applications: number;
}

export interface SyncMergeSummary {
  servers_merged: number;
  backup_schedules_merged: number;
  applications_merged: number;
  secrets_restored: number;
  total_rows_merged: number;
  gist_id: string | null;
  message: string;
}

export const getSyncStatus = async (): Promise<SyncConfigStatus> => {
  return await invoke('get_sync_status');
};

export const saveSyncGithubToken = async (githubToken: string): Promise<string> => {
  return await invoke('save_sync_github_token', { githubToken });
};

export const exportEncryptedSyncBundle = async (
  passphrase: string,
  includeSecrets = true
): Promise<string> => {
  return await invoke('export_encrypted_sync_bundle', { passphrase, includeSecrets });
};

export const importEncryptedSyncBundle = async (
  bundleJson: string,
  passphrase: string
): Promise<SyncMergeSummary> => {
  return await invoke('import_encrypted_sync_bundle', { bundleJson, passphrase });
};

export const syncWithGithubGist = async (
  passphrase: string,
  gistId?: string,
  includeSecrets = true
): Promise<SyncMergeSummary> => {
  return await invoke('sync_with_github_gist', {
    passphrase,
    gistId: gistId || null,
    includeSecrets,
  });
};

// ==========================================
// Apache2 VirtualHost & Module Manager
// ==========================================

export interface ApacheSite {
  name: string;
  path: string;
  is_enabled: boolean;
  server_names: string[];
  document_root: string;
  proxy_pass: string;
  has_ssl: boolean;
}

export interface ApacheOverview {
  installed: boolean;
  service_status: string;
  version: string;
  sites: ApacheSite[];
  enabled_modules: string[];
}

export const getApacheStatusAndSites = async (serverId: string): Promise<ApacheOverview> => {
  return await invoke('get_apache_status_and_sites', { serverId });
};

export const getApacheConfig = async (serverId: string, siteName: string): Promise<string> => {
  return await invoke('get_apache_config', { serverId, siteName });
};

export const saveApacheConfig = async (
  serverId: string,
  siteName: string,
  content: string,
  enableAfterSave = true
): Promise<string> => {
  return await invoke('save_apache_config', {
    serverId,
    siteName,
    content,
    enableAfterSave,
  });
};

export const toggleApacheSite = async (
  serverId: string,
  siteName: string,
  enable: boolean
): Promise<string> => {
  return await invoke('toggle_apache_site', { serverId, siteName, enable });
};

export const testApacheConfig = async (serverId: string): Promise<string> => {
  return await invoke('test_apache_config', { serverId });
};

export const reloadApache = async (serverId: string): Promise<string> => {
  return await invoke('reload_apache', { serverId });
};

export const toggleApacheModule = async (
  serverId: string,
  moduleName: string,
  enable: boolean
): Promise<string> => {
  return await invoke('toggle_apache_module', { serverId, moduleName, enable });
};

export const issueApacheSsl = async (serverId: string, domain: string): Promise<string> => {
  return await invoke('issue_apache_ssl', { serverId, domain });
};
