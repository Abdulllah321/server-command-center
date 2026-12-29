
/**
 * Software Update Checker for Server Command Center
 * Powered by Falah Tech (falah-tech.com)
 */

export const APP_VERSION = '2.1.0';
export const GITHUB_REPO = 'Abdulllah321/server-command-center';

export interface DocumentedRelease {
  summary: string;
  highlights: string[];
  features?: string[];
  fixes?: string[];
  performance?: string[];
}

export const DOCUMENTED_CHANGELOGS: Record<string, DocumentedRelease> = {
  'v2.1.0': {
    summary: 'Unified Web Server Manager (Nginx + Apache2): Manage both Nginx and Apache2 VirtualHosts side-by-side—with 1-click Apache2 VirtualHost presets (Node/Next.js Reverse Proxy, PHP/Laravel/WordPress, Static SPA), automatic apache2ctl configtest validation + rollback, a2ensite/a2dissite toggles, 1-click Certbot --apache SSL, and Apache module quick-toggles.',
    highlights: [
      'Full Apache2 VirtualHost Manager: Auto-detects Apache2/httpd, lists `/etc/apache2/sites-available/*.conf` with SSL & proxy badges, edits configs with automatic `apache2ctl configtest` validation (auto-reverts on syntax error), and toggles sites via `a2ensite`/`a2dissite`.',
      '1-Click Apache2 Site Presets: Generate clean configs for Node/Next.js Reverse Proxy (with WebSocket upgrade rules), PHP/Laravel/WordPress (`AllowOverride All`), or Static SPAs (`FallbackResource /index.html`).',
      '1-Click Certbot `--apache` SSL & Module Toggles: Issue Let\'s Encrypt HTTPS directly for Apache vhosts and toggle `rewrite`, `ssl`, `proxy`, `proxy_http`, `proxy_wstunnel`, `headers`, and `deflate` via `a2enmod`/`a2dismod`.'
    ],
    features: [
      'Added `get_apache_status_and_sites`, `get_apache_config`, `save_apache_config`, `toggle_apache_site`, `test_apache_config`, `reload_apache`, `toggle_apache_module`, and `issue_apache_ssl` Tauri commands.',
      'Upgraded `Nginx Proxy` tab to `Web Server (Nginx/Apache)` with dedicated `Nginx Sites`, `Apache2 VirtualHosts`, `SSL Watchdog`, and `Cloudflare Edge & WAF` sub-tabs.'
    ]
  },
  'v2.0.1': {
    summary: 'Zero-CMD Silent 1-Click Auto-Updater & Global Top Update Banner: Eliminates the flashing CMD window and manual Next/Next/Finish installer wizard—updates now display a persistent top-of-screen banner with a 1-click Update & Relaunch CTA that downloads silently, installs with /S, and relaunches automatically.',
    highlights: [
      'Global Top Update Banner with 1-Click CTA: Automatically checks GitHub Releases on launch and every 30 minutes, displaying a sleek banner at the top of every screen with an inline progress bar, `Update & Relaunch` CTA, and `What\'s New` link—no need to hunt inside Settings.',
      'Zero-CMD Silent Installer & Auto-Relaunch: Added `CREATE_NO_WINDOW` to the updater downloader and silent `/S` NSIS execution (plus portable `.exe` atomic swap) with automatic app relaunch—zero black CMD flashes and zero manual Next/Next clicks.'
    ],
    fixes: [
      'Fixed flashing CMD console window when downloading updates via `curl.exe` on Windows.',
      'Eliminated manual NSIS installer wizard clicks by passing `/S` silently and auto-relaunching the updated executable.'
    ]
  },
  'v2.0.0': {
    summary: 'End-to-End Encrypted Multi-Device Sync (Laptop <-> PC <-> Mobile) & Global Disk Guard + 1-Click Server Cleaner: Merge all your servers, backup crons, CI/CD apps, Cloudflare configs, and encrypted Keychain secrets across every device via Secret GitHub Gist or offline AES-256-GCM bundles, and prevent 48GB disk spikes with live disk breakdown & automated weekly cleanup.',
    highlights: [
      'End-to-End Encrypted Multi-Device Sync (Settings -> Device Sync): Non-destructive 2-way merge across Laptop, Desktop PC, and Mobile using Argon2id + AES-256-GCM encryption—unifying servers, backup cron schedules, CI/CD apps, groups, Cloudflare accounts, and encrypted credentials via 1-Click Secret GitHub Gist or offline encrypted `.sccsync` bundles.',
      'Global Disk Guard & 1-Click Server Cleaner (Server Overview): Live disk usage breakdown across `_build_tmp`/staging bombs, PM2 logs, systemd journalctl, APT cache, Docker build cache, `.scc_releases`, and Maildir storage—with 1-click `Reclaim Disk Space` and a toggleable Weekly Auto-Clean Cron (`/etc/cron.d/scc-disk-guard`, Sundays 4 AM).'
    ],
    features: [
      'Added `get_sync_status`, `save_sync_github_token`, `export_encrypted_sync_bundle`, `import_encrypted_sync_bundle`, and `sync_with_github_gist` Tauri commands.',
      'Added `inspect_server_disk_usage`, `reclaim_server_disk`, and `toggle_weekly_disk_guard_cron` Tauri commands.',
      'Added `DeviceSyncPanel` tab in `Settings` and `DiskGuardCard` in `ServerDetail` Overview.'
    ]
  },
  'v1.9.0': {
    summary: 'Agency Mail Completion Pack: 1-Click SnappyMail Webmail (webmail.domain.com + HTTPS), SMTP Relay Fallback for Port 25 Bypass (Resend/Brevo/AWS SES/Mailgun/Postmark), Multi-Domain Mail Hosting with Per-Domain 2048-bit OpenDKIM, and Fail2ban Mail Brute-Force Shield.',
    highlights: [
      '1-Click SnappyMail Webmail: Auto-installs lightweight SnappyMail via Nginx + PHP-FPM + Let\'s Encrypt SSL at `https://webmail.<domain>` so clients can log in from any browser.',
      'SMTP Relay Fallback (Port 25 Bypass): One-click presets for Resend, Brevo, AWS SES, Mailgun, and Postmark configure Postfix `relayhost` + SASL over port 587 with encrypted credentials—solving VPS providers that block outbound port 25.',
      'Multi-Domain Mail & Per-Domain DKIM: Add unlimited client domains on one VPS, each with its own isolated 2048-bit OpenDKIM key and DNS blueprint.',
      'Fail2ban Mail Brute-Force Shield: 1-click enables hardened `postfix`, `postfix-sasl`, and `dovecot` Fail2ban jails (5 retries -> 1h ban).'
    ],
    features: [
      'Added `install_webmail`, `configure_smtp_relay`, `add_mail_domain`, and `enable_mail_fail2ban` Tauri backend commands.',
      'Extended `get_mail_server_status` to detect hosted mail domains, active SMTP relay host, installed SnappyMail URL, and Fail2ban mail shield status.',
      'Added the `Webmail, Relay & Domains` sub-tab in `MailServerManager`.'
    ]
  },
  'v1.8.0': {
    summary: 'Agency Mail & Full DNS Automation Suite: 1-Click Cloudflare Mail DNS Auto-Sync (A, MX, SPF, DKIM, DMARC), Live Inbox Deliverability & Port 25 Audit (0–100 Score), Email Aliases & Catch-All Forwarding, and Live Mail Queue & Delivery Logs.',
    highlights: [
      '1-Click Cloudflare Mail DNS Auto-Sync: Select your connected Cloudflare Account & Zone in `Mail Server -> DNS Auto-Sync & Deliverability` and push all 5 required records (`A` DNS-Only grey-cloud, `MX` Priority 10, `SPF`, 2048-bit `DKIM`, and `DMARC`) cleanly without duplicates.',
      'Live Deliverability & Inbox Readiness Audit: Runs real-time `dig`/DNS propagation checks for `A`, `MX`, `SPF`, `DKIM`, `DMARC`, `PTR` (Reverse DNS), Let\'s Encrypt TLS, and outbound Port 25 reachability—scoring inbox readiness 0–100% with actionable fixes.',
      'Email Aliases & Catch-All Forwarding: Route `sales@domain.com`, `support@domain.com`, or catch-all `@domain.com` to `info@domain.com` or any external inbox via Postfix `virtual_alias_maps`.',
      'Live Mail Queue & Delivery Logs: Inspect `postqueue -p` and `/var/log/mail.log` directly in-app and flush stuck mail queues in 1 click.'
    ],
    features: [
      'Added `sync_mail_dns_to_cloudflare`, `verify_mail_deliverability`, `list_mail_aliases`, `upsert_mail_alias`, `delete_mail_alias`, `get_mail_logs_and_queue`, and `flush_mail_queue` Tauri commands.',
      'Reorganized `MailServerManager` into 3 agency workflows: `Mailboxes, Aliases & SMTP`, `DNS Auto-Sync & Deliverability`, and `Queue & Delivery Logs`.'
    ]
  },
  'v1.7.0': {
    summary: '1-Click Instant Mail Server (Postfix + Dovecot + OpenDKIM), Vercel-Style Immutable Releases & Instant Rollback, GitHub Push Auto-Deploy & 40GB Staging Temp Disk-Bomb Fix.',
    highlights: [
      '1-Click Instant Mail Server Tab: Zero-Docker native Postfix (SMTP 25/465/587) + Dovecot (IMAP 993 + SHA512-CRYPT virtual mailboxes) + OpenDKIM (2048-bit) + Let\'s Encrypt TLS setup, live service & queue monitor, mailbox manager, SMTP/IMAP `.env` snippet, Test Email sender, and copyable DNS Blueprint (A, MX, SPF, DKIM, DMARC, PTR).',
      'Vercel-Style Immutable Releases & Instant Rollback: Zero-downtime Next.js and NestJS builds now snapshot releases into `.scc_releases/` (auto-pruned to keep last 3) with 1-click Instant Rollback and a ready-to-copy GitHub Actions Auto-Deploy workflow.',
      'Critical Staging Temp Disk-Bomb Fix: Moved zero-downtime staging outside the repo into `/tmp/scc-stage-<hash>` with strict rsync excludes (`_build_tmp`, `.scc_releases`, `.git`, `.next.bak`), guaranteed post-failure/abort cleanup, 1500 MB / <95% disk pre-flight guard, and 1-click `Purge Temp & Old` disk recovery.'
    ],
    features: [
      'New `Mail Server` tab in Server Cockpit with `get_mail_server_status`, `install_mail_server`, `create_mailbox`, `delete_mailbox`, `send_test_email`, and `toggle_mail_services` commands.',
      'New `list_app_releases`, `rollback_app_release`, and `cleanup_build_artifacts` commands wired into the CI/CD Rebuild Deck.',
      'GitHub Push Auto-Deploy workflow generator (`.github/workflows/scc-deploy.yml`) with external staging, `trap` cleanup, 3-release retention, and auto-rollback on PM2 reload failure.'
    ],
    fixes: [
      'Fixed recursive `_build_tmp` self-copy in Next.js zero-downtime staging that could fill server disks (40GB+) on repeated or failed builds.',
      'Added guaranteed SSH cleanup of `/tmp/scc-stage-*` and `_build_tmp` whenever a pipeline fails or is aborted.'
    ]
  },
  'v1.6.5': {
    summary: 'Cron Backup Log Viewer & Instant Failure Diagnostics: Inspect the exact remote execution log (/var/scripts/scc_backup_<id>.log) and status file for any scheduled DB cron job directly in Backups -> Server Cron Schedules, with 1-click Run Now & Refresh.',
    highlights: [
      '1-Click `Log` Button on Every Cron Schedule: Failed cron jobs highlight their `Log` button in red so you can immediately see whether the failure came from PostgreSQL auth, missing `pg_dump`, Dropbox OAuth2 refresh, or disk permissions.',
      'Interactive Cron Log Modal: View the last 200 lines of remote cron output (with secrets redacted) and re-test immediately via `Run Now & Refresh`.'
    ]
  },
  'v1.6.4': {
    summary: '1-Click Terminal Root Elevation (sudo -i) & Keychain Password Copy: Non-root deploy users can now elevate to root (sudo -i) in 1 click inside the Terminal toolbar—automatically using their stored SSH/sudo Keychain password without echoing it or hunting for passwords.',
    highlights: [
      '1-Click `sudo -i (Root)` in Terminal: Automatically elevates non-root deploy user sessions to an interactive root shell using your stored OS Keychain sudo/SSH password (leading space + `read -s` keeps passwords out of shell history and terminal output).',
      'Copy User Password & Set Sudo PW: Copy your logged-in user\'s SSH/sudo password to clipboard in 1 click, or save a dedicated sudo password to OS Keychain directly from the Terminal toolbar.'
    ]
  },
  'v1.6.3': {
    summary: 'Universal Right-Click Context Menu System: A full system-wide right-click context menu now works everywhere in the app — logs, terminal, PM2 tables, activity history, rebuild output, file manager, and any text surface — with smart clipboard actions, copy/download for logs, paste/clear for terminal, and surface-specific actions.',
    highlights: [
      'Global Context Menu Provider: A single React context + portal system that intercepts every right-click in the app and builds intelligent clipboard-aware menus from the current selection and DOM context.',
      'Surface-Specific Actions: Log Viewer gets Copy Visible, Copy Full Buffer, Download .log, Pause/Resume, Clear. Terminal gets Copy, Paste, Scroll to Top/Bottom, Clear. PM2 rows get Copy Name, View Logs, Restart/Stop. Activity rows get Copy Detail. Rebuild step output gets Copy Step, Copy Full Pipeline.',
      'Smart Text Detection: Auto-detects URLs/hostnames to offer "Open in Browser" or "Copy Host", offers Google search for selected text, and handles input fields with Paste/Select All/Clear.',
      'Unified Code Architecture: Created `ContextMenu.tsx` provider and `use-surface-context-menu.ts` hook, replaced ad-hoc inline menus (Terminal) with the unified system, and added proper TypeScript types throughout.'
    ],
    features: [
      'ContextMenuProvider: App-wide context menu state via React context, renders via portal into document.body, auto-positions to avoid viewport overflow, dismisses on click-outside/scroll/Escape.',
      'useSurfaceContextMenu Hook: Typed hook with pre-built section builders for logs, terminal, pm2, activity, and rebuild surfaces.',
      'LogViewer Integration: Right-click on streaming pane triggers context-aware menu with Copy Filtered/Copy All/Download/Pause/Clear.',
      'Terminal Integration: Replaced ~60 lines of inline context menu state with the unified system; toolbar icons preserved.',
      'ActivityScreen Integration: Each activity row gets right-click with Copy Detail and Copy Action.',
      'Pm2Table Integration: Extracted Pm2ProcessRow component for hook compliance; each row gets Copy Name, View Logs, Restart, Stop.',
      'Rebuild Step Output Integration: Right-click on expanded step output panels to copy selection, copy step output, or copy full pipeline output.'
    ]
  },
  'v1.6.2': {
    summary: '1-Click Live -> Staging Database Sync: Dump your live PostgreSQL or MySQL database, stream it securely over SSH, take an automatic pre-sync Staging safety backup, and restore onto Staging (with optional table exclusions & post-sync SQL) in one click.',
    highlights: [
      'Live -> Staging DB Sync (`Databases -> Live -> Staging`): Pick any Source (Live) server + database and Target (Staging) server + database across PostgreSQL or MySQL/MariaDB.',
      'Pre-Sync Staging Safety Backup & Clean Recreate: Automatically saves `/var/backups/pre_sync_<target_db>_<ts>.sql.gz` on Staging before cleanly dropping/recreating and restoring the live snapshot.',
      'Exclude Tables & Post-Sync SQL: Skip heavy audit/log tables and run optional post-sync SQL (e.g. resetting staging URLs or test credentials) right after restore.'
    ]
  },
  'v1.6.1': {
    summary: '1-Click GitHub Private Repo Auth & Deploy Key Fix: Eliminates "Invalid username or token / Password authentication is not supported" failures during CI/CD pulls via server-side GitHub PAT (~/.git-credentials) or SSH Deploy Key setup + inline error quick-fix.',
    highlights: [
      '1-Click GitHub PAT Setup: Paste a GitHub Personal Access Token once in `GitHub Auth` to configure `credential.helper store` (`~/.git-credentials`, `chmod 600`) for all HTTPS repos on the server.',
      'Server SSH Deploy Key & HTTPS→SSH Switch: Generate/copy `~/.ssh/id_ed25519_github` and convert any repo remote from `https://github.com/...` to `git@github.com:...` in one click.',
      'Inline Pipeline Auth Quick-Fix: Automatically detects `Authentication failed` / `Permission denied (publickey)` in failed CI/CD steps and offers a 1-click `Fix GitHub Auth` button.'
    ]
  },
  'v1.6.0': {
    summary: 'CI/CD Deployment Engine with Polyglot Tech-Stack Auto-Discovery & Brand Logos: Scan /var/www (or any path) to automatically detect Next.js, NestJS, Turborepo, Laravel, PHP, n8n Automation, Vite, Python (FastAPI/Django), Go, Rust, and Docker Compose—with Bun/pnpm/npm/Composer/pip/Cargo detection and zero-downtime pipelines.',
    highlights: [
      'Smart `/var/www` Tech-Stack Scanner & Brand Logos: Click `Scan /var/www` to auto-detect monorepos, `frontend`/`backend`/`nestjs_backend` subfolders, Laravel/PHP, n8n automation, Python, Go, Rust, and Docker Compose—displaying recognizable tech logos, runtime/package manager (`bun`, `pnpm`, `npm`, `composer`, `pip`, `go`, `cargo`), git branch, and live PM2 matches.',
      '9 New Built-In Polyglot CI/CD Profiles: Added Turborepo, Vite/React SPA, Laravel (Artisan migrate & cache), PHP (Composer & PHP-FPM), n8n Automation, Python (venv + Django), Go (CGO-disabled binary), Rust (`cargo build --release`), and Docker Compose.',
      'Unlimited Multi-Service CI/CD Pipeline Grid: Displays all configured & auto-discovered targets in the `CI/CD Pipeline` tab with 1-click deploy, configure, and delete.'
    ]
  },
  'v1.5.6': {
    summary: 'Cloudflare Edge Integration (DDoS Protection, WAF Common Attack Shields, Free SSL/TLS, Edge Caching & Nginx Real-IP): Manage Cloudflare protection for your websites & projects directly inside Nginx Proxy -> Cloudflare Edge & WAF.',
    highlights: [
      'DDoS Protection & Emergency Under-Attack Mode: Toggle `I\'m Under Attack!` JS Challenge in 1 click, configure Security Level (`low` / `medium` / `high` / `under_attack`), Browser Integrity Check, and Challenge TTL.',
      'Free WAF Common Attack Shields: 1-click deploy custom WAF rules to block SQLi/XSS/Path Traversal, `.env`/`.git`/`wp-login.php` scanners, challenge `/admin` & `/api/auth`, or geo-challenge specific countries.',
      'Free Universal SSL/TLS & Edge Caching: Configure SSL Mode (`Flexible` / `Full` / `Strict`), Always Use HTTPS, Automatic HTTPS Rewrites, TLS 1.3, Caching Level, Browser Cache TTL, Brotli, Dev Mode, and 1-click Purge Everything / Purge URLs.',
      'Orange-Cloud DNS Proxy & Nginx Real-IP Sync: Toggle Proxied status on DNS records, add A/AAAA/CNAME records, and sync `/etc/nginx/conf.d/cloudflare-real-ip.conf` so Nginx logs real visitor IPs.'
    ]
  },
  'v1.5.5': {
    summary: 'Fix Blank Screen When Clicking Notifications: Corrected the notification & toast Inspect route from `/servers/:id` to `/server/:id?tab=alerts` (with fallback to `/activity` when no server ID is attached) and added catch-all router fallbacks so unmatched URLs never render a blank screen.',
    highlights: [
      'Notification Click & Toast Inspect Fix: Clicking any alert in the Notification Center or clicking `Inspect` on an incoming alert toast now opens the server directly on its `Alerts` tab instead of navigating to a non-existent `/servers/:id` route.',
      'Catch-All Router Safety Fallback: Added `<Route path="*">` fallbacks in `App.tsx` so any unmatched path safely redirects to `/` instead of trapping the app on a blank dark/white screen.'
    ]
  },
  'v1.5.4': {
    summary: 'Inferred FK Auto-Discovery, 1-Click Multi-Hop Postmortem Joins & Show/Hide Column Controls: Automatically discovers ORM/Prisma relationships (*Id -> Table.id) without formal SQL foreign keys, chains 1-hop & 2-hop joins (e.g. User -> Role -> RolePermission -> Permission + ActivityLog) in one click, and lets you hide/show columns (including Hide Sensitive) in both SQL generation and Excel/JSON results.',
    highlights: [
      'Inferred Foreign-Key Discovery: Automatically detects `*Id` / `*_id` links (e.g. `ActivityLog.userId -> User.id`, `User.roleId -> Role.id`, `RolePermission.permissionId -> Permission.id`) even when no formal DB `FOREIGN KEY` exists, and removes noisy `createdAt`/`updatedAt` VLOOKUP suggestions.',
      '1-Click Auto-Link Related (1 & 2-Hop) + Chained Joins: Wire direct parents, child tables, and 2-hop junction tables in one click—or chain custom joins from any already-joined table alias (`p1`, `c1`, `v1`).',
      'Show / Hide Columns & Quick Record Filter: Toggle individual Root Columns or Result `Cols (X/Y)` (with a 1-click `Hide Sensitive` preset for `password`, `posPin`, `token`, `secret`), filter a specific record (e.g. `email = ...`), and export only visible columns to Excel (`.xlsx`) & JSON.'
    ]
  },
  'v1.5.3': {
    summary: 'In-Place Editing for Running Backup Cron Schedules: Edit any active or paused server backup cron job directly from Server Backups or Fleet Backup Orchestrator—updating cron timing, timezone, database target, dump format, retention, and cloud sync settings atomically while preserving Keychain DB credentials.',
    highlights: [
      'Edit Server Backup Cron Schedules: Click the new Edit button on any schedule card in `Backups -> Server Cron Schedules` to modify its name, cron expression, timezone, target DB/directory, dump format, retention, or cloud sync.',
      'Edit Fleet Backup Schedules: Click Edit on any row in `System Configuration -> Fleet Backup Schedules` to load it into the policy editor and save updates in place.',
      'Atomic Remote Script & Crontab Update: Regenerates `/var/scripts/scc_backup_<id>.sh`, updates the remote crontab entry, and preserves existing Keychain DB passwords when left blank.'
    ]
  },
  'v1.5.2': {
    summary: 'No-Code VLOOKUP Join Builder & Instant Pivot / KPI Data Analytics: Auto-suggests and builds VLOOKUP / Unique-Key joins without SQL, and adds 1-click Pivot Group-By, Date Bucketing (Day/Month), KPI summary cards, and Excel (.xlsx) export to both FK Report and Query Chart.',
    highlights: [
      'No-Code VLOOKUP / Custom Join Builder: Auto-suggests matching `<table_id>` and `UNIQUE` key pairs across tables (even without formal Foreign Keys) and lets you add `LEFT` (VLOOKUP) or `INNER` joins via dropdowns.',
      'Pivot & Analytics in FK Report + Query Chart: Instant KPI cards (`Rows`, `Unique Groups`, `Grand Sum`, `Average`), `Group By` column, `Date Bucket` (`Exact`, `Day`, `Month`), and `SUM` / `COUNT` / `AVG` / `MIN` / `MAX` ranked breakdown with Excel (`.xlsx`) export.'
    ]
  },
  'v1.5.1': {
    summary: 'Excel-Grade Grid Navigation, Double-Click Inline Cell Edit & Bottom-Right Fill Handle: Navigate cells with Arrow keys, extend selection with Shift+ArrowDown/Up or mouse drag, double-click any cell (or press F2) to edit inline directly in the table, and drag the bottom-right Fill Handle square down to clone values across rows.',
    highlights: [
      'Keyboard & Drag Cell Selection: Use `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` to move across cells, `Shift+ArrowDown`/`Shift+ArrowUp` or mouse drag to extend selection and update live `Sum`/`Avg`/`Min`/`Max`/`Count` in the status bar.',
      'Direct Double-Click Inline Cell Editing: Double-click any cell in the grid (or press `F2`) to edit its value inline (`Enter` to save via `UPDATE`, `Escape` to cancel).',
      'Excel-Style Bottom-Right Fill Handle: Drag the green square handle at the bottom-right corner of the active cell downward to clone its value into all target rows below (Safe-Mode protected batch `UPDATE`).'
    ]
  },
  'v1.5.0': {
    summary: 'Relational Constraint Report Builder, Schema Diff & Migration Generator, Excel (.xlsx) Export & DB Users/Roles Manager: Auto-discover parent/child foreign-key tables (e.g. sales + sales_items) to generate flat, master-detail, or aggregated rollup reports, compare schemas across databases, export genuine .xlsx spreadsheets, and manage DB roles/users.',
    highlights: [
      'Relational Constraint Report Builder (`FK Report`): Pick any parent table (e.g., `sales`), automatically discover all child line-item tables (`sales_items`) and lookup tables via Foreign Key constraints, filter by date range, and run Flat Join, Master/Detail expandable tree, or Rollup Summary (`COUNT` + `SUM`) reports.',
      'Genuine Excel (`.xlsx`) Export: Export query results and FK reports directly as `.xlsx` workbooks alongside CSV, JSON, and SQL `INSERT`s.',
      'Schema Diff & Migration Generator (`Schema Diff`): Compare Source vs Target databases (e.g., Staging vs Production) to detect missing tables, missing columns, and type differences with ready-to-run `CREATE TABLE` / `ALTER TABLE` SQL.',
      'Database Users & Roles Manager (`Users & Roles`): Inspect `pg_roles`, `mysql.user`, or ClickHouse `system.users` and create/grant database users safely.'
    ]
  },
  'v1.4.1': {
    summary: 'Full-Window Database Studio, Multi-Table Tabs, Inline Editing, Import, Charts & Excel-Style Auto-Summary: Expands Database Explorer into a full-screen multi-table studio with inline CRUD, CSV/JSON/SQL import, quick charts, EXPLAIN profiler, cross-server saved queries, Excel-style Sum/Avg/Min/Max/Count status bar, and Date/Numeric Range column filters.',
    highlights: [
      'Full-Window Studio Mode & Multi-Table Tabs: Toggle `Full Window` to expand the Database Workbench across 100% of the screen, and open multiple tables simultaneously as independent tabs with solid sticky headers.',
      'Inline Cell Edit, Insert & Delete: Edit cells or delete rows directly from the Row/JSON Inspector (Safe-Mode protected PK-scoped UPDATE/DELETE), plus `+ Insert Row` modal.',
      'CSV / JSON / SQL Import & Quick Charts: Upload or paste `.csv`, `.json`, or `.sql` data into tables, and toggle `Chart` to visualize numeric result columns.',
      'EXPLAIN Profiler & Saved Queries: 1-click `Explain` (`EXPLAIN ANALYZE` / `EXPLAIN QUERY PLAN`) and cross-server `Saved` queries library.',
      'Excel-Style Auto-Summary & Date Range Filter: Click any cell (`Shift+Click` for range) or `Σ` on a column header for live `Count`, `Non-Null`, `Distinct`, `Sum`, `Avg`, `Min`, and `Max`, plus `⇄ Range` (`From` – `To`) filtering client-side and via `Push to Server`.'
    ]
  },
  'v1.4.0': {
    summary: 'DbGate-Grade Multi-Engine Database Workbench & 1-Click SSH Tunnel Launcher: Expanded Database Explorer to 6 engines (PostgreSQL, MySQL/MariaDB, SQLite, MongoDB, ClickHouse, Redis) with DbGate-style per-column filters, multi-column sorting, server-side WHERE/ORDER BY pushdown, schema-aware SQL autocomplete, Structure/DDL & ER Diagrams, Redis Key Browser, and 1-Click SSH Tunneling for DbGate Desktop/Web.',
    highlights: [
      '6 Database Engines: Added SQLite (auto-discovery + sqlite3/python3 fallback), MongoDB (mongosh/mongo/Docker), and ClickHouse (clickhouse-client/Docker) alongside PostgreSQL, MySQL/MariaDB, and Redis.',
      'DbGate-Style Data Grid & Editor: Collapsible Schema Explorer sidebar, Multi-Tab Query Workspace, SQL Formatter, Schema-Aware Autocomplete (Ctrl+Space), Per-Column Filter Operators (=, !=, ~, ^, >, <, IS NULL, IS NOT NULL), Multi-Column Sorting (Shift+Click), Server-Side WHERE/ORDER BY Pushdown, Column Visibility Picker, Row/JSON Inspector Drawer, and SQL INSERT Export.',
      'Structure, DDL, ER Diagram & Redis Key Browser: Inspect Columns/Indexes/Foreign Keys/DDL, view interactive ER relationship diagrams, and browse Redis keys with type/TTL badges and JSON formatting.',
      '1-Click Auto SSH Tunnel + Open in DbGate: Automatically forwards local ports over SSH to remote DBs and provides 1-click DbGate Desktop URI launch and DbGate Web (Docker) setup.',
      'Organized Releases & Changelogs: Consolidated all versioned release notes and changelogs into `releases/` with automatic `sync-releases` generation.'
    ]
  },
  'v1.3.9': {
    summary: 'Custom Cloud Backup Path Formatter, Popular Presets & Multi-Tenant DB Selection: Customize exact Dropbox/S3 folder hierarchies using tokens (`{root}`, `{server}`, `{datetime}`, `{date}`, `{time}`, `{env}`, `{policy}`) or 1-click popular presets, toggle Plain `.sql` vs Gzip `.sql.gz` dumps, and schedule selected multi-tenant/master databases.',
    highlights: [
      'Custom Cloud Path Formatter & Popular Presets: Choose from 6 popular presets (including `Client / Server -> Date-Time` `{root}/{server}/{datetime}`, `Environment -> Server -> Date-Time`, `Server -> Date -> Time`, etc.) or author custom token templates with a live folder tree preview.',
      'Plain `.sql` vs Gzip `.sql.gz` Dump Format Toggle: Defaults to clean `<db>.sql` files inside each timestamped run folder (e.g. `Dropbox Root/backups/Dashi/2026-11-24_03-00AM/client_portal.sql`), with optional `.sql.gz` compression.',
      'Multi-Tenant + Master Database Selection (`selected_mysql` & `selected_postgres`): Pick multiple specific databases (e.g., 4 tenant DBs + 1 master DB) via live server scan or comma-separated entry for recurring scheduled backups.',
      'Smart Retention Pruning: Automatically adapts Dropbox old-run folder pruning across `{datetime}`, `{date}`, and `{time}` folder layouts.'
    ]
  },
  'v1.3.8': {
    summary: 'Dropbox Connection Probe & Error Redaction Fix: Fixed Dropbox `users/get_current_account` probe failures caused by empty-body `Content-Type: application/json` headers and fixed empty secret strings shredding error messages with `***REDACTED***` between every character.',
    highlights: [
      'Fixed Dropbox Test Connection (`test_cloud_storage_connection`) sending `Content-Type: application/json` without a JSON body to `/2/users/get_current_account` and ensured the OAuth2 refresh script executes explicitly under `bash -s`.',
      'Added `redact_non_empty_secrets` helper so empty optional fields (`access_token` or `app_secret` when using OAuth2 Refresh mode) never insert `***REDACTED***` between every character of error diagnostics.'
    ]
  },
  'v1.3.7': {
    summary: 'Fleet Cloud Backups & Dropbox OAuth2 Orchestration: Manage multi-server all-database backups directly from System Configuration, replicating the automated `back-up-cron` workflow with long-lived Dropbox Refresh Tokens, organized `<Server>/<YYYY-MM-DD_hh-mmAM>/` cloud folders, retention pruning, and post-upload disk cleanup.',
    highlights: [
      'System Configuration → Cloud Backups & Cron Orchestrator: Configure Dropbox & S3 storage accounts once, select multiple servers in a fleet matrix, deploy cron policies across servers in parallel, or run immediate multi-server backup & cloud sync runs.',
      'Dropbox OAuth2 Refresh Token Flow: Exchanges long-lived `refresh_token` + `app_key` (+ `app_secret`) on every run alongside direct token fallback, with all secrets encrypted in OS Keychain rather than plaintext SQLite rows.',
      'All-Database Auto-Discovery Batch Mode (`all_mysql` & `all_postgres`): Automatically excludes system databases and dumps each user database individually (`--skip-lock-tables --single-transaction --routines --triggers --no-tablespaces`), uploading `<db>.sql.gz` files into `<Root>/<Server>/<YYYY-MM-DD_hh-mmAM>/` on Dropbox (single or >140MB chunked sessions).',
      'Timezone-Aware Cron Translation & Retention Pruning: Schedule in `Asia/Karachi`, `UTC`, or local time (automatically offset to server cron clock), delete local dumps after verified cloud upload, and prune old Dropbox timestamp folders beyond the configured retention count (`7` default).'
    ],
    fixes: [
      'Fixed scheduled cron cloud uploads silently warning instead of failing loudly on Dropbox/S3 upload errors.',
      'Synced `cloud_uploaded`, `cloud_provider`, `cloud_remote_path`, and `cloud_uploaded_at` from `scc_backup_manifest.jsonl` into local backup history.',
      'Added Dropbox `/2/files/download_zip` support when downloading folder-based cloud backups whose local dumps were cleaned after upload.'
    ]
  },
  'v1.3.6': {
    summary: 'Non-Root SSH Privilege Escalation (Sudo) & /root Feasibility Upgrade: Enabled full Database Explorer, Backups, Schedules, File Browser (/root), and PM2 functionality when logged into a server as a non-root administrator user.',
    highlights: [
      'Automatic & Password-Aware Sudo Engine: Streams commands via SSH stdin (`ssh::sudo`) supporting passwordless sudo (`NOPASSWD`), saved per-server Keychain Sudo Passwords, or automatic SSH login password fallback without exposing secrets in `ps` or logs.',
      'Database Explorer & Docker Elevation: Removed `[ "$(id -u)" -eq 0 ]` blockers so PostgreSQL peer/socket auth, MySQL `debian.cnf`, Redis `requirepass`, and Docker containers work seamlessly from non-root admin SSH accounts.',
      'Root-Level Backups & Cron Schedules: Manual backups, `/root/...` folder archives, `/var/backups` destinations, restores, downloads, cloud uploads, and automated cron schedules now execute with root privileges and install cleanly into root crontab.',
      'Root Directory Access in Files & PM2: Files (SFTP) automatically elevates for `/root`, `/var`, `/etc`, and permission-denied paths; PM2 auto-falls back to `/root/.pm2` when apps run under root.',
      'Server Sudo Settings & Diagnostics: Added Root Privilege Escalation mode (`Auto`, `Always`, `Disabled`), OS Keychain Sudo Password storage, and a 1-click Test Sudo Access verifier inside Add/Edit Server.'
    ],
    fixes: [
      'Fixed non-root SSH logins failing to list/query PostgreSQL/MySQL/Redis or view `/root` files despite working `sudo -i` in terminal.',
      'Fixed Backups failing on `/var/backups`, `/root/...` directories, `/var/lib/redis/dump.rdb`, and scheduled root cron backups under non-root accounts.',
      'Added inline DB auto-discovery error banners inside Backup and Schedule creation dialogs.'
    ]
  },
  'v1.3.5': {
    summary: 'Database Explorer & Query Execution Fix: Resolved remote shell quoting bugs that broke PostgreSQL/MySQL/Redis database discovery, query execution, schema inspection, and active connection monitoring, while adding clear error banners and direct Custom Auth/DB override controls.',
    highlights: [
      'Safe Base64 Script Dispatch: Replaced fragile nested `bash -c` single-quoting with base64-encoded stdin scripts and shared multi-tier runners (`__scc_run_pg_tsv`, `__scc_run_mysql_tsv`, `__scc_run_redis`), preserving `$\\t` delimiters and complex SQL/passwords.',
      'Complete Multi-Tier Auth & Docker Fallbacks: Automatically tries socket `sudo`/`su` (`cd /tmp`), `debian.cnf`, `/etc/redis/redis.conf` `requirepass`, `127.0.0.1` TCP fallback, and Docker container env inspection across query execution, schema listing, connections, and DB discovery.',
      'Inline Error Surface & Custom Auth Workflow: Replaced silent DB/schema/connection error swallowing with explicit diagnostics, one-click Configure Auth and Retry controls, an Apply & Load DBs action, and manual DB override editing.',
      'Security & Validation Hardening: Enforced confirmation tokens and failure audit logs for mutating queries, redacted `DatabaseCredentials` `Debug` output with `Drop` zeroization, and normalized SQL keyword detection.'
    ],
    fixes: [
      'Fixed PostgreSQL tab-delimiter collapse (`psql -F`) inside single-quoted `bash -c` that caused 0-table schemas and missing connection rows.',
      'Fixed MySQL query token bug (`Query_Start_Token`), PostgreSQL `ORDER BY duration_seconds` missing alias error, `pg_namespace` schema table join, and Redis `$port_num` connection lookup typo.',
      'Fixed `DatabaseManager` not re-fetching DBs on server/online transitions and keeping Redis `dump.rdb` selected during query execution.'
    ]
  },
  'v1.3.4': {
    summary: 'Backup Schedule & Run Crash Fix: Resolved the `Cannot read properties of undefined (reading \'toUpperCase\')` error when opening Backup Cron Schedules or fetching schedule status/run results, unified Rust-to-Frontend schedule contract serialization, added bash ERR status trapping, and improved Run Now diagnostics.',
    highlights: [
      'Resolved Backup Schedule Render Crash: Aligned `BackupSchedule` serialization (`cloud_provider` alongside `storage_provider`, `enabled` alongside `is_active`) and guarded `.toUpperCase()` calls in `BackupsManager` so viewing or creating backup schedules never crashes the Server View.',
      'Fixed Run Now Feedback & Archive Reporting: Matched `ScheduleRunResult` contract (`backup_record`, `archive_file`, `output`), added combined stdout/stderr diagnostics on failure, and added a bash `ERR` trap so failed cron runs always write `.status` files.',
      'Prevented Duplicate Manifest Entries: Deduplicated backup snapshot inserts when syncing `scc_backup_manifest.jsonl` after manual schedule runs.',
      'Smart Cloud Account Auto-Selection: Switching between S3 and Dropbox in the New Cron Schedule dialog now automatically binds an account matching the chosen provider.'
    ],
    fixes: [
      'Fixed `TypeError: Cannot read properties of undefined (reading \'toUpperCase\')` in `BackupsManager` schedule cards.',
      'Fixed active backup schedules appearing as Paused due to `is_active` vs `enabled` field mismatch.',
      'Fixed Dropbox `prefix` vs `path` configuration field resolution during scheduled and manual cloud uploads.'
    ]
  },
  'v1.3.3': {
    summary: 'Native OS Desktop Notifications & UI Stacking Context Fixes: Integrated official Tauri Notification Plugin for native Windows Action Center, macOS, and Linux desktop toast alerts even when the app is minimized, fixed TopBar dropdown clipping over cockpit controls, and added active auto-centering with dynamic scroll masks for sub-navigation tabs.',
    highlights: [
      'Native OS Desktop Notifications: Emits real operating system notifications directly to the OS Action Center/Notification Center when alert thresholds are breached, ensuring system administrators never miss a critical server event while working in other apps.',
      'Desktop Notification Controls: Added toggle and instant "Send Test OS Notification" button directly inside the TopBar notification dropdown for fast verification.',
      'TopBar Dropdown Stacking Context Fix: Elevated TopBar header to `relative z-40` and dropdown card to `z-[100]`, completely eliminating the clipping bug where alerts rendered underneath the Quick Connect / Provision buttons.',
      'Sub-Navigation Tab Scroll Edge Protection: Dynamic scroll gradient fade masks with auto-centering on tab activation, preventing the leftmost tab ("Overview") from ever being partially cut off.'
    ],
    features: [
      'OS Desktop Integration: `@tauri-apps/plugin-notification` with `tauri-plugin-notification = "2"` and Web Notification fallback.',
      'Test Alert Dispatch: 1-click test button to immediately test and verify OS desktop notifications without waiting for a server threshold breach.'
    ],
    fixes: [
      'Resolved notification dropdown clipping underneath ServerDetail action buttons.',
      'Resolved subnav leftmost tab text truncation ("...view") when scrolled horizontally.'
    ]
  },
  'v1.3.2': {
    summary: 'Global Alert Notification Center & Sub-Navigation Peeling Fix: Automated background telemetry evaluation on every health poll with 5-minute intelligent debouncing, default rule auto-seeding, top-bar Notification Center bell with unread counter, native Web Audio synthesizer chimes, proactive Server Overview alert banners, and fixed sub-navigation tab left clipping.',
    highlights: [
      'Fixed Sub-Navigation Tab Peeling: Completely resolved leftmost tab clipping ("Overview" cut off) by switching to `justify-start`, adding `shrink-0 whitespace-nowrap`, and implementing smooth left/right scroll arrows.',
      'Automated Alert Evaluation: Telemetry health polls now automatically evaluate active alert rules for CPU %, Memory %, Disk %, Load average, and crashed PM2 processes on every snapshot.',
      'Smart 5-Minute Debouncing: Deduplicates alerts per server/metric to eliminate notification spamming during sustained high resource utilization.',
      'Auto-Seeded Default Rules: Automatically provisions sensible production watchdog rules (CPU >85%, RAM >90%, Disk >90%, PM2 crashes ≥1) if a server has no rules configured.',
      'TopBar Notification Center Bell: Real-time fleet-wide alert feed dropdown with unread counter badges, severity indicators, and 1-click server navigation.',
      'Native Audio Chime & Sonner Toasts: Cross-platform synthesized Web Audio ping and high-visibility alert toasts fired on threshold breach.',
      'Server Overview Alert Banner: High-priority warning banner displayed right on the Server Overview when metrics breach thresholds.'
    ],
    features: [
      'Backend Commands: `get_all_recent_alerts`, `clear_alert_history`, and automated `evaluate_snapshot_alerts`.',
      'UI Components: `NotificationCenterDropdown`, `ServerAlertBanner`, and enhanced `ServerDetail` sub-navigation.'
    ]
  },
  'v1.3.1': {
    summary: 'Fresh Server Provisioning & Setup Wizard: Complete server bootstrap engine to transform bare-metal or cloud VPS instances into production-hardened hosts with zero Docker overhead. Features 1-click architecture presets, non-root deploy user creation, swap memory protection, UFW firewall, fail2ban defense, standalone Bash script export, and real-time streaming SSH terminal execution.',
    highlights: [
      'Flexible Destination Modes: Provision freshly created VPS instances directly via root credentials or re-bootstrap and harden existing servers already in your fleet.',
      'Curated Architecture Presets: 1-click recipes for Node & PM2 Production, Full-Stack PostgreSQL + Redis, Full-Stack MariaDB + Redis, Minimal Hardened Base, and Custom Blueprints.',
      'Swap Memory Optimizer: Configurable swapfile creation (1GB, 2GB, 4GB, 8GB) with kernel swappiness tuning and fstab persistence to prevent out-of-memory build failures on budget VPSs.',
      'Native Linux Security Suite: Zero Docker! Automated UFW firewall rules, fail2ban SSH brute-force jail defense, non-root sudo deploy user, and optional SSH hardening (disabling root login and password auth).',
      'Standalone Bash Script Generator: Instant preview, copy, or download of the complete POSIX bootstrap script for external auditing or cloud-init automation.',
      'Real-Time Execution & Terminal Stream: Live step-by-step pipeline tracker with animated status icons, duration counters, line-by-line SSH terminal output streaming, and safe cancellation control.',
      'Audit Archive: All provisioning executions and stdout/stderr logs are permanently recorded in the local SQLite database (`server_provisioning_logs`).'
    ],
    features: [
      'Backend Commands: `generate_provision_script`, `start_server_provisioning`, `cancel_server_provisioning`, and `get_provision_history`.',
      'Event Channels: Real-time telemetry streamed via `provision://step:SESSION_ID`, `provision://log:SESSION_ID`, and `provision://complete:SESSION_ID`.'
    ]
  },
  'v1.3.0': {
    summary: 'SSL Certificate Expiry Watchdog & Renewal Cockpit: Universal multi-domain discovery (Certbot + direct OpenSSL Nginx config parsing), color-coded expiration countdown badges, 1-click Let\'s Encrypt certificate issuance with dry-run verification, systemd auto-renewal timer toggle, and proactive expiration alert banners.',
    highlights: [
      'Universal Certificate Discovery: Exhaustively inspects both Certbot managed certificates and custom/manual/Cloudflare Origin CA certificates by scanning Nginx site configurations (`grep -rohP ssl_certificate`) and parsing with OpenSSL X509.',
      'Proactive Expiry Watchdog: Instant color-coded urgency badges (>30d healthy green, 15-30d warning amber, <15d critical orange, ≤0d expired red) with days-until-expiry countdowns.',
      'Server Overview Expiry Alert Banner: High-visibility urgency alert banner displayed right on the server overview if any certificate is expiring within 30 days or already expired, with 1-click cockpit jump.',
      '1-Click Free Let\'s Encrypt Issuance: Issue production or staging test certificates (`certbot --nginx -d ...`) with optional HTTP-to-HTTPS redirect enforcement directly from the UI.',
      'Dry-Run Verification & Real Renewal: Test certificate renewal integrity safely with Certbot dry-run mode before executing real renewals, with live captured command output reports.',
      'Automated Timer Management: 1-click toggle for systemd `certbot.timer` auto-renewal background service directly from the cockpit status deck.',
      'Safe Certificate Deletion: Destructive certificate removal protected behind short-lived single-use confirmation tokens and recorded in the audit log.'
    ],
    features: [
      'Backend Commands: `get_ssl_overview`, `renew_ssl_certificates`, `issue_ssl_certificate`, `toggle_ssl_auto_renewal`, and `delete_ssl_certificate` over pooled SSH.',
      'Security Audit Log: Every issuance, renewal, timer toggle, and deletion is recorded in the SQLite Activity Log.'
    ]
  },
  'v1.2.9': {
    summary: 'Historical Metrics & Process Top Consumers: Local persistent SQLite metrics history (1h, 24h, 7d) for CPU, RAM, Disk, and Load averages with interactive SVG charts, alongside a real-time Top Process Consumers deck with sort, filter, and 1-click token-gated termination.',
    highlights: [
      'Local Metrics Persistence: Automated SQLite storage for server telemetry snapshots with rolling 7-day retention and intelligent multi-resolution downsampling (10m buckets for 24h, 1h buckets for 7d).',
      'Interactive Historical Telemetry Charts: Full SVG area/line trend charts with hover crosshairs, precise tooltips, min/max/average stat summary pills, and 1h / 24h / 7d time-range selectors.',
      'Top Process Consumers Deck: Live inspection of remote OS processes with % CPU, % Memory, RSS, state flags, and collapsible command line arguments.',
      'Sorting & Real-Time Filtering: Sort processes dynamically by % CPU or % Memory, with instant search filtering by binary, user, PID, or command args.',
      'Safe Process Termination: 1-click process termination supporting both graceful SIGTERM (15) and immediate force SIGKILL (9), strictly gated behind confirmation tokens and protected against terminating system init (PID 1).'
    ],
    features: [
      'Backend Commands: `get_metrics_history`, `record_metric_point`, `get_top_processes`, and `kill_server_process` over pooled SSH.',
      'Activity Audit: Process terminations are cryptographically validated and logged to the central activity log.'
    ]
  },
  'v1.2.8': {
    summary: 'Crontab & Scheduled Automation Manager: Direct remote crontab synchronization, visual cron schedule builder with plain-English translator, 1-click ad-hoc execution ("Run Now"), and curated automation runbooks.',
    highlights: [
      'Direct Crontab Synchronization: View, edit, and manage user and system crontabs directly (crontab -l, crontab -) with live active vs. paused (commented out) state detection.',
      'Visual Schedule Builder & Plain-English Translation: Craft schedules with presets (every minute, 5/15 mins, hourly, daily, weekly, monthly, @reboot) with real-time human-language description preview (e.g. "Daily at 02:00 AM").',
      '1-Click Ad-Hoc Execution ("Run Now"): Instantly trigger any scheduled task on demand over pooled SSH without waiting for its cron interval, with real-time stdout/stderr log capture and exit status.',
      'Curated Automation Runbooks Palette: 1-click installation of production-ready automation scripts (SSL auto-renewal, log compression & purge, temp/session cleanup, weekly PageCache drop, Docker prune, database auto-vacuum).',
      'Safe Editing & Token Gate: Dangerous cron jobs (system wipe, mkfs, destructive deletes) require explicit confirmation tokens before installation.'
    ],
    features: [
      'Native Backend Commands: `list_server_cron_jobs`, `save_server_cron_job`, `toggle_server_cron_job`, `delete_server_cron_job`, and `run_cron_job_now` over pooled SSH.',
      'Audit Logging: Crontab modifications and manual triggers are securely recorded in the Activity Log.'
    ]
  },
  'v1.2.7': {
    summary: 'Database Query Runner & Connection Monitor: Multi-engine support for PostgreSQL, MySQL, and Redis, with real-time query execution, live client connection monitoring, table disk size analysis, and read-only Safe Mode.',
    highlights: [
      'Multi-Engine Database Deck: Native support for PostgreSQL (psql), MySQL / MariaDB (mysql), and Redis (redis-cli) with automatic database and keyspace discovery via peer socket auth, docker containers, and custom credentials.',
      'Interactive SQL & Command Editor: High-speed query execution with engine-specific quick snippet templates (active locks, top 10 table disk sizes, index cache hit ratio, dead tuples & vacuum status, buffer pool hit rate, slow queries).',
      'Read-Only Safe Mode & Confirmation Gate: Active-by-default safe mode blocks mutation and destructive queries (DROP, DELETE, UPDATE, ALTER, TRUNCATE, FLUSHDB) unless explicitly disabled and confirmed with single-use tokens.',
      'Tabular Results Grid with Search & Export: Sort, search, and paginate through thousands of rows with null-value indicators, duration timings, and 1-click export to CSV, JSON, or clipboard.',
      'Live Active Connection Monitor: Real-time inspection of client connections (pg_stat_activity, SHOW FULL PROCESSLIST, CLIENT LIST), connection duration, current query snippets, and 1-click connection termination / kill.',
      'Database & Schema Explorer: Instant visibility into all tables, estimated row counts, human-readable disk sizes, and 1-click quick SELECT queries.'
    ],
    features: [
      'Native Backend Commands: `execute_database_query`, `get_database_connections`, `terminate_database_connection`, `get_database_schema_tables` running securely over pooled SSH sessions.',
      'Activity Log Discipline: Query mutations and terminated connections are securely logged in SQLite with credentials strictly masked.'
    ]
  },
  'v1.2.6': {
    summary: 'Fleet Commander (Multi-Server Bulk Execution): Concurrently run commands across all or filtered server clusters via pooled SSH sessions, curated Runbooks palette, real-time node matrix, and Markdown audit export.',
    highlights: [
      'Concurrent Fleet Execution: Execute commands simultaneously across dozens of remote servers in parallel using Rust tokio::task::JoinSet with pooled SSH connections and configurable per-node timeouts.',
      'Target Fleet Selector: Filter nodes by environment group (Production, Staging, Dev, Clients, All) or granular individual server checkboxes with real-time target counters.',
      'Curated Fleet Runbooks: 1-click execution palette for infrastructure health audits (Uptime & Kernel, Root Disk Usage, RAM & Swap, Pending Security Upgrades, Listening Ports, PM2 Cluster Status & Zero-Downtime Reload, PageCache Memory Freeing).',
      'Live Execution Matrix: Visual node-by-node response deck displaying real-time status badges (Running, Success, Failed, Timeout, Offline), execution latency, process exit codes, and individual stdout/stderr logs.',
      'Integrated Safety & Destructive Guards: Dangerous system operations require explicit confirmation tokens and double-confirmation modals before execution to prevent accidental cluster-wide outages.',
      'Audit Export & Search: Filter cluster results by server name, status, or search query; copy command outputs to clipboard or export a full Markdown fleet audit report.'
    ],
    features: [
      'Native Rust Command: `execute_fleet_command` registered in Tauri with pooled SSH async execution and comprehensive audit logging.',
      'Workspace Tab Integration: Dedicated Fleet tab (/fleet) with full navigation, workspace tab preservation, and responsive layout.'
    ]
  },
  'v1.2.5': {
    summary: 'Environment Variables & Secrets Deck: Zero-daemon remote .env discovery, sensitive credential masking, versioned auto-backups, instant rollback, and cross-environment diffing.',
    highlights: [
      'Automated .env File Discovery: Scans active applications and common server roots (/var/www, /home, /root, PM2 app directories) to instantly surface all environment configuration files.',
      'Sensitive Credential Masking: Automatically identifies and masks secret credentials (passwords, tokens, API keys, private certs, connection strings) with individual and master eye toggles.',
      'Versioned Automated Backups: Every save automatically creates a timestamped backup snapshot (.bak.<timestamp>) on the remote server with safe atomic writing via base64 decoders.',
      'One-Click Rollback Drawer: View complete history of past .env snapshots and roll back to any previous state in a single click (with automatic pre-rollback safety snapshot).',
      'Cross-Environment Diff & Comparison: Compare .env files side-by-side across staging, production, or different servers with missing key highlights and 1-click key importing.',
      'Structured Table & Raw Code Modes: Switch between a classified key-value table (Database, Secret, Network, Config) and a raw syntax-highlighted editor with zero sync friction.'
    ],
    features: [
      'Native Backend Commands: `list_server_env_files`, `read_env_file`, `save_env_file`, `list_env_backups`, and `restore_env_backup` running over pooled SSH channels.',
      'Zero Secret Leakage Audit: State mutations are securely logged in the Activity Log with sensitive values completely redacted.'
    ]
  },
  'v1.2.4': {
    summary: 'Full desktop-class remote SFTP File Explorer: move, cut-copy-paste, duplicate in place, compress, archive extraction, native drag-and-drop, and custom context menu.',
    highlights: [
      'Remote Cut, Copy & Paste: Move and copy files and subfolders across directories via keyboard shortcuts (Ctrl+X, Ctrl+C, Ctrl+V) or context menu with visual dimming for cut items.',
      'One-Click In-Place Duplication: Instantly duplicate files or directories (Ctrl+D) with automatic non-conflicting naming (e.g. file_copy.ext).',
      'Archive Compression & Extraction: Compress selected items to .zip or .tar.gz, and extract archives directly on the remote server with "Extract Here" or "Extract to Folder".',
      'Seamless Drag-and-Drop: Drag remote files or folders onto directory rows to move them instantly; drag desktop files into the explorer to upload.',
      'Custom Desktop Context Menu: Right-click on files, folders, or empty table canvas for instant access to open, edit, cut, copy, duplicate, chmod, compress, extract, download, and delete actions.',
      'Fixed Table Layout: Resolved table header column collisions and overlap glitch for crisp presentation across all screen sizes.'
    ],
    features: [
      'Native SFTP Commands: `move_remote_paths`, `copy_remote_paths`, `duplicate_remote_path`, `compress_remote_paths`, and `extract_remote_archive` over pooled SSH sessions.',
      'Visual Clipboard State: Floating banner and dimmed rows provide real-time clipboard feedback with instant paste and cancellation.'
    ]
  },
  'v1.2.3': {
    summary: 'Cloud sync tracking, offsite cloud replica inspection ("See Cloud"), direct cloud downloads, and duplicate upload prevention.',
    highlights: [
      'Cloud Sync Tracking: Backup records now track offsite sync status, cloud provider (Amazon S3 / Dropbox), remote object URI, and timestamp.',
      'Offsite Cloud Inspection ("See Cloud"): Dedicated modal displays cloud storage location, provider details, and 1-click cloud URI copy.',
      'Direct Download from Cloud: Stream backup archives directly from Amazon S3 / Dropbox straight to your local PC downloads folder over secure SSH channels.',
      'Duplicate Upload Prevention: Backups already pushed to cloud feature prominent status badges and require deliberate confirmation before re-uploading, preventing accidental duplicate offsite copies.',
      'Retroactive Detection: Automatically detects and surfaces past cloud uploads from activity logs for seamless backward compatibility.'
    ],
    features: [
      'Cloud Download Command: Native backend command `download_backup_from_cloud` streams S3 and Dropbox objects straight to local storage.',
      'Cloud Metadata Migration: SQLite schema migration `0007_backup_cloud_metadata` tracks `cloud_uploaded`, `cloud_provider`, `cloud_remote_path`, and `cloud_uploaded_at`.'
    ],
    fixes: [
      'Eliminated duplicate cloud uploads by replacing blind "Push to Cloud" buttons with "See Cloud" and "From Cloud" actions for synced archives.'
    ],
    performance: [
      'Zero-RAM streaming download from cloud storage providers directly to local disk without buffering large archives in memory.'
    ]
  },
  'v1.2.2': {
    summary: 'Automated database discovery and dropdown selection across PostgreSQL, MySQL/MariaDB, and Redis for ad-hoc dumps and scheduled server backups.',
    highlights: [
      'Automated Database Discovery: Remote Linux servers and Docker containers are queried live over pooled SSH connections to discover all available databases.',
      'Dropdown DB Selection: Replaced manual database text input with an interactive selection dropdown displaying engine icons (🐘 PostgreSQL, 🐬 MySQL, ⚡ Redis).',
      'Intelligent Primary Database Pre-Selection: Automatically detects and selects your primary application database so you can create dumps in 1 click.',
      'Docker & Root Peer Auth Auto-Detection: Discovers databases running natively via peer socket or inside PostgreSQL/MySQL/Redis Docker containers without manual configuration.',
      'Seamless Fallback & Re-scan: Full support for custom database names, unlisted schemas, and instant 1-click live server re-scan.'
    ],
    features: [
      'Database Discovery Command: Native backend command `list_server_databases` inspects `pg_database`, `information_schema.schemata`, and Redis keyspaces.',
      'Dual Modal Integration: Dropdown selection integrated into both the Ad-hoc Live Dump modal and the Server-Native Cron Schedule modal.'
    ],
    fixes: [
      'Eliminated manual database typing requirement for server dumps and cron backup schedules.'
    ],
    performance: [
      'Ultra-fast sub-second database inspection reusing persistent pooled SSH channels without launching separate daemon processes.'
    ]
  },
  'v1.2.1': {
    summary: 'Isolated internal SPA routes from external link interceptor, ensuring internal navigation (dashboard, servers, tabs, settings) stays seamlessly inside the app.',
    highlights: [
      'Strict Route Isolation: Internal navigation links (`/server/*`, `/activity`, `/settings`) stay 100% inside the desktop window.',
      'Eliminated `tauri.localhost` External Browser Tabs: Resolved issue where clicking internal links was erroneously opening `http://tauri.localhost/` in external browser tabs.',
      'Dual Guard Architecture: Frontend URL parser checks origin and hostname while backend rejects any `tauri.localhost` browser dispatch requests.',
      'Preserved External Link Routing: External links (GitHub, documentation, downloads, falah-tech.com) continue opening cleanly in your default browser.'
    ],
    features: [
      'Origin-Aware Link Delegation: Smart domain resolution differentiates between internal client router links and third-party web targets.'
    ],
    fixes: [
      'Fixed inner pages (e.g. `http://tauri.localhost/`) opening in external browser tabs on link clicks.'
    ],
    performance: [
      'Instant client-side link resolution without unnecessary IPC dispatches for internal routes.'
    ]
  },
  'v1.2.0': {
    summary: 'Native OS browser routing for all external links and release assets, eliminating broken WebView navigation and suppressing useless default browser context menus.',
    highlights: [
      'Native OS Browser Integration: All external links, release URLs, and download targets route directly to the user\'s default desktop browser via system shell association.',
      'Suppressed WebView Context Menu: Eliminated useless default browser context menus ("Open link in new window", "Save link as") across desktop views while keeping terminal and text inputs fully functional.',
      'Interactive Binary Asset Actions: 1-click update trigger for setup installers, direct browser download launcher, and 1-click copy download URL for all compiled binaries and SHA-256 checksums.',
      'Context Menu Copy Action: Right-clicking any release binary automatically copies its secure download URL directly to the system clipboard.'
    ],
    features: [
      'Interactive Asset Cards: Every release asset item provides direct 1-click update, in-browser download, and clipboard copy actions.',
      'Desktop Link Routing: Global link interceptor ensures zero broken WebView2 windows when clicking any web link.'
    ],
    fixes: [
      'Fixed non-functional clicking on release binaries, setup installers, and portable EXEs in the release timeline.',
      'Eliminated useless browser context menus on right-clicking links and cards.'
    ],
    performance: [
      'Zero overhead URL delegation directly using operating system shell process spawn.'
    ]
  },
  'v1.1.9': {
    summary: 'Resolved file upload chunk payload deserialization conflict, ensuring seamless large file (1 GB+) streaming uploads with zero server memory footprint.',
    highlights: [
      'Eliminated `invalid args payload for command upload_remote_file_chunk: missing field server_id` error.',
      'Flexible Field Deserialization: Custom deserializer resolves both camelCase and snake_case upload metadata without serde derive conflicts.',
      'Resilient Multi-Gigabyte SFTP Uploads: High-performance 1 MB binary chunk streaming with atomic reassembly and progress tracking.',
      'Guaranteed Fallback: Backend accepts both wrapped payloads and flat top-level parameters for all remote file upload and cancellation calls.'
    ],
    features: [
      'Zero-Daemon Chunked Uploads: Streams files up to multiple gigabytes directly into remote disk with zero daemon dependencies.',
      'Auto-Cleanup on Cancel: Gracefully terminates active streams and purges temporary chunk files upon cancellation.'
    ],
    fixes: [
      'Fixed `missing field server_id` error on chunk 0 of file upload.',
      'Fixed upload cancellation parameter alignment between frontend and backend.'
    ],
    performance: [
      'Minimal client and server memory consumption using slice-by-slice base64 streaming over pooled SSH channels.'
    ]
  },
  'v1.1.8': {
    summary: 'Resolved server ID argument mismatch in backup CRON schedule creation, toggle, delete, and manual run commands, with full cloud storage integration.',
    highlights: [
      'Eliminated `invalid args serverId for command create_backup_schedule: missing required key serverId` error.',
      'Flexible Server ID Resolution: Accepts `serverId` at top level or extracts from `options.server_id` seamlessly.',
      'Autonomous Cloud Upload Injection: Remote server crontabs directly read S3 / Dropbox configurations and upload generated archives automatically.',
      'Robust Schedule Lifecycle: Hardened toggle, delete, and run-now commands to query by schedule ID even when serverId is omitted.'
    ],
    features: [
      'Resilient Schedule Arguments: All backup schedule IPC commands support both camelCase and snake_case parameters.',
      'Autonomous Server-Side Backup Daemon: Remote cron schedules execute independently on the target Linux servers.'
    ],
    fixes: [
      'Fixed `invalid args serverId for command create_backup_schedule` error when saving new cron jobs.',
      'Fixed schedule toggle and deletion when operating across multiple server tabs.'
    ],
    performance: [
      'Zero round-trip overhead during schedule creation; uses pooled SSH session.'
    ]
  },
  'v1.1.7': {
    summary: 'Resolved duplicate field deserialization conflict in updater engine, ensuring seamless 1-click in-app upgrades across all versions.',
    highlights: [
      'Eliminated `duplicate field downloadUrl` error by replacing Serde derive alias with immune custom Value deserializer.',
      'Guaranteed backward and forward compatibility for all camelCase and snake_case updater payloads.',
      'Smooth automated download and in-place upgrade workflow from the Releases & Changelog interface.'
    ],
    features: [
      'Robust Updater Deserialization: Handles camelCase, snake_case, or mixed legacy keys without schema rejection.',
      'Silent In-Place Upgrade: Seamlessly fetches installer to temp and launches cleanly.'
    ],
    fixes: [
      'Fixed `invalid args payload for command download_and_install_update: duplicate field downloadUrl` error.'
    ],
    performance: [
      'Zero serialization overhead when launching updater daemon.'
    ]
  },
  'v1.1.6': {
    summary: 'Browser-style multi-server workspace tabbing system (Edge / WPS style) with keep-alive background execution for terminals, rebuilds, and backups.',
    highlights: [
      'Multi-Server Tabs: Manage multiple servers simultaneously inside a single window with a native horizontal tab strip.',
      'Keep-Alive Background Execution: Switching tabs keeps terminal `./rebuild.sh` runs, Next.js compilations, and backups running continuously without interruption.',
      'Smart Tab Controls: Middle-click to close, right-click context menu, dynamic server names, and keyboard navigation (Ctrl+Tab, Ctrl+W, Ctrl+1..9).'
    ],
    features: [
      'Native Workspace Tab Bar: Edge / WPS style tabs with status indicators, close buttons, and quick plus switcher.',
      'Continuous Tab Viewport: Inactive tabs stay rendered in DOM (`display: none`), preserving SSH channels and xterm state.',
      'Responsive Terminal Auto-Fit: Terminal automatically re-fits rows and columns upon switching back.'
    ],
    fixes: [
      'Eliminated need to open multiple OS windows side-by-side to monitor simultaneous servers.'
    ],
    performance: [
      'Instant zero-reload tab switching with preserved client-side and SSH state.'
    ]
  },
  'v1.1.5': {
    summary: 'In-app updater argument serialization fix, cross-version payload compatibility, and S3 SigV4 base64 signer.',
    highlights: [
      'Resolved updater serialization error: supported both camelCase and snake_case for downloadUrl and totalBytes.',
      'Smooth 1-Click in-app upgrade pipeline directly from the Updates & Releases interface.',
      'Hardened remote S3 connection and backup engine against shell quoting issues.'
    ],
    features: [
      'Universal Updater Serialization: In-app installer accepts camelCase (TypeScript) and snake_case (Rust) payloads interchangeably.',
      'Progress Synchronization: Live percentage and downloaded megabytes display during asset acquisition.'
    ],
    fixes: [
      'Fixed `invalid args payload for command download_and_install_update: missing field download_url` error.'
    ],
    performance: [
      'Fast curl-based parallel asset retrieval with redirect resolution.'
    ]
  },
  'v1.1.4': {
    summary: 'S3 Connection Engine SigV4 fix, Base64 Python runner, and built-in terminal clipboard shortcuts.',
    highlights: [
      'Fixed S3 test connection and backup upload: replaced shell heredocs with immune Base64 Python execution.',
      'Resolved Python strftime syntax error (`invalid syntax at %Y%m%dT%H%M%SZ`) caused by shell quote nesting.',
      'Native Terminal Clipboard: Full support for Ctrl+C (smart copy/SIGINT), Ctrl+V (paste), toolbar buttons, and sleek context menu.'
    ],
    features: [
      'Base64 Pure-Python Runner: Cloud connectors now execute via Base64 decoding, completely preventing shell quote stripping.',
      'Enhanced Terminal UX: Smart Ctrl+C copies highlighted text without cancelling active remote processes.'
    ],
    fixes: [
      'Fixed S3 connection failure: eliminated `SyntaxError: invalid syntax` in AWS SigV4 signer on remote hosts without aws-cli.',
      'Fixed Dropbox large archive upload chunking script quotation over SSH.'
    ],
    performance: [
      'Instant connection validation and zero-dependency cloud backups across all Linux server distributions.'
    ]
  },
  'v1.1.3': {
    summary: '1-Click In-App Seamless Updater, Documented Release Changelogs, and Developer Diagnostics cleanup.',
    highlights: [
      '1-Click automated in-app updater: updates Server Command Center directly in-place without manual uninstall/reinstall.',
      'Comprehensive documented release changelogs integrated directly into the Update Center.',
      'Cleaned up developer build pipeline cards from user view for a refined production experience.',
      'Verified universal S3-compatible path-style storage (Cloudflare R2, MinIO) and 1 GB+ SSH streaming upload engine.'
    ],
    features: [
      'Seamless In-Place Upgrade Engine: Downloads setup installer to temp directory with real-time progress and launches installer in background before restarting.',
      'Documented Changelogs UI: Visual cards categorizing Highlights, New Features, Bug Fixes, and Performance metrics for every version.',
      'Refined Settings Experience: Streamlined user interface focusing on update management and version switching.'
    ],
    fixes: [
      'Removed developer pipeline cards from user view in the Update Center as requested.',
      'Preserves all user configuration, encrypted credentials, and server profiles across updates without uninstall.'
    ],
    performance: [
      'Fast background download with progress streaming and lightweight asset caching.'
    ]
  },
  'v1.1.2': {
    summary: 'High-speed chunked 1 GB+ file upload over SSH, universal S3 path-style support for Cloudflare R2 / MinIO, and 1-Click in-app updater.',
    highlights: [
      'Chunked streaming file upload in File Manager (1 MB slices, zero memory overflow, 1 GB+ supported).',
      'Universal S3-compatible path-style storage & ListObjectsV2 probing for Cloudflare R2, MinIO, Wasabi.',
      '1-Click automated in-app update installer: upgrade instantly without uninstalling or manual downloads.',
      'Cloud backup upload parameter resolution fix for saved target profiles.'
    ],
    features: [
      'File Manager Chunked Streaming: 1 MB binary chunks streamed into SSH channel STDIN with atomic rename.',
      'Real-time Transfer Progress: Live percentage, upload speed in MB/s, ETA, and cancellation button.',
      '1-Click Automated In-App Updater: Downloads and applies upgrades in-place, restarting into the new version.',
      'Universal S3 Path-Style: Seamless support for custom endpoints (Cloudflare R2, MinIO, Wasabi, Ceph).'
    ],
    fixes: [
      'Resolved invalid args `provider` error when uploading existing backups to cloud storage.',
      'Fixed S3 DNS getaddrinfo error by avoiding virtual-host prefixing on custom endpoints.',
      'Replaced GetBucketLocation with universally supported ListObjectsV2 probe.',
      'Fixed Dropbox large file upload by implementing upload session chunking for files > 140 MB.',
      'Eliminated ARG_MAX command line overflows by streaming binary data directly over SSH STDIN.'
    ],
    performance: [
      'Zero server RAM ballooning during multi-gigabyte uploads (streams directly from STDIN to disk).',
      'Extended cloud storage socket timeouts to 1800s to support large multi-gigabyte archive backups.'
    ]
  },
  'v1.1.1': {
    summary: 'Hotfix release for S3 backup credential validation and update tracking center.',
    highlights: [
      'Fixed S3 credential field mapping (`access_key` vs `access_key_id`).',
      'Integrated dedicated Software Updates & Release Tracker in Settings.'
    ],
    features: [
      'Added Update Tracker with GitHub Releases synchronization and asset inspection.',
      'Added automated release publication pipeline with cross-platform artifact builds.'
    ],
    fixes: [
      'Fixed S3 credential validation error where Access Key ID and Secret Access Key were flagged missing.'
    ]
  },
  'v1.1.0': {
    summary: 'Major release introducing Remote File Manager, Nginx Site Configurator, Cloud Backups, and Security Center.',
    highlights: [
      'Full-featured Remote File Manager with Zero-RAM remote browser and Monaco code editor.',
      'Nginx Site Manager with syntax validation, SSL certbot renewal, and live reload.',
      'Automated backup scheduler with Cron synchronization and offsite S3 / Dropbox uploading.',
      'UFW Firewall & Port Tunnel management.'
    ],
    features: [
      'Remote File Explorer with file edit, permissions (chmod), rename, deletion, and download.',
      'Nginx reverse proxy site manager and SSL certificate renewal.',
      'Automated backup cron synchronization and cloud storage target profiles.',
      'SSH port forwarding and tunneling manager.'
    ]
  },
  'v1.0.0': {
    summary: 'Initial production release of Server Command Center.',
    highlights: [
      'Multi-server inventory management with hardware health analytics (CPU, RAM, Disk).',
      'Direct PM2 process management with live log streaming.',
      'Encrypted local vault with optional Windows Hello biometric authentication.',
      'Zero-downtime rebuild engine for fullstack applications.'
    ]
  }
};

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string;
  htmlUrl: string;
  exeInstallerUrl?: string;
  exePortableUrl?: string;
  apkUrl?: string;
}

