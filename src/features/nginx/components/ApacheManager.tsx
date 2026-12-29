import React, { useState, useEffect } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import {
  getApacheStatusAndSites,
  getApacheConfig,
  saveApacheConfig,
  toggleApacheSite,
  testApacheConfig,
  reloadApache,
  toggleApacheModule,
  issueApacheSsl,
  type ApacheOverview,
  type ApacheSite
} from '@/lib/tauri-client';
import {
  Server,
  FileCode2,
  RefreshCw,
  CheckCircle2,
  Play,
  Loader2,
  Save,
  Plus,
  Lock,
  Sliders,
  Sparkles
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';

interface ApacheManagerProps {
  serverId: string;
}

const APACHE_MODULES = [
  { id: 'rewrite', label: 'mod_rewrite (.htaccess / WordPress)' },
  { id: 'ssl', label: 'mod_ssl (HTTPS)' },
  { id: 'proxy', label: 'mod_proxy (Reverse Proxy)' },
  { id: 'proxy_http', label: 'mod_proxy_http' },
  { id: 'proxy_wstunnel', label: 'mod_proxy_wstunnel (WebSockets)' },
  { id: 'headers', label: 'mod_headers (CORS / Security)' },
  { id: 'deflate', label: 'mod_deflate (Gzip)' },
];

export const ApacheManager: React.FC<ApacheManagerProps> = ({ serverId }) => {
  const [overview, setOverview] = useState<ApacheOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  // Edit / New Vhost Modal
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [activeSiteName, setActiveSiteName] = useState('');
  const [configContent, setConfigContent] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Preset Wizard Modal
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [presetType, setPresetType] = useState<'proxy' | 'php' | 'static'>('proxy');
  const [presetDomain, setPresetDomain] = useState('');
  const [presetTarget, setPresetTarget] = useState('http://127.0.0.1:3000');

  // Test Syntax Modal
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testOutput, setTestOutput] = useState('');

  // Toggling module / SSL
  const [togglingMod, setTogglingMod] = useState<string | null>(null);
  const [issuingSslDomain, setIssuingSslDomain] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const data = await getApacheStatusAndSites(serverId);
      setOverview(data);
    } catch (err: any) {
      toast.error('Failed to inspect Apache2', { description: err?.message || String(err) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [serverId]);

  const generatePresetConfig = () => {
    const dom = presetDomain.trim() || 'example.com';
    const target = presetTarget.trim();
    if (presetType === 'proxy') {
      const upstream = target.startsWith('http') ? target : `http://127.0.0.1:${target || '3000'}`;
      return `<VirtualHost *:80>
    ServerName ${dom}
    ServerAlias www.${dom}

    ProxyPreserveHost On
    ProxyPass / ${upstream}/
    ProxyPassReverse / ${upstream}/

    # WebSocket support
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule /(.*) ws://${upstream.replace(/^https?:\/\//, '')}/$1 [P,L]

    RequestHeader set X-Forwarded-Proto "http"
    ErrorLog \${APACHE_LOG_DIR}/${dom}-error.log
    CustomLog \${APACHE_LOG_DIR}/${dom}-access.log combined
</VirtualHost>
`;
    } else if (presetType === 'php') {
      const docRoot = target.startsWith('/') ? target : `/var/www/${dom}/public`;
      return `<VirtualHost *:80>
    ServerName ${dom}
    ServerAlias www.${dom}
    DocumentRoot ${docRoot}

    <Directory ${docRoot}>
        Options -Indexes +FollowSymLinks
        AllowOverride All
        Require all granted
    </Directory>

    ErrorLog \${APACHE_LOG_DIR}/${dom}-error.log
    CustomLog \${APACHE_LOG_DIR}/${dom}-access.log combined
</VirtualHost>
`;
    } else {
      const docRoot = target.startsWith('/') ? target : `/var/www/${dom}/dist`;
      return `<VirtualHost *:80>
    ServerName ${dom}
    ServerAlias www.${dom}
    DocumentRoot ${docRoot}

    <Directory ${docRoot}>
        Options -Indexes +FollowSymLinks
        AllowOverride All
        Require all granted
        FallbackResource /index.html
    </Directory>

    ErrorLog \${APACHE_LOG_DIR}/${dom}-error.log
    CustomLog \${APACHE_LOG_DIR}/${dom}-access.log combined
</VirtualHost>
`;
    }
  };

  const handleOpenPresetInEditor = () => {
    const dom = presetDomain.trim();
    if (!dom) {
      toast.error('Enter a domain name (e.g. client.com)');
      return;
    }
    setActiveSiteName(`${dom}.conf`);
    setConfigContent(generatePresetConfig());
    setPresetModalOpen(false);
    setEditModalOpen(true);
  };

  const handleEdit = async (site: ApacheSite) => {
    setActiveSiteName(site.name);
    try {
      const content = await getApacheConfig(serverId, site.name);
      setConfigContent(content);
      setEditModalOpen(true);
    } catch (err: any) {
      toast.error('Failed to read Apache config', { description: err?.message || String(err) });
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const msg = await saveApacheConfig(serverId, activeSiteName, configContent, true);
      toast.success(msg);
      setEditModalOpen(false);
      await loadData();
    } catch (err: any) {
      toast.error('Failed to save Apache config', { description: err?.message || String(err) });
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleSite = async (site: ApacheSite, nextEnabled: boolean) => {
    try {
      const msg = await toggleApacheSite(serverId, site.name, nextEnabled);
      toast.success(msg);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              sites: prev.sites.map((s) =>
                s.name === site.name ? { ...s, is_enabled: nextEnabled } : s
              ),
            }
          : prev
      );
    } catch (err: any) {
      toast.error('Failed to toggle Apache site', { description: err?.message || String(err) });
    }
  };

  const handleTestSyntax = async () => {
    setActionLoading(true);
    try {
      const out = await testApacheConfig(serverId);
      setTestOutput(out || 'Syntax OK');
      setTestModalOpen(true);
    } catch (err: any) {
      setTestOutput(err?.message || String(err));
      setTestModalOpen(true);
    } finally {
      setActionLoading(false);
    }
  };

  const handleReload = async () => {
    setActionLoading(true);
    try {
      const msg = await reloadApache(serverId);
      toast.success(msg);
      await loadData();
    } catch (err: any) {
      toast.error('Failed to reload Apache2', { description: err?.message || String(err) });
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleMod = async (modId: string, enable: boolean) => {
    setTogglingMod(modId);
    try {
      const msg = await toggleApacheModule(serverId, modId, enable);
      toast.success(msg);
      await loadData();
    } catch (err: any) {
      toast.error('Failed to toggle Apache module', { description: err?.message || String(err) });
    } finally {
      setTogglingMod(null);
    }
  };

  const handleIssueSsl = async (domain: string) => {
    setIssuingSslDomain(domain);
    try {
      const msg = await issueApacheSsl(serverId, domain);
      toast.success(msg);
      await loadData();
    } catch (err: any) {
      toast.error('Apache SSL issuance failed', { description: err?.message || String(err) });
    } finally {
      setIssuingSslDomain(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="py-12 flex flex-col items-center justify-center gap-3 text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
        <p className="text-xs font-mono">Inspecting Apache2 VirtualHosts &amp; modules...</p>
      </div>
    );
  }

  if (!overview?.installed) {
    return (
      <Card className="bg-card/50 border-dashed">
        <CardContent className="p-8 text-center space-y-2">
          <Server className="h-8 w-8 text-muted-foreground mx-auto" />
          <h4 className="text-sm font-semibold text-foreground">Apache2 Is Not Installed on This Server</h4>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            This server does not currently have <code>apache2</code> / <code>httpd</code> installed. If you host WordPress, Laravel/PHP with <code>.htaccess</code>, or LAMP sites, install Apache2 via Terminal (<code>sudo apt install apache2</code>) and refresh here.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {/* Apache Status & Actions Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-border bg-card/80">
        <div className="flex items-center gap-3">
          <Badge
            variant="outline"
            className={cn(
              'text-[10px] font-mono uppercase',
              overview.service_status === 'active'
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
            )}
          >
            apache2: {overview.service_status}
          </Badge>
          {overview.version && (
            <span className="text-xs font-mono text-muted-foreground">{overview.version}</span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            onClick={() => {
              setPresetDomain('');
              setPresetType('proxy');
              setPresetTarget('http://127.0.0.1:3000');
              setPresetModalOpen(true);
            }}
            className="h-8 text-xs gap-1.5"
          >
            <Plus className="h-3.5 w-3.5" />
            New Apache Site Preset
          </Button>
          <Button variant="outline" size="sm" onClick={handleTestSyntax} disabled={actionLoading} className="h-8 text-xs gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Configtest
          </Button>
          <Button variant="outline" size="sm" onClick={handleReload} disabled={actionLoading} className="h-8 text-xs gap-1.5">
            <Play className="h-3.5 w-3.5 text-primary" />
            Reload Apache
          </Button>
          <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="h-8 text-xs">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {/* Apache Sites List */}
      <div className="grid grid-cols-1 gap-3">
        {overview.sites.length === 0 ? (
          <Card className="bg-card/40 border-dashed">
            <CardContent className="p-8 text-center text-xs text-muted-foreground">
              No VirtualHost files found in <code>/etc/apache2/sites-available/</code>. Click <strong>New Apache Site Preset</strong> to create one.
            </CardContent>
          </Card>
        ) : (
          overview.sites.map((site) => {
            const primaryDomain = site.server_names[0];
            return (
              <Card key={site.name} className="bg-card/80 border-border hover:border-primary/30 transition-all">
                <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-sm font-semibold text-foreground">{site.name}</span>
                      {site.has_ssl && (
                        <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-400 border-emerald-500/25">
                          <Lock className="h-2.5 w-2.5 mr-1" /> HTTPS
                        </Badge>
                      )}
                      {site.server_names.map((sn) => (
                        <Badge key={sn} variant="outline" className="text-[10px] font-mono">
                          {sn}
                        </Badge>
                      ))}
                    </div>
                    <div className="text-[11px] font-mono text-muted-foreground flex flex-wrap gap-3">
                      {site.document_root && <span>Root: {site.document_root}</span>}
                      {site.proxy_pass && <span>ProxyPass: {site.proxy_pass}</span>}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {primaryDomain && primaryDomain.includes('.') && !site.has_ssl && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={issuingSslDomain === primaryDomain}
                        onClick={() => handleIssueSsl(primaryDomain)}
                        className="h-7 text-xs gap-1 border-emerald-500/30 text-emerald-400"
                      >
                        {issuingSslDomain === primaryDomain ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Lock className="h-3 w-3" />
                        )}
                        Issue SSL
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => handleEdit(site)} className="h-7 text-xs gap-1">
                      <FileCode2 className="h-3.5 w-3.5" />
                      Edit Config
                    </Button>
                    <Switch
                      checked={site.is_enabled}
                      onCheckedChange={(checked) => handleToggleSite(site, checked)}
                    />
                  </div>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      {/* Apache Modules Quick-Toggles */}
      <div className="p-4 rounded-2xl border border-border bg-card/80 space-y-3">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
          <Sliders className="h-3.5 w-3.5 text-primary" />
          Apache2 Modules Quick-Toggles (`a2enmod` / `a2dismod`)
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {APACHE_MODULES.map((m) => {
            const isEnabled = overview.enabled_modules.includes(m.id);
            return (
              <div
                key={m.id}
                className="px-3 py-2 rounded-xl border border-border bg-muted/30 flex items-center justify-between gap-2"
              >
                <span className="text-xs font-mono text-foreground truncate">{m.label}</span>
                <Switch
                  checked={isEnabled}
                  disabled={togglingMod === m.id}
                  onCheckedChange={(checked) => handleToggleMod(m.id, checked)}
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* New Apache Site Preset Modal */}
      <Dialog open={presetModalOpen} onOpenChange={setPresetModalOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              New Apache2 VirtualHost Preset
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Generate a clean Apache2 config for Node/Next.js reverse proxy, PHP/Laravel/WordPress, or Static SPA.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="flex gap-1.5">
              {([
                { id: 'proxy', label: 'Node / Reverse Proxy' },
                { id: 'php', label: 'PHP / Laravel / WP' },
                { id: 'static', label: 'Static SPA' },
              ] as const).map((t) => (
                <Button
                  key={t.id}
                  type="button"
                  size="sm"
                  variant={presetType === t.id ? 'default' : 'outline'}
                  onClick={() => {
                    setPresetType(t.id);
                    if (t.id === 'proxy') setPresetTarget('http://127.0.0.1:3000');
                    if (t.id === 'php') setPresetTarget(`/var/www/${presetDomain || 'site'}/public`);
                    if (t.id === 'static') setPresetTarget(`/var/www/${presetDomain || 'site'}/dist`);
                  }}
                  className="flex-1 h-7 text-[11px]"
                >
                  {t.label}
                </Button>
              ))}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">Domain</label>
              <Input
                placeholder="clientdomain.com"
                value={presetDomain}
                onChange={(e) => setPresetDomain(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium">
                {presetType === 'proxy' ? 'Upstream URL / Port' : 'DocumentRoot Path'}
              </label>
              <Input
                value={presetTarget}
                onChange={(e) => setPresetTarget(e.target.value)}
                className="h-8 text-xs font-mono"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPresetModalOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleOpenPresetInEditor}>
              Generate &amp; Review Config
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Apache Config Modal */}
      <Dialog open={editModalOpen} onOpenChange={setEditModalOpen}>
        <DialogContent className="max-w-3xl bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">
              /etc/apache2/sites-available/{activeSiteName}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Validated automatically with <code>apache2ctl configtest</code> before reloading (auto-reverts on syntax error).
            </DialogDescription>
          </DialogHeader>
          <textarea
            value={configContent}
            onChange={(e) => setConfigContent(e.target.value)}
            className="w-full h-80 p-3 rounded-xl bg-black/70 border border-border font-mono text-xs text-emerald-300 focus:outline-none"
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEditModalOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={savingConfig} onClick={handleSaveConfig} className="gap-1.5">
              {savingConfig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save, Validate &amp; Reload
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Configtest Output Modal */}
      <Dialog open={testModalOpen} onOpenChange={setTestModalOpen}>
        <DialogContent className="max-w-lg bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-sm font-mono">apache2ctl configtest</DialogTitle>
          </DialogHeader>
          <pre className="p-3 rounded-xl bg-black/70 border border-border text-xs font-mono text-emerald-300 whitespace-pre-wrap">
            {testOutput}
          </pre>
          <DialogFooter>
            <Button size="sm" onClick={() => setTestModalOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
