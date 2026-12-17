import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { 
  listBackups, 
  createBackup, 
  restoreBackup, 
  deleteBackup, 
  downloadBackup, 
  requestConfirmation, 
  listBackupSchedules,
  createBackupSchedule,
  updateBackupSchedule,
  toggleBackupSchedule,
  deleteBackupSchedule,
  runBackupScheduleNow,
  getBackupScheduleLog,
  listCloudConfigs,
  saveCloudConfig,
  deleteCloudConfig,
  testCloudStorageConnection,
  uploadBackupToCloud,
  downloadBackupFromCloud,
  listServerDatabases,
  type BackupRecord, 
  type CreateBackupOptions,
  type BackupSchedule,
  type CreateBackupScheduleOptions,
  type CloudStorageConfig,
  type SaveCloudStorageConfigOptions
} from '@/lib/tauri-client';
import { 
  Database, 
  FolderArchive, 
  RefreshCw, 
  Trash2, 
  RotateCcw, 
  Plus, 
  CheckCircle2, 
  XCircle, 
  HardDrive, 
  Loader2, 
  AlertTriangle,
  Download,
  Zap,
  Calendar,
  Clock,
  Cloud,
  CloudUpload,
  Play,
  ShieldCheck,
  Check,
  Edit3,
  FileText
} from 'lucide-react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { COMMON_BACKUP_TIMEZONES, formatBackupTargetBadge } from '../constants';
import {
  CloudConfigFields,
  DEFAULT_CLOUD_CONFIG_FORM,
  buildCloudConfigPayload,
  parseCloudConfigIntoForm,
  type CloudConfigFormState,
} from './CloudConfigFields';
import { CloudPathFormatter } from './CloudPathFormatter';

interface BackupsManagerProps {
  serverId: string;
}

type BackupSubTab = 'snapshots' | 'schedules' | 'cloud';

