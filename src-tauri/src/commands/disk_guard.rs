use std::time::Instant;
use serde::{Deserialize, Serialize};
use tokio::time::Duration;

use crate::AppState;
use crate::db::{log_activity, ActivityEntry};
use crate::error::{CommandError, CommandResult};
use crate::secrets::redact::redact_secrets;
use crate::ssh::sudo::{exec_privileged_bash, resolve_sudo_context};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskCategory {
    pub id: String,
    pub label: String,
    pub path_hint: String,
    pub size_mb: u64,
    pub reclaimable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskGuardReport {
    pub total_mb: u64,
    pub used_mb: u64,
    pub free_mb: u64,
    pub used_pct: u32,
    pub weekly_auto_clean_enabled: bool,
    pub categories: Vec<DiskCategory>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReclaimDiskOptions {
    pub purge_build_temp: bool,
    pub flush_pm2_logs: bool,
    pub vacuum_journal: bool,
    pub clean_apt_cache: bool,
    pub prune_docker: bool,
    pub prune_old_releases: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReclaimDiskResult {
    pub reclaimed_mb: u64,
    pub free_mb_after: u64,
    pub used_pct_after: u32,
    pub actions_taken: Vec<String>,
}

#[tauri::command]
pub async fn inspect_server_disk_usage(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<DiskGuardReport> {
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = r#"
DF_LINE=$(df -Pm / | awk 'NR==2 {gsub(/%/,"",$5); print $2 "\t" $3 "\t" $4 "\t" $5}')
AUTO_CLEAN="0"
[ -f /etc/cron.d/scc-disk-guard ] && AUTO_CLEAN="1"
printf "DISK\t%s\t%s\n" "$DF_LINE" "$AUTO_CLEAN"

sum_mb() {
  local total=0
  for p in "$@"; do
    if [ -e "$p" ]; then
      local s
      s=$(du -sm "$p" 2>/dev/null | awk '{print $1}')
      total=$((total + ${s:-0}))
    fi
  done
  echo "$total"
}

# 1. Build Temp (/tmp/scc-stage-* and any _build_tmp inside /var/www)
BUILD_TMP_MB=0
for d in /tmp/scc-stage-*; do
  [ -d "$d" ] && BUILD_TMP_MB=$((BUILD_TMP_MB + $(du -sm "$d" 2>/dev/null | awk '{print $1}' || echo 0)))
done
if [ -d /var/www ]; then
  BT_FOUND=$(find /var/www -maxdepth 4 -type d -name "_build_tmp" 2>/dev/null || true)
  if [ -n "$BT_FOUND" ]; then
    while IFS= read -r bdir; do
      [ -d "$bdir" ] && BUILD_TMP_MB=$((BUILD_TMP_MB + $(du -sm "$bdir" 2>/dev/null | awk '{print $1}' || echo 0)))
    done <<< "$BT_FOUND"
  fi
fi

# 2. PM2 Logs
PM2_MB=0
for pdir in /root/.pm2/logs /home/*/.pm2/logs; do
  [ -d "$pdir" ] && PM2_MB=$((PM2_MB + $(du -sm "$pdir" 2>/dev/null | awk '{print $1}' || echo 0)))
done

# 3. Systemd Journal & /var/log
JOURNAL_MB=$(sum_mb /var/log/journal /var/log)

# 4. APT Cache
APT_MB=$(sum_mb /var/cache/apt/archives)

# 5. Docker
DOCKER_MB=0
if command -v docker >/dev/null 2>&1; then
  DOCKER_MB=$(sum_mb /var/lib/docker)
fi

# 6. Immutable Releases (.scc_releases)
REL_MB=0
if [ -d /var/www ]; then
  REL_FOUND=$(find /var/www -maxdepth 4 -type d -name ".scc_releases" 2>/dev/null || true)
  if [ -n "$REL_FOUND" ]; then
    while IFS= read -r rdir; do
      [ -d "$rdir" ] && REL_MB=$((REL_MB + $(du -sm "$rdir" 2>/dev/null | awk '{print $1}' || echo 0)))
    done <<< "$REL_FOUND"
  fi
fi

# 7. Mail Storage
MAIL_MB=$(sum_mb /var/mail/vhosts)

printf "CAT\tbuild_temp\tBuild Temp & Staging Bombs\t/tmp/scc-stage-* & _build_tmp\t%s\t1\n" "$BUILD_TMP_MB"
printf "CAT\tpm2_logs\tPM2 Application Logs\t~/.pm2/logs\t%s\t1\n" "$PM2_MB"
printf "CAT\tjournal_logs\tSystem & Journal Logs\t/var/log & journalctl\t%s\t1\n" "$JOURNAL_MB"
printf "CAT\tapt_cache\tAPT Package Cache\t/var/cache/apt/archives\t%s\t1\n" "$APT_MB"
printf "CAT\tdocker_cache\tDocker Images & Build Cache\t/var/lib/docker\t%s\t1\n" "$DOCKER_MB"
printf "CAT\tscc_releases\tImmutable Release Snapshots\t.scc_releases (keep last 3)\t%s\t1\n" "$REL_MB"
printf "CAT\tmail_storage\tMailboxes (Maildir)\t/var/mail/vhosts\t%s\t0\n" "$MAIL_MB"
"#;

    let out = exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(35)).await?;

    let mut report = DiskGuardReport {
        total_mb: 0,
        used_mb: 0,
        free_mb: 0,
        used_pct: 0,
        weekly_auto_clean_enabled: false,
        categories: Vec::new(),
    };

    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        match parts.first().copied() {
            Some("DISK") if parts.len() >= 6 => {
                report.total_mb = parts[1].parse().unwrap_or(0);
                report.used_mb = parts[2].parse().unwrap_or(0);
                report.free_mb = parts[3].parse().unwrap_or(0);
                report.used_pct = parts[4].parse().unwrap_or(0);
                report.weekly_auto_clean_enabled = parts[5] == "1";
            }
            Some("CAT") if parts.len() >= 6 => {
                report.categories.push(DiskCategory {
                    id: parts[1].to_string(),
                    label: parts[2].to_string(),
                    path_hint: parts[3].to_string(),
                    size_mb: parts[4].parse().unwrap_or(0),
                    reclaimable: parts[5] == "1",
                });
            }
            _ => {}
        }
    }

    Ok(report)
}

#[tauri::command]
pub async fn reclaim_server_disk(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    opts: ReclaimDiskOptions,
) -> CommandResult<ReclaimDiskResult> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let mut actions = Vec::new();
    let mut cmds = vec![
        "BEFORE=$(df -Pm / | awk 'NR==2 {print $4}')".to_string(),
    ];

    if opts.purge_build_temp {
        cmds.push("rm -rf /tmp/scc-stage-* 2>/dev/null || true".into());
        cmds.push("[ -d /var/www ] && find /var/www -maxdepth 4 -type d -name '_build_tmp' -exec rm -rf {} + 2>/dev/null || true".into());
        actions.push("Purged /tmp/scc-stage-* and all _build_tmp folders".into());
    }
    if opts.flush_pm2_logs {
        cmds.push("command -v pm2 >/dev/null 2>&1 && pm2 flush >/dev/null 2>&1 || true".into());
        cmds.push("truncate -s 0 /root/.pm2/logs/*.log /home/*/.pm2/logs/*.log 2>/dev/null || true".into());
        actions.push("Flushed PM2 log files".into());
    }
    if opts.vacuum_journal {
        cmds.push("journalctl --vacuum-size=200M >/dev/null 2>&1 || true".into());
        actions.push("Vacuumed systemd journal to 200 MB".into());
    }
    if opts.clean_apt_cache {
        cmds.push("apt-get autoremove -y -qq >/dev/null 2>&1 || true; apt-get clean >/dev/null 2>&1 || true".into());
        actions.push("Cleaned APT package cache".into());
    }
    if opts.prune_docker {
        cmds.push("command -v docker >/dev/null 2>&1 && docker system prune -af --volumes >/dev/null 2>&1 || true".into());
        actions.push("Pruned unused Docker images & build cache".into());
    }
    if opts.prune_old_releases {
        cmds.push(r#"[ -d /var/www ] && find /var/www -maxdepth 4 -type d -name '.scc_releases' 2>/dev/null | while IFS= read -r rd; do ls -1dt "$rd"/2* 2>/dev/null | tail -n +4 | xargs -r rm -rf; done"#.into());
        actions.push("Pruned old .scc_releases (kept latest 3)".into());
    }

    cmds.push("AFTER=$(df -Pm / | awk 'NR==2 {print $4}')".into());
    cmds.push("USED_PCT=$(df -Pm / | awk 'NR==2 {gsub(/%/,\"\",$5); print $5}')".into());
    cmds.push("RECLAIMED=$((AFTER - BEFORE)); [ \"$RECLAIMED\" -lt 0 ] && RECLAIMED=0".into());
    cmds.push("printf 'RESULT\\t%s\\t%s\\t%s\\n' \"$RECLAIMED\" \"$AFTER\" \"$USED_PCT\"".into());

    let script = cmds.join("\n");
    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(120)).await
    };

    let res = match out {
        Ok(o) => {
            let line = o.stdout.lines().find(|l| l.starts_with("RESULT\t")).unwrap_or("");
            let parts: Vec<&str> = line.split('\t').collect();
            let reclaimed_mb = parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(0);
            let free_mb_after = parts.get(2).and_then(|s| s.parse().ok()).unwrap_or(0);
            let used_pct_after = parts.get(3).and_then(|s| s.parse().ok()).unwrap_or(0);
            Ok(ReclaimDiskResult {
                reclaimed_mb,
                free_mb_after,
                used_pct_after,
                actions_taken: actions,
            })
        }
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "RECLAIM_SERVER_DISK".into(),
                target: Some("disk_guard".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: Some(match &res {
                    Ok(r) => format!("Reclaimed {} MB ({} MB free, {}% used)", r.reclaimed_mb, r.free_mb_after, r.used_pct_after),
                    Err(e) => redact_secrets(&e.to_string()),
                }),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn toggle_weekly_disk_guard_cron(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    enabled: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = if enabled {
        r#"
set -euo pipefail
cat <<'EOF' > /etc/cron.d/scc-disk-guard
# Server Command Center — Weekly Automated Disk Guard (Sundays 4:00 AM)
0 4 * * 0 root find /tmp -maxdepth 1 -type d -name 'scc-stage-*' -mmin +360 -exec rm -rf {} + 2>/dev/null; find /var/www -maxdepth 4 -type d -name '_build_tmp' -mmin +360 -exec rm -rf {} + 2>/dev/null; journalctl --vacuum-size=200M >/dev/null 2>&1; apt-get clean >/dev/null 2>&1; truncate -s 0 /root/.pm2/logs/*.log /home/*/.pm2/logs/*.log 2>/dev/null || true
EOF
chmod 644 /etc/cron.d/scc-disk-guard
echo "CRON_ENABLED"
"#
    } else {
        r#"
rm -f /etc/cron.d/scc-disk-guard
echo "CRON_DISABLED"
"#
    };

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(20)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok(if enabled {
            "Weekly Disk Guard cron enabled (Sundays 4:00 AM)".into()
        } else {
            "Weekly Disk Guard cron disabled".into()
        }),
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to update Disk Guard cron: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "TOGGLE_DISK_GUARD_CRON".into(),
                target: Some("/etc/cron.d/scc-disk-guard".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}
