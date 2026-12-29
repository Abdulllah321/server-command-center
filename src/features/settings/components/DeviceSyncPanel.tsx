import { useState, useEffect } from 'react';
import {
  RefreshCw,
  Cloud,
  Lock,
  KeyRound,
  Download,
  Upload,
  CheckCircle2,
  Loader2,
  Laptop,
  Smartphone,
  Monitor,
  Copy,
  Check
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  type SyncConfigStatus,
  type SyncMergeSummary,
  getSyncStatus,
  saveSyncGithubToken,
  syncWithGithubGist,
  exportEncryptedSyncBundle,
  importEncryptedSyncBundle
} from '@/lib/tauri-client';
import { toast } from 'sonner';

export const DeviceSyncPanel = () => {
  const [status, setStatus] = useState<SyncConfigStatus | null>(null);
  const [githubPat, setGithubPat] = useState('');
  const [savingPat, setSavingPat] = useState(false);

  const [passphrase, setPassphrase] = useState('');
  const [gistId, setGistId] = useState('');
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [lastSummary, setLastSummary] = useState<SyncMergeSummary | null>(null);

  // Offline / Manual Encrypted Bundle State
  const [exportedBundle, setExportedBundle] = useState('');
  const [importBundleText, setImportBundleText] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [copiedBundle, setCopiedBundle] = useState(false);

  const loadStatus = async () => {
    try {
      const s = await getSyncStatus();
      setStatus(s);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadStatus();
    const savedGist = localStorage.getItem('scc_sync_gist_id');
    if (savedGist) setGistId(savedGist);
  }, []);

  const handleSavePat = async () => {
    if (!githubPat.trim()) {
      toast.error('Paste a GitHub Personal Access Token (with gist scope)');
      return;
    }
    setSavingPat(true);
    try {
      const msg = await saveSyncGithubToken(githubPat.trim());
      toast.success(msg);
      setGithubPat('');
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to save GitHub PAT', { description: err?.message || String(err) });
    } finally {
      setSavingPat(false);
    }
  };

  const handleCloudSync = async () => {
    if (passphrase.length < 8) {
      toast.error('Enter a Sync Passphrase (min 8 characters) — use the same passphrase on Laptop, PC & Mobile');
      return;
    }
    setSyncingCloud(true);
    try {
      const res = await syncWithGithubGist(passphrase, gistId.trim() || undefined, includeSecrets);
      setLastSummary(res);
      if (res.gist_id) {
        setGistId(res.gist_id);
        localStorage.setItem('scc_sync_gist_id', res.gist_id);
      }
      toast.success(res.message);
      await loadStatus();
    } catch (err: any) {
      toast.error('Cloud Sync failed', { description: err?.message || String(err) });
    } finally {
      setSyncingCloud(false);
    }
  };

  const handleExportBundle = async () => {
    if (passphrase.length < 8) {
      toast.error('Enter a Sync Passphrase (min 8 characters)');
      return;
    }
    setExporting(true);
    try {
      const bundle = await exportEncryptedSyncBundle(passphrase, includeSecrets);
      setExportedBundle(bundle);
      toast.success('Generated AES-256-GCM encrypted sync bundle');
    } catch (err: any) {
      toast.error('Export failed', { description: err?.message || String(err) });
    } finally {
      setExporting(false);
    }
  };

  const handleImportBundle = async () => {
    if (!importBundleText.trim() || passphrase.length < 8) {
      toast.error('Paste the encrypted sync bundle and enter your Sync Passphrase');
      return;
    }
    setImporting(true);
    try {
      const res = await importEncryptedSyncBundle(importBundleText, passphrase);
      setLastSummary(res);
      setImportBundleText('');
      toast.success(res.message);
      await loadStatus();
    } catch (err: any) {
      toast.error('Import failed', { description: err?.message || String(err) });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header Banner */}
      <div className="p-5 rounded-2xl border border-sky-500/30 bg-card/80 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <Cloud className="h-4 w-4 text-sky-400" />
            End-to-End Encrypted Multi-Device Sync
            <Badge variant="outline" className="text-[10px] font-mono bg-emerald-500/10 text-emerald-400 border-emerald-500/20">
              <Lock className="h-3 w-3 mr-1" /> Argon2id + AES-256-GCM
            </Badge>
          </h3>
          <p className="text-xs text-muted-foreground max-w-2xl">
            Keep your <strong>Laptop</strong>, <strong>Desktop PC</strong>, and <strong>Android Phone</strong> in perfect sync—merging servers, backup cron schedules, CI/CD apps, Cloudflare accounts, and encrypted credentials without overwriting anything.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono text-muted-foreground">
          <span className="flex items-center gap-1"><Laptop className="h-3.5 w-3.5 text-sky-400" /> Laptop</span>
          <span>↔</span>
          <span className="flex items-center gap-1"><Monitor className="h-3.5 w-3.5 text-purple-400" /> PC</span>
          <span>↔</span>
          <span className="flex items-center gap-1"><Smartphone className="h-3.5 w-3.5 text-emerald-400" /> Mobile</span>
        </div>
      </div>

      {/* Local Inventory Strip */}
      {status && (
        <div className="grid grid-cols-3 gap-3">
          <div className="p-3.5 rounded-xl border border-border bg-card/80">
            <span className="text-[10px] font-mono uppercase text-muted-foreground">Servers on This Device</span>
            <p className="text-lg font-mono font-bold text-foreground">{status.local_servers}</p>
          </div>
          <div className="p-3.5 rounded-xl border border-border bg-card/80">
            <span className="text-[10px] font-mono uppercase text-muted-foreground">Backup Cron Schedules</span>
            <p className="text-lg font-mono font-bold text-foreground">{status.local_backup_schedules}</p>
          </div>
          <div className="p-3.5 rounded-xl border border-border bg-card/80">
            <span className="text-[10px] font-mono uppercase text-muted-foreground">CI/CD Applications</span>
            <p className="text-lg font-mono font-bold text-foreground">{status.local_applications}</p>
          </div>
        </div>
      )}

      {/* Shared Encryption Passphrase Card */}
      <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-amber-400" />
              1. Zero-Knowledge Sync Passphrase
            </h4>
            <p className="text-xs text-muted-foreground">
              Enter the same passphrase on your Laptop, PC, and Mobile. Everything is encrypted locally with AES-256-GCM before leaving your device.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <Input
            type="password"
            placeholder="Enter Sync Passphrase (min 8 characters)..."
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            className="max-w-md h-9 text-xs font-mono"
          />
          <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
            <Switch checked={includeSecrets} onCheckedChange={setIncludeSecrets} />
            Include encrypted SSH passwords, sudo keys &amp; API tokens
          </label>
        </div>
      </div>

      {/* Method A: 1-Click Private GitHub Gist Cloud Sync */}
      <div className="p-5 rounded-2xl border border-sky-500/30 bg-card/80 space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <RefreshCw className="h-4 w-4 text-sky-400" />
              2. 1-Click Private GitHub Gist Cloud Sync (Recommended)
            </h4>
            <p className="text-xs text-muted-foreground">
              Automatically pulls &amp; merges changes from your other devices, then pushes the unified encrypted vault to a <strong>Secret GitHub Gist</strong> (free, zero backend server).
            </p>
          </div>
          <Badge
            variant="outline"
            className={
              status?.has_github_token
                ? 'text-[10px] bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'text-[10px] bg-amber-500/10 text-amber-400 border-amber-500/30'
            }
          >
            {status?.has_github_token ? 'GitHub PAT Connected' : 'PAT Needed'}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="password"
            placeholder="Paste GitHub PAT (with 'gist' scope) to save in Keychain..."
            value={githubPat}
            onChange={(e) => setGithubPat(e.target.value)}
            className="flex-1 min-w-[240px] h-8 text-xs font-mono"
          />
          <Button size="sm" variant="outline" disabled={savingPat} onClick={handleSavePat} className="h-8 text-xs gap-1.5">
            {savingPat && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save PAT
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder="Gist ID (leave blank to auto-discover or create on first sync)"
            value={gistId}
            onChange={(e) => setGistId(e.target.value)}
            className="flex-1 min-w-[240px] h-9 text-xs font-mono"
          />
          <Button
            size="default"
            disabled={syncingCloud || !status?.has_github_token}
            onClick={handleCloudSync}
            className="h-9 text-xs gap-2 font-semibold bg-sky-600 hover:bg-sky-500 text-white"
          >
            {syncingCloud ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Sync Now (2-Way Merge)
          </Button>
        </div>

        {lastSummary && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">{lastSummary.message}</p>
              {lastSummary.gist_id && (
                <p className="text-[11px] font-mono text-emerald-400/90 mt-0.5">
                  Secret Gist ID: {lastSummary.gist_id}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Method B: Offline Encrypted Bundle Export / Import */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Download className="h-3.5 w-3.5" />
              Export Encrypted Sync Bundle
            </h4>
            <Button size="sm" variant="outline" disabled={exporting} onClick={handleExportBundle} className="h-7 text-xs gap-1.5">
              {exporting && <Loader2 className="h-3 w-3 animate-spin" />}
              Generate Bundle
            </Button>
          </div>
          {exportedBundle && (
            <div className="relative">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(exportedBundle);
                  setCopiedBundle(true);
                  toast.success('Copied encrypted sync bundle');
                  setTimeout(() => setCopiedBundle(false), 1800);
                }}
                className="absolute top-2 right-2 h-6 text-[10px] gap-1 bg-background/90"
              >
                {copiedBundle ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </Button>
              <Textarea
                readOnly
                value={exportedBundle}
                className="h-32 font-mono text-[10px] bg-black/50"
              />
            </div>
          )}
        </div>

        <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              Import &amp; Merge Sync Bundle
            </h4>
            <Button size="sm" disabled={importing} onClick={handleImportBundle} className="h-7 text-xs gap-1.5">
              {importing && <Loader2 className="h-3 w-3 animate-spin" />}
              Decrypt &amp; Merge
            </Button>
          </div>
          <Textarea
            placeholder="Paste encrypted .sccsync JSON bundle from your other device..."
            value={importBundleText}
            onChange={(e) => setImportBundleText(e.target.value)}
            className="h-32 font-mono text-[10px]"
          />
        </div>
      </div>
    </div>
  );
};
