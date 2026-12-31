import { useState, useEffect } from 'react';
import {
  Mail,
  ShieldCheck,
  RefreshCw,
  Plus,
  Trash2,
  Copy,
  Check,
  Send,
  Loader2,
  Server,
  KeyRound,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  RotateCw,
  Sparkles,
  Globe,
  Lock,
  Cloud,
  Forward,
  FileText,
  Activity,
  Shield,
  ExternalLink,
  Sliders
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog';
import {
  type MailServerStatus,
  type DeliverabilityReport,
  type MailAlias,
  type MailLogsAndQueue,
  type CloudflareAccount,
  type CloudflareZone,
  getMailServerStatus,
  installMailServer,
  createMailbox,
  deleteMailbox,
  sendTestEmail,
  toggleMailServices,
  syncMailDnsToCloudflare,
  verifyMailDeliverability,
  listMailAliases,
  upsertMailAlias,
  deleteMailAlias,
  getMailLogsAndQueue,
  flushMailQueue,
  listCloudflareAccounts,
  listCloudflareZones,
  installWebmail,
  configureSmtpRelay,
  addMailDomain,
  enableMailFail2ban,
  type AddMailDomainResult
} from '@/lib/tauri-client';
import { toast } from 'sonner';
import { cn } from 'cn';

interface MailServerManagerProps {
  serverId: string;
}

export const MailServerManager: React.FC<MailServerManagerProps> = ({ serverId }) => {
  const [status, setStatus] = useState<MailServerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [installLog, setInstallLog] = useState('');
  const [installError, setInstallError] = useState(false);
  const [showSetupForm, setShowSetupForm] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<'mailboxes' | 'dns' | 'advanced' | 'logs'>('mailboxes');

  // Webmail, SMTP Relay, Multi-Domain & Fail2ban State
  const [webmailHost, setWebmailHost] = useState('');
  const [webmailSsl, setWebmailSsl] = useState(true);
  const [installingWebmail, setInstallingWebmail] = useState(false);

  const [relayHost, setRelayHost] = useState('');
  const [relayPort, setRelayPort] = useState('587');
  const [relayUser, setRelayUser] = useState('');
  const [relayPass, setRelayPass] = useState('');
  const [savingRelay, setSavingRelay] = useState(false);

  const [newDomainInput, setNewDomainInput] = useState('');
  const [addingDomain, setAddingDomain] = useState(false);
  const [addedDomainResult, setAddedDomainResult] = useState<AddMailDomainResult | null>(null);

  const [enablingFail2ban, setEnablingFail2ban] = useState(false);

  // 1-Click Setup Form State
  const [domain, setDomain] = useState('');
  const [mailHostname, setMailHostname] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [openFirewall, setOpenFirewall] = useState(true);
  const [issueSsl, setIssueSsl] = useState(true);

  // Add Mailbox Modal State
  const [addMailboxOpen, setAddMailboxOpen] = useState(false);
  const [newMailboxUser, setNewMailboxUser] = useState('');
  const [newMailboxPassword, setNewMailboxPassword] = useState('');
  const [creatingMailbox, setCreatingMailbox] = useState(false);

  // Aliases & Catch-All Forwarding State
  const [aliases, setAliases] = useState<MailAlias[]>([]);
  const [aliasSource, setAliasSource] = useState('');
  const [aliasDest, setAliasDest] = useState('');
  const [savingAlias, setSavingAlias] = useState(false);

  // Cloudflare 1-Click DNS Sync State
  const [cfAccounts, setCfAccounts] = useState<CloudflareAccount[]>([]);
  const [selectedCfAccount, setSelectedCfAccount] = useState('');
  const [cfZones, setCfZones] = useState<CloudflareZone[]>([]);
  const [selectedCfZone, setSelectedCfZone] = useState('');
  const [loadingZones, setLoadingZones] = useState(false);
  const [syncingDns, setSyncingDns] = useState(false);
  const [dnsSyncDetails, setDnsSyncDetails] = useState<string[]>([]);

  // Live Deliverability Check State
  const [deliverability, setDeliverability] = useState<DeliverabilityReport | null>(null);
  const [checkingDeliverability, setCheckingDeliverability] = useState(false);

  // Logs & Queue State
  const [logsAndQueue, setLogsAndQueue] = useState<MailLogsAndQueue | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [flushingQueue, setFlushingQueue] = useState(false);

  // Test Email State
  const [testFrom, setTestFrom] = useState('');
  const [testTo, setTestTo] = useState('');
  const [sendingTest, setSendingTest] = useState(false);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadStatus = async () => {
    setLoading(true);
    try {
      const data = await getMailServerStatus(serverId);
      setStatus(data);
      if (data.mailboxes.length > 0 && !testFrom) {
        setTestFrom(data.mailboxes[0].email);
      } else if (data.domain && !testFrom) {
        setTestFrom(`admin@${data.domain}`);
      }
      if (data.domain && !webmailHost) {
        setWebmailHost(`webmail.${data.domain}`);
      }
      if (data.installed) {
        listMailAliases(serverId).then(setAliases).catch(() => {});
      }
    } catch (err: any) {
      toast.error('Failed to inspect mail server', { description: err?.message || String(err) });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
    listCloudflareAccounts()
      .then((accs) => {
        setCfAccounts(accs);
        if (accs.length > 0) {
          setSelectedCfAccount(accs[0].id);
        }
      })
      .catch(() => {});
  }, [serverId]);

  useEffect(() => {
    if (!selectedCfAccount) return;
    setLoadingZones(true);
    listCloudflareZones(selectedCfAccount)
      .then((zones) => {
        setCfZones(zones);
        if (status?.domain) {
          const matched = zones.find((z) => z.name.toLowerCase() === status.domain.toLowerCase());
          if (matched) {
            setSelectedCfZone(matched.id);
            return;
          }
        }
        if (zones.length > 0) {
          setSelectedCfZone(zones[0].id);
        }
      })
      .catch(() => setCfZones([]))
      .finally(() => setLoadingZones(false));
  }, [selectedCfAccount, status?.domain]);

  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
    let pw = '';
    const arr = new Uint32Array(18);
    crypto.getRandomValues(arr);
    for (let i = 0; i < arr.length; i++) {
      pw += chars[arr[i] % chars.length];
    }
    return pw;
  };

  const handleDomainChange = (val: string) => {
    const clean = val.trim().toLowerCase();
    setDomain(clean);
    if (!mailHostname || mailHostname === `mail.${domain}`) {
      setMailHostname(clean ? `mail.${clean}` : '');
    }
    if (!adminEmail || adminEmail === `admin@${domain}`) {
      setAdminEmail(clean ? `admin@${clean}` : '');
    }
  };

  const handleCopy = (key: string, value: string) => {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    toast.success('Copied to clipboard');
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleInstall = async () => {
    if (!domain || !mailHostname || !adminEmail || adminPassword.length < 8) {
      toast.error('Please fill domain, mail hostname, admin email, and a password (min 8 chars)');
      return;
    }
    setInstalling(true);
    setInstallLog('');
    setInstallError(false);
    try {
      const res = await installMailServer(serverId, {
        domain,
        mail_hostname: mailHostname,
        admin_email: adminEmail,
        admin_password: adminPassword,
        open_firewall: openFirewall,
        issue_ssl: issueSsl,
      });
      setStatus(res.status);
      setInstallLog(res.log);
      setInstallError(false);
      setShowSetupForm(false);
      setAdminPassword('');
      toast.success(res.message);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setInstallLog(msg);
      setInstallError(true);
      toast.error('Mail server installation failed', { description: msg });
    } finally {
      setInstalling(false);
    }
  };

  const handleCreateMailbox = async () => {
    const activeDomain = status?.domain || domain;
    const email = newMailboxUser.includes('@')
      ? newMailboxUser.trim()
      : `${newMailboxUser.trim()}@${activeDomain}`;

    if (!email.includes('@') || newMailboxPassword.length < 8) {
      toast.error('Enter a valid email username and password (min 8 chars)');
      return;
    }
    setCreatingMailbox(true);
    try {
      const msg = await createMailbox(serverId, email, newMailboxPassword);
      toast.success(msg);
      setNewMailboxUser('');
      setNewMailboxPassword('');
      setAddMailboxOpen(false);
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to create mailbox', { description: err?.message || String(err) });
    } finally {
      setCreatingMailbox(false);
    }
  };

  const handleDeleteMailbox = async (email: string) => {
    try {
      const msg = await deleteMailbox(serverId, email, false);
      toast.success(msg);
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to delete mailbox', { description: err?.message || String(err) });
    }
  };

  const handleSaveAlias = async () => {
    const activeDomain = status?.domain || domain;
    const srcRaw = aliasSource.trim();
    const src = srcRaw.includes('@') ? srcRaw : `${srcRaw}@${activeDomain}`;
    const dst = aliasDest.trim();
    if (!src || !dst.includes('@')) {
      toast.error('Enter an alias (e.g. sales@domain.com or @domain.com) and destination email');
      return;
    }
    setSavingAlias(true);
    try {
      const msg = await upsertMailAlias(serverId, src, dst);
      toast.success(msg);
      setAliasSource('');
      setAliasDest('');
      const updated = await listMailAliases(serverId);
      setAliases(updated);
    } catch (err: any) {
      toast.error('Failed to save alias', { description: err?.message || String(err) });
    } finally {
      setSavingAlias(false);
    }
  };

  const handleDeleteAlias = async (source: string) => {
    try {
      const msg = await deleteMailAlias(serverId, source);
      toast.success(msg);
      const updated = await listMailAliases(serverId);
      setAliases(updated);
    } catch (err: any) {
      toast.error('Failed to delete alias', { description: err?.message || String(err) });
    }
  };

  const handleSyncCloudflareDns = async () => {
    if (!selectedCfAccount || !selectedCfZone) {
      toast.error('Select a Cloudflare account and domain zone first');
      return;
    }
    setSyncingDns(true);
    setDnsSyncDetails([]);
    try {
      const res = await syncMailDnsToCloudflare(serverId, selectedCfAccount, selectedCfZone);
      setDnsSyncDetails(res.details);
      toast.success(`Synced Mail DNS to Cloudflare (${res.created} created, ${res.updated} updated)`);
    } catch (err: any) {
      toast.error('Cloudflare DNS sync failed', { description: err?.message || String(err) });
    } finally {
      setSyncingDns(false);
    }
  };

  const handleVerifyDeliverability = async () => {
    setCheckingDeliverability(true);
    try {
      const rep = await verifyMailDeliverability(serverId);
      setDeliverability(rep);
      if (rep.score >= 85) {
        toast.success(`Inbox Readiness Score: ${rep.score}% — Ready for production mail!`);
      } else {
        toast.warning(`Inbox Readiness Score: ${rep.score}% — Review recommendations below`);
      }
    } catch (err: any) {
      toast.error('Deliverability audit failed', { description: err?.message || String(err) });
    } finally {
      setCheckingDeliverability(false);
    }
  };

  const handleLoadLogs = async () => {
    setLoadingLogs(true);
    try {
      const data = await getMailLogsAndQueue(serverId);
      setLogsAndQueue(data);
    } catch (err: any) {
      toast.error('Failed to load mail logs', { description: err?.message || String(err) });
    } finally {
      setLoadingLogs(false);
    }
  };

  const handleFlushQueue = async () => {
    setFlushingQueue(true);
    try {
      const msg = await flushMailQueue(serverId);
      toast.success(msg);
      await handleLoadLogs();
    } catch (err: any) {
      toast.error('Failed to flush mail queue', { description: err?.message || String(err) });
    } finally {
      setFlushingQueue(false);
    }
  };

  const handleSendTest = async () => {
    if (!testFrom || !testTo) {
      toast.error('Enter both From and To email addresses');
      return;
    }
    setSendingTest(true);
    try {
      const msg = await sendTestEmail(serverId, testFrom, testTo);
      toast.success(msg);
    } catch (err: any) {
      toast.error('Failed to send test email', { description: err?.message || String(err) });
    } finally {
      setSendingTest(false);
    }
  };

  const handleRestartServices = async () => {
    setRestarting(true);
    try {
      const msg = await toggleMailServices(serverId, 'restart');
      toast.success(msg);
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to restart mail services', { description: err?.message || String(err) });
    } finally {
      setRestarting(false);
    }
  };

  const handleInstallWebmail = async () => {
    const targetHost = webmailHost.trim() || (status?.domain ? `webmail.${status.domain}` : '');
    if (!targetHost) {
      toast.error('Enter a webmail hostname (e.g. webmail.yourdomain.com)');
      return;
    }
    setInstallingWebmail(true);
    try {
      const msg = await installWebmail(serverId, targetHost, webmailSsl);
      toast.success(msg);
      await loadStatus();
    } catch (err: any) {
      toast.error('Webmail installation failed', { description: err?.message || String(err) });
    } finally {
      setInstallingWebmail(false);
    }
  };

  const applyRelayPreset = (preset: 'resend' | 'brevo' | 'ses' | 'mailgun' | 'postmark') => {
    if (preset === 'resend') {
      setRelayHost('smtp.resend.com');
      setRelayPort('587');
      setRelayUser('resend');
    } else if (preset === 'brevo') {
      setRelayHost('smtp-relay.brevo.com');
      setRelayPort('587');
      setRelayUser('');
    } else if (preset === 'ses') {
      setRelayHost('email-smtp.us-east-1.amazonaws.com');
      setRelayPort('587');
      setRelayUser('');
    } else if (preset === 'mailgun') {
      setRelayHost('smtp.mailgun.org');
      setRelayPort('587');
      setRelayUser('');
    } else if (preset === 'postmark') {
      setRelayHost('smtp.postmarkapp.com');
      setRelayPort('587');
      setRelayUser('');
    }
  };

  const handleSaveRelay = async (enabled: boolean) => {
    setSavingRelay(true);
    try {
      const msg = await configureSmtpRelay(serverId, {
        enabled,
        host: relayHost.trim(),
        port: parseInt(relayPort, 10) || 587,
        username: relayUser.trim(),
        password: relayPass,
      });
      toast.success(msg);
      setRelayPass('');
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to configure SMTP relay', { description: err?.message || String(err) });
    } finally {
      setSavingRelay(false);
    }
  };

  const handleAddMailDomain = async () => {
    if (!newDomainInput.trim()) {
      toast.error('Enter a client domain (e.g. clientdomain.com)');
      return;
    }
    setAddingDomain(true);
    try {
      const res = await addMailDomain(serverId, newDomainInput.trim());
      setAddedDomainResult(res);
      setNewDomainInput('');
      toast.success(`Added ${res.domain} with 2048-bit OpenDKIM key`);
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to add mail domain', { description: err?.message || String(err) });
    } finally {
      setAddingDomain(false);
    }
  };

  const handleEnableFail2ban = async () => {
    setEnablingFail2ban(true);
    try {
      const msg = await enableMailFail2ban(serverId);
      toast.success(msg);
      await loadStatus();
    } catch (err: any) {
      toast.error('Failed to enable Fail2ban mail shield', { description: err?.message || String(err) });
    } finally {
      setEnablingFail2ban(false);
    }
  };

  const statusBadge = (svcStatus: string) => {
    const active = svcStatus === 'active';
    return (
      <Badge
        variant="outline"
        className={cn(
          'text-[10px] font-mono uppercase px-2 py-0.5',
          active
            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
            : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
        )}
      >
        {svcStatus}
      </Badge>
    );
  };

  if (loading && !status) {
    return (
      <div className="py-16 flex flex-col items-center justify-center gap-3 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-xs font-mono">Inspecting Postfix, Dovecot &amp; OpenDKIM on server...</p>
      </div>
    );
  }

  const isInstalled = !!status?.installed;
  const smtpEnvSnippet = status?.mail_hostname
    ? `SMTP_HOST=${status.mail_hostname}\nSMTP_PORT=587\nSMTP_SECURE=false\nSMTP_USER=${testFrom || `admin@${status.domain}`}\nSMTP_PASS=<your_mailbox_password>`
    : '';

  return (
    <div className="space-y-6 pb-8">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-5 rounded-2xl border border-border bg-card/80 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400">
            <Mail className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              Agency Mail Server &amp; DNS Suite
              <Badge variant="outline" className="text-[10px] font-mono bg-sky-500/10 text-sky-400 border-sky-500/20">
                Postfix + Dovecot + OpenDKIM
              </Badge>
            </h3>
            <p className="text-xs text-muted-foreground">
              Self-hosted SMTP/IMAP (~120 MB RAM) with 1-click Cloudflare DNS sync, deliverability audit, aliases &amp; DKIM.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isInstalled && (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={restarting}
                onClick={handleRestartServices}
                className="h-8 text-xs gap-1.5"
              >
                {restarting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
                Restart Stack
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowSetupForm((v) => !v)}
                className="h-8 text-xs gap-1.5"
              >
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
                {showSetupForm ? 'Hide Setup' : 'Reconfigure'}
              </Button>
            </>
          )}
          <Button size="sm" variant="outline" onClick={loadStatus} disabled={loading} className="h-8 text-xs gap-1.5">
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 1-Click Instant Mail Server Setup Form */}
      {(!isInstalled || showSetupForm) && (
        <div className="p-6 rounded-2xl border border-sky-500/30 bg-card/90 shadow-lg space-y-5">
          <div>
            <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-sky-400" />
              1-Click Mail Server Provisioning
            </h4>
            <p className="text-xs text-muted-foreground mt-1">
              Installs Postfix (SMTP 25/465/587), Dovecot (IMAP 993 + SASL), OpenDKIM (2048-bit), and creates your first mailbox (e.g. <span className="font-mono">info@yourdomain.com</span>).
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Primary Domain</label>
              <Input
                placeholder="agencydomain.com"
                value={domain}
                onChange={(e) => handleDomainChange(e.target.value)}
                className="h-9 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Mail Hostname (MX / TLS)</label>
              <Input
                placeholder="mail.agencydomain.com"
                value={mailHostname}
                onChange={(e) => setMailHostname(e.target.value)}
                className="h-9 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Initial Mailbox</label>
              <Input
                placeholder="info@agencydomain.com"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                className="h-9 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">Mailbox Password</label>
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  placeholder="Min 8 characters"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  className="h-9 text-xs font-mono"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-9 text-xs shrink-0 gap-1"
                  onClick={() => {
                    const pw = generatePassword();
                    setAdminPassword(pw);
                    navigator.clipboard.writeText(pw);
                    toast.success('Generated strong password & copied to clipboard');
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Generate
                </Button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-6 pt-1">
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <Switch checked={openFirewall} onCheckedChange={setOpenFirewall} />
              Open UFW ports (25, 465, 587, 993)
            </label>
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
              <Switch checked={issueSsl} onCheckedChange={setIssueSsl} />
              Auto-issue Let&apos;s Encrypt TLS cert for mail hostname
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button size="default" disabled={installing} onClick={handleInstall} className="gap-2 font-semibold">
              {installing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Installing Postfix, Dovecot &amp; OpenDKIM...
                </>
              ) : (
                <>
                  <Mail className="h-4 w-4" />
                  Install &amp; Configure Mail Server
                </>
              )}
            </Button>
          </div>

          {installLog && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className={installError ? 'text-red-400 font-medium' : 'text-emerald-400 font-medium'}>
                  {installError ? 'Setup Output (Failed)' : 'Setup Output'}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px] gap-1"
                  onClick={() => handleCopy('install-log', installLog)}
                >
                  {copiedKey === 'install-log' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Copy Log
                </Button>
              </div>
              <pre
                className={cn(
                  'p-3 rounded-xl bg-black/70 border text-[11px] font-mono overflow-x-auto max-h-56 whitespace-pre-wrap break-words',
                  installError ? 'border-red-500/40 text-red-300' : 'border-border text-emerald-300'
                )}
              >
                {installLog}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Installed Mail Server Dashboard */}
      {isInstalled && status && (
        <>
          {/* Service Status Cards */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="p-3.5 rounded-xl border border-border bg-card/80 space-y-1.5">
              <span className="text-[10px] uppercase font-mono text-muted-foreground">Postfix (SMTP)</span>
              <div>{statusBadge(status.postfix_status)}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-border bg-card/80 space-y-1.5">
              <span className="text-[10px] uppercase font-mono text-muted-foreground">Dovecot (IMAP)</span>
              <div>{statusBadge(status.dovecot_status)}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-border bg-card/80 space-y-1.5">
              <span className="text-[10px] uppercase font-mono text-muted-foreground">OpenDKIM</span>
              <div>{statusBadge(status.opendkim_status)}</div>
            </div>
            <div className="p-3.5 rounded-xl border border-border bg-card/80 space-y-1.5">
              <span className="text-[10px] uppercase font-mono text-muted-foreground">TLS Certificate</span>
              <div className="flex items-center gap-1.5 text-xs font-medium">
                {status.has_tls_cert ? (
                  <span className="text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Valid SSL
                  </span>
                ) : (
                  <span className="text-amber-400 flex items-center gap-1">
                    <Lock className="h-3.5 w-3.5" /> Self-Signed
                  </span>
                )}
              </div>
            </div>
            <div className="p-3.5 rounded-xl border border-border bg-card/80 space-y-1.5">
              <span className="text-[10px] uppercase font-mono text-muted-foreground">Mail Queue</span>
              <div className="text-sm font-mono font-semibold text-foreground">
                {status.queue_count} <span className="text-[11px] font-normal text-muted-foreground">queued</span>
              </div>
            </div>
          </div>

          {/* Sub-Navigation Pills */}
          <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
            <Button
              size="sm"
              variant={activeSubTab === 'mailboxes' ? 'default' : 'outline'}
              onClick={() => setActiveSubTab('mailboxes')}
              className="h-8 text-xs gap-1.5"
            >
              <Mail className="h-3.5 w-3.5" />
              Mailboxes, Aliases &amp; SMTP ({status.mailboxes.length})
            </Button>
            <Button
              size="sm"
              variant={activeSubTab === 'dns' ? 'default' : 'outline'}
              onClick={() => setActiveSubTab('dns')}
              className="h-8 text-xs gap-1.5"
            >
              <Globe className="h-3.5 w-3.5" />
              DNS Auto-Sync &amp; Deliverability
            </Button>
            <Button
              size="sm"
              variant={activeSubTab === 'advanced' ? 'default' : 'outline'}
              onClick={() => setActiveSubTab('advanced')}
              className="h-8 text-xs gap-1.5"
            >
              <Sliders className="h-3.5 w-3.5" />
              Webmail, Relay &amp; Domains
            </Button>
            <Button
              size="sm"
              variant={activeSubTab === 'logs' ? 'default' : 'outline'}
              onClick={() => {
                setActiveSubTab('logs');
                if (!logsAndQueue) handleLoadLogs();
              }}
              className="h-8 text-xs gap-1.5"
            >
              <FileText className="h-3.5 w-3.5" />
              Queue &amp; Delivery Logs
            </Button>
          </div>

          {/* SUB-TAB 1: Mailboxes, Aliases & SMTP */}
          {activeSubTab === 'mailboxes' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Left Column: Mailboxes + Aliases */}
              <div className="space-y-6">
                {/* Mailboxes Card */}
                <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Server className="h-4 w-4 text-sky-400" />
                        Virtual Mailboxes ({status.mailboxes.length})
                      </h4>
                      <p className="text-[11px] text-muted-foreground font-mono">
                        {status.domain || 'No domain configured'} • {status.mail_hostname}
                      </p>
                    </div>
                    <Button size="sm" onClick={() => setAddMailboxOpen(true)} className="h-8 text-xs gap-1.5">
                      <Plus className="h-3.5 w-3.5" />
                      Add Mailbox
                    </Button>
                  </div>

                  {status.mailboxes.length === 0 ? (
                    <div className="py-6 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
                      No virtual mailboxes found yet. Click <strong>Add Mailbox</strong> to create <span className="font-mono">info@{status.domain}</span>.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {status.mailboxes.map((mb) => (
                        <div
                          key={mb.email}
                          className="p-3 rounded-xl border border-border bg-muted/30 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-mono font-semibold text-foreground truncate">{mb.email}</p>
                            <p className="text-[10px] font-mono text-muted-foreground">
                              Maildir storage: {mb.size_mb.toFixed(2)} MB
                            </p>
                          </div>
                          <Button
                            size="icon"
                            variant="ghost"
                            title="Delete mailbox"
                            onClick={() => handleDeleteMailbox(mb.email)}
                            className="h-7 w-7 text-muted-foreground hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Aliases & Catch-All Forwarding Card */}
                <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Forward className="h-4 w-4 text-purple-400" />
                      Email Aliases &amp; Catch-All Forwarding
                    </h4>
                    <p className="text-[11px] text-muted-foreground">
                      Forward <span className="font-mono">sales@{status.domain}</span> or catch-all <span className="font-mono">@{status.domain}</span> to any inbox.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      placeholder={`sales@${status.domain} or @${status.domain}`}
                      value={aliasSource}
                      onChange={(e) => setAliasSource(e.target.value)}
                      className="h-8 text-xs font-mono"
                    />
                    <div className="flex items-center gap-1.5">
                      <Input
                        placeholder={`info@${status.domain}`}
                        value={aliasDest}
                        onChange={(e) => setAliasDest(e.target.value)}
                        className="h-8 text-xs font-mono"
                      />
                      <Button
                        size="sm"
                        disabled={savingAlias}
                        onClick={handleSaveAlias}
                        className="h-8 text-xs shrink-0 gap-1"
                      >
                        {savingAlias ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                        Add
                      </Button>
                    </div>
                  </div>

                  {aliases.length > 0 && (
                    <div className="space-y-1.5">
                      {aliases.map((al) => (
                        <div
                          key={al.source}
                          className="px-3 py-2 rounded-lg border border-border bg-muted/30 flex items-center justify-between gap-2 text-xs font-mono"
                        >
                          <div className="truncate flex items-center gap-2">
                            <span className="text-foreground font-medium">{al.source}</span>
                            <span className="text-muted-foreground">→</span>
                            <span className="text-sky-400">{al.destination}</span>
                            {al.is_catchall && (
                              <Badge variant="outline" className="text-[9px] px-1 py-0 border-purple-500/30 text-purple-400">
                                Catch-All
                              </Badge>
                            )}
                          </div>
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => handleDeleteAlias(al.source)}
                            className="h-6 w-6 text-muted-foreground hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Client Config & Send Test Email */}
              <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4 h-fit">
                <div>
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Send className="h-4 w-4 text-emerald-400" />
                    SMTP / IMAP Connection &amp; Live Test
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    Ready for Nodemailer, Next.js, NestJS, Apple Mail, Outlook, or Thunderbird.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-muted/40 border border-border text-[11px] font-mono">
                  <div>
                    <span className="text-[10px] text-muted-foreground block">SMTP Host (STARTTLS / SSL)</span>
                    <span className="text-foreground font-semibold">{status.mail_hostname || '—'}</span>
                    <span className="text-muted-foreground block">Ports: 587 / 465</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground block">IMAP Host (SSL/TLS)</span>
                    <span className="text-foreground font-semibold">{status.mail_hostname || '—'}</span>
                    <span className="text-muted-foreground block">Port: 993</span>
                  </div>
                </div>

                {smtpEnvSnippet && (
                  <div className="relative">
                    <Button
                      size="sm"
                      variant="outline"
                      className="absolute top-2 right-2 h-6 text-[10px] gap-1 bg-background/80"
                      onClick={() => handleCopy('smtp-env', smtpEnvSnippet)}
                    >
                      {copiedKey === 'smtp-env' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      Copy .env
                    </Button>
                    <pre className="p-3 rounded-xl bg-black/60 border border-border text-[11px] font-mono text-sky-300 overflow-x-auto">
                      {smtpEnvSnippet}
                    </pre>
                  </div>
                )}

                <div className="pt-2 border-t border-border space-y-2.5">
                  <span className="text-xs font-medium text-foreground block">Send Live Test Email</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      placeholder="From: info@yourdomain.com"
                      value={testFrom}
                      onChange={(e) => setTestFrom(e.target.value)}
                      className="h-8 text-xs font-mono"
                    />
                    <Input
                      placeholder="To: you@gmail.com"
                      value={testTo}
                      onChange={(e) => setTestTo(e.target.value)}
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  <Button
                    size="sm"
                    disabled={sendingTest}
                    onClick={handleSendTest}
                    className="w-full h-8 text-xs gap-1.5"
                  >
                    {sendingTest ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Queue Test Email via Postfix
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* SUB-TAB 2: DNS Auto-Sync & Deliverability */}
          {activeSubTab === 'dns' && (
            <div className="space-y-6">
              {/* 1-Click Cloudflare Mail DNS Auto-Sync */}
              <div className="p-5 rounded-2xl border border-orange-500/30 bg-card/80 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Cloud className="h-4 w-4 text-orange-400" />
                      1-Click Cloudflare Mail DNS Auto-Sync
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      Automatically creates/updates <strong>A (DNS-Only)</strong>, <strong>MX</strong>, <strong>SPF</strong>, <strong>2048-bit DKIM</strong>, and <strong>DMARC</strong> in Cloudflare.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    disabled={checkingDeliverability}
                    variant="outline"
                    onClick={handleVerifyDeliverability}
                    className="h-8 text-xs gap-1.5 border-emerald-500/30 text-emerald-400 hover:bg-emerald-500/10"
                  >
                    {checkingDeliverability ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                    Run Live DNS &amp; Port 25 Audit
                  </Button>
                </div>

                {cfAccounts.length === 0 ? (
                  <div className="p-3 rounded-xl bg-muted/40 border border-border text-xs text-muted-foreground">
                    No Cloudflare API account connected yet. Connect your Cloudflare API token in <strong>Nginx Proxy → Cloudflare Edge &amp; WAF</strong> to enable 1-click DNS sync, or copy the records manually below.
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedCfAccount}
                      onChange={(e) => setSelectedCfAccount(e.target.value)}
                      className="h-8 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground"
                    >
                      {cfAccounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          {acc.label}
                        </option>
                      ))}
                    </select>

                    <select
                      value={selectedCfZone}
                      onChange={(e) => setSelectedCfZone(e.target.value)}
                      disabled={loadingZones || cfZones.length === 0}
                      className="h-8 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground font-mono"
                    >
                      {cfZones.length === 0 ? (
                        <option value="">{loadingZones ? 'Loading zones...' : 'No zones found'}</option>
                      ) : (
                        cfZones.map((z) => (
                          <option key={z.id} value={z.id}>
                            {z.name}
                          </option>
                        ))
                      )}
                    </select>

                    <Button
                      size="sm"
                      disabled={syncingDns || !selectedCfZone}
                      onClick={handleSyncCloudflareDns}
                      className="h-8 text-xs gap-1.5 bg-orange-600 hover:bg-orange-500 text-white"
                    >
                      {syncingDns ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cloud className="h-3.5 w-3.5" />}
                      Push All Mail DNS to Cloudflare
                    </Button>
                  </div>
                )}

                {dnsSyncDetails.length > 0 && (
                  <div className="p-3 rounded-xl bg-black/50 border border-border space-y-1 text-[11px] font-mono text-emerald-300">
                    {dnsSyncDetails.map((d, i) => (
                      <div key={i}>• {d}</div>
                    ))}
                  </div>
                )}
              </div>

              {/* Live Deliverability & Inbox Readiness Report */}
              {deliverability && (
                <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-emerald-400" />
                        Live Deliverability &amp; Inbox Readiness Audit
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Real-time DNS propagation, Reverse DNS (PTR), TLS, and outbound Port 25 checks from your VPS.
                      </p>
                    </div>
                    <Badge
                      className={cn(
                        'text-xs font-mono px-2.5 py-1',
                        deliverability.score >= 85
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : deliverability.score >= 60
                          ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                          : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                      )}
                    >
                      Score: {deliverability.score} / 100
                    </Badge>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {deliverability.checks.map((chk) => (
                      <div
                        key={chk.id}
                        className={cn(
                          'p-3 rounded-xl border space-y-1',
                          chk.status === 'pass'
                            ? 'bg-emerald-500/5 border-emerald-500/25'
                            : chk.status === 'warn'
                            ? 'bg-amber-500/5 border-amber-500/25'
                            : 'bg-rose-500/5 border-rose-500/25'
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                            {chk.status === 'pass' ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            ) : chk.status === 'warn' ? (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                            )}
                            {chk.label}
                          </span>
                          <span className="text-[10px] font-mono uppercase text-muted-foreground">{chk.status}</span>
                        </div>
                        <p className="text-[11px] font-mono text-muted-foreground break-all">{chk.found}</p>
                        {chk.status !== 'pass' && (
                          <p className="text-[11px] text-amber-300/90">{chk.recommendation}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Required DNS Records Blueprint */}
              {status.dns_records.length > 0 && (
                <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Globe className="h-4 w-4 text-indigo-400" />
                        Complete DNS Records Blueprint
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Use 1-Click Cloudflare Sync above, or copy these exact records into any DNS provider (Namecheap, GoDaddy, Route53).
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {status.dns_records.map((rec, idx) => (
                      <div
                        key={`${rec.record_type}-${rec.host}-${idx}`}
                        className="p-3 rounded-xl border border-border bg-muted/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge variant="outline" className="text-[10px] font-mono font-bold px-1.5 py-0">
                              {rec.record_type}
                            </Badge>
                            <span className="text-xs font-mono font-semibold text-foreground">{rec.host}</span>
                            {rec.priority !== null && (
                              <span className="text-[10px] font-mono text-muted-foreground">Priority {rec.priority}</span>
                            )}
                          </div>
                          <p className="text-[11px] font-mono text-sky-300 break-all bg-black/40 px-2 py-1 rounded border border-border/50">
                            {rec.value}
                          </p>
                          <p className="text-[10px] text-muted-foreground">{rec.note}</p>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleCopy(`dns-${idx}`, rec.value)}
                          className="h-7 text-xs shrink-0 gap-1"
                        >
                          {copiedKey === `dns-${idx}` ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          Copy Value
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 3: Webmail, SMTP Relay, Multi-Domain & Fail2ban */}
          {activeSubTab === 'advanced' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* 1-Click SnappyMail Webmail */}
              <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <ExternalLink className="h-4 w-4 text-sky-400" />
                      1-Click Webmail (SnappyMail)
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      Installs lightweight SnappyMail webmail via Nginx + PHP-FPM + Let&apos;s Encrypt SSL so clients log in via browser.
                    </p>
                  </div>
                  {status.webmail_url && (
                    <Badge className="text-[10px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                      Installed
                    </Badge>
                  )}
                </div>

                {status.webmail_url && (
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs font-mono text-emerald-300 flex items-center justify-between gap-2">
                    <span className="truncate">{status.webmail_url}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleCopy('webmail-url', status.webmail_url)}
                      className="h-6 text-[10px] shrink-0"
                    >
                      Copy URL
                    </Button>
                  </div>
                )}

                <div className="space-y-2.5">
                  <Input
                    placeholder={`webmail.${status.domain || 'yourdomain.com'}`}
                    value={webmailHost}
                    onChange={(e) => setWebmailHost(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                  <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                    <Switch checked={webmailSsl} onCheckedChange={setWebmailSsl} />
                    Auto-issue Let&apos;s Encrypt HTTPS certificate
                  </label>
                  <Button
                    size="sm"
                    disabled={installingWebmail}
                    onClick={handleInstallWebmail}
                    className="w-full h-8 text-xs gap-1.5"
                  >
                    {installingWebmail ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    {status.webmail_url ? 'Reconfigure Webmail' : 'Install SnappyMail Webmail'}
                  </Button>
                </div>
              </div>

              {/* SMTP Relay Fallback (Port 25 Bypass) */}
              <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Send className="h-4 w-4 text-amber-400" />
                      SMTP Relay Fallback (Port 25 Bypass)
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      If your VPS provider blocks outbound port 25, route Postfix through Resend, Brevo, AWS SES, or Mailgun over port 587.
                    </p>
                  </div>
                  {status.relay_host ? (
                    <Badge variant="outline" className="text-[10px] font-mono bg-amber-500/10 text-amber-400 border-amber-500/30">
                      Relay Active
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-[10px] font-mono">
                      Direct Port 25
                    </Badge>
                  )}
                </div>

                {status.relay_host && (
                  <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs font-mono text-amber-300 flex items-center justify-between gap-2">
                    <span className="truncate">Active: {status.relay_host}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={savingRelay}
                      onClick={() => handleSaveRelay(false)}
                      className="h-6 text-[10px] shrink-0"
                    >
                      Disable Relay
                    </Button>
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {(['resend', 'brevo', 'ses', 'mailgun', 'postmark'] as const).map((p) => (
                    <Button
                      key={p}
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => applyRelayPreset(p)}
                      className="h-6 px-2 text-[10px] uppercase font-mono"
                    >
                      {p}
                    </Button>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <Input
                    placeholder="smtp.resend.com"
                    value={relayHost}
                    onChange={(e) => setRelayHost(e.target.value)}
                    className="col-span-2 h-8 text-xs font-mono"
                  />
                  <Input
                    placeholder="587"
                    value={relayPort}
                    onChange={(e) => setRelayPort(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    placeholder="SMTP Username"
                    value={relayUser}
                    onChange={(e) => setRelayUser(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                  <Input
                    type="password"
                    placeholder="SMTP Password / API Key"
                    value={relayPass}
                    onChange={(e) => setRelayPass(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <Button
                  size="sm"
                  disabled={savingRelay}
                  onClick={() => handleSaveRelay(true)}
                  className="w-full h-8 text-xs gap-1.5"
                >
                  {savingRelay ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  Save SMTP Relay Configuration
                </Button>
              </div>

              {/* Multi-Domain Mail & Per-Domain OpenDKIM */}
              <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4">
                <div>
                  <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Globe className="h-4 w-4 text-indigo-400" />
                    Multi-Domain Mail Hosting ({status.domains.length || 1})
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Host multiple client domains on this VPS—each domain gets its own isolated 2048-bit OpenDKIM key.
                  </p>
                </div>

                {status.domains.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {status.domains.map((dom) => (
                      <Badge key={dom} variant="outline" className="text-[11px] font-mono bg-muted/50">
                        {dom}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <Input
                    placeholder="clientdomain.com"
                    value={newDomainInput}
                    onChange={(e) => setNewDomainInput(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                  <Button
                    size="sm"
                    disabled={addingDomain}
                    onClick={handleAddMailDomain}
                    className="h-8 text-xs shrink-0 gap-1"
                  >
                    {addingDomain ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                    Add Domain + DKIM
                  </Button>
                </div>

                {addedDomainResult && (
                  <div className="p-3 rounded-xl bg-black/50 border border-indigo-500/30 space-y-2 text-[11px]">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-indigo-300">
                        {addedDomainResult.domain} — 2048-bit DKIM Ready
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleCopy('new-dkim', addedDomainResult.dkim_public_record)}
                        className="h-6 text-[10px]"
                      >
                        Copy DKIM
                      </Button>
                    </div>
                    <p className="font-mono text-muted-foreground break-all">
                      {addedDomainResult.dkim_public_record}
                    </p>
                  </div>
                )}
              </div>

              {/* Fail2ban Mail Brute-Force Shield */}
              <div className="p-5 rounded-2xl border border-border bg-card/80 space-y-4 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Shield className="h-4 w-4 text-emerald-400" />
                        Fail2ban Mail Brute-Force Shield
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        Auto-bans IPs after 5 failed SMTP/IMAP login attempts for 1 hour across `postfix`, `postfix-sasl`, and `dovecot`.
                      </p>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        'text-[10px] font-mono',
                        status.fail2ban_mail_active
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                          : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                      )}
                    >
                      {status.fail2ban_mail_active ? 'Protected' : 'Not Active'}
                    </Badge>
                  </div>
                </div>

                <Button
                  size="sm"
                  variant={status.fail2ban_mail_active ? 'outline' : 'default'}
                  disabled={enablingFail2ban}
                  onClick={handleEnableFail2ban}
                  className="w-full h-8 text-xs gap-1.5"
                >
                  {enablingFail2ban ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                  {status.fail2ban_mail_active ? 'Re-Apply Fail2ban Mail Jails' : 'Enable Fail2ban Mail Shield'}
                </Button>
              </div>
            </div>
          )}

          {/* SUB-TAB 4: Queue & Delivery Logs */}
          {activeSubTab === 'logs' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Live Postfix Queue &amp; Recent Delivery Logs (`/var/log/mail.log`)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={flushingQueue}
                    onClick={handleFlushQueue}
                    className="h-8 text-xs gap-1.5"
                  >
                    {flushingQueue ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Flush Queue
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={loadingLogs}
                    onClick={handleLoadLogs}
                    className="h-8 text-xs gap-1.5"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', loadingLogs && 'animate-spin')} />
                    Refresh Logs
                  </Button>
                </div>
              </div>

              {loadingLogs && !logsAndQueue ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading mail queue &amp; logs...
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl border border-border bg-card/80 space-y-2">
                    <h5 className="text-xs font-semibold text-foreground">Postfix Mail Queue (`postqueue -p`)</h5>
                    <pre className="p-3 rounded-lg bg-black/70 border border-border text-[11px] font-mono text-amber-300 overflow-x-auto max-h-40">
                      {logsAndQueue?.queue_output || 'Mail queue is empty'}
                    </pre>
                  </div>
                  <div className="p-4 rounded-xl border border-border bg-card/80 space-y-2">
                    <h5 className="text-xs font-semibold text-foreground">Recent Mail Delivery Logs</h5>
                    <pre className="p-3 rounded-lg bg-black/70 border border-border text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-96">
                      {logsAndQueue?.mail_log || 'No recent mail logs found'}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Add Mailbox Modal */}
      <Dialog open={addMailboxOpen} onOpenChange={setAddMailboxOpen}>
        <DialogContent className="max-w-md bg-card border-border text-foreground">
          <DialogHeader>
            <DialogTitle className="text-base flex items-center gap-2">
              <Mail className="h-4 w-4 text-sky-400" />
              Create Virtual Mailbox
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Creates a SHA512-CRYPT authenticated mailbox on {status?.domain || 'your server'}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Email or Username</label>
              <Input
                placeholder={`info@${status?.domain || 'example.com'}`}
                value={newMailboxUser}
                onChange={(e) => setNewMailboxUser(e.target.value)}
                className="h-9 text-xs font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Password</label>
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  placeholder="Min 8 characters"
                  value={newMailboxPassword}
                  onChange={(e) => setNewMailboxPassword(e.target.value)}
                  className="h-9 text-xs font-mono"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-9 text-xs shrink-0"
                  onClick={() => {
                    const pw = generatePassword();
                    setNewMailboxPassword(pw);
                    navigator.clipboard.writeText(pw);
                    toast.success('Generated password & copied');
                  }}
                >
                  Generate
                </Button>
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setAddMailboxOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={creatingMailbox} onClick={handleCreateMailbox} className="gap-1.5">
              {creatingMailbox && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Mailbox
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