export const BackupsManager: React.FC<BackupsManagerProps> = ({ serverId }) => {
  const navigate = useNavigate();
  const [activeSubTab, setActiveSubTab] = useState<BackupSubTab>('snapshots');

  // --- Snapshots State ---
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [selectedBackup, setSelectedBackup] = useState<BackupRecord | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [creating, setCreating] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // Form State for Ad-hoc Dump
  const [targetType, setTargetType] = useState<'postgres' | 'all_postgres' | 'mysql' | 'all_mysql' | 'redis' | 'directory' | 'custom'>('postgres');
  const [targetName, setTargetName] = useState('');
  const [destinationDir, setDestinationDir] = useState('/var/backups');
  const [dbUser, setDbUser] = useState('');
  const [dbPassword, setDbPassword] = useState('');
  const [dbHost, setDbHost] = useState('');
  const [dbPort, setDbPort] = useState('');
  const [showAdvancedDb, setShowAdvancedDb] = useState(false);
  const [customCommand, setCustomCommand] = useState('');
  const [confirmInput, setConfirmInput] = useState('');

  // Database Discovery State (Ad-hoc Dump)
  const [discoveredDbs, setDiscoveredDbs] = useState<string[]>([]);
  const [loadingDbs, setLoadingDbs] = useState(false);
  const [isCustomTargetName, setIsCustomTargetName] = useState(false);
  const [dbDiscoverError, setDbDiscoverError] = useState<string | null>(null);

  // --- Schedules State ---
  const [schedules, setSchedules] = useState<BackupSchedule[]>([]);
  const [loadingSchedules, setLoadingSchedules] = useState(false);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);

  // Schedule Form State
  const [schedName, setSchedName] = useState('');
  const [schedTargetType, setSchedTargetType] = useState<'postgres' | 'all_postgres' | 'selected_postgres' | 'mysql' | 'all_mysql' | 'selected_mysql' | 'redis' | 'directory' | 'custom'>('postgres');
  const [schedTargetName, setSchedTargetName] = useState('');
  const [schedCloudPathTemplate, setSchedCloudPathTemplate] = useState('{root}/{server}/{datetime}');
  const [schedDumpFormat, setSchedDumpFormat] = useState<'sql' | 'sql.gz'>('sql');
  const [schedCronPreset, setSchedCronPreset] = useState<string>('twice_daily_3_15');
  const [schedCustomCron, setSchedCustomCron] = useState<string>('0 3,15 * * *');
  const [schedTimezone, setSchedTimezone] = useState<string>('Asia/Karachi');
  const [schedDestinationDir, setSchedDestinationDir] = useState('/var/backups');
  const [schedRetention, setSchedRetention] = useState<number>(7);
  const [schedCloudProvider, setSchedCloudProvider] = useState<'none' | 's3' | 'dropbox'>('none');
  const [schedCloudConfigId, setSchedCloudConfigId] = useState<string>('');
  const [schedDeleteLocalAfterUpload, setSchedDeleteLocalAfterUpload] = useState<boolean>(true);
  const [schedCloudRetentionCount, setSchedCloudRetentionCount] = useState<number>(7);
  const [schedOrganizeByServerDate, setSchedOrganizeByServerDate] = useState<boolean>(true);
  const [schedDbUser, setSchedDbUser] = useState('');
  const [schedDbPassword, setSchedDbPassword] = useState('');
  const [schedDbHost, setSchedDbHost] = useState('');
  const [schedDbPort, setSchedDbPort] = useState('');
  const [schedShowAdvancedDb, setSchedShowAdvancedDb] = useState(false);
  const [schedCustomCommand, setSchedCustomCommand] = useState('');

  // Database Discovery State (Schedule)
  const [schedDiscoveredDbs, setSchedDiscoveredDbs] = useState<string[]>([]);
  const [schedLoadingDbs, setSchedLoadingDbs] = useState(false);
  const [schedIsCustomTargetName, setSchedIsCustomTargetName] = useState(false);
  const [schedDbDiscoverError, setSchedDbDiscoverError] = useState<string | null>(null);

  // --- Cloud Storage State ---
  const [cloudConfigs, setCloudConfigs] = useState<CloudStorageConfig[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [editingCloudId, setEditingCloudId] = useState<string | null>(null);
  const [savingCloud, setSavingCloud] = useState(false);
  const [testingCloud, setTestingCloud] = useState(false);

  // Cloud Config Form (shared with System Configuration)
  const [cloudConfigName, setCloudConfigName] = useState('');
  const [cloudForm, setCloudForm] = useState<CloudConfigFormState>(DEFAULT_CLOUD_CONFIG_FORM);

  // Ad-hoc Cloud Upload Modal
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadingBackup, setUploadingBackup] = useState<BackupRecord | null>(null);
  const [uploadCloudConfigId, setUploadCloudConfigId] = useState<string>('');
  const [uploadingToCloud, setUploadingToCloud] = useState(false);

  // Cloud Inspection & Direct Download State
  const [cloudDetailsModalOpen, setCloudDetailsModalOpen] = useState(false);
  const [selectedCloudBackup, setSelectedCloudBackup] = useState<BackupRecord | null>(null);
  const [downloadingCloudId, setDownloadingCloudId] = useState<string | null>(null);

  // Schedule Execution Log Modal State
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [logModalSchedule, setLogModalSchedule] = useState<BackupSchedule | null>(null);
  const [logModalContent, setLogModalContent] = useState('');
  const [loadingLog, setLoadingLog] = useState(false);

  // --- Loaders ---
  const loadBackups = async () => {
    setLoading(true);
    try {
      const data = await listBackups(serverId);
      setBackups(data);
    } catch (err: any) {
      toast.error('Failed to load backups', { description: err.message || String(err) });
    } finally {
      setLoading(false);
    }
  };

  const loadSchedules = async () => {
    setLoadingSchedules(true);
    try {
      const data = await listBackupSchedules(serverId);
      setSchedules(data);
    } catch (err: any) {
      toast.error('Failed to load backup schedules', { description: err.message || String(err) });
    } finally {
      setLoadingSchedules(false);
    }
  };

  const loadCloudConfigs = async () => {
    setLoadingCloud(true);
    try {
      const data = await listCloudConfigs();
      setCloudConfigs(data);
      if (data.length > 0 && !schedCloudConfigId) {
        setSchedCloudConfigId(data[0].id);
      }
      if (data.length > 0 && !uploadCloudConfigId) {
        setUploadCloudConfigId(data[0].id);
      }
    } catch (err: any) {
      toast.error('Failed to load cloud configurations', { description: err.message || String(err) });
    } finally {
      setLoadingCloud(false);
    }
  };

  useEffect(() => {
    loadBackups();
    loadSchedules();
    loadCloudConfigs();
  }, [serverId]);

  const fetchLiveDatabases = async (type: string, isSchedule = false) => {
    const normalizedType =
      type === 'selected_postgres' ? 'postgres' : type === 'selected_mysql' ? 'mysql' : type;
    if (normalizedType !== 'postgres' && normalizedType !== 'mysql' && normalizedType !== 'redis') return;
    if (isSchedule) {
      setSchedLoadingDbs(true);
      setSchedDbDiscoverError(null);
    } else {
      setLoadingDbs(true);
      setDbDiscoverError(null);
    }
    try {
      const dbs = await listServerDatabases(serverId, {
        target_type: normalizedType,
        db_user: (isSchedule ? schedDbUser : dbUser).trim() || undefined,
        db_password: (isSchedule ? schedDbPassword : dbPassword).trim() || undefined,
        db_host: (isSchedule ? schedDbHost : dbHost).trim() || undefined,
        db_port: isSchedule ? (schedDbPort ? Number(schedDbPort) : undefined) : (dbPort ? Number(dbPort) : undefined),
      });
      if (isSchedule) {
        setSchedDiscoveredDbs(dbs);
        if (dbs.length > 0) {
          if (!schedTargetName || !dbs.includes(schedTargetName)) {
            const best = type === 'postgres' ? (dbs.find(d => d !== 'postgres') || dbs[0]) : dbs[0];
            setSchedTargetName(best);
          }
          setSchedIsCustomTargetName(false);
        }
      } else {
        setDiscoveredDbs(dbs);
        if (dbs.length > 0) {
          if (!targetName || !dbs.includes(targetName)) {
            const best = type === 'postgres' ? (dbs.find(d => d !== 'postgres') || dbs[0]) : dbs[0];
            setTargetName(best);
          }
          setIsCustomTargetName(false);
        }
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (isSchedule) {
        setSchedDbDiscoverError(msg);
      } else {
        setDbDiscoverError(msg);
      }
    } finally {
      if (isSchedule) {
        setSchedLoadingDbs(false);
      } else {
        setLoadingDbs(false);
      }
    }
  };

  useEffect(() => {
    if (createModalOpen && (targetType === 'postgres' || targetType === 'mysql' || targetType === 'redis')) {
      fetchLiveDatabases(targetType, false);
    }
  }, [createModalOpen, targetType, serverId]);

  useEffect(() => {
    if (
      scheduleModalOpen &&
      (schedTargetType === 'postgres' ||
        schedTargetType === 'selected_postgres' ||
        schedTargetType === 'mysql' ||
        schedTargetType === 'selected_mysql' ||
        schedTargetType === 'redis')
    ) {
      fetchLiveDatabases(schedTargetType, true);
    }
  }, [scheduleModalOpen, schedTargetType, serverId]);

  // --- Handlers: Snapshots ---
  const handleCreate = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const resolvedTarget =
      targetType === 'all_mysql'
        ? targetName.trim() || 'All MySQL Databases'
        : targetType === 'all_postgres'
          ? targetName.trim() || 'All PostgreSQL Databases'
          : targetName.trim();
    if (!resolvedTarget) {
      toast.error('Please specify a target database name or directory path');
      return;
    }

    setCreating(true);
    try {
      const opts: CreateBackupOptions = {
        target_type: targetType,
        target_name: resolvedTarget,
        destination_dir: destinationDir.trim() || undefined,
        db_user: dbUser.trim() || undefined,
        db_password: dbPassword.trim() || undefined,
        db_host: dbHost.trim() || undefined,
        db_port: dbPort ? parseInt(dbPort, 10) : undefined,
        custom_command: targetType === 'custom' ? customCommand.trim() : undefined,
      };

      const record = await createBackup(serverId, opts);
      toast.success('Backup created successfully', {
        description: `Saved to ${record.destination} (${formatBytes(record.size_bytes || 0)})`,
      });
      setCreateModalOpen(false);
      setTargetName('');
      setDbUser('');
      setDbPassword('');
      setDbHost('');
      setDbPort('');
      setShowAdvancedDb(false);
      loadBackups();
    } catch (err: any) {
      toast.error('Backup creation failed', { description: err.message || String(err) });
    } finally {
      setCreating(false);
    }
  };

  const handleQuickBackup = (type: 'postgres' | 'mysql' | 'redis', defaultName: string) => {
    setTargetType(type);
    setTargetName(defaultName);
    setCreateModalOpen(true);
  };

  const handleDownload = async (backup: BackupRecord) => {
    setDownloadingId(backup.id);
    try {
      const res = await downloadBackup(serverId, backup.id);
      toast.success('Backup downloaded to your PC!', {
        description: `Saved to: ${res.local_path} (${formatBytes(res.bytes_written)})`,
        action: {
          label: 'Copy Path',
          onClick: () => {
            navigator.clipboard.writeText(res.local_path);
            toast.info('Local file path copied to clipboard');
          },
        },
      });
    } catch (err: any) {
      toast.error('Failed to download backup', {
        description: err.message || String(err),
      });
    } finally {
      setDownloadingId(null);
    }
  };

  const handleRestore = async () => {
    if (!selectedBackup) return;
    if (confirmInput.trim() !== 'RESTORE') {
      toast.error('Please type RESTORE to confirm this destructive operation');
      return;
    }

    setRestoring(true);
    try {
      const token = await requestConfirmation(`Restore backup ${selectedBackup.target} on server`, [serverId]);
      await restoreBackup(serverId, selectedBackup.id, token);
      toast.success('Backup restored successfully', {
        description: `Restored ${selectedBackup.target} from ${selectedBackup.destination}`,
      });
      setRestoreModalOpen(false);
      setSelectedBackup(null);
      setConfirmInput('');
    } catch (err: any) {
      toast.error('Restore failed', { description: err.message || String(err) });
    } finally {
      setRestoring(false);
    }
  };

  const handleDelete = async (backup: BackupRecord) => {
    if (!confirm(`Are you sure you want to delete backup for ${backup.target}?`)) return;

    try {
      await deleteBackup(serverId, backup.id);
      toast.success('Backup deleted');
      setBackups(prev => prev.filter(b => b.id !== backup.id));
    } catch (err: any) {
      toast.error('Failed to delete backup', { description: err.message || String(err) });
    }
  };

  // --- Handlers: Schedules ---
  const getCronFromPreset = (preset: string): string => {
    switch (preset) {
      case 'twice_daily_3_15': return '0 3,15 * * *';
      case 'twice_daily': return '0 2,14 * * *';
      case 'daily': return '0 3 * * *';
      case 'every_6h': return '0 */6 * * *';
      case 'hourly': return '0 * * * *';
      case 'weekly': return '0 2 * * 0';
      case 'custom': return schedCustomCron.trim() || '0 3,15 * * *';
      default: return '0 3,15 * * *';
    }
  };

  const formatCronHuman = (cron: string): string => {
    const trimmed = cron.trim();
    if (trimmed === '0 3,15 * * *') return 'Twice Daily (03:00 & 15:00)';
    if (trimmed === '0 2,14 * * *') return 'Twice Daily (02:00 & 14:00)';
    if (trimmed === '0 3 * * *') return 'Daily (03:00)';
    if (trimmed === '0 */6 * * *') return 'Every 6 Hours';
    if (trimmed === '0 * * * *') return 'Hourly';
    if (trimmed === '0 2 * * 0') return 'Weekly (Sunday 02:00)';
    return `Cron: ${trimmed}`;
  };

  const handleCreateSchedule = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!schedName.trim()) {
      toast.error('Please specify a schedule name');
      return;
    }
    const resolvedTarget =
      schedTargetType === 'all_mysql'
        ? schedTargetName.trim() || 'All MySQL Databases'
        : schedTargetType === 'all_postgres'
          ? schedTargetName.trim() || 'All PostgreSQL Databases'
          : schedTargetName.trim();
    if (!resolvedTarget) {
      toast.error('Please specify a target database name or directory path');
      return;
    }

    const cronExpression = getCronFromPreset(schedCronPreset);
    let effectiveCloudConfigId: string | undefined;
    if (schedCloudProvider !== 'none') {
      const matchingConfigs = cloudConfigs.filter(c => c.provider === schedCloudProvider);
      const selectedMatch = matchingConfigs.find(c => c.id === schedCloudConfigId) || matchingConfigs[0];
      if (!selectedMatch) {
        toast.error(`No ${schedCloudProvider.toUpperCase()} storage account configured`, {
          description: 'Please add a cloud account in the "Cloud Storage" tab or System Settings → Cloud Backups.',
        });
        return;
      }
      effectiveCloudConfigId = selectedMatch.id;
    }

    setCreatingSchedule(true);
    try {
      const opts: CreateBackupScheduleOptions = {
        server_id: serverId,
        name: schedName.trim(),
        target_type: schedTargetType,
        target_name: resolvedTarget,
        cron_expression: cronExpression,
        destination_dir: schedDestinationDir.trim() || '/var/backups',
        retention_count: schedRetention,
        cloud_provider: schedCloudProvider,
        cloud_config_id: effectiveCloudConfigId,
        db_user: schedDbUser.trim() || undefined,
        db_password: schedDbPassword.trim() || undefined,
        db_host: schedDbHost.trim() || undefined,
        db_port: schedDbPort ? parseInt(schedDbPort, 10) : undefined,
        custom_command: schedTargetType === 'custom' ? schedCustomCommand.trim() : undefined,
        delete_local_after_upload: schedCloudProvider !== 'none' ? schedDeleteLocalAfterUpload : false,
        cloud_retention_count: schedCloudRetentionCount,
        organize_by_server_date: schedOrganizeByServerDate,
        cloud_path_template: schedCloudPathTemplate.trim() || '{root}/{server}/{datetime}',
        dump_format: schedDumpFormat,
        timezone: schedTimezone,
        enabled: editingScheduleId ? undefined : true,
      };

      const sched = editingScheduleId
        ? await updateBackupSchedule(editingScheduleId, opts)
        : await createBackupSchedule(opts);
      toast.success(editingScheduleId ? 'Server cron schedule updated!' : 'Server cron schedule created!', {
        description: `Autonomous cron job synced on server: ${sched.cron_expression}`,
      });
      setScheduleModalOpen(false);
      setEditingScheduleId(null);
      setSchedName('');
      setSchedTargetName('');
      setSchedDbUser('');
      setSchedDbPassword('');
      setSchedDbHost('');
      setSchedDbPort('');
      setSchedShowAdvancedDb(false);
      loadSchedules();
    } catch (err: any) {
      toast.error(editingScheduleId ? 'Failed to update server schedule' : 'Failed to create server schedule', { description: err.message || String(err) });
    } finally {
      setCreatingSchedule(false);
    }
  };

  const openEditSchedule = (s: BackupSchedule) => {
    setEditingScheduleId(s.id);
    setSchedName(s.name || '');
    setSchedTargetType((s.target_type as any) || 'postgres');
    setSchedTargetName(s.target_name || '');
    const expr = (s.cron_expression || '0 3,15 * * *').trim();
    if (expr === '0 3,15 * * *') setSchedCronPreset('twice_daily_3_15');
    else if (expr === '0 2,14 * * *') setSchedCronPreset('twice_daily_2_14');
    else if (expr === '0 3 * * *') setSchedCronPreset('daily');
    else if (expr === '0 */6 * * *') setSchedCronPreset('every_6h');
    else if (expr === '0 * * * *') setSchedCronPreset('hourly');
    else if (expr === '0 2 * * 0') setSchedCronPreset('weekly');
    else setSchedCronPreset('custom');
    setSchedCustomCron(expr);
    setSchedTimezone(s.timezone || 'Asia/Karachi');
    setSchedDestinationDir(s.destination_dir || '/var/backups');
    setSchedRetention(s.retention_count ?? 7);
    const prov = ((s.cloud_provider || s.storage_provider || 'none').toLowerCase()) as 'none' | 's3' | 'dropbox';
    setSchedCloudProvider(prov);
    setSchedCloudConfigId(s.cloud_config_id || '');
    setSchedDeleteLocalAfterUpload(Boolean(s.delete_local_after_upload));
    setSchedCloudRetentionCount(s.cloud_retention_count ?? 7);
    setSchedOrganizeByServerDate(s.organize_by_server_date ?? true);
    setSchedCloudPathTemplate(s.cloud_path_template || '{root}/{server}/{datetime}');
    setSchedDumpFormat((s.dump_format as 'sql' | 'sql.gz') || 'sql');
    setSchedDbUser(s.db_user || '');
    setSchedDbPassword('');
    setSchedDbHost(s.db_host || '');
    setSchedDbPort(s.db_port ? String(s.db_port) : '');
    setSchedCustomCommand(s.custom_command || '');
    setSchedShowAdvancedDb(Boolean(s.db_user || s.db_host || s.db_port));
    setScheduleModalOpen(true);
  };

  const handleToggleSchedule = async (schedule: BackupSchedule) => {
    const currentEnabled = typeof schedule.enabled === 'boolean' ? schedule.enabled : Boolean(schedule.is_active);
    const newStatus = !currentEnabled;
    try {
      const updated = await toggleBackupSchedule(schedule.id, newStatus, serverId);
      toast.success(newStatus ? 'Schedule enabled in crontab' : 'Schedule paused in crontab');
      setSchedules(prev => prev.map(s => s.id === updated.id ? updated : s));
    } catch (err: any) {
      toast.error('Failed to toggle schedule', { description: err.message || String(err) });
    }
  };

  const handleDeleteSchedule = async (schedule: BackupSchedule) => {
    if (!confirm(`Are you sure you want to remove cron schedule "${schedule.name}" from server?`)) return;

    try {
      await deleteBackupSchedule(schedule.id, serverId);
      toast.success('Schedule removed from server crontab');
      setSchedules(prev => prev.filter(s => s.id !== schedule.id));
    } catch (err: any) {
      toast.error('Failed to delete schedule', { description: err.message || String(err) });
    }
  };

  const handleRunScheduleNow = async (schedule: BackupSchedule) => {
    setRunningScheduleId(schedule.id);
    try {
      const res = await runBackupScheduleNow(schedule.id, serverId);
      const createdPath = res.backup_record?.destination || res.archive_file;
      if (res.success) {
        toast.success(res.message || 'Scheduled backup executed successfully!', {
          description: createdPath
            ? `Archive created: ${createdPath}${res.backup_record?.size_bytes ? ` (${formatBytes(res.backup_record.size_bytes)})` : ''}`
            : (res.output ? res.output.trim().slice(0, 180) : 'Remote backup script completed cleanly.'),
        });
      } else {
        toast.error(res.message || 'Scheduled backup execution failed', {
          description: res.output ? res.output.trim().slice(-300) : 'Review server backup logs for details.',
        });
      }
      await Promise.all([loadSchedules(), loadBackups()]);
    } catch (err: any) {
      toast.error('Schedule execution failed', { description: err.message || String(err) });
    } finally {
      setRunningScheduleId(null);
    }
  };

  const handleViewScheduleLog = async (schedule: BackupSchedule) => {
    setLogModalSchedule(schedule);
    setLogModalOpen(true);
    setLoadingLog(true);
    try {
      const logText = await getBackupScheduleLog(serverId, schedule.id);
      setLogModalContent(logText);
    } catch (err: any) {
      setLogModalContent(`Failed to load cron log: ${err?.message || String(err)}`);
    } finally {
      setLoadingLog(false);
    }
  };

  // --- Handlers: Cloud Storage ---
  const handleTestCloudConnection = async () => {
    const { error, configJson } = buildCloudConfigPayload(cloudForm);
    if (error) {
      toast.error(error);
      return;
    }
    setTestingCloud(true);
    try {
      const res = await testCloudStorageConnection(
        serverId,
        cloudForm.provider,
        configJson,
        editingCloudId || undefined
      );
      if (res.success) {
        toast.success('Connection verified successfully!', { description: res.message });
      } else {
        toast.error('Connection verification failed', { description: res.message });
      }
    } catch (err: any) {
      toast.error('Connection test error', { description: err.message || String(err) });
    } finally {
      setTestingCloud(false);
    }
  };

  const handleSaveCloudConfig = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!cloudConfigName.trim()) {
      toast.error('Please enter a name for this cloud storage configuration');
      return;
    }

    const { error, configJson } = buildCloudConfigPayload(cloudForm);
    if (error) {
      toast.error(error);
      return;
    }

    setSavingCloud(true);
    try {
      const opts: SaveCloudStorageConfigOptions = {
        id: editingCloudId || undefined,
        name: cloudConfigName.trim(),
        provider: cloudForm.provider,
        config_json: configJson,
      };

      await saveCloudConfig(opts);
      toast.success(editingCloudId ? 'Cloud configuration updated in Keychain!' : 'Cloud configuration saved to Keychain!');
      setCloudModalOpen(false);
      setEditingCloudId(null);
      setCloudConfigName('');
      setCloudForm(DEFAULT_CLOUD_CONFIG_FORM);
      loadCloudConfigs();
    } catch (err: any) {
      toast.error('Failed to save cloud configuration', { description: err.message || String(err) });
    } finally {
      setSavingCloud(false);
    }
  };

  const handleDeleteCloudConfig = async (config: CloudStorageConfig) => {
    if (!confirm(`Delete cloud configuration "${config.name}"?`)) return;

    try {
      await deleteCloudConfig(config.id);
      toast.success('Cloud configuration deleted');
      setCloudConfigs(prev => prev.filter(c => c.id !== config.id));
    } catch (err: any) {
      toast.error('Failed to delete cloud config', { description: err.message || String(err) });
    }
  };

  // --- Handlers: Upload Existing Backup to Cloud ---
  const handleOpenUploadModal = (backup: BackupRecord) => {
    setUploadingBackup(backup);
    if (cloudConfigs.length > 0 && !uploadCloudConfigId) {
      setUploadCloudConfigId(cloudConfigs[0].id);
    }
    setUploadModalOpen(true);
  };

  const handleUploadBackupToCloud = async () => {
    if (!uploadingBackup) return;
    if (!uploadCloudConfigId) {
      toast.error('Please select a cloud storage target');
      return;
    }

    setUploadingToCloud(true);
    try {
      const res = await uploadBackupToCloud(serverId, uploadingBackup.id, uploadCloudConfigId);
      toast.success('Backup uploaded to cloud storage!', {
        description: res.remote_path,
        action: {
          label: 'Copy Remote Path',
          onClick: () => {
            navigator.clipboard.writeText(res.remote_path);
            toast.info('Path copied to clipboard');
          },
        },
      });
      setUploadModalOpen(false);
      setUploadingBackup(null);
      loadBackups();
    } catch (err: any) {
      toast.error('Failed to upload backup to cloud', { description: err.message || String(err) });
    } finally {
      setUploadingToCloud(false);
    }
  };

  const handleDownloadFromCloud = async (backup: BackupRecord) => {
    setDownloadingCloudId(backup.id);
    try {
      const res = await downloadBackupFromCloud(serverId, backup.id);
      toast.success('Backup downloaded from cloud storage!', {
        description: `Saved to ${res.local_path} (${formatBytes(res.bytes_written)})`,
      });
    } catch (err: any) {
      toast.error('Failed to download backup from cloud', { description: err.message || String(err) });
    } finally {
      setDownloadingCloudId(null);
    }
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className="space-y-6">
      {/* Top Deck Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-2xl border border-border bg-card shadow-xs">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
              <HardDrive className="h-5 w-5" />
            </div>
            <h2 className="text-xl font-bold tracking-tight text-foreground">Server Backups & Automation</h2>
            <Badge variant="outline" className="text-xs bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/30">
              Server-Native Crontab + S3 / Dropbox
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Live database dumps, server-autonomous cron schedules (e.g. twice daily), automatic local &amp; cloud retention pruning, and direct offsite sync to S3 &amp; Dropbox.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 self-start sm:self-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate('/settings?tab=backups')}
            className="h-8 text-xs border-sky-500/30 text-sky-500 hover:bg-sky-500/10"
          >
            <Cloud className="h-3.5 w-3.5 mr-1.5" />
            Fleet Policy (Settings)
          </Button>

          {/* Global Tab Navigation */}
          <div className="flex items-center p-1 rounded-xl bg-muted/60 border border-border/80">
          <button
            type="button"
            onClick={() => setActiveSubTab('snapshots')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              activeSubTab === 'snapshots'
                ? 'bg-card text-foreground shadow-xs border border-border/60'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <FolderArchive className="h-3.5 w-3.5" />
            <span>Snapshots</span>
            <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-primary/10 text-primary font-mono">
              {backups.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('schedules')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              activeSubTab === 'schedules'
                ? 'bg-card text-foreground shadow-xs border border-border/60'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Calendar className="h-3.5 w-3.5 text-indigo-500" />
            <span>Server Cron Schedules</span>
            {schedules.length > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 font-mono font-bold">
                {schedules.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveSubTab('cloud')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
              activeSubTab === 'cloud'
                ? 'bg-card text-foreground shadow-xs border border-border/60'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Cloud className="h-3.5 w-3.5 text-sky-500" />
            <span>Cloud Storage (S3 / Dropbox)</span>
            {cloudConfigs.length > 0 && (
              <span className="ml-1 px-1.5 py-0.2 rounded-full text-[10px] bg-sky-500/20 text-sky-600 dark:text-sky-400 font-mono font-bold">
                {cloudConfigs.length}
              </span>
            )}
          </button>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* SUB-TAB 1: SNAPSHOTS & DUMPS                                              */}
      {/* ========================================================================= */}
      {activeSubTab === 'snapshots' && (
        <div className="space-y-6">
          {/* Quick Dump Action Bar */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div 
              onClick={() => handleQuickBackup('postgres', 'postgres')}
              className="p-3.5 rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/15 hover:border-blue-500/40 hover:bg-blue-500/10 transition-all cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 text-lg">
                  🐘
                </div>
                <div>
                  <div className="font-semibold text-sm text-foreground group-hover:text-blue-600 dark:group-hover:text-blue-300 transition-colors">
                    Dump PostgreSQL DB
                  </div>
                  <div className="text-xs text-muted-foreground font-mono">pg_dump | gzip</div>
                </div>
              </div>
              <Button size="sm" variant="ghost" className="text-xs text-blue-600 dark:text-blue-300 hover:text-foreground">
                <Zap className="h-3.5 w-3.5 mr-1 text-blue-500" /> Dump
              </Button>
            </div>

            <div 
              onClick={() => handleQuickBackup('mysql', 'mysql')}
              className="p-3.5 rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/15 hover:border-amber-500/40 hover:bg-amber-500/10 transition-all cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 text-lg">
                  🐬
                </div>
                <div>
                  <div className="font-semibold text-sm text-foreground group-hover:text-amber-600 dark:group-hover:text-amber-300 transition-colors">
                    Dump MySQL / MariaDB
                  </div>
                  <div className="text-xs text-muted-foreground font-mono">mysqldump | gzip</div>
                </div>
              </div>
              <Button size="sm" variant="ghost" className="text-xs text-amber-600 dark:text-amber-300 hover:text-foreground">
                <Zap className="h-3.5 w-3.5 mr-1 text-amber-500" /> Dump
              </Button>
            </div>

            <div 
              onClick={() => handleQuickBackup('redis', 'dump.rdb')}
              className="p-3.5 rounded-xl border border-red-500/20 bg-red-500/5 dark:bg-red-950/15 hover:border-red-500/40 hover:bg-red-500/10 transition-all cursor-pointer flex items-center justify-between group"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 text-lg">
                  ⚡
                </div>
                <div>
                  <div className="font-semibold text-sm text-foreground group-hover:text-red-600 dark:group-hover:text-red-300 transition-colors">
                    Snapshot Redis RDB
                  </div>
                  <div className="text-xs text-muted-foreground font-mono">bgsave + copy</div>
                </div>
              </div>
              <Button size="sm" variant="ghost" className="text-xs text-red-600 dark:text-red-300 hover:text-foreground">
                <Zap className="h-3.5 w-3.5 mr-1 text-red-500" /> Dump
              </Button>
            </div>
          </div>

          {/* Action Row */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-foreground">Available Snapshots</span>
              <span className="text-xs text-muted-foreground">({backups.length} archives recorded)</span>
            </div>
            <div className="flex items-center gap-2">
              <Button 
                variant="outline" 
                size="sm" 
                className="border-border text-foreground hover:bg-accent"
                onClick={loadBackups} 
                disabled={loading}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              <Button 
                size="sm" 
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-sm"
                onClick={() => {
                  setTargetType('postgres');
                  setTargetName('');
                  setCreateModalOpen(true);
                }}
              >
                <Plus className="h-4 w-4 mr-1.5" />
                New Ad-Hoc Dump
              </Button>
            </div>
          </div>

          {/* Backups List */}
          {backups.length === 0 && !loading ? (
            <Card className="border-dashed border-border bg-card/40">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <FolderArchive className="h-12 w-12 text-muted-foreground mb-3" />
                <h3 className="font-semibold text-lg text-foreground">No backups found</h3>
                <p className="text-sm text-muted-foreground max-w-md mt-1 mb-4">
                  Take a snapshot of your live PostgreSQL, MySQL, Redis databases, or application files. You can restore them anytime, upload to S3/Dropbox, or download to your PC.
                </p>
                <Button 
                  size="sm" 
                  className="bg-indigo-600 hover:bg-indigo-500 text-white"
                  onClick={() => setCreateModalOpen(true)}
                >
                  <Plus className="h-4 w-4 mr-2" /> Create First Backup
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3.5">
              {backups.map(b => {
                const isDownloading = downloadingId === b.id;

                return (
                  <Card 
                    key={b.id} 
                    className="overflow-hidden border border-border bg-card hover:border-primary/30 transition-all shadow-xs"
                  >
                    <CardContent className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      {/* Left Metadata */}
                      <div className="flex items-center gap-3.5">
                        <div className="p-3 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 rounded-xl shrink-0">
                          {b.destination.includes('pg_') || b.destination.includes('mysql_') || b.destination.includes('redis_') ? (
                            <Database className="h-6 w-6" />
                          ) : (
                            <FolderArchive className="h-6 w-6" />
                          )}
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-base text-foreground">{b.target}</span>
                            {b.status === 'success' && (b.size_bytes && b.size_bytes <= 40) ? (
                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 font-medium" title="Dump produced 0 data bytes">
                                <AlertTriangle className="h-3 w-3" /> Empty (0 B)
                              </span>
                            ) : b.status === 'success' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-medium">
                                <CheckCircle2 className="h-3 w-3" /> Ready
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 font-medium">
                                <XCircle className="h-3 w-3" /> Failed
                              </span>
                            )}
                            {b.cloud_uploaded && (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 font-medium hover:bg-sky-500/20 transition-colors"
                                onClick={() => {
                                  setSelectedCloudBackup(b);
                                  setCloudDetailsModalOpen(true);
                                }}
                                title={b.cloud_remote_path ? `Stored in ${b.cloud_provider?.toUpperCase() || 'Cloud'}: ${b.cloud_remote_path}` : 'Safely Synced to Cloud'}
                              >
                                <Cloud className="h-3 w-3" />
                                <span>{b.cloud_provider === 'dropbox' ? 'Dropbox' : b.cloud_provider === 's3' ? 'S3' : 'Cloud Synced'}</span>
                              </button>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2 font-mono">
                            <span className="px-1.5 py-0.5 rounded bg-muted border border-border text-foreground">
                              {b.destination}
                            </span>
                            <span className="text-muted-foreground/60">•</span>
                            <span className={`font-semibold ${b.size_bytes && b.size_bytes <= 40 ? 'text-amber-600 dark:text-amber-400' : 'text-teal-600 dark:text-teal-400'}`}>
                              {b.size_bytes ? (b.size_bytes <= 40 ? '20 B (Empty dump)' : formatBytes(b.size_bytes)) : 'Size unknown'}
                            </span>
                            <span className="text-muted-foreground/60">•</span>
                            <span className="text-muted-foreground font-sans">{new Date(b.created_at).toLocaleString()}</span>
                          </div>
                        </div>
                      </div>

                      {/* Actions Deck */}
                      <div className="flex items-center flex-wrap gap-2 self-end md:self-center">
                        {/* Cloud Action: See Cloud / From Cloud vs Push to Cloud */}
                        {b.cloud_uploaded ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs border-sky-500/30 bg-sky-500/5 dark:bg-sky-950/20 text-sky-700 dark:text-sky-300 hover:bg-sky-500/15"
                              onClick={() => {
                                setSelectedCloudBackup(b);
                                setCloudDetailsModalOpen(true);
                              }}
                              title="See offsite cloud backup location and replica details"
                            >
                              <Cloud className="h-3.5 w-3.5 mr-1.5 text-sky-500" />
                              See Cloud
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs border-indigo-500/30 bg-indigo-500/5 dark:bg-indigo-950/20 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/15"
                              disabled={downloadingCloudId === b.id}
                              onClick={() => handleDownloadFromCloud(b)}
                              title="Download backup archive directly from offsite cloud storage to PC"
                            >
                              {downloadingCloudId === b.id ? (
                                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                              ) : (
                                <Download className="h-3.5 w-3.5 mr-1.5" />
                              )}
                              {downloadingCloudId === b.id ? 'Downloading...' : 'From Cloud'}
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 text-xs border-sky-500/30 bg-sky-500/5 dark:bg-sky-950/20 text-sky-700 dark:text-sky-300 hover:bg-sky-500/15"
                            disabled={b.status !== 'success'}
                            onClick={() => handleOpenUploadModal(b)}
                            title="Upload directly to Amazon S3 or Dropbox"
                          >
                            <CloudUpload className="h-3.5 w-3.5 mr-1.5" />
                            Push to Cloud
                          </Button>
                        )}

                        {/* Download to Local PC */}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs border-teal-500/30 bg-teal-500/5 dark:bg-teal-950/20 text-teal-700 dark:text-teal-300 hover:bg-teal-500/15"
                          disabled={isDownloading || b.status !== 'success'}
                          onClick={() => handleDownload(b)}
                        >
                          {isDownloading ? (
                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5 mr-1.5" />
                          )}
                          {isDownloading ? 'Downloading...' : 'Download to PC'}
                        </Button>

                        {/* Restore */}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs text-amber-500 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 border-amber-500/30 hover:bg-amber-500/10"
                          onClick={() => {
                            setSelectedBackup(b);
                            setConfirmInput('');
                            setRestoreModalOpen(true);
                          }}
                        >
                          <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                          Restore
                        </Button>

                        {/* Delete */}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 text-muted-foreground hover:text-red-500 hover:bg-red-500/10"
                          onClick={() => handleDelete(b)}
                          title="Delete Backup"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 2: AUTOMATED SERVER CRON SCHEDULES                                */}
      {/* ========================================================================= */}
      {activeSubTab === 'schedules' && (
        <div className="space-y-6">
          <div className="p-4 rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/15 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-indigo-500" />
                <span className="font-semibold text-sm text-foreground">Server-Autonomous Cron Jobs</span>
                <Badge variant="outline" className="text-[10px] bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/30">
                  Remote Crontab Execution
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
                These schedules are created <strong>directly inside the server's crontab</strong> (<code className="font-mono text-foreground">/var/scripts/scc_backup_*.sh</code>). They run autonomously 24/7 on the remote server with automatic retention pruning, even when Server Command Center is closed on your desktop.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button 
                variant="outline" 
                size="sm" 
                className="border-border text-foreground hover:bg-accent"
                onClick={loadSchedules} 
                disabled={loadingSchedules}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${loadingSchedules ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              <Button 
                size="sm" 
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium shadow-sm"
                onClick={() => {
                  setEditingScheduleId(null);
                  setSchedName('');
                  setSchedTargetName('');
                  setSchedCronPreset('twice_daily_3_15');
                  setSchedTimezone('Asia/Karachi');
                  setSchedRetention(7);
                  setSchedCloudRetentionCount(7);
                  setSchedDeleteLocalAfterUpload(true);
                  setSchedOrganizeByServerDate(true);
                  setSchedCloudProvider('none');
                  setScheduleModalOpen(true);
                }}
              >
                <Plus className="h-4 w-4 mr-1.5" />
                New Cron Schedule
              </Button>
            </div>
          </div>

          {/* Schedules List */}
          {schedules.length === 0 && !loadingSchedules ? (
            <Card className="border-dashed border-border bg-card/40">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <Calendar className="h-12 w-12 text-muted-foreground mb-3" />
                <h3 className="font-semibold text-lg text-foreground">No automated schedules configured</h3>
                <p className="text-sm text-muted-foreground max-w-md mt-1 mb-4">
                  Set up automated schedules like <strong>2 backups a day</strong> (e.g. 02:00 and 14:00) or daily backups. The schedule script is installed directly onto the server crontab and executes autonomously.
                </p>
                <Button 
                  size="sm" 
                  className="bg-indigo-600 hover:bg-indigo-500 text-white"
                  onClick={() => setScheduleModalOpen(true)}
                >
                  <Plus className="h-4 w-4 mr-2" /> Add 2x Daily Backup Schedule
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3.5">
              {schedules.map(s => {
                const isRunning = runningScheduleId === s.id;
                const cloudProvider = (s.cloud_provider || s.storage_provider || 'none').toLowerCase();
                const isScheduleEnabled = typeof s.enabled === 'boolean' ? s.enabled : Boolean(s.is_active);
                const scriptDisplayPath = s.remote_script_path || `/var/scripts/scc_backup_${s.id}.sh`;

                return (
                  <Card 
                    key={s.id} 
                    className="overflow-hidden border border-border bg-card hover:border-indigo-500/30 transition-all shadow-xs"
                  >
                    <CardContent className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      {/* Left Side: Schedule Details */}
                      <div className="flex items-start sm:items-center gap-3.5">
                        <div className="p-3 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20 rounded-xl shrink-0 mt-1 sm:mt-0">
                          <Clock className="h-6 w-6" />
                        </div>
                        <div className="space-y-1.5">
                          <div className="flex items-center flex-wrap gap-2">
                            <span className="font-bold text-base text-foreground">{s.name}</span>
                            <Badge variant="outline" className="text-xs bg-muted text-foreground border-border uppercase font-mono">
                              {formatBackupTargetBadge(s.target_type)}
                            </Badge>
                            <Badge className="text-xs bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 font-medium">
                              {formatCronHuman(s.cron_expression)}
                            </Badge>
                            {isScheduleEnabled ? (
                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-medium">
                                <Check className="h-3 w-3" /> Active Crontab
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border font-medium">
                                Paused
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-2 font-mono">
                            <span className="text-foreground font-semibold">Target: {s.target_name}</span>
                            <span className="text-muted-foreground/60">•</span>
                            <span>Cron: <code className="bg-muted px-1 py-0.5 rounded border border-border">{s.cron_expression}</code></span>
                            <span className="text-muted-foreground/60">•</span>
                            <span>Retain: {s.retention_count} dumps</span>
                            <span className="text-muted-foreground/60">•</span>
                            {cloudProvider !== 'none' ? (
                              <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 font-semibold">
                                <Cloud className="h-3 w-3" /> Offsite {cloudProvider.toUpperCase()}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">Local Only</span>
                            )}
                          </div>

                          <div className="text-[11px] text-muted-foreground flex items-center gap-2">
                            <span>Script: <code className="font-mono text-foreground">{scriptDisplayPath}</code></span>
                            {s.last_run_at && (
                              <>
                                <span>•</span>
                                <span>Last Run: {new Date(s.last_run_at).toLocaleString()}</span>
                                <Badge 
                                  variant="outline" 
                                  className={`text-[10px] py-0 px-1.5 ${
                                    s.last_status === 'success' 
                                      ? 'text-emerald-600 border-emerald-500/30 bg-emerald-500/10' 
                                      : s.last_status === 'active' || s.last_status === 'running'
                                      ? 'text-indigo-500 border-indigo-500/30 bg-indigo-500/10'
                                      : 'text-red-500 border-red-500/30 bg-red-500/10'
                                  }`}
                                >
                                  {s.last_status || 'unknown'}
                                </Badge>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right Side: Actions */}
                      <div className="flex items-center gap-3 self-end md:self-center">
                        <div className="flex items-center gap-2 border-r border-border pr-3">
                          <span className="text-xs text-muted-foreground font-medium">
                            {isScheduleEnabled ? 'Active' : 'Paused'}
                          </span>
                          <Switch 
                            checked={isScheduleEnabled}
                            onCheckedChange={() => handleToggleSchedule(s)}
                          />
                        </div>

                        {/* Execute Immediate Run */}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs border-indigo-500/30 bg-indigo-500/5 dark:bg-indigo-950/20 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/15"
                          disabled={isRunning}
                          onClick={() => handleRunScheduleNow(s)}
                          title="Trigger immediate execution of this remote backup script"
                        >
                          {isRunning ? (
                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5 mr-1.5" />
                          )}
                          {isRunning ? 'Running Script...' : 'Run Now'}
                        </Button>

                        <Button
                          variant="outline"
                          size="sm"
                          className={`h-8 text-xs ${
                            s.last_status === 'failed'
                              ? 'border-rose-500/40 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20'
                              : 'border-border text-foreground hover:bg-accent'
                          }`}
                          onClick={() => handleViewScheduleLog(s)}
                          title="View remote cron execution log & failure reason"
                        >
                          <FileText className="h-3.5 w-3.5 mr-1.5" />
                          Log
                        </Button>

                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 text-xs border-border text-foreground hover:bg-accent"
                          onClick={() => openEditSchedule(s)}
                          title="Edit this backup schedule and update remote script & crontab"
                        >
                          <Edit3 className="h-3.5 w-3.5 mr-1.5" />
                          Edit
                        </Button>

                        {/* Delete Schedule */}
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 text-muted-foreground hover:text-red-500 hover:bg-red-500/10"
                          onClick={() => handleDeleteSchedule(s)}
                          title="Remove cron job from server"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 3: CLOUD STORAGE (S3 & DROPBOX)                                    */}
      {/* ========================================================================= */}
      {activeSubTab === 'cloud' && (
        <div className="space-y-6">
          <div className="p-4 rounded-xl border border-sky-500/20 bg-sky-500/5 dark:bg-sky-950/15 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Cloud className="h-4 w-4 text-sky-500" />
                <span className="font-semibold text-sm text-foreground">Offsite Cloud Storage Targets</span>
                <Badge variant="outline" className="text-[10px] bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/30">
                  Amazon S3 & Dropbox
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
                Connect external object storage to protect against catastrophic server failures. Archives are streamed directly from the remote server to your cloud bucket or Dropbox folder without downloading to your local computer.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button 
                variant="outline" 
                size="sm" 
                className="border-border text-foreground hover:bg-accent"
                onClick={loadCloudConfigs} 
                disabled={loadingCloud}
              >
                <RefreshCw className={`h-4 w-4 mr-2 ${loadingCloud ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              <Button 
                size="sm" 
                className="bg-sky-600 hover:bg-sky-500 text-white font-medium shadow-sm"
                onClick={() => {
                  setEditingCloudId(null);
                  setCloudConfigName('');
                  setCloudForm(DEFAULT_CLOUD_CONFIG_FORM);
                  setCloudModalOpen(true);
                }}
              >
                <Plus className="h-4 w-4 mr-1.5" />
                Add Cloud Account
              </Button>
            </div>
          </div>

          {/* Cloud Configs List */}
          {cloudConfigs.length === 0 && !loadingCloud ? (
            <Card className="border-dashed border-border bg-card/40">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <Cloud className="h-12 w-12 text-muted-foreground mb-3" />
                <h3 className="font-semibold text-lg text-foreground">No cloud storage accounts connected</h3>
                <p className="text-sm text-muted-foreground max-w-md mt-1 mb-4">
                  Add an Amazon S3 bucket (or S3-compatible like Cloudflare R2, MinIO, Wasabi) or a Dropbox OAuth2 Refresh Token account to enable offsite disaster recovery for all scheduled backups.
                </p>
                <Button 
                  size="sm" 
                  className="bg-sky-600 hover:bg-sky-500 text-white"
                  onClick={() => {
                    setEditingCloudId(null);
                    setCloudConfigName('');
                    setCloudForm(DEFAULT_CLOUD_CONFIG_FORM);
                    setCloudModalOpen(true);
                  }}
                >
                  <Plus className="h-4 w-4 mr-2" /> Connect S3 or Dropbox
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {cloudConfigs.map(c => {
                let parsed: any = {};
                try {
                  parsed = JSON.parse(c.config_json);
                } catch (e) {}

                return (
                  <Card key={c.id} className="border border-border bg-card hover:border-sky-500/30 transition-all shadow-xs">
                    <CardHeader className="p-4 pb-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2.5">
                          <div className={`p-2 rounded-lg border text-lg ${
                            c.provider === 's3' 
                              ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20' 
                              : 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20'
                          }`}>
                            {c.provider === 's3' ? '🪣' : '📦'}
                          </div>
                          <div>
                            <CardTitle className="text-base font-bold text-foreground">{c.name}</CardTitle>
                            <Badge variant="outline" className="text-[10px] uppercase font-mono mt-0.5">
                              {c.provider === 's3' ? (parsed.endpoint ? 'S3-Compatible (R2/MinIO)' : 'Amazon S3') : 'Dropbox API (Keychain)'}
                            </Badge>
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
                            onClick={() => {
                              setEditingCloudId(c.id);
                              setCloudConfigName(c.name);
                              setCloudForm(parseCloudConfigIntoForm(c.provider, c.config_json));
                              setCloudModalOpen(true);
                            }}
                            title="Edit Configuration"
                          >
                            Edit
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-red-500 hover:bg-red-500/10"
                            onClick={() => handleDeleteCloudConfig(c)}
                            title="Delete Configuration"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="p-4 pt-2 space-y-3">
                      <div className="space-y-1 text-xs font-mono bg-muted/50 p-2.5 rounded-lg border border-border">
                        {c.provider === 's3' ? (
                          <>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Bucket:</span>
                              <span className="font-semibold text-foreground">{parsed.bucket}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Region:</span>
                              <span className="text-foreground">{parsed.region || 'us-east-1'}</span>
                            </div>
                            {parsed.endpoint && (
                              <div className="flex justify-between">
                                <span className="text-muted-foreground">Endpoint:</span>
                                <span className="text-foreground truncate max-w-[200px]" title={parsed.endpoint}>{parsed.endpoint}</span>
                              </div>
                            )}
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Prefix:</span>
                              <span className="text-foreground">{parsed.prefix || '/'}</span>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Auth Mode:</span>
                              <span className="text-foreground">
                                {parsed.auth_mode === 'oauth_refresh' || parsed.has_refresh_token
                                  ? 'OAuth2 Refresh Token (Keychain)'
                                  : 'Access Token (Keychain)'}
                              </span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-muted-foreground">Remote Prefix:</span>
                              <span className="text-foreground">{parsed.prefix || parsed.path || '/backups'}</span>
                            </div>
                          </>
                        )}
                      </div>

                      <div className="flex items-center justify-between text-xs pt-1">
                        <span className="text-[11px] text-muted-foreground">
                          Added {new Date(c.created_at).toLocaleDateString()}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs border-sky-500/30 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10"
                          onClick={async () => {
                            toast.loading('Testing connection via server...', { id: 'test-cloud' });
                            try {
                              const res = await testCloudStorageConnection(serverId, c.provider, '{}', c.id);
                              if (res.success) {
                                toast.success('Connection verified!', { id: 'test-cloud', description: res.message });
                              } else {
                                toast.error('Connection failed', { id: 'test-cloud', description: res.message });
                              }
                            } catch (err: any) {
                              toast.error('Test failed', { id: 'test-cloud', description: err.message || String(err) });
                            }
                          }}
                        >
                          <ShieldCheck className="h-3.5 w-3.5 mr-1" /> Test Probe
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: CREATE LIVE DUMP                                                   */}
      {/* ========================================================================= */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <HardDrive className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
              Create Live Server Backup
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Execute a live database dump or directory snapshot directly on this server.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreate} className="space-y-4 pt-2">
            <div>
              <label className="text-xs font-medium text-foreground">Target Type</label>
              <div className="grid grid-cols-2 gap-2 mt-1.5">
                {[
                  { id: 'all_mysql', label: '🐬 All MySQL DBs' },
                  { id: 'all_postgres', label: '🐘 All PostgreSQL DBs' },
                  { id: 'postgres', label: '🐘 PostgreSQL DB' },
                  { id: 'mysql', label: '🐬 MySQL DB' },
                  { id: 'redis', label: '⚡ Redis RDB' },
                  { id: 'directory', label: '📁 Directory Archive' },
                  { id: 'custom', label: '⚙️ Custom Command' },
                ].map(t => (
                  <Button
                    key={t.id}
                    type="button"
                    variant={targetType === t.id ? 'default' : 'outline'}
                    size="sm"
                    className={`justify-start text-xs h-8 ${
                      targetType === t.id 
                        ? 'bg-indigo-600 text-white hover:bg-indigo-500' 
                        : 'border-border bg-background text-foreground hover:bg-accent'
                    }`}
                    onClick={() => {
                      setTargetType(t.id as any);
                      if (t.id === 'all_mysql') setTargetName('All MySQL Databases');
                      else if (t.id === 'all_postgres') setTargetName('All PostgreSQL Databases');
                      else if (targetName === 'All MySQL Databases' || targetName === 'All PostgreSQL Databases') setTargetName('');
                    }}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
            </div>

            {targetType !== 'all_mysql' && targetType !== 'all_postgres' && (
              <div>
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">
                  {targetType === 'directory' ? 'Absolute Directory Path' : 'Database / Service Name'}
                </label>
                {(targetType === 'postgres' || targetType === 'mysql' || targetType === 'redis') && (
                  <div className="flex items-center gap-2">
                    {loadingDbs ? (
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1 font-mono">
                        <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                        <span>Scanning...</span>
                      </span>
                    ) : discoveredDbs.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const nextState = !isCustomTargetName;
                          setIsCustomTargetName(nextState);
                          if (!nextState && discoveredDbs.length > 0) {
                            setTargetName(discoveredDbs[0]);
                          }
                        }}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-mono"
                      >
                        {isCustomTargetName ? '← Detected list' : '✏️ Custom name'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fetchLiveDatabases(targetType, false)}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 font-mono"
                      >
                        <RefreshCw className="h-2.5 w-2.5" />
                        <span>Scan</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {targetType === 'directory' || targetType === 'custom' || isCustomTargetName || discoveredDbs.length === 0 ? (
                <div className="mt-1 space-y-1">
                  <Input
                    placeholder={
                      targetType === 'directory' 
                        ? '/var/www/my-app' 
                        : targetType === 'postgres' 
                          ? 'e.g. tenant_speed_main_mox1gfsi' 
                          : targetType === 'mysql' 
                            ? 'e.g. my_database' 
                            : 'dump.rdb'
                    }
                    value={targetName}
                    onChange={e => setTargetName(e.target.value)}
                    required
                    className="bg-background border-input text-foreground text-xs font-mono"
                  />
                  {discoveredDbs.length > 0 && isCustomTargetName && (
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                      <span>Custom manual entry</span>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCustomTargetName(false);
                          if (discoveredDbs.length > 0) {
                            setTargetName(discoveredDbs[0]);
                          }
                        }}
                        className="text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        ← Select from {discoveredDbs.length} detected database{discoveredDbs.length > 1 ? 's' : ''}
                      </button>
                    </div>
                  )}
                  {discoveredDbs.length === 0 && !loadingDbs && (targetType === 'postgres' || targetType === 'mysql' || targetType === 'redis') && (
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>No databases detected automatically</span>
                        <button
                          type="button"
                          onClick={() => fetchLiveDatabases(targetType, false)}
                          className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          <span>Retry scan</span>
                        </button>
                      </div>
                      {dbDiscoverError && (
                        <div className="text-[11px] font-mono text-amber-500 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1 break-all">
                          {dbDiscoverError}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-1 space-y-1">
                  <div className="relative">
                    <select
                      value={targetName}
                      onChange={e => {
                        if (e.target.value === '__custom__') {
                          setIsCustomTargetName(true);
                          setTargetName('');
                        } else {
                          setTargetName(e.target.value);
                        }
                      }}
                      className="w-full h-9 px-3 py-1.5 rounded-md border border-input bg-background text-foreground text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 appearance-none cursor-pointer"
                    >
                      <option value="" disabled>-- Select a database --</option>
                      {discoveredDbs.map(db => (
                        <option key={db} value={db}>
                          {targetType === 'postgres' ? '🐘 ' : targetType === 'mysql' ? '🐬 ' : '⚡ '}
                          {db}
                        </option>
                      ))}
                      <option value="__custom__">✏️ Enter custom database name...</option>
                    </select>
                    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground text-xs">
                      ▼
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                    <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>{discoveredDbs.length} database{discoveredDbs.length > 1 ? 's' : ''} detected on server</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => fetchLiveDatabases(targetType, false)}
                      disabled={loadingDbs}
                      className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                    >
                      <RefreshCw className={`h-2.5 w-2.5 ${loadingDbs ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>
              )}

              {targetType === 'postgres' && (
                <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
                  💡 <span className="text-foreground">Auto-connection:</span> Defaults to <code className="text-indigo-600 dark:text-indigo-300 bg-muted px-1 py-0.5 rounded font-mono border border-border">postgres</code> superuser via peer socket auth or auto-detects running PostgreSQL Docker containers.
                </p>
              )}
              </div>
            )}

            {(targetType === 'postgres' || targetType === 'all_postgres' || targetType === 'mysql' || targetType === 'all_mysql') && (
              <div className="border border-border bg-muted/40 rounded-xl p-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setShowAdvancedDb(!showAdvancedDb)}
                  className="text-xs font-medium text-foreground hover:text-primary flex items-center justify-between w-full transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <span>⚙️</span>
                    <span>Advanced DB Connection Credentials (Optional)</span>
                  </span>
                  <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-mono">{showAdvancedDb ? '▲ Hide' : '▼ Configure'}</span>
                </button>
                {showAdvancedDb && (
                  <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-border">
                    <div>
                      <label className="text-[11px] text-muted-foreground">Database User</label>
                      <Input
                        placeholder={targetType === 'postgres' ? 'postgres' : 'root'}
                        value={dbUser}
                        onChange={e => setDbUser(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Database Password</label>
                      <Input
                        type="password"
                        placeholder="••••••••"
                        value={dbPassword}
                        onChange={e => setDbPassword(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Host (default: localhost)</label>
                      <Input
                        placeholder="127.0.0.1"
                        value={dbHost}
                        onChange={e => setDbHost(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Port</label>
                      <Input
                        placeholder={targetType === 'postgres' ? '5432' : '3306'}
                        value={dbPort}
                        onChange={e => setDbPort(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {targetType === 'custom' && (
              <div>
                <label className="text-xs font-medium text-foreground">Custom Backup Command (Use {"{{dest}}"} for output file)</label>
                <Input
                  placeholder="docker exec -t db_container pg_dump -U user db | gzip > {{dest}}"
                  value={customCommand}
                  onChange={e => setCustomCommand(e.target.value)}
                  className="mt-1 font-mono text-xs bg-background border-input text-foreground"
                />
              </div>
            )}

            <div>
              <label className="text-xs font-medium text-foreground">Remote Destination Directory</label>
              <Input
                placeholder="/var/backups"
                value={destinationDir}
                onChange={e => setDestinationDir(e.target.value)}
                className="mt-1 font-mono text-xs bg-background border-input text-foreground"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="ghost" onClick={() => setCreateModalOpen(false)} className="text-muted-foreground hover:text-foreground">
                Cancel
              </Button>
              <Button type="submit" disabled={creating} className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium">
                {creating ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <HardDrive className="h-4 w-4 mr-2" />}
                Run Live Dump
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* MODAL: CREATE SERVER CRON SCHEDULE                                       */}
      {/* ========================================================================= */}
      <Dialog open={scheduleModalOpen} onOpenChange={setScheduleModalOpen}>
        <DialogContent className="max-w-xl bg-card border-border text-foreground max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Calendar className="h-5 w-5 text-indigo-500" />
              {editingScheduleId ? 'Edit Server Backup Schedule' : 'Configure Server-Native Backup Schedule'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Injects a dedicated cron job directly into the server's crontab. The remote server will execute this autonomously according to your interval.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSchedule} className="space-y-4 pt-2">
            <div>
              <label className="text-xs font-medium text-foreground">Schedule Name</label>
              <Input
                placeholder="e.g. Twice Daily Production DB Dump"
                value={schedName}
                onChange={e => setSchedName(e.target.value)}
                required
                className="mt-1 bg-background border-input text-foreground text-xs"
              />
            </div>

            {/* Target Selection */}
            <div>
              <label className="text-xs font-medium text-foreground">Target Type</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1.5">
                {[
                  { id: 'all_mysql', label: '🐬 All MySQL DBs' },
                  { id: 'all_postgres', label: '🐘 All PostgreSQL DBs' },
                  { id: 'selected_mysql', label: '🐬 Selected MySQL DBs' },
                  { id: 'selected_postgres', label: '🐘 Selected PostgreSQL DBs' },
                  { id: 'postgres', label: '🐘 PostgreSQL DB' },
                  { id: 'mysql', label: '🐬 MySQL DB' },
                  { id: 'redis', label: '⚡ Redis RDB' },
                  { id: 'directory', label: '📁 Directory' },
                  { id: 'custom', label: '⚙️ Custom Command' },
                ].map(t => (
                  <Button
                    key={t.id}
                    type="button"
                    variant={schedTargetType === t.id ? 'default' : 'outline'}
                    size="sm"
                    className={`justify-start text-xs h-8 ${
                      schedTargetType === t.id 
                        ? 'bg-indigo-600 text-white hover:bg-indigo-500' 
                        : 'border-border bg-background text-foreground hover:bg-accent'
                    }`}
                    onClick={() => {
                      setSchedTargetType(t.id as any);
                      if (t.id === 'all_mysql') setSchedTargetName('All MySQL Databases');
                      else if (t.id === 'all_postgres') setSchedTargetName('All PostgreSQL Databases');
                      else if (schedTargetName === 'All MySQL Databases' || schedTargetName === 'All PostgreSQL Databases') setSchedTargetName('');
                    }}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
            </div>

            {schedTargetType !== 'all_mysql' && schedTargetType !== 'all_postgres' && (
              <div>
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">
                  {schedTargetType === 'directory'
                    ? 'Absolute Directory Path'
                    : schedTargetType === 'selected_mysql' || schedTargetType === 'selected_postgres'
                      ? 'Databases (master + tenants, comma-separated)'
                      : 'Database / Service Name'}
                </label>
                {(schedTargetType === 'postgres' ||
                  schedTargetType === 'selected_postgres' ||
                  schedTargetType === 'mysql' ||
                  schedTargetType === 'selected_mysql' ||
                  schedTargetType === 'redis') && (
                  <div className="flex items-center gap-2">
                    {schedLoadingDbs ? (
                      <span className="text-[11px] text-muted-foreground flex items-center gap-1 font-mono">
                        <Loader2 className="h-3 w-3 animate-spin text-indigo-500" />
                        <span>Scanning...</span>
                      </span>
                    ) : schedDiscoveredDbs.length > 0 &&
                      schedTargetType !== 'selected_mysql' &&
                      schedTargetType !== 'selected_postgres' ? (
                      <button
                        type="button"
                        onClick={() => {
                          const nextState = !schedIsCustomTargetName;
                          setSchedIsCustomTargetName(nextState);
                          if (!nextState && schedDiscoveredDbs.length > 0) {
                            setSchedTargetName(schedDiscoveredDbs[0]);
                          }
                        }}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline font-mono"
                      >
                        {schedIsCustomTargetName ? '← Detected list' : '✏️ Custom name'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fetchLiveDatabases(schedTargetType, true)}
                        className="text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 font-mono"
                      >
                        <RefreshCw className="h-2.5 w-2.5" />
                        <span>Scan</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {schedTargetType === 'selected_mysql' || schedTargetType === 'selected_postgres' ? (
                <div className="mt-1 space-y-2">
                  <Input
                    placeholder="master_db, tenant_1, tenant_2, tenant_3, tenant_4"
                    value={schedTargetName}
                    onChange={e => setSchedTargetName(e.target.value)}
                    required
                    className="bg-background border-input text-foreground text-xs font-mono"
                  />
                  {schedDiscoveredDbs.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {schedDiscoveredDbs.map(db => {
                        const selectedList = schedTargetName
                          .split(/[\n,;]+/)
                          .map(s => s.trim())
                          .filter(Boolean);
                        const isSelected = selectedList.includes(db);
                        return (
                          <button
                            key={db}
                            type="button"
                            onClick={() => {
                              const next = isSelected
                                ? selectedList.filter(d => d !== db)
                                : [...selectedList, db];
                              setSchedTargetName(next.join(', '));
                            }}
                            className={`px-2 py-1 rounded-md border text-[11px] font-mono transition-colors ${
                              isSelected
                                ? 'border-indigo-500/60 bg-indigo-500/15 text-indigo-300'
                                : 'border-border bg-background text-muted-foreground hover:text-foreground'
                            }`}
                          >
                            {isSelected ? '✓ ' : '+ '}
                            {db}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    !schedLoadingDbs && (
                      <div className="text-[11px] text-muted-foreground">
                        Enter comma-separated DB names or click Scan to pick from detected databases.
                      </div>
                    )
                  )}
                </div>
              ) : schedTargetType === 'directory' || schedTargetType === 'custom' || schedIsCustomTargetName || schedDiscoveredDbs.length === 0 ? (
                <div className="mt-1 space-y-1">
                  <Input
                    placeholder={
                      schedTargetType === 'directory' 
                        ? '/var/www/my-app' 
                        : schedTargetType === 'postgres' 
                          ? 'e.g. tenant_speed_main_mox1gfsi' 
                          : schedTargetType === 'mysql' 
                            ? 'e.g. my_database' 
                            : 'dump.rdb'
                    }
                    value={schedTargetName}
                    onChange={e => setSchedTargetName(e.target.value)}
                    required
                    className="bg-background border-input text-foreground text-xs font-mono"
                  />
                  {schedDiscoveredDbs.length > 0 && schedIsCustomTargetName && (
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                      <span>Custom manual entry</span>
                      <button
                        type="button"
                        onClick={() => {
                          setSchedIsCustomTargetName(false);
                          if (schedDiscoveredDbs.length > 0) {
                            setSchedTargetName(schedDiscoveredDbs[0]);
                          }
                        }}
                        className="text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        ← Select from {schedDiscoveredDbs.length} detected database{schedDiscoveredDbs.length > 1 ? 's' : ''}
                      </button>
                    </div>
                  )}
                  {schedDiscoveredDbs.length === 0 && !schedLoadingDbs && (schedTargetType === 'postgres' || schedTargetType === 'mysql' || schedTargetType === 'redis') && (
                    <div className="space-y-1.5 pt-0.5">
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>No databases detected automatically</span>
                        <button
                          type="button"
                          onClick={() => fetchLiveDatabases(schedTargetType, true)}
                          className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                        >
                          <RefreshCw className="h-2.5 w-2.5" />
                          <span>Retry scan</span>
                        </button>
                      </div>
                      {schedDbDiscoverError && (
                        <div className="text-[11px] font-mono text-amber-500 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-1 break-all">
                          {schedDbDiscoverError}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mt-1 space-y-1">
                  <div className="relative">
                    <select
                      value={schedTargetName}
                      onChange={e => {
                        if (e.target.value === '__custom__') {
                          setSchedIsCustomTargetName(true);
                          setSchedTargetName('');
                        } else {
                          setSchedTargetName(e.target.value);
                        }
                      }}
                      className="w-full h-9 px-3 py-1.5 rounded-md border border-input bg-background text-foreground text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 appearance-none cursor-pointer"
                    >
                      <option value="" disabled>-- Select a database --</option>
                      {schedDiscoveredDbs.map(db => (
                        <option key={db} value={db}>
                          {schedTargetType === 'postgres' ? '🐘 ' : schedTargetType === 'mysql' ? '🐬 ' : '⚡ '}
                          {db}
                        </option>
                      ))}
                      <option value="__custom__">✏️ Enter custom database name...</option>
                    </select>
                    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground text-xs">
                      ▼
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                    <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>{schedDiscoveredDbs.length} database{schedDiscoveredDbs.length > 1 ? 's' : ''} detected on server</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => fetchLiveDatabases(schedTargetType, true)}
                      disabled={schedLoadingDbs}
                      className="text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                    >
                      <RefreshCw className={`h-2.5 w-2.5 ${schedLoadingDbs ? 'animate-spin' : ''}`} />
                      <span>Refresh</span>
                    </button>
                  </div>
                </div>
              )}
              </div>
            )}

            {(schedTargetType === 'postgres' ||
              schedTargetType === 'selected_postgres' ||
              schedTargetType === 'all_postgres' ||
              schedTargetType === 'mysql' ||
              schedTargetType === 'selected_mysql' ||
              schedTargetType === 'all_mysql') && (
              <div className="border border-border bg-muted/40 rounded-xl p-3 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setSchedShowAdvancedDb(!schedShowAdvancedDb)}
                  className="text-xs font-medium text-foreground hover:text-primary flex items-center justify-between w-full transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <span>⚙️</span>
                    <span>Advanced DB Connection Credentials (Optional)</span>
                  </span>
                  <span className="text-[10px] text-indigo-600 dark:text-indigo-400 font-mono">
                    {schedShowAdvancedDb ? '▲ Hide' : '▼ Configure'}
                  </span>
                </button>
                {schedShowAdvancedDb && (
                  <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-border">
                    <div>
                      <label className="text-[11px] text-muted-foreground">Database User</label>
                      <Input
                        placeholder={schedTargetType === 'postgres' ? 'postgres' : 'root'}
                        value={schedDbUser}
                        onChange={e => setSchedDbUser(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Database Password</label>
                      <Input
                        type="password"
                        placeholder="••••••••"
                        value={schedDbPassword}
                        onChange={e => setSchedDbPassword(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Host</label>
                      <Input
                        placeholder="127.0.0.1"
                        value={schedDbHost}
                        onChange={e => setSchedDbHost(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Port</label>
                      <Input
                        placeholder={schedTargetType === 'postgres' ? '5432' : '3306'}
                        value={schedDbPort}
                        onChange={e => setSchedDbPort(e.target.value)}
                        className="mt-1 h-8 text-xs bg-background border-input text-foreground font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {schedTargetType === 'custom' && (
              <div>
                <label className="text-xs font-medium text-foreground">Custom Script / Command (Use {"{{dest}}"} for output archive path)</label>
                <Input
                  placeholder="docker exec -t db_container pg_dump -U user db | gzip > {{dest}}"
                  value={schedCustomCommand}
                  onChange={e => setSchedCustomCommand(e.target.value)}
                  className="mt-1 font-mono text-xs bg-background border-input text-foreground"
                  required
                />
              </div>
            )}

            <div>
              <label className="text-xs font-medium text-foreground">Remote Destination Directory</label>
              <Input
                placeholder="/var/backups"
                value={schedDestinationDir}
                onChange={e => setSchedDestinationDir(e.target.value)}
                className="mt-1 font-mono text-xs bg-background border-input text-foreground"
              />
            </div>

            {/* Cron Frequency Presets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">Execution Interval (Server Crontab)</label>
                <span className="text-[11px] font-mono text-indigo-500 font-semibold">
                  {getCronFromPreset(schedCronPreset)}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {/* 2x Daily (back-up-cron default 3 AM / 3 PM) */}
                <div 
                  onClick={() => setSchedCronPreset('twice_daily_3_15')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'twice_daily_3_15'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground flex items-center gap-1.5">
                      ⭐ 2x Daily (3 AM / 3 PM)
                    </span>
                    <Badge variant="outline" className="text-[10px] font-mono bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border-indigo-500/30">
                      0 3,15 * * *
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Matches back-up-cron twice-daily schedule in selected timezone.
                  </p>
                </div>

                {/* 2x Daily 2 AM / 2 PM */}
                <div 
                  onClick={() => setSchedCronPreset('twice_daily')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'twice_daily'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground flex items-center gap-1.5">
                      🕛 2x Daily (2 AM / 2 PM)
                    </span>
                    <Badge variant="outline" className="text-[10px] font-mono">
                      0 2,14 * * *
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Runs every 12 hours at 02:00 and 14:00.
                  </p>
                </div>

                {/* Daily */}
                <div 
                  onClick={() => setSchedCronPreset('daily')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'daily'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground">🌙 Once Daily</span>
                    <Badge variant="outline" className="text-[10px] font-mono">0 3 * * *</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Runs nightly at 03:00 server time.
                  </p>
                </div>

                {/* Every 6 Hours */}
                <div 
                  onClick={() => setSchedCronPreset('every_6h')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'every_6h'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground">🔄 Every 6 Hours</span>
                    <Badge variant="outline" className="text-[10px] font-mono">0 */6 * * *</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Runs at 00:00, 06:00, 12:00, and 18:00.
                  </p>
                </div>

                {/* Hourly */}
                <div 
                  onClick={() => setSchedCronPreset('hourly')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'hourly'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground">⚡ Hourly</span>
                    <Badge variant="outline" className="text-[10px] font-mono">0 * * * *</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Runs at minute 0 of every hour.
                  </p>
                </div>

                {/* Weekly */}
                <div 
                  onClick={() => setSchedCronPreset('weekly')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'weekly'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground">📅 Weekly</span>
                    <Badge variant="outline" className="text-[10px] font-mono">0 2 * * 0</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Runs every Sunday at 02:00.
                  </p>
                </div>

                {/* Custom */}
                <div 
                  onClick={() => setSchedCronPreset('custom')}
                  className={`p-3 rounded-xl border cursor-pointer transition-all ${
                    schedCronPreset === 'custom'
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                      : 'border-border bg-card/60 hover:border-border/90'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-xs text-foreground">⚙️ Custom Cron</span>
                    <Badge variant="outline" className="text-[10px] font-mono">Custom</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Enter raw 5-field cron syntax.
                  </p>
                </div>
              </div>

              {schedCronPreset === 'custom' && (
                <div className="pt-2">
                  <Input 
                    placeholder="e.g. 30 1,13 * * *"
                    value={schedCustomCron}
                    onChange={e => setSchedCustomCron(e.target.value)}
                    className="font-mono text-xs bg-background border-input text-foreground"
                    required
                  />
                </div>
              )}
            </div>

            {/* Local Retention Count */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">Local Server Retention</label>
                <span className="text-xs font-mono text-muted-foreground">Keep latest {schedRetention} backups</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {[7, 14, 30, 60].map(cnt => (
                  <Button
                    key={cnt}
                    type="button"
                    variant={schedRetention === cnt ? 'default' : 'outline'}
                    size="sm"
                    className={`text-xs h-8 ${
                      schedRetention === cnt 
                        ? 'bg-indigo-600 text-white hover:bg-indigo-500' 
                        : 'border-border bg-background text-foreground hover:bg-accent'
                    }`}
                    onClick={() => setSchedRetention(cnt)}
                  >
                    Keep {cnt}
                  </Button>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Older local archives beyond this count will be automatically purged by the script to avoid filling server disk space.
              </p>
            </div>

            {/* Cloud Offsite Upload Toggle */}
            <div className="border border-border bg-muted/40 rounded-xl p-3 space-y-2.5">
              <label className="text-xs font-medium text-foreground flex items-center gap-1.5">
                <Cloud className="h-4 w-4 text-sky-500" />
                <span>Offsite Cloud Sync (Amazon S3 / Dropbox)</span>
              </label>

              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant={schedCloudProvider === 'none' ? 'default' : 'outline'}
                  size="sm"
                  className={`text-xs h-8 ${
                    schedCloudProvider === 'none' 
                      ? 'bg-zinc-800 text-white' 
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                  onClick={() => setSchedCloudProvider('none')}
                >
                  None (Local Only)
                </Button>
                <Button
                  type="button"
                  variant={schedCloudProvider === 's3' ? 'default' : 'outline'}
                  size="sm"
                  className={`text-xs h-8 ${
                    schedCloudProvider === 's3' 
                      ? 'bg-amber-600 text-white hover:bg-amber-500' 
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                  onClick={() => {
                    setSchedCloudProvider('s3');
                    const match = cloudConfigs.find(c => c.provider === 's3');
                    setSchedCloudConfigId(match?.id || '');
                  }}
                >
                  Amazon S3 / R2
                </Button>
                <Button
                  type="button"
                  variant={schedCloudProvider === 'dropbox' ? 'default' : 'outline'}
                  size="sm"
                  className={`text-xs h-8 ${
                    schedCloudProvider === 'dropbox' 
                      ? 'bg-blue-600 text-white hover:bg-blue-500' 
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                  onClick={() => {
                    setSchedCloudProvider('dropbox');
                    const match = cloudConfigs.find(c => c.provider === 'dropbox');
                    setSchedCloudConfigId(match?.id || '');
                  }}
                >
                  Dropbox
                </Button>
              </div>

              {schedCloudProvider !== 'none' && (
                <div className="space-y-3 pt-2 border-t border-border">
                  <div>
                    <label className="text-[11px] text-muted-foreground">Select Cloud Storage Account</label>
                    {cloudConfigs.filter(c => c.provider === schedCloudProvider).length === 0 ? (
                      <div className="text-xs text-amber-500 p-2 mt-1 rounded bg-amber-500/10 border border-amber-500/20">
                        No {schedCloudProvider.toUpperCase()} configurations found. Please create one in the "Cloud Storage" tab or System Settings → Cloud Backups.
                      </div>
                    ) : (
                      <select
                        value={schedCloudConfigId}
                        onChange={e => setSchedCloudConfigId(e.target.value)}
                        className="w-full mt-1 text-xs h-9 rounded-md border border-input bg-background px-3 py-1 text-foreground"
                      >
                        {cloudConfigs
                          .filter(c => c.provider === schedCloudProvider)
                          .map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="text-[11px] text-muted-foreground">Schedule Timezone</label>
                      <select
                        value={schedTimezone}
                        onChange={e => setSchedTimezone(e.target.value)}
                        className="w-full mt-1 text-xs h-8 rounded-md border border-input bg-background px-2 text-foreground"
                      >
                        {COMMON_BACKUP_TIMEZONES.map(tz => (
                          <option key={tz.value} value={tz.value}>{tz.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] text-muted-foreground">Keep Last N Cloud Runs</label>
                      <Input
                        type="number"
                        min={0}
                        max={365}
                        value={schedCloudRetentionCount}
                        onChange={e => setSchedCloudRetentionCount(Math.max(0, Number(e.target.value) || 0))}
                        className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs pt-0.5">
                    <span className="text-muted-foreground">Organize &lt;Server&gt;/&lt;Date&gt;/ folders</span>
                    <Switch checked={schedOrganizeByServerDate} onCheckedChange={setSchedOrganizeByServerDate} />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">Delete local files after verified upload</span>
                    <Switch checked={schedDeleteLocalAfterUpload} onCheckedChange={setSchedDeleteLocalAfterUpload} />
                  </div>

                  <CloudPathFormatter
                    template={schedCloudPathTemplate}
                    onTemplateChange={setSchedCloudPathTemplate}
                    dumpFormat={schedDumpFormat}
                    onDumpFormatChange={setSchedDumpFormat}
                    cloudRootPrefix={(() => {
                      const matching = cloudConfigs.filter(c => c.provider === schedCloudProvider);
                      const cfg = matching.find(c => c.id === schedCloudConfigId) || matching[0];
                      if (!cfg) return 'backups';
                      try {
                        const parsed = JSON.parse(cfg.config_json || '{}');
                        return (parsed.root_folder || parsed.prefix || 'backups').replace(/^\/+|\/+$/g, '') || 'backups';
                      } catch {
                        return 'backups';
                      }
                    })()}
                    samplePolicyName={schedName || 'Scheduled Backup'}
                    sampleDbNames={(() => {
                      if (
                        schedTargetType === 'selected_mysql' ||
                        schedTargetType === 'selected_postgres' ||
                        schedTargetType === 'mysql' ||
                        schedTargetType === 'postgres'
                      ) {
                        const parsed = schedTargetName
                          .split(/[\n,;]+/)
                          .map(s => s.trim())
                          .filter(Boolean);
                        if (parsed.length > 0) return parsed;
                      }
                      return ['master_db', 'tenant_1', 'tenant_2'];
                    })()}
                  />
                </div>
              )}
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="ghost" onClick={() => setScheduleModalOpen(false)} className="text-muted-foreground hover:text-foreground">
                Cancel
              </Button>
              <Button type="submit" disabled={creatingSchedule} className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium">
                {creatingSchedule ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Calendar className="h-4 w-4 mr-2" />}
                {editingScheduleId ? 'Save & Update Cron Job' : 'Install Server Cron Job'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* MODAL: ADD CLOUD STORAGE CONFIG                                           */}
      {/* ========================================================================= */}
      <Dialog open={cloudModalOpen} onOpenChange={setCloudModalOpen}>
        <DialogContent className="max-w-lg bg-card border-border text-foreground max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Cloud className="h-5 w-5 text-sky-500" />
              {editingCloudId ? 'Edit Cloud Storage Provider' : 'Connect Cloud Storage Provider'}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Save Amazon S3 (or S3-compatible) credentials or Dropbox OAuth2 Refresh Tokens to OS Keychain for automated disaster recovery.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveCloudConfig} className="space-y-4 pt-2">
            <div>
              <label className="text-xs font-medium text-foreground">Storage Provider</label>
              <div className="grid grid-cols-2 gap-2 mt-1.5">
                <Button
                  type="button"
                  variant={cloudForm.provider === 'dropbox' ? 'default' : 'outline'}
                  size="sm"
                  className={`text-xs h-9 ${
                    cloudForm.provider === 'dropbox' 
                      ? 'bg-blue-600 text-white hover:bg-blue-500' 
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                  onClick={() => setCloudForm(f => ({ ...f, provider: 'dropbox' }))}
                >
                  📦 Dropbox (OAuth2 Refresh)
                </Button>
                <Button
                  type="button"
                  variant={cloudForm.provider === 's3' ? 'default' : 'outline'}
                  size="sm"
                  className={`text-xs h-9 ${
                    cloudForm.provider === 's3' 
                      ? 'bg-amber-600 text-white hover:bg-amber-500' 
                      : 'border-border bg-background text-foreground hover:bg-accent'
                  }`}
                  onClick={() => setCloudForm(f => ({ ...f, provider: 's3' }))}
                >
                  🪣 Amazon S3 / S3-Compatible
                </Button>
              </div>
            </div>

            <div>
              <label className="text-xs font-medium text-foreground">Configuration Name</label>
              <Input
                placeholder={cloudForm.provider === 's3' ? 'e.g. AWS Production S3 or Cloudflare R2' : 'e.g. Dropbox Production Backups'}
                value={cloudConfigName}
                onChange={e => setCloudConfigName(e.target.value)}
                required
                className="mt-1 bg-background border-input text-foreground text-xs"
              />
            </div>

            <CloudConfigFields value={cloudForm} onChange={setCloudForm} />

            <DialogFooter className="pt-2 flex items-center justify-between sm:justify-between w-full">
              <Button 
                type="button" 
                variant="outline" 
                onClick={handleTestCloudConnection} 
                disabled={testingCloud}
                className="text-xs h-9 border-sky-500/30 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10"
              >
                {testingCloud ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />}
                Test Probe
              </Button>

              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" onClick={() => setCloudModalOpen(false)} className="text-muted-foreground hover:text-foreground">
                  Cancel
                </Button>
                <Button type="submit" disabled={savingCloud} className="bg-sky-600 hover:bg-sky-500 text-white font-medium">
                  {savingCloud ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Cloud className="h-4 w-4 mr-2" />}
                  Save Account
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* MODAL: UPLOAD BACKUP TO CLOUD                                              */}
      {/* ========================================================================= */}
      <Dialog open={uploadModalOpen} onOpenChange={setUploadModalOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <CloudUpload className="h-5 w-5 text-sky-500" />
              Upload Backup to Cloud Storage
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Ship this archive directly from the remote server to your offsite S3 or Dropbox account.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            <div className="p-3 bg-muted/40 rounded-xl border border-border space-y-1">
              <div className="text-xs font-semibold text-foreground">Backup Target: {uploadingBackup?.target}</div>
              <div className="text-[11px] text-muted-foreground font-mono">{uploadingBackup?.destination}</div>
              <div className="text-[11px] text-teal-600 dark:text-teal-400 font-semibold font-mono">
                {formatBytes(uploadingBackup?.size_bytes || 0)}
              </div>
            </div>

            {uploadingBackup?.cloud_uploaded && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-600 dark:text-amber-400 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" />
                  <span>Already Synced to Cloud</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  This backup is already stored in <span className="font-mono text-foreground uppercase">{uploadingBackup.cloud_provider || 'cloud'}</span>. Uploading again will overwrite the remote cloud archive.
                </p>
                {uploadingBackup.cloud_remote_path && (
                  <div className="p-1.5 rounded bg-background/80 border border-border font-mono text-[10px] break-all text-sky-600 dark:text-sky-400">
                    {uploadingBackup.cloud_remote_path}
                  </div>
                )}
              </div>
            )}

            {cloudConfigs.length === 0 ? (
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-600 dark:text-amber-400">
                No cloud storage accounts configured. Please add an S3 or Dropbox account in the "Cloud Storage" tab first.
              </div>
            ) : (
              <div>
                <label className="text-xs font-medium text-foreground">Select Cloud Storage Destination</label>
                <select
                  value={uploadCloudConfigId}
                  onChange={e => setUploadCloudConfigId(e.target.value)}
                  className="w-full mt-1.5 text-xs h-9 rounded-md border border-input bg-background px-3 py-1 text-foreground"
                >
                  {cloudConfigs.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({(c.provider || 'cloud').toUpperCase()})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <DialogFooter className="pt-2">
            <Button type="button" variant="ghost" onClick={() => setUploadModalOpen(false)} className="text-muted-foreground hover:text-foreground">
              Cancel
            </Button>
            <Button 
              type="button" 
              onClick={handleUploadBackupToCloud} 
              disabled={uploadingToCloud || cloudConfigs.length === 0} 
              className={uploadingBackup?.cloud_uploaded ? "bg-amber-600 hover:bg-amber-500 text-white font-medium" : "bg-sky-600 hover:bg-sky-500 text-white font-medium"}
            >
              {uploadingToCloud ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CloudUpload className="h-4 w-4 mr-2" />}
              {uploadingToCloud ? 'Streaming to Cloud...' : uploadingBackup?.cloud_uploaded ? 'Re-upload / Overwrite' : 'Upload Now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* MODAL: SEE CLOUD BACKUP DETAILS & DIRECT DOWNLOAD                         */}
      {/* ========================================================================= */}
      <Dialog open={cloudDetailsModalOpen} onOpenChange={setCloudDetailsModalOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Cloud className="h-5 w-5 text-sky-500" />
              Offsite Cloud Backup Details
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs">
              Verified offsite cloud replica for {selectedCloudBackup?.target}.
            </DialogDescription>
          </DialogHeader>

          {selectedCloudBackup && (
            <div className="space-y-4 pt-2">
              <div className="p-3.5 bg-muted/40 rounded-xl border border-border space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Storage Provider</span>
                  <Badge variant="outline" className="text-[10px] font-mono uppercase bg-background font-semibold">
                    {selectedCloudBackup.cloud_provider === 's3' ? '🪣 Amazon S3 / Compatible' : '📦 Dropbox'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Offsite Status</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Safely Stored in Cloud
                  </span>
                </div>
                {selectedCloudBackup.cloud_uploaded_at && (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Uploaded At</span>
                    <span className="font-mono text-[11px] text-foreground">
                      {new Date(selectedCloudBackup.cloud_uploaded_at).toLocaleString()}
                    </span>
                  </div>
                )}
                <div className="pt-2 border-t border-border">
                  <span className="text-muted-foreground block text-[11px] mb-1 font-medium">Remote Cloud Object Location:</span>
                  <div className="p-2 rounded bg-background border border-border font-mono text-[11px] break-all text-sky-600 dark:text-sky-400 select-all">
                    {selectedCloudBackup.cloud_remote_path || 'Configured via remote automated schedule'}
                  </div>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="bg-indigo-600 hover:bg-indigo-500 text-white w-full h-9 font-medium"
                  disabled={downloadingCloudId === selectedCloudBackup.id}
                  onClick={() => {
                    handleDownloadFromCloud(selectedCloudBackup);
                    setCloudDetailsModalOpen(false);
                  }}
                >
                  {downloadingCloudId === selectedCloudBackup.id ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4 mr-2" />
                  )}
                  {downloadingCloudId === selectedCloudBackup.id ? 'Downloading from Cloud...' : 'Download from Cloud to PC'}
                </Button>

                {selectedCloudBackup.cloud_remote_path && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full text-xs h-8"
                    onClick={() => {
                      navigator.clipboard.writeText(selectedCloudBackup.cloud_remote_path!);
                      toast.success('Cloud remote path copied to clipboard!');
                    }}
                  >
                    Copy Cloud URI
                  </Button>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full text-xs text-muted-foreground hover:text-amber-500 hover:bg-amber-500/10 h-8"
                  onClick={() => {
                    setCloudDetailsModalOpen(false);
                    handleOpenUploadModal(selectedCloudBackup);
                  }}
                >
                  <RotateCcw className="h-3 w-3 mr-1.5" />
                  Re-upload / Overwrite in Cloud...
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ========================================================================= */}
      {/* MODAL: RESTORE BACKUP CONFIRMATION                                         */}
      {/* ========================================================================= */}
      <Dialog open={restoreModalOpen} onOpenChange={setRestoreModalOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <div className="flex items-center gap-2 text-rose-500 dark:text-rose-400 font-semibold">
              <AlertTriangle className="h-5 w-5" />
              <span>Confirm Destructive Restore</span>
            </div>
            <DialogDescription className="pt-2 text-muted-foreground text-xs">
              Restoring <span className="font-semibold text-foreground">{selectedBackup?.target}</span> from{' '}
              <span className="font-mono text-xs text-teal-600 dark:text-teal-300">{selectedBackup?.destination}</span> will overwrite existing
              data on the server.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 my-2">
            <p className="text-xs text-muted-foreground">
              To prevent accidental data loss, please type <strong className="text-rose-500 dark:text-rose-400 font-mono">RESTORE</strong> below to proceed:
            </p>
            <Input
              value={confirmInput}
              onChange={e => setConfirmInput(e.target.value)}
              placeholder="Type RESTORE to confirm"
              className="font-mono text-center font-bold tracking-widest bg-background border-rose-500/30 text-rose-600 dark:text-rose-300"
            />
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setRestoreModalOpen(false)} disabled={restoring} className="text-muted-foreground hover:text-foreground">
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleRestore}
              disabled={confirmInput !== 'RESTORE' || restoring}
              className="bg-red-600 hover:bg-red-500 text-white"
            >
              {restoring ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RotateCcw className="h-4 w-4 mr-2" />}
              Confirm Restore
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cron Execution Log Viewer Modal */}
      <Dialog open={logModalOpen} onOpenChange={setLogModalOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-indigo-400" />
              Cron Backup Log: {logModalSchedule?.name}
            </DialogTitle>
            <DialogDescription className="text-xs font-mono text-muted-foreground">
              {logModalSchedule?.remote_script_path || `/var/scripts/scc_backup_${logModalSchedule?.id}.sh`}
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto my-2">
            {loadingLog ? (
              <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
                <span>Reading remote cron log &amp; status file...</span>
              </div>
            ) : (
              <pre className="rounded-lg bg-black/90 border border-border p-3 text-[11px] font-mono text-zinc-200 whitespace-pre-wrap overflow-x-auto max-h-[55vh] select-text">
                {logModalContent || 'No log output yet.'}
              </pre>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={loadingLog || !logModalSchedule}
              onClick={() => logModalSchedule && handleViewScheduleLog(logModalSchedule)}
              className="gap-1.5 text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLog ? 'animate-spin' : ''}`} />
              Refresh Log
            </Button>
            {logModalSchedule && (
              <Button
                size="sm"
                onClick={async () => {
                  const target = logModalSchedule;
                  await handleRunScheduleNow(target);
                  await handleViewScheduleLog(target);
                }}
                className="gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                <Play className="w-3.5 h-3.5" />
                Run Now &amp; Refresh
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setLogModalOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
