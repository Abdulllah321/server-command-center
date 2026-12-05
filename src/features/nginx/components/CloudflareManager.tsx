import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Cloud,
  Flame,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Server as ServerIcon,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Zap,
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
  applyCloudflarePreset,
  deleteCloudflareAccount,
  deleteCloudflareWafRule,
  deployCloudflareWafPreset,
  getCloudflareZoneOverview,
  listCloudflareAccounts,
  listCloudflareZones,
  purgeCloudflareCache,
  saveCloudflareAccount,
  syncNginxCloudflareRealIp,
  toggleCloudflareDnsProxy,
  updateCloudflareZoneSetting,
  upsertCloudflareDnsRecord,
  type CloudflareAccount,
  type CloudflareZone,
  type CloudflareZoneOverview,
} from '@/lib/tauri-client';

interface CloudflareManagerProps {
  serverId: string;
}

export const CloudflareManager: React.FC<CloudflareManagerProps> = ({ serverId }) => {
  const [accounts, setAccounts] = useState<CloudflareAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [zones, setZones] = useState<CloudflareZone[]>([]);
  const [selectedZoneId, setSelectedZoneId] = useState<string>('');
  const [overview, setOverview] = useState<CloudflareZoneOverview | null>(null);

  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [loadingZones, setLoadingZones] = useState(false);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Add Account Modal
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accLabel, setAccLabel] = useState('Production Cloudflare');
  const [accToken, setAccToken] = useState('');
  const [accEmail, setAccEmail] = useState('');
  const [savingAcc, setSavingAcc] = useState(false);

  // DNS Add Form
  const [showAddDns, setShowAddDns] = useState(false);
  const [dnsType, setDnsType] = useState<'A' | 'AAAA' | 'CNAME'>('A');
  const [dnsName, setDnsName] = useState('@');
  const [dnsContent, setDnsContent] = useState('');
  const [dnsProxied, setDnsProxied] = useState(true);

  // WAF Country Challenge & Cache Purge URLs
  const [countryCodes, setCountryCodes] = useState('');
  const [purgeUrlsText, setPurgeUrlsText] = useState('');

  const loadAccounts = async () => {
    setLoadingAccounts(true);
    try {
      const list = await listCloudflareAccounts();
      setAccounts(list);
      if (list.length > 0 && !selectedAccountId) {
        setSelectedAccountId(list[0].id);
      } else if (list.length === 0) {
        setSelectedAccountId('');
        setZones([]);
        setSelectedZoneId('');
        setOverview(null);
      }
    } catch (err: any) {
      toast.error('Failed to load Cloudflare accounts', { description: err?.message || String(err) });
    } finally {
      setLoadingAccounts(false);
    }
  };

  const loadZones = async (accountId: string) => {
    if (!accountId) return;
    setLoadingZones(true);
    try {
      const zList = await listCloudflareZones(accountId);
      setZones(zList);
      if (zList.length > 0) {
        setSelectedZoneId((prev) => (zList.some((z) => z.id === prev) ? prev : zList[0].id));
      } else {
        setSelectedZoneId('');
        setOverview(null);
      }
    } catch (err: any) {
      toast.error('Failed to load Cloudflare zones', { description: err?.message || String(err) });
    } finally {
      setLoadingZones(false);
    }
  };

  const loadOverview = async (accountId: string, zoneId: string) => {
    if (!accountId || !zoneId) return;
    setLoadingOverview(true);
    try {
      const data = await getCloudflareZoneOverview(accountId, zoneId);
      setOverview(data);
    } catch (err: any) {
      toast.error('Failed to load zone settings', { description: err?.message || String(err) });
    } finally {
      setLoadingOverview(false);
    }
  };

  useEffect(() => {
    loadAccounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (selectedAccountId) {
      loadZones(selectedAccountId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId]);

  useEffect(() => {
    if (selectedAccountId && selectedZoneId) {
      loadOverview(selectedAccountId, selectedZoneId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, selectedZoneId]);

  const handleSaveAccount = async () => {
    if (!accLabel.trim() || !accToken.trim()) {
      toast.error('Label and API Token are required');
      return;
    }
    setSavingAcc(true);
    try {
      const saved = await saveCloudflareAccount({
        label: accLabel.trim(),
        api_token: accToken.trim(),
        email: accEmail.trim() || undefined,
      });
      toast.success(`Connected Cloudflare account "${saved.label}"`);
      setAccToken('');
      setAccountModalOpen(false);
      await loadAccounts();
      setSelectedAccountId(saved.id);
    } catch (err: any) {
      toast.error('Cloudflare verification failed', { description: err?.message || String(err) });
    } finally {
      setSavingAcc(false);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    try {
      await deleteCloudflareAccount(id);
      toast.success('Removed Cloudflare account');
      if (selectedAccountId === id) setSelectedAccountId('');
      await loadAccounts();
    } catch (err: any) {
      toast.error('Failed to delete account', { description: err?.message || String(err) });
    }
  };

  const handleSettingChange = async (settingId: string, value: unknown, label?: string) => {
    if (!selectedAccountId || !selectedZoneId) return;
    setBusyAction(settingId);
    try {
      await updateCloudflareZoneSetting(selectedAccountId, selectedZoneId, settingId, value);
      toast.success(label ? `Updated ${label}` : `Updated ${settingId}`);
      await loadOverview(selectedAccountId, selectedZoneId);
    } catch (err: any) {
      toast.error(`Failed to update ${settingId}`, { description: err?.message || String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePreset = async (
    preset: 'recommended_free' | 'under_attack' | 'normal_ddos' | 'dev_bypass',
    successMsg: string
  ) => {
    if (!selectedAccountId || !selectedZoneId) return;
    setBusyAction(preset);
    try {
      await applyCloudflarePreset(selectedAccountId, selectedZoneId, preset);
      toast.success(successMsg);
      await loadOverview(selectedAccountId, selectedZoneId);
    } catch (err: any) {
      toast.error('Preset failed', { description: err?.message || String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleWafPreset = async (
    preset: 'sqli_xss_traversal' | 'bad_bots_scanners' | 'api_auth_challenge' | 'challenge_countries'
  ) => {
    if (!selectedAccountId || !selectedZoneId) return;
    const countries =
      preset === 'challenge_countries'
        ? countryCodes
            .split(',')
            .map((c) => c.trim().toUpperCase())
            .filter(Boolean)
        : undefined;
    setBusyAction(preset);
    try {
      const msg = await deployCloudflareWafPreset(selectedAccountId, selectedZoneId, preset, countries);
      toast.success(msg);
      if (preset === 'challenge_countries') setCountryCodes('');
      await loadOverview(selectedAccountId, selectedZoneId);
    } catch (err: any) {
      toast.error('WAF rule deployment failed', { description: err?.message || String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncRealIp = async () => {
    setBusyAction('real_ip');
    try {
      const msg = await syncNginxCloudflareRealIp(serverId);
      toast.success(msg);
    } catch (err: any) {
      toast.error('Nginx Real-IP sync failed', { description: err?.message || String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const selectedZone = zones.find((z) => z.id === selectedZoneId);
  const s = overview?.settings || {};
  const isUnderAttack = s.security_level === 'under_attack';

  return (
    <div className="space-y-4">
      {/* Top Bar: Account & Zone Picker + Global Actions */}
      <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Cloud className="w-4 h-4 text-orange-400" />
              Cloudflare Edge: DDoS, WAF, Free SSL &amp; Caching
            </h3>
            <p className="text-xs text-muted-foreground">
              Protect your websites &amp; projects at the edge with Cloudflare Free DDoS mitigation, WAF shields, SSL/TLS, and CDN caching.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busyAction === 'real_ip'}
              onClick={handleSyncRealIp}
              className="h-7 text-xs gap-1.5 border-cyan-500/40 text-cyan-300"
              title="Install /etc/nginx/conf.d/cloudflare-real-ip.conf so Nginx logs real visitor IPs"
            >
              {busyAction === 'real_ip' ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <ServerIcon className="w-3 h-3" />
              )}
              Sync Nginx Real-IP
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setAccountModalOpen(true)}
              className="h-7 text-xs gap-1.5 bg-orange-600 hover:bg-orange-500 text-white"
            >
              <Plus className="w-3 h-3" />
              Connect Cloudflare Token
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs">
          <div className="md:col-span-4">
            <label className="text-[11px] font-medium text-muted-foreground">Cloudflare Account</label>
            <div className="mt-1 flex items-center gap-1.5">
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                disabled={loadingAccounts || accounts.length === 0}
                className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
              >
                {accounts.length === 0 ? (
                  <option value="">No accounts connected</option>
                ) : (
                  accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} {a.email ? `(${a.email})` : ''}
                    </option>
                  ))
                )}
              </select>
              {selectedAccountId && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => handleDeleteAccount(selectedAccountId)}
                  className="h-8 w-8 text-destructive hover:text-destructive shrink-0"
                  title="Disconnect account"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="md:col-span-4">
            <label className="text-[11px] font-medium text-muted-foreground">Website / Zone</label>
            <div className="mt-1 flex items-center gap-1.5">
              <select
                value={selectedZoneId}
                onChange={(e) => setSelectedZoneId(e.target.value)}
                disabled={loadingZones || zones.length === 0}
                className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
              >
                {zones.length === 0 ? (
                  <option value="">{loadingZones ? 'Loading zones...' : 'No zones found'}</option>
                ) : (
                  zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} ({z.plan_name})
                    </option>
                  ))
                )}
              </select>
              <Button
                type="button"
                size="icon"
                variant="outline"
                disabled={!selectedAccountId || !selectedZoneId || loadingOverview}
                onClick={() => loadOverview(selectedAccountId, selectedZoneId)}
                className="h-8 w-8 shrink-0"
                title="Refresh zone status"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          <div className="md:col-span-4 flex flex-wrap items-center gap-2 justify-end">
            {selectedZone && (
              <Button
                type="button"
                size="sm"
                disabled={busyAction === 'recommended_free'}
                onClick={() =>
                  handlePreset(
                    'recommended_free',
                    'Applied Recommended Free Protection (Full SSL, HTTPS, TLS 1.3, DDoS Medium, Brotli, Aggressive Cache)'
                  )
                }
                className="h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                {busyAction === 'recommended_free' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                1-Click Free Protection
              </Button>
            )}
          </div>
        </div>

        {selectedZone && (
          <div className="flex flex-wrap items-center gap-2 text-[11px] pt-1 border-t border-border/50">
            <Badge
              variant="outline"
              className={
                selectedZone.status === 'active'
                  ? 'border-emerald-500/40 text-emerald-400'
                  : 'border-amber-500/40 text-amber-400'
              }
            >
              Zone: {selectedZone.status}
            </Badge>
            <Badge variant="outline" className="text-orange-300 border-orange-500/40">
              {selectedZone.plan_name}
            </Badge>
            {selectedZone.name_servers.length > 0 && (
              <span className="text-muted-foreground font-mono">
                NS: {selectedZone.name_servers.join(', ')}
              </span>
            )}
          </div>
        )}
      </div>

      {accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/30 p-10 text-center space-y-3">
          <Cloud className="w-9 h-9 text-orange-400 mx-auto opacity-80" />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">Connect your Cloudflare API Token</p>
            <p className="text-xs text-muted-foreground max-w-lg mx-auto">
              Manage DDoS Protection ("I&apos;m Under Attack!"), Free WAF shields against SQLi/XSS/scanners, Free SSL/TLS, CDN Caching, and Orange-Cloud DNS Proxy from one place. Tokens are encrypted in your OS Keychain.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => setAccountModalOpen(true)}
            className="gap-1.5 bg-orange-600 hover:bg-orange-500 text-white"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Connect Cloudflare Token
          </Button>
        </div>
      ) : loadingOverview && !overview ? (
        <div className="flex items-center justify-center py-14 text-xs text-muted-foreground gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-orange-400" />
          Loading Cloudflare zone DNS, DDoS, WAF, SSL, and caching settings...
        </div>
      ) : overview ? (
        <div className="space-y-4">
          {/* 4-Card Control Grid: DDoS | WAF | Free SSL | Caching */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* 1. DDoS Protection */}
            <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert className={`w-4 h-4 ${isUnderAttack ? 'text-rose-400 animate-pulse' : 'text-amber-400'}`} />
                  <h4 className="text-sm font-semibold text-foreground">DDoS Protection</h4>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={busyAction === 'under_attack' || busyAction === 'normal_ddos'}
                  onClick={() =>
                    handlePreset(
                      isUnderAttack ? 'normal_ddos' : 'under_attack',
                      isUnderAttack ? 'Disabled Under Attack mode (set to Medium)' : 'Enabled I\'m Under Attack! DDoS Shield'
                    )
                  }
                  className={`h-7 text-xs gap-1.5 ${
                    isUnderAttack
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-500/40'
                  }`}
                >
                  <Flame className="w-3.5 h-3.5" />
                  {isUnderAttack ? 'Under Attack: ON (Click to Reset)' : "I'm Under Attack!"}
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-muted-foreground">Security Level</label>
                  <select
                    value={String(s.security_level || 'medium')}
                    disabled={busyAction === 'security_level'}
                    onChange={(e) => handleSettingChange('security_level', e.target.value, 'Security Level')}
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="essentially_off">Essentially Off</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium (Recommended)</option>
                    <option value="high">High</option>
                    <option value="under_attack">I&apos;m Under Attack! (JS Challenge)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground">Challenge Passage TTL</label>
                  <select
                    value={Number(s.challenge_ttl || 1800)}
                    disabled={busyAction === 'challenge_ttl'}
                    onChange={(e) => handleSettingChange('challenge_ttl', Number(e.target.value), 'Challenge TTL')}
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value={300}>5 Minutes</option>
                    <option value={900}>15 Minutes</option>
                    <option value={1800}>30 Minutes</option>
                    <option value={3600}>1 Hour</option>
                    <option value={86400}>24 Hours</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1 border-t border-border/50 text-xs">
                <div>
                  <p className="font-medium text-foreground">Browser Integrity Check</p>
                  <p className="text-[11px] text-muted-foreground">Block bad HTTP headers &amp; automated bot floods</p>
                </div>
                <Switch
                  checked={s.browser_check === 'on'}
                  disabled={busyAction === 'browser_check'}
                  onCheckedChange={(v) => handleSettingChange('browser_check', v ? 'on' : 'off', 'Browser Integrity Check')}
                />
              </div>
            </div>

            {/* 2. Free SSL / TLS */}
            <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Lock className="w-4 h-4 text-emerald-400" />
                  <h4 className="text-sm font-semibold text-foreground">Free SSL / TLS Encryption</h4>
                </div>
                <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-400">
                  Universal SSL
                </Badge>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-muted-foreground">SSL/TLS Mode</label>
                  <select
                    value={String(s.ssl || 'flexible')}
                    disabled={busyAction === 'ssl'}
                    onChange={(e) => handleSettingChange('ssl', e.target.value, 'SSL Mode')}
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="off">Off (Not Recommended)</option>
                    <option value="flexible">Flexible (No origin SSL needed)</option>
                    <option value="full">Full (Self-signed / Certbot OK)</option>
                    <option value="strict">Full (Strict)</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground">Minimum TLS Version</label>
                  <select
                    value={String(s.min_tls_version || '1.2')}
                    disabled={busyAction === 'min_tls_version'}
                    onChange={(e) => handleSettingChange('min_tls_version', e.target.value, 'Min TLS Version')}
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="1.0">TLS 1.0</option>
                    <option value="1.1">TLS 1.1</option>
                    <option value="1.2">TLS 1.2 (Recommended)</option>
                    <option value="1.3">TLS 1.3 Only</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t border-border/50 text-xs">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>Always HTTPS</span>
                  <Switch
                    checked={s.always_use_https === 'on'}
                    disabled={busyAction === 'always_use_https'}
                    onCheckedChange={(v) => handleSettingChange('always_use_https', v ? 'on' : 'off', 'Always Use HTTPS')}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>HTTPS Rewrites</span>
                  <Switch
                    checked={s.automatic_https_rewrites === 'on'}
                    disabled={busyAction === 'automatic_https_rewrites'}
                    onCheckedChange={(v) =>
                      handleSettingChange('automatic_https_rewrites', v ? 'on' : 'off', 'Automatic HTTPS Rewrites')
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>TLS 1.3</span>
                  <Switch
                    checked={s.tls_1_3 === 'on'}
                    disabled={busyAction === 'tls_1_3'}
                    onCheckedChange={(v) => handleSettingChange('tls_1_3', v ? 'on' : 'off', 'TLS 1.3')}
                  />
                </div>
              </div>
            </div>

            {/* 3. WAF for Common Attacks */}
            <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-indigo-400" />
                  <h4 className="text-sm font-semibold text-foreground">WAF — Common Attack Shields</h4>
                </div>
                <Badge variant="outline" className="text-[10px]">
                  {overview.waf_rules.length} Custom Rule(s)
                </Badge>
              </div>

              <p className="text-[11px] text-muted-foreground">
                1-click Free-plan WAF rules to block SQLi, XSS, path traversal, leaked <code>.env</code>/<code>.git</code> probes, and brute-force endpoints.
              </p>

              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction === 'sqli_xss_traversal'}
                  onClick={() => handleWafPreset('sqli_xss_traversal')}
                  className="h-7 text-[11px] gap-1 border-indigo-500/40 text-indigo-300"
                >
                  <Shield className="w-3 h-3" />
                  + Block SQLi / XSS / Traversal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction === 'bad_bots_scanners'}
                  onClick={() => handleWafPreset('bad_bots_scanners')}
                  className="h-7 text-[11px] gap-1 border-rose-500/40 text-rose-300"
                >
                  <AlertTriangle className="w-3 h-3" />
                  + Block .env / .git / wp-login
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction === 'api_auth_challenge'}
                  onClick={() => handleWafPreset('api_auth_challenge')}
                  className="h-7 text-[11px] gap-1 border-amber-500/40 text-amber-300"
                >
                  <ShieldCheck className="w-3 h-3" />
                  + Challenge /admin &amp; /api/auth
                </Button>
              </div>

              <div className="flex items-center gap-1.5">
                <Input
                  value={countryCodes}
                  onChange={(e) => setCountryCodes(e.target.value)}
                  placeholder="Challenge countries (e.g. RU, CN)"
                  className="h-7 text-xs font-mono bg-background"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!countryCodes.trim() || busyAction === 'challenge_countries'}
                  onClick={() => handleWafPreset('challenge_countries')}
                  className="h-7 text-xs shrink-0"
                >
                  + Geo Challenge
                </Button>
              </div>

              {overview.waf_error && (
                <p className="text-[11px] text-amber-300 font-mono">{overview.waf_error}</p>
              )}

              {overview.waf_rules.length > 0 && (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1 pt-1 border-t border-border/50">
                  {overview.waf_rules.map((rule) => (
                    <div
                      key={rule.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/50 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant="outline"
                            className={
                              rule.action === 'block'
                                ? 'text-[9px] border-rose-500/40 text-rose-400'
                                : 'text-[9px] border-amber-500/40 text-amber-400'
                            }
                          >
                            {rule.action}
                          </Badge>
                          <span className="font-medium text-foreground truncate">{rule.description}</span>
                        </div>
                        <p className="text-[10px] font-mono text-muted-foreground truncate mt-0.5">
                          {rule.expression}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        onClick={async () => {
                          try {
                            await deleteCloudflareWafRule(
                              selectedAccountId,
                              selectedZoneId,
                              rule.ruleset_id,
                              rule.id
                            );
                            toast.success('Deleted WAF rule');
                            await loadOverview(selectedAccountId, selectedZoneId);
                          } catch (err: any) {
                            toast.error('Failed to delete rule', { description: err?.message || String(err) });
                          }
                        }}
                        className="h-6 w-6 text-destructive hover:text-destructive shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 4. Caching & Speed */}
            <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-sky-400" />
                  <h4 className="text-sm font-semibold text-foreground">Edge Caching &amp; Speed</h4>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction === 'purge_all'}
                  onClick={async () => {
                    setBusyAction('purge_all');
                    try {
                      await purgeCloudflareCache(selectedAccountId, selectedZoneId, true);
                      toast.success('Purged entire Cloudflare cache');
                    } catch (err: any) {
                      toast.error('Cache purge failed', { description: err?.message || String(err) });
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="h-7 text-xs gap-1 border-sky-500/40 text-sky-300"
                >
                  {busyAction === 'purge_all' ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3 h-3" />
                  )}
                  Purge Everything
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="text-[11px] text-muted-foreground">Caching Level</label>
                  <select
                    value={String(s.cache_level || 'aggressive')}
                    disabled={busyAction === 'cache_level'}
                    onChange={(e) => handleSettingChange('cache_level', e.target.value, 'Caching Level')}
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value="aggressive">Standard / Aggressive (Recommended)</option>
                    <option value="basic">No Query String</option>
                    <option value="simplified">Ignore Query String</option>
                  </select>
                </div>

                <div>
                  <label className="text-[11px] text-muted-foreground">Browser Cache TTL</label>
                  <select
                    value={Number(s.browser_cache_ttl || 14400)}
                    disabled={busyAction === 'browser_cache_ttl'}
                    onChange={(e) =>
                      handleSettingChange('browser_cache_ttl', Number(e.target.value), 'Browser Cache TTL')
                    }
                    className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2 text-xs font-mono"
                  >
                    <option value={0}>Respect Existing Headers</option>
                    <option value={1800}>30 Minutes</option>
                    <option value={14400}>4 Hours (Default)</option>
                    <option value={86400}>1 Day</option>
                    <option value={604800}>7 Days</option>
                    <option value={2592000}>1 Month</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t border-border/50 text-xs">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>Dev Mode</span>
                  <Switch
                    checked={s.development_mode === 'on'}
                    disabled={busyAction === 'development_mode'}
                    onCheckedChange={(v) =>
                      handleSettingChange('development_mode', v ? 'on' : 'off', 'Development Mode')
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>Brotli</span>
                  <Switch
                    checked={s.brotli === 'on'}
                    disabled={busyAction === 'brotli'}
                    onCheckedChange={(v) => handleSettingChange('brotli', v ? 'on' : 'off', 'Brotli Compression')}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
                  <span>Always Online</span>
                  <Switch
                    checked={s.always_online === 'on'}
                    disabled={busyAction === 'always_online'}
                    onCheckedChange={(v) => handleSettingChange('always_online', v ? 'on' : 'off', 'Always Online')}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <Input
                  value={purgeUrlsText}
                  onChange={(e) => setPurgeUrlsText(e.target.value)}
                  placeholder="Purge specific URLs (comma-separated)..."
                  className="h-7 text-xs font-mono bg-background"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!purgeUrlsText.trim() || busyAction === 'purge_urls'}
                  onClick={async () => {
                    const files = purgeUrlsText
                      .split(',')
                      .map((u) => u.trim())
                      .filter(Boolean);
                    setBusyAction('purge_urls');
                    try {
                      await purgeCloudflareCache(selectedAccountId, selectedZoneId, false, files);
                      toast.success(`Purged ${files.length} URL(s)`);
                      setPurgeUrlsText('');
                    } catch (err: any) {
                      toast.error('URL purge failed', { description: err?.message || String(err) });
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="h-7 text-xs shrink-0"
                >
                  Purge URLs
                </Button>
              </div>
            </div>
          </div>

          {/* DNS Records & Orange Cloud Proxy */}
          <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Globe className="w-4 h-4 text-orange-400" />
                  DNS Records &amp; Orange-Cloud Proxy ({overview.dns_records.length})
                </h4>
                <p className="text-[11px] text-muted-foreground">
                  DDoS, WAF, Free SSL, and CDN Caching only protect records with <strong>Proxied (Orange Cloud)</strong> enabled.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setShowAddDns((v) => !v)}
                className="h-7 text-xs gap-1"
              >
                <Plus className="w-3 h-3" />
                Add DNS Record
              </Button>
            </div>

            {showAddDns && (
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-2 p-2.5 rounded-lg border border-border bg-background/60 items-end text-xs">
                <div>
                  <label className="text-[10px] text-muted-foreground">Type</label>
                  <select
                    value={dnsType}
                    onChange={(e) => setDnsType(e.target.value as any)}
                    className="mt-1 w-full h-7 rounded border border-input bg-background px-1.5 text-xs font-mono"
                  >
                    <option value="A">A</option>
                    <option value="AAAA">AAAA</option>
                    <option value="CNAME">CNAME</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[10px] text-muted-foreground">Name (e.g. @ or api)</label>
                  <Input
                    value={dnsName}
                    onChange={(e) => setDnsName(e.target.value)}
                    className="mt-1 h-7 text-xs font-mono bg-background"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[10px] text-muted-foreground">Target IP / Hostname</label>
                  <Input
                    value={dnsContent}
                    onChange={(e) => setDnsContent(e.target.value)}
                    placeholder="e.g. 139.59.105.222"
                    className="mt-1 h-7 text-xs font-mono bg-background"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-[11px]">
                    <input
                      type="checkbox"
                      checked={dnsProxied}
                      onChange={(e) => setDnsProxied(e.target.checked)}
                    />
                    Proxy
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    onClick={async () => {
                      try {
                        await upsertCloudflareDnsRecord(
                          selectedAccountId,
                          selectedZoneId,
                          dnsType,
                          dnsName,
                          dnsContent,
                          dnsProxied
                        );
                        toast.success(`Added ${dnsType} record "${dnsName}"`);
                        setDnsContent('');
                        setShowAddDns(false);
                        await loadOverview(selectedAccountId, selectedZoneId);
                      } catch (err: any) {
                        toast.error('Failed to add DNS record', { description: err?.message || String(err) });
                      }
                    }}
                    className="h-7 text-xs bg-orange-600 hover:bg-orange-500 text-white"
                  >
                    Save
                  </Button>
                </div>
              </div>
            )}

            <div className="overflow-x-auto max-h-64 overflow-y-auto border border-border/60 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 border-b border-border/60 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3">Name</th>
                    <th className="py-2 px-3">Content</th>
                    <th className="py-2 px-3 text-right">Cloudflare Proxy (DDoS/WAF)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 font-mono text-[11px]">
                  {overview.dns_records.map((rec) => (
                    <tr key={rec.id} className="hover:bg-muted/20">
                      <td className="py-1.5 px-3">
                        <Badge variant="outline" className="text-[10px]">
                          {rec.record_type}
                        </Badge>
                      </td>
                      <td className="py-1.5 px-3 text-foreground">{rec.name}</td>
                      <td className="py-1.5 px-3 text-muted-foreground truncate max-w-xs">{rec.content}</td>
                      <td className="py-1.5 px-3 text-right">
                        {rec.proxiable ? (
                          <div className="inline-flex items-center gap-2">
                            <span className={rec.proxied ? 'text-orange-400 font-semibold' : 'text-muted-foreground'}>
                              {rec.proxied ? 'Proxied' : 'DNS Only'}
                            </span>
                            <Switch
                              checked={rec.proxied}
                              onCheckedChange={async (next) => {
                                try {
                                  await toggleCloudflareDnsProxy(selectedAccountId, selectedZoneId, rec.id, next);
                                  toast.success(`${rec.name}: ${next ? 'Proxied (Protected)' : 'DNS Only'}`);
                                  await loadOverview(selectedAccountId, selectedZoneId);
                                } catch (err: any) {
                                  toast.error('Failed to toggle proxy', { description: err?.message || String(err) });
                                }
                              }}
                            />
                          </div>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">N/A</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : null}

      {/* Connect Cloudflare Account Modal */}
      <Dialog open={accountModalOpen} onOpenChange={setAccountModalOpen}>
        <DialogContent className="sm:max-w-md bg-card border-border">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Cloud className="w-4 h-4 text-orange-400" />
              Connect Cloudflare API Token
            </DialogTitle>
            <DialogDescription className="text-xs">
              Create a Scoped API Token in Cloudflare Dashboard → My Profile → API Tokens with{' '}
              <code>Zone:Read</code>, <code>DNS:Edit</code>, <code>Zone Settings:Edit</code>,{' '}
              <code>Cache Purge:Purge</code>, and <code>Zone WAF:Edit</code>. Stored securely in your OS Keychain.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div>
              <label className="font-medium text-foreground">Account Label</label>
              <Input
                value={accLabel}
                onChange={(e) => setAccLabel(e.target.value)}
                placeholder="Production Cloudflare"
                className="mt-1 h-8 text-xs bg-background"
              />
            </div>
            <div>
              <label className="font-medium text-foreground">API Token</label>
              <Input
                type="password"
                value={accToken}
                onChange={(e) => setAccToken(e.target.value)}
                placeholder="Paste Cloudflare API Token..."
                className="mt-1 h-8 text-xs font-mono bg-background"
              />
            </div>
            <div>
              <label className="font-medium text-foreground">Email (optional)</label>
              <Input
                value={accEmail}
                onChange={(e) => setAccEmail(e.target.value)}
                placeholder="ops@company.com"
                className="mt-1 h-8 text-xs bg-background"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setAccountModalOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={savingAcc}
              onClick={handleSaveAccount}
              className="bg-orange-600 hover:bg-orange-500 text-white gap-1.5"
            >
              {savingAcc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Verify &amp; Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
