export type Environment = 'production' | 'staging' | 'dev';
export type ServerStatus = 'online' | 'degraded' | 'offline' | 'unknown';
export type AuthMethod = 'password' | 'private_key' | 'ssh_agent' | 'password_key';
export type SudoMode = 'auto' | 'always' | 'off';

export interface SudoTestResult {
  can_elevate: boolean;
  is_root: boolean;
  method: string;
  sudo_mode: string;
  message: string;
}

export interface CreateCredentialPayload {
  server_id: string;
  auth_method: AuthMethod;
  secret_payload: string;
  key_fingerprint?: string;
  master_password?: string;
}

export interface CredentialMetadata {
  id: string;
  server_id: string;
  auth_method: AuthMethod;
  key_fingerprint?: string;
  created_at: string;
}

export interface CredentialMetadataExtended extends CredentialMetadata {
  server_name: string;
}

export interface WindowsHelloStatus {
  supported: boolean;
  enrolled: boolean;
  enabled: boolean;
}

export interface Server {
  id: string;
  name: string;
  hostname: string;
  ssh_port: number;
  username: string;
  os: string | null;
  provider: string | null;
  environment: Environment;
  description: string | null;
  status: ServerStatus;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
  tags?: string[];
  sudo_mode?: SudoMode;
  has_sudo_password?: boolean;
}

export interface ServerTag {
  server_id: string;
  tag: string;
}

export interface ServerGroup {
  id: string;
  name: string;
  parent_id: string | null;
}

export interface ServerGroupTree extends ServerGroup {
  children: ServerGroupTree[];
  server_ids: string[];
}

export interface UpdateGroupPayload {
  name?: string;
  parent_id?: string | null;
}

export interface Credential {
  id: string;
  server_id: string;
  auth_method: AuthMethod;
  keychain_ref: string;
  key_fingerprint: string | null;
  created_at: string;
}

export interface CreateApplicationOptions {
  server_id: string;
  name: string;
  repo_path?: string;
  pm2_name?: string;
  branch: string;
  package_mgr: string;
  rebuild_profile_id?: string;
}

export interface Application {
  id: string;
  server_id: string;
  name: string;
  repo_path: string | null;
  pm2_name: string | null;
  branch: string;
  package_mgr: string;
  rebuild_profile_id: string | null;
  created_at: string;
}

export interface RebuildStep {
  label: string;
  command: string;
  continue_on_error: boolean;
}

export interface RebuildProfile {
  id: string;
  name: string;
  steps: RebuildStep[];
  is_builtin: boolean;
  created_at: string;
}

export interface Deployment {
  id: string;
  application_id: string;
  commit_hash: string | null;
  branch: string | null;
  status: 'running' | 'success' | 'failed' | 'rolled_back';
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  triggered_by: string | null;
  log_blob: string | null;
}

