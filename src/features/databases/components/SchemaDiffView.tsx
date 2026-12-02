import React, { useState } from 'react';
import { ArrowRight, Copy, Diff, Loader2, Play, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { getDatabaseErd } from '@/lib/tauri-client';
import type { DatabaseCredentials, DatabaseEngine, DatabaseErdTable } from '@/types';
import { toast } from 'sonner';

interface SchemaDiffViewProps {
  serverId: string;
  engine: DatabaseEngine;
  currentDb: string;
  availableDbs: string[];
  credentials?: DatabaseCredentials;
  onOpenSqlInTab: (title: string, sql: string) => void;
}

interface TableDiff {
  tableName: string;
  status: 'missing_in_target' | 'extra_in_target' | 'modified';
  missingCols: string[];
  changedCols: { col: string; sourceType: string; targetType: string }[];
  migrationSql: string[];
}

export const SchemaDiffView: React.FC<SchemaDiffViewProps> = ({
  serverId,
  engine,
  currentDb,
  availableDbs,
  credentials,
  onOpenSqlInTab,
}) => {
  const [sourceDb, setSourceDb] = useState<string>(currentDb);
  const [targetDb, setTargetDb] = useState<string>(
    availableDbs.find((d) => d !== currentDb) || currentDb
  );
  const [comparing, setComparing] = useState<boolean>(false);
  const [diffs, setDiffs] = useState<TableDiff[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const quoteIdent = (id: string) =>
    engine === 'mysql' ? `\`${id.replace(/`/g, '``')}\`` : `"${id.replace(/"/g, '""')}"`;

  const runDiff = async () => {
    if (!sourceDb || !targetDb) {
      toast.error('Select both Source and Target databases');
      return;
    }
    setComparing(true);
    setError(null);
    try {
      const [srcErd, tgtErd] = await Promise.all([
        getDatabaseErd(serverId, engine, sourceDb, credentials),
        getDatabaseErd(serverId, engine, targetDb, credentials),
      ]);

      const srcMap = new Map<string, DatabaseErdTable>();
      srcErd.tables.forEach((t) => srcMap.set(t.name, t));
      const tgtMap = new Map<string, DatabaseErdTable>();
      tgtErd.tables.forEach((t) => tgtMap.set(t.name, t));

      const results: TableDiff[] = [];

      for (const [tName, sTbl] of srcMap.entries()) {
        const tTbl = tgtMap.get(tName);
        if (!tTbl) {
          const colDefs = sTbl.columns.map((c) => {
            let d = `  ${quoteIdent(c.name)} ${c.data_type}`;
            if (!c.nullable) d += ' NOT NULL';
            if (c.is_primary_key) d += ' PRIMARY KEY';
            return d;
          });
          results.push({
            tableName: tName,
            status: 'missing_in_target',
            missingCols: sTbl.columns.map((c) => c.name),
            changedCols: [],
            migrationSql: [`CREATE TABLE ${quoteIdent(tName)} (\n${colDefs.join(',\n')}\n);`],
          });
          continue;
        }

        const tColsMap = new Map(tTbl.columns.map((c) => [c.name, c]));
        const missingCols: string[] = [];
        const changedCols: { col: string; sourceType: string; targetType: string }[] = [];
        const sqls: string[] = [];

        for (const sc of sTbl.columns) {
          const tc = tColsMap.get(sc.name);
          if (!tc) {
            missingCols.push(sc.name);
            sqls.push(
              `ALTER TABLE ${quoteIdent(tName)} ADD COLUMN ${quoteIdent(sc.name)} ${sc.data_type}${
                sc.nullable ? '' : ' NOT NULL'
              };`
            );
          } else if (tc.data_type.toLowerCase() !== sc.data_type.toLowerCase()) {
            changedCols.push({ col: sc.name, sourceType: sc.data_type, targetType: tc.data_type });
            if (engine === 'postgres') {
              sqls.push(
                `ALTER TABLE ${quoteIdent(tName)} ALTER COLUMN ${quoteIdent(sc.name)} TYPE ${sc.data_type};`
              );
            } else if (engine === 'mysql') {
              sqls.push(
                `ALTER TABLE ${quoteIdent(tName)} MODIFY COLUMN ${quoteIdent(sc.name)} ${sc.data_type};`
              );
            }
          }
        }

        if (missingCols.length > 0 || changedCols.length > 0) {
          results.push({
            tableName: tName,
            status: 'modified',
            missingCols,
            changedCols,
            migrationSql: sqls,
          });
        }
      }

      for (const tName of tgtMap.keys()) {
        if (!srcMap.has(tName)) {
          results.push({
            tableName: tName,
            status: 'extra_in_target',
            missingCols: [],
            changedCols: [],
            migrationSql: [`-- Extra table in ${targetDb}: ${quoteIdent(tName)}`],
          });
        }
      }

      setDiffs(results);
      toast.success(`Schema comparison complete: ${results.length} difference(s)`);
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setComparing(false);
    }
  };

  const fullMigrationSql = (diffs || []).flatMap((d) => d.migrationSql).join('\n\n');

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Diff className="w-4 h-4 text-amber-400" />
              Schema Diff &amp; Migration Generator
            </h3>
            <p className="text-xs text-muted-foreground">
              Compare Source (e.g. Staging / Master) against Target (e.g. Production / Tenant) to detect missing tables/columns and generate migration SQL.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3 text-xs">
          <div className="min-w-[200px] flex-1">
            <label className="text-[11px] text-muted-foreground">Source Database (Reference)</label>
            <select
              value={sourceDb}
              onChange={(e) => setSourceDb(e.target.value)}
              className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs font-mono"
            >
              {availableDbs.map((db) => (
                <option key={`src-${db}`} value={db}>{db}</option>
              ))}
            </select>
          </div>

          <ArrowRight className="w-4 h-4 text-muted-foreground mb-2 hidden sm:block" />

          <div className="min-w-[200px] flex-1">
            <label className="text-[11px] text-muted-foreground">Target Database (To Update)</label>
            <select
              value={targetDb}
              onChange={(e) => setTargetDb(e.target.value)}
              className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs font-mono"
            >
              {availableDbs.map((db) => (
                <option key={`tgt-${db}`} value={db}>{db}</option>
              ))}
            </select>
          </div>

          <Button
            type="button"
            size="sm"
            onClick={runDiff}
            disabled={comparing}
            className="h-8 text-xs gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white"
          >
            {comparing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Compare Schemas
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 font-mono">
          {error}
        </div>
      )}

      {diffs !== null && (
        <div className="space-y-3">
          {diffs.length === 0 ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-center text-xs text-emerald-300">
              Schemas match! No missing tables or column differences between <strong>{sourceDb}</strong> and <strong>{targetDb}</strong>.
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-border bg-card/50 divide-y divide-border/50">
                {diffs.map((d) => (
                  <div key={d.tableName} className="p-3 space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-foreground">{d.tableName}</span>
                      <Badge
                        variant="outline"
                        className={
                          d.status === 'missing_in_target'
                            ? 'text-[10px] border-emerald-500/40 text-emerald-400'
                            : d.status === 'extra_in_target'
                              ? 'text-[10px] border-sky-500/40 text-sky-400'
                              : 'text-[10px] border-amber-500/40 text-amber-400'
                        }
                      >
                        {d.status === 'missing_in_target'
                          ? 'Missing in Target'
                          : d.status === 'extra_in_target'
                            ? 'Only in Target'
                            : 'Modified Columns'}
                      </Badge>
                    </div>
                    {d.missingCols.length > 0 && (
                      <p className="text-[11px] font-mono text-emerald-300">
                        <Plus className="w-3 h-3 inline mr-1" />
                        Missing columns: {d.missingCols.join(', ')}
                      </p>
                    )}
                    {d.changedCols.map((c) => (
                      <p key={c.col} className="text-[11px] font-mono text-amber-300">
                        Type diff `{c.col}`: {c.targetType} → {c.sourceType}
                      </p>
                    ))}
                  </div>
                ))}
              </div>

              {fullMigrationSql && (
                <div className="rounded-xl border border-border bg-card/60 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Generated Migration SQL</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          navigator.clipboard.writeText(fullMigrationSql);
                          toast.success('Copied migration SQL');
                        }}
                        className="h-7 text-xs gap-1"
                      >
                        <Copy className="w-3 h-3" />
                        Copy SQL
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onOpenSqlInTab(`Migrate: ${targetDb}`, fullMigrationSql)}
                        className="h-7 text-xs gap-1 bg-emerald-600 hover:bg-emerald-500 text-white"
                      >
                        <Play className="w-3 h-3" />
                        Open in Query Tab
                      </Button>
                    </div>
                  </div>
                  <pre className="rounded-lg bg-black/50 border border-border p-3 text-[11px] font-mono text-amber-200 max-h-56 overflow-auto whitespace-pre-wrap">
                    {fullMigrationSql}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
