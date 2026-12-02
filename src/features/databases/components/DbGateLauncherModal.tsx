import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Network,
  Play,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  listActiveTunnels,
  startPortTunnel,
  stopPortTunnel,
  type PortTunnelInfo,
} from '@/lib/tauri-client';
import type { DatabaseCredentials, DatabaseEngine } from '@/types';
import { toast } from 'sonner';

interface DbGateLauncherModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverId: string;
  engine: DatabaseEngine;
  database: string;
  credentials?: DatabaseCredentials;
}

const DEFAULT_PORTS: Record<DatabaseEngine, number> = {
  postgres: 5432,
  mysql: 3306,
  redis: 6379,
  mongodb: 27017,
  clickhouse: 9000,
  sqlite: 0,
};

const SUGGESTED_LOCAL_PORTS: Record<DatabaseEngine, number> = {
  postgres: 15432,
  mysql: 13306,
  redis: 16379,
  mongodb: 27018,
  clickhouse: 19000,
  sqlite: 0,
};

export const DbGateLauncherModal: React.FC<DbGateLauncherModalProps> = ({
  open,
  onOpenChange,
  serverId,
  engine,
  database,
  credentials,
}) => {
  const remoteHost = credentials?.host?.trim() || '127.0.0.1';
  const remotePort = credentials?.port || DEFAULT_PORTS[engine];

  const [localPort, setLocalPort] = useState<number>(SUGGESTED_LOCAL_PORTS[engine] || 15432);
  const [activeTunnel, setActiveTunnel] = useState<PortTunnelInfo | null>(null);
  const [loadingTunnels, setLoadingTunnels] = useState(false);
  const [startingTunnel, setStartingTunnel] = useState(false);

  const loadTunnels = async () => {
    if (engine === 'sqlite') return;
    setLoadingTunnels(true);
    try {
      const tunnels = await listActiveTunnels(serverId);
      const match = tunnels.find(
        (t) =>
          t.status === 'active' &&
          t.remote_port === remotePort &&
          (t.remote_host === remoteHost || t.remote_host === '127.0.0.1' || t.remote_host === 'localhost')
      );
      setActiveTunnel(match || null);
      if (match) {
        setLocalPort(match.local_port);
      } else {
        setLocalPort(SUGGESTED_LOCAL_PORTS[engine] || 15432);
      }
    } catch {
      // ignore
    } finally {
      setLoadingTunnels(false);
    }
  };

  useEffect(() => {
    if (open) {
      loadTunnels();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, serverId, engine, remoteHost, remotePort]);

  const handleStartTunnel = async () => {
    if (engine === 'sqlite') return;
    setStartingTunnel(true);
    try {
      const tunnelName = `DbGate ${engine.toUpperCase()} (${database || 'default'})`;
      const created = await startPortTunnel(
        serverId,
        tunnelName,
        Number(localPort) || SUGGESTED_LOCAL_PORTS[engine],
        remoteHost,
        remotePort
      );
      setActiveTunnel(created);
      toast.success(`SSH Tunnel active on 127.0.0.1:${created.local_port}`);
    } catch (err: any) {
      toast.error('Failed to start SSH tunnel', { description: err?.message || String(err) });
    } finally {
      setStartingTunnel(false);
    }
  };

  const handleStopTunnel = async () => {
    if (!activeTunnel) return;
    try {
      await stopPortTunnel(activeTunnel.id);
      setActiveTunnel(null);
      toast.info('SSH tunnel stopped');
    } catch (err: any) {
      toast.error('Failed to stop tunnel', { description: err?.message || String(err) });
    }
  };

  const connectionUri = useMemo(() => {
    if (engine === 'sqlite') {
      return `sqlite://${database || '/path/to/database.db'}`;
    }
    const scheme = engine === 'postgres' ? 'postgresql' : engine;
    const hostPort = activeTunnel
      ? `127.0.0.1:${activeTunnel.local_port}`
      : `127.0.0.1:${localPort}`;
    const userPart = credentials?.user
      ? `${encodeURIComponent(credentials.user)}${
          credentials.password ? `:${encodeURIComponent(credentials.password)}` : ''
        }@`
      : '';
    return `${scheme}://${userPart}${hostPort}/${database || ''}`;
  }, [engine, database, credentials, activeTunnel, localPort]);

  const dockerWebUri = useMemo(() => {
    return connectionUri.replace('127.0.0.1:', 'host.docker.internal:');
  }, [connectionUri]);

  const dockerCmd =
    'docker run -d --name dbgate --restart unless-stopped -p 3000:3000 --add-host=host.docker.internal:host-gateway dbgate/dbgate';

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`Copied ${label} to clipboard`);
  };

  const launchDesktopDbGate = () => {
    copyText(connectionUri, 'DbGate connection URI');
    window.open(`dbgate://open?url=${encodeURIComponent(connectionUri)}`, '_blank');
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl bg-card border-border text-foreground">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sparkles className="w-4 h-4 text-indigo-400" />
            Open in DbGate (1-Click SSH Tunnel &amp; Launcher)
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Forward the remote database port over your encrypted SSH connection so DbGate Desktop or DbGate Web can connect directly with all DbGate features.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1 text-xs">
          {/* Step 1: SSH Tunnel */}
          {engine !== 'sqlite' ? (
            <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Network className="w-4 h-4 text-emerald-400" />
                  <span className="font-semibold text-foreground">1. Local SSH Port Tunnel</span>
                </div>
                {loadingTunnels ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground" />
                ) : activeTunnel ? (
                  <Badge variant="outline" className="border-emerald-500/40 text-emerald-400 text-[10px]">
                    <CheckCircle2 className="w-3 h-3 mr-1" />
                    Active on :{activeTunnel.local_port}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] text-muted-foreground">
                    Not Started
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
                <div>
                  <label className="text-[11px] text-muted-foreground">Local Port (Your PC)</label>
                  <Input
                    type="number"
                    value={localPort}
                    disabled={Boolean(activeTunnel)}
                    onChange={(e) => setLocalPort(Number(e.target.value) || 15432)}
                    className="mt-1 h-8 text-xs font-mono bg-background"
                  />
                </div>
                <div className="sm:col-span-2 flex items-center justify-between gap-2">
                  <div className="text-[11px] font-mono text-muted-foreground truncate">
                    Target: {remoteHost}:{remotePort}
                  </div>
                  {activeTunnel ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleStopTunnel}
                      className="h-8 text-xs border-rose-500/40 text-rose-400 hover:bg-rose-500/10"
                    >
                      Stop Tunnel
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleStartTunnel}
                      disabled={startingTunnel}
                      className="h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
                    >
                      {startingTunnel ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      Start SSH Tunnel
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              SQLite databases are local files on the remote server (`{database || 'path not set'}`). Use the built-in workbench or download the file via Files (SFTP) to open in DbGate Desktop.
            </div>
          )}

          {/* Step 2: DbGate Desktop */}
          <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">2. Connect with DbGate Desktop</span>
              <Button
                type="button"
                size="sm"
                onClick={launchDesktopDbGate}
                className="h-7 text-xs gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                <ExternalLink className="w-3 h-3" />
                Launch DbGate Desktop
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={connectionUri}
                className="h-8 text-[11px] font-mono bg-black/40 text-emerald-300"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => copyText(connectionUri, 'connection URI')}
                className="h-8 px-2.5 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          {/* Step 3: DbGate Web (Docker) */}
          <div className="rounded-xl border border-border bg-background/60 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-sky-400" />
                3. Or Run Full DbGate Web Locally (Docker)
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => window.open('http://localhost:3000', '_blank')}
                className="h-7 text-xs gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                Open :3000
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={dockerCmd}
                className="h-8 text-[11px] font-mono bg-black/40 text-sky-300"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => copyText(dockerCmd, 'Docker run command')}
                className="h-8 px-2.5 shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
              </Button>
            </div>
            {engine !== 'sqlite' && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pt-0.5">
                <span className="truncate font-mono">Docker URL: {dockerWebUri}</span>
                <button
                  type="button"
                  onClick={() => copyText(dockerWebUri, 'DbGate Docker URI')}
                  className="text-sky-400 hover:underline shrink-0"
                >
                  Copy Docker URL
                </button>
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
