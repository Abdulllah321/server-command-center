import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  FileSpreadsheet,
  GitMerge,
  KeyRound,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Table2,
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
  const [reportMode, setReportMode] = useState<'joined' | 'summary' | 'master_detail'>('joined');
  const [dateCol, setDateCol] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [limit, setLimit] = useState<number>(200);
  const [running, setRunning] = useState<boolean>(false);
  const [reportResult, setReportResult] = useState<DatabaseQueryResult | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [expandedMasterKeys, setExpandedMasterKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!erd && !loadingErd) {
      onLoadErd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, database]);

  useEffect(() => {
    if (erd && erd.tables.length > 0 && !rootTable) {
      // Prefer a table that has child FK references (like sales, orders, TransferRequest)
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

  // Auto-select first child edge when rootTable changes
  useEffect(() => {
    if (childEdges.length > 0) {
      setSelectedChildEdges([edgeKey(childEdges[0])]);
    } else {
      setSelectedChildEdges([]);
    }
    setSelectedParentEdges([]);
    const tbl = erd?.tables.find((t) => t.name === rootTable);
    const dCol = tbl?.columns.find((c) =>
      /date|created|time|at$/i.test(c.name) || /date|time/i.test(c.data_type)
    );
    setDateCol(dCol?.name || '');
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
        pTbl?.columns.find((c) => /name|title|code|email|label/i.test(c.name)) || pTbl?.columns[1] || pTbl?.columns[0];
      if (labelCol && reportMode !== 'summary') {
        selectCols.push(
          `${alias}.${quoteIdent(labelCol.name)} AS ${quoteIdent(`${e.to_table}_${labelCol.name}`)}`
        );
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
  }, [erd, rootTable, childEdges, parentEdges, selectedChildEdges, selectedParentEdges, reportMode, dateCol, dateFrom, dateTo, limit, engine]);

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
      toast.success(`Report generated: ${res.row_count} rows (${res.execution_time_ms}ms)`);
    } catch (err: any) {
      setReportError(err?.message || String(err));
    } finally {
      setRunning(false);
    }
  };

  // Group joined rows by root primary key for Master-Detail tree view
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

  return (
    <div className="space-y-4">
      {/* Top Configuration Panel */}
      <div className="rounded-xl border border-border bg-card/60 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
              <GitMerge className="w-4 h-4 text-emerald-400" />
              Relational Constraint Report Builder (Master + Child Items)
            </h3>
            <p className="text-xs text-muted-foreground">
              Pick a parent table (e.g. <code className="text-sky-400">sales</code>) and auto-join its child line-item tables (e.g. <code className="text-emerald-400">sales_items</code>) using discovered Foreign Key constraints.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={onLoadErd} className="h-7 text-xs gap-1.5">
            <RefreshCw className="w-3 h-3" />
            Refresh Constraints
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {/* Root Table */}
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

          {/* Report Mode */}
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

          {/* Date Range + Limit */}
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
              Lookup / Parent Tables Referenced by `{rootTable}` ({parentEdges.length})
            </p>
            {parentEdges.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No outgoing foreign keys from `{rootTable}`.</p>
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

        {/* Generated SQL & Action Buttons */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-muted-foreground">Auto-Generated Constraint Report SQL</span>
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
          <pre className="rounded-lg bg-black/50 border border-border p-2.5 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-32">
            {generatedSql}
          </pre>
        </div>
      </div>

      {reportError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 font-mono">
          {reportError}
        </div>
      )}

      {/* Report Results */}
      {reportResult && (
        <div className="rounded-xl border border-border bg-card/50 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-border bg-muted/20 text-xs">
            <div className="flex items-center gap-2">
              <Table2 className="w-3.5 h-3.5 text-indigo-400" />
              <span className="font-semibold">Report Output</span>
              <Badge variant="outline" className="text-[10px] font-mono text-emerald-400">
                {reportResult.execution_time_ms} ms
              </Badge>
              <Badge variant="outline" className="text-[10px] font-mono">
                {reportResult.row_count} rows
              </Badge>
            </div>
            {reportResult.rows.length > 0 && (
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    exportRowsToXlsx(
                      `${database}_${rootTable}_report_${Date.now()}.xlsx`,
                      reportResult.columns,
                      reportResult.rows,
                      rootTable
                    );
                    toast.success('Exported Excel (.xlsx) report');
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

          {reportMode === 'master_detail' ? (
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
