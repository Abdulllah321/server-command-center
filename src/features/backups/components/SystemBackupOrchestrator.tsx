import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  Database,
  Play,
  Plus,
  RefreshCw,
  Server as ServerIcon,
  ShieldCheck,
  Trash2,
  Edit3,
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
  Terminal,
  ChevronDown,
  ChevronUp,
  FolderTree,
  Pause,
  Rocket,
  HardDriveDownload,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  listServers,
  listCloudConfigs,
  saveCloudConfig,
  deleteCloudConfig,
  testCloudStorageConnection,
  listAllBackupSchedules,
  deployBackupScheduleToServers,
  updateBackupSchedule,
  runAllServerBackupsNow,
  runBackupScheduleNow,
  toggleBackupSchedule,
  deleteBackupSchedule,
  listServerDatabases,
  type Server,
  type CloudStorageConfig,
  type BackupSchedule,
  type DeployServerResult,
  type ServerBackupRunResult,
} from '@/lib/tauri-client';
import {
  BACKUP_CRON_PRESETS,
  COMMON_BACKUP_TIMEZONES,
  formatBackupTargetBadge,
  summarizeCloudConfig,
} from '../constants';
import { CloudPathFormatter } from './CloudPathFormatter';
import {
  CloudConfigFields,
  DEFAULT_CLOUD_CONFIG_FORM,
  buildCloudConfigPayload,
  parseCloudConfigIntoForm,
  type CloudConfigFormState,
} from './CloudConfigFields';

