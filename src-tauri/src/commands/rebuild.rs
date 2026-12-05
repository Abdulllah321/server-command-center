use serde::{Deserialize, Serialize};
use crate::AppState;
use crate::error::{CommandResult, CommandError};
use crate::db::{log_activity, ActivityEntry};
use rusqlite::OptionalExtension;
use uuid::Uuid;
use std::time::Instant;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RebuildStep {
    pub label: String,
    pub command: String,
    pub continue_on_error: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct RebuildProfile {
    pub id: String,
    pub name: String,
    pub steps: Vec<RebuildStep>,
    pub is_builtin: bool,
    pub created_at: String,
}

#[derive(Deserialize)]
pub struct CreateProfileOptions {
    pub name: String,
    pub steps: Vec<RebuildStep>,
}

#[derive(Deserialize)]
pub struct UpdateProfileOptions {
    pub name: String,
    pub steps: Vec<RebuildStep>,
}

pub fn seed_builtin_profiles(conn: &rusqlite::Connection) -> CommandResult<()> {
    let builtins = vec![
        (
            "Next.js (Zero-Downtime Staging Swap)",
            vec![
                RebuildStep { label: "1. Pre-flight & Git Pull".into(), command: "git fetch origin -q && git pull origin main -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Isolated Staging Preparation".into(), command: "export NODE_OPTIONS=\"--max-old-space-size=3072\" && rm -rf _build_tmp && mkdir -p _build_tmp && rsync -a --exclude='node_modules' --exclude='.next' --exclude='dist' ./ _build_tmp/".into(), continue_on_error: false },
                RebuildStep { label: "3. Cached Dependency Check".into(), command: "cd _build_tmp && if [ -f bun.lockb ] || [ -f bun.lock ]; then LFILE=$([ -f bun.lockb ] && echo \"bun.lockb\" || echo \"bun.lock\"); NHASH=$(sha256sum \"$LFILE\" | awk '{print $1}'); OHASH=$([ -f ../.lockfile.hash ] && cat ../.lockfile.hash || echo \"\"); if [ \"$NHASH\" = \"$OHASH\" ] && [ -d ../node_modules ]; then cp -al ../node_modules ./node_modules 2>/dev/null || cp -r ../node_modules ./node_modules; else (bun install --silent || npm install --silent); echo \"$NHASH\" > ../.lockfile.hash; fi; else (bun install --silent || npm install --silent); fi".into(), continue_on_error: false },
                RebuildStep { label: "4. Compile Staged Next.js Build".into(), command: "cd _build_tmp && (bun run build || npm run build)".into(), continue_on_error: false },
                RebuildStep { label: "5. Atomic .next Swap & Rollback Point".into(), command: "rm -rf .next.bak && ([ -d .next ] && mv .next .next.bak || true) && mv _build_tmp/.next .next && ([ -d _build_tmp/node_modules ] && rm -rf node_modules && mv _build_tmp/node_modules node_modules || true) && rm -rf _build_tmp".into(), continue_on_error: false },
                RebuildStep { label: "6. PM2 Zero-Downtime Cluster Reload".into(), command: "if pm2 show {{pm2_name}} >/dev/null 2>&1; then if ! pm2 reload {{pm2_name}} --update-env; then echo \"Reload failed, rolling back .next...\"; rm -rf .next; mv .next.bak .next; pm2 reload {{pm2_name}} --update-env; exit 1; fi; else pm2 start \"bun run start\" --name \"{{pm2_name}}\" -i 2 --wait-ready || pm2 start npm --name \"{{pm2_name}}\" -i 2 -- start; pm2 save >/dev/null 2>&1 || true; fi".into(), continue_on_error: false },
            ],
        ),
        (
            "NestJS (Zero-Downtime Prisma Sync & Cluster Reload)",
            vec![
                RebuildStep { label: "1. Pre-flight & Git Pull".into(), command: "git fetch origin -q && git pull origin main -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Install Dependencies".into(), command: "export NODE_OPTIONS=\"--max-old-space-size=3072\" && (bun install --silent || npm install --silent)".into(), continue_on_error: false },
                RebuildStep { label: "3. Prisma Master & Tenant Sync".into(), command: "(bun run prisma:master:generate >/dev/null 2>&1 || true) && (bun run prisma:master:push >/dev/null 2>&1 || true) && (bun run prisma:tenant:generate >/dev/null 2>&1 || true) && (bun run prisma:tenant:push >/dev/null 2>&1 || true)".into(), continue_on_error: false },
                RebuildStep { label: "4. Compile NestJS Build".into(), command: "bun run build || npm run build".into(), continue_on_error: false },
                RebuildStep { label: "5. PM2 Zero-Downtime Cluster Reload".into(), command: "MAIN=\"dist/main.js\"; [ ! -f \"$MAIN\" ] && [ -f \"dist/src/main.js\" ] && MAIN=\"dist/src/main.js\"; if pm2 show {{pm2_name}} >/dev/null 2>&1; then pm2 reload {{pm2_name}} --update-env || pm2 restart {{pm2_name}} --update-env; else pm2 start \"$MAIN\" --name \"{{pm2_name}}\" -i 2 --wait-ready --listen-timeout 120000; pm2 save >/dev/null 2>&1 || true; fi".into(), continue_on_error: false },
            ],
        ),
        (
            "Direct In-Place Build (With Downtime)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git pull".into(), continue_on_error: false },
                RebuildStep { label: "2. Install Dependencies".into(), command: "bun install || npm install".into(), continue_on_error: false },
                RebuildStep { label: "3. Build In-Place".into(), command: "bun run build || npm run build".into(), continue_on_error: false },
                RebuildStep { label: "4. PM2 Restart".into(), command: "pm2 restart {{pm2_name}}".into(), continue_on_error: false },
            ],
        ),
        (
            "Next.js + Bun",
            vec![
                RebuildStep { label: "Pull Latest".into(), command: "git pull".into(), continue_on_error: false },
                RebuildStep { label: "Install Dependencies".into(), command: "bun install".into(), continue_on_error: false },
                RebuildStep { label: "Build".into(), command: "bun run build".into(), continue_on_error: false },
                RebuildStep { label: "Restart PM2".into(), command: "pm2 restart {{pm2_name}}".into(), continue_on_error: false },
            ],
        ),
        (
            "NestJS + Bun",
            vec![
                RebuildStep { label: "Pull Latest".into(), command: "git pull".into(), continue_on_error: false },
                RebuildStep { label: "Install Dependencies".into(), command: "bun install".into(), continue_on_error: false },
                RebuildStep { label: "Build".into(), command: "bun run build".into(), continue_on_error: false },
                RebuildStep { label: "Restart PM2".into(), command: "pm2 restart {{pm2_name}}".into(), continue_on_error: false },
            ],
        ),
        (
            "Turborepo / Monorepo (Zero-Downtime)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Install Workspace Deps".into(), command: "export NODE_OPTIONS=\"--max-old-space-size=4096\" && (bun install --silent || pnpm install --silent || npm install --silent)".into(), continue_on_error: false },
                RebuildStep { label: "3. Turborepo Build".into(), command: "export NODE_OPTIONS=\"--max-old-space-size=4096\" && (bunx turbo run build || npx turbo run build)".into(), continue_on_error: false },
                RebuildStep { label: "4. PM2 Reload Process".into(), command: "if pm2 show {{pm2_name}} >/dev/null 2>&1; then pm2 reload {{pm2_name}} --update-env || pm2 restart {{pm2_name}} --update-env; else echo \"PM2 process {{pm2_name}} not running — start apps from PM2 tab if needed\"; fi".into(), continue_on_error: false },
            ],
        ),
        (
            "Vite / React / Static SPA (Zero-Downtime)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Install Dependencies".into(), command: "export NODE_OPTIONS=\"--max-old-space-size=3072\" && (bun install --silent || pnpm install --silent || npm install --silent)".into(), continue_on_error: false },
                RebuildStep { label: "3. Build Static Bundle".into(), command: "bun run build || pnpm build || npm run build".into(), continue_on_error: false },
                RebuildStep { label: "4. Reload Nginx / PM2".into(), command: "(pm2 show {{pm2_name}} >/dev/null 2>&1 && pm2 reload {{pm2_name}} --update-env) || sudo systemctl reload nginx || sudo nginx -s reload || true".into(), continue_on_error: false },
            ],
        ),
        (
            "Python (FastAPI / Django / Flask + venv)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Setup venv & Install Deps".into(), command: "([ ! -d .venv ] && python3 -m venv .venv || true) && . .venv/bin/activate && (([ -f requirements.txt ] && pip install -q -r requirements.txt) || ([ -f pyproject.toml ] && pip install -q -e .) || true)".into(), continue_on_error: false },
                RebuildStep { label: "3. Django Migrate (If Present)".into(), command: "([ -f manage.py ] && .venv/bin/python manage.py migrate --noinput && .venv/bin/python manage.py collectstatic --noinput) || true".into(), continue_on_error: true },
                RebuildStep { label: "4. PM2 / Systemd Reload".into(), command: "(pm2 show {{pm2_name}} >/dev/null 2>&1 && pm2 reload {{pm2_name}} --update-env) || sudo systemctl restart {{pm2_name}} || true".into(), continue_on_error: false },
            ],
        ),
        (
            "Go (Binary Compile & Reload)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Download Go Modules".into(), command: "go mod download".into(), continue_on_error: false },
                RebuildStep { label: "3. Build Release Binary".into(), command: "mkdir -p bin && CGO_ENABLED=0 go build -ldflags=\"-s -w\" -o bin/{{pm2_name}} .".into(), continue_on_error: false },
                RebuildStep { label: "4. PM2 / Systemd Restart".into(), command: "(pm2 show {{pm2_name}} >/dev/null 2>&1 && pm2 restart {{pm2_name}} --update-env) || sudo systemctl restart {{pm2_name}} || (pm2 start ./bin/{{pm2_name}} --name \"{{pm2_name}}\" && pm2 save)".into(), continue_on_error: false },
            ],
        ),
        (
            "Rust (Cargo Release Build & Reload)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Cargo Build --release".into(), command: "cargo build --release".into(), continue_on_error: false },
                RebuildStep { label: "4. PM2 / Systemd Restart".into(), command: "(pm2 show {{pm2_name}} >/dev/null 2>&1 && pm2 restart {{pm2_name}} --update-env) || sudo systemctl restart {{pm2_name}} || true".into(), continue_on_error: false },
            ],
        ),
        (
            "Docker Compose (Build & Up -d)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Compose Build & Up".into(), command: "docker compose up -d --build --remove-orphans || docker-compose up -d --build --remove-orphans".into(), continue_on_error: false },
            ],
        ),
        (
            "Laravel (Artisan Migrate, Cache & PHP-FPM)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Composer Install".into(), command: "composer install --no-dev --optimize-autoloader --no-interaction".into(), continue_on_error: false },
                RebuildStep { label: "3. Artisan Migrate & Cache".into(), command: "php artisan migrate --force && php artisan config:cache && php artisan route:cache && php artisan view:cache".into(), continue_on_error: false },
                RebuildStep { label: "4. Build Frontend Assets (If Present)".into(), command: "([ -f package.json ] && (bun install --silent || npm install --silent) && (bun run build || npm run build)) || true".into(), continue_on_error: true },
                RebuildStep { label: "5. Queue Restart & PHP-FPM Reload".into(), command: "(php artisan queue:restart || true) && (sudo systemctl reload php*-fpm || sudo systemctl restart {{pm2_name}} || true)".into(), continue_on_error: false },
            ],
        ),
        (
            "PHP (Composer & PHP-FPM)",
            vec![
                RebuildStep { label: "1. Git Pull".into(), command: "git fetch origin -q && git pull --ff-only -q".into(), continue_on_error: false },
                RebuildStep { label: "2. Composer Install".into(), command: "([ -f composer.json ] && composer install --no-dev --optimize-autoloader --no-interaction) || true".into(), continue_on_error: false },
                RebuildStep { label: "3. Reload PHP-FPM / Nginx".into(), command: "sudo systemctl reload php*-fpm || sudo systemctl reload nginx || true".into(), continue_on_error: false },
            ],
        ),
        (
            "n8n Automation (Docker / PM2 Update & Restart)",
            vec![
                RebuildStep { label: "1. Pull Latest Image / Repo".into(), command: "([ -d .git ] && git pull --ff-only -q || true) && (docker compose pull || docker-compose pull || true)".into(), continue_on_error: false },
                RebuildStep { label: "2. Restart n8n Automation".into(), command: "(docker compose up -d --remove-orphans || docker-compose up -d --remove-orphans) || (pm2 show {{pm2_name}} >/dev/null 2>&1 && pm2 restart {{pm2_name}} --update-env) || true".into(), continue_on_error: false },
            ],
        ),
    ];

    for (name, steps) in builtins {
        let steps_json = serde_json::to_string(&steps)
            .map_err(|e| CommandError::Internal(format!("Failed to serialize builtin steps: {}", e)))?;
        
        conn.execute(
            "INSERT INTO rebuild_profiles (id, name, steps_json, is_builtin, created_at) 
             VALUES (?1, ?2, ?3, 1, datetime('now'))
             ON CONFLICT(name) DO UPDATE SET steps_json = ?3",
            rusqlite::params![Uuid::new_v4().to_string(), name, steps_json]
        ).map_err(|e| CommandError::Internal(format!("Failed to seed {}: {}", name, e)))?;
    }
    
    Ok(())
}

