import { useState } from 'react';
import {
  HardDrive,
  RefreshCw,
  Trash2,
  Loader2,
  ShieldAlert,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  type DiskGuardReport,
  inspectServerDiskUsage,
  reclaimServerDisk,
  toggleWeeklyDiskGuardCron
} from '@/lib/tauri-client';
import { toast } from 'sonner';
import { cn } from 'cn';

interface DiskGuardCardProps {
  serverId: string;
}

export const DiskGuardCard: React.FC<DiskGuardCardProps> = ({ serverId }) => {
  const [report, setReport] = useState<DiskGuardReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [togglingCron, setTogglingCron] = useState(false);
  const [includeDocker, setIncludeDocker] = useState(false);

  const handleScan = async () => {
    setLoading(true);
    try {
      const data = await inspectServerDiskUsage(serverId);
      setReport(data);
    } catch (err: any) {
      toast.error('Failed to scan server disk', { description: err?.message || String(err) });
    } finally {
      setLoading(false);
    }
  };

  const handleReclaim = async () => {
    setCleaning(true);
    try {
      const res = await reclaimServerDisk(serverId, {
        purge_build_temp: true,
        flush_pm2_logs: true,
        vacuum_journal: true,
        clean_apt_cache: true,
        prune_docker: includeDocker,
        prune_old_releases: true,
      });
      toast.success(
        `Reclaimed ${(res.reclaimed_mb / 1024).toFixed(2)} GB (${res.reclaimed_mb} MB) — ${res.used_pct_after}% used`
      );
      await handleScan();
    } catch (err: any) {
      toast.error('Disk cleanup failed', { description: err?.message || String(err) });
    } finally {
      setCleaning(false);
    }
  };

  const handleToggleCron = async (enabled: boolean) => {
    setTogglingCron(true);
    try {
      const msg = await toggleWeeklyDiskGuardCron(serverId, enabled);
      toast.success(msg);
      if (report) {
        setReport({ ...report, weekly_auto_clean_enabled: enabled });
      }
    } catch (err: any) {
      toast.error('Failed to toggle weekly Disk Guard', { description: err?.message || String(err) });
    } finally {
      setTogglingCron(false);
    }
  };

  const fmtSize = (mb: number) =>
    mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb} MB`;

  const buildTempCat = report?.categories.find((c) => c.id === 'build_temp');
  const hasBomb = (buildTempCat?.size_mb || 0) >= 500 || (report?.used_pct || 0) >= 85;

  return (
    <div
      className={cn(
        'p-5 rounded-2xl border bg-card/80 shadow-sm space-y-4',
        hasBomb ? 'border-rose-500/40 bg-rose-500/5' : 'border-border'
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'w-9 h-9 rounded-xl border flex items-center justify-center',
              hasBomb
                ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
                : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
            )}
          >
            {hasBomb ? <ShieldAlert className="h-4 w-4" /> : <HardDrive className="h-4 w-4" />}
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              Global Disk Guard &amp; 1-Click Cleaner
              {report && (
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[10px] font-mono',
                    report.used_pct >= 85
                      ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                      : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  )}
                >
                  {report.used_pct}% Used • {fmtSize(report.free_mb)} Free
                </Badge>
              )}
            </h3>
            <p className="text-xs text-muted-foreground">
              Detects `_build_tmp` bombs, PM2 logs, journalctl bloat, APT cache &amp; old releases across the server.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" disabled={loading} onClick={handleScan} className="h-8 text-xs gap-1.5">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            {report ? 'Re-Scan Disk' : 'Scan Disk Breakdown'}
          </Button>
          {report && (
            <Button
              size="sm"
              disabled={cleaning}
              onClick={handleReclaim}
              className="h-8 text-xs gap-1.5 bg-rose-600 hover:bg-rose-500 text-white"
            >
              {cleaning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              Reclaim Disk Space
            </Button>
          )}
        </div>
      </div>

      {report && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {report.categories.map((cat) => (
              <div
                key={cat.id}
                className={cn(
                  'p-3 rounded-xl border bg-muted/30 space-y-1',
                  cat.id === 'build_temp' && cat.size_mb >= 500
                    ? 'border-rose-500/40 bg-rose-500/10'
                    : 'border-border'
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium text-foreground truncate">{cat.label}</span>
                  {cat.reclaimable && (
                    <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                  )}
                </div>
                <p className="text-sm font-mono font-bold text-foreground">{fmtSize(cat.size_mb)}</p>
                <p className="text-[10px] font-mono text-muted-foreground truncate">{cat.path_hint}</p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border/60 text-xs">
            <label className="flex items-center gap-2 text-muted-foreground cursor-pointer">
              <Switch checked={includeDocker} onCheckedChange={setIncludeDocker} />
              Also prune unused Docker images &amp; build cache on clean
            </label>
            <label className="flex items-center gap-2 text-foreground cursor-pointer">
              <Clock className="h-3.5 w-3.5 text-sky-400" />
              <span>Weekly Auto-Clean Cron (Sundays 4 AM)</span>
              <Switch
                checked={report.weekly_auto_clean_enabled}
                disabled={togglingCron}
                onCheckedChange={handleToggleCron}
              />
            </label>
          </div>
        </>
      )}
    </div>
  );
};
