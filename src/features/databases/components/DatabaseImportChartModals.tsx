import React, { useMemo, useState } from 'react';
import { BarChart3, Loader2, Plus, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import type { DatabaseEngine, DatabaseQueryResult } from '@/types';
import { toast } from 'sonner';

interface InsertRowModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  engine: DatabaseEngine;
  tableName: string;
  tableSchema?: string;
  columns: string[];
  onExecuteSql: (sql: string) => Promise<void>;
}

export const InsertRowModal: React.FC<InsertRowModalProps> = ({
  open,
  onOpenChange,
  engine,
  tableName,
  tableSchema,
  columns,
  onExecuteSql,
}) => {
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const quoteIdent = (id: string) =>
    engine === 'mysql' || engine === 'clickhouse'
      ? `\`${id.replace(/`/g, '``')}\``
      : `"${id.replace(/"/g, '""')}"`;

  const tblIdent =
    engine === 'postgres' && tableSchema && tableSchema !== 'public'
      ? `${quoteIdent(tableSchema)}.${quoteIdent(tableName)}`
      : quoteIdent(tableName);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const filledCols = columns.filter((c) => (values[c] ?? '').trim() !== '');
    if (filledCols.length === 0) {
      toast.error('Enter at least one column value');
      return;
    }
    const colSql = filledCols.map(quoteIdent).join(', ');
    const valSql = filledCols
      .map((c) => {
        const raw = values[c].trim();
        if (raw.toUpperCase() === 'NULL') return 'NULL';
        if (raw.toUpperCase() === 'TRUE' || raw.toUpperCase() === 'FALSE') return raw.toUpperCase();
        if (/^-?\d+(\.\d+)?$/.test(raw)) return raw;
        return `'${raw.replace(/'/g, "''")}'`;
      })
      .join(', ');
    const sql = `INSERT INTO ${tblIdent} (${colSql}) VALUES (${valSql});`;
    setSubmitting(true);
    try {
      await onExecuteSql(sql);
      setValues({});
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg bg-card border-border text-foreground">
        <DialogHeader>
          <DialogTitle className="text-sm flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-400" />
            Insert Row into <span className="font-mono text-sky-400">{tableName}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Leave auto-generated columns (e.g. `id`, `created_at`) blank to use database defaults. Type `NULL` for explicit null.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-1">
          {columns.map((col) => (
            <div key={col} className="grid grid-cols-3 items-center gap-2">
              <label className="text-xs font-mono text-foreground truncate" title={col}>
                {col}
              </label>
              <Input
                value={values[col] ?? ''}
                onChange={(e) => setValues((prev) => ({ ...prev, [col]: e.target.value }))}
                placeholder="DEFAULT / leave blank"
                className="col-span-2 h-8 text-xs font-mono bg-background"
              />
            </div>
          ))}
          <DialogFooter className="pt-3">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting} className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
              {submitting && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
              Insert Row
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

interface ImportDataModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  engine: DatabaseEngine;
  tableName?: string;
  tableSchema?: string;
  onExecuteSql: (sql: string) => Promise<void>;
}