#[tauri::command]
pub async fn list_profiles(state: tauri::State<'_, AppState>) -> CommandResult<Vec<RebuildProfile>> {
    let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
    let mut stmt = conn.prepare("SELECT id, name, steps_json, is_builtin, created_at FROM rebuild_profiles ORDER BY name ASC")
        .map_err(|e| CommandError::Internal(e.to_string()))?;
        
    let rows = stmt.query_map([], |row| {
        let steps_str: String = row.get(2)?;
        // We do parsing in the map closure, but if it fails we just return empty vec or handle it safely.
        // Returning rusqlite::Result from map closure means we can't easily bubble up serde errors as CommandError inside it
        // so we'll parse it after collecting.
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            steps_str,
            row.get::<_, i32>(3)? == 1,
            row.get::<_, String>(4)?,
        ))
    }).map_err(|e| CommandError::Internal(e.to_string()))?;

    let mut profiles = Vec::new();
    for row_res in rows {
        let (id, name, steps_str, is_builtin, created_at) = row_res.map_err(|e| CommandError::Internal(e.to_string()))?;
        let steps = serde_json::from_str(&steps_str).unwrap_or_else(|_| vec![]);
        profiles.push(RebuildProfile {
            id,
            name,
            steps,
            is_builtin,
            created_at,
        });
    }

    Ok(profiles)
}

