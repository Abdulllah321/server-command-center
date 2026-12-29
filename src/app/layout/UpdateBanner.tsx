import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, DownloadCloud, Loader2, X, ArrowRight } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@/components/ui/button';
import {
  checkForUpdates,
  APP_VERSION,
  type UpdateCheckResult
} from '@/lib/update-checker';
import {
  downloadAndInstallUpdate,
  type DownloadUpdateProgressPayload
} from '@/lib/tauri-client';
import { toast } from 'sonner';

export const UpdateBanner = () => {
  const navigate = useNavigate();
  const [update, setUpdate] = useState<UpdateCheckResult | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [installing, setInstalling] = useState<{
    percent: number;
    phase: 'downloading' | 'installing';
  } | null>(null);

  useEffect(() => {
    const enabled = localStorage.getItem('auto_check_updates') !== 'false';
    if (!enabled) return;

    let cancelled = false;
    const runCheck = async () => {
      try {
        const res = await checkForUpdates();
        if (cancelled) return;
        if (res.hasUpdate) {
          const dismissedVer = sessionStorage.getItem('scc_dismissed_update_version');
          if (dismissedVer === res.latestVersion) return;
          setUpdate(res);
        }
      } catch {
        // Silent fail if offline
      }
    };

    const initialTimer = setTimeout(runCheck, 2000);
    const interval = setInterval(runCheck, 30 * 60 * 1000);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, []);

  if (!update || !update.hasUpdate || dismissed) {
    return null;
  }

  const handleOneClickUpdate = async () => {
    const downloadUrl = update.exeInstallerUrl || update.exePortableUrl;
    if (!downloadUrl) {
      navigate('/settings?tab=updates');
      return;
    }

    const filename =
      downloadUrl.split('/').pop() ||
      `Server.Command.Center_${update.latestVersion}_x64-setup.exe`;

    setInstalling({ percent: 0, phase: 'downloading' });
    let unlisten: (() => void) | null = null;

    try {
      unlisten = await listen<DownloadUpdateProgressPayload>(
        'update-download-progress',
        (event) => {
          setInstalling({
            percent: event.payload.percent,
            phase: event.payload.percent >= 100 ? 'installing' : 'downloading',
          });
        }
      );

      await downloadAndInstallUpdate({
        downloadUrl,
        filename,
        totalBytes: 0,
      });

      setInstalling({ percent: 100, phase: 'installing' });
      toast.success(`Installing v${update.latestVersion} silently — app will relaunch automatically.`);
    } catch (err: any) {
      setInstalling(null);
      toast.error('Auto-update failed', {
        description: err?.message || String(err),
      });
    } finally {
      if (unlisten) unlisten();
    }
  };

  const handleDismiss = () => {
    sessionStorage.setItem('scc_dismissed_update_version', update.latestVersion);
    setDismissed(true);
  };

  return (
    <div className="w-full shrink-0 bg-gradient-to-r from-emerald-600/20 via-sky-600/20 to-indigo-600/20 border-b border-emerald-500/30 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs backdrop-blur-md">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-mono font-semibold text-[11px] shrink-0">
          <Sparkles className="h-3 w-3" />
          v{update.latestVersion} Available
        </span>
        <span className="text-foreground font-medium truncate">
          {installing
            ? installing.phase === 'installing'
              ? 'Installing silently & relaunching automatically...'
              : `Downloading v${update.latestVersion} silently (${installing.percent}%)...`
            : `A newer version of Server Command Center is ready (current: v${APP_VERSION}). 1-click silent update—no wizard required.`}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {installing ? (
          <div className="flex items-center gap-2">
            <div className="w-28 h-1.5 rounded-full bg-black/40 overflow-hidden border border-emerald-500/30">
              <div
                className="h-full bg-emerald-400 transition-all duration-200"
                style={{ width: `${Math.max(installing.percent, 8)}%` }}
              />
            </div>
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
          </div>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => navigate('/settings?tab=updates')}
              className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground gap-1"
            >
              What&apos;s New
              <ArrowRight className="h-3 w-3" />
            </Button>
            <Button
              size="sm"
              onClick={handleOneClickUpdate}
              className="h-7 px-3 text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white gap-1.5 shadow-sm"
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              Update &amp; Relaunch
            </Button>
            <button
              type="button"
              onClick={handleDismiss}
              title="Dismiss for this session"
              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted/60 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};