/**
 * Compare two semver strings (e.g., "1.0.1" vs "1.0.0" or "v1.0.1" vs "v1.0.0")
 */
export function isNewerVersion(remoteTag: string, localVersion: string): boolean {
  const cleanRemote = remoteTag.replace(/^v/i, '').trim();
  const cleanLocal = localVersion.replace(/^v/i, '').trim();

  const remoteParts = cleanRemote.split('.').map(p => parseInt(p, 10) || 0);
  const localParts = cleanLocal.split('.').map(p => parseInt(p, 10) || 0);

  const length = Math.max(remoteParts.length, localParts.length);
  for (let i = 0; i < length; i++) {
    const r = remoteParts[i] || 0;
    const l = localParts[i] || 0;
    if (r > l) return true;
    if (r < l) return false;
  }
  return false;
}

/**
 * Check GitHub Releases for the latest application version
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  try {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: {
        'Accept': 'application/vnd.github.v3+json',
      },
    });

    if (!response.ok) {
      if (response.status === 404) {
        // No releases published yet on GitHub
        return {
          hasUpdate: false,
          currentVersion: APP_VERSION,
          latestVersion: APP_VERSION,
          releaseName: 'Initial Release',
          releaseNotes: 'No remote releases found. You are running the baseline build.',
          publishedAt: new Date().toISOString(),
          htmlUrl: `https://github.com/${GITHUB_REPO}/releases`,
        };
      }
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const latestTag: string = data.tag_name || APP_VERSION;
    const hasUpdate = isNewerVersion(latestTag, APP_VERSION);

    let exeInstallerUrl: string | undefined;
    let exePortableUrl: string | undefined;
    let apkUrl: string | undefined;

    if (Array.isArray(data.assets)) {
      for (const asset of data.assets as ReleaseAsset[]) {
        const nameLower = asset.name.toLowerCase();
        if (nameLower.endsWith('-setup.exe') || (nameLower.includes('setup') && nameLower.endsWith('.exe'))) {
          exeInstallerUrl = asset.browser_download_url;
        } else if (nameLower.endsWith('.exe') && !exeInstallerUrl) {
          exePortableUrl = asset.browser_download_url;
        } else if (nameLower.endsWith('.apk')) {
          apkUrl = asset.browser_download_url;
        }
      }
    }

    return {
      hasUpdate,
      currentVersion: APP_VERSION,
      latestVersion: latestTag.replace(/^v/i, ''),
      releaseName: data.name || latestTag,
      releaseNotes: data.body || 'No release notes provided.',
      publishedAt: data.published_at || new Date().toISOString(),
      htmlUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases/latest`,
      exeInstallerUrl,
      exePortableUrl,
      apkUrl,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to check for updates. Please verify your internet connection.';
    throw new Error(msg, { cause: err });
  }
}

export interface ReleaseAssetInfo {
  name: string;
  downloadUrl: string;
  size: number;
  downloadCount: number;
  type: 'installer' | 'portable' | 'apk' | 'checksums' | 'other';
}

export interface ReleaseHistoryItem {
  id: number;
  tagName: string;
  cleanVersion: string;
  name: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  isPrerelease: boolean;
  isCurrent: boolean;
  isNewer: boolean;
  assets: ReleaseAssetInfo[];
}

/**
 * Fetch all recent releases from GitHub for detailed changelog and update tracking
 */
