import React from 'react';
import { ShieldCheck, KeyRound, FolderTree } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

export interface CloudConfigFormState {
  provider: 'dropbox' | 's3';
  // Dropbox
  dropboxAuthMode: 'oauth_refresh' | 'access_token';
  dropboxAppKey: string;
  dropboxAppSecret: string;
  dropboxRefreshToken: string;
  dropboxToken: string;
  dropboxPrefix: string;
  hasSavedRefreshToken?: boolean;
  hasSavedAppSecret?: boolean;
  hasSavedAccessToken?: boolean;
  // S3
  s3Bucket: string;
  s3Region: string;
  s3Endpoint: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3Prefix: string;
  hasSavedS3SecretKey?: boolean;
}

export const DEFAULT_CLOUD_CONFIG_FORM: CloudConfigFormState = {
  provider: 'dropbox',
  dropboxAuthMode: 'oauth_refresh',
  dropboxAppKey: '',
  dropboxAppSecret: '',
  dropboxRefreshToken: '',
  dropboxToken: '',
  dropboxPrefix: '/backups',
  s3Bucket: '',
  s3Region: 'us-east-1',
  s3Endpoint: '',
  s3AccessKey: '',
  s3SecretKey: '',
  s3Prefix: 'backups',
};

export function parseCloudConfigIntoForm(
  provider: 'dropbox' | 's3',
  configJson: string
): CloudConfigFormState {
  const base: CloudConfigFormState = { ...DEFAULT_CLOUD_CONFIG_FORM, provider };
  try {
    const raw = JSON.parse(configJson || '{}');
    if (provider === 'dropbox') {
      const useRefresh =
        raw.auth_mode === 'oauth_refresh' ||
        Boolean(raw.has_refresh_token) ||
        Boolean(raw.refresh_token) ||
        (!raw.has_access_token && !raw.access_token);
      return {
        ...base,
        provider: 'dropbox',
        dropboxAuthMode: useRefresh ? 'oauth_refresh' : 'access_token',
        dropboxAppKey: raw.app_key || raw.client_id || '',
        dropboxAppSecret: '',
        dropboxRefreshToken: '',
        dropboxToken: '',
        dropboxPrefix: raw.prefix || raw.path || '/backups',
        hasSavedRefreshToken: Boolean(raw.has_refresh_token || raw.refresh_token),
        hasSavedAppSecret: Boolean(raw.has_app_secret || raw.app_secret),
        hasSavedAccessToken: Boolean(raw.has_access_token || raw.access_token),
      };
    }
    return {
      ...base,
      provider: 's3',
      s3Bucket: raw.bucket || '',
      s3Region: raw.region || 'us-east-1',
      s3Endpoint: raw.endpoint || '',
      s3AccessKey: raw.access_key_id || raw.access_key || '',
      s3SecretKey: '',
      s3Prefix: raw.prefix || '',
      hasSavedS3SecretKey: Boolean(raw.has_secret_key || raw.secret_key || raw.secret_access_key),
    };
  } catch {
    return base;
  }
}

export function buildCloudConfigPayload(form: CloudConfigFormState): {
  error: string | null;
  configJson: string;
} {
  if (form.provider === 'dropbox') {
    if (form.dropboxAuthMode === 'oauth_refresh') {
      const appKey = form.dropboxAppKey.trim();
      const refresh = form.dropboxRefreshToken.trim();
      if (!appKey) {
        return { error: 'Dropbox App Key (Client ID) is required', configJson: '{}' };
      }
      if (!refresh && !form.hasSavedRefreshToken) {
        return { error: 'Dropbox OAuth2 Refresh Token is required', configJson: '{}' };
      }
      return {
        error: null,
        configJson: JSON.stringify({
          auth_mode: 'oauth_refresh',
          app_key: appKey,
          app_secret: form.dropboxAppSecret.trim(),
          refresh_token: refresh,
          prefix: form.dropboxPrefix.trim() || '/backups',
        }),
      };
    }

    const token = form.dropboxToken.trim();
    if (!token && !form.hasSavedAccessToken) {
      return { error: 'Dropbox Access Token is required', configJson: '{}' };
    }
    return {
      error: null,
      configJson: JSON.stringify({
        auth_mode: 'access_token',
        access_token: token,
        prefix: form.dropboxPrefix.trim() || '/backups',
      }),
    };
  }

  const bucket = form.s3Bucket.trim();
  const akey = form.s3AccessKey.trim();
  const skey = form.s3SecretKey.trim();
  if (!bucket || !akey) {
    return { error: 'S3 Bucket and Access Key ID are required', configJson: '{}' };
  }
  if (!skey && !form.hasSavedS3SecretKey) {
    return { error: 'S3 Secret Access Key is required', configJson: '{}' };
  }
  return {
    error: null,
    configJson: JSON.stringify({
      bucket,
      region: form.s3Region.trim() || 'us-east-1',
      endpoint: form.s3Endpoint.trim() || undefined,
      access_key_id: akey,
      access_key: akey,
      secret_access_key: skey,
      secret_key: skey,
      prefix: form.s3Prefix.trim() || undefined,
    }),
  };
}

interface CloudConfigFieldsProps {
  value: CloudConfigFormState;
  onChange: (next: CloudConfigFormState) => void;
}

