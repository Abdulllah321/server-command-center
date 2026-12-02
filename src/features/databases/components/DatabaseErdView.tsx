import React, { useMemo, useState } from 'react';
import { GitFork, KeyRound, Link2, Loader2, RefreshCw, Search, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import type { DatabaseErdGraph } from '@/types';

interface DatabaseErdViewProps {
  erd: DatabaseErdGraph | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onInspectTable: (tableName: string, schema?: string) => void;
}

export const DatabaseErdView: React.FC<DatabaseErdViewProps> = ({
  erd,
  loading,
  error,
  onRefresh,
  onInspectTable,
}) => {
  const [filter, setFilter] = useState('');
  const [selectedTable, setSelectedTable] = useState<string | null>(null);

  const filteredTables = useMemo(() => {
    if (!erd) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return erd.tables;
    return erd.tables.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q))
    );
  }, [erd, filter]);

  const relatedEdges = useMemo(() => {
    if (!erd || !selectedTable) return erd?.edges || [];
    return erd.edges.filter(
      (e) => e.from_table === selectedTable || e.to_table === selectedTable
    );
  }, [erd, selectedTable]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground gap-2 text-xs">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
        Building Entity-Relationship Diagram from schema metadata...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300 font-mono">
        {error}
      </div>
    );
  }

  if (!erd || erd.tables.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-card/30 p-10 text-center space-y-3">
        <GitFork className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
        <p className="text-sm font-medium text-foreground">No relational tables loaded for ERD</p>
        <Button size="sm" variant="outline" onClick={onRefresh} className="gap-1.5 text-xs">
          <RefreshCw className="w-3.5 h-3.5" />
          Load ER Diagram
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="relative w-64">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-2.5" />
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter tables or columns..."
              className="pl-8 h-8 text-xs bg-background"
            />
          </div>
          <Badge variant="outline" className="text-[11px]">
            {erd.tables.length} Tables
          </Badge>
          <Badge variant="outline" className="text-[11px] border-emerald-500/30 text-emerald-400">
            {erd.edges.length} Foreign Keys
          </Badge>
          {selectedTable && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelectedTable(null)}
              className="h-7 text-xs text-muted-foreground"
            >
              Clear focus ({selectedTable})
            </Button>
          )}
        </div>
        <Button size="sm" variant="outline" onClick={onRefresh} className="h-8 text-xs gap-1.5">
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh ERD
        </Button>
      </div>

      {/* Relationships summary bar */}
      {relatedEdges.length > 0 && (
        <div className="rounded-xl border border-border bg-card/50 p-3 space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
            <Link2 className="w-3.5 h-3.5 text-emerald-400" />
            {selectedTable ? `Relationships for ${selectedTable}` : 'Foreign Key Relationships'} ({relatedEdges.length})
          </p>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {relatedEdges.map((edge) => (
              <button
                key={`${edge.constraint_name}-${edge.from_table}-${edge.from_column}`}
                type="button"
                onClick={() => setSelectedTable(edge.from_table)}
                className="text-[11px] font-mono px-2 py-1 rounded-md border border-border bg-background/70 hover:border-emerald-500/40 text-foreground flex items-center gap-1"
              >
                <span className="text-sky-400">{edge.from_table}.{edge.from_column}</span>
                <span className="text-muted-foreground">→</span>
                <span className="text-emerald-400">{edge.to_table}.{edge.to_column}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Table Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {filteredTables.map((tbl) => {
          const isFocused = selectedTable === tbl.name;
          const isRelated =
            selectedTable !== null &&
            erd.edges.some(
              (e) =>
                (e.from_table === selectedTable && e.to_table === tbl.name) ||
                (e.to_table === selectedTable && e.from_table === tbl.name)
            );
          return (
            <div
              key={`${tbl.schema}.${tbl.name}`}
              className={`rounded-xl border bg-card/70 overflow-hidden transition-all ${
                isFocused
                  ? 'border-indigo-500 ring-1 ring-indigo-500/30'
                  : isRelated
                    ? 'border-emerald-500/50'
                    : 'border-border'
              }`}
            >
              <div
                className="flex items-center justify-between gap-2 px-3 py-2 bg-muted/40 border-b border-border cursor-pointer"
                onClick={() => setSelectedTable(isFocused ? null : tbl.name)}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Table2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="text-xs font-semibold font-mono text-foreground truncate">
                    {tbl.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onInspectTable(tbl.name, tbl.schema);
                  }}
                  className="text-[10px] text-indigo-400 hover:underline shrink-0"
                >
                  Inspect
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-border/30 px-3 py-1 font-mono text-[11px]">
                {tbl.columns.map((col) => (
                  <div key={col.name} className="py-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {col.is_primary_key ? (
                        <KeyRound className="w-3 h-3 text-amber-400 shrink-0" />
                      ) : (
                        <span className="w-3 shrink-0" />
                      )}
                      <span className="text-foreground truncate">{col.name}</span>
                    </div>
                    <span className="text-muted-foreground shrink-0">{col.data_type}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
