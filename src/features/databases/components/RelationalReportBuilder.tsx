import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  GitMerge,
  KeyRound,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { executeDatabaseQuery } from '@/lib/tauri-client';
import type {
  DatabaseCredentials,
  DatabaseEngine,
  DatabaseErdEdge,
  DatabaseErdGraph,
  DatabaseQueryResult,
} from '@/types';
import { exportRowsToXlsx } from '../utils/excelExport';
import { toast } from 'sonner';

interface RelationalReportBuilderProps {
  serverId: string;
  engine: DatabaseEngine;
  database: string;
  credentials?: DatabaseCredentials;
  erd: DatabaseErdGraph | null;
  loadingErd: boolean;
  onLoadErd: () => void;
  onOpenSqlInTab: (title: string, sql: string) => void;
}

interface CustomJoinSpec {
  id: string;
  targetTable: string;
  joinType: 'LEFT' | 'INNER';
  rootCol: string;
  targetCol: string;
  returnCols: string[];
}

export const RelationalReportBuilder: React.FC<RelationalReportBuilderProps> = ({
  serverId,
  engine,
  database,
  credentials,
  erd,
  loadingErd,
  onLoadErd,
  onOpenSqlInTab,
}) => {
  const [rootTable, setRootTable] = useState<string>('');
  const [selectedChildEdges, setSelectedChildEdges] = useState<string[]>([]);
  const [selectedParentEdges, setSelectedParentEdges] = useState<string[]>([]);
  const [customJoins, setCustomJoins] = useState<CustomJoinSpec[]>([]);
  const [showAddJoin, setShowAddJoin] = useState<boolean>(false);
  const [draftJoinTable, setDraftJoinTable] = useState<string>('');
  const [draftJoinType, setDraftJoinType] = useState<'LEFT' | 'INNER'>('LEFT');
  const [draftRootCol, setDraftRootCol] = useState<string>('');
  const [draftTargetCol, setDraftTargetCol] = useState<string>('');
  const [draftReturnCols, setDraftReturnCols] = useState<string[]>([]);

  const [reportMode, setReportMode] = useState<'joined' | 'master_detail' | 'summary'>('joined');
  const [outputTab, setOutputTab] = useState<'table' | 'analytics'>('table');
  const [dateCol, setDateCol] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [limit, setLimit] = useState<number>(200);
  const [running, setRunning] = useState<boolean>(false);
  const [reportResult, setReportResult] = useState<DatabaseQueryResult | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [expandedMasterKeys, setExpandedMasterKeys] = useState<Record<string, boolean>>({});

  // Pivot / Analytics state
  const [groupByCol, setGroupByCol] = useState<string>('');
  const [dateBucket, setDateBucket] = useState<'none' | 'day' | 'month'>('none');
  const [metricCol, setMetricCol] = useState<string>('');
  const [aggFn, setAggFn] = useState<'SUM' | 'COUNT' | 'AVG' | 'MIN' | 'MAX'>('SUM');

  useEffect(() => {
    if (!erd && !loadingErd) {
      onLoadErd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, database]);

  useEffect(() => {
    if (erd && erd.tables.length > 0 && !rootTable) {
      const parentCounts = new Map<string, number>();
      for (const e of erd.edges) {
        parentCounts.set(e.to_table, (parentCounts.get(e.to_table) || 0) + 1);
      }
      const best = [...erd.tables].sort(
        (a, b) => (parentCounts.get(b.name) || 0) - (parentCounts.get(a.name) || 0)
      )[0];
      if (best) setRootTable(best.name);
    }
  }, [erd, rootTable]);

  // Child tables referencing rootTable (e.g., sales_items -> sales)
  const childEdges = useMemo(() => {
    if (!erd || !rootTable) return [];
    return erd.edges.filter((e) => e.to_table === rootTable);
  }, [erd, rootTable]);

  // Parent lookup tables referenced by rootTable (e.g., sales.customer_id -> customers)
  const parentEdges = useMemo(() => {
    if (!erd || !rootTable) return [];
    return erd.edges.filter((e) => e.from_table === rootTable);
  }, [erd, rootTable]);

  // Auto-suggest VLOOKUP / Name-Matched joins for tables without formal FKs
  const suggestedVlookups = useMemo(() => {
    if (!erd || !rootTable) return [];
    const rootObj = erd.tables.find((t) => t.name === rootTable);
    if (!rootObj) return [];
    const existingTargets = new Set([
      ...childEdges.map((e) => e.from_table),
      ...parentEdges.map((e) => e.to_table),
      ...customJoins.map((j) => j.targetTable),
    ]);

    const suggestions: { targetTable: string; rootCol: string; targetCol: string; returnCols: string[] }[] = [];
    for (const rc of rootObj.columns) {
      const lower = rc.name.toLowerCase();
      for (const tbl of erd.tables) {
        if (tbl.name === rootTable || existingTargets.has(tbl.name)) continue;
        const tblLow = tbl.name.toLowerCase();
        const singular = tblLow.endsWith('s') ? tblLow.slice(0, -1) : tblLow;
        const isIdMatch =
          lower === `${tblLow}_id` ||
          lower === `${singular}_id` ||
          lower === `${tblLow}id` ||
          lower === `${singular}id`;
        const exactNonGeneric =
          !['id', 'created_at', 'updated_at', 'deleted_at', 'status', 'name', 'type'].includes(lower) &&
          tbl.columns.some((tc) => tc.name.toLowerCase() === lower);

        if (isIdMatch) {
          const pk = tbl.columns.find((c) => c.is_primary_key || c.name.toLowerCase() === 'id');
          if (pk) {
            const ret = tbl.columns
              .filter((c) => c.name !== pk.name)
              .slice(0, 3)
              .map((c) => c.name);
            suggestions.push({ targetTable: tbl.name, rootCol: rc.name, targetCol: pk.name, returnCols: ret });
          }
        } else if (exactNonGeneric) {
          const matchCol = tbl.columns.find((tc) => tc.name.toLowerCase() === lower);
          if (matchCol) {
            const ret = tbl.columns
              .filter((c) => c.name !== matchCol.name)
              .slice(0, 3)
              .map((c) => c.name);
            suggestions.push({ targetTable: tbl.name, rootCol: rc.name, targetCol: matchCol.name, returnCols: ret });
          }
        }
      }
    }
    return suggestions.slice(0, 8);
  }, [erd, rootTable, childEdges, parentEdges, customJoins]);

  useEffect(() => {
    if (childEdges.length > 0) {
      setSelectedChildEdges([edgeKey(childEdges[0])]);
    } else {
      setSelectedChildEdges([]);
    }
    setSelectedParentEdges([]);
    setCustomJoins([]);
    const tbl = erd?.tables.find((t) => t.name === rootTable);
    const dCol = tbl?.columns.find(
      (c) => /date|created|time|at$/i.test(c.name) || /date|time/i.test(c.data_type)
    );
    setDateCol(dCol?.name || '');
    if (tbl && tbl.columns.length > 0) {
      setDraftRootCol(tbl.columns[0].name);
    }
    const otherTbl = erd?.tables.find((t) => t.name !== rootTable);
    if (otherTbl) {
      setDraftJoinTable(otherTbl.name);
      setDraftTargetCol(otherTbl.columns[0]?.name || '');
      setDraftReturnCols(otherTbl.columns.slice(0, 3).map((c) => c.name));
    }
  }, [rootTable, childEdges, erd]);

  function edgeKey(e: DatabaseErdEdge): string {
    return `${e.from_table}.${e.from_column}->${e.to_table}.${e.to_column}`;
  }

  const quoteIdent = (id: string) =>
    engine === 'mysql' || engine === 'clickhouse'
      ? `\`${id.replace(/`/g, '``')}\``
      : `"${id.replace(/"/g, '""')}"`;

  const generatedSql = useMemo(() => {
    if (!erd || !rootTable) return '';
    const rootTblObj = erd.tables.find((t) => t.name === rootTable);
    if (!rootTblObj) return '';

    const rootQual =
      engine === 'postgres' && rootTblObj.schema && rootTblObj.schema !== 'public'
        ? `${quoteIdent(rootTblObj.schema)}.${quoteIdent(rootTblObj.name)}`
        : quoteIdent(rootTblObj.name);

    const activeChildren = childEdges.filter((e) => selectedChildEdges.includes(edgeKey(e)));
    const activeParents = parentEdges.filter((e) => selectedParentEdges.includes(edgeKey(e)));

    const joins: string[] = [];
    const selectCols: string[] = [];
    const numericAggCols: string[] = [];

    if (reportMode === 'summary' && activeChildren.length > 0) {
      const rootCols = rootTblObj.columns.slice(0, 6).map((c) => `r.${quoteIdent(c.name)}`);
      selectCols.push(...rootCols);
    } else {
      selectCols.push(`r.*`);
    }

    activeParents.forEach((e, idx) => {
      const alias = `p${idx + 1}`;
      const pTbl = erd.tables.find((t) => t.name === e.to_table);
      const pQual =
        engine === 'postgres' && pTbl?.schema && pTbl.schema !== 'public'
          ? `${quoteIdent(pTbl.schema)}.${quoteIdent(e.to_table)}`
          : quoteIdent(e.to_table);
      joins.push(
        `LEFT JOIN ${pQual} ${alias} ON ${alias}.${quoteIdent(e.to_column)} = r.${quoteIdent(e.from_column)}`
      );
      const labelCol =
        pTbl?.columns.find((c) => /name|title|code|email|label/i.test(c.name)) ||
        pTbl?.columns[1] ||
        pTbl?.columns[0];
      if (labelCol && reportMode !== 'summary') {
        selectCols.push(
          `${alias}.${quoteIdent(labelCol.name)} AS ${quoteIdent(`${e.to_table}_${labelCol.name}`)}`
        );
      }
    });

    // Custom No-Code VLOOKUP / Unique-Key Joins
    customJoins.forEach((cj, idx) => {
      const alias = `v${idx + 1}`;
      const vTbl = erd.tables.find((t) => t.name === cj.targetTable);
      const vQual =
        engine === 'postgres' && vTbl?.schema && vTbl.schema !== 'public'
          ? `${quoteIdent(vTbl.schema)}.${quoteIdent(cj.targetTable)}`
          : quoteIdent(cj.targetTable);
      joins.push(
        `${cj.joinType} JOIN ${vQual} ${alias} ON ${alias}.${quoteIdent(cj.targetCol)} = r.${quoteIdent(cj.rootCol)}`
      );
      if (reportMode !== 'summary') {
        const ret = cj.returnCols.length > 0 ? cj.returnCols : (vTbl?.columns.slice(0, 3).map((c) => c.name) || []);
        for (const rc of ret) {
          selectCols.push(
            `${alias}.${quoteIdent(rc)} AS ${quoteIdent(`${cj.targetTable}__${rc}`)}`
          );
        }
      }
    });

    activeChildren.forEach((e, idx) => {
      const alias = `c${idx + 1}`;
      const cTbl = erd.tables.find((t) => t.name === e.from_table);
      const cQual =
        engine === 'postgres' && cTbl?.schema && cTbl.schema !== 'public'
          ? `${quoteIdent(cTbl.schema)}.${quoteIdent(e.from_table)}`
          : quoteIdent(e.from_table);
      joins.push(
        `LEFT JOIN ${cQual} ${alias} ON ${alias}.${quoteIdent(e.from_column)} = r.${quoteIdent(e.to_column)}`
      );

      if (reportMode === 'summary') {
        selectCols.push(`COUNT(${alias}.${quoteIdent(e.from_column)}) AS ${quoteIdent(`${e.from_table}_count`)}`);
        const numCols = (cTbl?.columns || []).filter(
          (c) =>
            !c.is_primary_key &&
            c.name !== e.from_column &&
            /int|numeric|decimal|float|double|real|money/i.test(c.data_type) &&
            /qty|quantity|amount|total|price|subtotal|tax|discount|cost|sum/i.test(c.name)
        );
        for (const nc of numCols.slice(0, 4)) {
          numericAggCols.push(
            `COALESCE(SUM(${alias}.${quoteIdent(nc.name)}), 0) AS ${quoteIdent(`total_${e.from_table}_${nc.name}`)}`
          );
        }
      } else {
        const childCols = (cTbl?.columns || [])
          .filter((c) => c.name !== e.from_column)
          .slice(0, 8);
        for (const cc of childCols) {
          selectCols.push(
            `${alias}.${quoteIdent(cc.name)} AS ${quoteIdent(`${e.from_table}__${cc.name}`)}`
          );
        }
      }
    });

    const whereParts: string[] = [];
    if (dateCol && dateFrom.trim()) {
      whereParts.push(`r.${quoteIdent(dateCol)} >= '${dateFrom.trim().replace(/'/g, "''")}'`);
    }
    if (dateCol && dateTo.trim()) {
      const bound = /^\d{4}-\d{2}-\d{2}$/.test(dateTo.trim())
        ? `${dateTo.trim()} 23:59:59`
        : dateTo.trim();
      whereParts.push(`r.${quoteIdent(dateCol)} <= '${bound.replace(/'/g, "''")}'`);
    }

    const allSelect = [...selectCols, ...numericAggCols];
    const whereSql = whereParts.length > 0 ? `\nWHERE ${whereParts.join(' AND ')}` : '';
    const groupSql =
      reportMode === 'summary' && activeChildren.length > 0
        ? `\nGROUP BY ${rootTblObj.columns
            .slice(0, 6)
            .map((c) => `r.${quoteIdent(c.name)}`)
            .join(', ')}`
        : '';

    return `SELECT ${allSelect.join(', ')}\nFROM ${rootQual} r${
      joins.length > 0 ? `\n${joins.join('\n')}` : ''
    }${whereSql}${groupSql}\nLIMIT ${Math.max(1, Math.min(1000, limit || 200))};`;
  }, [erd, rootTable, childEdges, parentEdges, selectedChildEdges, selectedParentEdges, customJoins, reportMode, dateCol, dateFrom, dateTo, limit, engine]);

  const runReport = async () => {
    if (!generatedSql) return;
    setRunning(true);
    setReportError(null);
    try {
      const res = await executeDatabaseQuery({
        serverId,
        engine,
        database,
        query: generatedSql,
        credentials,
        safeMode: true,
      });
      setReportResult(res);
      if (res.columns.length > 0) {
        setGroupByCol((prev) => (res.columns.includes(prev) ? prev : res.columns[0]));
        const numC = res.columns.find((c) =>
          res.rows.some((r) => typeof r[c] === 'number' || (typeof r[c] === 'string' && r[c] !== '' && !Number.isNaN(Number(r[c]))))
        );
        setMetricCol((prev) => (res.columns.includes(prev) ? prev : numC || res.columns[0]));
      }
      toast.success(`Report generated: ${res.row_count} rows (${res.execution_time_ms}ms)`);
    } catch (err: any) {
      setReportError(err?.message || String(err));
    } finally {
      setRunning(false);
    }
  };

  // Pivot / Group-By Analytics calculation
  const pivotAnalysis = useMemo(() => {
    if (!reportResult || reportResult.rows.length === 0 || !groupByCol) return null;
    const groups = new Map<string, { key: string; count: number; sum: number; min: number | null; max: number | null }>();

    let grandSum = 0;
    let grandNumCount = 0;
    for (const row of reportResult.rows) {
      let rawKey = row[groupByCol] === null || row[groupByCol] === undefined ? 'NULL' : String(row[groupByCol]);
      if (dateBucket === 'day' && rawKey.length >= 10) {
        rawKey = rawKey.slice(0, 10);
      } else if (dateBucket === 'month' && rawKey.length >= 7) {
        rawKey = rawKey.slice(0, 7);
      }

      const rawMetric = row[metricCol];
      const num = typeof rawMetric === 'number' ? rawMetric : Number(rawMetric);
      const validNum = rawMetric !== null && rawMetric !== undefined && String(rawMetric).trim() !== '' && !Number.isNaN(num);
      if (validNum) {
        grandSum += num;
        grandNumCount++;
      }

      if (!groups.has(rawKey)) {
        groups.set(rawKey, {
          key: rawKey,
          count: 0,
          sum: 0,
          min: validNum ? num : null,
          max: validNum ? num : null,
        });
      }
      const g = groups.get(rawKey)!;
      g.count++;
      if (validNum) {
        g.sum += num;
        if (g.min === null || num < g.min) g.min = num;
        if (g.max === null || num > g.max) g.max = num;
      }
    }

    const rows = Array.from(groups.values())
      .map((g) => {
        const avg = g.count > 0 ? g.sum / g.count : 0;
        const val =
          aggFn === 'COUNT'
            ? g.count
            : aggFn === 'AVG'
              ? avg
              : aggFn === 'MIN'
                ? g.min ?? 0
                : aggFn === 'MAX'
                  ? g.max ?? 0
                  : g.sum;
        return {
          group: g.key,
          count: g.count,
          sum: g.sum,
          avg: Number(avg.toFixed(2)),
          min: g.min ?? 0,
          max: g.max ?? 0,
          value: Number(val.toFixed(2)),
        };
      })
      .sort((a, b) => b.value - a.value);

    const maxVal = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
    return {
      rows,
      maxVal,
      totalGroups: rows.length,
      totalRows: reportResult.rows.length,
      grandSum,
      grandAvg: grandNumCount > 0 ? grandSum / grandNumCount : 0,
    };
  }, [reportResult, groupByCol, dateBucket, metricCol, aggFn]);

  const masterDetailGroups = useMemo(() => {
    if (!reportResult || !erd || !rootTable) return [];
    const rootTblObj = erd.tables.find((t) => t.name === rootTable);
    const pkCol = rootTblObj?.columns.find((c) => c.is_primary_key)?.name || reportResult.columns[0];
    const map = new Map<string, { master: Record<string, any>; children: Record<string, any>[] }>();
    const childCols = reportResult.columns.filter((c) => c.includes('__'));
    const masterCols = reportResult.columns.filter((c) => !c.includes('__'));

    for (const row of reportResult.rows) {
      const key = String(row[pkCol] ?? JSON.stringify(row));
      if (!map.has(key)) {
        const masterObj: Record<string, any> = {};
        masterCols.forEach((mc) => (masterObj[mc] = row[mc]));
        map.set(key, { master: masterObj, children: [] });
      }
      if (childCols.length > 0 && childCols.some((cc) => row[cc] !== null && row[cc] !== undefined)) {
        const childObj: Record<string, any> = {};
        childCols.forEach((cc) => (childObj[cc] = row[cc]));
        map.get(key)!.children.push(childObj);
      }
    }
    return Array.from(map.entries()).map(([key, val]) => ({ key, ...val, masterCols, childCols }));
  }, [reportResult, erd, rootTable]);

  if (loadingErd) {
    return (
      <div className="flex items-center justify-center py-16 text-xs text-muted-foreground gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
        Discovering tables and foreign-key constraints...
      </div>
    );
  }

  if (!erd || erd.tables.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-card/30 p-10 text-center space-y-3">
        <GitMerge className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
        <p className="text-sm font-medium text-foreground">Load schema &amp; foreign-key constraints to build reports</p>
        <Button size="sm" variant="outline" onClick={onLoadErd} className="gap-1.5 text-xs">
          <RefreshCw className="w-3.5 h-3.5" />
          Scan Constraints &amp; Tables
        </Button>
      </div>
    );
  }

  const rootTblObj = erd.tables.find((t) => t.name === rootTable);
  const draftTargetTblObj = erd.tables.find((t) => t.name === draftJoinTable);

  return (
    <div className="space-y-4">
      {/* Top Configuration Panel */}
      <div className="rounded-xl border border-border bg-card/60 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <GitMerge className="w-4 h-4 text-emerald-400" />
              No-Code Relational Report &amp; VLOOKUP Analytics Builder
            </h3>
            <p className="text-xs text-muted-foreground">
              Pick a parent table (e.g. <code className="text-sky-400">sales</code>), include FK child items or VLOOKUP tables, and analyze with Pivot / Group-By in clicks.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={onLoadErd} className="h-7 text-xs gap-1.5">
            <RefreshCw className="w-3 h-3" />
            Refresh Constraints
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="text-[11px] font-medium text-muted-foreground">Root / Parent Table</label>
            <select
              value={rootTable}
              onChange={(e) => setRootTable(e.target.value)}
              className="mt-1 w-full h-8 rounded-md border border-input bg-background px-2.5 text-xs font-mono text-foreground"
            >
              {erd.tables.map((t) => {
                const cCount = erd.edges.filter((e) => e.to_table === t.name).length;
                return (
                  <option key={`${t.schema}.${t.name}`} value={t.name}>
                    {t.name} {cCount > 0 ? `(${cCount} child FK)` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label className="text-[11px] font-medium text-muted-foreground">Report Layout</label>
            <div className="mt-1 grid grid-cols-3 gap-1 bg-muted/40 p-0.5 rounded-md border border-border">
              {[
                { id: 'joined', label: 'Flat Join' },
                { id: 'master_detail', label: 'Master/Detail' },
                { id: 'summary', label: 'Rollup Sum' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setReportMode(m.id as any)}
                  className={`py-1 rounded text-[11px] font-medium transition-colors ${
                    reportMode === m.id
                      ? 'bg-indigo-600 text-white'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <div>
              <label className="text-[11px] font-medium text-muted-foreground">Date Col</label>
              <select
                value={dateCol}
                onChange={(e) => setDateCol(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-input bg-background px-1.5 text-[11px] font-mono"
              >
                <option value="">None</option>
                {(rootTblObj?.columns || []).map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-muted-foreground">From</label>
              <Input
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                placeholder="YYYY-MM-DD"
                disabled={!dateCol}
                className="mt-1 h-8 text-[11px] font-mono bg-background"
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-muted-foreground">To</label>
              <Input
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                placeholder="YYYY-MM-DD"
                disabled={!dateCol}
                className="mt-1 h-8 text-[11px] font-mono bg-background"
              />
            </div>
          </div>
        </div>

        {/* Discovered FK Relationships */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="rounded-lg border border-border/70 bg-background/50 p-3 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5" />
              Child Tables Referencing `{rootTable}` ({childEdges.length})
            </p>
            {childEdges.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No foreign-key child tables point to `{rootTable}`.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {childEdges.map((e) => {
                  const k = edgeKey(e);
                  const active = selectedChildEdges.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        setSelectedChildEdges((prev) =>
                          active ? prev.filter((x) => x !== k) : [...prev, k]
                        )
                      }
                      className={`px-2 py-1 rounded border text-[11px] font-mono transition-colors ${
                        active
                          ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {active ? '✓ ' : '+ '}
                      {e.from_table} ({e.from_column} → {e.to_column})
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border/70 bg-background/50 p-3 space-y-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5" />
              FK Lookup Tables ({parentEdges.length})
            </p>
            {parentEdges.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No formal outgoing foreign keys from `{rootTable}`.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {parentEdges.map((e) => {
                  const k = edgeKey(e);
                  const active = selectedParentEdges.includes(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        setSelectedParentEdges((prev) =>
                          active ? prev.filter((x) => x !== k) : [...prev, k]
                        )
                      }
                      className={`px-2 py-1 rounded border text-[11px] font-mono transition-colors ${
                        active
                          ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {active ? '✓ ' : '+ '}
                      {e.to_table} ({e.from_column} → {e.to_column})
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* No-Code VLOOKUP / Custom Join Builder */}
        <div className="rounded-lg border border-border/70 bg-background/50 p-3 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-400 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              No-Code VLOOKUP / Unique-Key Joins ({customJoins.length})
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowAddJoin((v) => !v)}
              className="h-6 text-[11px] gap-1 px-2"
            >
              <Plus className="w-3 h-3" />
              Add VLOOKUP / Join
            </Button>
          </div>

          {suggestedVlookups.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-muted-foreground">Suggested matches:</span>
              {suggestedVlookups.map((s) => (
                <button
                  key={`${s.targetTable}-${s.rootCol}`}
                  type="button"
                  onClick={() =>
                    setCustomJoins((prev) => [
                      ...prev,
                      {
                        id: `cj-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                        targetTable: s.targetTable,
                        joinType: 'LEFT',
                        rootCol: s.rootCol,
                        targetCol: s.targetCol,
                        returnCols: s.returnCols,
                      },
                    ])
                  }
                  className="px-2 py-0.5 rounded border border-indigo-500/30 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 text-[10px] font-mono"
                >
                  + {s.targetTable} ({s.rootCol} = {s.targetCol})
                </button>
              ))}
            </div>
          )}

          {customJoins.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {customJoins.map((cj) => (
                <div
                  key={cj.id}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-indigo-500/50 bg-indigo-500/15 text-[11px] font-mono text-indigo-200"
                >
                  <span>
                    {cj.joinType} JOIN {cj.targetTable} ON {cj.rootCol} = {cj.targetCol}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCustomJoins((prev) => prev.filter((x) => x.id !== cj.id))}
                    className="text-rose-400 hover:text-rose-300"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {showAddJoin && (
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 pt-2 border-t border-border/50 items-end">
              <div>
                <label className="text-[10px] text-muted-foreground">Lookup Table</label>
                <select
                  value={draftJoinTable}
                  onChange={(e) => {
                    const tName = e.target.value;
                    setDraftJoinTable(tName);
                    const tObj = erd.tables.find((t) => t.name === tName);
                    setDraftTargetCol(tObj?.columns[0]?.name || '');
                    setDraftReturnCols(tObj?.columns.slice(0, 3).map((c) => c.name) || []);
                  }}
                  className="mt-1 w-full h-7 rounded border border-border bg-background px-1.5 text-[11px] font-mono"
                >
                  {erd.tables
                    .filter((t) => t.name !== rootTable)
                    .map((t) => (
                      <option key={t.name} value={t.name}>{t.name}</option>
                    ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground">My Column ({rootTable})</label>
                <select
                  value={draftRootCol}
                  onChange={(e) => setDraftRootCol(e.target.value)}
                  className="mt-1 w-full h-7 rounded border border-border bg-background px-1.5 text-[11px] font-mono"
                >
                  {(rootTblObj?.columns || []).map((c) => (
                    <option key={c.name} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground">Target Column</label>
                <select
                  value={draftTargetCol}
                  onChange={(e) => setDraftTargetCol(e.target.value)}
                  className="mt-1 w-full h-7 rounded border border-border bg-background px-1.5 text-[11px] font-mono"
                >
                  {(draftTargetTblObj?.columns || []).map((c) => (
                    <option key={c.name} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground">Join Type</label>
                <select
                  value={draftJoinType}
                  onChange={(e) => setDraftJoinType(e.target.value as 'LEFT' | 'INNER')}
                  className="mt-1 w-full h-7 rounded border border-border bg-background px-1.5 text-[11px] font-mono"
                >
                  <option value="LEFT">LEFT (VLOOKUP)</option>
                  <option value="INNER">INNER (Matching only)</option>
                </select>
              </div>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  if (!draftJoinTable || !draftRootCol || !draftTargetCol) return;
                  setCustomJoins((prev) => [
                    ...prev,
                    {
                      id: `cj-${Date.now()}`,
                      targetTable: draftJoinTable,
                      joinType: draftJoinType,
                      rootCol: draftRootCol,
                      targetCol: draftTargetCol,
                      returnCols: draftReturnCols,
                    },
                  ]);
                  setShowAddJoin(false);
                }}
                className="h-7 text-xs bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                Add Join
              </Button>
            </div>
          )}
        </div>

        {/* Generated SQL & Action Buttons */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-muted-foreground">Auto-Generated SQL</span>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-muted-foreground">Limit:</span>
                <Input
                  type="number"
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value) || 200)}
                  className="h-7 w-20 text-xs font-mono bg-background"
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenSqlInTab(`Report: ${rootTable}`, generatedSql)}
                className="h-7 text-xs"
              >
                Open in Query Tab
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={runReport}
                disabled={running || !generatedSql}
                className="h-7 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                Generate Report
              </Button>
            </div>
          </div>
          <pre className="rounded-lg bg-black/50 border border-border p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-28">
            {generatedSql}
          </pre>
        </div>
      </div>

      {reportError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 font-mono">
          {reportError}
        </div>
      )}

      {/* Report Results + Pivot Analytics */}
      {reportResult && (
        <div className="rounded-xl border border-border bg-card/50 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/20 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOutputTab('table')}
                className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 ${
                  outputTab === 'table' ? 'bg-indigo-600 text-white' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                Data ({reportResult.row_count})
              </button>
              <button
                type="button"
                onClick={() => setOutputTab('analytics')}
                className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 ${
                  outputTab === 'analytics' ? 'bg-emerald-600 text-white' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                Pivot &amp; Analytics
              </button>
              <Badge variant="outline" className="text-[10px] font-mono text-emerald-400">
                {reportResult.execution_time_ms} ms
              </Badge>
            </div>
            {reportResult.rows.length > 0 && (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (outputTab === 'analytics' && pivotAnalysis) {
                      exportRowsToXlsx(
                        `${database}_${rootTable}_pivot_${Date.now()}.xlsx`,
                        ['group', 'count', 'sum', 'avg', 'min', 'max'],
                        pivotAnalysis.rows,
                        `${rootTable}_pivot`
                      );
                    } else {
                      exportRowsToXlsx(
                        `${database}_${rootTable}_report_${Date.now()}.xlsx`,
                        reportResult.columns,
                        reportResult.rows,
                        rootTable
                      );
                    }
                    toast.success('Exported Excel (.xlsx)');
                  }}
                  className="h-7 text-xs gap-1 border-emerald-500/40 text-emerald-300"
                >
                  <FileSpreadsheet className="w-3 h-3" />
                  Excel (.xlsx)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const blob = new Blob([JSON.stringify(reportResult.rows, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${database}_${rootTable}_report.json`;
                    a.click();
                  }}
                  className="h-7 text-xs gap-1"
                >
                  <Download className="w-3 h-3" />
                  JSON
                </Button>
              </div>
            )}
          </div>

          {outputTab === 'analytics' && pivotAnalysis ? (
            <div className="p-4 space-y-4">
              {/* KPI Summary Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <span className="text-[11px] text-muted-foreground">Total Records</span>
                  <div className="text-lg font-bold font-mono text-foreground">{pivotAnalysis.totalRows.toLocaleString()}</div>
                </div>
                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <span className="text-[11px] text-muted-foreground">Unique Groups</span>
                  <div className="text-lg font-bold font-mono text-indigo-400">{pivotAnalysis.totalGroups.toLocaleString()}</div>
                </div>
                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <span className="text-[11px] text-muted-foreground">Grand Sum ({metricCol})</span>
                  <div className="text-lg font-bold font-mono text-emerald-400">{pivotAnalysis.grandSum.toLocaleString()}</div>
                </div>
                <div className="rounded-lg border border-border bg-background/60 p-3">
                  <span className="text-[11px] text-muted-foreground">Average ({metricCol})</span>
                  <div className="text-lg font-bold font-mono text-sky-400">{Number(pivotAnalysis.grandAvg.toFixed(2)).toLocaleString()}</div>
                </div>
              </div>

              {/* Pivot Controls */}
              <div className="flex flex-wrap items-center gap-3 text-xs bg-muted/20 p-2.5 rounded-lg border border-border">
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Group By:</span>
                  <select
                    value={groupByCol}
                    onChange={(e) => setGroupByCol(e.target.value)}
                    className="h-7 rounded border border-border bg-background px-2 font-mono text-xs"
                  >
                    {reportResult.columns.map((c) => (
                      <option key={c} value={c}>{c.replace(/__/g, '.')}</option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Date Bucket:</span>
                  <select
                    value={dateBucket}
                    onChange={(e) => setDateBucket(e.target.value as any)}
                    className="h-7 rounded border border-border bg-background px-2 font-mono text-xs"
                  >
                    <option value="none">Exact Value</option>
                    <option value="day">By Day (YYYY-MM-DD)</option>
                    <option value="month">By Month (YYYY-MM)</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Function:</span>
                  <select
                    value={aggFn}
                    onChange={(e) => setAggFn(e.target.value as any)}
                    className="h-7 rounded border border-border bg-background px-2 font-mono text-xs"
                  >
                    <option value="SUM">SUM</option>
                    <option value="COUNT">COUNT</option>
                    <option value="AVG">AVG</option>
                    <option value="MIN">MIN</option>
                    <option value="MAX">MAX</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground">Metric:</span>
                  <select
                    value={metricCol}
                    onChange={(e) => setMetricCol(e.target.value)}
                    className="h-7 rounded border border-border bg-background px-2 font-mono text-xs"
                  >
                    {reportResult.columns.map((c) => (
                      <option key={c} value={c}>{c.replace(/__/g, '.')}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Ranked Pivot Bars & Table */}
              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {pivotAnalysis.rows.slice(0, 40).map((r) => {
                  const pct = Math.min(100, Math.round((Math.abs(r.value) / pivotAnalysis.maxVal) * 100));
                  return (
                    <div key={r.group} className="grid grid-cols-12 items-center gap-2 text-xs font-mono">
                      <div className="col-span-4 truncate text-foreground" title={r.group}>
                        {r.group}
                      </div>
                      <div className="col-span-5 h-5 bg-muted/40 rounded overflow-hidden">
                        <div className="h-full bg-emerald-500/80 rounded" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="col-span-3 text-right text-foreground">
                        {r.value.toLocaleString()} <span className="text-[10px] text-muted-foreground">({r.count})</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : reportMode === 'master_detail' ? (
            <div className="divide-y divide-border/50 max-h-[420px] overflow-y-auto">
              {masterDetailGroups.map((grp) => {
                const open = expandedMasterKeys[grp.key] ?? true;
                return (
                  <div key={grp.key} className="p-3 space-y-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedMasterKeys((prev) => ({ ...prev, [grp.key]: !open }))
                      }
                      className="w-full flex items-center justify-between gap-2 text-left text-xs font-mono bg-muted/30 px-2.5 py-1.5 rounded-md hover:bg-muted/50"
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        {open ? <ChevronDown className="w-3.5 h-3.5 text-indigo-400" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        {grp.masterCols.slice(0, 6).map((mc) => (
                          <span key={mc} className="text-[11px]">
                            <span className="text-muted-foreground">{mc}:</span>{' '}
                            <span className="text-foreground font-semibold">{String(grp.master[mc] ?? 'NULL')}</span>
                          </span>
                        ))}
                      </div>
                      <Badge variant="outline" className="text-[10px] shrink-0">
                        {grp.children.length} item(s)
                      </Badge>
                    </button>
                    {open && grp.children.length > 0 && (
                      <div className="pl-6 overflow-x-auto">
                        <table className="w-full text-left text-[11px] font-mono border border-border/50 rounded">
                          <thead className="bg-muted/40 border-b border-border/50">
                            <tr>
                              {grp.childCols.map((cc) => (
                                <th key={cc} className="py-1 px-2 text-sky-400 font-semibold whitespace-nowrap">
                                  {cc.replace(/__/g, '.')}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/30">
                            {grp.children.map((cRow, ci) => (
                              <tr key={ci} className="hover:bg-muted/20">
                                {grp.childCols.map((cc) => (
                                  <td key={cc} className="py-1 px-2 whitespace-nowrap">
                                    {cRow[cc] === null || cRow[cc] === undefined ? 'NULL' : String(cRow[cc])}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="overflow-auto max-h-[420px]">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-card sticky top-0 z-10 border-b border-border">
                  <tr>
                    {reportResult.columns.map((c) => (
                      <th key={c} className="py-2 px-3 font-semibold text-foreground border-r border-border/50 whitespace-nowrap">
                        {c.replace(/__/g, '.')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 font-mono text-[11px]">
                  {reportResult.rows.map((r, ri) => (
                    <tr key={ri} className="hover:bg-muted/30">
                      {reportResult.columns.map((c) => (
                        <td key={c} className="py-1.5 px-3 border-r border-border/40 max-w-xs truncate whitespace-nowrap">
                          {r[c] === null || r[c] === undefined ? (
                            <span className="text-muted-foreground/40 italic">NULL</span>
                          ) : (
                            String(r[c])
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