#[tauri::command]
pub async fn get_profile(state: tauri::State<'_, AppState>, id: String) -> CommandResult<RebuildProfile> {
    if id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Profile ID cannot be empty".into()));
    }

    let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
    
    let mut stmt = conn.prepare("SELECT id, name, steps_json, is_builtin, created_at FROM rebuild_profiles WHERE id = ?1")
        .map_err(|e| CommandError::Internal(e.to_string()))?;
        
    let row = stmt.query_row(rusqlite::params![id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i32>(3)? == 1,
            row.get::<_, String>(4)?,
        ))
    }).optional().map_err(|e| CommandError::Internal(e.to_string()))?;

    if let Some((id, name, steps_str, is_builtin, created_at)) = row {
        let steps = serde_json::from_str(&steps_str).unwrap_or_else(|_| vec![]);
        Ok(RebuildProfile { id, name, steps, is_builtin, created_at })
    } else {
        Err(CommandError::NotFound("Profile not found".into()))
    }
}

#[tauri::command]
pub async fn create_profile(
    state: tauri::State<'_, AppState>,
    opts: CreateProfileOptions,
) -> CommandResult<RebuildProfile> {
    if opts.name.trim().is_empty() {
        return Err(CommandError::InvalidInput("Profile name cannot be empty".into()));
    }

    let steps_json = serde_json::to_string(&opts.steps)
        .map_err(|e| CommandError::Internal(format!("Failed to serialize steps: {}", e)))?;
        
    let start = Instant::now();
    let id = Uuid::new_v4().to_string();
    
    {
        let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
        
        let res = conn.execute(
            "INSERT INTO rebuild_profiles (id, name, steps_json, is_builtin, created_at) VALUES (?1, ?2, ?3, 0, datetime('now'))",
            rusqlite::params![id, opts.name, steps_json]
        );
        
        let status = if res.is_ok() { "success" } else { "failed" };
        let detail = res.as_ref().err().map(|e| e.to_string());
        
        log_activity(&conn, ActivityEntry {
            server_id: None,
            action: "create_rebuild_profile".into(),
            target: Some(opts.name.clone()),
            status: status.into(),
            detail,
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });
        
        res.map_err(|e| CommandError::Internal(e.to_string()))?;
    }
    
    get_profile(state, id).await
}

