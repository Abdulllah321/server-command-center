use std::collections::HashMap;
use std::fmt;
use std::time::Instant;
use base64::engine::general_purpose::STANDARD as b64;
use base64::Engine as _;
use russh::client::Handle;
use serde::{Deserialize, Serialize};
use tokio::time::Duration;
use zeroize::Zeroize;

use crate::AppState;
use crate::error::{CommandError, CommandResult};
use crate::ssh::client::SshClientHandler;
use crate::ssh::sudo::{exec_privileged_bash, resolve_sudo_context, ResolvedSudo, SshExecOutput};
use crate::db::{log_activity, ActivityEntry, actions};
use crate::commands::confirmation::consume_token;
use crate::secrets::redact::redact_secrets;

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct DatabaseCredentials {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub user: Option<String>,
    pub password: Option<String>,
}

impl fmt::Debug for DatabaseCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DatabaseCredentials")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("password", &self.password.as_ref().map(|_| "[REDACTED]"))
            .finish()
    }
}

impl Drop for DatabaseCredentials {
    fn drop(&mut self) {
        self.password.zeroize();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseQueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<HashMap<String, serde_json::Value>>,
    pub row_count: usize,
    pub execution_time_ms: u64,
    pub affected_rows: Option<u64>,
    pub raw_output: String,
    pub is_truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseConnectionItem {
    pub id: String,
    pub database: String,
    pub user: String,
    pub client_addr: String,
    pub state: String,
    pub query: String,
    pub duration_seconds: f64,
    pub wait_event: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseConnectionStats {
    pub total_connections: usize,
    pub active_connections: usize,
    pub idle_connections: usize,
    pub max_connections_limit: Option<usize>,
    pub connections: Vec<DatabaseConnectionItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseTableInfo {
    pub name: String,
    pub schema: String,
    pub row_estimate: i64,
    pub total_size_pretty: String,
    pub table_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseSchemaSummary {
    pub database: String,
    pub engine: String,
    pub tables: Vec<DatabaseTableInfo>,
    pub total_tables: usize,
    pub keyspaces: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub default_value: Option<String>,
    pub is_primary_key: bool,
    pub extra: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseIndexInfo {
    pub name: String,
    pub columns: String,
    pub is_unique: bool,
    pub is_primary: bool,
    pub index_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseForeignKeyInfo {
    pub constraint_name: String,
    pub column_name: String,
    pub referenced_table: String,
    pub referenced_schema: String,
    pub referenced_column: String,
    pub on_update: String,
    pub on_delete: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseTableStructure {
    pub table_name: String,
    pub schema: String,
    pub engine: String,
    pub columns: Vec<DatabaseColumnInfo>,
    pub indexes: Vec<DatabaseIndexInfo>,
    pub foreign_keys: Vec<DatabaseForeignKeyInfo>,
    pub ddl: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseErdTable {
    pub name: String,
    pub schema: String,
    pub columns: Vec<DatabaseColumnInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseErdEdge {
    pub constraint_name: String,
    pub from_table: String,
    pub from_column: String,
    pub to_table: String,
    pub to_column: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseErdGraph {
    pub database: String,
    pub engine: String,
    pub tables: Vec<DatabaseErdTable>,
    pub edges: Vec<DatabaseErdEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RedisKeyEntry {
    pub key: String,
    pub key_type: String,
    pub ttl_seconds: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RedisKeyValue {
    pub key: String,
    pub key_type: String,
    pub ttl_seconds: i64,
    pub value: String,
}

pub(crate) type SshOutput = SshExecOutput;

fn sanitize_error_text(raw: &str, password: &str) -> String {
    let mut cleaned = redact_secrets(raw);
    if !password.is_empty() {
        cleaned = cleaned.replace(password, "***REDACTED***");
    }
    cleaned.trim().to_string()
}

fn combine_error_output(out: &SshOutput) -> String {
    out.combined()
}

/// Runs a full bash script safely using stdin streaming and automatic non-root `sudo` elevation.
pub(crate) async fn exec_bash_script(
    session: &mut Handle<SshClientHandler>,
    sudo: &ResolvedSudo,
    script: &str,
    timeout_duration: Duration,
) -> Result<SshOutput, CommandError> {
    exec_privileged_bash(session, sudo, script, timeout_duration).await
}

/// Generates shared bash setup & multi-tier auth runner helpers (`__scc_run_pg`, `__scc_run_mysql`, `__scc_run_redis`).
/// Each field is base64-decoded inside bash so arbitrary SQL, identifiers, and passwords pass cleanly.
pub(crate) fn build_db_script(
    creds: &DatabaseCredentials,
    default_port: u16,
    database: &str,
    query: &str,
    body: &str,
) -> String {
    let user_b64 = b64.encode(creds.user.as_deref().unwrap_or("").trim().as_bytes());
    let pass_b64 = b64.encode(creds.password.as_deref().unwrap_or("").trim().as_bytes());
    let host_b64 = b64.encode(creds.host.as_deref().unwrap_or("").trim().as_bytes());
    let db_b64 = b64.encode(database.trim().as_bytes());
    let query_b64 = b64.encode(query.as_bytes());
    let port_num = creds.port.unwrap_or(default_port);

    format!(
        r#"export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"
SCC_USER=$(printf '%s' '{user_b64}' | base64 -d)
SCC_PASS=$(printf '%s' '{pass_b64}' | base64 -d)
SCC_HOST=$(printf '%s' '{host_b64}' | base64 -d)
SCC_PORT='{port_num}'
SCC_DB=$(printf '%s' '{db_b64}' | base64 -d)
SCC_QUERY=$(printf '%s' '{query_b64}' | base64 -d)

__scc_run_pg_tsv() {{
    local SQL="$1"
    local LAST_ERR=""
    local OUT=""

    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        export PGPASSWORD="$SCC_PASS"
        local H_ARG="${{SCC_HOST:-127.0.0.1}}"
        local U_ARG="${{SCC_USER:-postgres}}"
        local TRY_DBS=("$SCC_DB")
        if [ -z "$SCC_DB" ]; then
            TRY_DBS=("postgres" "template1" "$U_ARG")
        fi
        if command -v psql >/dev/null 2>&1; then
            for DB_CAND in "${{TRY_DBS[@]}}"; do
                if OUT=$(psql -h "$H_ARG" -p "$SCC_PORT" -U "$U_ARG" ${{DB_CAND:+-d "$DB_CAND"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
                LAST_ERR="$OUT"
                if [ -z "$SCC_HOST" ]; then
                    if OUT=$(psql -p "$SCC_PORT" -U "$U_ARG" ${{DB_CAND:+-d "$DB_CAND"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                        printf '%s\n' "$OUT"
                        return 0
                    fi
                fi
            done
        fi
        if [ -z "$SCC_HOST" ] && command -v docker >/dev/null 2>&1; then
            local DOCKER_PG
            DOCKER_PG=$(docker ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)
            if [ -n "$DOCKER_PG" ]; then
                for DB_CAND in "${{TRY_DBS[@]}}"; do
                    if OUT=$(docker exec -e PGPASSWORD="$SCC_PASS" "$DOCKER_PG" psql -U "$U_ARG" ${{DB_CAND:+-d "$DB_CAND"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                        printf '%s\n' "$OUT"
                        return 0
                    fi
                    LAST_ERR="$OUT"
                done
            fi
        fi
        printf '%s\n' "$LAST_ERR" >&2
        return 1
    fi

    if command -v psql >/dev/null 2>&1; then
        if [ -n "$SCC_USER" ]; then
            if id -u "$SCC_USER" >/dev/null 2>&1; then
                export SCC_DB SCC_PORT SCC_SQL_INNER="$SQL"
                if command -v sudo >/dev/null 2>&1; then
                    if OUT=$(cd /tmp && sudo -n -u "$SCC_USER" psql -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                        printf '%s\n' "$OUT"
                        return 0
                    fi
                    LAST_ERR="$OUT"
                fi
                if [ "$(id -u)" -eq 0 ]; then
                    if OUT=$(cd /tmp && su -s /bin/bash "$SCC_USER" -c 'psql -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\''\t'\'' -v ON_ERROR_STOP=1 -c "$SCC_SQL_INNER"' 2>&1); then
                        printf '%s\n' "$OUT"
                        return 0
                    fi
                    LAST_ERR="$OUT"
                fi
            fi
            if OUT=$(psql -U "$SCC_USER" -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            LAST_ERR="$OUT"
        fi

        if id -u postgres >/dev/null 2>&1; then
            export SCC_DB SCC_PORT SCC_SQL_INNER="$SQL"
            if command -v sudo >/dev/null 2>&1; then
                if OUT=$(cd /tmp && sudo -n -u postgres psql -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
                LAST_ERR="$OUT"
                if [ "$SCC_PORT" = "5432" ]; then
                    if OUT=$(cd /tmp && sudo -n -u postgres psql ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                        printf '%s\n' "$OUT"
                        return 0
                    fi
                fi
            fi
            if [ "$(id -u)" -eq 0 ]; then
                if OUT=$(cd /tmp && su -s /bin/bash postgres -c 'psql -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\''\t'\'' -v ON_ERROR_STOP=1 -c "$SCC_SQL_INNER"' 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
                LAST_ERR="$OUT"
            fi
        fi

        if OUT=$(psql -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
            printf '%s\n' "$OUT"
            return 0
        fi
        [ -z "$LAST_ERR" ] && LAST_ERR="$OUT"

        if OUT=$(psql -U "${{SCC_USER:-postgres}}" -p "$SCC_PORT" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
            printf '%s\n' "$OUT"
            return 0
        fi
        if OUT=$(psql -h 127.0.0.1 -p "$SCC_PORT" -U "${{SCC_USER:-postgres}}" ${{SCC_DB:+-d "$SCC_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
            printf '%s\n' "$OUT"
            return 0
        fi
    fi

    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        if ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1; then
            DKR="sudo -n docker"
        fi
        local DOCKER_PG
        DOCKER_PG=$($DKR ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'postgres|timescale|supabase|pgvector|postgis' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_PG" ]; then
            local DK_ENV
            DK_ENV=$($DKR inspect -f '{{{{range .Config.Env}}}}{{{{println .}}}}{{{{end}}}}' "$DOCKER_PG" 2>/dev/null || true)
            local DK_USER="${{SCC_USER:-$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_USER=//p' | head -n1)}}"
            local DK_PASS
            DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_PASSWORD=//p' | head -n1)
            local DK_DB="${{SCC_DB:-$(printf '%s\n' "$DK_ENV" | sed -n 's/^POSTGRES_DB=//p' | head -n1)}}"
            [ -z "$DK_USER" ] && DK_USER="postgres"
            if OUT=$($DKR exec -e PGPASSWORD="$DK_PASS" "$DOCKER_PG" psql -U "$DK_USER" ${{DK_DB:+-d "$DK_DB"}} -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            if [ -z "$SCC_DB" ]; then
                if OUT=$($DKR exec -e PGPASSWORD="$DK_PASS" "$DOCKER_PG" psql -U "$DK_USER" -d template1 -X -A -F $'\t' -v ON_ERROR_STOP=1 -c "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
            fi
            LAST_ERR="$OUT"
        fi
    fi

    if [ -n "$LAST_ERR" ]; then
        printf '%s\n' "$LAST_ERR" >&2
    elif ! command -v psql >/dev/null 2>&1; then
        printf '%s\n' "psql client is not installed and no running PostgreSQL Docker container was found." >&2
    else
        printf '%s\n' "Could not authenticate to PostgreSQL via socket or local auth. Provide credentials in Custom Auth." >&2
    fi
    return 1
}}

__scc_run_mysql_tsv() {{
    local SQL="$1"
    local MYSQL_BIN
    MYSQL_BIN=$(command -v mysql || command -v mariadb || true)
    local LAST_ERR=""
    local OUT=""

    if [ -n "$SCC_PASS" ] || [ -n "$SCC_HOST" ]; then
        export MYSQL_PWD="$SCC_PASS"
        local U_ARG="${{SCC_USER:-root}}"
        if [ -n "$MYSQL_BIN" ]; then
            if OUT=$("$MYSQL_BIN" -u "$U_ARG" ${{SCC_HOST:+-h "$SCC_HOST"}} -P "$SCC_PORT" ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            LAST_ERR="$OUT"
            if [ -z "$SCC_HOST" ]; then
                if OUT=$("$MYSQL_BIN" -u "$U_ARG" -h 127.0.0.1 -P "$SCC_PORT" ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
            fi
        fi
        if [ -z "$SCC_HOST" ] && command -v docker >/dev/null 2>&1; then
            local DOCKER_MY
            DOCKER_MY=$(docker ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)
            if [ -n "$DOCKER_MY" ]; then
                if OUT=$(docker exec -e MYSQL_PWD="$SCC_PASS" "$DOCKER_MY" sh -c 'BIN=$(command -v mysql || command -v mariadb); "$BIN" -u "$1" ${{2:+-D "$2"}} --batch --raw -e "$3"' _ "$U_ARG" "$SCC_DB" "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
                LAST_ERR="$OUT"
            fi
        fi
        printf '%s\n' "$LAST_ERR" >&2
        return 1
    fi

    if [ -n "$MYSQL_BIN" ]; then
        if [ -r /etc/mysql/debian.cnf ]; then
            if OUT=$("$MYSQL_BIN" --defaults-file=/etc/mysql/debian.cnf ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            LAST_ERR="$OUT"
        fi
        if OUT=$("$MYSQL_BIN" -u "${{SCC_USER:-root}}" -P "$SCC_PORT" ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
            printf '%s\n' "$OUT"
            return 0
        fi
        [ -z "$LAST_ERR" ] && LAST_ERR="$OUT"

        if command -v sudo >/dev/null 2>&1; then
            if [ -f /etc/mysql/debian.cnf ]; then
                if OUT=$(sudo -n "$MYSQL_BIN" --defaults-file=/etc/mysql/debian.cnf ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
                    printf '%s\n' "$OUT"
                    return 0
                fi
            fi
            if OUT=$(sudo -n "$MYSQL_BIN" -P "$SCC_PORT" ${{SCC_DB:+-D "$SCC_DB"}} --batch --raw -e "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
        fi
    fi

    if command -v docker >/dev/null 2>&1; then
        local DKR="docker"
        if ! docker ps >/dev/null 2>&1 && command -v sudo >/dev/null 2>&1 && sudo -n docker ps >/dev/null 2>&1; then
            DKR="sudo -n docker"
        fi
        local DOCKER_MY
        DOCKER_MY=$($DKR ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'mysql|mariadb' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_MY" ]; then
            local DK_ENV
            DK_ENV=$($DKR inspect -f '{{{{range .Config.Env}}}}{{{{println .}}}}{{{{end}}}}' "$DOCKER_MY" 2>/dev/null || true)
            local DK_PASS
            DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_ROOT_PASSWORD=//p' -e 's/^MARIADB_ROOT_PASSWORD=//p' | head -n1)
            local DK_USER="root"
            if [ -z "$DK_PASS" ]; then
                DK_PASS=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_PASSWORD=//p' -e 's/^MARIADB_PASSWORD=//p' | head -n1)
                local ALT_U
                ALT_U=$(printf '%s\n' "$DK_ENV" | sed -n -e 's/^MYSQL_USER=//p' -e 's/^MARIADB_USER=//p' | head -n1)
                [ -n "$ALT_U" ] && DK_USER="$ALT_U"
            fi
            [ -n "$SCC_USER" ] && DK_USER="$SCC_USER"
            if OUT=$($DKR exec -e MYSQL_PWD="$DK_PASS" "$DOCKER_MY" sh -c 'BIN=$(command -v mysql || command -v mariadb); "$BIN" -u "$1" ${{2:+-D "$2"}} --batch --raw -e "$3"' _ "$DK_USER" "$SCC_DB" "$SQL" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            LAST_ERR="$OUT"
        fi
    fi

    if [ -n "$LAST_ERR" ]; then
        printf '%s\n' "$LAST_ERR" >&2
    elif [ -z "$MYSQL_BIN" ]; then
        printf '%s\n' "mysql / mariadb client is not installed and no running MySQL/MariaDB Docker container was found." >&2
    else
        printf '%s\n' "Could not connect to MySQL / MariaDB. Provide credentials in Custom Auth." >&2
    fi
    return 1
}}

__scc_run_redis() {{
    local CMD_STR="$1"
    local DB_NUM="0"
    if [[ "$SCC_DB" =~ ^db([0-9]+)$ ]]; then
        DB_NUM="${{BASH_REMATCH[1]}}"
    fi
    local H_ARG=""
    [ -n "$SCC_HOST" ] && H_ARG="-h $SCC_HOST"
    local LAST_ERR=""
    local OUT=""

    if [ -n "$SCC_PASS" ]; then
        export REDISCLI_AUTH="$SCC_PASS"
    elif [ -z "$SCC_HOST" ]; then
        local CONF_PASS=""
        for CF in /etc/redis/redis.conf /etc/redis.conf /etc/valkey/valkey.conf /etc/redis/valkey.conf; do
            if [ -r "$CF" ]; then
                CONF_PASS=$(grep -E '^[[:space:]]*requirepass[[:space:]]+' "$CF" 2>/dev/null | head -n1 | awk '{{print $2}}' | tr -d '"' | tr -d "'")
                [ -n "$CONF_PASS" ] && break
            elif command -v sudo >/dev/null 2>&1 && sudo -n test -r "$CF" 2>/dev/null; then
                CONF_PASS=$(sudo -n grep -E '^[[:space:]]*requirepass[[:space:]]+' "$CF" 2>/dev/null | head -n1 | awk '{{print $2}}' | tr -d '"' | tr -d "'")
                [ -n "$CONF_PASS" ] && break
            fi
        done
        [ -n "$CONF_PASS" ] && export REDISCLI_AUTH="$CONF_PASS"
    fi

    local REDIS_BIN
    REDIS_BIN=$(command -v redis-cli || command -v valkey-cli || true)

    local -a CMD_ARGS=()
    if command -v xargs >/dev/null 2>&1; then
        while IFS= read -r -d '' tok; do
            CMD_ARGS+=("$tok")
        done < <(printf '%s' "$CMD_STR" | xargs printf '%s\0' 2>/dev/null) || read -ra CMD_ARGS <<< "$CMD_STR"
    else
        read -ra CMD_ARGS <<< "$CMD_STR"
    fi

    if [ -n "$REDIS_BIN" ]; then
        if OUT=$("$REDIS_BIN" $H_ARG -p "$SCC_PORT" -n "$DB_NUM" --no-auth-warning "${{CMD_ARGS[@]}}" 2>&1); then
            if ! printf '%s' "$OUT" | grep -qiE '^(NOAUTH|Could not connect|Connection refused)'; then
                printf '%s\n' "$OUT"
                return 0
            fi
        fi
        LAST_ERR="$OUT"
    fi

    if [ -z "$SCC_HOST" ] && command -v docker >/dev/null 2>&1; then
        local DOCKER_RD
        DOCKER_RD=$(docker ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'redis|valkey|keydb' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_RD" ]; then
            local DK_PASS="$SCC_PASS"
            if [ -z "$DK_PASS" ]; then
                DK_PASS=$(docker inspect -f '{{{{range .Config.Env}}}}{{{{println .}}}}{{{{end}}}}' "$DOCKER_RD" 2>/dev/null | sed -n 's/^REDIS_PASSWORD=//p' | head -n1)
            fi
            if OUT=$(docker exec -e REDISCLI_AUTH="$DK_PASS" "$DOCKER_RD" sh -c 'BIN=$(command -v redis-cli || command -v valkey-cli); DBN="$1"; shift; "$BIN" -n "$DBN" --no-auth-warning "$@"' _ "$DB_NUM" "${{CMD_ARGS[@]}}" 2>&1); then
                printf '%s\n' "$OUT"
                return 0
            fi
            LAST_ERR="$OUT"
        fi
    fi

    if [ -n "$LAST_ERR" ]; then
        printf '%s\n' "$LAST_ERR" >&2
    elif [ -z "$REDIS_BIN" ]; then
        printf '%s\n' "redis-cli is not installed and no running Redis Docker container was found." >&2
    else
        printf '%s\n' "Could not connect to Redis. Verify host, port, and password in Custom Auth." >&2
    fi
    return 1
}}

__scc_run_sqlite_tsv() {{
    local SQL="$1"
    if [ -z "$SCC_DB" ]; then
        printf '%s\n' "SQLite database file path is required (e.g. /var/www/app/data.db)." >&2
        return 1
    fi
    if [ ! -f "$SCC_DB" ]; then
        printf '%s\n' "SQLite database file not found: $SCC_DB" >&2
        return 1
    fi
    if command -v sqlite3 >/dev/null 2>&1; then
        sqlite3 -separator $'\t' -header "$SCC_DB" "$SQL" 2>&1
        return $?
    elif command -v python3 >/dev/null 2>&1; then
        python3 - "$SCC_DB" "$SQL" << 'SCC_SQLITE_PY'
import sys, sqlite3
db_path, sql = sys.argv[1], sys.argv[2]
conn = sqlite3.connect(db_path)
cur = conn.cursor()
cur.execute(sql)
if cur.description:
    cols = [d[0] for d in cur.description]
    print('\t'.join(cols))
    for row in cur.fetchall():
        print('\t'.join('' if v is None else str(v).replace('\t', ' ').replace('\n', ' ') for v in row))
else:
    conn.commit()
    print('Command Result')
    print(f'OK (rows affected: {{cur.rowcount}})')
conn.close()
SCC_SQLITE_PY
        return $?
    fi
    printf '%s\n' "Neither sqlite3 CLI nor python3 sqlite3 module is available on this server." >&2
    return 1
}}

__scc_run_mongo_js() {{
    local JS_CODE="$1"
    local MONGO_BIN
    MONGO_BIN=$(command -v mongosh || command -v mongo || true)
    local H_ARG="${{SCC_HOST:-127.0.0.1}}"
    local PORT_ARG="${{SCC_PORT:-27017}}"
    local AUTH_ARGS=()
    if [ -n "$SCC_USER" ]; then
        AUTH_ARGS+=(--username "$SCC_USER")
        [ -n "$SCC_PASS" ] && AUTH_ARGS+=(--password "$SCC_PASS")
        AUTH_ARGS+=(--authenticationDatabase admin)
    fi

    local WRAPPER="
const __sccTargetDb = $(printf '%s' "$SCC_DB" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' 2>/dev/null || echo '\"test\"');
const db = __sccTargetDb ? db.getSiblingDB(__sccTargetDb) : db;
const __sccRes = (() => {{
{{JS_CODE_PLACEHOLDER}}
}})();
if (__sccRes !== undefined) {{
  if (typeof __sccRes.toArray === 'function') {{
    print(JSON.stringify(__sccRes.toArray()));
  }} else {{
    print(JSON.stringify(__sccRes));
  }}
}}
"
    local FINAL_JS
    FINAL_JS=$(printf '%s' "$WRAPPER" | SCC_JS="$JS_CODE" python3 -c 'import os,sys; print(sys.stdin.read().replace("{{JS_CODE_PLACEHOLDER}}", os.environ.get("SCC_JS","")))' 2>/dev/null)
    if [ -z "$FINAL_JS" ]; then
        FINAL_JS="$JS_CODE"
    fi

    if [ -n "$MONGO_BIN" ]; then
        "$MONGO_BIN" --quiet --host "$H_ARG" --port "$PORT_ARG" "${{AUTH_ARGS[@]}}" --eval "$FINAL_JS" 2>&1
        return $?
    fi
    if [ -z "$SCC_HOST" ] && command -v docker >/dev/null 2>&1; then
        local DOCKER_MG
        DOCKER_MG=$(docker ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'mongo' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_MG" ]; then
            docker exec "$DOCKER_MG" sh -c 'BIN=$(command -v mongosh || command -v mongo); "$BIN" --quiet --eval "$1"' _ "$FINAL_JS" 2>&1
            return $?
        fi
    fi
    printf '%s\n' "mongosh/mongo CLI is not installed and no running MongoDB Docker container was found." >&2
    return 1
}}

__scc_run_clickhouse_tsv() {{
    local SQL="$1"
    local H_ARG="${{SCC_HOST:-127.0.0.1}}"
    local PORT_ARG="${{SCC_PORT:-9000}}"
    local AUTH_ARGS=()
    [ -n "$SCC_USER" ] && AUTH_ARGS+=(--user "$SCC_USER")
    [ -n "$SCC_PASS" ] && AUTH_ARGS+=(--password "$SCC_PASS")
    [ -n "$SCC_DB" ] && AUTH_ARGS+=(--database "$SCC_DB")

    if command -v clickhouse-client >/dev/null 2>&1; then
        clickhouse-client --host "$H_ARG" --port "$PORT_ARG" "${{AUTH_ARGS[@]}}" --format TabSeparatedWithNames --query "$SQL" 2>&1
        return $?
    fi
    if [ -z "$SCC_HOST" ] && command -v docker >/dev/null 2>&1; then
        local DOCKER_CH
        DOCKER_CH=$(docker ps --format '{{{{.Names}}}}\t{{{{.Image}}}}' 2>/dev/null | grep -iE 'clickhouse' | cut -f1 | head -n 1)
        if [ -n "$DOCKER_CH" ]; then
            docker exec "$DOCKER_CH" clickhouse-client "${{AUTH_ARGS[@]}}" --format TabSeparatedWithNames --query "$SQL" 2>&1
            return $?
        fi
    fi
    printf '%s\n' "clickhouse-client is not installed and no running ClickHouse Docker container was found." >&2
    return 1
}}

{body}
"#
    )
}

pub fn is_query_destructive(query: &str) -> bool {
    let normalized = query.split_whitespace().collect::<Vec<_>>().join(" ").to_uppercase();
    let destructive_tokens = [
        "DROP ", "TRUNCATE ", "DELETE ", "UPDATE ", "ALTER ",
        "GRANT ", "REVOKE ", "FLUSHALL", "FLUSHDB", "SHUTDOWN",
        "DROPDATABASE", ".DROP(", "DELETEMANY", "DELETEONE",
        "UPDATEMANY", "UPDATEONE", "REPLACEONE", "INSERTONE", "INSERTMANY",
    ];
    destructive_tokens.iter().any(|&token| {
        normalized.starts_with(token) || normalized.contains(&format!(" {}", token)) || normalized.contains(token) && token.starts_with('.')
    })
}

fn strip_noise_lines(text: &str) -> String {
    text.lines()
        .filter(|line| {
            let trimmed = line.trim();
            !trimmed.starts_with("could not change directory to ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[tauri::command]
pub async fn execute_database_query(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    database: String,
    query: String,
    credentials: Option<DatabaseCredentials>,
    safe_mode: Option<bool>,
    confirmation_token: Option<String>,
) -> CommandResult<DatabaseQueryResult> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }
    if query.trim().is_empty() {
        return Err(CommandError::Validation("Query cannot be empty".into()));
    }

    let is_safe = safe_mode.unwrap_or(true);
    let destructive = is_query_destructive(&query);

    if is_safe && destructive {
        return Err(CommandError::Validation(
            "Read-Only Safe Mode is active: mutation or destructive query (DROP/DELETE/UPDATE/ALTER/TRUNCATE/FLUSH) blocked. Disable Safe Mode before running.".into(),
        ));
    }

    if destructive {
        consume_token(confirmation_token.as_deref()).await?;
    }

    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let default_port = match engine.as_str() {
        "mysql" => 3306,
        "redis" => 6379,
        "mongodb" => 27017,
        "clickhouse" => 9000,
        "sqlite" => 0,
        _ => 5432,
    };
    let target_db = if database.trim().is_empty() {
        match engine.as_str() {
            "mysql" => "mysql",
            "redis" => "db0",
            "mongodb" => "test",
            "clickhouse" => "default",
            "sqlite" => "",
            _ => "postgres",
        }
    } else {
        database.trim()
    };

    let body = match engine.as_str() {
        "mysql" => "__scc_run_mysql_tsv \"$SCC_QUERY\"",
        "redis" => "__scc_run_redis \"$SCC_QUERY\"",
        "sqlite" => "__scc_run_sqlite_tsv \"$SCC_QUERY\"",
        "mongodb" => "__scc_run_mongo_js \"$SCC_QUERY\"",
        "clickhouse" => "__scc_run_clickhouse_tsv \"$SCC_QUERY\"",
        _ => "__scc_run_pg_tsv \"$SCC_QUERY\"",
    };

    let script = build_db_script(&creds, default_port, target_db, &query, body);
    let start_time = Instant::now();
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(60)).await;
    drop(session);

    let duration_ms = start_time.elapsed().as_millis() as u64;

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            if destructive {
                if let Ok(conn) = state.db.lock() {
                    log_activity(&conn, ActivityEntry {
                        server_id: Some(server_id.clone()),
                        action: actions::DATABASE_QUERY.into(),
                        target: Some(format!("{}/{}", engine, target_db)),
                        status: "failed".into(),
                        detail: Some(safe_err.clone()),
                        duration_ms: Some(duration_ms as i64),
                    });
                }
            }
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };

    let raw_combined = strip_noise_lines(&combine_error_output(&out));
    let sanitized_output = sanitize_error_text(&raw_combined, &pass_for_redact);

    let lower_out = sanitized_output.to_lowercase();
    let is_redis_err = engine == "redis" && (
        sanitized_output.trim_start().starts_with("(error)")
            || sanitized_output.trim_start().starts_with("ERR ")
            || sanitized_output.trim_start().starts_with("NOAUTH ")
            || sanitized_output.trim_start().starts_with("WRONGTYPE ")
    );
    let is_cli_or_sql_err = out.exit_status != Some(0)
        || is_redis_err
        || (!sanitized_output.contains('\t') && (
            lower_out.starts_with("error:")
                || lower_out.starts_with("fatal:")
                || lower_out.contains("psql: error:")
                || lower_out.contains("error 10")
                || lower_out.contains("error 20")
                || lower_out.contains("access denied for user")
                || lower_out.contains("syntax error at or near")
                || (lower_out.contains("table '") && lower_out.contains("doesn't exist"))
        ));

    if is_cli_or_sql_err {
        if destructive {
            if let Ok(conn) = state.db.lock() {
                log_activity(&conn, ActivityEntry {
                    server_id: Some(server_id.clone()),
                    action: actions::DATABASE_QUERY.into(),
                    target: Some(format!("{}/{}", engine, target_db)),
                    status: "failed".into(),
                    detail: Some(format!(
                        "Failed query on {}: {}",
                        target_db,
                        sanitized_output.chars().take(180).collect::<String>()
                    )),
                    duration_ms: Some(duration_ms as i64),
                });
            }
        }
        pass_for_redact.zeroize();
        let msg = if sanitized_output.is_empty() {
            "Remote database command failed with non-zero exit status".to_string()
        } else {
            sanitized_output
        };
        return Err(CommandError::Internal(format!("Database query failed: {}", msg)));
    }

    let mut columns: Vec<String> = Vec::new();
    let mut rows: Vec<HashMap<String, serde_json::Value>> = Vec::new();
    let mut affected_rows: Option<u64> = None;
    let mut is_truncated = false;

    let lines: Vec<&str> = sanitized_output.lines().collect();

    if engine == "redis" {
        columns = vec!["Result".to_string()];
        for line in lines.iter().take(500) {
            let mut map = HashMap::new();
            map.insert("Result".to_string(), serde_json::Value::String(line.to_string()));
            rows.push(map);
        }
        if lines.len() > 500 {
            is_truncated = true;
        }
    } else if engine == "mongodb" {
        let trimmed_json = sanitized_output.trim();
        if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed_json) {
            let docs: Vec<serde_json::Value> = match parsed {
                serde_json::Value::Array(arr) => arr,
                other => vec![other],
            };
            let mut col_set: Vec<String> = Vec::new();
            for doc in docs.iter().take(1000) {
                if let Some(obj) = doc.as_object() {
                    for k in obj.keys() {
                        if !col_set.contains(k) {
                            col_set.push(k.clone());
                        }
                    }
                }
            }
            if col_set.is_empty() {
                columns = vec!["Document".to_string()];
                for doc in docs.iter().take(1000) {
                    let mut map = HashMap::new();
                    map.insert("Document".to_string(), doc.clone());
                    rows.push(map);
                }
            } else {
                columns = col_set;
                for doc in docs.iter().take(1000) {
                    let mut map = HashMap::new();
                    if let Some(obj) = doc.as_object() {
                        for col in &columns {
                            let val = obj.get(col).cloned().unwrap_or(serde_json::Value::Null);
                            map.insert(col.clone(), val);
                        }
                    }
                    rows.push(map);
                }
            }
            if docs.len() > 1000 {
                is_truncated = true;
            }
        } else {
            columns = vec!["Output".to_string()];
            for line in lines.iter().take(500) {
                let mut map = HashMap::new();
                map.insert("Output".to_string(), serde_json::Value::String(line.to_string()));
                rows.push(map);
            }
        }
    } else if !lines.is_empty() {
        let first_line = lines[0].trim_end();
        let command_tags = ["UPDATE ", "DELETE ", "INSERT ", "CREATE ", "ALTER ", "DROP ", "TRUNCATE ", "GRANT ", "REVOKE "];
        let is_tag = lines.len() <= 2 && !first_line.contains('\t') && command_tags.iter().any(|t| first_line.starts_with(t));

        if is_tag {
            let parts: Vec<&str> = first_line.split_whitespace().collect();
            if let Some(num_str) = parts.last() {
                if let Ok(n) = num_str.parse::<u64>() {
                    affected_rows = Some(n);
                }
            }
            columns = vec!["Command Result".to_string()];
            let mut map = HashMap::new();
            map.insert("Command Result".to_string(), serde_json::Value::String(first_line.to_string()));
            rows.push(map);
        } else {
            columns = first_line.split('\t').map(|s| s.trim().to_string()).collect();

            for line in lines.iter().skip(1) {
                let trimmed = line.trim_end();
                if (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)")))
                    || trimmed.is_empty()
                {
                    continue;
                }

                if rows.len() >= 1000 {
                    is_truncated = true;
                    break;
                }

                let values: Vec<&str> = trimmed.split('\t').collect();
                let mut row_map = HashMap::new();

                for (idx, col_name) in columns.iter().enumerate() {
                    let val_str = values.get(idx).copied().unwrap_or("");
                    if val_str.is_empty() {
                        row_map.insert(col_name.clone(), serde_json::Value::Null);
                    } else if let Ok(int_val) = val_str.parse::<i64>() {
                        row_map.insert(col_name.clone(), serde_json::json!(int_val));
                    } else if let Ok(float_val) = val_str.parse::<f64>() {
                        row_map.insert(col_name.clone(), serde_json::json!(float_val));
                    } else if val_str == "t" || val_str.eq_ignore_ascii_case("true") {
                        row_map.insert(col_name.clone(), serde_json::json!(true));
                    } else if val_str == "f" || val_str.eq_ignore_ascii_case("false") {
                        row_map.insert(col_name.clone(), serde_json::json!(false));
                    } else {
                        row_map.insert(col_name.clone(), serde_json::Value::String(val_str.to_string()));
                    }
                }
                rows.push(row_map);
            }
        }
    }

    let row_count = rows.len();

    if destructive {
        if let Ok(conn) = state.db.lock() {
            let safe_preview = redact_secrets(query.trim()).chars().take(80).collect::<String>();
            log_activity(&conn, ActivityEntry {
                server_id: Some(server_id.clone()),
                action: actions::DATABASE_QUERY.into(),
                target: Some(format!("{}/{}", engine, target_db)),
                status: "success".into(),
                detail: Some(format!("Executed query on {}: {} (rows: {}, time: {}ms)", target_db, safe_preview, row_count, duration_ms)),
                duration_ms: Some(duration_ms as i64),
            });
        }
    }

    pass_for_redact.zeroize();

    Ok(DatabaseQueryResult {
        columns,
        rows,
        row_count,
        execution_time_ms: duration_ms,
        affected_rows,
        raw_output: sanitized_output,
        is_truncated,
    })
}

#[tauri::command]
pub async fn get_database_connections(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    database: Option<String>,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<DatabaseConnectionStats> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }

    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let target_db = database
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| match engine.as_str() {
            "mysql" => "mysql".to_string(),
            "redis" => "db0".to_string(),
            _ => "postgres".to_string(),
        });

    let (default_port, body) = match engine.as_str() {
        "mysql" => (
            3306,
            r#"
CONNS_Q="SELECT ID, IFNULL(DB, ''), IFNULL(USER, ''), IFNULL(HOST, ''), IFNULL(COMMAND, ''), IFNULL(REPLACE(REPLACE(REPLACE(INFO, '\r', ' '), '\n', ' '), '\t', ' '), ''), IFNULL(TIME, 0), IFNULL(STATE, '') FROM information_schema.processlist ORDER BY TIME DESC LIMIT 100;"
LIMIT_Q="SHOW VARIABLES LIKE 'max_connections';"
__scc_run_mysql_tsv "$CONNS_Q"
RC=$?
[ $RC -ne 0 ] && exit $RC
echo "===LIMIT==="
__scc_run_mysql_tsv "$LIMIT_Q" || true
"#,
        ),
        "redis" => (
            6379,
            r#"
__scc_run_redis "CLIENT LIST"
RC=$?
[ $RC -ne 0 ] && exit $RC
echo "===LIMIT==="
__scc_run_redis "CONFIG GET maxclients" || true
"#,
        ),
        _ => (
            5432,
            r#"
CONNS_Q="SELECT pid::text, COALESCE(datname, ''), COALESCE(usename, ''), COALESCE(client_addr::text, 'local'), COALESCE(state, 'unknown'), REGEXP_REPLACE(COALESCE(query, ''), E'[\\r\\n\\t]+', ' ', 'g'), ROUND(COALESCE(EXTRACT(EPOCH FROM (now() - query_start)), 0)::numeric, 1) AS duration_seconds, COALESCE(NULLIF(COALESCE(wait_event_type, '') || ': ' || COALESCE(wait_event, ''), ': '), '') FROM pg_stat_activity WHERE pid <> pg_backend_pid() ORDER BY duration_seconds DESC LIMIT 100;"
LIMIT_Q="SELECT current_setting('max_connections');"
__scc_run_pg_tsv "$CONNS_Q"
RC=$?
[ $RC -ne 0 ] && exit $RC
echo "===LIMIT==="
__scc_run_pg_tsv "$LIMIT_Q" || true
"#,
        ),
    };

    let script = build_db_script(&creds, default_port, &target_db, "", body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(15)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };

    if out.exit_status != Some(0) {
        let err_msg = sanitize_error_text(&strip_noise_lines(&combine_error_output(&out)), &pass_for_redact);
        pass_for_redact.zeroize();
        return Err(CommandError::Internal(if err_msg.is_empty() {
            format!("Failed to fetch {} connections", engine)
        } else {
            err_msg
        }));
    }

    pass_for_redact.zeroize();

    let clean_stdout = strip_noise_lines(&out.stdout);
    let parts: Vec<&str> = clean_stdout.split("===LIMIT===").collect();
    let conn_section = parts.first().copied().unwrap_or("");
    let limit_section = parts.get(1).copied().unwrap_or("");

    let mut connections: Vec<DatabaseConnectionItem> = Vec::new();
    let mut max_connections_limit: Option<usize> = None;

    if engine == "redis" {
        for line in conn_section.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || !trimmed.contains("id=") {
                continue;
            }
            let mut id = String::new();
            let mut addr = String::new();
            let mut db = "db0".to_string();
            let mut user = "default".to_string();
            let mut cmd = String::new();
            let mut idle = 0.0;
            let mut flags = "normal".to_string();

            for token in trimmed.split_whitespace() {
                if let Some((k, v)) = token.split_once('=') {
                    match k {
                        "id" => id = v.to_string(),
                        "addr" => addr = v.to_string(),
                        "db" => db = format!("db{}", v),
                        "user" | "name" => if !v.is_empty() { user = v.to_string(); },
                        "cmd" => cmd = v.to_string(),
                        "idle" => idle = v.parse::<f64>().unwrap_or(0.0),
                        "flags" => flags = v.to_string(),
                        _ => {}
                    }
                }
            }

            if !id.is_empty() {
                connections.push(DatabaseConnectionItem {
                    id,
                    database: db,
                    user,
                    client_addr: addr,
                    state: flags,
                    query: cmd,
                    duration_seconds: idle,
                    wait_event: None,
                });
            }
        }

        for line in limit_section.lines() {
            if let Ok(limit) = line.trim().parse::<usize>() {
                max_connections_limit = Some(limit);
                break;
            }
        }
    } else {
        for line in conn_section.lines().skip(1) {
            let trimmed = line.trim_end();
            if trimmed.is_empty() || (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)"))) {
                continue;
            }
            let cols: Vec<&str> = trimmed.split('\t').collect();
            if cols.len() >= 6 {
                let id = cols[0].trim().to_string();
                let db = cols.get(1).copied().unwrap_or("").trim().to_string();
                let user_name = cols.get(2).copied().unwrap_or("").trim().to_string();
                let addr = cols.get(3).copied().unwrap_or("").trim().to_string();
                let state_str = cols.get(4).copied().unwrap_or("").trim().to_string();
                let query_str = cols.get(5).copied().unwrap_or("").trim().to_string();
                let dur = cols.get(6).and_then(|v| v.trim().parse::<f64>().ok()).unwrap_or(0.0);
                let wait = cols.get(7).map(|v| v.trim().to_string()).filter(|s| !s.is_empty());

                connections.push(DatabaseConnectionItem {
                    id,
                    database: db,
                    user: user_name,
                    client_addr: addr,
                    state: state_str,
                    query: query_str,
                    duration_seconds: dur,
                    wait_event: wait,
                });
            }
        }

        for line in limit_section.lines() {
            let trimmed = line.trim();
            if trimmed == "current_setting" || trimmed == "Variable_name\tValue" {
                continue;
            }
            for token in trimmed.split_whitespace() {
                if let Ok(limit) = token.parse::<usize>() {
                    max_connections_limit = Some(limit);
                    break;
                }
            }
            if max_connections_limit.is_some() {
                break;
            }
        }
    }

    let total_connections = connections.len();
    let active_connections = connections.iter().filter(|c| {
        let s = c.state.to_lowercase();
        s.contains("active") || s.contains("query") || s.contains("running") || (engine == "redis" && !c.query.is_empty())
    }).count();
    let idle_connections = total_connections.saturating_sub(active_connections);

    Ok(DatabaseConnectionStats {
        total_connections,
        active_connections,
        idle_connections,
        max_connections_limit,
        connections,
    })
}

#[tauri::command]
pub async fn terminate_database_connection(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    connection_id: String,
    credentials: Option<DatabaseCredentials>,
    confirmation_token: Option<String>,
) -> CommandResult<String> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }
    if connection_id.trim().is_empty() {
        return Err(CommandError::Validation("Connection ID cannot be empty".into()));
    }

    // Validate numeric/safe connection identifier to prevent SQL/command injection
    let conn_id_trimmed = connection_id.trim();
    if !conn_id_trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err(CommandError::Validation("Connection ID must be a numeric PID / client ID".into()));
    }

    consume_token(confirmation_token.as_deref()).await?;

    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let started = Instant::now();
    let (default_port, target_db, body) = match engine.as_str() {
        "mysql" => (
            3306,
            "mysql",
            r#"__scc_run_mysql_tsv "KILL $SCC_QUERY;""#,
        ),
        "redis" => (
            6379,
            "db0",
            r#"__scc_run_redis "CLIENT KILL ID $SCC_QUERY""#,
        ),
        _ => (
            5432,
            "postgres",
            r#"__scc_run_pg_tsv "SELECT pg_terminate_backend($SCC_QUERY);""#,
        ),
    };

    let script = build_db_script(&creds, default_port, target_db, conn_id_trimmed, body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(10)).await;
    drop(session);

    let duration_ms = started.elapsed().as_millis() as i64;

    match out_res {
        Ok(out) if out.exit_status == Some(0) => {
            let output = sanitize_error_text(&strip_noise_lines(&combine_error_output(&out)), &pass_for_redact);
            pass_for_redact.zeroize();
            if let Ok(conn) = state.db.lock() {
                log_activity(&conn, ActivityEntry {
                    server_id: Some(server_id.clone()),
                    action: actions::TERMINATE_DATABASE_CONNECTION.into(),
                    target: Some(format!("{}/{}", engine, conn_id_trimmed)),
                    status: "success".into(),
                    detail: Some(format!("Terminated database connection {}: {}", conn_id_trimmed, output)),
                    duration_ms: Some(duration_ms),
                });
            }
            Ok(format!("Connection {} terminated successfully", conn_id_trimmed))
        }
        Ok(out) => {
            let err_msg = sanitize_error_text(&strip_noise_lines(&combine_error_output(&out)), &pass_for_redact);
            pass_for_redact.zeroize();
            if let Ok(conn) = state.db.lock() {
                log_activity(&conn, ActivityEntry {
                    server_id: Some(server_id.clone()),
                    action: actions::TERMINATE_DATABASE_CONNECTION.into(),
                    target: Some(format!("{}/{}", engine, conn_id_trimmed)),
                    status: "failed".into(),
                    detail: Some(err_msg.clone()),
                    duration_ms: Some(duration_ms),
                });
            }
            Err(CommandError::Internal(if err_msg.is_empty() {
                format!("Failed to terminate connection {}", conn_id_trimmed)
            } else {
                err_msg
            }))
        }
        Err(e) => {
            let err_msg = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            if let Ok(conn) = state.db.lock() {
                log_activity(&conn, ActivityEntry {
                    server_id: Some(server_id.clone()),
                    action: actions::TERMINATE_DATABASE_CONNECTION.into(),
                    target: Some(format!("{}/{}", engine, conn_id_trimmed)),
                    status: "failed".into(),
                    detail: Some(err_msg.clone()),
                    duration_ms: Some(duration_ms),
                });
            }
            Err(CommandError::Internal(err_msg))
        }
    }
}

#[tauri::command]
pub async fn get_database_schema_tables(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    database: String,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<DatabaseSchemaSummary> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }

    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;

    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let target_db = if database.trim().is_empty() {
        match engine.as_str() {
            "mysql" => "mysql".to_string(),
            "redis" => "db0".to_string(),
            "mongodb" => "test".to_string(),
            "clickhouse" => "default".to_string(),
            "sqlite" => "".to_string(),
            _ => "postgres".to_string(),
        }
    } else {
        database.trim().to_string()
    };

    let (default_port, body) = match engine.as_str() {
        "mysql" => (
            3306,
            r#"
SCHEMA_Q="SELECT TABLE_NAME, TABLE_SCHEMA, IFNULL(TABLE_ROWS, 0), CONCAT(ROUND(IFNULL(DATA_LENGTH + INDEX_LENGTH, 0) / 1024 / 1024, 2), ' MB'), TABLE_TYPE FROM information_schema.tables WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), TABLE_SCHEMA) ORDER BY IFNULL(DATA_LENGTH + INDEX_LENGTH, 0) DESC, TABLE_NAME LIMIT 300;"
__scc_run_mysql_tsv "$SCHEMA_Q"
"#,
        ),
        "redis" => (
            6379,
            r#"
__scc_run_redis "INFO keyspace"
RC=$?
[ $RC -ne 0 ] && exit $RC
echo "===MEMORY==="
__scc_run_redis "INFO memory" | grep "used_memory_human:" || true
"#,
        ),
        "sqlite" => (
            0,
            r#"
SCHEMA_Q="SELECT name, 'main', 0, 'SQLite', CASE WHEN type = 'view' THEN 'VIEW' ELSE 'BASE TABLE' END FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name LIMIT 300;"
__scc_run_sqlite_tsv "$SCHEMA_Q"
"#,
        ),
        "mongodb" => (
            27017,
            r#"
__scc_run_mongo_js "return db.getCollectionInfos().map(c => { let st = {}; try { st = db.getCollection(c.name).stats(); } catch(e) {} return { name: c.name, schema: db.getName(), row_estimate: st.count || 0, size_bytes: st.size || 0, table_type: c.type === 'view' ? 'VIEW' : 'COLLECTION' }; });"
"#,
        ),
        "clickhouse" => (
            9000,
            r#"
SCHEMA_Q="SELECT name, database, coalesce(total_rows, 0), formatReadableSize(coalesce(total_bytes, 0)), engine FROM system.tables WHERE database = currentDatabase() ORDER BY coalesce(total_bytes, 0) DESC, name LIMIT 300"
__scc_run_clickhouse_tsv "$SCHEMA_Q"
"#,
        ),
        _ => (
            5432,
            r#"
SCHEMA_Q="SELECT t.table_name, t.table_schema, COALESCE(NULLIF(c.reltuples, -1), 0)::bigint, CASE WHEN c.oid IS NOT NULL AND c.relkind IN ('r', 'p', 'm', 't') THEN pg_size_pretty(pg_total_relation_size(c.oid)) ELSE '0 bytes' END, t.table_type FROM information_schema.tables t LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = t.table_schema LEFT JOIN pg_catalog.pg_class c ON c.relname = t.table_name AND c.relnamespace = n.oid WHERE t.table_schema NOT IN ('information_schema', 'pg_catalog') AND t.table_schema NOT LIKE 'pg_toast%' ORDER BY (CASE WHEN c.oid IS NOT NULL AND c.relkind IN ('r', 'p', 'm', 't') THEN pg_total_relation_size(c.oid) ELSE 0 END) DESC, t.table_schema, t.table_name LIMIT 300;"
__scc_run_pg_tsv "$SCHEMA_Q"
"#,
        ),
    };

    let script = build_db_script(&creds, default_port, &target_db, "", body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(15)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };

    if out.exit_status != Some(0) {
        let err_msg = sanitize_error_text(&strip_noise_lines(&combine_error_output(&out)), &pass_for_redact);
        pass_for_redact.zeroize();
        return Err(CommandError::Internal(if err_msg.is_empty() {
            format!("Failed to load {} tables for '{}'", engine, target_db)
        } else {
            err_msg
        }));
    }

    pass_for_redact.zeroize();

    let clean_stdout = strip_noise_lines(&out.stdout);
    let mut tables: Vec<DatabaseTableInfo> = Vec::new();
    let mut keyspaces: Option<Vec<String>> = None;

    if engine == "redis" {
        let mut ks_vec = Vec::new();
        for line in clean_stdout.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("db") && trimmed.contains(':') {
                ks_vec.push(trimmed.to_string());
            }
        }
        keyspaces = Some(ks_vec);
    } else if engine == "mongodb" {
        if let Ok(arr) = serde_json::from_str::<Vec<serde_json::Value>>(clean_stdout.trim()) {
            for item in arr {
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if name.is_empty() { continue; }
                let schema = item.get("schema").and_then(|v| v.as_str()).unwrap_or(&target_db).to_string();
                let rows = item.get("row_estimate").and_then(|v| v.as_i64()).unwrap_or(0);
                let bytes = item.get("size_bytes").and_then(|v| v.as_u64()).unwrap_or(0);
                let size = if bytes >= 1024 * 1024 {
                    format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
                } else if bytes >= 1024 {
                    format!("{:.1} KB", bytes as f64 / 1024.0)
                } else {
                    format!("{} B", bytes)
                };
                let t_type = item.get("table_type").and_then(|v| v.as_str()).unwrap_or("COLLECTION").to_string();
                tables.push(DatabaseTableInfo {
                    name,
                    schema,
                    row_estimate: rows,
                    total_size_pretty: size,
                    table_type: t_type,
                });
            }
        }
    } else {
        for line in clean_stdout.lines().skip(1) {
            let trimmed = line.trim_end();
            if trimmed.is_empty() || (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)"))) {
                continue;
            }
            let cols: Vec<&str> = trimmed.split('\t').collect();
            if cols.len() >= 4 {
                let name = cols[0].trim().to_string();
                let schema = cols.get(1).copied().unwrap_or("public").trim().to_string();
                let rows = cols.get(2).and_then(|v| v.trim().parse::<i64>().ok()).unwrap_or(0);
                let size = cols.get(3).copied().unwrap_or("0 kB").trim().to_string();
                let t_type = cols.get(4).copied().unwrap_or("BASE TABLE").trim().to_string();

                tables.push(DatabaseTableInfo {
                    name,
                    schema,
                    row_estimate: rows,
                    total_size_pretty: size,
                    table_type: t_type,
                });
            }
        }
    }

    let total_tables = tables.len();

    Ok(DatabaseSchemaSummary {
        database: target_db,
        engine,
        tables,
        total_tables,
        keyspaces,
    })
}

fn sanitize_sql_literal(input: &str) -> String {
    input.replace('\'', "''")
}

fn sanitize_sql_ident(input: &str) -> String {
    input
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
        .collect()
}

#[tauri::command]
pub async fn get_table_structure(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    database: String,
    table_name: String,
    schema: Option<String>,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<DatabaseTableStructure> {
    if server_id.trim().is_empty() || table_name.trim().is_empty() {
        return Err(CommandError::Validation("Server ID and table name are required".into()));
    }
    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let clean_table = sanitize_sql_literal(table_name.trim());
    let clean_schema = sanitize_sql_literal(schema.as_deref().unwrap_or("public").trim());
    let ident_table = sanitize_sql_ident(table_name.trim());
    let ident_schema = sanitize_sql_ident(schema.as_deref().unwrap_or("public").trim());

    let (default_port, target_db, body) = match engine.as_str() {
        "mysql" => {
            let db_n = if database.trim().is_empty() { "mysql" } else { database.trim() };
            let b = format!(
                r#"
echo "===COLS==="
__scc_run_mysql_tsv "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, IFNULL(COLUMN_DEFAULT, ''), COLUMN_KEY, EXTRA FROM information_schema.columns WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), '{clean_schema}') AND TABLE_NAME = '{clean_table}' ORDER BY ORDINAL_POSITION;"
echo "===IDX==="
__scc_run_mysql_tsv "SELECT INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', '), MAX(CASE WHEN NON_UNIQUE = 0 THEN 1 ELSE 0 END), MAX(CASE WHEN INDEX_NAME = 'PRIMARY' THEN 1 ELSE 0 END), MAX(INDEX_TYPE) FROM information_schema.statistics WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), '{clean_schema}') AND TABLE_NAME = '{clean_table}' GROUP BY INDEX_NAME;"
echo "===FK==="
__scc_run_mysql_tsv "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_TABLE_SCHEMA, REFERENCED_COLUMN_NAME FROM information_schema.key_column_usage WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), '{clean_schema}') AND TABLE_NAME = '{clean_table}' AND REFERENCED_TABLE_NAME IS NOT NULL;"
echo "===DDL==="
__scc_run_mysql_tsv "SHOW CREATE TABLE \`{ident_table}\`;"
"#
            );
            (3306, db_n.to_string(), b)
        }
        "sqlite" => {
            let b = format!(
                r#"
echo "===COLS==="
__scc_run_sqlite_tsv "SELECT name, COALESCE(NULLIF(type, ''), 'TEXT'), CASE WHEN \"notnull\" = 0 THEN 'YES' ELSE 'NO' END, COALESCE(dflt_value, ''), CASE WHEN pk > 0 THEN 'PRI' ELSE '' END, '' FROM pragma_table_info('{clean_table}');"
echo "===IDX==="
__scc_run_sqlite_tsv "SELECT il.name, COALESCE(GROUP_CONCAT(ii.name, ', '), ''), il.\"unique\", CASE WHEN il.origin = 'pk' THEN 1 ELSE 0 END, il.origin FROM pragma_index_list('{clean_table}') il LEFT JOIN pragma_index_info(il.name) ii ON 1=1 GROUP BY il.name;"
echo "===FK==="
__scc_run_sqlite_tsv "SELECT 'fk_' || id, \"from\", \"table\", 'main', \"to\", on_update, on_delete FROM pragma_foreign_key_list('{clean_table}');"
echo "===DDL==="
__scc_run_sqlite_tsv "SELECT sql FROM sqlite_master WHERE name = '{clean_table}';"
"#
            );
            (0, database.trim().to_string(), b)
        }
        "clickhouse" => {
            let db_n = if database.trim().is_empty() { "default" } else { database.trim() };
            let b = format!(
                r#"
echo "===COLS==="
__scc_run_clickhouse_tsv "SELECT name, type, 'NO', default_expression, CASE WHEN is_in_primary_key = 1 THEN 'PRI' ELSE '' END, default_kind FROM system.columns WHERE database = currentDatabase() AND table = '{clean_table}'"
echo "===IDX==="
echo "===FK==="
echo "===DDL==="
__scc_run_clickhouse_tsv "SHOW CREATE TABLE \`{ident_table}\`"
"#
            );
            (9000, db_n.to_string(), b)
        }
        "mongodb" => {
            let db_n = if database.trim().is_empty() { "test" } else { database.trim() };
            let b = format!(
                r#"
echo "===MONGO==="
__scc_run_mongo_js "const c = db.getCollection('{clean_table}'); const docs = c.find().limit(25).toArray(); const fields = {{}}; docs.forEach(d => Object.keys(d).forEach(k => {{ const t = Array.isArray(d[k]) ? 'array' : d[k] === null ? 'null' : typeof d[k]; if (!fields[k]) fields[k] = t; }})); const idxs = c.getIndexes ? c.getIndexes() : []; return {{ columns: Object.entries(fields).map(([n, t]) => ({{ name: n, data_type: t, is_pk: n === '_id' }})), indexes: idxs }};"
"#
            );
            (27017, db_n.to_string(), b)
        }
        _ => {
            let db_n = if database.trim().is_empty() { "postgres" } else { database.trim() };
            let b = format!(
                r#"
echo "===COLS==="
__scc_run_pg_tsv "SELECT c.column_name, c.data_type || COALESCE('(' || c.character_maximum_length || ')', ''), c.is_nullable, COALESCE(c.column_default, ''), CASE WHEN tc.constraint_type = 'PRIMARY KEY' THEN 'PRI' ELSE '' END, '' FROM information_schema.columns c LEFT JOIN information_schema.key_column_usage kcu ON kcu.table_schema = c.table_schema AND kcu.table_name = c.table_name AND kcu.column_name = c.column_name LEFT JOIN information_schema.table_constraints tc ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema AND tc.constraint_type = 'PRIMARY KEY' WHERE c.table_schema = '{clean_schema}' AND c.table_name = '{clean_table}' ORDER BY c.ordinal_position;"
echo "===IDX==="
__scc_run_pg_tsv "SELECT i.relname, COALESCE(string_agg(a.attname, ', ' ORDER BY k.n), ''), ix.indisunique::int, ix.indisprimary::int, am.amname FROM pg_class t JOIN pg_namespace ns ON ns.oid = t.relnamespace JOIN pg_index ix ON ix.indrelid = t.oid JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_am am ON am.oid = i.relam LEFT JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, n) ON true LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum WHERE ns.nspname = '{clean_schema}' AND t.relname = '{clean_table}' GROUP BY i.relname, ix.indisunique, ix.indisprimary, am.amname ORDER BY ix.indisprimary DESC, i.relname;"
echo "===FK==="
__scc_run_pg_tsv "SELECT tc.constraint_name, kcu.column_name, ccu.table_name, ccu.table_schema, ccu.column_name, rc.update_rule, rc.delete_rule FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema LEFT JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name AND rc.constraint_schema = tc.table_schema WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = '{clean_schema}' AND tc.table_name = '{clean_table}';"
"#
            );
            (5432, db_n.to_string(), b)
        }
    };

    let script = build_db_script(&creds, default_port, &target_db, "", &body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(20)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };
    pass_for_redact.zeroize();

    let clean_stdout = strip_noise_lines(&out.stdout);
    let mut columns: Vec<DatabaseColumnInfo> = Vec::new();
    let mut indexes: Vec<DatabaseIndexInfo> = Vec::new();
    let mut foreign_keys: Vec<DatabaseForeignKeyInfo> = Vec::new();
    let mut ddl_lines: Vec<String> = Vec::new();

    if engine == "mongodb" {
        let json_part = clean_stdout.split("===MONGO===").nth(1).unwrap_or(clean_stdout.as_str()).trim();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(json_part) {
            if let Some(cols_arr) = val.get("columns").and_then(|v| v.as_array()) {
                for c in cols_arr {
                    columns.push(DatabaseColumnInfo {
                        name: c.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        data_type: c.get("data_type").and_then(|v| v.as_str()).unwrap_or("mixed").to_string(),
                        nullable: true,
                        default_value: None,
                        is_primary_key: c.get("is_pk").and_then(|v| v.as_bool()).unwrap_or(false),
                        extra: String::new(),
                    });
                }
            }
            if let Some(idx_arr) = val.get("indexes").and_then(|v| v.as_array()) {
                for ix in idx_arr {
                    let name = ix.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let key_str = ix.get("key").map(|v| v.to_string()).unwrap_or_default();
                    let unique = ix.get("unique").and_then(|v| v.as_bool()).unwrap_or(false);
                    indexes.push(DatabaseIndexInfo {
                        name: name.clone(),
                        columns: key_str,
                        is_unique: unique || name == "_id_",
                        is_primary: name == "_id_",
                        index_type: "btree".to_string(),
                    });
                }
            }
        }
    } else {
        let mut section = "";
        let mut skip_header = false;
        for line in clean_stdout.lines() {
            let trimmed = line.trim_end();
            if trimmed == "===COLS===" {
                section = "cols";
                skip_header = true;
                continue;
            } else if trimmed == "===IDX===" {
                section = "idx";
                skip_header = true;
                continue;
            } else if trimmed == "===FK===" {
                section = "fk";
                skip_header = true;
                continue;
            } else if trimmed == "===DDL===" {
                section = "ddl";
                skip_header = true;
                continue;
            }
            if trimmed.is_empty() || (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)"))) {
                continue;
            }
            if skip_header {
                skip_header = false;
                continue;
            }
            let parts: Vec<&str> = trimmed.split('\t').collect();
            match section {
                "cols" if parts.len() >= 2 => {
                    columns.push(DatabaseColumnInfo {
                        name: parts[0].trim().to_string(),
                        data_type: parts.get(1).copied().unwrap_or("").trim().to_string(),
                        nullable: parts.get(2).copied().unwrap_or("YES").trim().eq_ignore_ascii_case("YES"),
                        default_value: parts.get(3).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                        is_primary_key: parts.get(4).copied().unwrap_or("").trim().eq_ignore_ascii_case("PRI"),
                        extra: parts.get(5).copied().unwrap_or("").trim().to_string(),
                    });
                }
                "idx" if parts.len() >= 2 => {
                    indexes.push(DatabaseIndexInfo {
                        name: parts[0].trim().to_string(),
                        columns: parts.get(1).copied().unwrap_or("").trim().to_string(),
                        is_unique: parts.get(2).copied().unwrap_or("0").trim() == "1",
                        is_primary: parts.get(3).copied().unwrap_or("0").trim() == "1",
                        index_type: parts.get(4).copied().unwrap_or("btree").trim().to_string(),
                    });
                }
                "fk" if parts.len() >= 5 => {
                    foreign_keys.push(DatabaseForeignKeyInfo {
                        constraint_name: parts[0].trim().to_string(),
                        column_name: parts[1].trim().to_string(),
                        referenced_table: parts[2].trim().to_string(),
                        referenced_schema: parts[3].trim().to_string(),
                        referenced_column: parts[4].trim().to_string(),
                        on_update: parts.get(5).copied().unwrap_or("NO ACTION").trim().to_string(),
                        on_delete: parts.get(6).copied().unwrap_or("NO ACTION").trim().to_string(),
                    });
                }
                "ddl" => {
                    if parts.len() >= 2 && engine == "mysql" {
                        ddl_lines.push(parts[1].replace("\\n", "\n"));
                    } else {
                        ddl_lines.push(trimmed.replace("\\n", "\n"));
                    }
                }
                _ => {}
            }
        }
    }

    let ddl = if !ddl_lines.is_empty() {
        ddl_lines.join("\n")
    } else if !columns.is_empty() && engine != "mongodb" {
        let col_defs: Vec<String> = columns
            .iter()
            .map(|c| {
                let mut line = format!("  \"{}\" {}", c.name, c.data_type);
                if !c.nullable {
                    line.push_str(" NOT NULL");
                }
                if let Some(ref def) = c.default_value {
                    line.push_str(&format!(" DEFAULT {}", def));
                }
                if c.is_primary_key {
                    line.push_str(" PRIMARY KEY");
                }
                line
            })
            .collect();
        format!(
            "CREATE TABLE \"{}\".\"{}\" (\n{}\n);",
            ident_schema,
            ident_table,
            col_defs.join(",\n")
        )
    } else {
        String::new()
    };

    Ok(DatabaseTableStructure {
        table_name: table_name.trim().to_string(),
        schema: schema.unwrap_or_else(|| "public".to_string()),
        engine,
        columns,
        indexes,
        foreign_keys,
        ddl,
    })
}

#[tauri::command]
pub async fn get_database_erd(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    engine: String,
    database: String,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<DatabaseErdGraph> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }
    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let (default_port, target_db, body) = match engine.as_str() {
        "mysql" => {
            let db_n = if database.trim().is_empty() { "mysql" } else { database.trim() };
            let b = r#"
echo "===COLS==="
__scc_run_mysql_tsv "SELECT TABLE_NAME, TABLE_SCHEMA, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY FROM information_schema.columns WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), TABLE_SCHEMA) ORDER BY TABLE_NAME, ORDINAL_POSITION LIMIT 1500;"
echo "===FK==="
__scc_run_mysql_tsv "SELECT CONSTRAINT_NAME, TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.key_column_usage WHERE TABLE_SCHEMA = COALESCE(NULLIF(DATABASE(), ''), TABLE_SCHEMA) AND REFERENCED_TABLE_NAME IS NOT NULL LIMIT 500;"
"#;
            (3306, db_n.to_string(), b)
        }
        "sqlite" => {
            let b = r#"
echo "===COLS==="
__scc_run_sqlite_tsv "SELECT m.name, 'main', p.name, COALESCE(NULLIF(p.type, ''), 'TEXT'), CASE WHEN p.\"notnull\" = 0 THEN 'YES' ELSE 'NO' END, CASE WHEN p.pk > 0 THEN 'PRI' ELSE '' END FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid;"
echo "===FK==="
__scc_run_sqlite_tsv "SELECT 'fk_' || m.name || '_' || f.id, m.name, f.\"from\", f.\"table\", f.\"to\" FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%';"
"#;
            (0, database.trim().to_string(), b)
        }
        _ => {
            let db_n = if database.trim().is_empty() { "postgres" } else { database.trim() };
            let b = r#"
echo "===COLS==="
__scc_run_pg_tsv "SELECT c.table_name, c.table_schema, c.column_name, c.data_type, c.is_nullable, CASE WHEN tc.constraint_type = 'PRIMARY KEY' THEN 'PRI' ELSE '' END FROM information_schema.columns c LEFT JOIN information_schema.key_column_usage kcu ON kcu.table_schema = c.table_schema AND kcu.table_name = c.table_name AND kcu.column_name = c.column_name AND kcu.position_in_unique_constraint IS NULL LEFT JOIN information_schema.table_constraints tc ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema AND tc.constraint_type = 'PRIMARY KEY' WHERE c.table_schema NOT IN ('information_schema', 'pg_catalog') AND c.table_schema NOT LIKE 'pg_toast%' ORDER BY c.table_schema, c.table_name, c.ordinal_position LIMIT 1500;"
echo "===FK==="
__scc_run_pg_tsv "SELECT tc.constraint_name, tc.table_name, kcu.column_name, ccu.table_name, ccu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema NOT IN ('information_schema', 'pg_catalog') LIMIT 500;"
"#;
            (5432, db_n.to_string(), b)
        }
    };

    let script = build_db_script(&creds, default_port, &target_db, "", body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(20)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };
    pass_for_redact.zeroize();

    let clean_stdout = strip_noise_lines(&out.stdout);
    let mut table_order: Vec<(String, String)> = Vec::new();
    let mut table_cols: HashMap<String, Vec<DatabaseColumnInfo>> = HashMap::new();
    let mut edges: Vec<DatabaseErdEdge> = Vec::new();

    let mut section = "";
    let mut skip_header = false;
    for line in clean_stdout.lines() {
        let trimmed = line.trim_end();
        if trimmed == "===COLS===" {
            section = "cols";
            skip_header = true;
            continue;
        } else if trimmed == "===FK===" {
            section = "fk";
            skip_header = true;
            continue;
        }
        if trimmed.is_empty() || (trimmed.starts_with('(') && (trimmed.ends_with("rows)") || trimmed.ends_with("row)"))) {
            continue;
        }
        if skip_header {
            skip_header = false;
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\t').collect();
        if section == "cols" && parts.len() >= 4 {
            let t_name = parts[0].trim().to_string();
            let t_schema = parts[1].trim().to_string();
            if !table_cols.contains_key(&t_name) {
                table_order.push((t_name.clone(), t_schema));
                table_cols.insert(t_name.clone(), Vec::new());
            }
            if let Some(vec) = table_cols.get_mut(&t_name) {
                vec.push(DatabaseColumnInfo {
                    name: parts[2].trim().to_string(),
                    data_type: parts[3].trim().to_string(),
                    nullable: parts.get(4).copied().unwrap_or("YES").trim().eq_ignore_ascii_case("YES"),
                    default_value: None,
                    is_primary_key: parts.get(5).copied().unwrap_or("").trim().eq_ignore_ascii_case("PRI"),
                    extra: String::new(),
                });
            }
        } else if section == "fk" && parts.len() >= 5 {
            edges.push(DatabaseErdEdge {
                constraint_name: parts[0].trim().to_string(),
                from_table: parts[1].trim().to_string(),
                from_column: parts[2].trim().to_string(),
                to_table: parts[3].trim().to_string(),
                to_column: parts[4].trim().to_string(),
            });
        }
    }

    let tables = table_order
        .into_iter()
        .map(|(name, schema)| DatabaseErdTable {
            columns: table_cols.remove(&name).unwrap_or_default(),
            name,
            schema,
        })
        .collect();

    Ok(DatabaseErdGraph {
        database: target_db,
        engine,
        tables,
        edges,
    })
}

#[tauri::command]
pub async fn get_redis_keys(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    database: String,
    pattern: Option<String>,
    limit: Option<u32>,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<Vec<RedisKeyEntry>> {
    if server_id.trim().is_empty() {
        return Err(CommandError::Validation("Server ID cannot be empty".into()));
    }
    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let pat = pattern.unwrap_or_else(|| "*".to_string());
    let clean_pat = pat.trim().replace('\'', "").replace('"', "");
    let count = limit.unwrap_or(100).clamp(1, 500);
    let target_db = if database.trim().is_empty() { "db0" } else { database.trim() };

    let body = format!(
        r#"
RAW_KEYS=$(__scc_run_redis "SCAN 0 MATCH {clean_pat} COUNT {count}")
RC=$?
[ $RC -ne 0 ] && exit $RC
printf '%s\n' "$RAW_KEYS" | tail -n +2 | head -n {count} | while IFS= read -r K; do
    [ -z "$K" ] && continue
    K_ESC=$(printf '%s' "$K" | sed 's/"/\\"/g')
    KT=$(__scc_run_redis "TYPE \"$K_ESC\"" | tr -d '\r')
    KTTL=$(__scc_run_redis "TTL \"$K_ESC\"" | tr -d '\r')
    printf '%s\t%s\t%s\n' "$K" "$KT" "$KTTL"
done
"#
    );

    let script = build_db_script(&creds, 6379, target_db, "", &body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(20)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };
    pass_for_redact.zeroize();

    let mut keys = Vec::new();
    for line in strip_noise_lines(&out.stdout).lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 3 && !parts[0].trim().is_empty() {
            keys.push(RedisKeyEntry {
                key: parts[0].to_string(),
                key_type: parts[1].trim().to_string(),
                ttl_seconds: parts[2].trim().parse::<i64>().unwrap_or(-1),
            });
        }
    }
    Ok(keys)
}

#[tauri::command]
pub async fn get_redis_key_value(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    database: String,
    key: String,
    credentials: Option<DatabaseCredentials>,
) -> CommandResult<RedisKeyValue> {
    if server_id.trim().is_empty() || key.trim().is_empty() {
        return Err(CommandError::Validation("Server ID and Redis key are required".into()));
    }
    let creds = credentials.unwrap_or_default();
    let mut pass_for_redact = creds.password.clone().unwrap_or_default();
    let sudo = resolve_sudo_context(&state.db, &server_id)?;
    let session_arc = state.session_manager
        .get_or_connect(server_id.clone(), state.db.clone(), app_handle.clone())
        .await?;
    let mut session = session_arc.lock().await;

    let target_db = if database.trim().is_empty() { "db0" } else { database.trim() };
    let key_esc = key.replace('"', "\\\"");
    let body = format!(
        r#"
KT=$(__scc_run_redis "TYPE \"{key_esc}\"" | tr -d '\r')
KTTL=$(__scc_run_redis "TTL \"{key_esc}\"" | tr -d '\r')
echo "TYPE:$KT"
echo "TTL:$KTTL"
echo "===VAL==="
case "$KT" in
    string) __scc_run_redis "GET \"{key_esc}\"" ;;
    hash) __scc_run_redis "HGETALL \"{key_esc}\"" ;;
    list) __scc_run_redis "LRANGE \"{key_esc}\" 0 199" ;;
    set) __scc_run_redis "SMEMBERS \"{key_esc}\"" ;;
    zset) __scc_run_redis "ZRANGE \"{key_esc}\" 0 199 WITHSCORES" ;;
    *) __scc_run_redis "DUMP \"{key_esc}\"" ;;
esac
"#
    );

    let script = build_db_script(&creds, 6379, target_db, "", &body);
    let out_res = exec_bash_script(&mut session, &sudo, &script, Duration::from_secs(15)).await;
    drop(session);

    let out = match out_res {
        Ok(o) => o,
        Err(e) => {
            let safe_err = sanitize_error_text(&e.to_string(), &pass_for_redact);
            pass_for_redact.zeroize();
            return Err(CommandError::Internal(safe_err));
        }
    };
    pass_for_redact.zeroize();

    let clean_stdout = strip_noise_lines(&out.stdout);
    let mut key_type = "string".to_string();
    let mut ttl_seconds = -1_i64;
    let mut val_lines = Vec::new();
    let mut in_val = false;
    for line in clean_stdout.lines() {
        if !in_val {
            if let Some(t) = line.strip_prefix("TYPE:") {
                key_type = t.trim().to_string();
            } else if let Some(ttl) = line.strip_prefix("TTL:") {
                ttl_seconds = ttl.trim().parse::<i64>().unwrap_or(-1);
            } else if line.trim() == "===VAL===" {
                in_val = true;
            }
        } else {
            val_lines.push(line);
        }
    }

    Ok(RedisKeyValue {
        key,
        key_type,
        ttl_seconds,
        value: val_lines.join("\n"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_credentials_debug_redacts_password() {
        let creds = DatabaseCredentials {
            host: Some("127.0.0.1".into()),
            port: Some(5432),
            user: Some("dbuser".into()),
            password: Some("super_secret_pw_999".into()),
        };
        let dbg = format!("{:?}", creds);
        assert!(!dbg.contains("super_secret_pw_999"));
        assert!(dbg.contains("[REDACTED]"));
        assert!(dbg.contains("dbuser"));
    }

    #[test]
    fn test_destructive_query_detection_normalizes_whitespace() {
        assert!(is_query_destructive("DROP TABLE users;"));
        assert!(is_query_destructive("  delete\nfrom users where id = 1;"));
        assert!(is_query_destructive("GRANT ALL ON DATABASE app TO public;"));
        assert!(is_query_destructive("FLUSHALL"));
        assert!(!is_query_destructive("SELECT * FROM users WHERE name = 'update';"));
    }

    #[test]
    fn test_build_db_script_avoids_bash_c_quote_breakage_and_hides_raw_secrets() {
        let creds = DatabaseCredentials {
            host: None,
            port: Some(5432),
            user: Some("app_user".into()),
            password: Some("p'a$s\"w0rd!".into()),
        };
        let query = "SELECT 'ok' AS status, E'\\t' AS tab FROM logs WHERE msg <> $$bad$$;";
        let script = build_db_script(&creds, 5432, "app_db", query, "__scc_run_pg_tsv \"$SCC_QUERY\"");
        assert!(!script.contains("p'a$s\"w0rd!"));
        assert!(!script.contains("SELECT 'ok'"));
        assert!(script.contains("-F $'\\t'"));
        assert!(script.contains("ORDER_PROTECTED") || script.contains("base64 -d"));
    }
}

