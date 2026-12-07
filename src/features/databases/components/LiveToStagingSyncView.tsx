import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  Server as ServerIcon,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  listServerDatabases,
  listServers,
  syncLiveDbToStaging,
  type Server,
  type SyncDbToStagingResult,
} from '@/lib/tauri-client';
import type { DatabaseCredentials, DatabaseEngine } from '@/types';

interface LiveToStagingSyncViewProps {
  serverId: string;
  engine: DatabaseEngine;
  currentDb: string;
  credentials?: DatabaseCredentials;
}

export const LiveToStagingSyncView: React.FC<LiveToStagingSyncViewProps> = ({
  serverId,
  engine,
  currentDb,
  credentials,
}) => {
  const [servers, setServers] = useState<Server[]>([]);
  const [syncEngine, setSyncEngine] = useState<'postgres' | 'mysql'>(
    engine === 'mysql' ? 'mysql' : 'postgres'
  );

  // Source (Live)
  const [sourceServerId, setSourceServerId] = useState<string>(serverId);
  const [sourceDbs, setSourceDbs] = useState<string[]>([]);
  const [sourceDb, setSourceDb] = useState<string>(currentDb || '');
  const [loadingSourceDbs, setLoadingSourceDbs] = useState(false);

  // Target (Staging)
  const [targetServerId, setTargetServerId] = useState<string>('');
  const [targetDbs, setTargetDbs] = useState<string[]>([]);
  const [targetDb, setTargetDb] = useState<string>(currentDb || '');
  const [loadingTargetDbs, setLoadingTargetDbs] = useState(false);

  // Optional Credentials
  const [showAdvancedCreds, setShowAdvancedCreds] = useState(false);
  const [srcUser, setSrcUser] = useState(credentials?.user || '');
  const [srcPassword, setSrcPassword] = useState(credentials?.password || '');
  const [srcHost, setSrcHost] = useState(credentials?.host || '');
  const [srcPort, setSrcPort] = useState(credentials?.port ? String(credentials.port) : '');

  const [tgtUser, setTgtUser] = useState('');
  const [tgtPassword, setTgtPassword] = useState('');
  const [tgtHost, setTgtHost] = useState('');
  const [tgtPort, setTgtPort] = useState('');

  // Safety & Options
  const [createSafetyBackup, setCreateSafetyBackup] = useState(true);
  const [dropRecreate, setDropRecreate] = useState(true);
  const [excludeTablesText, setExcludeTablesText] = useState('');
  const [postSyncSql, setPostSyncSql] = useState('');

  // Execution & Progress
  const [syncing, setSyncing] = useState(false);
  const [liveStepMsg, setLiveStepMsg] = useState<string>('');
  const [result, setResult] = useState<SyncDbToStagingResult | null>(null);

  useEffect(() => {
    listServers()
      .then((list) => {
        setServers(list);
        if (!targetServerId && list.length > 0) {
          const stagingMatch = list.find(
            (s) =>
              s.id !== serverId &&
              /stag|dev|test|qa|uat/i.test(`${s.name} ${s.environment || ''}`)
          );
          const other = list.find((s) => s.id !== serverId);
          setTargetServerId(stagingMatch?.id || other?.id || serverId);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const fetchDbs = async (srvId: string, which: 'source' | 'target') => {
    if (!srvId) return;
    if (which === 'source') setLoadingSourceDbs(true);
    else setLoadingTargetDbs(true);
    try {
      const list = await listServerDatabases(srvId, {
        target_type: syncEngine,
        db_user: which === 'source' ? srcUser.trim() || undefined : tgtUser.trim() || undefined,
        db_password: which === 'source' ? srcPassword.trim() || undefined : tgtPassword.trim() || undefined,
        db_host: which === 'source' ? srcHost.trim() || undefined : tgtHost.trim() || undefined,
        db_port:
          which === 'source'
            ? srcPort.trim()
              ? Number(srcPort)
              : undefined
            : tgtPort.trim()
              ? Number(tgtPort)
              : undefined,
      });
      if (which === 'source') {
        setSourceDbs(list);
        if (list.length > 0 && !sourceDb) setSourceDb(list[0]);
      } else {
        setTargetDbs(list);
        if (list.length > 0 && !targetDb) setTargetDb(list[0]);
      }
    } catch {
      // Ignore silent discovery failure; user can still type DB name
    } finally {
      if (which === 'source') setLoadingSourceDbs(false);
      else setLoadingTargetDbs(false);
    }
  };

  useEffect(() => {
    if (sourceServerId) fetchDbs(sourceServerId, 'source');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceServerId, syncEngine]);

  useEffect(() => {
    if (targetServerId) fetchDbs(targetServerId, 'target');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetServerId, syncEngine]);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    listen<{ step: string; message: string }>('db-sync://progress', (ev) => {
      setLiveStepMsg(`[${ev.payload.step}] ${ev.payload.message}`);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleRunSync = async () => {
    if (!sourceServerId || !targetServerId || !sourceDb.trim() || !targetDb.trim()) {
      toast.error('Select Source & Target servers and databases');
      return;
    }
    if (sourceServerId === targetServerId && sourceDb.trim() === targetDb.trim()) {
      toast.error('Source and Target cannot be the exact same database on the same server');
      return;
    }

    const tgtSrvName = servers.find((s) => s.id === targetServerId)?.name || targetServerId;
    const confirmed = window.confirm(
      `Overwrite "${targetDb.trim()}" on "${tgtSrvName}" with a live snapshot of "${sourceDb.trim()}"?\n\n` +
        (createSafetyBackup
          ? 'A pre-sync safety backup of Staging will be saved in /var/backups first.'
          : 'Pre-sync safety backup is DISABLED.')
    );
    if (!confirmed) return;

    setSyncing(true);
    setResult(null);
    setLiveStepMsg('Starting Live -> Staging database sync...');
    try {
      const excluded = excludeTablesText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await syncLiveDbToStaging({
        source_server_id: sourceServerId,
        target_server_id: targetServerId,
        engine: syncEngine,
        source_db: sourceDb.trim(),
        target_db: targetDb.trim(),
        source_user: srcUser.trim() || undefined,
        source_password: srcPassword.trim() || undefined,
        source_host: srcHost.trim() || undefined,
        source_port: srcPort.trim() ? Number(srcPort) : undefined,
        target_user: tgtUser.trim() || undefined,
        target_password: tgtPassword.trim() || undefined,
        target_host: tgtHost.trim() || undefined,
        target_port: tgtPort.trim() ? Number(tgtPort) : undefined,
        create_staging_safety_backup: createSafetyBackup,
        drop_and_recreate_target: dropRecreate,
        exclude_tables: excluded.length > 0 ? excluded : undefined,
        post_sync_sql: postSyncSql.trim() || undefined,
      });
      setResult(res);
      toast.success(`Synced "${sourceDb}" -> "${targetDb}" in ${(res.duration_ms / 1000).toFixed(1)}s`);
    } catch (err: any) {
      toast.error('Live -> Staging sync failed', { description: err?.message || String(err) });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4 p-1">
      {/* Header */}
      <div className="rounded-xl border border-border bg-card/60 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              1-Click Live → Staging Database Sync
            </h3>
            <p className="text-xs text-muted-foreground">
              Dump your live PostgreSQL or MySQL database, stream it securely over SSH, take an automatic pre-sync Staging safety backup, and restore in one click.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">Engine:</span>
            <select
              value={syncEngine}
              onChange={(e) => setSyncEngine(e.target.value as 'postgres' | 'mysql')}
              className="h-8 rounded-md border border-input bg-background px-2.5 text-xs font-mono"
            >
              <option value="postgres">PostgreSQL</option>
              <option value="mysql">MySQL / MariaDB</option>
            </select>
          </div>
        </div>

        {/* Source -> Target Matrix */}
        <div className="grid grid-cols-1 lg:grid-cols-11 gap-3 items-stretch text-xs">
          {/* Source (Live) */}
          <div className="lg:col-span-5 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                <ServerIcon className="w-3.5 h-3.5" />
                Source (Live / Production)
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={() => fetchDbs(sourceServerId, 'source')}
                className="h-6 w-6"
                title="Refresh databases"
              >
                <RefreshCw className={`w-3 h-3 ${loadingSourceDbs ? 'animate-spin' : ''}`} />
              </Button>
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground">Source Server</label>
              <select
                value={sourceServerId}
                onChange={(e) => setSourceServerId(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
              >
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.hostname})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground">Live Database Name</label>
              <div className="mt-1 flex gap-1.5">
                {sourceDbs.length > 0 && (
                  <select
                    value={sourceDbs.includes(sourceDb) ? sourceDb : ''}
                    onChange={(e) => setSourceDb(e.target.value)}
                    className="w-1/2 h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="">Pick DB...</option>
                    {sourceDbs.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
                <Input
                  value={sourceDb}
                  onChange={(e) => setSourceDb(e.target.value)}
                  placeholder="prod_database"
                  className="h-8 text-xs font-mono bg-background flex-1"
                />
              </div>
            </div>
          </div>

          <div className="lg:col-span-1 flex items-center justify-center py-1">
            <div className="w-8 h-8 rounded-full border border-border bg-background flex items-center justify-center text-emerald-400">
              <ArrowRight className="w-4 h-4" />
            </div>
          </div>

          {/* Target (Staging) */}
          <div className="lg:col-span-5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5" />
                Target (Staging / Clone)
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={() => fetchDbs(targetServerId, 'target')}
                className="h-6 w-6"
                title="Refresh databases"
              >
                <RefreshCw className={`w-3 h-3 ${loadingTargetDbs ? 'animate-spin' : ''}`} />
              </Button>
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground">Staging Server</label>
              <select
                value={targetServerId}
                onChange={(e) => setTargetServerId(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
              >
                {servers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.hostname})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-[11px] text-muted-foreground">Staging Database Name</label>
              <div className="mt-1 flex gap-1.5">
                {targetDbs.length > 0 && (
                  <select
                    value={targetDbs.includes(targetDb) ? targetDb : ''}
                    onChange={(e) => setTargetDb(e.target.value)}
                    className="w-1/2 h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="">Pick DB...</option>
                    {targetDbs.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                )}
                <Input
                  value={targetDb}
                  onChange={(e) => setTargetDb(e.target.value)}
                  placeholder="staging_database"
                  className="h-8 text-xs font-mono bg-background flex-1"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Safety Options */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/40 px-3 py-2.5">
            <div>
              <p className="font-medium text-foreground flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Pre-Sync Staging Safety Backup
              </p>
              <p className="text-[11px] text-muted-foreground">
                Saves Staging dump to <code>/var/backups/pre_sync_*.sql.gz</code> before overwrite
              </p>
            </div>
            <Switch checked={createSafetyBackup} onCheckedChange={setCreateSafetyBackup} />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/70 bg-background/40 px-3 py-2.5">
            <div>
              <p className="font-medium text-foreground">Clean Recreate Target DB</p>
              <p className="text-[11px] text-muted-foreground">
                Drops &amp; recreates Staging DB cleanly to avoid schema/key conflicts
              </p>
            </div>
            <Switch checked={dropRecreate} onCheckedChange={setDropRecreate} />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="text-[11px] text-muted-foreground">Exclude Heavy Tables (optional, comma-separated)</label>
            <Input
              value={excludeTablesText}
              onChange={(e) => setExcludeTablesText(e.target.value)}
              placeholder="e.g. ActivityLog, sessions, audit_logs"
              className="mt-1 h-8 text-xs font-mono bg-background"
            />
          </div>
          <div>
            <label className="text-[11px] text-muted-foreground">Post-Sync Staging SQL (optional)</label>
            <Input
              value={postSyncSql}
              onChange={(e) => setPostSyncSql(e.target.value)}
              placeholder="e.g. UPDATE settings SET url='https://staging.example.com';"
              className="mt-1 h-8 text-xs font-mono bg-background"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => setShowAdvancedCreds((v) => !v)}
            className="text-[11px] text-sky-400 hover:underline"
          >
            {showAdvancedCreds ? 'Hide Custom DB Credentials' : 'Override Source / Staging DB Credentials'}
          </button>

          <Button
            type="button"
            disabled={syncing || !sourceDb.trim() || !targetDb.trim()}
            onClick={handleRunSync}
            className="h-9 text-xs gap-2 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
          >
            {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            {syncing ? 'Syncing Live -> Staging...' : 'Sync Live -> Staging Now'}
          </Button>
        </div>

        {showAdvancedCreds && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border/50 text-xs">
            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-emerald-400">Source DB Credentials</p>
              <div className="grid grid-cols-2 gap-2">
                <Input value={srcUser} onChange={(e) => setSrcUser(e.target.value)} placeholder="User (auto)" className="h-7 text-xs font-mono bg-background" />
                <Input type="password" value={srcPassword} onChange={(e) => setSrcPassword(e.target.value)} placeholder="Password" className="h-7 text-xs font-mono bg-background" />
                <Input value={srcHost} onChange={(e) => setSrcHost(e.target.value)} placeholder="Host (localhost)" className="h-7 text-xs font-mono bg-background" />
                <Input value={srcPort} onChange={(e) => setSrcPort(e.target.value)} placeholder="Port (default)" className="h-7 text-xs font-mono bg-background" />
              </div>
            </div>
            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-amber-400">Staging DB Credentials</p>
              <div className="grid grid-cols-2 gap-2">
                <Input value={tgtUser} onChange={(e) => setTgtUser(e.target.value)} placeholder="User (auto)" className="h-7 text-xs font-mono bg-background" />
                <Input type="password" value={tgtPassword} onChange={(e) => setTgtPassword(e.target.value)} placeholder="Password" className="h-7 text-xs font-mono bg-background" />
                <Input value={tgtHost} onChange={(e) => setTgtHost(e.target.value)} placeholder="Host (localhost)" className="h-7 text-xs font-mono bg-background" />
                <Input value={tgtPort} onChange={(e) => setTgtPort(e.target.value)} placeholder="Port (default)" className="h-7 text-xs font-mono bg-background" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Live Progress / Result Log */}
      {(syncing || result) && (
        <div className="rounded-xl border border-border bg-card/60 p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-2">
              {syncing ? (
                <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              )}
              {syncing ? liveStepMsg || 'Running sync...' : 'Sync Complete'}
            </span>
            {result && (
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono text-[10px] border-emerald-500/40 text-emerald-400">
                  {(result.bytes_transferred / (1024 * 1024)).toFixed(2)} MB
                </Badge>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {(result.duration_ms / 1000).toFixed(1)}s
                </Badge>
              </div>
            )}
          </div>

          {result?.safety_backup_path && (
            <p className="text-[11px] font-mono text-amber-300">
              Staging Safety Backup: {result.safety_backup_path}
            </p>
          )}

          {result && result.logs.length > 0 && (
            <pre className="rounded-lg bg-black/50 border border-border p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-48">
              {result.logs.join('\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};