export const CloudConfigFields: React.FC<CloudConfigFieldsProps> = ({ value, onChange }) => {
  const update = (patch: Partial<CloudConfigFormState>) => onChange({ ...value, ...patch });

  if (value.provider === 's3') {
    return (
      <div className="space-y-3 p-3.5 rounded-lg border border-border bg-secondary/15">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium text-foreground">Bucket Name *</label>
            <Input
              placeholder="my-prod-backups"
              value={value.s3Bucket}
              onChange={(e) => update({ s3Bucket: e.target.value })}
              className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-foreground">Region</label>
            <Input
              placeholder="us-east-1"
              value={value.s3Region}
              onChange={(e) => update({ s3Region: e.target.value })}
              className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
            />
          </div>
        </div>
        <div>
          <label className="text-xs font-medium text-foreground">Custom Endpoint (Optional: Cloudflare R2 / MinIO / DO Spaces)</label>
          <Input
            placeholder="https://nyc3.digitaloceanspaces.com"
            value={value.s3Endpoint}
            onChange={(e) => update({ s3Endpoint: e.target.value })}
            className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium text-foreground">Access Key ID *</label>
            <Input
              placeholder="AKIA..."
              value={value.s3AccessKey}
              onChange={(e) => update({ s3AccessKey: e.target.value })}
              className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
            />
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground">Secret Access Key *</label>
              {value.hasSavedS3SecretKey && (
                <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-emerald-500/40 text-emerald-400">
                  Saved in Keychain
                </Badge>
              )}
            </div>
            <Input
              type="password"
              placeholder={value.hasSavedS3SecretKey ? 'Leave blank to keep saved secret' : '••••••••••••'}
              value={value.s3SecretKey}
              onChange={(e) => update({ s3SecretKey: e.target.value })}
              className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
            />
          </div>
        </div>
        <div>
          <label className="text-xs font-medium text-foreground">Folder Prefix</label>
          <Input
            placeholder="backups"
            value={value.s3Prefix}
            onChange={(e) => update({ s3Prefix: e.target.value })}
            className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 p-3.5 rounded-lg border border-border bg-secondary/15">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
          <KeyRound className="w-3.5 h-3.5 text-sky-400" />
          Authentication Method
        </span>
        <div className="inline-flex rounded-md border border-border bg-background p-0.5">
          <button
            type="button"
            onClick={() => update({ dropboxAuthMode: 'oauth_refresh' })}
            className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors ${
              value.dropboxAuthMode === 'oauth_refresh'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            OAuth2 Refresh Token (Long-Lived)
          </button>
          <button
            type="button"
            onClick={() => update({ dropboxAuthMode: 'access_token' })}
            className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors ${
              value.dropboxAuthMode === 'access_token'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Direct Access Token (4h)
          </button>
        </div>
      </div>

      {value.dropboxAuthMode === 'oauth_refresh' ? (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-200/90">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Matches <span className="font-mono font-semibold">back-up-cron</span> OAuth2 flow: cron automatically
              exchanges your <span className="font-mono">refresh_token</span> with Dropbox before every backup upload.
              Secrets are encrypted in OS Keychain.
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-foreground">App Key (Client ID) *</label>
              <Input
                placeholder="e.g. a1b2c3d4e5f6g7h"
                value={value.dropboxAppKey}
                onChange={(e) => update({ dropboxAppKey: e.target.value })}
                className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-foreground">App Secret (Client Secret)</label>
                {value.hasSavedAppSecret && (
                  <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-emerald-500/40 text-emerald-400">
                    Saved
                  </Badge>
                )}
              </div>
              <Input
                type="password"
                placeholder={value.hasSavedAppSecret ? 'Leave blank to keep saved secret' : 'Optional for PKCE / required for confidential app'}
                value={value.dropboxAppSecret}
                onChange={(e) => update({ dropboxAppSecret: e.target.value })}
                className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-foreground">OAuth2 Refresh Token *</label>
              {value.hasSavedRefreshToken && (
                <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-emerald-500/40 text-emerald-400">
                  Saved in Keychain
                </Badge>
              )}
            </div>
            <Input
              type="password"
              placeholder={value.hasSavedRefreshToken ? 'Leave blank to keep saved refresh token' : 'Long-lived Dropbox offline refresh token'}
              value={value.dropboxRefreshToken}
              onChange={(e) => update({ dropboxRefreshToken: e.target.value })}
              className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
            />
          </div>
        </div>
      ) : (
        <div>
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-foreground">Dropbox OAuth2 Access Token *</label>
            {value.hasSavedAccessToken && (
              <Badge variant="outline" className="text-[9px] px-1.5 py-0 border-emerald-500/40 text-emerald-400">
                Saved in Keychain
              </Badge>
            )}
          </div>
          <Input
            type="password"
            placeholder={value.hasSavedAccessToken ? 'Leave blank to keep saved token' : 'sl.u.AE... (Note: Dropbox access tokens expire after 4h)'}
            value={value.dropboxToken}
            onChange={(e) => update({ dropboxToken: e.target.value })}
            className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
          />
        </div>
      )}

      <div>
        <label className="text-xs font-medium text-foreground flex items-center gap-1.5">
          <FolderTree className="w-3.5 h-3.5 text-muted-foreground" />
          Dropbox Root Folder Path
        </label>
        <Input
          placeholder="/backups"
          value={value.dropboxPrefix}
          onChange={(e) => update({ dropboxPrefix: e.target.value })}
          className="mt-1 h-8 text-xs font-mono bg-background border-input text-foreground"
        />
        <p className="text-[10px] text-muted-foreground mt-1">
          Backups upload to <span className="font-mono text-foreground">{(value.dropboxPrefix.trim() || '/backups').replace(/\/+$/, '')}/&lt;ServerName&gt;/&lt;YYYY-MM-DD_hh-mmAM&gt;/</span>
        </p>
      </div>
    </div>
  );
};