export const SystemBackupOrchestrator: React.FC = () => {
  const [servers, setServers] = useState<Server[]>([]);
  const [cloudConfigs, setCloudConfigs] = useState<CloudStorageConfig[]>([]);
  const [schedules, setSchedules] = useState<BackupSchedule[]>([]);
  const [loading, setLoading] = useState(true);

  // Cloud Account Modal State
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [editingCloudId, setEditingCloudId] = useState<string | null>(null);
  const [cloudName, setCloudName] = useState('Dropbox Production Backups');
  const [cloudForm, setCloudForm] = useState<CloudConfigFormState>(DEFAULT_CLOUD_CONFIG_FORM);
  const [cloudTestServerId, setCloudTestServerId] = useState('');
  const [testingCloud, setTestingCloud] = useState(false);
  const [savingCloud, setSavingCloud] = useState(false);
  const [testingCardId, setTestingCardId] = useState<string | null>(null);

  // Multi-Server Policy Orchestrator State (back-up-cron workflow)
  const [policyName, setPolicyName] = useState('All Databases -> Dropbox');
  const [targetType, setTargetType] = useState<'all_mysql' | 'all_postgres' | 'selected_mysql' | 'selected_postgres' | 'mysql' | 'postgres' | 'directory' | 'custom'>('all_mysql');
  const [targetName, setTargetName] = useState('All MySQL Databases');
  const [cloudPathTemplate, setCloudPathTemplate] = useState('{root}/{server}/{datetime}');
  const [dumpFormat, setDumpFormat] = useState<'sql' | 'sql.gz'>('sql');
  const [discoveredDbs, setDiscoveredDbs] = useState<string[]>([]);
  const [discoveringDbs, setDiscoveringDbs] = useState(false);
  const [cronPreset, setCronPreset] = useState('twice_daily_3_15');
  const [cronExpression, setCronExpression] = useState('0 3,15 * * *');
  const [timezone, setTimezone] = useState('Asia/Karachi');
  const [selectedCloudConfigId, setSelectedCloudConfigId] = useState('');
  const [organizeByServerDate, setOrganizeByServerDate] = useState(true);
  const [deleteLocalAfterUpload, setDeleteLocalAfterUpload] = useState(true);
  const [cloudRetentionCount, setCloudRetentionCount] = useState(7);
  const [localRetentionCount, setLocalRetentionCount] = useState(7);
  const [destinationDir, setDestinationDir] = useState('/var/backups');
  const [replaceExistingByName, setReplaceExistingByName] = useState(true);
  const [showAdvancedDb, setShowAdvancedDb] = useState(false);
  const [dbUser, setDbUser] = useState('');
  const [dbPassword, setDbPassword] = useState('');
  const [dbHost, setDbHost] = useState('');
  const [dbPort, setDbPort] = useState('');
  const [editingSchedule, setEditingSchedule] = useState<BackupSchedule | null>(null);
  const policySectionRef = useRef<HTMLDivElement | null>(null);

  // Server Matrix Selection & Results
  const [selectedServerIds, setSelectedServerIds] = useState<string[]>([]);
  const [serverFilter, setServerFilter] = useState('');
  const [scheduleSearch, setScheduleSearch] = useState('');
  const [deploying, setDeploying] = useState(false);
  const [runningAllNow, setRunningAllNow] = useState(false);
  const [deployResults, setDeployResults] = useState<DeployServerResult[] | null>(null);
  const [runResults, setRunResults] = useState<ServerBackupRunResult[] | null>(null);
  const [expandedOutputKey, setExpandedOutputKey] = useState<string | null>(null);
  const [activeScheduleActionId, setActiveScheduleActionId] = useState<string | null>(null);
  const [scheduleLogDialog, setScheduleLogDialog] = useState<{
    title: string;
    success: boolean;
    output: string;
  } | null>(null);

  const loadAllData = async () => {
    setLoading(true);
    try {
      const [srvs, cfgs, scheds] = await Promise.all([
        listServers(),
        listCloudConfigs(),
        listAllBackupSchedules(),
      ]);
      setServers(srvs);
      setCloudConfigs(cfgs);
      setSchedules(scheds);

      if (srvs.length > 0 && !cloudTestServerId) {
        setCloudTestServerId(srvs[0].id);
      }
      if (cfgs.length > 0 && !selectedCloudConfigId) {
        setSelectedCloudConfigId(cfgs[0].id);
      }
    } catch (err: any) {
      toast.error('Failed to load backup configuration', {
        description: err?.message || String(err),
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAllData();
  }, []);

  const scheduleCountByServer = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of schedules) {
      counts[s.server_id] = (counts[s.server_id] || 0) + 1;
    }
    return counts;
  }, [schedules]);

  const filteredServers = useMemo(() => {
    const q = serverFilter.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.hostname.toLowerCase().includes(q) ||
        s.environment.toLowerCase().includes(q)
    );
  }, [servers, serverFilter]);

  const filteredSchedules = useMemo(() => {
    const q = scheduleSearch.trim().toLowerCase();
    if (!q) return schedules;
    return schedules.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.server_name || '').toLowerCase().includes(q) ||
        s.target_name.toLowerCase().includes(q) ||
        s.target_type.toLowerCase().includes(q)
    );
  }, [schedules, scheduleSearch]);

  const selectedCloudConfig = useMemo(
    () => cloudConfigs.find((c) => c.id === selectedCloudConfigId) || null,
    [cloudConfigs, selectedCloudConfigId]
  );

  const cloudRootPrefix = useMemo(() => {
    if (!selectedCloudConfig) return 'backups';
    try {
      const parsed = JSON.parse(selectedCloudConfig.config_json || '{}');
      return (parsed.root_folder || parsed.prefix || 'backups').replace(/^\/+|\/+$/g, '') || 'backups';
    } catch {
      return 'backups';
    }
  }, [selectedCloudConfig]);

  const sampleServer = useMemo(
    () => servers.find((s) => selectedServerIds.includes(s.id)) || servers[0] || null,
    [servers, selectedServerIds]
  );

  const sampleDbList = useMemo(() => {
    if (
      targetType === 'selected_mysql' ||
      targetType === 'selected_postgres' ||
      targetType === 'mysql' ||
      targetType === 'postgres'
    ) {
      const parsed = targetName
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parsed.length > 0) return parsed;
    }
    return ['master_db', 'tenant_1', 'tenant_2'];
  }, [targetType, targetName]);

  const handleScanServerDbs = async () => {
    const serverId = selectedServerIds[0];
    if (!serverId) {
      toast.error('Select at least one server first to scan its databases');
      return;
    }
    setDiscoveringDbs(true);
    try {
      const engine =
        targetType === 'selected_postgres' || targetType === 'postgres' || targetType === 'all_postgres'
          ? 'postgres'
          : 'mysql';
      const dbs = await listServerDatabases(serverId, {
        target_type: engine,
        db_user: dbUser.trim() || undefined,
        db_password: dbPassword.trim() || undefined,
        db_host: dbHost.trim() || undefined,
        db_port: dbPort.trim() ? Number(dbPort.trim()) : undefined,
      });
      setDiscoveredDbs(dbs);
      if (dbs.length === 0) {
        toast.info('No user databases found on the selected server');
      } else {
        toast.success(`Found ${dbs.length} database(s)`);
      }
    } catch (err: any) {
      toast.error('Failed to scan databases', { description: err?.message || String(err) });
    } finally {
      setDiscoveringDbs(false);
    }
  };

  const toggleSelectedDbName = (db: string) => {
    const current = targetName
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s && s !== 'All MySQL Databases' && s !== 'All PostgreSQL Databases');
    const exists = current.includes(db);
    const next = exists ? current.filter((d) => d !== db) : [...current, db];
    setTargetName(next.join(', '));
  };

  const handleTargetTypeChange = (next: typeof targetType) => {
    setTargetType(next);
    setDiscoveredDbs([]);
    if (next === 'all_mysql') {
      setTargetName('All MySQL Databases');
    } else if (next === 'all_postgres') {
      setTargetName('All PostgreSQL Databases');
    } else if (next === 'directory') {
      setTargetName('/var/www');
    } else if (targetName === 'All MySQL Databases' || targetName === 'All PostgreSQL Databases') {
      setTargetName('');
    }
  };

  const handlePresetChange = (presetId: string) => {
    setCronPreset(presetId);
    const found = BACKUP_CRON_PRESETS.find((p) => p.id === presetId);
    if (found && found.expr) {
      setCronExpression(found.expr);
    }
  };

  const openNewCloudModal = (defaultProvider: 'dropbox' | 's3' = 'dropbox') => {
    setEditingCloudId(null);
    setCloudName(defaultProvider === 'dropbox' ? 'Dropbox Production Backups' : 'S3 Offsite Storage');
    setCloudForm({ ...DEFAULT_CLOUD_CONFIG_FORM, provider: defaultProvider });
    setCloudModalOpen(true);
  };

  const openEditCloudModal = (cfg: CloudStorageConfig) => {
    setEditingCloudId(cfg.id);
    setCloudName(cfg.name);
    setCloudForm(parseCloudConfigIntoForm(cfg.provider, cfg.config_json));
    setCloudModalOpen(true);
  };

  const handleTestCloudModal = async () => {
    if (!cloudTestServerId) {
      toast.error('Select a server to verify outbound cloud access');
      return;
    }
    const { error, configJson } = buildCloudConfigPayload(cloudForm);
    if (error) {
      toast.error(error);
      return;
    }
    setTestingCloud(true);
    try {
      const res = await testCloudStorageConnection(
        cloudTestServerId,
        cloudForm.provider,
        configJson,
        editingCloudId || undefined
      );
      if (res.success) {
        toast.success('Cloud connection verified', { description: res.message });
      } else {
        toast.error('Cloud connection test failed', { description: res.message });
      }
    } catch (err: any) {
      toast.error('Connection test failed', { description: err?.message || String(err) });
    } finally {
      setTestingCloud(false);
    }
  };

  const handleTestSavedConfig = async (cfg: CloudStorageConfig) => {
    const srvId = cloudTestServerId || servers[0]?.id;
    if (!srvId) {
      toast.error('Add at least one server first to test cloud connectivity');
      return;
    }
    setTestingCardId(cfg.id);
    try {
      const res = await testCloudStorageConnection(srvId, cfg.provider, '{}', cfg.id);
      if (res.success) {
        toast.success(`${cfg.name}: Verified`, { description: res.message });
      } else {
        toast.error(`${cfg.name}: Test Failed`, { description: res.message });
      }
    } catch (err: any) {
      toast.error('Connection test error', { description: err?.message || String(err) });
    } finally {
      setTestingCardId(null);
    }
  };

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudName.trim()) {
      toast.error('Account configuration name is required');
      return;
    }
    const { error, configJson } = buildCloudConfigPayload(cloudForm);
    if (error) {
      toast.error(error);
      return;
    }
    setSavingCloud(true);
    try {
      const saved = await saveCloudConfig({
        id: editingCloudId || undefined,
        name: cloudName.trim(),
        provider: cloudForm.provider,
        config_json: configJson,
      });
      toast.success(editingCloudId ? 'Updated cloud storage account' : 'Saved cloud storage account to Keychain');
      setCloudModalOpen(false);
      setSelectedCloudConfigId(saved.id);
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed to save cloud account', { description: err?.message || String(err) });
    } finally {
      setSavingCloud(false);
    }
  };

  const handleDeleteCloudConfig = async (cfg: CloudStorageConfig) => {
    try {
      await deleteCloudConfig(cfg.id);
      toast.success(`Removed cloud configuration "${cfg.name}"`);
      if (selectedCloudConfigId === cfg.id) {
        setSelectedCloudConfigId('');
      }
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed to delete cloud config', { description: err?.message || String(err) });
    }
  };

  const toggleServerSelection = (sid: string) => {
    setSelectedServerIds((prev) =>
      prev.includes(sid) ? prev.filter((id) => id !== sid) : [...prev, sid]
    );
  };

  const handleDeployToServers = async () => {
    if (selectedServerIds.length === 0) {
      toast.error('Select at least one target server');
      return;
    }
    if (!policyName.trim()) {
      toast.error('Policy name is required');
      return;
    }
    const resolvedTargetName =
      targetType === 'all_mysql'
        ? targetName.trim() || 'All MySQL Databases'
        : targetType === 'all_postgres'
          ? targetName.trim() || 'All PostgreSQL Databases'
          : targetName.trim();
    if (!resolvedTargetName) {
      toast.error('Target database or directory path is required');
      return;
    }

    setDeploying(true);
    setDeployResults(null);
    setRunResults(null);
    try {
      if (
        editingSchedule &&
        selectedServerIds.length === 1 &&
        selectedServerIds[0] === editingSchedule.server_id
      ) {
        const updated = await updateBackupSchedule(editingSchedule.id, {
          server_id: editingSchedule.server_id,
          name: policyName.trim(),
          target_type: targetType,
          target_name: resolvedTargetName,
          cron_expression: cronExpression.trim(),
          destination_dir: destinationDir.trim() || '/var/backups',
          db_user: dbUser.trim() || undefined,
          db_password: dbPassword.trim() || undefined,
          db_host: dbHost.trim() || undefined,
          db_port: dbPort.trim() ? Number(dbPort.trim()) : undefined,
          retention_count: Number(localRetentionCount) || 7,
          cloud_config_id: selectedCloudConfigId || undefined,
          cloud_provider: selectedCloudConfig?.provider || 'none',
          delete_local_after_upload: Boolean(selectedCloudConfigId && deleteLocalAfterUpload),
          cloud_retention_count: Number(cloudRetentionCount) || 7,
          organize_by_server_date: organizeByServerDate,
          cloud_path_template: cloudPathTemplate.trim() || '{root}/{server}/{datetime}',
          dump_format: dumpFormat,
          timezone,
        });
        toast.success(`Updated cron schedule "${updated.name}"`);
        setEditingSchedule(null);
        setDbPassword('');
        await loadAllData();
        return;
      }

      const results = await deployBackupScheduleToServers({
        server_ids: selectedServerIds,
        name: policyName.trim(),
        target_type: targetType,
        target_name: resolvedTargetName,
        cron_expression: cronExpression.trim(),
        destination_dir: destinationDir.trim() || '/var/backups',
        db_user: dbUser.trim() || undefined,
        db_password: dbPassword.trim() || undefined,
        db_host: dbHost.trim() || undefined,
        db_port: dbPort.trim() ? Number(dbPort.trim()) : undefined,
        retention_count: Number(localRetentionCount) || 7,
        cloud_config_id: selectedCloudConfigId || undefined,
        cloud_provider: selectedCloudConfig?.provider || 'none',
        delete_local_after_upload: Boolean(selectedCloudConfigId && deleteLocalAfterUpload),
        cloud_retention_count: Number(cloudRetentionCount) || 7,
        organize_by_server_date: organizeByServerDate,
        cloud_path_template: cloudPathTemplate.trim() || '{root}/{server}/{datetime}',
        dump_format: dumpFormat,
        timezone,
        replace_existing_by_name: replaceExistingByName,
      });

      setDeployResults(results);
      const okCount = results.filter((r) => r.success).length;
      const failCount = results.length - okCount;
      if (failCount === 0) {
        toast.success(`Deployed cron policy to ${okCount} server(s)`);
      } else {
        toast.warning(`Deployed to ${okCount} server(s), ${failCount} failed`);
      }
      await loadAllData();
    } catch (err: any) {
      toast.error('Deployment failed', { description: err?.message || String(err) });
    } finally {
      setDeploying(false);
    }
  };

  const handleRunAdhocOrSelectedNow = async () => {
    if (selectedServerIds.length === 0) {
      toast.error('Select at least one server to run backup now');
      return;
    }
    const resolvedTargetName =
      targetType === 'all_mysql'
        ? targetName.trim() || 'All MySQL Databases'
        : targetType === 'all_postgres'
          ? targetName.trim() || 'All PostgreSQL Databases'
          : targetName.trim();
    if (!resolvedTargetName) {
      toast.error('Target database or directory path is required');
      return;
    }

    setRunningAllNow(true);
    setRunResults(null);
    try {
      const results = await runAllServerBackupsNow({
        server_ids: selectedServerIds,
        target_type: targetType,
        target_name: resolvedTargetName,
        destination_dir: destinationDir.trim() || '/var/backups',
        db_user: dbUser.trim() || undefined,
        db_password: dbPassword.trim() || undefined,
        db_host: dbHost.trim() || undefined,
        db_port: dbPort.trim() ? Number(dbPort.trim()) : undefined,
        cloud_config_id: selectedCloudConfigId || undefined,
        delete_local_after_upload: Boolean(selectedCloudConfigId && deleteLocalAfterUpload),
        cloud_retention_count: Number(cloudRetentionCount) || 7,
        organize_by_server_date: organizeByServerDate,
        cloud_path_template: cloudPathTemplate.trim() || '{root}/{server}/{datetime}',
        dump_format: dumpFormat,
        timezone,
      });
      setRunResults(results);
      const okCount = results.filter((r) => r.success).length;
      const failCount = results.length - okCount;
      if (failCount === 0) {
        toast.success(`Completed backup & sync on ${okCount} server(s)`);
      } else {
        toast.warning(`${okCount} server(s) succeeded, ${failCount} failed`);
      }
    } catch (err: any) {
      toast.error('Parallel fleet backup failed', { description: err?.message || String(err) });
    } finally {
      setRunningAllNow(false);
    }
  };

  const handleRunAllActiveSchedulesNow = async () => {
    const activeIds = schedules.filter((s) => s.enabled || s.is_active).map((s) => s.id);
    if (activeIds.length === 0) {
      toast.error('No active schedules found across the fleet');
      return;
    }
    setRunningAllNow(true);
    setRunResults(null);
    try {
      const results = await runAllServerBackupsNow({ schedule_ids: activeIds });
      setRunResults(results);
      const okCount = results.filter((r) => r.success).length;
      toast.success(`Executed ${okCount}/${results.length} active schedules`);
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed running active schedules', { description: err?.message || String(err) });
    } finally {
      setRunningAllNow(false);
    }
  };

  const handleEditSingleSchedule = (sched: BackupSchedule) => {
    setEditingSchedule(sched);
    setPolicyName(sched.name);
    const tType = (sched.target_type || 'all_mysql') as typeof targetType;
    setTargetType(tType);
    setTargetName(sched.target_name || '');
    const presetMatch = BACKUP_CRON_PRESETS.find((p) => p.expr === sched.cron_expression);
    setCronPreset(presetMatch ? presetMatch.id : 'custom');
    setCronExpression(sched.cron_expression);
    setTimezone(sched.timezone || 'UTC');
    setDestinationDir(sched.destination_dir || '/var/backups');
    setLocalRetentionCount(sched.retention_count || 7);
    setSelectedCloudConfigId(sched.cloud_config_id || '');
    setDeleteLocalAfterUpload(Boolean(sched.delete_local_after_upload));
    setCloudRetentionCount(sched.cloud_retention_count ?? 7);
    setOrganizeByServerDate(sched.organize_by_server_date !== false);
    setCloudPathTemplate(sched.cloud_path_template || '{root}/{server}/{datetime}');
    setDumpFormat(sched.dump_format === 'sql.gz' ? 'sql.gz' : 'sql');
    setDbUser(sched.db_user || '');
    setDbPassword('');
    setDbHost(sched.db_host || '');
    setDbPort(sched.db_port ? String(sched.db_port) : '');
    setSelectedServerIds([sched.server_id]);
    if (sched.db_user || sched.db_host || sched.db_port) {
      setShowAdvancedDb(true);
    }
    policySectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast.info(`Loaded "${sched.name}" into policy editor`);
  };

  const handleRunSingleSchedule = async (sched: BackupSchedule) => {
    setActiveScheduleActionId(sched.id);
    try {
      const res = await runBackupScheduleNow(sched.id, sched.server_id);
      setScheduleLogDialog({
        title: `${sched.server_name || sched.server_id} — ${sched.name}`,
        success: res.success,
        output: res.output || res.message,
      });
      if (res.success) {
        toast.success(`Schedule "${sched.name}" finished`, {
          description: res.archive_file || res.message,
        });
      } else {
        toast.error(`Schedule "${sched.name}" failed`, { description: res.message });
      }
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed to trigger schedule', { description: err?.message || String(err) });
    } finally {
      setActiveScheduleActionId(null);
    }
  };

  const handleToggleSingleSchedule = async (sched: BackupSchedule) => {
    setActiveScheduleActionId(sched.id);
    try {
      const next = !(sched.enabled ?? sched.is_active);
      await toggleBackupSchedule(sched.id, next, sched.server_id);
      toast.success(`${next ? 'Resumed' : 'Paused'} schedule on ${sched.server_name || sched.server_id}`);
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed updating schedule status', { description: err?.message || String(err) });
    } finally {
      setActiveScheduleActionId(null);
    }
  };

  const handleDeleteSingleSchedule = async (sched: BackupSchedule) => {
    setActiveScheduleActionId(sched.id);
    try {
      await deleteBackupSchedule(sched.id, sched.server_id);
      toast.success(`Deleted schedule "${sched.name}" from ${sched.server_name || sched.server_id}`);
      await loadAllData();
    } catch (err: any) {
      toast.error('Failed deleting schedule', { description: err?.message || String(err) });
    } finally {
      setActiveScheduleActionId(null);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header Banner */}
      <div className="rounded-2xl border border-border bg-card/80 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="p-2 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400">
              <Cloud className="w-4 h-4" />
            </div>
            <h2 className="text-base sm:text-lg font-semibold text-foreground">
              Fleet Cloud Backups & Cron Orchestrator
            </h2>
            <Badge variant="outline" className="text-[10px] border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="w-3 h-3 mr-1" />
              Keychain OAuth2 Refresh
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground max-w-3xl">
            Manage Dropbox &amp; S3 accounts once, deploy all-database auto-discovery cron jobs across multiple servers,
            sync organized <span className="font-mono text-foreground">/backups/&lt;Server&gt;/&lt;Date&gt;/</span> snapshots,
            prune old cloud runs, and clean local disk automatically after upload.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-3 px-3 py-1.5 rounded-xl border border-border bg-background/60 text-xs">
            <span>
              <strong className="text-foreground">{servers.length}</strong>{' '}
              <span className="text-muted-foreground">Servers</span>
            </span>
            <span className="text-border">•</span>
            <span>
              <strong className="text-foreground">{cloudConfigs.length}</strong>{' '}
              <span className="text-muted-foreground">Cloud Accounts</span>
            </span>
            <span className="text-border">•</span>
            <span>
              <strong className="text-foreground">
                {schedules.filter((s) => s.enabled || s.is_active).length}
              </strong>{' '}
              <span className="text-muted-foreground">Active Crons</span>
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={loadAllData}
            disabled={loading}
            className="h-8 text-xs gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            onClick={() => openNewCloudModal('dropbox')}
            className="h-8 text-xs gap-1.5 bg-sky-600 hover:bg-sky-500 text-white"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Cloud Account
          </Button>
        </div>
      </div>

      {/* Section 1: Cloud Storage Accounts */}
      <div className="rounded-2xl border border-border bg-card/60 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <HardDriveDownload className="w-4 h-4 text-sky-400" />
              Cloud Storage Accounts (Dropbox &amp; S3)
            </h3>
            <p className="text-xs text-muted-foreground">
              Shared across all servers &amp; schedules. Dropbox Refresh Tokens exchange automatically for live access tokens on every backup run.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {servers.length > 0 && (
              <select
                value={cloudTestServerId}
                onChange={(e) => setCloudTestServerId(e.target.value)}
                title="Server used to run cloud connectivity checks"
                className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              >
                {servers.map((srv) => (
                  <option key={srv.id} value={srv.id}>
                    Test via: {srv.name}
                  </option>
                ))}
              </select>
            )}
            <Button variant="outline" size="sm" onClick={() => openNewCloudModal('s3')} className="h-8 text-xs">
              + S3 Bucket
            </Button>
          </div>
        </div>

        {cloudConfigs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-background/40 p-6 text-center space-y-2">
            <p className="text-xs text-muted-foreground">
              No cloud storage accounts configured yet. Add your Dropbox App Key + Refresh Token (or S3 credentials) to enable offsite cloud backups.
            </p>
            <Button size="sm" onClick={() => openNewCloudModal('dropbox')} className="h-8 text-xs">
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Configure Dropbox Account
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {cloudConfigs.map((cfg) => (
              <div
                key={cfg.id}
                className={`rounded-xl border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                  selectedCloudConfigId === cfg.id
                    ? 'border-sky-500/50 bg-sky-500/5'
                    : 'border-border bg-background/50 hover:border-border/80'
                }`}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge
                        variant="outline"
                        className={
                          cfg.provider === 'dropbox'
                            ? 'text-[10px] border-sky-500/40 bg-sky-500/10 text-sky-400'
                            : 'text-[10px] border-amber-500/40 bg-amber-500/10 text-amber-400'
                        }
                      >
                        {cfg.provider === 'dropbox' ? 'Dropbox' : 'S3'}
                      </Badge>
                      <span className="text-xs font-semibold text-foreground truncate">{cfg.name}</span>
                    </div>
                    <Badge variant="outline" className="text-[9px] border-emerald-500/30 text-emerald-400 shrink-0">
                      Keychain
                    </Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground font-mono truncate">
                    {summarizeCloudConfig(cfg.provider, cfg.config_json)}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/50">
                  <button
                    type="button"
                    onClick={() => setSelectedCloudConfigId(cfg.id)}
                    className={`text-[11px] font-medium ${
                      selectedCloudConfigId === cfg.id
                        ? 'text-sky-400'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {selectedCloudConfigId === cfg.id ? 'Selected for Policy' : 'Use in Policy'}
                  </button>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleTestSavedConfig(cfg)}
                      disabled={testingCardId === cfg.id}
                      className="h-7 px-2 text-[11px]"
                    >
                      {testingCardId === cfg.id ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        'Test'
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => openEditCloudModal(cfg)}
                      className="h-7 w-7"
                      title="Edit account"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => handleDeleteCloudConfig(cfg)}
                      className="h-7 w-7 text-destructive hover:text-destructive"
                      title="Delete account"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Section 2: Multi-Server Policy Orchestrator */}
      <div ref={policySectionRef} className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Backup & Retention Policy */}
        <div className="xl:col-span-7 rounded-2xl border border-border bg-card/60 p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Database className="w-4 h-4 text-emerald-400" />
                Fleet Backup Policy &amp; Cron Configuration
              </h3>
              <p className="text-xs text-muted-foreground">
                Define database discovery, Dropbox sync layout, retention pruning, and timezone schedule to deploy across servers.
              </p>
            </div>
            {editingSchedule && (
              <div className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">
                <Edit3 className="w-3.5 h-3.5" />
                <span>Editing: {editingSchedule.name}</span>
                <button
                  type="button"
                  onClick={() => setEditingSchedule(null)}
                  className="ml-1 underline hover:text-amber-200"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-foreground">Policy Name</label>
              <Input
                value={policyName}
                onChange={(e) => setPolicyName(e.target.value)}
                placeholder="All Databases -> Dropbox"
                className="mt-1 h-8 text-xs bg-background"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-foreground">Backup Scope / Engine</label>
              <select
                value={targetType}
                onChange={(e) => handleTargetTypeChange(e.target.value as any)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="all_mysql">All MySQL / MariaDB Databases (Auto-Discover)</option>
                <option value="all_postgres">All PostgreSQL Databases (Auto-Discover)</option>
                <option value="selected_mysql">Selected MySQL / MariaDB Databases (Multi-Tenant)</option>
                <option value="selected_postgres">Selected PostgreSQL Databases (Multi-Tenant)</option>
                <option value="mysql">Single MySQL Database</option>
                <option value="postgres">Single PostgreSQL Database</option>
                <option value="directory">Filesystem Directory</option>
                <option value="custom">Custom Command</option>
              </select>
            </div>
          </div>

          {targetType !== 'all_mysql' && targetType !== 'all_postgres' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-foreground">
                  {targetType === 'directory'
                    ? 'Directory Path'
                    : targetType === 'custom'
                      ? 'Target Label'
                      : targetType === 'selected_mysql' || targetType === 'selected_postgres'
                        ? 'Database Names (comma-separated: master + tenants)'
                        : 'Database Name'}
                </label>
                {(targetType === 'selected_mysql' ||
                  targetType === 'selected_postgres' ||
                  targetType === 'mysql' ||
                  targetType === 'postgres') && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleScanServerDbs}
                    disabled={discoveringDbs || selectedServerIds.length === 0}
                    className="h-6 px-2 text-[11px] gap-1"
                  >
                    {discoveringDbs ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    Scan DBs
                  </Button>
                )}
              </div>
              <Input
                value={targetName}
                onChange={(e) => setTargetName(e.target.value)}
                placeholder={
                  targetType === 'directory'
                    ? '/var/www/app'
                    : targetType === 'selected_mysql' || targetType === 'selected_postgres'
                      ? 'master_db, tenant_1, tenant_2, tenant_3, tenant_4'
                      : 'production_db'
                }
                className="h-8 text-xs font-mono bg-background"
              />
              {discoveredDbs.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {discoveredDbs.map((db) => {
                    const selectedList = targetName
                      .split(/[\n,;]+/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    const isSelected = selectedList.includes(db);
                    return (
                      <button
                        key={db}
                        type="button"
                        onClick={() =>
                          targetType === 'selected_mysql' || targetType === 'selected_postgres'
                            ? toggleSelectedDbName(db)
                            : setTargetName(db)
                        }
                        className={`px-2 py-0.5 rounded-md border text-[11px] font-mono transition-colors ${
                          isSelected
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                            : 'border-border bg-background/70 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {isSelected ? '✓ ' : '+ '}
                        {db}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-medium text-foreground">Cron Preset</label>
              <select
                value={cronPreset}
                onChange={(e) => handlePresetChange(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                {BACKUP_CRON_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-foreground">Cron Expression (5 fields)</label>
              <Input
                value={cronExpression}
                onChange={(e) => {
                  setCronExpression(e.target.value);
                  setCronPreset('custom');
                }}
                placeholder="0 3,15 * * *"
                className="mt-1 h-8 text-xs font-mono bg-background"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-foreground flex items-center gap-1">
                <Clock className="w-3 h-3 text-muted-foreground" />
                Schedule Timezone
              </label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                {COMMON_BACKUP_TIMEZONES.map((tz) => (
                  <option key={tz.value} value={tz.value}>
                    {tz.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-foreground">Cloud Storage Destination</label>
                {cloudConfigs.length === 0 && (
                  <button
                    type="button"
                    onClick={() => openNewCloudModal('dropbox')}
                    className="text-[11px] text-sky-400 hover:underline"
                  >
                    + Add Dropbox Account
                  </button>
                )}
              </div>
              <select
                value={selectedCloudConfigId}
                onChange={(e) => setSelectedCloudConfigId(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
              >
                <option value="">None (Keep on Server Disk Only)</option>
                {cloudConfigs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.provider.toUpperCase()} — {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-foreground">Keep Last N Cloud Runs</label>
              <Input
                type="number"
                min={0}
                max={365}
                value={cloudRetentionCount}
                onChange={(e) => setCloudRetentionCount(Math.max(0, Number(e.target.value) || 0))}
                disabled={!selectedCloudConfigId}
                className="mt-1 h-8 text-xs font-mono bg-background"
              />
            </div>
          </div>

          {/* Cloud Path Formatter & Dump Format */}
          <CloudPathFormatter
            template={cloudPathTemplate}
            onTemplateChange={setCloudPathTemplate}
            dumpFormat={dumpFormat}
            onDumpFormatChange={setDumpFormat}
            cloudRootPrefix={cloudRootPrefix}
            sampleServerName={sampleServer?.name || 'Dashi'}
            sampleEnv={sampleServer?.environment || 'production'}
            samplePolicyName={policyName || 'Nightly Backups'}
            sampleDbNames={sampleDbList}
          />

          {/* Lifecycle Policy Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/50 p-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
                  <FolderTree className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  Server/Date Folders
                </p>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  &lt;Server&gt;/YYYY-MM-DD_hh-mmAM
                </p>
              </div>
              <Switch
                checked={organizeByServerDate}
                onCheckedChange={setOrganizeByServerDate}
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/50 p-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground">Delete Local After Sync</p>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  Frees VPS disk after upload
                </p>
              </div>
              <Switch
                checked={Boolean(selectedCloudConfigId && deleteLocalAfterUpload)}
                disabled={!selectedCloudConfigId}
                onCheckedChange={setDeleteLocalAfterUpload}
              />
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/50 p-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground">Replace Matching Policy</p>
                <p className="text-[10px] text-muted-foreground mt-0.5">
                  Update same-named crons
                </p>
              </div>
              <Switch
                checked={replaceExistingByName}
                onCheckedChange={setReplaceExistingByName}
              />
            </div>
          </div>

          {/* Advanced Staging & Optional DB Override */}
          <div className="rounded-xl border border-border/70 bg-background/30">
            <button
              type="button"
              onClick={() => setShowAdvancedDb((prev) => !prev)}
              className="w-full px-3.5 py-2 flex items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>Advanced Staging Directory &amp; Optional DB Credentials Override</span>
              {showAdvancedDb ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showAdvancedDb && (
              <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-border/50">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-medium text-foreground">Remote Staging Directory</label>
                    <Input
                      value={destinationDir}
                      onChange={(e) => setDestinationDir(e.target.value)}
                      placeholder="/var/backups"
                      className="mt-1 h-8 text-xs font-mono bg-background"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-foreground">Local Retention Count (when kept)</label>
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      value={localRetentionCount}
                      onChange={(e) => setLocalRetentionCount(Math.max(1, Number(e.target.value) || 7))}
                      className="mt-1 h-8 text-xs font-mono bg-background"
                    />
                  </div>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Leave DB user/password blank to auto-use local root/debian.cnf/postgres socket or running Docker DB containers via sudo.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <Input
                    placeholder="DB User (optional)"
                    value={dbUser}
                    onChange={(e) => setDbUser(e.target.value)}
                    className="h-8 text-xs font-mono bg-background"
                  />
                  <Input
                    type="password"
                    placeholder="DB Password (Keychain)"
                    value={dbPassword}
                    onChange={(e) => setDbPassword(e.target.value)}
                    className="h-8 text-xs font-mono bg-background"
                  />
                  <Input
                    placeholder="DB Host (127.0.0.1)"
                    value={dbHost}
                    onChange={(e) => setDbHost(e.target.value)}
                    className="h-8 text-xs font-mono bg-background"
                  />
                  <Input
                    placeholder="Port (3306 / 5432)"
                    value={dbPort}
                    onChange={(e) => setDbPort(e.target.value)}
                    className="h-8 text-xs font-mono bg-background"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Target Server Matrix + Execution */}
        <div className="xl:col-span-5 rounded-2xl border border-border bg-card/60 p-4 sm:p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <ServerIcon className="w-4 h-4 text-amber-400" />
                Target Servers ({selectedServerIds.length}/{servers.length})
              </h3>
              <div className="flex items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setSelectedServerIds(servers.map((s) => s.id))}
                  className="text-sky-400 hover:underline"
                >
                  All
                </button>
                <span className="text-border">|</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedServerIds(
                      servers.filter((s) => s.environment === 'production').map((s) => s.id)
                    )
                  }
                  className="text-emerald-400 hover:underline"
                >
                  Prod
                </button>
                <span className="text-border">|</span>
                <button
                  type="button"
                  onClick={() => setSelectedServerIds([])}
                  className="text-muted-foreground hover:text-foreground hover:underline"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
              <Input
                value={serverFilter}
                onChange={(e) => setServerFilter(e.target.value)}
                placeholder="Filter servers by name, IP, environment..."
                className="pl-8 h-8 text-xs bg-background"
              />
            </div>

            <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
              {filteredServers.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-6">
                  No servers found.
                </p>
              ) : (
                filteredServers.map((srv) => {
                  const checked = selectedServerIds.includes(srv.id);
                  const count = scheduleCountByServer[srv.id] || 0;
                  return (
                    <label
                      key={srv.id}
                      className={`flex items-center justify-between gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                        checked
                          ? 'border-emerald-500/40 bg-emerald-500/10'
                          : 'border-border/70 bg-background/50 hover:bg-muted/30'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleServerSelection(srv.id)}
                          className="rounded border-border accent-emerald-500 h-3.5 w-3.5"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-foreground truncate">{srv.name}</span>
                            <Badge variant="outline" className="text-[9px] px-1.5 py-0 capitalize">
                              {srv.environment}
                            </Badge>
                          </div>
                          <p className="text-[10px] text-muted-foreground font-mono truncate">
                            {srv.username}@{srv.hostname}:{srv.ssh_port}
                          </p>
                        </div>
                      </div>
                      {count > 0 && (
                        <Badge variant="outline" className="text-[10px] shrink-0 border-border text-muted-foreground">
                          {count} cron{count > 1 ? 's' : ''}
                        </Badge>
                      )}
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-border/60">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Button
                onClick={handleDeployToServers}
                disabled={deploying || runningAllNow || selectedServerIds.length === 0}
                className="h-9 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                {deploying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : editingSchedule &&
                  selectedServerIds.length === 1 &&
                  selectedServerIds[0] === editingSchedule.server_id ? (
                  <Edit3 className="w-3.5 h-3.5" />
                ) : (
                  <Rocket className="w-3.5 h-3.5" />
                )}
                {editingSchedule &&
                selectedServerIds.length === 1 &&
                selectedServerIds[0] === editingSchedule.server_id
                  ? 'Save & Update Cron Job'
                  : `Deploy Cron Policy (${selectedServerIds.length})`}
              </Button>
              <Button
                variant="outline"
                onClick={handleRunAdhocOrSelectedNow}
                disabled={deploying || runningAllNow || selectedServerIds.length === 0}
                className="h-9 text-xs gap-1.5"
              >
                {runningAllNow ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                Run Backup &amp; Sync Now
              </Button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              Deploy installs native autonomous Linux cron scripts on each server. &ldquo;Run Now&rdquo; executes in parallel across selected servers.
            </p>
          </div>
        </div>
      </div>

      {/* Live Deploy / Parallel Run Results */}
      {(deployResults || runResults) && (
        <div className="rounded-2xl border border-border bg-card/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5 text-sky-400" />
              {runResults ? 'Parallel Fleet Execution Results' : 'Fleet Cron Deployment Results'}
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setDeployResults(null);
                setRunResults(null);
              }}
              className="h-6 text-[11px]"
            >
              Dismiss
            </Button>
          </div>

          <div className="space-y-2">
            {deployResults?.map((r) => (
              <div
                key={`dep-${r.server_id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-border/70 bg-background/60 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {r.success ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  )}
                  <span className="font-medium text-foreground shrink-0">{r.server_name}</span>
                  <span className="text-muted-foreground truncate">{r.message}</span>
                </div>
                <Badge
                  variant="outline"
                  className={r.success ? 'border-emerald-500/40 text-emerald-400 text-[10px]' : 'border-rose-500/40 text-rose-400 text-[10px]'}
                >
                  {r.success ? 'Deployed' : 'Failed'}
                </Badge>
              </div>
            ))}

            {runResults?.map((r) => {
              const key = `${r.server_id}-${r.schedule_id || 'adhoc'}`;
              const expanded = expandedOutputKey === key;
              return (
                <div
                  key={key}
                  className="rounded-xl border border-border/70 bg-background/60 overflow-hidden"
                >
                  <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      {r.success ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                      <span className="font-medium text-foreground shrink-0">{r.server_name}</span>
                      {r.schedule_name && (
                        <Badge variant="outline" className="text-[10px] shrink-0">
                          {r.schedule_name}
                        </Badge>
                      )}
                      <span className="text-muted-foreground truncate font-mono text-[11px]">
                        {r.cloud_remote_path || r.archive_file || r.message}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setExpandedOutputKey(expanded ? null : key)}
                      className="h-6 text-[11px]"
                    >
                      {expanded ? 'Hide Log' : 'View Log'}
                    </Button>
                  </div>
                  {expanded && (
                    <pre className="p-3 border-t border-border/50 bg-black/40 text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-48">
                      {r.output || r.message}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 3: Fleet-Wide Active Cron Schedules */}
      <div className="rounded-2xl border border-border bg-card/60 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              Deployed Backup Cron Schedules Across Fleet ({schedules.length})
            </h3>
            <p className="text-xs text-muted-foreground">
              Autonomous Linux cron jobs running independently on each managed server.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
              <Input
                value={scheduleSearch}
                onChange={(e) => setScheduleSearch(e.target.value)}
                placeholder="Filter schedules..."
                className="pl-8 h-8 w-48 text-xs bg-background"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleRunAllActiveSchedulesNow}
              disabled={runningAllNow || schedules.filter((s) => s.enabled || s.is_active).length === 0}
              className="h-8 text-xs gap-1.5"
            >
              {runningAllNow ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Run All Active Now
            </Button>
          </div>
        </div>

        {filteredSchedules.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-6">
            No fleet backup schedules deployed yet. Select servers above and click &ldquo;Deploy Cron Policy&rdquo;.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 pr-3">Server</th>
                  <th className="py-2 pr-3">Policy &amp; Target</th>
                  <th className="py-2 pr-3">Cron &amp; Timezone</th>
                  <th className="py-2 pr-3">Cloud &amp; Lifecycle</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {filteredSchedules.map((sched) => {
                  const active = Boolean(sched.enabled ?? sched.is_active);
                  const provider = (sched.cloud_provider || sched.storage_provider || 'none').toLowerCase();
                  const busy = activeScheduleActionId === sched.id;
                  return (
                    <tr key={sched.id} className="hover:bg-muted/20">
                      <td className="py-2.5 pr-3 align-top">
                        <div className="font-medium text-foreground">{sched.server_name || sched.server_id}</div>
                        {sched.server_hostname && (
                          <div className="text-[10px] font-mono text-muted-foreground">{sched.server_hostname}</div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <div className="font-medium text-foreground">{sched.name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                            {formatBackupTargetBadge(sched.target_type)}
                          </Badge>
                          <span className="text-[10px] font-mono text-muted-foreground truncate max-w-[180px]">
                            {sched.target_name}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 align-top font-mono">
                        <div className="text-foreground">{sched.cron_expression}</div>
                        <div className="text-[10px] text-muted-foreground">{sched.timezone || 'UTC'}</div>
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge
                            variant="outline"
                            className={
                              provider === 'dropbox'
                                ? 'text-[10px] border-sky-500/40 text-sky-400'
                                : provider === 's3'
                                  ? 'text-[10px] border-amber-500/40 text-amber-400'
                                  : 'text-[10px]'
                            }
                          >
                            {provider === 'none' ? 'Local Only' : provider.toUpperCase()}
                          </Badge>
                          {provider !== 'none' && (
                            <span className="text-[10px] text-muted-foreground">
                              Keep {sched.cloud_retention_count ?? 7} runs
                            </span>
                          )}
                        </div>
                        {sched.delete_local_after_upload && (
                          <span className="text-[10px] text-emerald-400 block mt-0.5">
                            Deletes local after upload
                          </span>
                        )}
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-background/80 border border-border/60 text-muted-foreground">
                            .{sched.dump_format || 'sql'}
                          </span>
                          {sched.cloud_path_template && (
                            <span
                              className="text-[10px] font-mono text-sky-400/90 truncate max-w-[180px]"
                              title={sched.cloud_path_template}
                            >
                              {sched.cloud_path_template}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <Badge
                          variant="outline"
                          className={
                            active
                              ? 'text-[10px] border-emerald-500/40 text-emerald-400'
                              : 'text-[10px] text-muted-foreground'
                          }
                        >
                          {active ? sched.last_status || 'active' : 'paused'}
                        </Badge>
                        {sched.last_run_at && (
                          <div className="text-[10px] text-muted-foreground mt-0.5">
                            {new Date(sched.last_run_at).toLocaleString()}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 text-right align-top">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busy}
                            onClick={() => handleEditSingleSchedule(sched)}
                            className="h-7 w-7"
                            title="Edit schedule"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={() => handleRunSingleSchedule(sched)}
                            className="h-7 px-2 text-[11px]"
                            title="Run now"
                          >
                            {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busy}
                            onClick={() => handleToggleSingleSchedule(sched)}
                            className="h-7 w-7"
                            title={active ? 'Pause schedule' : 'Resume schedule'}
                          >
                            {active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            disabled={busy}
                            onClick={() => handleDeleteSingleSchedule(sched)}
                            className="h-7 w-7 text-destructive hover:text-destructive"
                            title="Delete schedule"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Cloud Storage Account Modal */}
      <Dialog open={cloudModalOpen} onOpenChange={setCloudModalOpen}>
        <DialogContent className="max-w-xl bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base">
              {editingCloudId ? 'Edit Cloud Storage Account' : 'Add Cloud Storage Account'}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Credentials are stored in your OS Keychain and never persisted in plaintext SQLite rows.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveCloudConfig} className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-foreground">Account Label *</label>
                <Input
                  value={cloudName}
                  onChange={(e) => setCloudName(e.target.value)}
                  placeholder="Dropbox Production Backups"
                  className="mt-1 h-8 text-xs bg-background"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground">Provider</label>
                <div className="grid grid-cols-2 gap-1.5 mt-1">
                  <button
                    type="button"
                    onClick={() => setCloudForm((f) => ({ ...f, provider: 'dropbox' }))}
                    className={`h-8 rounded-md text-xs font-medium border transition-colors ${
                      cloudForm.provider === 'dropbox'
                        ? 'border-sky-500 bg-sky-500/15 text-sky-400'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Dropbox
                  </button>
                  <button
                    type="button"
                    onClick={() => setCloudForm((f) => ({ ...f, provider: 's3' }))}
                    className={`h-8 rounded-md text-xs font-medium border transition-colors ${
                      cloudForm.provider === 's3'
                        ? 'border-amber-500 bg-amber-500/15 text-amber-400'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    Amazon S3
                  </button>
                </div>
              </div>
            </div>

            <CloudConfigFields value={cloudForm} onChange={setCloudForm} />

            {servers.length > 0 && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <select
                  value={cloudTestServerId}
                  onChange={(e) => setCloudTestServerId(e.target.value)}
                  className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground max-w-[240px]"
                >
                  {servers.map((srv) => (
                    <option key={srv.id} value={srv.id}>
                      Verify via: {srv.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleTestCloudModal}
                  disabled={testingCloud}
                  className="h-8 text-xs gap-1.5"
                >
                  {testingCloud ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                  Test Cloud Credentials
                </Button>
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={() => setCloudModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={savingCloud}>
                {savingCloud ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : null}
                Save to Keychain
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Schedule Execution Output Log Modal */}
      <Dialog open={Boolean(scheduleLogDialog)} onOpenChange={(o) => !o && setScheduleLogDialog(null)}>
        <DialogContent className="max-w-2xl bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-sm flex items-center gap-2">
              {scheduleLogDialog?.success ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-400" />
              )}
              {scheduleLogDialog?.title}
            </DialogTitle>
          </DialogHeader>
          <pre className="p-3 rounded-xl border border-border bg-black/50 text-[11px] font-mono text-muted-foreground overflow-x-auto max-h-80 whitespace-pre-wrap">
            {scheduleLogDialog?.output}
          </pre>
          <DialogFooter>
            <Button size="sm" onClick={() => setScheduleLogDialog(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