#[tauri::command]
pub async fn update_profile(
    state: tauri::State<'_, AppState>,
    id: String,
    opts: UpdateProfileOptions,
) -> CommandResult<RebuildProfile> {
    if id.trim().is_empty() || opts.name.trim().is_empty() {
        return Err(CommandError::InvalidInput("ID and Name cannot be empty".into()));
    }

    let steps_json = serde_json::to_string(&opts.steps)
        .map_err(|e| CommandError::Internal(format!("Failed to serialize steps: {}", e)))?;

    let start = Instant::now();
    {
        let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
        
        // Check if it's builtin
        let is_builtin: i32 = conn.query_row(
            "SELECT is_builtin FROM rebuild_profiles WHERE id = ?1",
            rusqlite::params![id],
            |row| row.get(0)
        ).optional().map_err(|e| CommandError::Internal(e.to_string()))?
        .ok_or_else(|| CommandError::NotFound("Profile not found".into()))?;
        
        if is_builtin == 1 {
            return Err(CommandError::Forbidden("Cannot modify built-in profiles".into()));
        }
        
        let res = conn.execute(
            "UPDATE rebuild_profiles SET name = ?1, steps_json = ?2 WHERE id = ?3",
            rusqlite::params![opts.name, steps_json, id]
        );

        let status = if res.is_ok() { "success" } else { "failed" };
        let detail = res.as_ref().err().map(|e| e.to_string());
        
        log_activity(&conn, ActivityEntry {
            server_id: None,
            action: "update_rebuild_profile".into(),
            target: Some(opts.name.clone()),
            status: status.into(),
            detail,
            duration_ms: Some(start.elapsed().as_millis() as i64),
        });

        res.map_err(|e| CommandError::Internal(e.to_string()))?;
    }

    get_profile(state, id).await
}

