import React, { useEffect, useState } from 'react';
import { Copy, Key, Loader2, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { getRedisKeys, getRedisKeyValue } from '@/lib/tauri-client';
import type { DatabaseCredentials, RedisKeyEntry, RedisKeyValue } from '@/types';
import { toast } from 'sonner';

interface RedisKeyBrowserProps {
  serverId: string;
  database: string;
  credentials?: DatabaseCredentials;
}

export const RedisKeyBrowser: React.FC<RedisKeyBrowserProps> = ({
  serverId,
  database,
  credentials,
}) => {
  const [pattern, setPattern] = useState('*');
  const [keys, setKeys] = useState<RedisKeyEntry[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [selectedKey, setSelectedKey] = useState<RedisKeyValue | null>(null);
  const [loadingValue, setLoadingValue] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scanKeys = async () => {
    setLoadingKeys(true);
    setError(null);
    try {
      const res = await getRedisKeys(serverId, database, pattern || '*', 120, credentials);
      setKeys(res);
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setLoadingKeys(false);
    }
  };

  useEffect(() => {
    scanKeys();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, database]);

  const inspectKey = async (keyName: string) => {
    setLoadingValue(true);
    try {
      const res = await getRedisKeyValue(serverId, database, keyName, credentials);
      setSelectedKey(res);
    } catch (err: any) {
      toast.error('Failed to read Redis key', { description: err?.message || String(err) });
    } finally {
      setLoadingValue(false);
    }
  };

  const formattedValue = (() => {
    if (!selectedKey) return '';
    try {
      const parsed = JSON.parse(selectedKey.value);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return selectedKey.value;
    }
  })();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
          <Input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') scanKeys();
            }}
            placeholder="Key pattern (e.g. *, session:*, bull:*)"
            className="pl-8 h-8 text-xs font-mono bg-background"
          />
        </div>
        <Button size="sm" onClick={scanKeys} disabled={loadingKeys} className="h-8 text-xs gap-1.5">
          {loadingKeys ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Scan Keys
        </Button>
        <Badge variant="outline" className="text-[11px]">
          {keys.length} key(s)
        </Badge>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 font-mono">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Keys list */}
        <div className="lg:col-span-5 rounded-xl border border-border bg-card/50 max-h-[460px] overflow-y-auto divide-y divide-border/40">
          {keys.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-10">
              No keys matched pattern &ldquo;{pattern}&rdquo;.
            </p>
          ) : (
            keys.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => inspectKey(k.key)}
                className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-muted/30 transition-colors ${
                  selectedKey?.key === k.key ? 'bg-indigo-500/15' : ''
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Key className="w-3 h-3 text-rose-400 shrink-0" />
                  <span className="text-xs font-mono text-foreground truncate">{k.key}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Badge variant="outline" className="text-[9px] uppercase px-1.5 py-0">
                    {k.key_type}
                  </Badge>
                  <span className="text-[10px] font-mono text-muted-foreground">
                    {k.ttl_seconds < 0 ? '∞' : `${k.ttl_seconds}s`}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Value inspector */}
        <div className="lg:col-span-7 rounded-xl border border-border bg-card/50 p-4 min-h-[260px]">
          {loadingValue ? (
            <div className="flex items-center justify-center h-48 text-xs text-muted-foreground gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Fetching key value...
            </div>
          ) : !selectedKey ? (
            <div className="flex items-center justify-center h-48 text-xs text-muted-foreground">
              Select a Redis key on the left to inspect its value and TTL.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <div className="min-w-0">
                  <p className="text-xs font-mono font-semibold text-foreground truncate">{selectedKey.key}</p>
                  <p className="text-[11px] text-muted-foreground">
                    Type: <span className="text-foreground">{selectedKey.key_type}</span> · TTL:{' '}
                    <span className="text-foreground">
                      {selectedKey.ttl_seconds < 0 ? 'No expiry' : `${selectedKey.ttl_seconds} seconds`}
                    </span>
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(formattedValue);
                    toast.success('Copied value to clipboard');
                  }}
                  className="h-7 text-xs gap-1"
                >
                  <Copy className="w-3 h-3" />
                  Copy
                </Button>
              </div>
              <pre className="rounded-lg bg-black/50 border border-border p-3 text-xs font-mono text-emerald-300 max-h-[360px] overflow-auto whitespace-pre-wrap break-all">
                {formattedValue || '(empty)'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
