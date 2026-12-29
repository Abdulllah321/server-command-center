import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { TerminalTabManager } from '@/features/terminal/components/TerminalTabManager';
import { HealthWidget } from '@/features/health/components/HealthWidget';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { 
  ArrowLeft, 
  Globe, 
  HardDrive, 
  Bell, 
  Terminal, 
  TerminalSquare,
  Activity, 
  Layers, 
  Edit, 
  Trash, 
  Loader2, 
  KeyRound,
  Rocket,
  RotateCw,
  RefreshCw,
  Copy,
  Check,
  Network,
  FolderTree,
  ShieldCheck,
  FileKey,
  Database,
  CalendarClock,
  Wrench,
  ChevronLeft,
  ChevronRight,
  Mail
} from 'lucide-react';
import { cn } from 'cn';
import { QuickActionsGrid } from '@/features/quick-actions/components/QuickActionsGrid';
import { useUIStore } from '@/stores/use-ui-store';
import { Pm2Table } from '@/features/pm2/components/Pm2Table';
import { NginxManager } from '@/features/nginx/components/NginxManager';
import { BackupsManager } from '@/features/backups/components/BackupsManager';
import { PortTunnelManager } from '@/features/tunnels/components/PortTunnelManager';
import { FileManager } from '@/features/files/components/FileManager';
import { AlertsManager } from '@/features/alerts/components/AlertsManager';
import { SecurityAuditManager } from '@/features/security/components/SecurityAuditManager';
import { ServerModal } from '@/features/servers/components/ServerModal';
import { ServerConnectionBanner } from '@/features/servers/components/ServerConnectionBanner';
import { QuickConnectModal } from '@/features/servers/components/QuickConnectModal';
import { LogViewer } from '@/features/logs/components/LogViewer';
import { ServerRebuildDeck } from '@/features/rebuild/components/ServerRebuildDeck';
import { EnvManager } from '@/features/env/components/EnvManager';
import { DatabaseManager } from '@/features/databases/components/DatabaseManager';
import { CronManager } from '@/features/cron/components/CronManager';
import { MailServerManager } from '@/features/mail/components/MailServerManager';
import { HistoricalMetricsCharts } from '@/features/health/components/HistoricalMetricsCharts';
import { DiskGuardCard } from '@/features/health/components/DiskGuardCard';
import { ProcessConsumersTable } from '@/features/health/components/ProcessConsumersTable';
import { SslExpiryWatchdogAlert } from '@/features/nginx/components/SslExpiryWatchdogAlert';
import { ServerAlertBanner } from '@/features/alerts/components/ServerAlertBanner';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getServer, deleteServer, requestConfirmation, restartPm2Process, reloadPm2Process } from '@/lib/tauri-client';
import { usePm2Processes } from '@/features/pm2/api';
import { showIpcError } from '@/lib/error-handler';
import { toast } from 'sonner';
import { useWorkspaceTabsStore } from '@/stores/use-workspace-tabs-store';

interface ServerDetailProps {
  serverId?: string;
  isActive?: boolean;
}