#[tauri::command]
pub async fn delete_profile(
    state: tauri::State<'_, AppState>,
    id: String,
) -> CommandResult<()> {
    if id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Profile ID cannot be empty".into()));
    }

    let conn = state.db.lock().map_err(|_| CommandError::Internal("DB lock failed".into()))?;
    
    // Check if builtin
    let is_builtin: i32 = conn.query_row(
        "SELECT is_builtin FROM rebuild_profiles WHERE id = ?1",
        rusqlite::params![id],
        |row| row.get(0)
    ).optional().map_err(|e| CommandError::Internal(e.to_string()))?
    .ok_or_else(|| CommandError::NotFound("Profile not found".into()))?;
    
    if is_builtin == 1 {
        return Err(CommandError::Forbidden("Cannot delete built-in profiles".into()));
    }
    
    // Check for references in applications table
    let count: i32 = conn.query_row(
        "SELECT COUNT(*) FROM applications WHERE rebuild_profile_id = ?1",
        rusqlite::params![id],
        |row| row.get(0)
    ).map_err(|e| CommandError::Internal(e.to_string()))?;
    
    if count > 0 {
        return Err(CommandError::Forbidden(format!(
            "Cannot delete this profile because it is currently assigned to {} application(s).",
            count
        )));
    }
    
    let start = Instant::now();
    let res = conn.execute(
        "DELETE FROM rebuild_profiles WHERE id = ?1",
        rusqlite::params![id]
    );
    
    let status = if res.is_ok() { "success" } else { "failed" };
    let detail = res.as_ref().err().map(|e| e.to_string());
    
    log_activity(&conn, ActivityEntry {
        server_id: None,
        action: "delete_rebuild_profile".into(),
        target: Some(id.clone()),
        status: status.into(),
        detail,
        duration_ms: Some(start.elapsed().as_millis() as i64),
    });

    res.map_err(|e| CommandError::Internal(e.to_string()))?;
    
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredProject {
    pub path: String,
    pub project_root: String,
    pub name: String,
    pub stack: String,
    pub package_mgr: String,
    pub git_branch: String,
    pub is_git_repo: bool,
    pub has_prisma: bool,
    pub recommended_profile: String,
    pub suggested_pm2_name: String,
}