export interface DeploymentStep {
  id: string;
  deployment_id: string;
  step_order: number;
  label: string;
  command: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  exit_code: number | null;
  output: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface Service {
  id: string;
  server_id: string;
  unit_name: string;
  is_enabled: boolean | null;
  last_status: string | null;
  last_checked_at: string | null;
}

export interface Command {
  id: string;
  server_id: string | null;
  name: string;
  command: string;
  category: string | null;
  icon: string | null;
  is_destructive: boolean;
  created_at: string;
}

export interface EnvVar {
  id: string;
  application_id: string;
  key: string;
  value_encrypted: Uint8Array; // Or base64 string depending on how Rust sends it
  updated_at: string;
}

export interface Backup {
  id: string;
  server_id: string;
  target: string;
  destination: string;
  size_bytes: number | null;
  status: 'running' | 'success' | 'failed';
  created_at: string;
}

export interface ActivityLog {
  id: string;
  server_id: string | null;
  actor: string;
  action: string;
  target: string | null;
  status: 'success' | 'failed';
  detail: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface LogSession {
  id: string;
  application_id: string;
  started_at: string;
  ended_at: string | null;
  file_path: string | null;
}

export interface CreateBackupOptions {
  target_type: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name: string;
  destination_dir?: string;
  custom_command?: string;
}

export interface BackupSchedule {
  id: string;
  server_id: string;
  name: string;
  target_type: 'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom';
  target_name: string;
  cron_expression: string;
  destination_dir: string;
  retention_count: number;
  has_db_password?: boolean;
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

export interface S3ConfigData {
  bucket: string;
  region: string;
  access_key: string;
  secret_key?: string;
  access_key_id?: string;
  secret_access_key?: string;
  endpoint?: string;
  prefix?: string;
  has_secret_key?: boolean;
}

export interface DropboxConfigData {
  auth_mode?: 'oauth_refresh' | 'access_token';
  app_key?: string;
  app_secret?: string;
  refresh_token?: string;
  access_token?: string;
  prefix?: string;
  path?: string;
  clear_access_token?: boolean;
  clear_refresh_token?: boolean;
  clear_app_secret?: boolean;
  has_refresh_token?: boolean;
  has_app_secret?: boolean;
  has_access_token?: boolean;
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
  archive_file: string;
}

export interface NginxSite {
  name: string;
  domains: string[];
  proxy_pass: string | null;
  ssl_enabled: boolean;
  ssl_certificate: string | null;
  is_enabled: boolean;
  file_path: string;
}

export interface SslCertificate {
  domain: string;
  cert_name: string;
  expiry_date: string | null;
  days_remaining: number | null;
  is_valid: boolean;
  issuer?: string | null;
  cert_path?: string | null;
  status_level: 'healthy' | 'expiring_soon' | 'critical' | 'expired';
}

export interface SslOverview {
  certificates: SslCertificate[];
  total_certs: number;
  healthy_count: number;
  expiring_soon_count: number;
  expired_count: number;
  is_auto_renew_timer_active: boolean;
}

export interface IssueCertPayload {
  domain: string;
  email: string;
  staging_test: boolean;
}


export interface AlertRule {
  id: string;
  server_id: string;
  metric: 'cpu' | 'memory' | 'disk' | 'pm2_crash';
  threshold: number;
  operator: 'gt' | 'lt';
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

export interface EvaluateAlertsPayload {
  server_id: string;
  cpu_percent: number;
  memory_percent: number;
  disk_percent: number;
  errored_pm2_count: number;
}

export interface RemoteFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  is_symlink: boolean;
  size: number;
  modified: number;
  permissions: string;
  mode: string;
  owner: string;
  group: string;
  extension: string;
}

export interface RemoteDirectoryListing {
  current_path: string;
  parent_path: string | null;
  entries: RemoteFileEntry[];
  total_files: number;
  total_dirs: number;
  total_size: number;
}

export interface RemoteFileContent {
  path: string;
  content: string;
  size: number;
  is_binary: boolean;
  is_truncated: boolean;
  encoding: string;
}

export interface DownloadedFilePayload {
  filename: string;
  base64_content: string;
  size: number;
  is_archive: boolean;
}

export interface UploadFileChunkPayload {
  serverId: string;
  server_id?: string;
  remoteDir: string;
  remote_dir?: string;
  filename: string;
  uploadId: string;
  upload_id?: string;
  chunkIndex: number;
  chunk_index?: number;
  totalChunks: number;
  total_chunks?: number;
  totalSize: number;
  total_size?: number;
  base64Chunk: string;
  base64_chunk?: string;
}

export interface EnvFileEntry {
  path: string;
  filename: string;
  size: number;
  modified: number;
  app_name?: string | null;
}

export interface EnvVariableItem {
  key: string;
  value: string;
  raw_line: string;
  comment?: string | null;
  is_secret: boolean;
  line_number: number;
}

export interface EnvBackupEntry {
  backup_path: string;
  filename: string;
  size: number;
  modified: number;
  timestamp_str: string;
}

export interface EnvFileDetails {
  path: string;
  raw_content: string;
  items: EnvVariableItem[];
  modified: number;
  size: number;
  backups: EnvBackupEntry[];
}

export interface FleetServerResult {
  server_id: string;
  server_name: string;
  hostname: string;
  environment: string;
  status: 'success' | 'failed' | 'timeout' | 'offline' | string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  duration_ms: number;
}

export interface FleetExecutionSummary {
  total_servers: number;
  successful: number;
  failed: number;
  total_duration_ms: number;
  command: string;
  results: FleetServerResult[];
}

export type DatabaseEngine = 'postgres' | 'mysql' | 'redis' | 'sqlite' | 'mongodb' | 'clickhouse';

export interface DatabaseCredentials {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
}

export interface DatabaseQueryResult {
  columns: string[];
  rows: Record<string, any>[];
  row_count: number;
  execution_time_ms: number;
  affected_rows: number | null;
  raw_output: string;
  is_truncated: boolean;
}

export interface DatabaseConnectionItem {
  id: string;
  database: string;
  user: string;
  client_addr: string;
  state: string;
  query: string;
  duration_seconds: number;
  wait_event: string | null;
}

export interface DatabaseConnectionStats {
  total_connections: number;
  active_connections: number;
  idle_connections: number;
  max_connections_limit: number | null;
  connections: DatabaseConnectionItem[];
}

export interface DatabaseTableInfo {
  name: string;
  schema: string;
  row_estimate: number;
  total_size_pretty: string;
  table_type: string;
}

export interface DatabaseSchemaSummary {
  database: string;
  engine: string;
  tables: DatabaseTableInfo[];
  total_tables: number;
  keyspaces: string[] | null;
}

export interface DatabaseColumnInfo {
  name: string;
  data_type: string;
  nullable: boolean;
  default_value: string | null;
  is_primary_key: boolean;
  extra: string;
}

export interface DatabaseIndexInfo {
  name: string;
  columns: string;
  is_unique: boolean;
  is_primary: boolean;
  index_type: string;
}

export interface DatabaseForeignKeyInfo {
  constraint_name: string;
  column_name: string;
  referenced_table: string;
  referenced_schema: string;
  referenced_column: string;
  on_update: string;
  on_delete: string;
}

export interface DatabaseTableStructure {
  table_name: string;
  schema: string;
  engine: string;
  columns: DatabaseColumnInfo[];
  indexes: DatabaseIndexInfo[];
  foreign_keys: DatabaseForeignKeyInfo[];
  ddl: string;
}

export interface DatabaseErdTable {
  name: string;
  schema: string;
  columns: DatabaseColumnInfo[];
}

export interface DatabaseErdEdge {
  constraint_name: string;
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
}

export interface DatabaseErdGraph {
  database: string;
  engine: string;
  tables: DatabaseErdTable[];
  edges: DatabaseErdEdge[];
}

export interface RedisKeyEntry {
  key: string;
  key_type: string;
  ttl_seconds: number;
}

export interface RedisKeyValue {
  key: string;
  key_type: string;
  ttl_seconds: number;
  value: string;
}

export interface CronJobItem {
  id: string;
  schedule: string;
  command: string;
  comment: string | null;
  enabled: boolean;
  is_system: boolean;
  human_readable: string;
  raw_line: string;
}

export interface SaveCronJobPayload {
  id?: string;
  schedule: string;
  command: string;
  comment?: string;
  enabled: boolean;
}

export interface CronRunResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  duration_ms: number;
  success: boolean;
}

export interface MetricPoint {
  timestamp: string;
  cpu_pct: number;
  ram_pct: number;
  disk_pct: number;
  load_1m: number;
}

export type MetricsHistoryRange = '1h' | '24h' | '7d';

export interface ProcessItem {
  pid: number;
  ppid: number;
  user: string;
  cpu_pct: number;
  mem_pct: number;
  vsz_kb: number;
  rss_kb: number;
  stat: string;
  command: string;
  args: string;
}

export type ProcessSortBy = 'cpu' | 'mem';

// =============================================================================
// Server Provisioning & Bootstrap Engine (Zero Docker)
// =============================================================================

export interface NewServerDetails {
  name: string;
  hostname: string;
  ssh_port: number;
  username: string;
  auth_method: 'password' | 'private_key';
  secret: string;
  master_password_if_needed?: string;
  environment: 'production' | 'staging' | 'dev';
  description?: string;
  tags: string[];
}

export interface ProvisionPlan {
  server_id?: string;
  new_server?: NewServerDetails;

