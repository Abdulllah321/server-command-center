import React, { useEffect, useState } from 'react';
import { Loader2, RefreshCw, Shield, UserPlus, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { executeDatabaseQuery } from '@/lib/tauri-client';
import type { DatabaseCredentials, DatabaseEngine, DatabaseQueryResult } from '@/types';
import { toast } from 'sonner';

interface DbUsersRolesViewProps {
  serverId: string;
  engine: DatabaseEngine;
  database: string;
  credentials?: DatabaseCredentials;
  onRunMutation: (sql: string) => Promise<void>;
}

export const DbUsersRolesView: React.FC<DbUsersRolesViewProps> = ({
  serverId,
  engine,
  database,
  credentials,
  onRunMutation,
}) => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DatabaseQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newUser, setNewUser] = useState('');
  const [newPass, setNewPass] = useState('');
  const [creating, setCreating] = useState(false);

  const loadUsers = async () => {
    if (engine !== 'postgres' && engine !== 'mysql' && engine !== 'clickhouse') return;
    setLoading(true);
    setError(null);
    const sql =
      engine === 'postgres'
        ? `SELECT rolname AS role_name, rolsuper AS is_superuser, rolcanlogin AS can_login, rolcreatedb AS create_db, rolcreaterole AS create_role, rolconnlimit AS conn_limit FROM pg_roles WHERE rolname NOT LIKE 'pg_%' ORDER BY rolsuper DESC, rolname;`
        : engine === 'mysql'
          ? `SELECT User AS user_name, Host AS host, Super_priv AS superuser, Grant_priv AS grant_priv, account_locked FROM mysql.user ORDER BY User;`
          : `SELECT name, storage, auth_type FROM system.users ORDER BY name`;
    try {
      const res = await executeDatabaseQuery({
        serverId,
        engine,
        database,
        query: sql,
        credentials,
        safeMode: true,
      });
      setResult(res);
    } catch (err: any) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, engine, database]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const u = newUser.trim().replace(/[^a-zA-Z0-9_]/g, '');
    if (!u || !newPass.trim()) {
      toast.error('Username and password are required');
      return;
    }
    const pEsc = newPass.replace(/'/g, "''");
    const sql =
      engine === 'postgres'
        ? `CREATE ROLE "${u}" WITH LOGIN PASSWORD '${pEsc}'; GRANT CONNECT ON DATABASE "${database}" TO "${u}";`
        : `CREATE USER '${u}'@'%' IDENTIFIED BY '${pEsc}'; GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${u}'@'%'; FLUSH PRIVILEGES;`;
    setCreating(true);
    try {
      await onRunMutation(sql);
      setNewUser('');
      setNewPass('');
      await loadUsers();
    } finally {
      setCreating(false);
    }
  };

  if (engine !== 'postgres' && engine !== 'mysql' && engine !== 'clickhouse') {
    return (
      <div className="rounded-xl border border-border bg-card/40 p-8 text-center text-xs text-muted-foreground">
        Users &amp; Roles management is available for PostgreSQL, MySQL/MariaDB, and ClickHouse.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="w-4 h-4 text-indigo-400" />
          <h3 className="text-sm font-semibold text-foreground">Database Users &amp; Roles</h3>
          {result && (
            <Badge variant="outline" className="text-[11px]">
              {result.row_count} account(s)
            </Badge>
          )}
        </div>
        <Button size="sm" variant="outline" onClick={loadUsers} disabled={loading} className="h-8 text-xs gap-1.5">
          {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh Roles
        </Button>
      </div>

      {(engine === 'postgres' || engine === 'mysql') && (
        <form
          onSubmit={handleCreateUser}
          className="rounded-xl border border-border bg-card/60 p-3 flex flex-wrap items-end gap-2.5 text-xs"
        >
          <div className="min-w-[160px] flex-1">
            <label className="text-[11px] text-muted-foreground">New DB Username</label>
            <Input
              value={newUser}
              onChange={(e) => setNewUser(e.target.value)}
              placeholder="app_readonly"
              className="mt-1 h-8 text-xs font-mono bg-background"
            />
          </div>
          <div className="min-w-[160px] flex-1">
            <label className="text-[11px] text-muted-foreground">Password</label>
            <Input
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Strong password"
              className="mt-1 h-8 text-xs font-mono bg-background"
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={creating}
            className="h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white"
          >
            {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
            Create &amp; Grant on `{database}`
          </Button>
        </form>
      )}

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300 font-mono">
          {error}
        </div>
      )}

      {result && result.rows.length > 0 && (
        <div className="rounded-xl border border-border bg-card/50 overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-card border-b border-border">
              <tr>
                {result.columns.map((c) => (
                  <th key={c} className="py-2 px-3 font-semibold text-foreground border-r border-border/50 whitespace-nowrap">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40 font-mono text-[11px]">
              {result.rows.map((r, i) => (
                <tr key={i} className="hover:bg-muted/30">
                  {result.columns.map((c) => (
                    <td key={c} className="py-1.5 px-3 border-r border-border/40 whitespace-nowrap">
                      {typeof r[c] === 'boolean' ? (
                        <Badge
                          variant="outline"
                          className={
                            r[c]
                              ? 'text-[10px] border-emerald-500/40 text-emerald-400'
                              : 'text-[10px] text-muted-foreground'
                          }
                        >
                          {r[c] ? 'YES' : 'NO'}
                        </Badge>
                      ) : c === 'role_name' || c === 'user_name' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                          <Shield className="w-3 h-3 text-sky-400" />
                          {String(r[c] ?? '')}
                        </span>
                      ) : (
                        String(r[c] ?? 'NULL')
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
  );
};