#[tauri::command]
pub async fn scan_remote_projects(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    base_path: Option<String>,
) -> CommandResult<Vec<DiscoveredProject>> {
    use base64::Engine as _;
    use russh::ChannelMsg;
    use tokio::time::{timeout, Duration};

    if server_id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let raw_base = base_path
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("/var/www");

    // Validate safe UNIX path characters
    if !raw_base.starts_with('/')
        || raw_base.contains("..")
        || !raw_base
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
    {
        return Err(CommandError::InvalidInput(
            "Base path must be an absolute path without '..' or special characters".into(),
        ));
    }

    let session_arc = state
        .session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let session = session_arc.lock().await;

    let script = format!(
        r#"
BASE="{base}"
if [ ! -d "$BASE" ]; then
  echo "__SCC_NO_DIR__"
  exit 0
fi

PM2_MAP=$(pm2 jlist 2>/dev/null | python3 -c '
import sys, json
try:
    arr = json.load(sys.stdin)
    for p in arr:
        name = p.get("name","")
        cwd = (p.get("pm2_env") or {{}}).get("pm_cwd","")
        if name and cwd:
            print(f"{{cwd}}\t{{name}}")
except Exception:
    pass
' 2>/dev/null || true)

find "$BASE" -maxdepth 3 \
  \( -name node_modules -o -name .git -o -name .next -o -name dist -o -name build -o -name .venv -o -name venv -o -name target -o -name vendor -o -name _build_tmp -o -name .turbo -o -name __pycache__ \) -prune \
  -o -type d -print 2>/dev/null | while IFS= read -r dir; do
  [ "$dir" = "$BASE" ] && continue

  STACK=""
  PKG_MGR="npm"
  PROFILE="Direct In-Place Build (With Downtime)"
  HAS_PRISMA="0"

  if [ -f "$dir/turbo.json" ] || [ -f "$dir/pnpm-workspace.yaml" ]; then
    STACK="turborepo"
    PROFILE="Turborepo / Monorepo (Zero-Downtime)"
  elif ([ -f "$dir/docker-compose.yml" ] || [ -f "$dir/docker-compose.yaml" ] || [ -f "$dir/compose.yml" ] || [ -f "$dir/compose.yaml" ]) && grep -qi "n8n" "$dir/"*compose*.y*ml 2>/dev/null; then
    STACK="n8n"
    PKG_MGR="docker"
    PROFILE="n8n Automation (Docker / PM2 Update & Restart)"
  elif [ -f "$dir/artisan" ] && [ -f "$dir/composer.json" ]; then
    STACK="laravel"
    PKG_MGR="composer"
    PROFILE="Laravel (Artisan Migrate, Cache & PHP-FPM)"
  elif [ -f "$dir/composer.json" ] || [ -f "$dir/index.php" ]; then
    STACK="php"
    PKG_MGR="composer"
    PROFILE="PHP (Composer & PHP-FPM)"
  elif [ -f "$dir/docker-compose.yml" ] || [ -f "$dir/docker-compose.yaml" ] || [ -f "$dir/compose.yml" ] || [ -f "$dir/compose.yaml" ]; then
    STACK="docker"
    PKG_MGR="docker"
    PROFILE="Docker Compose (Build & Up -d)"
  elif [ -f "$dir/go.mod" ]; then
    STACK="go"
    PKG_MGR="go"
    PROFILE="Go (Binary Compile & Reload)"
  elif [ -f "$dir/Cargo.toml" ]; then
    STACK="rust"
    PKG_MGR="cargo"
    PROFILE="Rust (Cargo Release Build & Reload)"
  elif [ -f "$dir/requirements.txt" ] || [ -f "$dir/pyproject.toml" ] || [ -f "$dir/manage.py" ]; then
    STACK="python"
    PKG_MGR="pip"
    PROFILE="Python (FastAPI / Django / Flask + venv)"
  elif [ -f "$dir/package.json" ]; then
    if grep -qi '"n8n"' "$dir/package.json" 2>/dev/null; then
      STACK="n8n"
      PROFILE="n8n Automation (Docker / PM2 Update & Restart)"
    elif [ -f "$dir/next.config.js" ] || [ -f "$dir/next.config.mjs" ] || [ -f "$dir/next.config.ts" ] || grep -q '"next"' "$dir/package.json" 2>/dev/null; then
      STACK="nextjs"
      PROFILE="Next.js (Zero-Downtime Staging Swap)"
    elif [ -f "$dir/nest-cli.json" ] || grep -q '"@nestjs/core"' "$dir/package.json" 2>/dev/null; then
      STACK="nestjs"
      PROFILE="NestJS (Zero-Downtime Prisma Sync & Cluster Reload)"
    elif [ -f "$dir/vite.config.ts" ] || [ -f "$dir/vite.config.js" ] || [ -f "$dir/vite.config.mjs" ] || grep -q '"vite"' "$dir/package.json" 2>/dev/null; then
      STACK="vite"
      PROFILE="Vite / React / Static SPA (Zero-Downtime)"
    else
      STACK="node"
      PROFILE="Direct In-Place Build (With Downtime)"
    fi
  else
    continue
  fi

  if [ "$STACK" = "turborepo" ] || [ "$STACK" = "nextjs" ] || [ "$STACK" = "nestjs" ] || [ "$STACK" = "vite" ] || [ "$STACK" = "node" ] || [ "$STACK" = "n8n" ]; then
    if [ -f "$dir/bun.lockb" ] || [ -f "$dir/bun.lock" ]; then
      PKG_MGR="bun"
    elif [ -f "$dir/pnpm-lock.yaml" ]; then
      PKG_MGR="pnpm"
    elif [ -f "$dir/yarn.lock" ]; then
      PKG_MGR="yarn"
    else
      PKG_MGR="npm"
    fi
  fi

  if [ -f "$dir/prisma/schema.prisma" ] || [ -f "$dir/schema.prisma" ]; then
    HAS_PRISMA="1"
  fi

  IS_GIT="0"
  BRANCH="main"
  if [ -d "$dir/.git" ] || git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    IS_GIT="1"
    B=$(git -C "$dir" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")
    [ -n "$B" ] && [ "$B" != "HEAD" ] && BRANCH="$B"
  fi

  REL="${{dir#$BASE/}}"
  PROJ_ROOT="$BASE/${{REL%%/*}}"
  PM2_NAME=$(printf "%s\n" "$PM2_MAP" | awk -F'\t' -v d="$dir" '$1 == d {{print $2; exit}}')
  if [ -z "$PM2_NAME" ]; then
    PM2_NAME=$(printf "%s" "$REL" | tr '/' '-')
  fi

  printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n" \
    "$dir" "$PROJ_ROOT" "$REL" "$STACK" "$PKG_MGR" "$BRANCH" "$IS_GIT" "$HAS_PRISMA" "$PROFILE" "$PM2_NAME"
done
"#,
        base = raw_base
    );

    let b64 = base64::engine::general_purpose::STANDARD.encode(script.as_bytes());
    let exec_cmd = format!("echo \"{}\" | base64 -d | bash", b64);

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("SSH channel error: {}", e)))?;
    channel
        .exec(true, exec_cmd)
        .await
        .map_err(|e| CommandError::Internal(format!("SSH exec error: {}", e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;

    timeout(Duration::from_secs(25), async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExtendedData { data, .. } => stderr.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| CommandError::Internal("Timed out scanning remote projects".into()))?;

    if exit_code.unwrap_or(1) != 0 {
        return Err(CommandError::Internal(format!(
            "Remote project scan failed: {}",
            stderr.trim()
        )));
    }

    if stdout.contains("__SCC_NO_DIR__") {
        return Ok(Vec::new());
    }

    let mut results = Vec::new();
    for line in stdout.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 10 {
            continue;
        }
        results.push(DiscoveredProject {
            path: parts[0].to_string(),
            project_root: parts[1].to_string(),
            name: parts[2].to_string(),
            stack: parts[3].to_string(),
            package_mgr: parts[4].to_string(),
            git_branch: parts[5].to_string(),
            is_git_repo: parts[6] == "1",
            has_prisma: parts[7] == "1",
            recommended_profile: parts[8].to_string(),
            suggested_pm2_name: parts[9].to_string(),
        });
    }

    Ok(results)
}

#[tauri::command]
pub async fn configure_server_github_pat(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    mut github_token: String,
) -> CommandResult<String> {
    use base64::Engine as _;
    use russh::ChannelMsg;
    use tokio::time::{timeout, Duration};
    use zeroize::Zeroize;

    let clean_server = server_id.trim().to_string();
    let clean_token = github_token.trim().to_string();
    if clean_server.is_empty() || clean_token.is_empty() {
        github_token.zeroize();
        return Err(CommandError::InvalidInput(
            "Server ID and GitHub Token are required".into(),
        ));
    }

    // Store token in OS Keychain for future reference
    let _ = crate::secrets::keychain::store_secret(&format!("gh_pat_{}", clean_server), &clean_token);

    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;
    let session = session_arc.lock().await;

    // Encode credential line cleanly via base64 so token never appears in process args or logs
    let mut cred_line = format!("https://x-access-token:{}@github.com\n", clean_token);
    github_token.zeroize();
    let cred_b64 = base64::engine::general_purpose::STANDARD.encode(cred_line.as_bytes());
    cred_line.zeroize();

    let script = format!(
        r#"
set -e
git config --global credential.helper store
touch "$HOME/.git-credentials"
chmod 600 "$HOME/.git-credentials"
grep -v '@github.com' "$HOME/.git-credentials" > "$HOME/.git-credentials.tmp" 2>/dev/null || true
echo "{}" | base64 -d >> "$HOME/.git-credentials.tmp"
mv "$HOME/.git-credentials.tmp" "$HOME/.git-credentials"
chmod 600 "$HOME/.git-credentials"
echo "GH_PAT_CONFIGURED"
"#,
        cred_b64
    );

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("SSH channel error: {}", e)))?;
    channel
        .exec(true, script)
        .await
        .map_err(|e| CommandError::Internal(format!("SSH exec error: {}", e)))?;

    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;
    timeout(Duration::from_secs(15), async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::ExtendedData { data, .. } => stderr.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| CommandError::Internal("Timed out configuring GitHub credentials".into()))?;

    let res = if exit_code.unwrap_or(1) == 0 {
        Ok("Configured GitHub HTTPS token on server (~/.git-credentials)".to_string())
    } else {
        Err(CommandError::Internal(format!(
            "Failed to configure GitHub credentials: {}",
            crate::secrets::redact::redact_secrets(stderr.trim())
        )))
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "CONFIGURE_GITHUB_PAT".into(),
                target: Some("github.com".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: None,
            },
        );
    }

    res
}