  // User & Hardening
  create_deploy_user: boolean;
  deploy_username: string;
  deploy_public_key?: string;
  disable_root_login: boolean;
  disable_password_auth: boolean;
  server_hostname?: string;
  timezone?: string;
  enable_unattended_upgrades: boolean;

  // Swap Memory Protection
  swap_size_gb: number;
  swappiness: number;

  // Firewall & Security Suite
  enable_ufw: boolean;
  ufw_allow_ports: string[];
  enable_fail2ban: boolean;

  // Runtimes & Essentials
  install_essentials: boolean;
  install_node: boolean;
  node_version: string;
  install_pm2: boolean;
  install_bun: boolean;
  install_python: boolean;

  // Web & SSL
  install_nginx: boolean;
  install_certbot: boolean;

  // Native Database & Cache (Zero Docker)
  database_engine: 'none' | 'postgresql' | 'mariadb' | 'mysql';
  install_redis: boolean;
}

export interface ProvisionStep {
  id: string;
  label: string;
  description: string;
  command: string;
}

export interface ProvisionSessionInfo {
  session_id: string;
  server_id: string;
  server_name: string;
  steps: ProvisionStep[];
}

export interface ProvisionStepEvent {
  session_id: string;
  step_index: number;
  step_id: string;
  label: string;
  status: 'running' | 'success' | 'failed' | 'skipped';
  duration_ms: number;
  exit_code?: number | null;
}

export interface ProvisionLogEvent {
  session_id: string;
  step_index: number;
  text: string;
  is_stderr: boolean;
}

export interface ProvisionCompleteEvent {
  session_id: string;
  server_id: string;
  status: 'success' | 'failed' | 'aborted';
  total_duration_ms: number;
  error?: string | null;
}

export interface ProvisionRecord {
  id: string;
  server_id: string;
  server_name?: string;
  status: string;
  logs: string;
  started_at: string;
  completed_at?: string | null;
}




