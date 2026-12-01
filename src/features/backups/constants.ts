export interface CronPresetOption {
  id: string;
  label: string;
  expr: string;
  description: string;
}

export const BACKUP_CRON_PRESETS: CronPresetOption[] = [
  {
    id: 'twice_daily_3_15',
    label: 'Twice Daily (3 AM & 3 PM)',
    expr: '0 3,15 * * *',
    description: 'back-up-cron default schedule',
  },
  {
    id: 'twice_daily_2_14',
    label: 'Twice Daily (2 AM & 2 PM)',
    expr: '0 2,14 * * *',
    description: 'Off-peak 12-hour interval',
  },
  {
    id: 'daily_3am',
    label: 'Daily (3:00 AM)',
    expr: '0 3 * * *',
    description: 'Once every night',
  },
  {
    id: 'every_6h',
    label: 'Every 6 Hours',
    expr: '0 */6 * * *',
    description: 'Four snapshots per day',
  },
  {
    id: 'hourly',
    label: 'Hourly',
    expr: '0 * * * *',
    description: 'Top of every hour',
  },
  {
    id: 'weekly',
    label: 'Weekly (Sunday 2 AM)',
    expr: '0 2 * * 0',
    description: 'Weekly archival schedule',
  },
  {
    id: 'custom',
    label: 'Custom Cron Expression',
    expr: '',
    description: 'Standard 5-field Linux cron',
  },
];

export interface TimezoneOption {
  value: string;
  label: string;
}

export const COMMON_BACKUP_TIMEZONES: TimezoneOption[] = [
  { value: 'Asia/Karachi', label: 'Asia/Karachi (PKT, UTC+5)' },
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+4)' },
  { value: 'Asia/Riyadh', label: 'Asia/Riyadh (AST, UTC+3)' },
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST, UTC+5:30)' },
  { value: 'Asia/Dhaka', label: 'Asia/Dhaka (BST, UTC+6)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT, UTC+8)' },
  { value: 'Asia/Tokyo', label: 'Asia/Tokyo (JST, UTC+9)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'Europe/Berlin', label: 'Europe/Berlin (CET/CEST)' },
  { value: 'America/New_York', label: 'America/New_York (EST/EDT)' },
  { value: 'America/Chicago', label: 'America/Chicago (CST/CDT)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PST/PDT)' },
  { value: 'LOCAL', label: 'Server System Local Time' },
];

export function formatBackupTargetBadge(targetType: string): string {
  switch (targetType) {
    case 'all_mysql':
      return 'All MySQL DBs';
    case 'all_postgres':
      return 'All PostgreSQL DBs';
    case 'postgres':
      return 'PostgreSQL DB';
    case 'mysql':
      return 'MySQL DB';
    case 'redis':
      return 'Redis RDB';
    case 'directory':
      return 'Directory';
    case 'custom':
      return 'Custom';
    default:
      return targetType;
  }
}

export function summarizeCloudConfig(provider: string, configJson: string): string {
  try {
    const parsed = JSON.parse(configJson || '{}');
    if (provider === 'dropbox') {
      const mode =
        parsed.auth_mode === 'oauth_refresh' || parsed.has_refresh_token
          ? 'OAuth2 Refresh Token'
          : 'Access Token';
      const folder = parsed.prefix || parsed.path || '/backups';
      return `${mode} • Folder: ${folder}`;
    }
    const ep = parsed.endpoint ? ` • ${parsed.endpoint}` : '';
    const pref = parsed.prefix ? `/${String(parsed.prefix).replace(/^\/+/, '')}` : '';
    return `Bucket: ${parsed.bucket || '—'} (${parsed.region || 'us-east-1'}${pref})${ep}`;
  } catch {
    return provider.toUpperCase();
  }
}