#[tauri::command]
pub async fn generate_server_github_ssh_key(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<String> {
    use russh::ChannelMsg;
    use tokio::time::{timeout, Duration};

    if server_id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let session_arc = state
        .session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let session = session_arc.lock().await;

    let script = r#"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
if [ ! -f "$HOME/.ssh/id_ed25519_github" ]; then
  ssh-keygen -t ed25519 -N "" -C "scc-deploy@server" -f "$HOME/.ssh/id_ed25519_github" >/dev/null 2>&1
fi
ssh-keyscan -H github.com >> "$HOME/.ssh/known_hosts" 2>/dev/null || true
if ! grep -q "id_ed25519_github" "$HOME/.ssh/config" 2>/dev/null; then
  printf "\nHost github.com\n  HostName github.com\n  User git\n  IdentityFile ~/.ssh/id_ed25519_github\n  IdentitiesOnly yes\n" >> "$HOME/.ssh/config"
  chmod 600 "$HOME/.ssh/config"
fi
cat "$HOME/.ssh/id_ed25519_github.pub"
"#;

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("SSH channel error: {}", e)))?;
    channel
        .exec(true, script)
        .await
        .map_err(|e| CommandError::Internal(format!("SSH exec error: {}", e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;
    timeout(Duration::from_secs(20), async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExtendedData { data, .. } => stderr.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| CommandError::Internal("Timed out generating GitHub SSH key".into()))?;

    if exit_code.unwrap_or(1) != 0 || stdout.trim().is_empty() {
        return Err(CommandError::Internal(format!(
            "Failed to generate SSH key: {}",
            stderr.trim()
        )));
    }

    Ok(stdout.trim().to_string())
}

#[tauri::command]
pub async fn convert_repo_remote_to_ssh(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    repo_path: String,
) -> CommandResult<String> {
    use russh::ChannelMsg;
    use tokio::time::{timeout, Duration};

    let clean_path = repo_path.trim();
    if !clean_path.starts_with('/')
        || clean_path.contains("..")
        || !clean_path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
    {
        return Err(CommandError::InvalidInput("Invalid repository path".into()));
    }

    let session_arc = state
        .session_manager
        .get_or_connect(server_id, state.db.clone(), app_handle)
        .await?;
    let session = session_arc.lock().await;

    let script = format!(
        r#"
cd "{path}"
URL=$(git remote get-url origin 2>/dev/null || echo "")
if [ -z "$URL" ]; then
  echo "No origin remote found" >&2
  exit 1
fi
NEW_URL=$(printf "%s" "$URL" | sed -E 's|^https://([^@]+@)?github\.com/|git@github.com:|')
git remote set-url origin "$NEW_URL"
echo "$NEW_URL"
"#,
        path = clean_path
    );

    let mut channel = session
        .channel_open_session()
        .await
        .map_err(|e| CommandError::Internal(format!("SSH channel error: {}", e)))?;
    channel
        .exec(true, script)
        .await
        .map_err(|e| CommandError::Internal(format!("SSH exec error: {}", e)))?;

    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut exit_code: Option<u32> = None;
    timeout(Duration::from_secs(15), async {
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => stdout.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExtendedData { data, .. } => stderr.push_str(&String::from_utf8_lossy(&data)),
                ChannelMsg::ExitStatus { exit_status } => exit_code = Some(exit_status),
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| CommandError::Internal("Timed out updating git remote".into()))?;

    if exit_code.unwrap_or(1) != 0 {
        return Err(CommandError::Internal(format!(
            "Failed to convert remote to SSH: {}",
            stderr.trim()
        )));
    }

    Ok(stdout.trim().to_string())
}