export async function fetchReleaseHistory(): Promise<ReleaseHistoryItem[]> {
  try {
    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=20`, {
      headers: {
        'Accept': 'application/vnd.github.v3+json',
      },
    });

    if (!response.ok) {
      if (response.status === 404) {
        return [];
      }
      throw new Error(`GitHub API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    if (!Array.isArray(data)) return [];

    return data.map((item: any) => {
      const tagName: string = item.tag_name || '';
      const cleanVersion = tagName.replace(/^v/i, '');
      const isCurrent = cleanVersion === APP_VERSION || tagName === `v${APP_VERSION}`;
      const isNewer = isNewerVersion(tagName, APP_VERSION);

      const assets: ReleaseAssetInfo[] = Array.isArray(item.assets)
        ? item.assets.map((a: any) => {
            const nameLower = (a.name || '').toLowerCase();
            let type: ReleaseAssetInfo['type'] = 'other';
            if (nameLower.endsWith('-setup.exe') || (nameLower.includes('setup') && nameLower.endsWith('.exe'))) {
              type = 'installer';
            } else if (nameLower.endsWith('.exe')) {
              type = 'portable';
            } else if (nameLower.endsWith('.apk')) {
              type = 'apk';
            } else if (nameLower.includes('checksum') || nameLower.endsWith('.sha256') || nameLower.endsWith('.txt')) {
              type = 'checksums';
            }

            return {
              name: a.name || 'unnamed',
              downloadUrl: a.browser_download_url || '',
              size: a.size || 0,
              downloadCount: a.download_count || 0,
              type,
            };
          })
        : [];

      return {
        id: item.id,
        tagName,
        cleanVersion,
        name: item.name || tagName,
        body: item.body || 'No release notes provided.',
        publishedAt: item.published_at || new Date().toISOString(),
        htmlUrl: item.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/${tagName}`,
        isPrerelease: Boolean(item.prerelease),
        isCurrent,
        isNewer,
        assets,
      };
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to fetch release history.';
    throw new Error(msg, { cause: err });
  }
}
