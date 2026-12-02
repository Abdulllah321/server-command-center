import React from 'react';
import { FolderTree, FileCode2, Sparkles } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  CLOUD_PATH_PRESETS,
  CLOUD_PATH_TOKENS,
  previewCloudPathSegments,
} from '../constants';

interface CloudPathFormatterProps {
  template: string;
  onTemplateChange: (next: string) => void;
  dumpFormat: 'sql' | 'sql.gz';
  onDumpFormatChange: (next: 'sql' | 'sql.gz') => void;
  cloudRootPrefix?: string;
  sampleServerName?: string;
  sampleEnv?: string;
  samplePolicyName?: string;
  sampleDbNames?: string[];
  disabled?: boolean;
}

export const CloudPathFormatter: React.FC<CloudPathFormatterProps> = ({
  template,
  onTemplateChange,
  dumpFormat,
  onDumpFormatChange,
  cloudRootPrefix = '/backups',
  sampleServerName = 'Dashi',
  sampleEnv = 'production',
  samplePolicyName = 'tenants-backup',
  sampleDbNames = ['master_db', 'tenant_1', 'tenant_2'],
  disabled = false,
}) => {
  const matchedPreset = CLOUD_PATH_PRESETS.find((p) => p.template === template.trim());
  const segments = previewCloudPathSegments(
    template,
    cloudRootPrefix,
    sampleServerName,
    sampleEnv,
    samplePolicyName
  );
  const ext = dumpFormat === 'sql.gz' ? 'sql.gz' : 'sql';
  const cleanDbs = sampleDbNames
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
  const previewFiles = cleanDbs.length > 0 ? cleanDbs : ['master_db', 'tenant_1', 'tenant_2'];

  const appendToken = (token: string) => {
    if (disabled) return;
    const base = template.trim();
    if (!base) {
      onTemplateChange(token);
    } else if (base.endsWith('/')) {
      onTemplateChange(`${base}${token}`);
    } else {
      onTemplateChange(`${base}/${token}`);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-background/50 p-3.5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderTree className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold text-foreground">
            Cloud Folder Formatter &amp; File Format
          </span>
        </div>

        <div className="inline-flex rounded-md border border-border bg-background p-0.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => onDumpFormatChange('sql')}
            className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors flex items-center gap-1 ${
              dumpFormat === 'sql'
                ? 'bg-sky-600 text-white font-semibold'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <FileCode2 className="w-3 h-3" />
            Plain .sql
          </button>
          <button
            type="button"
            onClick={() => onDumpFormatChange('sql.gz')}
            className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors ${
              dumpFormat === 'sql.gz'
                ? 'bg-sky-600 text-white font-semibold'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Gzip .sql.gz
          </button>
        </div>
      </div>

      {/* Popular Path Presets */}
      <div className="space-y-1.5">
        <label className="text-[11px] font-medium text-muted-foreground flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-amber-400" />
          Popular Cloud Path Presets
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {CLOUD_PATH_PRESETS.map((preset) => {
            const active = matchedPreset?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                onClick={() => onTemplateChange(preset.template)}
                className={`text-left px-2.5 py-1.5 rounded-lg border text-[11px] transition-colors ${
                  active
                    ? 'border-sky-500/60 bg-sky-500/10 text-foreground'
                    : 'border-border/70 bg-background/60 text-muted-foreground hover:text-foreground hover:border-border'
                } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-medium text-foreground truncate">{preset.label}</span>
                  <code className="text-[9px] text-sky-400 shrink-0">{preset.template}</code>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Template Input + Clickable Tokens */}
      <div className="space-y-1.5">
        <label className="text-[11px] font-medium text-foreground">Custom Path Template</label>
        <Input
          value={template}
          onChange={(e) => onTemplateChange(e.target.value)}
          disabled={disabled}
          placeholder="{root}/{server}/{datetime}"
          className="h-8 text-xs font-mono bg-background"
        />
        <div className="flex items-center gap-1 flex-wrap pt-0.5">
          <span className="text-[10px] text-muted-foreground mr-1">Insert token:</span>
          {CLOUD_PATH_TOKENS.map((t) => (
            <button
              key={t.token}
              type="button"
              disabled={disabled}
              onClick={() => appendToken(t.token)}
              title={t.label}
              className="px-1.5 py-0.5 rounded border border-border bg-muted/40 hover:bg-muted text-[10px] font-mono text-sky-400 transition-colors"
            >
              {t.token}
            </button>
          ))}
        </div>
      </div>

      {/* Live Dropbox Tree Preview */}
      <div className="rounded-lg border border-border/80 bg-zinc-950/80 p-3 font-mono text-[11px] text-zinc-300 space-y-0.5 overflow-x-auto">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10px] uppercase tracking-wider text-zinc-500">
            Live Cloud Folder Preview
          </span>
          <Badge variant="outline" className="text-[9px] border-zinc-700 text-zinc-400">
            .{ext}
          </Badge>
        </div>
        <div className="text-zinc-400">Dropbox Root/</div>
        {segments.map((seg, idx) => (
          <div key={`${seg}-${idx}`} style={{ paddingLeft: `${(idx + 1) * 14}px` }} className="text-sky-300">
            └── {seg}/
          </div>
        ))}
        {previewFiles.map((db, idx) => (
          <div
            key={`${db}-${idx}`}
            style={{ paddingLeft: `${(segments.length + 1) * 14}px` }}
            className="text-emerald-300"
          >
            {idx === previewFiles.length - 1 ? '└──' : '├──'} {db}.{ext}
          </div>
        ))}
      </div>
    </div>
  );
};