export const ServerDetail: React.FC<ServerDetailProps> = ({
  serverId: propServerId,
  isActive = true
}) => {
  const { id: paramId } = useParams();
  const id = propServerId || paramId;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const openProvisionModal = useUIStore(s => s.openProvisionModal);

  const tabParam = searchParams.get('tab') || 'overview';
  const [activeTab, setActiveTab] = useState(tabParam);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isQuickConnectOpen, setIsQuickConnectOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [copiedHost, setCopiedHost] = useState(false);
  const tabsListRef = useRef<HTMLDivElement>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  const checkScroll = () => {
    if (tabsListRef.current) {
      const { scrollLeft, scrollWidth, clientWidth } = tabsListRef.current;
      setCanScrollLeft(scrollLeft > 6);
      setCanScrollRight(scrollLeft + clientWidth < scrollWidth - 6);
    }
  };

  useEffect(() => {
    checkScroll();
    const el = tabsListRef.current;
    if (el) {
      el.addEventListener('scroll', checkScroll, { passive: true });
      window.addEventListener('resize', checkScroll);
      return () => {
        el.removeEventListener('scroll', checkScroll);
        window.removeEventListener('resize', checkScroll);
      };
    }
  }, []);

  // When activeTab changes, auto scroll it into view cleanly without edge clipping
  useEffect(() => {
    if (tabsListRef.current) {
      const activeEl = tabsListRef.current.querySelector(`[data-state="active"]`) as HTMLElement;
      if (activeEl) {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
      setTimeout(checkScroll, 300);
    }
  }, [activeTab]);

  const scrollTabs = (direction: 'left' | 'right') => {
    if (tabsListRef.current) {
      const scrollAmount = direction === 'left' ? -280 : 280;
      tabsListRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
      setTimeout(checkScroll, 320);
    }
  };

  // Keep active tab synced if URL query parameter changes
  useEffect(() => {
    const tab = searchParams.get('tab');
    if (tab && tab !== activeTab) {
      setActiveTab(tab);
    }
  }, [searchParams]);

  const handleTabChange = (newTab: string) => {
    setActiveTab(newTab);
    setSearchParams({ tab: newTab });
  };

  const { data: server } = useQuery({
    queryKey: ['server', id],
    queryFn: () => getServer(id!),
    enabled: !!id,
  });

  // Keep workspace tab title synchronized with real server name
  useEffect(() => {
    if (id && server?.name) {
      useWorkspaceTabsStore.getState().updateTabTitle(`server-${id}`, server.name);
    }
  }, [id, server?.name]);

  const { data: pm2Processes } = usePm2Processes(id || '', 15000);

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (!id || !server) return;
      const token = await requestConfirmation(`Delete server ${server.name}`, [id]);
      await deleteServer(id, token);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['servers'] });
      toast.success(`Server "${server?.name}" deleted successfully`);
      navigate('/');
    },
    onError: (err: any) => {
      showIpcError(err, { action: 'Delete Server', serverName: server?.name });
    }
  });

  const handleCopyHost = () => {
    if (!server) return;
    navigator.clipboard.writeText(`${server.username}@${server.hostname}:${server.ssh_port}`);
    setCopiedHost(true);
    setTimeout(() => setCopiedHost(false), 2000);
    toast.success('SSH connection string copied');
  };

  const handleRestartAll = async () => {
    if (!id) return;
    try {
      await restartPm2Process(id, 'all');
      queryClient.invalidateQueries({ queryKey: ['pm2', id] });
      toast.success('Restart command dispatched for all PM2 processes');
    } catch (err: any) {
      toast.error(err.message || 'Failed to restart PM2 processes');
    }
  };

  const handleReloadAll = async () => {
    if (!id) return;
    try {
      await reloadPm2Process(id, 'all');
      queryClient.invalidateQueries({ queryKey: ['pm2', id] });
      toast.success('Zero-downtime reload triggered for all PM2 processes');
    } catch (err: any) {
      toast.error(err.message || 'Failed to reload PM2 processes');
    }
  };

  if (!id) return null;

  const isOnline = server?.status === 'online';
  const onlinePm2 = pm2Processes?.filter(p => p.status === 'online').length || 0;
  const totalPm2 = pm2Processes?.length || 0;

  const NAV_TABS = [
    { 
      id: 'overview', 
      label: 'Overview', 
      icon: Activity, 
      accentColor: 'text-emerald-400', 
      accentBg: 'bg-emerald-400' 
    },
    { 
      id: 'pm2', 
      label: 'PM2 Apps', 
      icon: Layers, 
      badge: totalPm2 > 0 ? totalPm2 : undefined, 
      accentColor: 'text-amber-400', 
      accentBg: 'bg-amber-400' 
    },
    { 
      id: 'logs', 
      label: 'Real-time Logs', 
      icon: Terminal, 
      accentColor: 'text-sky-400', 
      accentBg: 'bg-sky-400' 
    },
    { 
      id: 'rebuild', 
      label: 'CI/CD Pipeline', 
      icon: Rocket, 
      accentColor: 'text-primary', 
      accentBg: 'bg-primary' 
    },
    { 
      id: 'files', 
      label: 'Files (SFTP)', 
      icon: FolderTree, 
      accentColor: 'text-blue-400', 
      accentBg: 'bg-blue-400' 
    },
    { 
      id: 'env', 
      label: 'Env & Secrets', 
      icon: FileKey, 
      accentColor: 'text-emerald-400', 
      accentBg: 'bg-emerald-400' 
    },
    { 
      id: 'terminal', 
      label: 'Terminal', 
      icon: TerminalSquare, 
      accentColor: 'text-purple-400', 
      accentBg: 'bg-purple-400' 
    },
    { 
      id: 'nginx', 
      label: 'Web Server (Nginx/Apache)', 
      icon: Globe, 
      accentColor: 'text-cyan-400', 
      accentBg: 'bg-cyan-400' 
    },
    { 
      id: 'mail', 
      label: 'Mail Server', 
      icon: Mail, 
      accentColor: 'text-sky-400', 
      accentBg: 'bg-sky-400' 
    },
    { 
      id: 'tunnels', 
      label: 'Port Tunnels', 
      icon: Network, 
      accentColor: 'text-teal-400', 
      accentBg: 'bg-teal-400' 
    },
    { 
      id: 'backups', 
      label: 'Backups', 
      icon: HardDrive, 
      accentColor: 'text-indigo-400', 
      accentBg: 'bg-indigo-400' 
    },
    { 
      id: 'databases', 
      label: 'Databases', 
      icon: Database, 
      accentColor: 'text-violet-400', 
      accentBg: 'bg-violet-400' 
    },
    { 
      id: 'cron', 
      label: 'Crontab', 
      icon: CalendarClock, 
      accentColor: 'text-amber-400', 
      accentBg: 'bg-amber-400' 
    },
    { 
      id: 'security', 
      label: 'Security & Ports', 
      icon: ShieldCheck, 
      accentColor: 'text-emerald-400', 
      accentBg: 'bg-emerald-400' 
    },
    { 
      id: 'alerts', 
      label: 'Alerts', 
      icon: Bell, 
      accentColor: 'text-rose-400', 
      accentBg: 'bg-rose-400' 
    },
  ];

  return (
    <div className="flex flex-col h-full w-full bg-background overflow-hidden p-3 sm:p-5 lg:p-6 gap-4 sm:gap-6">
      {/* Top Cockpit Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 pb-2 border-b border-border/40 shrink-0">
        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
          <Button variant="ghost" size="icon" className="h-8 w-8 sm:h-9 sm:w-9 text-muted-foreground hover:text-foreground shrink-0" onClick={() => navigate('/')}>
            <ArrowLeft className="h-4 w-4 sm:h-5 sm:w-5" />
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg sm:text-2xl font-bold tracking-tight text-foreground truncate">{server?.name || 'Server Management'}</h1>
              {server && (
                <Badge variant="outline" className="capitalize text-[10px] sm:text-xs font-medium bg-muted border-border text-muted-foreground">
                  {server.environment}
                </Badge>
              )}
              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-medium border ${
                isOnline ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-muted text-muted-foreground border-border'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full mr-1.5 ${isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground'}`} />
                <span className="hidden sm:inline">{isOnline ? 'Online • SSH Channel Active' : 'Offline / Standby'}</span>
                <span className="sm:hidden">{isOnline ? 'Online' : 'Offline'}</span>
              </span>
            </div>

            {server && (
              <div 
                className="text-xs text-muted-foreground font-mono flex items-center gap-2 mt-1 hover:text-foreground transition-colors cursor-pointer w-fit"
                onClick={handleCopyHost}
                title="Click to copy SSH string"
              >
                <span>{server.username}@{server.hostname}:{server.ssh_port}</span>
                {copiedHost ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3 opacity-60 hover:opacity-100" />}
                {totalPm2 > 0 && (
                  <>
                    <span className="text-zinc-600">•</span>
                    <span className="text-emerald-400 font-sans font-medium">{onlinePm2}/{totalPm2} Workloads Active</span>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {server && (
            <>
              <Button 
                size="sm" 
                className="bg-primary text-primary-foreground hover:bg-primary/90 font-semibold shadow-xs h-8 text-xs px-3"
                onClick={() => setIsQuickConnectOpen(true)}
              >
                <KeyRound className="h-3.5 w-3.5 mr-1.5" />
                Quick Connect
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                className="h-8 text-xs border-primary/30 text-primary bg-primary/5 hover:bg-primary/10 hover:border-primary/60 px-3" 
                onClick={() => openProvisionModal(id)}
                title="Bootstrap or re-provision this server with native Linux runtimes"
              >
                <Wrench className="h-3.5 w-3.5 mr-1.5 text-primary" />
                Provision Server
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                className="h-8 text-xs border-border bg-card text-foreground hover:bg-accent px-3" 
                onClick={() => setActiveTab('rebuild')}
              >
                <Rocket className="h-3.5 w-3.5 mr-1.5 text-primary" />
                Rebuild Deck
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                className="h-8 text-xs border-border bg-card text-foreground hover:bg-accent px-3" 
                onClick={() => setIsEditOpen(true)}
              >
                <Edit className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                Edit
              </Button>
              <Button 
                variant="outline" 
                size="sm" 
                className="h-8 text-xs border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 px-3" 
                onClick={() => setIsDeleteDialogOpen(true)}
              >
                <Trash className="h-3.5 w-3.5 mr-1.5" />
                Delete
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Main Navigation Tabs */}
      <Tabs value={activeTab} onValueChange={handleTabChange} className="flex flex-col flex-1 min-h-0">
        <div className="relative w-full flex items-center shrink-0">
          {/* Scroll Left Button & Gradient Fade Mask */}
          {canScrollLeft && (
            <div className="absolute left-0 inset-y-0 flex items-center z-20 pl-1 pr-4 bg-gradient-to-r from-background via-background/95 to-transparent rounded-l-2xl">
              <button
                type="button"
                onClick={() => scrollTabs('left')}
                className="p-1 rounded-xl bg-card border border-border text-foreground hover:bg-muted shadow-lg backdrop-blur-md transition-all hover:scale-105 active:scale-95 cursor-pointer"
                title="Scroll tabs left towards Overview"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            </div>
          )}

          <TabsList 
            ref={tabsListRef} 
            className="w-full flex items-center justify-start overflow-x-auto scroll-smooth no-scrollbar bg-card/80 border border-border p-1.5 rounded-2xl gap-1.5 shadow-lg backdrop-blur-md shrink-0 px-3 scroll-px-4"
          >
            {NAV_TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              const Icon = tab.icon;
              return (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className={cn(
                    "relative flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all duration-200 select-none cursor-pointer shrink-0 whitespace-nowrap",
                    isActive
                      ? "bg-primary text-primary-foreground font-semibold shadow-xs"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted border border-transparent"
                  )}
                >
                  {/* Active Indicator Pulse Dot */}
                  {isActive && (
                    <span className={cn("w-1.5 h-1.5 rounded-full shrink-0 shadow-[0_0_8px_currentColor] animate-pulse", tab.accentBg)} />
                  )}
                  
                  <Icon className={cn("h-3.5 w-3.5 transition-colors shrink-0", isActive ? "text-primary-foreground" : "text-muted-foreground")} />
                  <span className="shrink-0">{tab.label}</span>

                  {tab.badge !== undefined && (
                    <span className={cn(
                      "ml-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-mono transition-colors shrink-0",
                      isActive 
                        ? "bg-primary-foreground/20 text-primary-foreground font-bold" 
                        : "bg-muted text-muted-foreground border border-border"
                    )}>
                      {tab.badge}
                    </span>
                  )}

                  {/* Bottom Active Accent Glow Bar */}
                  {isActive && (
                    <span className={cn("absolute bottom-0 inset-x-2.5 h-[2px] rounded-full shadow-[0_0_8px_currentColor]", tab.accentBg)} />
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>

          {/* Scroll Right Button & Gradient Fade Mask */}
          {canScrollRight && (
            <div className="absolute right-0 inset-y-0 flex items-center z-20 pr-1 pl-4 bg-gradient-to-l from-background via-background/95 to-transparent rounded-r-2xl">
              <button
                type="button"
                onClick={() => scrollTabs('right')}
                className="p-1 rounded-xl bg-card border border-border text-foreground hover:bg-muted shadow-lg backdrop-blur-md transition-all hover:scale-105 active:scale-95 cursor-pointer"
                title="Scroll tabs right"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
        
        {/* Tab 1: Overview */}
        <TabsContent value="overview" className="flex-1 mt-6 overflow-y-auto pr-2 space-y-6">
          {server && (
            <ServerConnectionBanner
              server={server}
              onRefreshHealth={() => queryClient.invalidateQueries({ queryKey: ['health', id] })}
            />
          )}

          {/* Active Health Alert Watchdog Banner */}
          <ServerAlertBanner 
            serverId={id} 
            onNavigateToAlerts={() => handleTabChange('alerts')} 
          />

          {/* SSL Certificate Expiry Watchdog Alert Banner */}
          <SslExpiryWatchdogAlert 
            serverId={id} 
            onNavigateToSsl={() => setActiveTab('nginx')} 
          />

          {/* Quick Cockpit Action Strip (PM2 Bulk + Fast Rebuild) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Quick PM2 Reload */}
            <div className="p-4 rounded-2xl bg-card border border-border flex flex-col justify-between gap-3 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">PM2 Workloads</span>
                <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">{onlinePm2}/{totalPm2} Active</span>
              </div>
              <div className="flex items-center gap-2">
                <Button 
                  size="sm" 
                  variant="outline" 
                  className="flex-1 h-8 text-xs border-border hover:border-emerald-500/30 hover:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  onClick={handleReloadAll}
                >
                  <RefreshCw className="h-3.5 w-3.5 mr-1" />
                  Reload All
                </Button>
                <Button 
                  size="sm" 
                  variant="outline" 
                  className="h-8 text-xs border-border hover:border-amber-500/30 hover:bg-amber-500/10 text-amber-600 dark:text-amber-400"
                  onClick={handleRestartAll}
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            {/* Quick Frontend Rebuild */}
            <div className="p-4 rounded-2xl bg-card border border-border flex flex-col justify-between gap-3 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Frontend App</span>
                <span className="text-[10px] text-muted-foreground font-mono">bun build</span>
              </div>
              <Button 
                size="sm" 
                variant="outline" 
                className="w-full h-8 text-xs border-border hover:border-primary/40 hover:bg-primary/10 text-foreground"
                onClick={() => setActiveTab('rebuild')}
              >
                <Rocket className="h-3.5 w-3.5 mr-1.5 text-primary" />
                Rebuild Frontend
              </Button>
            </div>

            {/* Quick Backend Rebuild */}
            <div className="p-4 rounded-2xl bg-card border border-border flex flex-col justify-between gap-3 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Backend App</span>
                <span className="text-[10px] text-muted-foreground font-mono">pm2 restart</span>
              </div>
              <Button 
                size="sm" 
                variant="outline" 
                className="w-full h-8 text-xs border-border hover:border-primary/40 hover:bg-primary/10 text-foreground"
                onClick={() => setActiveTab('rebuild')}
              >
                <Rocket className="h-3.5 w-3.5 mr-1.5 text-primary" />
                Rebuild Backend
              </Button>
            </div>

            {/* Real-time Logs Shortcut */}
            <div className="p-4 rounded-2xl bg-card border border-border flex flex-col justify-between gap-3 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Log Stream</span>
                <span className="text-[10px] text-blue-600 dark:text-blue-400 font-mono">Live</span>
              </div>
              <Button 
                size="sm" 
                variant="outline" 
                className="w-full h-8 text-xs border-border hover:border-blue-500/40 hover:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                onClick={() => setActiveTab('logs')}
              >
                <Terminal className="h-3.5 w-3.5 mr-1.5 text-blue-500" />
                Open Live Logs
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between border-b border-border pb-2">
            <h2 className="text-base font-semibold tracking-tight text-foreground">System Telemetry & Resource Monitor</h2>
          </div>
          
          <HealthWidget serverId={id} variant="full" pollInterval={activeTab === 'overview' ? 10000 : 0} />
          
          {/* Global Disk Guard & 1-Click Server Cleaner */}
          <DiskGuardCard serverId={id} />
          
          {/* Historical Resource Telemetry Timeline */}
          <HistoricalMetricsCharts serverId={id} />

          {/* Top OS Process Consumers Deck */}
          <ProcessConsumersTable serverId={id} />

          <QuickActionsGrid serverId={id} />
        </TabsContent>

        {/* Tab 2: PM2 Apps */}
        <TabsContent value="pm2" className="flex-1 mt-6 overflow-y-auto pr-2">
          <Pm2Table serverId={id} />
        </TabsContent>

        {/* Tab 3: Real-time Live Logs ("prelocks" / streaming) */}
        <TabsContent value="logs" className="flex-1 mt-6 overflow-hidden">
          <LogViewer 
            serverId={id} 
            pm2Name="all" 
            isEmbedded={true}
          />
        </TabsContent>

        {/* Tab 4: Rebuild & Deploy Center (Frontend & Backend Directories) */}
        <TabsContent value="rebuild" className="flex-1 mt-6 overflow-y-auto pr-2">
          <ServerRebuildDeck serverId={id} />
        </TabsContent>

        {/* Tab 5: Remote Files (FileZilla Style - Zero Server RAM) */}
        <TabsContent 
          value="files" 
          keepMounted 
          className={cn(
            "flex-1 min-h-0 h-full mt-6 flex flex-col",
            activeTab !== 'files' && "!hidden"
          )}
        >
          <FileManager serverId={id!} />
        </TabsContent>

        {/* Tab 5.5: Env & Secrets Deck */}
        <TabsContent 
          value="env" 
          keepMounted 
          className={cn(
            "flex-1 min-h-0 h-full mt-6 flex flex-col",
            activeTab !== 'env' && "!hidden"
          )}
        >
          <EnvManager serverId={id!} />
        </TabsContent>

        {/* Tab 6: Terminal */}
        <TabsContent 
          value="terminal" 
          keepMounted 
          className={cn(
            "flex-1 min-h-0 h-full mt-6",
            activeTab !== 'terminal' && "!hidden"
          )}
        >
          <TerminalTabManager serverId={id!} isParentActive={isActive && activeTab === 'terminal'} />
        </TabsContent>

        {/* Tab 6: Nginx Proxy */}
        <TabsContent value="nginx" className="flex-1 mt-6 overflow-y-auto pr-2">
          <NginxManager serverId={id} />
        </TabsContent>

        {/* Tab 6.5: Instant Mail Server */}
        <TabsContent value="mail" className="flex-1 mt-6 overflow-y-auto pr-2">
          <MailServerManager serverId={id!} />
        </TabsContent>

        {/* Tab 7: Port Tunnels */}
        <TabsContent value="tunnels" className="flex-1 mt-6 overflow-y-auto pr-2">
          <PortTunnelManager serverId={id!} />
        </TabsContent>

        {/* Tab 8: Backups */}
        <TabsContent value="backups" className="flex-1 mt-6 overflow-y-auto pr-2">
          <BackupsManager serverId={id} />
        </TabsContent>

        {/* Tab: Databases */}
        <TabsContent value="databases" className="flex-1 mt-6 overflow-hidden">
          <DatabaseManager serverId={id!} isOnline={isOnline} />
        </TabsContent>

        {/* Tab: Crontab & Automation */}
        <TabsContent value="cron" className="flex-1 mt-6 overflow-hidden">
          <CronManager serverId={id!} isOnline={isOnline} />
        </TabsContent>

        {/* Tab 9: Security & Ports */}
        <TabsContent value="security" className="flex-1 mt-6 overflow-y-auto pr-2">
          <SecurityAuditManager serverId={id!} />
        </TabsContent>

        {/* Tab 10: Alerts */}
        <TabsContent value="alerts" className="flex-1 mt-6 overflow-y-auto pr-2">
          <AlertsManager serverId={id} />
        </TabsContent>
      </Tabs>

      {/* Delete Server Dialog */}
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent className="bg-card border-border text-foreground">
          <AlertDialogHeader>
            <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground text-xs">
              This action cannot be undone. This will permanently delete <strong>{server?.name}</strong> and remove all associated credentials from your secure vault.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="bg-muted border-border">Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate()}>
              {deleteMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Delete Server
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {server && (
        <>
          <ServerModal
            open={isEditOpen}
            onOpenChange={setIsEditOpen}
            serverToEdit={server}
          />
          <QuickConnectModal
            open={isQuickConnectOpen}
            onOpenChange={setIsQuickConnectOpen}
            server={server}
            onConnected={() => {
              queryClient.invalidateQueries({ queryKey: ['health', id] });
              queryClient.invalidateQueries({ queryKey: ['server', id] });
              queryClient.invalidateQueries({ queryKey: ['pm2', id] });
            }}
          />
        </>
      )}
    </div>
  );
};
