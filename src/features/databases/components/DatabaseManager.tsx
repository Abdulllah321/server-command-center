import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Database, 
  Play, 
  Terminal, 
  Activity, 
  TableProperties, 
  RotateCw, 
  ShieldCheck, 
  ShieldAlert, 
  Download, 
  Copy, 
  Search, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  Layers, 
  X, 
  History, 
  SlidersHorizontal,
  Eye,
  EyeOff,
  Zap,
  Trash2,
  AlertTriangle,
  Pencil,
  Check,
  GitFork,
  ListTree,
  Key,
  PanelLeft,
  ArrowUpDown,
  Plus,
  FileCode2,
  Sparkles,
  Filter,
  Columns3,
  Maximize2,
  Minimize2,
  Upload,
  BarChart3,
  Bookmark,
  BookmarkPlus,
  Gauge,
  GitMerge,
  Diff,
  Users,
  FileSpreadsheet
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { 
  executeDatabaseQuery, 
  getDatabaseConnections, 
  terminateDatabaseConnection, 
  getDatabaseSchemaTables,
  getTableStructure,
  getDatabaseErd,
  listServerDatabases,
  requestConfirmation,
} from '@/lib/tauri-client';
import type {
  DatabaseEngine,
  DatabaseQueryResult,
  DatabaseConnectionStats,
  DatabaseSchemaSummary,
  DatabaseTableInfo,
  DatabaseTableStructure,
  DatabaseErdGraph,
} from '@/types';
import { TableStructureView } from './TableStructureView';
import { DatabaseErdView } from './DatabaseErdView';
import { RedisKeyBrowser } from './RedisKeyBrowser';
import { DbGateLauncherModal } from './DbGateLauncherModal';
import { InsertRowModal, ImportDataModal, QuickResultChart } from './DatabaseImportChartModals';
import { RelationalReportBuilder } from './RelationalReportBuilder';
import { SchemaDiffView } from './SchemaDiffView';
import { DbUsersRolesView } from './DbUsersRolesView';
import { LiveToStagingSyncView } from './LiveToStagingSyncView';
import { exportRowsToXlsx } from '../utils/excelExport';
import { toast } from 'sonner';

interface DatabaseManagerProps {
  serverId: string;
  isOnline: boolean;
}

interface SavedQueryHistory {
  id: string;
  engine: DatabaseEngine;
  database: string;
  query: string;
  timestamp: number;
  durationMs: number;
  rowCount: number;
}

interface QuerySnippet {
  name: string;
  engine: DatabaseEngine;
  description: string;
  query: string;
}

const ENGINE_SNIPPETS: Record<DatabaseEngine, QuerySnippet[]> = {
  postgres: [
    {
      name: 'Active Connections & Queries',
      engine: 'postgres',
      description: 'List current active queries with execution durations',
      query: `SELECT pid, usename, client_addr, state, \n       ROUND(EXTRACT(EPOCH FROM (now() - query_start))::numeric, 2) AS duration_sec, \n       query \nFROM pg_stat_activity \nWHERE pid <> pg_backend_pid() AND state = 'active' \nORDER BY duration_sec DESC \nLIMIT 50;`
    },
    {
      name: 'Top 10 Largest Tables',
      engine: 'postgres',
      description: 'Tables sorted by disk size including indexes',
      query: `SELECT t.table_schema, t.table_name, \n       pg_size_pretty(pg_total_relation_size(quote_ident(t.table_schema) || '.' || quote_ident(t.table_name))) AS total_size, \n       COALESCE(c.reltuples, 0)::bigint AS estimated_rows \nFROM information_schema.tables t \nLEFT JOIN pg_class c ON c.relname = t.table_name \nWHERE t.table_schema NOT IN ('information_schema', 'pg_catalog') \nORDER BY pg_total_relation_size(quote_ident(t.table_schema) || '.' || quote_ident(t.table_name)) DESC \nLIMIT 10;`
    },
    {
      name: 'Database Disk Sizes',
      engine: 'postgres',
      description: 'Total disk space consumed by each PostgreSQL database',
      query: `SELECT datname, pg_size_pretty(pg_database_size(datname)) AS db_size \nFROM pg_database \nWHERE datistemplate = false \nORDER BY pg_database_size(datname) DESC;`
    },
    {
      name: 'Index Cache Hit Ratio',
      engine: 'postgres',
      description: 'Percentage of database reads served from RAM cache (ideal > 99%)',
      query: `SELECT ROUND(sum(blks_hit) * 100.0 / NULLIF(sum(blks_hit + blks_read), 0), 2) AS cache_hit_ratio_percent \nFROM pg_stat_database;`
    },
    {
      name: 'Dead Tuples & Vacuum Needed',
      engine: 'postgres',
      description: 'Detect bloat and tables with high dead tuple counts',
      query: `SELECT schemaname, relname, n_live_tup, n_dead_tup, \n       ROUND(100.0 * n_dead_tup / NULLIF(n_live_tup + n_dead_tup, 0), 2) AS dead_tuple_percent, \n       last_autovacuum \nFROM pg_stat_user_tables \nORDER BY n_dead_tup DESC \nLIMIT 20;`
    }
  ],
  mysql: [
    {
      name: 'Show Processlist',
      engine: 'mysql',
      description: 'Show active client connections and running queries',
      query: `SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, INFO \nFROM information_schema.processlist \nORDER BY TIME DESC \nLIMIT 50;`
    },
    {
      name: 'Table Sizes & Row Counts',
      engine: 'mysql',
      description: 'List tables ordered by combined data and index disk size',
      query: `SELECT TABLE_NAME, TABLE_ROWS, \n       CONCAT(ROUND((DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024, 2), ' MB') AS total_size \nFROM information_schema.tables \nWHERE TABLE_SCHEMA = DATABASE() \nORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC \nLIMIT 20;`
    },
    {
      name: 'InnoDB Buffer Pool Hit Rate',
      engine: 'mysql',
      description: 'Read efficiency from memory buffer pool',
      query: `SHOW STATUS LIKE 'Innodb_buffer_pool_read%';`
    },
    {
      name: 'Slow Queries & Connections Status',
      engine: 'mysql',
      description: 'Inspect global uptime, thread cache, and slow queries count',
      query: `SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected', 'Threads_running', 'Slow_queries', 'Uptime');`
    }
  ],
  redis: [
    {
      name: 'Server Info Summary',
      engine: 'redis',
      description: 'Complete Redis system, memory, and version information',
      query: `INFO all`
    },
    {
      name: 'Memory Statistics',
      engine: 'redis',
      description: 'Current RAM usage, peak memory, and fragmentation ratio',
      query: `INFO memory`
    },
    {
      name: 'Database Keys Count',
      engine: 'redis',
      description: 'Total number of stored keys in current keyspace',
      query: `DBSIZE`
    },
    {
      name: 'Connected Clients',
      engine: 'redis',
      description: 'Audit connected client IPs, ports, and idle times',
      query: `CLIENT LIST`
    },
    {
      name: 'Scan First 50 Keys',
      engine: 'redis',
      description: 'Safe cursor scan without blocking production server',
      query: `SCAN 0 COUNT 50`
    }
  ],
  sqlite: [
    {
      name: 'List All Tables & Views',
      engine: 'sqlite',
      description: 'Inspect tables, views, and indexes in this SQLite file',
      query: `SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;`
    },
    {
      name: 'Database Page & Size Info',
      engine: 'sqlite',
      description: 'Check SQLite page count and page size',
      query: `PRAGMA page_count; PRAGMA page_size;`
    }
  ],
  mongodb: [
    {
      name: 'List Collections',
      engine: 'mongodb',
      description: 'List all collections in the selected database',
      query: `return db.getCollectionNames();`
    },
    {
      name: 'Database Stats',
      engine: 'mongodb',
      description: 'Show storage size, objects count, and indexes',
      query: `return db.stats();`
    }
  ],
  clickhouse: [
    {
      name: 'Top Tables by Disk Size',
      engine: 'clickhouse',
      description: 'Show ClickHouse tables ordered by compressed bytes',
      query: `SELECT database, name, total_rows, formatReadableSize(total_bytes) AS size, engine FROM system.tables WHERE database = currentDatabase() ORDER BY total_bytes DESC LIMIT 30`
    },
    {
      name: 'Running Queries',
      engine: 'clickhouse',
      description: 'Inspect active queries in system.processes',
      query: `SELECT query_id, user, elapsed, formatReadableSize(memory_usage) AS mem, query FROM system.processes`
    }
  ]
};

interface QueryTabItem {
  id: string;
  title: string;
  kind?: 'query' | 'table';
  tableRef?: { name: string; schema?: string } | null;
  query: string;
  result: DatabaseQueryResult | null;
  error: string | null;
}