export const ImportDataModal: React.FC<ImportDataModalProps> = ({
  open,
  onOpenChange,
  engine,
  tableName,
  tableSchema,
  onExecuteSql,
}) => {
  const [format, setFormat] = useState<'csv' | 'json' | 'sql'>('csv');
  const [targetTable, setTargetTable] = useState(tableName || '');
  const [rawContent, setRawContent] = useState('');
  const [importing, setImporting] = useState(false);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.endsWith('.json')) setFormat('json');
    else if (file.name.endsWith('.sql')) setFormat('sql');
    else setFormat('csv');
    const reader = new FileReader();
    reader.onload = () => {
      setRawContent(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  const quoteIdent = (id: string) =>
    engine === 'mysql' || engine === 'clickhouse'
      ? `\`${id.replace(/`/g, '``')}\``
      : `"${id.replace(/"/g, '""')}"`;

  const buildImportSql = (): string => {
    const trimmed = rawContent.trim();
    if (!trimmed) throw new Error('Import content is empty');
    if (format === 'sql') return trimmed;

    const tbl = (targetTable || tableName || '').trim();
    if (!tbl) throw new Error('Target table name is required for CSV/JSON import');
    const tblIdent =
      engine === 'postgres' && tableSchema && tableSchema !== 'public'
        ? `${quoteIdent(tableSchema)}.${quoteIdent(tbl)}`
        : quoteIdent(tbl);

    let rows: Record<string, any>[] = [];
    if (format === 'json') {
      const parsed = JSON.parse(trimmed);
      rows = Array.isArray(parsed) ? parsed : [parsed];
    } else {
      const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() !== '');
      if (lines.length < 2) throw new Error('CSV must include header row and at least one data row');
      const headers = lines[0].split(',').map((h) => h.trim().replace(/^"|"$/g, ''));
      for (let i = 1; i < lines.length; i++) {
        const vals = lines[i].split(',').map((v) => v.trim().replace(/^"|"$/g, ''));
        const obj: Record<string, any> = {};
        headers.forEach((h, idx) => {
          obj[h] = vals[idx] ?? null;
        });
        rows.push(obj);
      }
    }

    if (rows.length === 0) throw new Error('No rows found to import');
    const cols = Object.keys(rows[0]);
    const colSql = cols.map(quoteIdent).join(', ');
    const stmts = rows.slice(0, 500).map((r) => {
      const vals = cols.map((c) => {
        const v = r[c];
        if (v === null || v === undefined || v === '') return 'NULL';
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `'${s.replace(/'/g, "''")}'`;
      });
      return `INSERT INTO ${tblIdent} (${colSql}) VALUES (${vals.join(', ')});`;
    });
    return stmts.join('\n');
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      const sql = buildImportSql();
      await onExecuteSql(sql);
      setRawContent('');
      onOpenChange(false);
    } catch (err: any) {
      toast.error('Import failed', { description: err?.message || String(err) });
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl bg-card border-border text-foreground">
        <DialogHeader>
          <DialogTitle className="text-sm flex items-center gap-2">
            <Upload className="w-4 h-4 text-sky-400" />
            Import CSV / JSON / SQL Data
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Upload a `.csv`, `.json`, or `.sql` file (or paste content) to insert rows into the selected database.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {(['csv', 'json', 'sql'] as const).map((fmt) => (
              <Button
                key={fmt}
                type="button"
                size="sm"
                variant={format === fmt ? 'default' : 'outline'}
                onClick={() => setFormat(fmt)}
                className="h-7 text-xs uppercase"
              >
                {fmt}
              </Button>
            ))}
            <label className="ml-auto cursor-pointer inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-border bg-background hover:bg-muted text-xs">
              <Upload className="w-3.5 h-3.5" />
              <span>Choose File</span>
              <input type="file" accept=".csv,.json,.sql,.txt" onChange={handleFilePick} className="hidden" />
            </label>
          </div>

          {format !== 'sql' && (
            <div>
              <label className="text-[11px] text-muted-foreground">Target Table Name</label>
              <Input
                value={targetTable}
                onChange={(e) => setTargetTable(e.target.value)}
                placeholder={tableName || 'e.g. users'}
                className="mt-1 h-8 text-xs font-mono bg-background"
              />
            </div>
          )}

          <textarea
            value={rawContent}
            onChange={(e) => setRawContent(e.target.value)}
            placeholder={
              format === 'csv'
                ? 'name,email\nAlice,alice@example.com'
                : format === 'json'
                  ? '[{"name": "Alice", "email": "alice@example.com"}]'
                  : 'INSERT INTO users (name) VALUES (\'Alice\');'
            }
            rows={8}
            className="w-full rounded-md border border-border bg-black/40 p-2.5 text-xs font-mono text-foreground focus:outline-none"
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={importing || !rawContent.trim()}
            onClick={handleImport}
            className="bg-sky-600 hover:bg-sky-500 text-white text-xs"
          >
            {importing && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
            Run Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

interface QuickResultChartProps {
  result: DatabaseQueryResult;
  rows: Record<string, any>[];
}

export const QuickResultChart: React.FC<QuickResultChartProps> = ({ result, rows }) => {
  const numericCols = useMemo(
    () =>
      result.columns.filter((c) =>
        rows.some((r) => typeof r[c] === 'number' || (typeof r[c] === 'string' && r[c] !== '' && !Number.isNaN(Number(r[c]))))
      ),
    [result.columns, rows]
  );
  const [labelCol, setLabelCol] = useState<string>(result.columns[0] || '');
  const [valueCol, setValueCol] = useState<string>(numericCols[0] || result.columns[1] || result.columns[0] || '');

  const chartRows = useMemo(() => {
    return rows.slice(0, 25).map((r) => ({
      label: String(r[labelCol] ?? 'NULL').slice(0, 24),
      value: Number(r[valueCol]) || 0,
    }));
  }, [rows, labelCol, valueCol]);

  const maxVal = Math.max(1, ...chartRows.map((d) => Math.abs(d.value)));

  if (numericCols.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-muted-foreground">
        No numeric columns found in this result set to plot a chart.
      </div>
    );
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="w-4 h-4 text-indigo-400" />
          <span className="font-semibold">Quick Chart</span>
          <Badge variant="outline" className="text-[10px]">Top 25 rows</Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Label:</span>
          <select
            value={labelCol}
            onChange={(e) => setLabelCol(e.target.value)}
            className="h-7 rounded border border-border bg-background px-2 text-xs font-mono"
          >
            {result.columns.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Value:</span>
          <select
            value={valueCol}
            onChange={(e) => setValueCol(e.target.value)}
            className="h-7 rounded border border-border bg-background px-2 text-xs font-mono"
          >
            {numericCols.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-2 max-h-[340px] overflow-y-auto pr-2">
        {chartRows.map((d, i) => {
          const pct = Math.min(100, Math.round((Math.abs(d.value) / maxVal) * 100));
          return (
            <div key={i} className="grid grid-cols-12 items-center gap-2 text-xs font-mono">
              <div className="col-span-4 truncate text-muted-foreground text-right pr-2" title={d.label}>
                {d.label}
              </div>
              <div className="col-span-6 h-5 bg-muted/40 rounded overflow-hidden">
                <div
                  className="h-full bg-indigo-500/80 rounded transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <div className="col-span-2 text-foreground text-right">{d.value.toLocaleString()}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
