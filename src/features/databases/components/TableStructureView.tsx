import React, { useState } from 'react';
import { Copy, KeyRound, Link2, ListTree, Code2, Table2, Loader2, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import type { DatabaseTableStructure } from '@/types';
import { toast } from 'sonner';

interface TableStructureViewProps {
  structure: DatabaseTableStructure | null;
  loading: boolean;
  error: string | null;
  onBrowseTable: (tableName: string, schema?: string) => void;
  onInspectTable: (tableName: string, schema?: string) => void;
}

export const TableStructureView: React.FC<TableStructureViewProps> = ({
  structure,
  loading,
  error,
  onBrowseTable,
  onInspectTable,
}) => {
  const [subTab, setSubTab] = useState<'columns' | 'indexes' | 'fks' | 'ddl'>('columns');

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground gap-2 text-xs">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
        Loading table structure, indexes, foreign keys, and DDL...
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

  if (!structure) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-card/30 p-10 text-center space-y-2">
        <ListTree className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
        <p className="text-sm font-medium text-foreground">Select a table from the Schema Explorer</p>
        <p className="text-xs text-muted-foreground">
          Inspect columns, data types, primary keys, indexes, foreign key relationships, and generated DDL.
        </p>
      </div>
    );
  }

  const copyDdl = () => {
    if (!structure.ddl) return;
    navigator.clipboard.writeText(structure.ddl);
    toast.success('Copied DDL to clipboard');
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/60 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Table2 className="w-4 h-4 text-indigo-400" />
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold font-mono text-foreground">
                {structure.schema ? `${structure.schema}.` : ''}
                {structure.table_name}
              </span>
              <Badge variant="outline" className="text-[10px] uppercase">
                {structure.engine}
              </Badge>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {structure.columns.length} columns · {structure.indexes.length} indexes · {structure.foreign_keys.length} foreign keys
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => onBrowseTable(structure.table_name, structure.schema)}
            className="h-7 text-xs gap-1.5"
          >
            Browse Top 100
          </Button>
          {structure.ddl && (
            <Button size="sm" variant="outline" onClick={copyDdl} className="h-7 text-xs gap-1.5">
              <Copy className="w-3 h-3" />
              Copy DDL
            </Button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex items-center gap-1.5 border-b border-border pb-2">
        {[
          { id: 'columns', label: `Columns (${structure.columns.length})`, icon: ListTree },
          { id: 'indexes', label: `Indexes (${structure.indexes.length})`, icon: KeyRound },
          { id: 'fks', label: `Foreign Keys (${structure.foreign_keys.length})`, icon: Link2 },
          { id: 'ddl', label: 'DDL / SQL', icon: Code2 },
        ].map((item) => {
          const Icon = item.icon;
          const active = subTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSubTab(item.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/40'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Columns */}
      {subTab === 'columns' && (
        <div className="rounded-xl border border-border overflow-x-auto bg-card/40">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                <th className="py-2 px-3">#</th>
                <th className="py-2 px-3">Column</th>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3">Nullable</th>
                <th className="py-2 px-3">Default</th>
                <th className="py-2 px-3">Attributes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50 font-mono">
              {structure.columns.map((col, idx) => (
                <tr key={col.name} className="hover:bg-muted/20">
                  <td className="py-2 px-3 text-muted-foreground">{idx + 1}</td>
                  <td className="py-2 px-3 font-medium text-foreground flex items-center gap-1.5">
                    {col.is_primary_key && (
                      <KeyRound className="w-3 h-3 text-amber-400 shrink-0" aria-label="Primary Key" />
                    )}
                    <span>{col.name}</span>
                  </td>
                  <td className="py-2 px-3 text-sky-400">{col.data_type}</td>
                  <td className="py-2 px-3">
                    <span className={col.nullable ? 'text-muted-foreground' : 'text-emerald-400'}>
                      {col.nullable ? 'YES' : 'NOT NULL'}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-muted-foreground max-w-[240px] truncate">
                    {col.default_value ?? <span className="italic opacity-60">NULL</span>}
                  </td>
                  <td className="py-2 px-3">
                    <div className="flex items-center gap-1">
                      {col.is_primary_key && (
                        <Badge variant="outline" className="text-[9px] border-amber-500/40 text-amber-400 px-1.5 py-0">
                          PK
                        </Badge>
                      )}
                      {col.extra && (
                        <Badge variant="outline" className="text-[9px] px-1.5 py-0">
                          {col.extra}
                        </Badge>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Indexes */}
      {subTab === 'indexes' && (
        <div className="rounded-xl border border-border overflow-x-auto bg-card/40">
          {structure.indexes.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">No indexes found on this table.</p>
          ) : (
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 px-3">Index Name</th>
                  <th className="py-2 px-3">Columns</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">Flags</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 font-mono">
                {structure.indexes.map((ix) => (
                  <tr key={ix.name} className="hover:bg-muted/20">
                    <td className="py-2 px-3 font-medium text-foreground">{ix.name}</td>
                    <td className="py-2 px-3 text-sky-400">{ix.columns}</td>
                    <td className="py-2 px-3 text-muted-foreground">{ix.index_type || 'btree'}</td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-1">
                        {ix.is_primary && (
                          <Badge variant="outline" className="text-[9px] border-amber-500/40 text-amber-400">
                            PRIMARY
                          </Badge>
                        )}
                        {ix.is_unique && (
                          <Badge variant="outline" className="text-[9px] border-emerald-500/40 text-emerald-400">
                            UNIQUE
                          </Badge>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Foreign Keys */}
      {subTab === 'fks' && (
        <div className="rounded-xl border border-border overflow-x-auto bg-card/40">
          {structure.foreign_keys.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8">No foreign keys defined on this table.</p>
          ) : (
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 px-3">Constraint</th>
                  <th className="py-2 px-3">Column</th>
                  <th className="py-2 px-3">References</th>
                  <th className="py-2 px-3">On Update / Delete</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50 font-mono">
                {structure.foreign_keys.map((fk) => (
                  <tr key={`${fk.constraint_name}-${fk.column_name}`} className="hover:bg-muted/20">
                    <td className="py-2 px-3 text-foreground">{fk.constraint_name}</td>
                    <td className="py-2 px-3 text-sky-400">{fk.column_name}</td>
                    <td className="py-2 px-3">
                      <button
                        type="button"
                        onClick={() => onInspectTable(fk.referenced_table, fk.referenced_schema)}
                        className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                      >
                        <span>
                          {fk.referenced_schema ? `${fk.referenced_schema}.` : ''}
                          {fk.referenced_table}({fk.referenced_column})
                        </span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </td>
                    <td className="py-2 px-3 text-muted-foreground">
                      {fk.on_update} / {fk.on_delete}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* DDL */}
      {subTab === 'ddl' && (
        <div className="rounded-xl border border-border bg-black/50 p-4 overflow-x-auto">
          <pre className="text-xs font-mono text-emerald-300 whitespace-pre-wrap leading-relaxed">
            {structure.ddl || '-- DDL not available for this object'}
          </pre>
        </div>
      )}
    </div>
  );
};