export const DatabaseManager: React.FC<DatabaseManagerProps> = ({ serverId, isOnline }) => {
  const [activeTab, setActiveTab] = useState<'query' | 'structure' | 'erd' | 'report' | 'diff' | 'sync_staging' | 'users' | 'redis_keys' | 'connections' | 'schema'>('query');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [showSidebar, setShowSidebar] = useState<boolean>(true);
  const [engine, setEngine] = useState<DatabaseEngine>('postgres');
  const [selectedDb, setSelectedDb] = useState<string>('postgres');
  const [availableDbs, setAvailableDbs] = useState<string[]>(['postgres']);
  const [isLoadingDbs, setIsLoadingDbs] = useState<boolean>(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const [editingCustomDb, setEditingCustomDb] = useState<boolean>(false);
  const [customDbDraft, setCustomDbDraft] = useState<string>('');

  // Credentials drawer
  const [showCreds, setShowCreds] = useState<boolean>(false);
  const [dbHost, setDbHost] = useState<string>('');
  const [dbPort, setDbPort] = useState<string>('');
  const [dbUser, setDbUser] = useState<string>('');
  const [dbPass, setDbPass] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  // Safe mode
  const [safeMode, setSafeMode] = useState<boolean>(true);

  // Multi-tab Query state
  const [queryTabs, setQueryTabs] = useState<QueryTabItem[]>([
    {
      id: 'tab-1',
      title: 'Query 1',
      query: 'SELECT * FROM information_schema.tables LIMIT 20;',
      result: null,
      error: null,
    },
  ]);
  const [activeQueryTabId, setActiveQueryTabId] = useState<string>('tab-1');
  const [queryInput, setQueryInput] = useState<string>('SELECT * FROM information_schema.tables LIMIT 20;');
  const [isExecutingQuery, setIsExecutingQuery] = useState<boolean>(false);
  const [queryResult, setQueryResult] = useState<DatabaseQueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [resultFilter, setResultFilter] = useState<string>('');
  const [showColFilters, setShowColFilters] = useState<boolean>(false);
  const [colFilters, setColFilters] = useState<
    Record<
      string,
      {
        op: 'contains' | 'eq' | 'neq' | 'starts' | 'gt' | 'lt' | 'range' | 'isnull' | 'notnull';
        value: string;
        valueTo?: string;
      }
    >
  >({});
  const [selectedSummaryCol, setSelectedSummaryCol] = useState<string | null>(null);
  const [selectedCellRange, setSelectedCellRange] = useState<{ col: string; startRow: number; endRow: number } | null>(null);
  const [isDraggingCells, setIsDraggingCells] = useState<boolean>(false);
  const [inlineEditTarget, setInlineEditTarget] = useState<{
    rowIdx: number;
    col: string;
    row: Record<string, any>;
  } | null>(null);
  const [inlineEditValue, setInlineEditValue] = useState<string>('');
  const [fillDragState, setFillDragState] = useState<{
    col: string;
    sourceRowIdx: number;
    targetEndRowIdx: number;
    sourceVal: any;
  } | null>(null);
  const [sortRules, setSortRules] = useState<{ col: string; dir: 'asc' | 'desc' }[]>([]);
  const [hiddenCols, setHiddenCols] = useState<string[]>([]);
  const [showColumnPicker, setShowColumnPicker] = useState<boolean>(false);
  const [activeTable, setActiveTable] = useState<{ name: string; schema?: string } | null>(null);
  const [dbGateModalOpen, setDbGateModalOpen] = useState<boolean>(false);
  const [insertRowModalOpen, setInsertRowModalOpen] = useState<boolean>(false);
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [showChartView, setShowChartView] = useState<boolean>(false);
  const [editingCellKey, setEditingCellKey] = useState<string | null>(null);
  const [editingCellDraft, setEditingCellDraft] = useState<string>('');
  const [savedQueries, setSavedQueries] = useState<{ id: string; name: string; engine: DatabaseEngine; query: string }[]>([]);
  const [showSavedQueries, setShowSavedQueries] = useState<boolean>(false);
  const [autocompleteOpen, setAutocompleteOpen] = useState<boolean>(false);
  const [autocompletePrefix, setAutocompletePrefix] = useState<string>('');
  const [autocompleteIdx, setAutocompleteIdx] = useState<number>(0);
  const [inspectedRow, setInspectedRow] = useState<Record<string, any> | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const pageSize = 25;

  // Structure & ERD state
  const [tableStructure, setTableStructure] = useState<DatabaseTableStructure | null>(null);
  const [loadingStructure, setLoadingStructure] = useState<boolean>(false);
  const [structureError, setStructureError] = useState<string | null>(null);
  const [erdGraph, setErdGraph] = useState<DatabaseErdGraph | null>(null);
  const [loadingErd, setLoadingErd] = useState<boolean>(false);
  const [erdError, setErdError] = useState<string | null>(null);

  // History
  const [queryHistory, setQueryHistory] = useState<SavedQueryHistory[]>([]);
  const [showHistory, setShowHistory] = useState<boolean>(false);

  // Connections state
  const [connectionStats, setConnectionStats] = useState<DatabaseConnectionStats | null>(null);
  const [isLoadingConnections, setIsLoadingConnections] = useState<boolean>(false);
  const [connectionsError, setConnectionsError] = useState<string | null>(null);
  const [autoRefreshInterval, setAutoRefreshInterval] = useState<number>(0); // 0 = off, 5 = 5s
  const [connectionFilter, setConnectionFilter] = useState<string>('');
  const [killingConnId, setKillingConnId] = useState<string | null>(null);

  // Schema state
  const [schemaSummary, setSchemaSummary] = useState<DatabaseSchemaSummary | null>(null);
  const [isLoadingSchema, setIsLoadingSchema] = useState<boolean>(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaFilter, setSchemaFilter] = useState<string>('');

  // Load history & global saved queries from localStorage
  useEffect(() => {
    try {
      const stored = localStorage.getItem(`scc_db_history_${serverId}`);
      if (stored) {
        setQueryHistory(JSON.parse(stored));
      }
      const saved = localStorage.getItem('scc_db_saved_queries_global');
      if (saved) {
        setSavedQueries(JSON.parse(saved));
      }
    } catch {
      // ignore
    }
  }, [serverId]);

  const handleSaveCurrentQuery = () => {
    const q = queryInput.trim();
    if (!q) {
      toast.error('Query is empty');
      return;
    }
    const defaultName = activeTable ? `${activeTable.name} query` : `Saved ${engine.toUpperCase()} query`;
    const name = window.prompt('Save query as:', defaultName);
    if (!name || !name.trim()) return;
    const entry = {
      id: `sq-${Date.now()}`,
      name: name.trim(),
      engine,
      query: q,
    };
    setSavedQueries((prev) => {
      const next = [entry, ...prev].slice(0, 100);
      try {
        localStorage.setItem('scc_db_saved_queries_global', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    toast.success(`Saved "${entry.name}"`);
  };

  const handleDeleteSavedQuery = (id: string) => {
    setSavedQueries((prev) => {
      const next = prev.filter((s) => s.id !== id);
      try {
        localStorage.setItem('scc_db_saved_queries_global', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleExplainQuery = () => {
    const q = queryInput.trim().replace(/;+\s*$/, '');
    if (!q) {
      toast.error('Enter a SQL query to profile');
      return;
    }
    if (engine === 'redis' || engine === 'mongodb') {
      toast.info('EXPLAIN is supported for SQL engines (PostgreSQL, MySQL, SQLite, ClickHouse).');
      return;
    }
    const explainSql =
      engine === 'postgres'
        ? `EXPLAIN (ANALYZE, BUFFERS) ${q};`
        : engine === 'sqlite'
          ? `EXPLAIN QUERY PLAN ${q};`
          : `EXPLAIN ${q};`;
    handleRunQuery(explainSql);
  };

  const executeMutationAndRefresh = async (sql: string) => {
    await handleRunQuery(sql);
    if (activeTable) {
      const q = queryTabs.find((t) => t.id === activeQueryTabId)?.query;
      if (q && q.trim().toUpperCase().startsWith('SELECT')) {
        await handleRunQuery(q);
      }
    }
  };

  const handleUpdateRowCell = async (
    targetRow: Record<string, any>,
    colName: string,
    newValRaw: string
  ) => {
    if (!activeTable || !queryResult) return;
    if (engine !== 'postgres' && engine !== 'mysql' && engine !== 'sqlite') {
      toast.info('Inline SQL cell editing is supported for PostgreSQL, MySQL, and SQLite.');
      return;
    }
    const quoteIdent = (id: string) =>
      engine === 'mysql' ? `\`${id.replace(/`/g, '``')}\`` : `"${id.replace(/"/g, '""')}"`;
    const tblIdent =
      engine === 'postgres' && activeTable.schema && activeTable.schema !== 'public'
        ? `${quoteIdent(activeTable.schema)}.${quoteIdent(activeTable.name)}`
        : quoteIdent(activeTable.name);

    const pkCol =
      tableStructure?.table_name === activeTable.name
        ? tableStructure.columns.find((c) => c.is_primary_key)?.name
        : undefined;
    const keyCol = pkCol || (queryResult.columns.includes('id') ? 'id' : queryResult.columns[0]);
    const keyVal = targetRow[keyCol];
    if (keyVal === undefined || keyVal === null) {
      toast.error(`Cannot identify row: column "${keyCol}" is NULL.`);
      return;
    }

    const formatLit = (v: any) => {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return `'${String(v).replace(/'/g, "''")}'`;
    };
    const setSql =
      newValRaw.trim().toUpperCase() === 'NULL'
        ? 'NULL'
        : `'${newValRaw.replace(/'/g, "''")}'`;
    const sql = `UPDATE ${tblIdent} SET ${quoteIdent(colName)} = ${setSql} WHERE ${quoteIdent(keyCol)} = ${formatLit(keyVal)};`;
    setEditingCellKey(null);
    setInlineEditTarget(null);
    await executeMutationAndRefresh(sql);
  };

  const handleUpdateInspectedCell = async (colName: string, newValRaw: string) => {
    if (!inspectedRow) return;
    await handleUpdateRowCell(inspectedRow, colName, newValRaw);
  };

  const handleFillDownClone = async (
    colName: string,
    sourceRowIdx: number,
    targetEndRowIdx: number,
    sourceVal: any
  ) => {
    if (!activeTable || !queryResult || targetEndRowIdx <= sourceRowIdx) return;
    if (engine !== 'postgres' && engine !== 'mysql' && engine !== 'sqlite') {
      toast.info('Fill-down cloning is supported for PostgreSQL, MySQL, and SQLite.');
      return;
    }
    const quoteIdent = (id: string) =>
      engine === 'mysql' ? `\`${id.replace(/`/g, '``')}\`` : `"${id.replace(/"/g, '""')}"`;
    const tblIdent =
      engine === 'postgres' && activeTable.schema && activeTable.schema !== 'public'
        ? `${quoteIdent(activeTable.schema)}.${quoteIdent(activeTable.name)}`
        : quoteIdent(activeTable.name);
    const pkCol =
      tableStructure?.table_name === activeTable.name
        ? tableStructure.columns.find((c) => c.is_primary_key)?.name
        : undefined;
    const keyCol = pkCol || (queryResult.columns.includes('id') ? 'id' : queryResult.columns[0]);

    const formatLit = (v: any) => {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return `'${String(v).replace(/'/g, "''")}'`;
    };

    const targetRows = filteredRows.slice(sourceRowIdx + 1, targetEndRowIdx + 1);
    const stmts: string[] = [];
    for (const r of targetRows) {
      const kVal = r[keyCol];
      if (kVal === undefined || kVal === null) continue;
      stmts.push(
        `UPDATE ${tblIdent} SET ${quoteIdent(colName)} = ${formatLit(sourceVal)} WHERE ${quoteIdent(keyCol)} = ${formatLit(kVal)};`
      );
    }
    if (stmts.length === 0) {
      toast.error(`Could not identify target rows using key "${keyCol}".`);
      return;
    }
    await executeMutationAndRefresh(stmts.join('\n'));
  };

  const handleDeleteInspectedRow = async () => {
    if (!activeTable || !inspectedRow || !queryResult) return;
    if (engine !== 'postgres' && engine !== 'mysql' && engine !== 'sqlite') {
      toast.info('Row deletion is supported for PostgreSQL, MySQL, and SQLite.');
      return;
    }
    const quoteIdent = (id: string) =>
      engine === 'mysql' ? `\`${id.replace(/`/g, '``')}\`` : `"${id.replace(/"/g, '""')}"`;
    const tblIdent =
      engine === 'postgres' && activeTable.schema && activeTable.schema !== 'public'
        ? `${quoteIdent(activeTable.schema)}.${quoteIdent(activeTable.name)}`
        : quoteIdent(activeTable.name);
    const pkCol =
      tableStructure?.table_name === activeTable.name
        ? tableStructure.columns.find((c) => c.is_primary_key)?.name
        : undefined;
    const keyCol = pkCol || (queryResult.columns.includes('id') ? 'id' : queryResult.columns[0]);
    const keyVal = inspectedRow[keyCol];
    if (keyVal === undefined || keyVal === null) {
      toast.error(`Cannot identify row: column "${keyCol}" is NULL.`);
      return;
    }
    const whereLit =
      typeof keyVal === 'number' || typeof keyVal === 'boolean'
        ? String(keyVal)
        : `'${String(keyVal).replace(/'/g, "''")}'`;
    const sql = `DELETE FROM ${tblIdent} WHERE ${quoteIdent(keyCol)} = ${whereLit};`;
    setInspectedRow(null);
    await executeMutationAndRefresh(sql);
  };

  const saveHistoryEntry = (entry: SavedQueryHistory) => {
    setQueryHistory((prev) => {
      const updated = [entry, ...prev.filter(h => h.query !== entry.query)].slice(0, 30);
      try {
        localStorage.setItem(`scc_db_history_${serverId}`, JSON.stringify(updated));
      } catch {
        // ignore
      }
      return updated;
    });
  };

  const getDefaultDbForEngine = (eng: DatabaseEngine): string => {
    if (eng === 'mysql') return 'mysql';
    if (eng === 'redis') return 'db0';
    if (eng === 'mongodb') return 'test';
    if (eng === 'clickhouse') return 'default';
    if (eng === 'sqlite') return '';
    return 'postgres';
  };

  const handleEngineSwitch = (nextEngine: DatabaseEngine) => {
    const defDb = getDefaultDbForEngine(nextEngine);
    setEngine(nextEngine);
    setSelectedDb(defDb);
    setAvailableDbs(defDb ? [defDb] : []);
    setEditingCustomDb(false);
    setDbError(null);
    setSchemaSummary(null);
    setSchemaError(null);
    setTableStructure(null);
    setStructureError(null);
    setErdGraph(null);
    setErdError(null);
    setConnectionStats(null);
    setConnectionsError(null);
    setQueryResult(null);
    setQueryError(null);
    setInspectedRow(null);
    if (activeTab === 'redis_keys' && nextEngine !== 'redis') {
      setActiveTab('query');
    }
  };

  // Fetch databases list
  const fetchDatabases = useCallback(async (forceAttempt = false) => {
    if (!isOnline && !forceAttempt) return;
    setIsLoadingDbs(true);
    setDbError(null);
    const fallback = getDefaultDbForEngine(engine);
    try {
      const portNum = dbPort ? parseInt(dbPort, 10) : undefined;
      const rawDbs = await listServerDatabases(serverId, {
        target_type: engine,
        db_host: dbHost.trim() || undefined,
        db_port: portNum && !Number.isNaN(portNum) ? portNum : undefined,
        db_user: dbUser.trim() || undefined,
        db_password: dbPass || undefined,
      });

      const dbs = engine === 'redis'
        ? (rawDbs || []).filter((d) => d !== 'dump.rdb')
        : (rawDbs || []);

      if (dbs.length > 0) {
        const merged = [...dbs];
        if (selectedDb && !merged.includes(selectedDb) && selectedDb !== fallback) {
          merged.push(selectedDb);
        }
        setAvailableDbs(merged);
        if (!dbs.includes(selectedDb)) {
          setSelectedDb(dbs[0]);
        }
      } else {
        setAvailableDbs((prev) => (prev.length > 0 && prev.includes(selectedDb) ? prev : [fallback]));
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      setDbError(msg);
      setAvailableDbs((prev) => (prev.includes(selectedDb) ? prev : [selectedDb || fallback]));
    } finally {
      setIsLoadingDbs(false);
    }
  }, [serverId, isOnline, engine, dbHost, dbPort, dbUser, dbPass, selectedDb]);

  useEffect(() => {
    fetchDatabases();
  }, [serverId, isOnline, engine]);

  // Adjust default query when engine changes
  useEffect(() => {
    let defaultQ = 'SELECT * FROM information_schema.tables LIMIT 20;';
    if (engine === 'mysql') {
      defaultQ = 'SHOW TABLES;';
    } else if (engine === 'redis') {
      defaultQ = 'INFO all';
    } else if (engine === 'sqlite') {
      defaultQ = "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name;";
    } else if (engine === 'mongodb') {
      defaultQ = 'return db.getCollectionNames();';
    } else if (engine === 'clickhouse') {
      defaultQ = 'SELECT name, engine, total_rows FROM system.tables WHERE database = currentDatabase() LIMIT 30;';
    }
    setQueryInput(defaultQ);
    setQueryResult(null);
    setQueryError(null);
    setSortRules([]);
    setInspectedRow(null);
    setQueryTabs((prev) =>
      prev.map((t) =>
        t.id === activeQueryTabId ? { ...t, query: defaultQ, result: null, error: null } : t
      )
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  // Execute query handler
  const handleRunQuery = async (queryToRun?: string, targetTabId?: string) => {
    const q = (queryToRun || queryInput).trim();
    const effectiveTabId = targetTabId || activeQueryTabId;
    if (!q) {
      toast.error('Query cannot be empty');
      return;
    }

    setIsExecutingQuery(true);
    setQueryError(null);

    try {
      const portNum = dbPort ? parseInt(dbPort, 10) : undefined;
      const creds = (dbHost.trim() || dbPort.trim() || dbUser.trim() || dbPass) ? {
        host: dbHost.trim() || undefined,
        port: portNum && !Number.isNaN(portNum) ? portNum : undefined,
        user: dbUser.trim() || undefined,
        password: dbPass || undefined,
      } : undefined;

      let confirmationToken: string | undefined = undefined;

      // Destructive check (normalized whitespace synced with backend)
      const upper = q.replace(/\s+/g, ' ').trim().toUpperCase();
      const isDestructive = ['DROP ', 'TRUNCATE ', 'DELETE ', 'UPDATE ', 'ALTER ', 'GRANT ', 'REVOKE ', 'FLUSHDB', 'FLUSHALL', 'SHUTDOWN'].some(
        tok => upper.startsWith(tok) || upper.includes(` ${tok}`)
      );

      if (isDestructive) {
        if (safeMode) {
          toast.error('Read-Only Safe Mode is active! Mutation or destructive queries are blocked.');
          setIsExecutingQuery(false);
          return;
        }
        confirmationToken = await requestConfirmation(
          `Execute destructive query on ${engine} database "${selectedDb}"`,
          [serverId, selectedDb, q.slice(0, 60)]
        );
      }

      const res = await executeDatabaseQuery({
        serverId,
        engine,
        database: selectedDb,
        query: q,
        credentials: creds,
        safeMode,
        confirmationToken,
      });

      setQueryResult(res);
      setSortRules([]);
      setInspectedRow(null);
      setCurrentPage(1);
      setQueryTabs((prev) =>
        prev.map((t) =>
          t.id === effectiveTabId ? { ...t, query: q, result: res, error: null } : t
        )
      );

      saveHistoryEntry({
        id: Math.random().toString(36).substring(7),
        engine,
        database: selectedDb,
        query: q,
        timestamp: Date.now(),
        durationMs: res.execution_time_ms,
        rowCount: res.row_count,
      });

      if (res.affected_rows !== null && res.affected_rows !== undefined) {
        toast.success(`Query executed: ${res.affected_rows} rows affected (${res.execution_time_ms}ms)`);
      } else {
        toast.success(`Query finished: ${res.row_count} rows in ${res.execution_time_ms}ms`);
      }
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      setQueryError(errMsg);
      toast.error(errMsg);
    } finally {
      setIsExecutingQuery(false);
    }
  };

  // Keyboard shortcut Ctrl+Enter to run query
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleRunQuery();
    }
  };

  const buildCreds = useCallback(() => {
    const portNum = dbPort ? parseInt(dbPort, 10) : undefined;
    if (!dbHost.trim() && !dbPort.trim() && !dbUser.trim() && !dbPass) {
      return undefined;
    }
    return {
      host: dbHost.trim() || undefined,
      port: portNum && !Number.isNaN(portNum) ? portNum : undefined,
      user: dbUser.trim() || undefined,
      password: dbPass || undefined,
    };
  }, [dbHost, dbPort, dbUser, dbPass]);

  // Connections loader
  const fetchConnections = useCallback(async (forceAttempt = false) => {
    if (!isOnline && !forceAttempt) return;
    setIsLoadingConnections(true);
    setConnectionsError(null);
    try {
      const stats = await getDatabaseConnections(serverId, engine, selectedDb, buildCreds());
      setConnectionStats(stats);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setConnectionsError(msg);
      toast.error(msg || 'Failed to fetch database connections');
    } finally {
      setIsLoadingConnections(false);
    }
  }, [serverId, isOnline, engine, selectedDb, buildCreds]);

  useEffect(() => {
    if (activeTab === 'connections') {
      fetchConnections();
    }
  }, [activeTab, fetchConnections]);

  // Auto-refresh connections
  useEffect(() => {
    if (activeTab !== 'connections' || autoRefreshInterval <= 0) return;
    const timer = setInterval(() => {
      fetchConnections();
    }, autoRefreshInterval * 1000);
    return () => clearInterval(timer);
  }, [activeTab, autoRefreshInterval, fetchConnections]);

  // Kill connection
  const handleKillConnection = async (connId: string) => {
    if (!connId) return;
    setKillingConnId(connId);
    try {
      const token = await requestConfirmation(
        `Terminate ${engine} database connection #${connId}`,
        [serverId, connId]
      );

      await terminateDatabaseConnection(serverId, engine, connId, buildCreds(), token);
      toast.success(`Connection #${connId} terminated successfully`);
      fetchConnections(true);
    } catch (err: any) {
      toast.error(err?.message || `Failed to kill connection #${connId}`);
    } finally {
      setKillingConnId(null);
    }
  };

  // Schema tables loader
  const fetchSchemaTables = useCallback(async (forceAttempt = false) => {
    if (!isOnline && !forceAttempt) return;
    setIsLoadingSchema(true);
    setSchemaError(null);
    try {
      const schema = await getDatabaseSchemaTables(serverId, engine, selectedDb, buildCreds());
      setSchemaSummary(schema);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setSchemaError(msg);
      toast.error(msg || 'Failed to load database tables');
    } finally {
      setIsLoadingSchema(false);
    }
  }, [serverId, isOnline, engine, selectedDb, buildCreds]);

  useEffect(() => {
    if (activeTab === 'schema') {
      fetchSchemaTables();
    }
  }, [activeTab, fetchSchemaTables]);

  const handleApplyCustomDb = () => {
    const trimmed = customDbDraft.trim();
    if (trimmed) {
      setAvailableDbs((prev) => (prev.includes(trimmed) ? prev : [trimmed, ...prev]));
      setSelectedDb(trimmed);
    }
    setEditingCustomDb(false);
  };

  const handleApplyAuthAndReconnect = async () => {
    await fetchDatabases(true);
    if (activeTab === 'schema') {
      await fetchSchemaTables(true);
    } else if (activeTab === 'connections') {
      await fetchConnections(true);
    }
  };

  // Export Results
  const exportCsv = () => {
    if (!queryResult || queryResult.rows.length === 0) return;
    const cols = queryResult.columns;
    const headerRow = cols.join(',');
    const bodyRows = queryResult.rows.map((row: Record<string, any>) => {
      return cols.map((c: string) => {
        const val = row[c];
        if (val === null || val === undefined) return '';
        const str = String(val).replace(/"/g, '""');
        return `"${str}"`;
      }).join(',');
    });
    const csvContent = [headerRow, ...bodyRows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${selectedDb}_query_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('Query results exported to CSV');
  };

  const exportJson = () => {
    if (!queryResult || queryResult.rows.length === 0) return;
    const jsonContent = JSON.stringify(queryResult.rows, null, 2);
    const blob = new Blob([jsonContent], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${selectedDb}_query_${Date.now()}.json`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('Query results exported to JSON');
  };

  const copyResults = () => {
    if (!queryResult || queryResult.rows.length === 0) return;
    const cols = queryResult.columns;
    const headerRow = cols.join('\t');
    const bodyRows = queryResult.rows.map((row: Record<string, any>) => cols.map((c: string) => String(row[c] ?? '')).join('\t'));
    navigator.clipboard.writeText([headerRow, ...bodyRows].join('\n'));
    toast.success('Results copied to clipboard (TSV format)');
  };

  const exportSqlInserts = () => {
    if (!queryResult || queryResult.rows.length === 0) return;
    const cols = queryResult.columns;
    const tblName = tableStructure?.table_name || 'exported_table';
    const colList = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
    const stmts = queryResult.rows.map((row: Record<string, any>) => {
      const vals = cols.map((c) => {
        const v = row[c];
        if (v === null || v === undefined) return 'NULL';
        if (typeof v === 'number' || typeof v === 'boolean') return String(v);
        const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
        return `'${s.replace(/'/g, "''")}'`;
      });
      return `INSERT INTO "${tblName}" (${colList}) VALUES (${vals.join(', ')});`;
    });
    const blob = new Blob([stmts.join('\n')], { type: 'text/sql' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${selectedDb}_${tblName}_${Date.now()}.sql`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success('Exported SQL INSERT statements');
  };

  const formatSqlQuery = () => {
    const keywords = ['SELECT', 'FROM', 'WHERE', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'JOIN', 'ON', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'VALUES', 'SET'];
    let formatted = queryInput.trim().replace(/\s+/g, ' ');
    for (const kw of keywords) {
      const re = new RegExp(`\\b${kw}\\b`, 'gi');
      formatted = formatted.replace(re, `\n${kw}`);
    }
    formatted = formatted.replace(/^\n+/, '');
    setQueryInput(formatted);
    setQueryTabs((prev) => prev.map((t) => (t.id === activeQueryTabId ? { ...t, query: formatted } : t)));
  };

  const updateActiveQueryText = (nextText: string) => {
    setQueryInput(nextText);
    setQueryTabs((prev) => prev.map((t) => (t.id === activeQueryTabId ? { ...t, query: nextText } : t)));
  };

  const switchQueryTab = (tabId: string) => {
    const found = queryTabs.find((t) => t.id === tabId);
    if (!found) return;
    setActiveQueryTabId(tabId);
    setQueryInput(found.query);
    setQueryResult(found.result);
    setQueryError(found.error);
    setActiveTable(found.tableRef || null);
    setSortRules([]);
    setInspectedRow(null);
    setCurrentPage(1);
  };

  const addQueryTab = (
    title?: string,
    initialQuery?: string,
    kind: 'query' | 'table' = 'query',
    tableRef?: { name: string; schema?: string } | null
  ): string => {
    const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const q = initialQuery ?? '';
    const nextTab: QueryTabItem = {
      id,
      title: title || `Query ${queryTabs.length + 1}`,
      kind,
      tableRef: tableRef || null,
      query: q,
      result: null,
      error: null,
    };
    setQueryTabs((prev) => [...prev, nextTab]);
    setActiveQueryTabId(id);
    setQueryInput(q);
    setQueryResult(null);
    setQueryError(null);
    setActiveTable(tableRef || null);
    setSortRules([]);
    setInspectedRow(null);
    setCurrentPage(1);
    return id;
  };

  const closeQueryTab = (tabId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (queryTabs.length <= 1) return;
    const remaining = queryTabs.filter((t) => t.id !== tabId);
    setQueryTabs(remaining);
    if (activeQueryTabId === tabId) {
      const next = remaining[remaining.length - 1];
      setActiveQueryTabId(next.id);
      setQueryInput(next.query);
      setQueryResult(next.result);
      setQueryError(next.error);
    }
  };

  const buildCurrentCreds = () => {
    const portNum = dbPort ? parseInt(dbPort, 10) : undefined;
    return dbHost.trim() || dbPort.trim() || dbUser.trim() || dbPass
      ? {
          host: dbHost.trim() || undefined,
          port: portNum && !Number.isNaN(portNum) ? portNum : undefined,
          user: dbUser.trim() || undefined,
          password: dbPass || undefined,
        }
      : undefined;
  };

  const fetchTableStructure = async (tableName: string, schema?: string) => {
    setActiveTab('structure');
    setLoadingStructure(true);
    setStructureError(null);
    try {
      const res = await getTableStructure(serverId, engine, selectedDb, tableName, schema, buildCurrentCreds());
      setTableStructure(res);
    } catch (err: any) {
      setStructureError(err?.message || String(err));
    } finally {
      setLoadingStructure(false);
    }
  };

  const fetchErdGraph = async () => {
    setLoadingErd(true);
    setErdError(null);
    try {
      const res = await getDatabaseErd(serverId, engine, selectedDb, buildCurrentCreds());
      setErdGraph(res);
    } catch (err: any) {
      setErdError(err?.message || String(err));
    } finally {
      setLoadingErd(false);
    }
  };

  const visibleColumns = useMemo(() => {
    if (!queryResult) return [];
    return queryResult.columns.filter((c) => !hiddenCols.includes(c));
  }, [queryResult, hiddenCols]);

  const activeColFilterCount = useMemo(
    () =>
      Object.values(colFilters).filter(
        (f) =>
          f &&
          (f.op === 'isnull' ||
            f.op === 'notnull' ||
            f.value.trim() !== '' ||
            (f.op === 'range' && (f.valueTo || '').trim() !== ''))
      ).length,
    [colFilters]
  );

  const toggleSortColumn = (col: string, multi: boolean) => {
    setSortRules((prev) => {
      const existing = prev.find((r) => r.col === col);
      if (!multi) {
        if (!existing) return [{ col, dir: 'asc' }];
        if (existing.dir === 'asc') return [{ col, dir: 'desc' }];
        return [];
      }
      if (!existing) return [...prev, { col, dir: 'asc' }];
      if (existing.dir === 'asc') {
        return prev.map((r) => (r.col === col ? { ...r, dir: 'desc' } : r));
      }
      return prev.filter((r) => r.col !== col);
    });
  };

  const pushFiltersToServer = () => {
    if (!activeTable || engine === 'redis' || engine === 'mongodb') {
      toast.info('Select a SQL table from the Schema Explorer first to push filters to server.');
      return;
    }
    const quoteIdent = (id: string) =>
      engine === 'mysql' || engine === 'clickhouse'
        ? `\`${id.replace(/`/g, '``')}\``
        : `"${id.replace(/"/g, '""')}"`;
    const tblIdent =
      engine === 'postgres' && activeTable.schema && activeTable.schema !== 'public'
        ? `${quoteIdent(activeTable.schema)}.${quoteIdent(activeTable.name)}`
        : quoteIdent(activeTable.name);

    const whereClauses: string[] = [];
    for (const [col, f] of Object.entries(colFilters)) {
      if (!f) continue;
      const cIdent = quoteIdent(col);
      const esc = f.value.replace(/'/g, "''");
      const escTo = (f.valueTo || '').replace(/'/g, "''");
      if (f.op === 'isnull') whereClauses.push(`${cIdent} IS NULL`);
      else if (f.op === 'notnull') whereClauses.push(`${cIdent} IS NOT NULL`);
      else if (f.op === 'range') {
        if (f.value.trim()) whereClauses.push(`${cIdent} >= '${esc}'`);
        if ((f.valueTo || '').trim()) {
          const toBound = /^\d{4}-\d{2}-\d{2}$/.test(escTo.trim()) ? `${escTo.trim()} 23:59:59` : escTo.trim();
          whereClauses.push(`${cIdent} <= '${toBound}'`);
        }
      }
      else if (!f.value.trim()) continue;
      else if (f.op === 'eq') whereClauses.push(`CAST(${cIdent} AS TEXT) = '${esc}'`);
      else if (f.op === 'neq') whereClauses.push(`CAST(${cIdent} AS TEXT) <> '${esc}'`);
      else if (f.op === 'starts') whereClauses.push(`CAST(${cIdent} AS TEXT) LIKE '${esc}%'`);
      else if (f.op === 'gt') whereClauses.push(`${cIdent} > '${esc}'`);
      else if (f.op === 'lt') whereClauses.push(`${cIdent} < '${esc}'`);
      else whereClauses.push(`LOWER(CAST(${cIdent} AS TEXT)) LIKE LOWER('%${esc}%')`);
    }

    const orderClauses = sortRules.map((r) => `${quoteIdent(r.col)} ${r.dir.toUpperCase()}`);
    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    const orderSql = orderClauses.length > 0 ? ` ORDER BY ${orderClauses.join(', ')}` : '';
    const q = `SELECT * FROM ${tblIdent}${whereSql}${orderSql} LIMIT 100;`;
    updateActiveQueryText(q);
    handleRunQuery(q);
  };

  // Filtered & multi-sorted rows for query grid
  const filteredRows = useMemo(() => {
    if (!queryResult) return [];
    let rows = queryResult.rows;

    if (resultFilter.trim()) {
      const lower = resultFilter.toLowerCase();
      rows = rows.filter((row: Record<string, any>) =>
        Object.values(row).some((v: any) => String(v ?? '').toLowerCase().includes(lower))
      );
    }

    const activeFilters = Object.entries(colFilters).filter(
      ([, f]) =>
        f &&
        (f.op === 'isnull' ||
          f.op === 'notnull' ||
          f.value.trim() !== '' ||
          (f.op === 'range' && (f.valueTo || '').trim() !== ''))
    );
    if (activeFilters.length > 0) {
      rows = rows.filter((row: Record<string, any>) =>
        activeFilters.every(([col, f]) => {
          const raw = row[col];
          if (f.op === 'isnull') return raw === null || raw === undefined;
          if (f.op === 'notnull') return raw !== null && raw !== undefined;
          if (raw === null || raw === undefined) return false;
          const strVal = String(raw);
          const needle = f.value;
          if (f.op === 'range') {
            const fromV = f.value.trim();
            const toV = (f.valueTo || '').trim();
            const numRaw = Number(raw);
            const bothNum =
              typeof raw === 'number' ||
              (!Number.isNaN(numRaw) &&
                (!fromV || !Number.isNaN(Number(fromV))) &&
                (!toV || !Number.isNaN(Number(toV))));
            if (bothNum && strVal.trim() !== '') {
              if (fromV && numRaw < Number(fromV)) return false;
              if (toV && numRaw > Number(toV)) return false;
              return true;
            }
            const cmpStr = strVal.trim();
            if (fromV && cmpStr < fromV) return false;
            if (toV) {
              const upper = /^\d{4}-\d{2}-\d{2}$/.test(toV) ? `${toV}T23:59:59.999Z` : toV;
              const cmpNormalized = /^\d{4}-\d{2}-\d{2}$/.test(toV) && cmpStr.length >= 10
                ? cmpStr.slice(0, 10) <= toV
                : cmpStr <= upper;
              if (!cmpNormalized) return false;
            }
            return true;
          }
          if (f.op === 'eq') return strVal.toLowerCase() === needle.toLowerCase();
          if (f.op === 'neq') return strVal.toLowerCase() !== needle.toLowerCase();
          if (f.op === 'starts') return strVal.toLowerCase().startsWith(needle.toLowerCase());
          if (f.op === 'gt') return Number(raw) > Number(needle) || strVal > needle;
          if (f.op === 'lt') return Number(raw) < Number(needle) || strVal < needle;
          return strVal.toLowerCase().includes(needle.toLowerCase());
        })
      );
    }

    if (sortRules.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const rule of sortRules) {
          const va = a[rule.col];
          const vb = b[rule.col];
          if (va === vb) continue;
          if (va === null || va === undefined) return 1;
          if (vb === null || vb === undefined) return -1;
          let cmp = 0;
          if (typeof va === 'number' && typeof vb === 'number') {
            cmp = va - vb;
          } else {
            cmp = String(va).toLowerCase().localeCompare(String(vb).toLowerCase());
          }
          if (cmp !== 0) return rule.dir === 'asc' ? cmp : -cmp;
        }
        return 0;
      });
    }
    return rows;
  }, [queryResult, resultFilter, colFilters, sortRules]);

  const columnSummaryStats = useMemo(() => {
    const col = selectedCellRange?.col || selectedSummaryCol;
    if (!col || filteredRows.length === 0) return null;

    let targetRows = filteredRows;
    let scopeLabel = `Col: ${col}`;
    if (selectedCellRange && selectedCellRange.col === col) {
      const lo = Math.min(selectedCellRange.startRow, selectedCellRange.endRow);
      const hi = Math.max(selectedCellRange.startRow, selectedCellRange.endRow);
      targetRows = filteredRows.slice(lo, hi + 1);
      scopeLabel = `${col} (${targetRows.length} cells)`;
    }

    const count = targetRows.length;
    let nonNull = 0;
    const distinctSet = new Set<string>();
    let numericCount = 0;
    let sum = 0;
    let numMin: number | null = null;
    let numMax: number | null = null;
    let strMin: string | null = null;
    let strMax: string | null = null;

    for (const row of targetRows) {
      const v = row[col];
      if (v === null || v === undefined || String(v).trim() === '') continue;
      nonNull++;
      const s = String(v).trim();
      distinctSet.add(s);

      const n = typeof v === 'number' ? v : Number(s);
      if (!Number.isNaN(n) && s !== '') {
        numericCount++;
        sum += n;
        if (numMin === null || n < numMin) numMin = n;
        if (numMax === null || n > numMax) numMax = n;
      }
      if (strMin === null || s < strMin) strMin = s;
      if (strMax === null || s > strMax) strMax = s;
    }

    const isNumeric = nonNull > 0 && numericCount === nonNull;
    return {
      col,
      scopeLabel,
      count,
      nonNull,
      distinct: distinctSet.size,
      isNumeric,
      sum: isNumeric ? sum : null,
      avg: isNumeric && numericCount > 0 ? sum / numericCount : null,
      min: isNumeric ? String(numMin) : strMin,
      max: isNumeric ? String(numMax) : strMax,
    };
  }, [filteredRows, selectedSummaryCol, selectedCellRange]);

  useEffect(() => {
    const onWinMouseUp = () => {
      if (isDraggingCells) setIsDraggingCells(false);
      if (fillDragState) {
        const { col, sourceRowIdx, targetEndRowIdx, sourceVal } = fillDragState;
        setFillDragState(null);
        if (targetEndRowIdx > sourceRowIdx) {
          handleFillDownClone(col, sourceRowIdx, targetEndRowIdx, sourceVal);
        }
      }
    };
    window.addEventListener('mouseup', onWinMouseUp);
    return () => window.removeEventListener('mouseup', onWinMouseUp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDraggingCells, fillDragState, filteredRows, activeTable, engine]);

  const autocompleteSuggestions = useMemo(() => {
    const q = autocompletePrefix.trim().toLowerCase();
    const keywords = [
      'SELECT', 'FROM', 'WHERE', 'ORDER BY', 'GROUP BY', 'HAVING', 'LIMIT',
      'INNER JOIN', 'LEFT JOIN', 'COUNT(*)', 'DISTINCT', 'AS', 'AND', 'OR',
      'IS NULL', 'IS NOT NULL', 'LIKE', 'ILIKE', 'IN', 'BETWEEN',
    ];
    const tableNames = (schemaSummary?.tables || []).map((t) => ({
      label: t.name,
      kind: 'table' as const,
    }));
    const colNames = (tableStructure?.columns || []).map((c) => ({
      label: c.name,
      kind: 'column' as const,
    }));
    const kwItems = keywords.map((k) => ({ label: k, kind: 'keyword' as const }));
    const all = [...tableNames, ...colNames, ...kwItems];
    const dedup = new Map<string, { label: string; kind: 'table' | 'column' | 'keyword' }>();
    for (const item of all) {
      if (!dedup.has(item.label)) dedup.set(item.label, item);
    }
    const list = Array.from(dedup.values());
    if (!q) return list.slice(0, 12);
    return list.filter((i) => i.label.toLowerCase().includes(q)).slice(0, 12);
  }, [autocompletePrefix, schemaSummary, tableStructure]);

  const totalPages = Math.ceil(filteredRows.length / pageSize) || 1;
  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, currentPage, pageSize]);

  // Filtered connections
  const filteredConnections = useMemo(() => {
    if (!connectionStats) return [];
    if (!connectionFilter.trim()) return connectionStats.connections;
    const lower = connectionFilter.toLowerCase();
    return connectionStats.connections.filter((c) => {
      return (
        c.id.toLowerCase().includes(lower) ||
        c.user.toLowerCase().includes(lower) ||
        c.database.toLowerCase().includes(lower) ||
        c.client_addr.toLowerCase().includes(lower) ||
        c.state.toLowerCase().includes(lower) ||
        c.query.toLowerCase().includes(lower)
      );
    });
  }, [connectionStats, connectionFilter]);

  // Filtered tables
  const filteredTables = useMemo(() => {
    if (!schemaSummary) return [];
    if (!schemaFilter.trim()) return schemaSummary.tables;
    const lower = schemaFilter.toLowerCase();
    return schemaSummary.tables.filter((t: DatabaseTableInfo) => t.name.toLowerCase().includes(lower) || t.schema.toLowerCase().includes(lower));
  }, [schemaSummary, schemaFilter]);

  const handleSelectSnippet = (snippet: QuerySnippet) => {
    setQueryInput(snippet.query);
    toast.info(`Loaded snippet: "${snippet.name}"`);
  };

  const handleQuickSelectTable = (table: DatabaseTableInfo) => {
    const tblRef = { name: table.name, schema: table.schema };
    setColFilters({});
    setSortRules([]);
    setHiddenCols([]);
    const existingTab = queryTabs.find(
      (t) => t.kind === 'table' && t.tableRef?.name === table.name && t.tableRef?.schema === table.schema
    );
    if (existingTab) {
      switchQueryTab(existingTab.id);
      setActiveTab('query');
      if (!existingTab.result) {
        handleRunQuery(existingTab.query, existingTab.id);
      }
      return;
    }

    let q = '';
    if (engine === 'mysql' || engine === 'clickhouse') {
      q = `SELECT * FROM \`${table.name}\` LIMIT 100;`;
    } else if (engine === 'mongodb') {
      q = `return db.getCollection('${table.name}').find({}).limit(50);`;
    } else if (engine === 'sqlite') {
      q = `SELECT * FROM "${table.name}" LIMIT 100;`;
    } else {
      const qualifiedName = table.schema && table.schema !== 'public' ? `"${table.schema}"."${table.name}"` : `"${table.name}"`;
      q = `SELECT * FROM ${qualifiedName} LIMIT 100;`;
    }
    const newTabId = addQueryTab(table.name, q, 'table', tblRef);
    setActiveTab('query');
    handleRunQuery(q, newTabId);
  };

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-background overflow-hidden'
          : 'flex flex-col h-full bg-background overflow-hidden'
      }
    >
      {/* Top Controls Header */}
      <div className="border-b border-border/60 bg-card/40 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Engine Selector */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-lg border border-border/50 flex-wrap">
            {[
              { id: 'postgres' as DatabaseEngine, icon: '🐘', label: 'PostgreSQL' },
              { id: 'mysql' as DatabaseEngine, icon: '🐬', label: 'MySQL / MariaDB' },
              { id: 'sqlite' as DatabaseEngine, icon: '🪶', label: 'SQLite' },
              { id: 'mongodb' as DatabaseEngine, icon: '🍃', label: 'MongoDB' },
              { id: 'clickhouse' as DatabaseEngine, icon: '⚡', label: 'ClickHouse' },
              { id: 'redis' as DatabaseEngine, icon: '🔴', label: 'Redis' },
            ].map((eng) => (
              <button
                key={eng.id}
                onClick={() => handleEngineSwitch(eng.id)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-all ${
                  engine === eng.id
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground hover:bg-background/50'
                }`}
              >
                <span>{eng.icon}</span>
                <span>{eng.label}</span>
              </button>
            ))}
          </div>

          {/* Database Selector & Credentials Drawer Toggle */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 bg-background border border-border/70 rounded-md px-2.5 py-1">
              <Database className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
              <span className="text-xs text-muted-foreground font-mono">DB:</span>
              {editingCustomDb ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={customDbDraft}
                    onChange={(e) => setCustomDbDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleApplyCustomDb();
                      if (e.key === 'Escape') setEditingCustomDb(false);
                    }}
                    placeholder="database name..."
                    autoFocus
                    className="bg-muted/50 border border-border rounded px-1.5 py-0.5 text-xs font-mono w-32 focus:outline-none focus:border-primary"
                  />
                  <button
                    type="button"
                    onClick={handleApplyCustomDb}
                    title="Use entered database name"
                    className="text-emerald-500 hover:text-emerald-400 p-0.5 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingCustomDb(false)}
                    title="Cancel"
                    className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <select
                    value={selectedDb}
                    onChange={(e) => setSelectedDb(e.target.value)}
                    className="bg-transparent text-xs font-medium focus:outline-none cursor-pointer max-w-[160px] truncate"
                  >
                    {availableDbs.map((db) => (
                      <option key={db} value={db} className="bg-popover text-popover-foreground">
                        {db}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomDbDraft(selectedDb);
                      setEditingCustomDb(true);
                    }}
                    title="Type database name manually"
                    className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => fetchDatabases(true)}
                disabled={isLoadingDbs}
                title="Refresh available databases"
                className="text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
              >
                <RotateCw className={`w-3 h-3 ${isLoadingDbs ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Credentials Toggle */}
            <Button
              variant={dbHost || dbUser || dbPass ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setShowCreds(!showCreds)}
              className="text-xs h-8 gap-1.5"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>{dbHost || dbUser || dbPass ? 'Custom Auth' : 'Socket Auth'}</span>
            </Button>

            {/* Safe Mode Toggle */}
            <div className="flex items-center gap-2 bg-muted/40 border border-border/50 rounded-lg px-2.5 py-1">
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                {safeMode ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-amber-400" />
                )}
                <span>Safe Mode</span>
                <Switch
                  checked={safeMode}
                  onCheckedChange={setSafeMode}
                  className="data-[state=checked]:bg-emerald-600 scale-75 origin-right"
                />
              </label>
            </div>
          </div>
        </div>

        {/* Credentials Drawer (collapsible) */}
        {showCreds && (
          <div className="bg-muted/30 border border-border/70 rounded-lg p-3 space-y-2.5 animate-in fade-in duration-200">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-center">
              <div>
                <label className="text-[10px] text-muted-foreground uppercase font-semibold">Host / Socket</label>
                <Input
                  placeholder="127.0.0.1 (if password set)"
                  value={dbHost}
                  onChange={(e) => setDbHost(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleApplyAuthAndReconnect(); }}
                  className="h-7 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase font-semibold">Port</label>
                <Input
                  placeholder={engine === 'mysql' ? '3306' : engine === 'redis' ? '6379' : '5432'}
                  value={dbPort}
                  onChange={(e) => setDbPort(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleApplyAuthAndReconnect(); }}
                  className="h-7 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase font-semibold">Username</label>
                <Input
                  placeholder={engine === 'mysql' ? 'root' : 'postgres'}
                  value={dbUser}
                  onChange={(e) => setDbUser(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleApplyAuthAndReconnect(); }}
                  className="h-7 text-xs font-mono"
                />
              </div>
              <div className="relative">
                <label className="text-[10px] text-muted-foreground uppercase font-semibold">Password</label>
                <div className="relative">
                  <Input
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Socket / Docker env if blank"
                    value={dbPass}
                    onChange={(e) => setDbPass(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleApplyAuthAndReconnect(); }}
                    className="h-7 text-xs font-mono pr-8"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2 top-1.5 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between pt-1 border-t border-border/50 text-[11px] text-muted-foreground">
              <span>Leave blank for automatic OS socket / sudo / Docker credential detection.</span>
              <div className="flex items-center gap-2">
                {(dbHost || dbPort || dbUser || dbPass) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setDbHost('');
                      setDbPort('');
                      setDbUser('');
                      setDbPass('');
                    }}
                    className="h-6 text-[11px] px-2"
                  >
                    Reset to Socket Auth
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  onClick={handleApplyAuthAndReconnect}
                  disabled={isLoadingDbs}
                  className="h-6 text-[11px] px-3 gap-1"
                >
                  <RotateCw className={`w-3 h-3 ${isLoadingDbs ? 'animate-spin' : ''}`} />
                  <span>Apply & Load DBs</span>
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Database Discovery Diagnostic Banner */}
        {dbError && (
          <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-lg px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <div className="min-w-0">
                <span className="font-semibold">Database discovery note: </span>
                <span className="font-mono text-[11px] break-all text-amber-200/90">{dbError}</span>
                {dbError.toLowerCase().includes('sudo') && (
                  <div className="text-[11px] text-amber-200/80 mt-0.5">
                    Tip: Click <span className="font-semibold">Edit</span> in the server header above and configure <span className="font-semibold">Root Privilege Escalation (Sudo)</span>.
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {!showCreds && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowCreds(true)}
                  className="h-6 text-[11px] px-2 border-amber-500/40 hover:bg-amber-500/20"
                >
                  Configure Auth
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fetchDatabases(true)}
                className="h-6 text-[11px] px-2 border-amber-500/40 hover:bg-amber-500/20"
              >
                Retry
              </Button>
            </div>
          </div>
        )}

        {/* Sub-view Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <Button
              variant={showSidebar ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setShowSidebar((prev) => !prev)}
              className="text-xs h-7 px-2 gap-1"
              title="Toggle Schema Explorer Sidebar"
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </Button>

            <Button
              variant={activeTab === 'query' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setActiveTab('query')}
              className="text-xs h-7 gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Query &amp; Data</span>
            </Button>

            {engine !== 'redis' && (
              <Button
                variant={activeTab === 'structure' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setActiveTab('structure')}
                className="text-xs h-7 gap-1.5"
              >
                <ListTree className="w-3.5 h-3.5" />
                <span>Structure &amp; DDL</span>
              </Button>
            )}

            {(engine === 'postgres' || engine === 'mysql' || engine === 'sqlite') && (
              <>
                <Button
                  variant={activeTab === 'erd' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => {
                    setActiveTab('erd');
                    if (!erdGraph) fetchErdGraph();
                  }}
                  className="text-xs h-7 gap-1.5"
                >
                  <GitFork className="w-3.5 h-3.5" />
                  <span>ER Diagram</span>
                </Button>
                <Button
                  variant={activeTab === 'report' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => {
                    setActiveTab('report');
                    if (!erdGraph) fetchErdGraph();
                  }}
                  className="text-xs h-7 gap-1.5"
                >
                  <GitMerge className="w-3.5 h-3.5 text-emerald-400" />
                  <span>FK Report</span>
                </Button>
                <Button
                  variant={activeTab === 'diff' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => setActiveTab('diff')}
                  className="text-xs h-7 gap-1.5"
                >
                  <Diff className="w-3.5 h-3.5 text-amber-400" />
                  <span>Schema Diff</span>
                </Button>
                <Button
                  variant={activeTab === 'sync_staging' ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => setActiveTab('sync_staging')}
                  className="text-xs h-7 gap-1.5"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Live → Staging</span>
                </Button>
              </>
            )}

            {(engine === 'postgres' || engine === 'mysql' || engine === 'clickhouse') && (
              <Button
                variant={activeTab === 'users' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setActiveTab('users')}
                className="text-xs h-7 gap-1.5"
              >
                <Users className="w-3.5 h-3.5 text-sky-400" />
                <span>Users &amp; Roles</span>
              </Button>
            )}

            {engine === 'redis' && (
              <Button
                variant={activeTab === 'redis_keys' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setActiveTab('redis_keys')}
                className="text-xs h-7 gap-1.5"
              >
                <Key className="w-3.5 h-3.5" />
                <span>Key Browser</span>
              </Button>
            )}

            <Button
              variant={activeTab === 'connections' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setActiveTab('connections')}
              className="text-xs h-7 gap-1.5"
            >
              <Activity className="w-3.5 h-3.5" />
              <span>Active Connections</span>
              {connectionStats && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px] ml-1">
                  {connectionStats.total_connections}
                </Badge>
              )}
            </Button>

            <Button
              variant={activeTab === 'schema' ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setActiveTab('schema')}
              className="text-xs h-7 gap-1.5"
            >
              <TableProperties className="w-3.5 h-3.5" />
              <span>Tables &amp; Schema</span>
              {schemaSummary && (
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px] ml-1">
                  {schemaSummary.total_tables}
                </Badge>
              )}
            </Button>
          </div>

          {/* Direct DbGate Connection Link & Full-Window Studio Toggle */}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant={isFullscreen ? 'default' : 'outline'}
              size="sm"
              onClick={() => setIsFullscreen((v) => !v)}
              className="h-7 text-[11px] gap-1.5"
              title={isFullscreen ? 'Exit Full-Window Studio' : 'Expand to Full-Window Database Studio'}
            >
              {isFullscreen ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              <span>{isFullscreen ? 'Exit Full Window' : 'Full Window'}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDbGateModalOpen(true)}
              className="h-7 text-[11px] gap-1.5 border-indigo-500/40 text-indigo-300 hover:bg-indigo-500/15"
              title="Open 1-Click SSH Tunnel & DbGate Desktop / Web Launcher"
            >
              <Sparkles className="w-3 h-3" />
              <span>Open in DbGate</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Main Body Viewport with Collapsible Schema Explorer Sidebar */}
      <div className="flex-1 flex overflow-hidden min-h-0">
        {showSidebar && (
          <aside className="hidden lg:flex w-64 shrink-0 border-r border-border/60 bg-card/30 flex-col overflow-hidden">
            <div className="px-3 py-2.5 border-b border-border/50 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Schema Explorer
              </span>
              <button
                type="button"
                onClick={() => fetchSchemaTables(true)}
                className="text-muted-foreground hover:text-foreground"
                title="Refresh objects"
              >
                <RotateCw className={`w-3 h-3 ${isLoadingSchema ? 'animate-spin' : ''}`} />
              </button>
            </div>
            <div className="p-2 border-b border-border/40">
              <div className="relative">
                <Search className="w-3 h-3 text-muted-foreground absolute left-2 top-2" />
                <Input
                  value={schemaFilter}
                  onChange={(e) => setSchemaFilter(e.target.value)}
                  placeholder="Filter tables..."
                  className="h-7 pl-7 text-[11px] font-mono bg-background"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {filteredTables.length === 0 ? (
                <p className="text-[11px] text-muted-foreground text-center py-6 px-2">
                  {isLoadingSchema ? 'Loading objects...' : 'No tables loaded yet.'}
                </p>
              ) : (
                filteredTables.map((tbl) => (
                  <div
                    key={`${tbl.schema}.${tbl.name}`}
                    className="group flex items-center justify-between gap-1 px-2 py-1.5 rounded-md hover:bg-muted/40 text-xs font-mono"
                  >
                    <button
                      type="button"
                      onClick={() => handleQuickSelectTable(tbl)}
                      className="flex items-center gap-1.5 min-w-0 flex-1 text-left"
                      title={`Browse top 100 rows of ${tbl.name}`}
                    >
                      <TableProperties className="w-3 h-3 text-indigo-400 shrink-0" />
                      <span className="truncate text-[11px] text-foreground">{tbl.name}</span>
                    </button>
                    <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                      <button
                        type="button"
                        onClick={() => fetchTableStructure(tbl.name, tbl.schema)}
                        className="p-1 rounded hover:bg-background text-muted-foreground hover:text-sky-400"
                        title="Inspect Columns, Indexes, FKs & DDL"
                      >
                        <ListTree className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        )}

      <div className="flex-1 overflow-hidden p-4 min-h-0 flex flex-col">
        {/* ======================================================== */}
        {/* TAB 1: QUERY RUNNER                                       */}
        {/* ======================================================== */}
        {activeTab === 'query' && (
          <div className="flex flex-col h-full gap-3 overflow-hidden">
            {/* Multi-Tab Query Bar */}
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {queryTabs.map((tab) => {
                const active = tab.id === activeQueryTabId;
                return (
                  <div
                    key={tab.id}
                    onClick={() => switchQueryTab(tab.id)}
                    className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs cursor-pointer shrink-0 transition-colors ${
                      active
                        ? 'bg-card border-indigo-500/50 text-foreground font-medium'
                        : 'bg-muted/30 border-border/50 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <FileCode2 className="w-3 h-3 text-indigo-400" />
                    <span className="max-w-[130px] truncate">{tab.title}</span>
                    {queryTabs.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => closeQueryTab(tab.id, e)}
                        className="opacity-60 hover:opacity-100 ml-0.5"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => addQueryTab()}
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground shrink-0"
                title="New Query Tab"
              >
                <Plus className="w-3.5 h-3.5" />
              </Button>
            </div>
            {/* Query Editor Box */}
            <div className="border border-border rounded-lg bg-card overflow-hidden flex flex-col shadow-sm">
              <div className="flex items-center justify-between bg-muted/40 px-3 py-1.5 border-b border-border/60 text-xs">
                <div className="flex items-center gap-2 text-muted-foreground font-mono">
                  <Terminal className="w-3.5 h-3.5 text-primary" />
                  <span>SQL / Command Editor</span>
                  <span className="text-[11px] text-muted-foreground/70 hidden sm:inline">(Press Ctrl+Enter to execute)</span>
                </div>

                <div className="flex items-center gap-2">
                  {/* Snippets Dropdown */}
                  <div className="relative group">
                    <Button variant="outline" size="sm" className="h-6 text-[11px] gap-1 px-2">
                      <Zap className="w-3 h-3 text-amber-400" />
                      <span>Snippets</span>
                    </Button>
                    <div className="absolute right-0 top-full mt-1 w-64 bg-popover border border-border rounded-md shadow-xl py-1 z-30 hidden group-hover:block">
                      <div className="px-3 py-1 text-[10px] uppercase font-semibold text-muted-foreground border-b border-border/50">
                        {engine.toUpperCase()} Quick Snippets
                      </div>
                      {ENGINE_SNIPPETS[engine]?.map((snippet) => (
                        <button
                          key={snippet.name}
                          onClick={() => handleSelectSnippet(snippet)}
                          className="w-full text-left px-3 py-1.5 text-xs hover:bg-muted transition-colors flex flex-col"
                        >
                          <span className="font-medium text-foreground">{snippet.name}</span>
                          <span className="text-[10px] text-muted-foreground truncate">{snippet.description}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Saved Queries Toggle */}
                  <Button
                    variant={showSavedQueries ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => setShowSavedQueries((v) => !v)}
                    className="h-6 text-[11px] gap-1 px-2"
                    title="Cross-server saved queries"
                  >
                    <Bookmark className="w-3 h-3 text-emerald-400" />
                    <span>Saved ({savedQueries.length})</span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleSaveCurrentQuery}
                    className="h-6 text-[11px] gap-1 px-2"
                    title="Save current query"
                  >
                    <BookmarkPlus className="w-3 h-3 text-indigo-400" />
                    <span>Save</span>
                  </Button>

                  {/* History Toggle */}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setShowHistory(!showHistory)}
                    className="h-6 text-[11px] gap-1 px-2"
                  >
                    <History className="w-3 h-3 text-sky-400" />
                    <span>History</span>
                  </Button>

                  {/* Explain Profiler */}
                  {engine !== 'redis' && engine !== 'mongodb' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleExplainQuery}
                      disabled={isExecutingQuery || !isOnline}
                      className="h-6 text-[11px] gap-1 px-2"
                      title="Run EXPLAIN / Query Plan"
                    >
                      <Gauge className="w-3 h-3 text-amber-400" />
                      <span>Explain</span>
                    </Button>
                  )}

                  {/* Format Button */}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={formatSqlQuery}
                    className="h-6 text-[11px] px-2 text-muted-foreground hover:text-foreground"
                    title="Format SQL"
                  >
                    Format
                  </Button>

                  {/* Clear Button */}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => updateActiveQueryText('')}
                    className="h-6 text-[11px] px-2 text-muted-foreground hover:text-foreground"
                  >
                    Clear
                  </Button>

                  {/* Run Button */}
                  <Button
                    size="sm"
                    onClick={() => handleRunQuery()}
                    disabled={isExecutingQuery || !isOnline}
                    className="h-6 text-xs gap-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-medium"
                  >
                    {isExecutingQuery ? (
                      <RotateCw className="w-3 h-3 animate-spin" />
                    ) : (
                      <Play className="w-3 h-3 fill-current" />
                    )}
                    <span>Run Query</span>
                  </Button>
                </div>
              </div>

              {/* Code Textarea + Schema-Aware Autocomplete */}
              <div className="relative">
                <textarea
                  value={queryInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateActiveQueryText(val);
                    const pos = e.target.selectionStart ?? val.length;
                    const before = val.slice(0, pos);
                    const wordMatch = before.match(/([a-zA-Z0-9_]+)$/);
                    if (wordMatch && wordMatch[1].length >= 2) {
                      setAutocompletePrefix(wordMatch[1]);
                      setAutocompleteIdx(0);
                      setAutocompleteOpen(true);
                    } else {
                      setAutocompleteOpen(false);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.ctrlKey && e.code === 'Space') {
                      e.preventDefault();
                      setAutocompletePrefix('');
                      setAutocompleteIdx(0);
                      setAutocompleteOpen((o) => !o);
                      return;
                    }
                    if (autocompleteOpen && autocompleteSuggestions.length > 0) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        setAutocompleteIdx((i) => (i + 1) % autocompleteSuggestions.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        setAutocompleteIdx((i) => (i - 1 + autocompleteSuggestions.length) % autocompleteSuggestions.length);
                        return;
                      }
                      if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey && !e.metaKey)) {
                        e.preventDefault();
                        const chosen = autocompleteSuggestions[autocompleteIdx]?.label;
                        if (chosen) {
                          const target = e.currentTarget;
                          const pos = target.selectionStart ?? queryInput.length;
                          const before = queryInput.slice(0, pos);
                          const after = queryInput.slice(pos);
                          const replacedBefore = autocompletePrefix
                            ? before.replace(new RegExp(`${autocompletePrefix}$`), chosen)
                            : `${before}${chosen}`;
                          updateActiveQueryText(`${replacedBefore}${after}`);
                          setAutocompleteOpen(false);
                        }
                        return;
                      }
                      if (e.key === 'Escape') {
                        setAutocompleteOpen(false);
                        return;
                      }
                    }
                    handleKeyDown(e);
                  }}
                  placeholder={
                    engine === 'redis'
                      ? 'Enter Redis command (e.g. INFO, DBSIZE, SCAN 0 COUNT 50)...'
                      : engine === 'mongodb'
                        ? "Enter MongoDB JS (e.g. return db.getCollection('users').find({}).limit(20);)..."
                        : 'Enter SQL query (Ctrl+Space for autocomplete, Ctrl+Enter to run)...'
                  }
                  rows={4}
                  className="w-full bg-background p-3 text-xs font-mono text-foreground focus:outline-none resize-y min-h-[90px] border-none"
                />
                {autocompleteOpen && autocompleteSuggestions.length > 0 && (
                  <div className="absolute left-3 bottom-2 translate-y-full z-40 w-64 rounded-lg border border-border bg-popover shadow-xl py-1 max-h-52 overflow-y-auto">
                    <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border/50 flex justify-between">
                      <span>Autocomplete</span>
                      <span>Tab / Enter</span>
                    </div>
                    {autocompleteSuggestions.map((item, idx) => (
                      <button
                        key={item.label}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const replaced = autocompletePrefix
                            ? queryInput.replace(new RegExp(`${autocompletePrefix}$`), item.label)
                            : `${queryInput}${item.label}`;
                          updateActiveQueryText(replaced);
                          setAutocompleteOpen(false);
                        }}
                        className={`w-full px-2.5 py-1.5 text-left text-xs font-mono flex items-center justify-between ${
                          idx === autocompleteIdx ? 'bg-indigo-500/20 text-foreground' : 'text-muted-foreground hover:bg-muted/40'
                        }`}
                      >
                        <span className="truncate">{item.label}</span>
                        <Badge variant="outline" className="text-[9px] px-1 py-0 uppercase">
                          {item.kind}
                        </Badge>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Collapsible Saved Queries Shelf */}
              {showSavedQueries && (
                <div className="border-t border-border bg-muted/20 p-2 max-h-40 overflow-y-auto">
                  <div className="flex items-center justify-between mb-1.5 px-1">
                    <span className="text-[11px] font-semibold text-muted-foreground uppercase">
                      Saved Queries (All Servers)
                    </span>
                    <button onClick={() => setShowSavedQueries(false)} className="text-muted-foreground hover:text-foreground">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {savedQueries.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground px-1 py-1">
                      No saved queries yet. Click &ldquo;Save&rdquo; above to bookmark any query.
                    </p>
                  ) : (
                    <div className="space-y-1">
                      {savedQueries.map((sq) => (
                        <div
                          key={sq.id}
                          className="flex items-center justify-between gap-2 text-xs px-2 py-1 rounded hover:bg-muted/60"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              updateActiveQueryText(sq.query);
                              setShowSavedQueries(false);
                            }}
                            className="flex items-center gap-2 min-w-0 flex-1 text-left"
                          >
                            <Badge variant="outline" className="text-[9px] uppercase px-1 shrink-0">
                              {sq.engine}
                            </Badge>
                            <span className="font-medium text-foreground shrink-0">{sq.name}</span>
                            <span className="font-mono text-[11px] text-muted-foreground truncate">{sq.query}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedQuery(sq.id)}
                            className="text-muted-foreground hover:text-rose-400 shrink-0"
                            title="Delete saved query"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Collapsible History Shelf */}
              {showHistory && (
                <div className="border-t border-border bg-muted/20 p-2 max-h-40 overflow-y-auto">
                  <div className="flex items-center justify-between mb-1.5 px-1">
                    <span className="text-[11px] font-semibold text-muted-foreground uppercase">Recent Queries</span>
                    <button
                      onClick={() => setShowHistory(false)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                  {queryHistory.length === 0 ? (
                    <div className="text-xs text-muted-foreground py-2 text-center">No recent queries recorded.</div>
                  ) : (
                    <div className="space-y-1">
                      {queryHistory.map((item) => (
                        <div
                          key={item.id}
                          onClick={() => {
                            setQueryInput(item.query);
                            setShowHistory(false);
                          }}
                          className="flex items-center justify-between p-1.5 text-xs font-mono bg-card hover:bg-muted/60 border border-border/40 rounded cursor-pointer transition-colors"
                        >
                          <span className="truncate max-w-[70%] text-foreground">{item.query}</span>
                          <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                            <span>{item.durationMs}ms</span>
                            <span>{new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Error Banner */}
            {queryError && (
              <div className="bg-destructive/15 border border-destructive/40 text-destructive rounded-lg p-3 text-xs flex items-start gap-2.5 font-mono">
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1 overflow-x-auto whitespace-pre-wrap">{queryError}</div>
              </div>
            )}

            {/* Results Grid Deck */}
            <div className="flex-1 border border-border rounded-lg bg-card overflow-hidden flex flex-col min-h-0">
              {/* Results Top Toolbar */}
              <div className="flex flex-wrap items-center justify-between px-3 py-2 border-b border-border bg-muted/20 gap-2">
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-semibold text-foreground">Results</span>
                  {queryResult && (
                    <>
                      <Badge variant="outline" className="font-mono text-[11px] text-emerald-400 border-emerald-500/30">
                        {queryResult.execution_time_ms} ms
                      </Badge>
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {queryResult.row_count} rows
                      </Badge>
                      {queryResult.affected_rows !== null && (
                        <Badge variant="outline" className="font-mono text-[11px] text-amber-400">
                          {queryResult.affected_rows} affected
                        </Badge>
                      )}
                      {queryResult.is_truncated && (
                        <Badge variant="destructive" className="text-[10px]">
                          Truncated to 1000 rows
                        </Badge>
                      )}
                    </>
                  )}
                </div>

                {queryResult && queryResult.rows.length > 0 && (
                  <div className="flex items-center gap-2">
                    {/* Live Row Filter */}
                    <div className="relative">
                      <Search className="w-3 h-3 absolute left-2 top-2 text-muted-foreground" />
                      <Input
                        placeholder="Quick search..."
                        value={resultFilter}
                        onChange={(e) => {
                          setResultFilter(e.target.value);
                          setCurrentPage(1);
                        }}
                        className="h-7 text-xs pl-7 w-32 sm:w-40 font-mono"
                      />
                    </div>

                    {/* Per-Column Filter Row Toggle */}
                    <Button
                      type="button"
                      variant={showColFilters || activeColFilterCount > 0 ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setShowColFilters((v) => !v)}
                      className="h-7 text-xs gap-1 px-2"
                      title="Toggle DbGate-style per-column filter operators"
                    >
                      <Filter className="w-3 h-3" />
                      <span>Filters</span>
                      {activeColFilterCount > 0 && (
                        <Badge variant="secondary" className="px-1 py-0 text-[9px]">
                          {activeColFilterCount}
                        </Badge>
                      )}
                    </Button>

                    {/* Server-Side WHERE / ORDER BY Pushdown */}
                    {activeTable && (activeColFilterCount > 0 || sortRules.length > 0) && engine !== 'redis' && engine !== 'mongodb' && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={pushFiltersToServer}
                        className="h-7 text-xs gap-1 px-2.5 bg-indigo-600 hover:bg-indigo-500 text-white"
                        title="Re-run query on full remote table using WHERE & ORDER BY"
                      >
                        <Play className="w-3 h-3" />
                        <span>Push to Server</span>
                      </Button>
                    )}

                    {/* Column Visibility Picker */}
                    <div className="relative">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setShowColumnPicker((v) => !v)}
                        className="h-7 text-xs gap-1 px-2"
                        title="Show / hide columns"
                      >
                        <Columns3 className="w-3 h-3" />
                        <span className="hidden sm:inline">
                          Cols ({visibleColumns.length}/{queryResult.columns.length})
                        </span>
                      </Button>
                      {showColumnPicker && (
                        <div className="absolute right-0 top-full mt-1 w-52 rounded-lg border border-border bg-popover shadow-xl p-2 z-30 max-h-60 overflow-y-auto space-y-1">
                          <div className="flex items-center justify-between text-[10px] uppercase text-muted-foreground pb-1 border-b border-border/50">
                            <span>Visible Columns</span>
                            <button
                              type="button"
                              onClick={() => setHiddenCols([])}
                              className="text-indigo-400 hover:underline"
                            >
                              Show All
                            </button>
                          </div>
                          {queryResult.columns.map((c) => {
                            const visible = !hiddenCols.includes(c);
                            return (
                              <label key={c} className="flex items-center gap-2 text-xs font-mono py-0.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={visible}
                                  onChange={() =>
                                    setHiddenCols((prev) =>
                                      visible ? [...prev, c] : prev.filter((x) => x !== c)
                                    )
                                  }
                                />
                                <span className="truncate">{c}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {activeTable && (engine === 'postgres' || engine === 'mysql' || engine === 'sqlite') && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setInsertRowModalOpen(true)}
                        className="h-7 text-xs gap-1 px-2 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15"
                        title={`Insert row into ${activeTable.name}`}
                      >
                        <Plus className="w-3 h-3" />
                        <span>Insert Row</span>
                      </Button>
                    )}

                    {engine !== 'redis' && engine !== 'mongodb' && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setImportModalOpen(true)}
                        className="h-7 text-xs gap-1 px-2"
                        title="Import CSV, JSON, or SQL"
                      >
                        <Upload className="w-3 h-3" />
                        <span className="hidden sm:inline">Import</span>
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant={showChartView ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => setShowChartView((v) => !v)}
                      className="h-7 text-xs gap-1 px-2"
                      title="Toggle quick bar chart"
                    >
                      <BarChart3 className="w-3 h-3" />
                      <span className="hidden sm:inline">Chart</span>
                    </Button>

                    <Button variant="outline" size="sm" onClick={copyResults} className="h-7 text-xs gap-1 px-2.5">
                      <Copy className="w-3 h-3" />
                      <span className="hidden sm:inline">Copy</span>
                    </Button>
                    <Button variant="outline" size="sm" onClick={exportCsv} className="h-7 text-xs gap-1 px-2.5">
                      <Download className="w-3 h-3" />
                      <span>CSV</span>
                    </Button>
                    <Button variant="outline" size="sm" onClick={exportJson} className="h-7 text-xs gap-1 px-2.5">
                      <Download className="w-3 h-3" />
                      <span>JSON</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        if (!queryResult || queryResult.rows.length === 0) return;
                        exportRowsToXlsx(
                          `${selectedDb}_${activeTable?.name || 'query'}_${Date.now()}.xlsx`,
                          visibleColumns,
                          filteredRows,
                          activeTable?.name || 'Results'
                        );
                        toast.success('Exported Excel (.xlsx)');
                      }}
                      className="h-7 text-xs gap-1 px-2.5 border-emerald-500/40 text-emerald-300"
                    >
                      <FileSpreadsheet className="w-3 h-3" />
                      <span>Excel</span>
                    </Button>
                    <Button variant="outline" size="sm" onClick={exportSqlInserts} className="h-7 text-xs gap-1 px-2.5">
                      <Download className="w-3 h-3" />
                      <span>SQL</span>
                    </Button>
                  </div>
                )}
              </div>

              {/* Data Table + Optional Row Detail Inspector */}
              <div className="flex-1 flex overflow-hidden min-h-0 bg-background/50">
              <div
                tabIndex={0}
                onKeyDown={(e) => {
                  const tag = (e.target as HTMLElement)?.tagName;
                  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
                  if (!queryResult || filteredRows.length === 0) return;

                  const curCol = selectedCellRange?.col || selectedSummaryCol || visibleColumns[0];
                  const curEnd = selectedCellRange?.endRow ?? 0;
                  const curStart = selectedCellRange?.startRow ?? 0;

                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const nextEnd = Math.min(filteredRows.length - 1, curEnd + 1);
                    setSelectedSummaryCol(curCol);
                    setSelectedCellRange(
                      e.shiftKey
                        ? { col: curCol, startRow: curStart, endRow: nextEnd }
                        : { col: curCol, startRow: nextEnd, endRow: nextEnd }
                    );
                    setInspectedRow(filteredRows[nextEnd]);
                    const targetPage = Math.floor(nextEnd / pageSize) + 1;
                    if (targetPage !== currentPage) setCurrentPage(targetPage);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    const nextEnd = Math.max(0, curEnd - 1);
                    setSelectedSummaryCol(curCol);
                    setSelectedCellRange(
                      e.shiftKey
                        ? { col: curCol, startRow: curStart, endRow: nextEnd }
                        : { col: curCol, startRow: nextEnd, endRow: nextEnd }
                    );
                    setInspectedRow(filteredRows[nextEnd]);
                    const targetPage = Math.floor(nextEnd / pageSize) + 1;
                    if (targetPage !== currentPage) setCurrentPage(targetPage);
                  } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const idx = visibleColumns.indexOf(curCol);
                    if (idx < 0) return;
                    const nextIdx =
                      e.key === 'ArrowRight'
                        ? Math.min(visibleColumns.length - 1, idx + 1)
                        : Math.max(0, idx - 1);
                    const nextCol = visibleColumns[nextIdx];
                    setSelectedSummaryCol(nextCol);
                    setSelectedCellRange({ col: nextCol, startRow: curEnd, endRow: curEnd });
                  } else if (e.key === 'F2' && activeTable && (engine === 'postgres' || engine === 'mysql' || engine === 'sqlite')) {
                    e.preventDefault();
                    const rowObj = filteredRows[curEnd];
                    if (rowObj) {
                      const raw = rowObj[curCol];
                      setInlineEditTarget({ rowIdx: curEnd, col: curCol, row: rowObj });
                      setInlineEditValue(raw === null || raw === undefined ? 'NULL' : String(raw));
                    }
                  }
                }}
                className="flex-1 overflow-auto min-h-0 focus:outline-none"
              >
                {!queryResult && !isExecutingQuery && (
                  <div className="h-full flex flex-col items-center justify-center text-muted-foreground p-6 text-center">
                    <Database className="w-10 h-10 mb-2 opacity-30 text-primary" />
                    <p className="text-sm font-medium">Ready to execute query</p>
                    <p className="text-xs text-muted-foreground/70 max-w-sm mt-1">
                      Type your SQL query or select an engine snippet above and click <strong>Run Query</strong> (or press Ctrl+Enter).
                    </p>
                  </div>
                )}

                {isExecutingQuery && (
                  <div className="h-full flex flex-col items-center justify-center text-muted-foreground p-6">
                    <RotateCw className="w-8 h-8 animate-spin text-primary mb-3" />
                    <p className="text-xs font-mono">Executing query on remote server...</p>
                  </div>
                )}

                {queryResult && queryResult.rows.length === 0 && !isExecutingQuery && (
                  <div className="h-full flex flex-col items-center justify-center text-muted-foreground p-6 text-center">
                    <CheckCircle2 className="w-8 h-8 mb-2 text-emerald-400 opacity-60" />
                    <p className="text-xs font-mono">Query executed successfully (0 rows returned)</p>
                  </div>
                )}

                {queryResult && queryResult.rows.length > 0 && !isExecutingQuery && showChartView && (
                  <QuickResultChart result={queryResult} rows={filteredRows} />
                )}

                {queryResult && queryResult.rows.length > 0 && !isExecutingQuery && !showChartView && (
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-card sticky top-0 z-20 border-b border-border shadow-sm">
                      <tr>
                        <th className="py-2 px-3 text-[10px] text-muted-foreground font-mono w-12 border-r border-border/50 text-right">#</th>
                        {visibleColumns.map((col: string) => {
                          const sortIndex = sortRules.findIndex((r) => r.col === col);
                          const sortRule = sortIndex >= 0 ? sortRules[sortIndex] : null;
                          return (
                            <th
                              key={col}
                              onClick={(e) => toggleSortColumn(col, e.shiftKey)}
                              title="Click to sort (Shift+Click for multi-column sort)"
                              className="py-2 px-3 font-semibold text-foreground border-r border-border/50 whitespace-nowrap cursor-pointer hover:bg-muted select-none"
                            >
                              <span className="inline-flex items-center gap-1.5">
                                <span>{col}</span>
                                {sortRule ? (
                                  <span className="text-[10px] font-mono text-indigo-400">
                                    {sortRules.length > 1 ? sortIndex + 1 : ''}
                                    {sortRule.dir === 'asc' ? '▲' : '▼'}
                                  </span>
                                ) : (
                                  <ArrowUpDown className="w-3 h-3 opacity-30" />
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedCellRange(null);
                                    setSelectedSummaryCol((prev) => (prev === col ? null : col));
                                  }}
                                  className={`ml-0.5 px-1 rounded text-[10px] font-mono transition-colors ${
                                    selectedSummaryCol === col && !selectedCellRange
                                      ? 'bg-emerald-500/25 text-emerald-300'
                                      : 'text-muted-foreground/60 hover:text-emerald-300 hover:bg-muted'
                                  }`}
                                  title={`Auto Sum / Avg / Min / Max / Count for ${col}`}
                                >
                                  Σ
                                </button>
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                      {showColFilters && (
                        <tr className="bg-background/90 border-t border-border/50">
                          <th className="py-1 px-2 text-center border-r border-border/50">
                            {activeColFilterCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setColFilters({})}
                                className="text-[10px] text-rose-400 hover:underline"
                                title="Clear all column filters"
                              >
                                ×
                              </button>
                            )}
                          </th>
                          {visibleColumns.map((col: string) => {
                            const f = colFilters[col] || { op: 'contains', value: '' };
                            return (
                              <th key={`flt-${col}`} className="py-1 px-1.5 border-r border-border/50 font-normal">
                                <div className="flex items-center gap-1 min-w-[120px]">
                                  <select
                                    value={f.op}
                                    onChange={(e) =>
                                      setColFilters((prev) => ({
                                        ...prev,
                                        [col]: { ...f, op: e.target.value as any },
                                      }))
                                    }
                                    className="h-6 rounded border border-border bg-background text-[10px] font-mono px-1 text-muted-foreground"
                                  >
                                    <option value="contains">~</option>
                                    <option value="eq">=</option>
                                    <option value="neq">!=</option>
                                    <option value="starts">^</option>
                                    <option value="gt">&gt;</option>
                                    <option value="lt">&lt;</option>
                                    <option value="range">⇄ Range</option>
                                    <option value="isnull">∅</option>
                                    <option value="notnull">!∅</option>
                                  </select>
                                  {f.op === 'range' ? (
                                    <div className="flex items-center gap-1 min-w-[170px]">
                                      <input
                                        value={f.value}
                                        onChange={(e) => {
                                          setColFilters((prev) => ({
                                            ...prev,
                                            [col]: { ...f, value: e.target.value },
                                          }));
                                          setCurrentPage(1);
                                        }}
                                        placeholder="From (YYYY-MM-DD)"
                                        className="h-6 w-full rounded border border-border bg-background px-1 text-[10px] font-mono text-foreground focus:outline-none focus:border-indigo-500"
                                      />
                                      <span className="text-[10px] text-muted-foreground">–</span>
                                      <input
                                        value={f.valueTo || ''}
                                        onChange={(e) => {
                                          setColFilters((prev) => ({
                                            ...prev,
                                            [col]: { ...f, valueTo: e.target.value },
                                          }));
                                          setCurrentPage(1);
                                        }}
                                        placeholder="To"
                                        className="h-6 w-full rounded border border-border bg-background px-1 text-[10px] font-mono text-foreground focus:outline-none focus:border-indigo-500"
                                      />
                                    </div>
                                  ) : (
                                    f.op !== 'isnull' &&
                                    f.op !== 'notnull' && (
                                      <input
                                        value={f.value}
                                        onChange={(e) => {
                                          setColFilters((prev) => ({
                                            ...prev,
                                            [col]: { ...f, value: e.target.value },
                                          }));
                                          setCurrentPage(1);
                                        }}
                                        placeholder="filter..."
                                        className="h-6 w-full rounded border border-border bg-background px-1.5 text-[10px] font-mono text-foreground focus:outline-none focus:border-indigo-500"
                                      />
                                    )
                                  )}
                                </div>
                              </th>
                            );
                          })}
                        </tr>
                      )}
                    </thead>
                    <tbody className="divide-y divide-border/40 font-mono text-[11px]">
                      {paginatedRows.map((row: Record<string, any>, idx: number) => {
                        const rowNum = (currentPage - 1) * pageSize + idx + 1;
                        return (
                          <tr
                            key={idx}
                            onClick={() => setInspectedRow(row)}
                            className={`hover:bg-muted/40 transition-colors cursor-pointer ${
                              inspectedRow === row ? 'bg-indigo-500/15' : ''
                            }`}
                          >
                            <td className="py-1.5 px-3 text-[10px] text-muted-foreground/70 border-r border-border/40 text-right select-none">
                              {rowNum}
                            </td>
                            {visibleColumns.map((col: string) => {
                              const cellVal = row[col];
                              const isNull = cellVal === null || cellVal === undefined;
                              const globalRowIdx = (currentPage - 1) * pageSize + idx;
                              const isCellSelected =
                                (selectedSummaryCol === col && !selectedCellRange) ||
                                (selectedCellRange?.col === col &&
                                  globalRowIdx >= Math.min(selectedCellRange.startRow, selectedCellRange.endRow) &&
                                  globalRowIdx <= Math.max(selectedCellRange.startRow, selectedCellRange.endRow));
                              const isActiveAnchorCell =
                                selectedCellRange?.col === col && selectedCellRange?.endRow === globalRowIdx;
                              const isFillTarget =
                                fillDragState?.col === col &&
                                globalRowIdx > fillDragState.sourceRowIdx &&
                                globalRowIdx <= fillDragState.targetEndRowIdx;
                              const isEditingThis =
                                inlineEditTarget?.rowIdx === globalRowIdx && inlineEditTarget?.col === col;
                              const canInlineEdit =
                                Boolean(activeTable) &&
                                (engine === 'postgres' || engine === 'mysql' || engine === 'sqlite');

                              return (
                                <td
                                  key={col}
                                  onMouseDown={(e) => {
                                    if (isEditingThis) return;
                                    setIsDraggingCells(true);
                                    if (e.shiftKey && selectedSummaryCol === col) {
                                      const anchor = selectedCellRange?.startRow ?? globalRowIdx;
                                      setSelectedCellRange({ col, startRow: anchor, endRow: globalRowIdx });
                                    } else {
                                      setSelectedSummaryCol(col);
                                      setSelectedCellRange({ col, startRow: globalRowIdx, endRow: globalRowIdx });
                                    }
                                  }}
                                  onMouseEnter={() => {
                                    if (fillDragState && fillDragState.col === col && globalRowIdx >= fillDragState.sourceRowIdx) {
                                      setFillDragState((prev) =>
                                        prev ? { ...prev, targetEndRowIdx: globalRowIdx } : null
                                      );
                                      return;
                                    }
                                    if (isDraggingCells && selectedCellRange?.col === col) {
                                      setSelectedCellRange((prev) =>
                                        prev ? { ...prev, endRow: globalRowIdx } : null
                                      );
                                    }
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    if (!canInlineEdit) return;
                                    setInlineEditTarget({ rowIdx: globalRowIdx, col, row });
                                    setInlineEditValue(isNull ? 'NULL' : String(cellVal));
                                  }}
                                  className={`relative py-1.5 px-3 border-r border-border/40 max-w-xs truncate whitespace-nowrap select-none ${
                                    isActiveAnchorCell
                                      ? 'bg-emerald-500/20 ring-1 ring-inset ring-emerald-400'
                                      : isCellSelected
                                        ? 'bg-emerald-500/10'
                                        : ''
                                  } ${isFillTarget ? 'ring-1 ring-dashed ring-emerald-400 bg-emerald-500/15' : ''}`}
                                >
                                  {isEditingThis ? (
                                    <input
                                      autoFocus
                                      value={inlineEditValue}
                                      onChange={(e) => setInlineEditValue(e.target.value)}
                                      onKeyDown={(e) => {
                                        e.stopPropagation();
                                        if (e.key === 'Enter') {
                                          handleUpdateRowCell(row, col, inlineEditValue);
                                        } else if (e.key === 'Escape') {
                                          setInlineEditTarget(null);
                                        }
                                      }}
                                      onBlur={() => setInlineEditTarget(null)}
                                      className="w-full h-6 px-1.5 -my-1 rounded border border-emerald-400 bg-background text-foreground font-mono text-[11px] focus:outline-none"
                                    />
                                  ) : isNull ? (
                                    <span className="text-muted-foreground/40 italic">NULL</span>
                                  ) : typeof cellVal === 'boolean' ? (
                                    <span className={cellVal ? 'text-emerald-400' : 'text-rose-400'}>
                                      {cellVal ? 'TRUE' : 'FALSE'}
                                    </span>
                                  ) : (
                                    <span>{String(cellVal)}</span>
                                  )}

                                  {/* Excel-style Bottom-Right Fill Handle to clone value down */}
                                  {isActiveAnchorCell && canInlineEdit && !isEditingThis && (
                                    <div
                                      onMouseDown={(e) => {
                                        e.stopPropagation();
                                        e.preventDefault();
                                        setFillDragState({
                                          col,
                                          sourceRowIdx: globalRowIdx,
                                          targetEndRowIdx: globalRowIdx,
                                          sourceVal: cellVal,
                                        });
                                      }}
                                      title="Drag down to clone this cell value to rows below"
                                      className="absolute bottom-0 right-0 w-2 h-2 bg-emerald-400 border border-background cursor-crosshair z-10 hover:scale-125 transition-transform"
                                    />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              {inspectedRow && (
                <div className="w-80 shrink-0 border-l border-border bg-card/80 flex flex-col overflow-hidden">
                  <div className="px-3 py-2 border-b border-border flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">Row / JSON Inspector</span>
                    <button
                      type="button"
                      onClick={() => setInspectedRow(null)}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs">
                    {Object.entries(inspectedRow).map(([k, v]) => {
                      let formatted = v === null || v === undefined ? 'NULL' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v);
                      if (typeof v === 'string' && (v.startsWith('{') || v.startsWith('['))) {
                        try {
                          formatted = JSON.stringify(JSON.parse(v), null, 2);
                        } catch {
                          // keep raw
                        }
                      }
                      return (
                        <div key={k} className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[11px] font-semibold text-sky-400">{k}</span>
                            <div className="flex items-center gap-2">
                              {activeTable && (engine === 'postgres' || engine === 'mysql' || engine === 'sqlite') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingCellKey(k);
                                    setEditingCellDraft(v === null || v === undefined ? 'NULL' : String(v));
                                  }}
                                  className="text-[10px] text-indigo-400 hover:underline"
                                >
                                  Edit
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(formatted);
                                  toast.success(`Copied ${k}`);
                                }}
                                className="text-[10px] text-muted-foreground hover:text-foreground"
                              >
                                Copy
                              </button>
                            </div>
                          </div>
                          {editingCellKey === k ? (
                            <div className="space-y-1.5">
                              <Input
                                value={editingCellDraft}
                                onChange={(e) => setEditingCellDraft(e.target.value)}
                                className="h-7 text-[11px] font-mono bg-background"
                              />
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => handleUpdateInspectedCell(k, editingCellDraft)}
                                  className="h-6 text-[10px] px-2 bg-emerald-600 hover:bg-emerald-500 text-white"
                                >
                                  Save (UPDATE)
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setEditingCellKey(null)}
                                  className="h-6 text-[10px] px-2"
                                >
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <pre className="rounded bg-black/40 border border-border/60 p-2 font-mono text-[11px] text-foreground whitespace-pre-wrap break-all max-h-40 overflow-auto">
                              {formatted}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {activeTable && (engine === 'postgres' || engine === 'mysql' || engine === 'sqlite') && (
                    <div className="p-2.5 border-t border-border flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleDeleteInspectedRow}
                        className="h-7 text-[11px] gap-1 border-rose-500/40 text-rose-400 hover:bg-rose-500/15"
                      >
                        <Trash2 className="w-3 h-3" />
                        Delete Row
                      </Button>
                    </div>
                  )}
                </div>
              )}
              </div>

              {/* Excel / DbGate Auto-Summary Status Bar */}
              {queryResult && filteredRows.length > 0 && !showChartView && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-border bg-muted/30 text-[11px] font-mono">
                  {columnSummaryStats ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Badge variant="outline" className="text-[10px] border-emerald-500/40 text-emerald-300">
                        Σ {columnSummaryStats.scopeLabel}
                      </Badge>
                      <span className="text-muted-foreground">
                        Count: <strong className="text-foreground">{columnSummaryStats.count.toLocaleString()}</strong>
                      </span>
                      <span className="text-muted-foreground">
                        Non-Null: <strong className="text-foreground">{columnSummaryStats.nonNull.toLocaleString()}</strong>
                      </span>
                      <span className="text-muted-foreground">
                        Distinct: <strong className="text-foreground">{columnSummaryStats.distinct.toLocaleString()}</strong>
                      </span>
                      {columnSummaryStats.sum !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(String(columnSummaryStats.sum));
                            toast.success('Copied Sum');
                          }}
                          className="text-muted-foreground hover:text-foreground"
                          title="Click to copy Sum"
                        >
                          Sum: <strong className="text-emerald-400">{columnSummaryStats.sum.toLocaleString()}</strong>
                        </button>
                      )}
                      {columnSummaryStats.avg !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(String(Number(columnSummaryStats.avg!.toFixed(4))));
                            toast.success('Copied Avg');
                          }}
                          className="text-muted-foreground hover:text-foreground"
                          title="Click to copy Avg"
                        >
                          Avg: <strong className="text-sky-400">{Number(columnSummaryStats.avg.toFixed(2)).toLocaleString()}</strong>
                        </button>
                      )}
                      {columnSummaryStats.min !== null && (
                        <span className="text-muted-foreground">
                          Min: <strong className="text-foreground">{columnSummaryStats.min}</strong>
                        </span>
                      )}
                      {columnSummaryStats.max !== null && (
                        <span className="text-muted-foreground">
                          Max: <strong className="text-foreground">{columnSummaryStats.max}</strong>
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-muted-foreground">
                      Tip: Click any cell (Shift+Click for range) or <strong className="text-emerald-400">Σ</strong> on a column header for auto Sum, Avg, Min, Max &amp; Count.
                    </span>
                  )}
                  {columnSummaryStats && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSummaryCol(null);
                        setSelectedCellRange(null);
                      }}
                      className="text-[10px] text-muted-foreground hover:text-foreground"
                    >
                      Clear selection
                    </button>
                  )}
                </div>
              )}

              {/* Pagination Footer */}
              {queryResult && filteredRows.length > pageSize && (
                <div className="flex items-center justify-between px-3 py-2 border-t border-border bg-card text-xs">
                  <span className="text-muted-foreground text-[11px]">
                    Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, filteredRows.length)} of {filteredRows.length} rows
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage((p: number) => Math.max(1, p - 1))}
                      disabled={currentPage <= 1}
                      className="h-6 text-xs px-2"
                    >
                      Previous
                    </Button>
                    <span className="text-[11px] px-2 font-mono">{currentPage} / {totalPages}</span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage((p: number) => Math.min(totalPages, p + 1))}
                      disabled={currentPage >= totalPages}
                      className="h-6 text-xs px-2"
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 2: ACTIVE CONNECTIONS                                 */}
        {/* ======================================================== */}
        {activeTab === 'connections' && (
          <div className="flex flex-col h-full gap-3 overflow-hidden">
            {/* Top Stat Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-card border border-border p-3 rounded-lg flex items-center justify-between">
                <div>
                  <span className="text-[11px] text-muted-foreground font-medium">Total Connections</span>
                  <div className="text-xl font-bold font-mono text-foreground mt-0.5">
                    {connectionStats?.total_connections ?? 0}
                  </div>
                </div>
                <Layers className="w-6 h-6 text-primary opacity-60" />
              </div>

              <div className="bg-card border border-border p-3 rounded-lg flex items-center justify-between">
                <div>
                  <span className="text-[11px] text-muted-foreground font-medium">Active Running</span>
                  <div className="text-xl font-bold font-mono text-emerald-400 mt-0.5">
                    {connectionStats?.active_connections ?? 0}
                  </div>
                </div>
                <Activity className="w-6 h-6 text-emerald-400 opacity-60" />
              </div>

              <div className="bg-card border border-border p-3 rounded-lg flex items-center justify-between">
                <div>
                  <span className="text-[11px] text-muted-foreground font-medium">Idle / Sleeping</span>
                  <div className="text-xl font-bold font-mono text-muted-foreground mt-0.5">
                    {connectionStats?.idle_connections ?? 0}
                  </div>
                </div>
                <Clock className="w-6 h-6 text-muted-foreground opacity-60" />
              </div>

              <div className="bg-card border border-border p-3 rounded-lg flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground font-medium">Max Limit</span>
                  <span className="text-xs font-mono font-bold text-foreground">
                    {connectionStats?.max_connections_limit ? `${connectionStats.max_connections_limit}` : 'Unlimited'}
                  </span>
                </div>
                {connectionStats?.max_connections_limit && (
                  <div className="w-full bg-muted rounded-full h-1.5 mt-2 overflow-hidden">
                    <div 
                      className="bg-primary h-1.5 rounded-full"
                      style={{ width: `${Math.min(100, ((connectionStats.total_connections / connectionStats.max_connections_limit) * 100))}%` }}
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Filter & Refresh Controls */}
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
                <Input
                  placeholder="Filter by PID, user, client IP, or query..."
                  value={connectionFilter}
                  onChange={(e) => setConnectionFilter(e.target.value)}
                  className="h-8 text-xs pl-8 font-mono"
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground bg-muted/40 px-2.5 py-1 rounded-md border border-border/50">
                  <span>Auto-Refresh:</span>
                  <select
                    value={autoRefreshInterval}
                    onChange={(e) => setAutoRefreshInterval(Number(e.target.value))}
                    className="bg-transparent font-medium text-foreground cursor-pointer focus:outline-none"
                  >
                    <option value={0} className="bg-popover">Off</option>
                    <option value={3} className="bg-popover">3s</option>
                    <option value={5} className="bg-popover">5s</option>
                    <option value={10} className="bg-popover">10s</option>
                  </select>
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fetchConnections(true)}
                  disabled={isLoadingConnections}
                  className="h-8 text-xs gap-1.5"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isLoadingConnections ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </Button>
              </div>
            </div>

            {connectionsError && (
              <div className="bg-destructive/15 border border-destructive/40 text-destructive rounded-lg p-3 text-xs flex flex-wrap items-center justify-between gap-2 font-mono">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="whitespace-pre-wrap break-all">{connectionsError}</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowCreds(true)}
                  className="h-6 text-[11px] px-2 font-sans shrink-0"
                >
                  Configure Auth
                </Button>
              </div>
            )}

            {/* Connections Table */}
            <div className="flex-1 border border-border rounded-lg bg-card overflow-auto min-h-0">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-muted/80 sticky top-0 z-10 border-b border-border">
                  <tr>
                    <th className="py-2 px-3 font-semibold text-foreground w-20">ID / PID</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-28">Database</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-24">User</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-36">Client Addr</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-24">State</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-20">Duration</th>
                    <th className="py-2 px-3 font-semibold text-foreground">Current Query / Command</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-20 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 font-mono text-[11px]">
                  {filteredConnections.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-muted-foreground">
                        No active connections matching current criteria.
                      </td>
                    </tr>
                  ) : (
                    filteredConnections.map((conn) => {
                      const isActive = conn.state.toLowerCase().includes('active') || conn.state.toLowerCase().includes('query');
                      return (
                        <tr key={conn.id} className="hover:bg-muted/40 transition-colors">
                          <td className="py-2 px-3 font-bold text-foreground">{conn.id}</td>
                          <td className="py-2 px-3 text-muted-foreground">{conn.database || '-'}</td>
                          <td className="py-2 px-3 text-foreground">{conn.user || '-'}</td>
                          <td className="py-2 px-3 text-muted-foreground truncate max-w-[120px]">{conn.client_addr}</td>
                          <td className="py-2 px-3">
                            <Badge
                              variant="outline"
                              className={`text-[10px] uppercase font-mono ${
                                isActive
                                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                                  : 'bg-muted text-muted-foreground border-border/50'
                              }`}
                            >
                              {conn.state || 'idle'}
                            </Badge>
                          </td>
                          <td className="py-2 px-3 text-muted-foreground">{conn.duration_seconds}s</td>
                          <td className="py-2 px-3 text-foreground/90 max-w-md truncate" title={conn.query}>
                            {conn.query || <span className="text-muted-foreground/40 italic">idle</span>}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleKillConnection(conn.id)}
                              disabled={killingConnId === conn.id}
                              className="h-6 px-2 text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 text-xs"
                            >
                              <Trash2 className="w-3 h-3 mr-1" />
                              Kill
                            </Button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 3: TABLES & SCHEMA EXPLORER                           */}
        {/* ======================================================== */}
        {activeTab === 'schema' && (
          <div className="flex flex-col h-full gap-3 overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
                <Input
                  placeholder="Filter tables by name or schema..."
                  value={schemaFilter}
                  onChange={(e) => setSchemaFilter(e.target.value)}
                  className="h-8 text-xs pl-8 font-mono"
                />
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fetchSchemaTables(true)}
                  disabled={isLoadingSchema}
                  className="h-8 text-xs gap-1.5"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isLoadingSchema ? 'animate-spin' : ''}`} />
                  <span>Refresh Tables</span>
                </Button>
              </div>
            </div>

            {schemaError && (
              <div className="bg-destructive/15 border border-destructive/40 text-destructive rounded-lg p-3 text-xs flex flex-wrap items-center justify-between gap-2 font-mono">
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="whitespace-pre-wrap break-all">{schemaError}</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowCreds(true)}
                  className="h-6 text-[11px] px-2 font-sans shrink-0"
                >
                  Configure Auth
                </Button>
              </div>
            )}

            {/* Keyspaces Banner for Redis */}
            {schemaSummary?.keyspaces && schemaSummary.keyspaces.length > 0 && (
              <div className="bg-muted/30 border border-border p-3 rounded-lg">
                <span className="text-xs font-semibold text-foreground uppercase tracking-wide">Redis Keyspaces</span>
                <div className="flex flex-wrap gap-2 mt-2">
                  {schemaSummary.keyspaces.map((ks: string) => (
                    <Badge key={ks} variant="secondary" className="font-mono text-xs py-1 px-2.5">
                      {ks}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* Tables Grid */}
            <div className="flex-1 border border-border rounded-lg bg-card overflow-auto min-h-0">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-muted/80 sticky top-0 z-10 border-b border-border">
                  <tr>
                    <th className="py-2 px-3 font-semibold text-foreground">Table Name</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-28">Schema</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-28">Total Disk Size</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-32">Est. Rows</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-28">Type</th>
                    <th className="py-2 px-3 font-semibold text-foreground w-28 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/40 font-mono text-[11px]">
                  {filteredTables.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-muted-foreground">
                        {isLoadingSchema ? 'Loading database schema tables...' : 'No tables found in this database.'}
                      </td>
                    </tr>
                  ) : (
                    filteredTables.map((tbl: DatabaseTableInfo) => (
                      <tr key={`${tbl.schema}.${tbl.name}`} className="hover:bg-muted/40 transition-colors">
                        <td className="py-2 px-3 font-semibold text-foreground flex items-center gap-2">
                          <TableProperties className="w-3.5 h-3.5 text-primary opacity-70 shrink-0" />
                          <span>{tbl.name}</span>
                        </td>
                        <td className="py-2 px-3 text-muted-foreground">{tbl.schema}</td>
                        <td className="py-2 px-3 font-medium text-emerald-400">{tbl.total_size_pretty}</td>
                        <td className="py-2 px-3 text-muted-foreground">{tbl.row_estimate.toLocaleString()}</td>
                        <td className="py-2 px-3">
                          <Badge variant="outline" className="text-[10px] font-mono">
                            {tbl.table_type}
                          </Badge>
                        </td>
                        <td className="py-2 px-3 text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleQuickSelectTable(tbl)}
                            className="h-6 text-[11px] px-2 gap-1"
                          >
                            <Play className="w-2.5 h-2.5 fill-current text-primary" />
                            <span>SELECT</span>
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 4: STRUCTURE & DDL INSPECTOR                         */}
        {/* ======================================================== */}
        {activeTab === 'structure' && (
          <div className="flex-1 overflow-auto min-h-0">
            <TableStructureView
              structure={tableStructure}
              loading={loadingStructure}
              error={structureError}
              onBrowseTable={(tName, tSchema) =>
                handleQuickSelectTable({
                  name: tName,
                  schema: tSchema || 'public',
                  row_estimate: 0,
                  total_size_pretty: '',
                  table_type: 'BASE TABLE',
                })
              }
              onInspectTable={(tName, tSchema) => fetchTableStructure(tName, tSchema)}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 5: ER DIAGRAM                                        */}
        {/* ======================================================== */}
        {activeTab === 'erd' && (
          <div className="flex-1 overflow-auto min-h-0">
            <DatabaseErdView
              erd={erdGraph}
              loading={loadingErd}
              error={erdError}
              onRefresh={fetchErdGraph}
              onInspectTable={(tName, tSchema) => fetchTableStructure(tName, tSchema)}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 6: REDIS KEY BROWSER                                 */}
        {/* ======================================================== */}
        {activeTab === 'redis_keys' && engine === 'redis' && (
          <div className="flex-1 overflow-auto min-h-0">
            <RedisKeyBrowser
              serverId={serverId}
              database={selectedDb}
              credentials={buildCurrentCreds()}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 7: RELATIONAL CONSTRAINT REPORT BUILDER               */}
        {/* ======================================================== */}
        {activeTab === 'report' && (
          <div className="flex-1 overflow-auto min-h-0">
            <RelationalReportBuilder
              serverId={serverId}
              engine={engine}
              database={selectedDb}
              credentials={buildCurrentCreds()}
              erd={erdGraph}
              loadingErd={loadingErd}
              onLoadErd={fetchErdGraph}
              onOpenSqlInTab={(title, sql) => {
                const id = addQueryTab(title, sql, 'query', null);
                setActiveTab('query');
                handleRunQuery(sql, id);
              }}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 8: SCHEMA DIFF & MIGRATION GENERATOR                  */}
        {/* ======================================================== */}
        {activeTab === 'diff' && (
          <div className="flex-1 overflow-auto min-h-0">
            <SchemaDiffView
              serverId={serverId}
              engine={engine}
              currentDb={selectedDb}
              availableDbs={availableDbs}
              credentials={buildCurrentCreds()}
              onOpenSqlInTab={(title, sql) => {
                addQueryTab(title, sql, 'query', null);
                setActiveTab('query');
              }}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 9: DATABASE USERS & ROLES                             */}
        {/* ======================================================== */}
        {activeTab === 'users' && (
          <div className="flex-1 overflow-auto min-h-0">
            <DbUsersRolesView
              serverId={serverId}
              engine={engine}
              database={selectedDb}
              credentials={buildCurrentCreds()}
              onRunMutation={executeMutationAndRefresh}
            />
          </div>
        )}

        {/* ======================================================== */}
        {/* TAB 10: 1-CLICK LIVE -> STAGING DATABASE SYNC             */}
        {/* ======================================================== */}
        {activeTab === 'sync_staging' && (
          <div className="flex-1 overflow-auto min-h-0">
            <LiveToStagingSyncView
              serverId={serverId}
              engine={engine}
              currentDb={selectedDb}
              credentials={buildCurrentCreds()}
            />
          </div>
        )}
      </div>
      </div>

      <DbGateLauncherModal
        open={dbGateModalOpen}
        onOpenChange={setDbGateModalOpen}
        serverId={serverId}
        engine={engine}
        database={selectedDb}
        credentials={buildCurrentCreds()}
      />

      {activeTable && (
        <InsertRowModal
          open={insertRowModalOpen}
          onOpenChange={setInsertRowModalOpen}
          engine={engine}
          tableName={activeTable.name}
          tableSchema={activeTable.schema}
          columns={queryResult?.columns || []}
          onExecuteSql={executeMutationAndRefresh}
        />
      )}

      <ImportDataModal
        open={importModalOpen}
        onOpenChange={setImportModalOpen}
        engine={engine}
        tableName={activeTable?.name}
        tableSchema={activeTable?.schema}
        onExecuteSql={executeMutationAndRefresh}
      />
    </div>
  );
};
