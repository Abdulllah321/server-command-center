use std::time::Instant;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tokio::time::Duration;
use zeroize::Zeroize;

use crate::AppState;
use crate::db::{log_activity, ActivityEntry};
use crate::error::{CommandError, CommandResult};
use crate::secrets::redact::redact_secrets;
use crate::ssh::sudo::{exec_privileged_bash, resolve_sudo_context};

/// Reusable Bash helper that waits for background apt/dpkg locks (e.g. unattended-upgrades,
/// apt-daily) to clear, repairs interrupted dpkg state, and passes DPkg::Lock::Timeout.
const APT_LOCK_HELPER: &str = r#"
wait_for_apt_lock() {
  local max_wait=90
  local waited=0
  while fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock /var/lib/apt/lists/lock /var/cache/apt/archives/lock >/dev/null 2>&1 \
     || pgrep -x "apt-get|apt|dpkg|unattended-upgr" >/dev/null 2>&1; do
    if [ "$waited" -eq 0 ]; then
      echo "==> Waiting for background apt/dpkg lock to release..."
    fi
    if [ "$waited" -ge "$max_wait" ]; then
      echo "==> APT lock still held after ${max_wait}s:"
      ps -eo pid,cmd | grep -E "apt|dpkg|unattended" | grep -v grep || true
      break
    fi
    sleep 3
    waited=$((waited + 3))
  done
  dpkg --configure -a >/dev/null 2>&1 || true
}

apt_update_safe() {
  wait_for_apt_lock
  apt-get -o DPkg::Lock::Timeout=60 update -qq
}

apt_install_safe() {
  wait_for_apt_lock
  apt-get -o DPkg::Lock::Timeout=60 install -y -qq "$@"
}
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailboxInfo {
    pub email: String,
    pub domain: String,
    pub username: String,
    pub size_mb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailDnsRecord {
    pub record_type: String,
    pub host: String,
    pub value: String,
    pub priority: Option<u16>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailServerStatus {
    pub installed: bool,
    pub postfix_status: String,
    pub dovecot_status: String,
    pub opendkim_status: String,
    pub domain: String,
    pub mail_hostname: String,
    pub server_ip: String,
    pub has_tls_cert: bool,
    pub tls_cert_path: String,
    pub queue_count: u32,
    pub dkim_selector: String,
    pub dkim_public_record: String,
    pub domains: Vec<String>,
    pub relay_host: String,
    pub webmail_url: String,
    pub fail2ban_mail_active: bool,
    pub mailboxes: Vec<MailboxInfo>,
    pub dns_records: Vec<MailDnsRecord>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallMailServerOptions {
    pub domain: String,
    pub mail_hostname: String,
    pub admin_email: String,
    pub admin_password: String,
    pub open_firewall: bool,
    pub issue_ssl: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateMailboxOptions {
    pub email: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailInstallResult {
    pub success: bool,
    pub message: String,
    pub log: String,
    pub status: MailServerStatus,
}

fn validate_domain(input: &str, field: &str) -> CommandResult<String> {
    let clean = input.trim().to_ascii_lowercase();
    if clean.is_empty()
        || clean.len() > 253
        || !clean.contains('.')
        || clean.starts_with('.')
        || clean.ends_with('.')
        || clean.contains("..")
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(CommandError::InvalidInput(format!(
            "Invalid {} format (e.g. example.com)",
            field
        )));
    }
    Ok(clean)
}

fn validate_email(input: &str) -> CommandResult<(String, String, String)> {
    let clean = input.trim().to_ascii_lowercase();
    let parts: Vec<&str> = clean.split('@').collect();
    if parts.len() != 2 {
        return Err(CommandError::InvalidInput(
            "Email must be in user@domain.com format".into(),
        ));
    }
    let user = parts[0];
    let domain = validate_domain(parts[1], "email domain")?;
    if user.is_empty()
        || user.len() > 64
        || !user
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
    {
        return Err(CommandError::InvalidInput(
            "Invalid email username characters".into(),
        ));
    }
    Ok((format!("{}@{}", user, domain), user.to_string(), domain))
}

fn build_dns_records(
    domain: &str,
    mail_hostname: &str,
    server_ip: &str,
    dkim_selector: &str,
    dkim_public_record: &str,
) -> Vec<MailDnsRecord> {
    if domain.is_empty() {
        return Vec::new();
    }
    let mail_host = if mail_hostname.is_empty() {
        format!("mail.{}", domain)
    } else {
        mail_hostname.to_string()
    };
    let sub_label = mail_host
        .strip_suffix(&format!(".{}", domain))
        .unwrap_or(&mail_host)
        .to_string();
    let ip_val = if server_ip.is_empty() {
        "<YOUR_SERVER_IP>".to_string()
    } else {
        server_ip.to_string()
    };

    let mut records = vec![
        MailDnsRecord {
            record_type: "A".into(),
            host: sub_label,
            value: ip_val.clone(),
            priority: None,
            note: "Must be DNS-Only (grey cloud in Cloudflare â€” never proxied)".into(),
        },
        MailDnsRecord {
            record_type: "MX".into(),
            host: "@".into(),
            value: mail_host.clone(),
            priority: Some(10),
            note: "Routes incoming mail for your domain to this server".into(),
        },
        MailDnsRecord {
            record_type: "TXT".into(),
            host: "@".into(),
            value: format!("v=spf1 mx a:{} ip4:{} ~all", mail_host, ip_val),
            priority: None,
            note: "SPF record authorizing this server to send mail".into(),
        },
    ];

    if !dkim_public_record.is_empty() {
        records.push(MailDnsRecord {
            record_type: "TXT".into(),
            host: format!("{}._domainkey", dkim_selector),
            value: dkim_public_record.to_string(),
            priority: None,
            note: "DKIM 2048-bit cryptographic signature key".into(),
        });
    }

    records.push(MailDnsRecord {
        record_type: "TXT".into(),
        host: "_dmarc".into(),
        value: format!(
            "v=DMARC1; p=quarantine; rua=mailto:postmaster@{}; pct=100",
            domain
        ),
        priority: None,
        note: "DMARC policy for spam protection & delivery reports".into(),
    });

    records.push(MailDnsRecord {
        record_type: "PTR".into(),
        host: ip_val,
        value: mail_host,
        priority: None,
        note: "Set Reverse DNS (rDNS) in your VPS provider panel (Hetzner/DO/Vultr)".into(),
    });

    records
}

async fn inspect_mail_status_inner(
    state: &tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: &str,
) -> CommandResult<MailServerStatus> {
    let sudo = resolve_sudo_context(&state.db, server_id)?;
    let session_arc = state
        .session_manager
        .get_or_connect(server_id.to_string(), state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = r#"
PF_STATUS=$(systemctl is-active postfix 2>/dev/null || echo "not-installed")
DV_STATUS=$(systemctl is-active dovecot 2>/dev/null || echo "not-installed")
DK_STATUS=$(systemctl is-active opendkim 2>/dev/null || echo "not-installed")

INSTALLED="0"
if command -v postconf >/dev/null 2>&1 && command -v dovecot >/dev/null 2>&1; then
  INSTALLED="1"
fi

MAIL_HOST=$(postconf -h myhostname 2>/dev/null || hostname -f 2>/dev/null || echo "")
DOMAIN=$(postconf -h virtual_mailbox_domains 2>/dev/null | awk '{print $1}' | tr -d ',' || echo "")
if [ -z "$DOMAIN" ]; then
  DOMAIN=$(postconf -h mydomain 2>/dev/null || echo "")
fi

SERVER_IP=$(curl -4 -s --max-time 3 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "")

TLS_PATH=$(postconf -h smtpd_tls_cert_file 2>/dev/null || echo "")
HAS_TLS="0"
if [ -n "$TLS_PATH" ] && [ -f "$TLS_PATH" ] && ! echo "$TLS_PATH" | grep -q "ssl-cert-snakeoil"; then
  HAS_TLS="1"
fi

QUEUE_COUNT=$(mailq 2>/dev/null | grep -cE '^[A-F0-9]{8,}' || echo "0")

DKIM_VAL=""
if [ -n "$DOMAIN" ] && [ -f "/etc/opendkim/keys/$DOMAIN/mail.txt" ]; then
  DKIM_VAL=$(tr -d '\n\r\t' < "/etc/opendkim/keys/$DOMAIN/mail.txt" | sed -E 's/.*\((.*)\).*/\1/' | sed 's/"//g; s/  */ /g' | sed 's/^ //; s/ $//')
fi

ALL_DOMAINS=$(postconf -h virtual_mailbox_domains 2>/dev/null | tr ', ' '\n' | sed '/^$/d' | paste -sd ',' - || echo "")
RELAY_HOST=$(postconf -h relayhost 2>/dev/null || echo "")
WEBMAIL_URL=""
if [ -d /var/www/snappymail ]; then
  WM_CONF=$(ls /etc/nginx/sites-enabled/webmail.* 2>/dev/null | head -n1 || true)
  if [ -n "$WM_CONF" ]; then
    WM_HOST=$(basename "$WM_CONF")
    WEBMAIL_URL="https://$WM_HOST"
  elif [ -n "$DOMAIN" ]; then
    WEBMAIL_URL="https://webmail.$DOMAIN"
  fi
fi
F2B_MAIL="0"
if [ -f /etc/fail2ban/jail.d/scc-mail.conf ] && systemctl is-active --quiet fail2ban 2>/dev/null; then
  F2B_MAIL="1"
fi

printf "STATUS\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n" \
  "$INSTALLED" "$PF_STATUS" "$DV_STATUS" "$DK_STATUS" "$DOMAIN" "$MAIL_HOST" "$SERVER_IP" "$HAS_TLS" "$TLS_PATH" "$QUEUE_COUNT"
printf "EXTRA\t%s\t%s\t%s\t%s\n" "$ALL_DOMAINS" "$RELAY_HOST" "$WEBMAIL_URL" "$F2B_MAIL"
printf "DKIM\t%s\n" "$DKIM_VAL"

if [ -f /etc/dovecot/users ]; then
  while IFS=: read -r email _rest; do
    [ -z "$email" ] && continue
    case "$email" in \#*) continue ;; esac
    user="${email%@*}"
    dom="${email#*@}"
    mdir="/var/mail/vhosts/$dom/$user"
    size_kb=0
    if [ -d "$mdir" ]; then
      size_kb=$(du -sk "$mdir" 2>/dev/null | awk '{print $1}')
    fi
    printf "MBOX\t%s\t%s\t%s\t%s\n" "$email" "$dom" "$user" "${size_kb:-0}"
  done < /etc/dovecot/users
fi
"#;

    let out = exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(25)).await?;

    let mut status = MailServerStatus {
        installed: false,
        postfix_status: "not-installed".into(),
        dovecot_status: "not-installed".into(),
        opendkim_status: "not-installed".into(),
        domain: String::new(),
        mail_hostname: String::new(),
        server_ip: String::new(),
        has_tls_cert: false,
        tls_cert_path: String::new(),
        queue_count: 0,
        dkim_selector: "mail".into(),
        dkim_public_record: String::new(),
        domains: Vec::new(),
        relay_host: String::new(),
        webmail_url: String::new(),
        fail2ban_mail_active: false,
        mailboxes: Vec::new(),
        dns_records: Vec::new(),
    };

    for line in out.stdout.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        match parts.first().copied() {
            Some("STATUS") if parts.len() >= 11 => {
                status.installed = parts[1] == "1";
                status.postfix_status = parts[2].to_string();
                status.dovecot_status = parts[3].to_string();
                status.opendkim_status = parts[4].to_string();
                status.domain = parts[5].to_string();
                status.mail_hostname = parts[6].to_string();
                status.server_ip = parts[7].to_string();
                status.has_tls_cert = parts[8] == "1";
                status.tls_cert_path = parts[9].to_string();
                status.queue_count = parts[10].parse().unwrap_or(0);
            }
            Some("EXTRA") if parts.len() >= 5 => {
                status.domains = parts[1]
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                status.relay_host = parts[2].trim().to_string();
                status.webmail_url = parts[3].trim().to_string();
                status.fail2ban_mail_active = parts[4].trim() == "1";
            }
            Some("DKIM") if parts.len() >= 2 => {
                status.dkim_public_record = parts[1].trim().to_string();
            }
            Some("MBOX") if parts.len() >= 5 => {
                let kb: f64 = parts[4].parse().unwrap_or(0.0);
                status.mailboxes.push(MailboxInfo {
                    email: parts[1].to_string(),
                    domain: parts[2].to_string(),
                    username: parts[3].to_string(),
                    size_mb: (kb / 1024.0 * 100.0).round() / 100.0,
                });
            }
            _ => {}
        }
    }

    status.dns_records = build_dns_records(
        &status.domain,
        &status.mail_hostname,
        &status.server_ip,
        &status.dkim_selector,
        &status.dkim_public_record,
    );

    Ok(status)
}

#[tauri::command]
pub async fn get_mail_server_status(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<MailServerStatus> {
    if server_id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    inspect_mail_status_inner(&state, app_handle, server_id.trim()).await
}

#[tauri::command]
pub async fn install_mail_server(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    mut opts: InstallMailServerOptions,
) -> CommandResult<MailInstallResult> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        opts.admin_password.zeroize();
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let domain = validate_domain(&opts.domain, "domain")?;
    let mail_hostname = validate_domain(&opts.mail_hostname, "mail hostname")?;
    let (admin_email, admin_user, admin_domain) = validate_email(&opts.admin_email)?;
    if admin_domain != domain {
        opts.admin_password.zeroize();
        return Err(CommandError::InvalidInput(format!(
            "Admin email must belong to domain {}",
            domain
        )));
    }
    if opts.admin_password.len() < 8 {
        opts.admin_password.zeroize();
        return Err(CommandError::InvalidInput(
            "Admin mailbox password must be at least 8 characters".into(),
        ));
    }

    let pw_b64 = B64.encode(opts.admin_password.as_bytes());
    opts.admin_password.zeroize();

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle.clone())
        .await?;

    let mut script = format!(
        r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
{apt_helper}

DOMAIN="{domain}"
MAIL_HOST="{mail_host}"
ADMIN_EMAIL="{admin_email}"
ADMIN_USER="{admin_user}"
PW_B64="{pw_b64}"
OPEN_FW="{open_fw}"
ISSUE_SSL="{issue_ssl}"

echo "==> [1/6] Installing Postfix, Dovecot, OpenDKIM & utilities..."
debconf-set-selections <<< "postfix postfix/mailname string $MAIL_HOST"
debconf-set-selections <<< "postfix postfix/main_mailer_type string 'Internet Site'"
apt_update_safe
apt_install_safe postfix dovecot-core dovecot-imapd dovecot-lmtpd opendkim opendkim-tools mailutils openssl

echo "==> [2/6] Setting up vmail user & Maildir storage..."
if ! id -u vmail >/dev/null 2>&1; then
  groupadd -g 5000 vmail
  useradd -g vmail -u 5000 vmail -d /var/mail/vhosts -m -s /usr/sbin/nologin
fi
mkdir -p "/var/mail/vhosts/$DOMAIN/$ADMIN_USER"
chown -R vmail:vmail /var/mail/vhosts
chmod -R 770 /var/mail/vhosts

echo "==> [3/6] Detecting or issuing TLS certificate for $MAIL_HOST..."
TLS_CERT="/etc/ssl/certs/ssl-cert-snakeoil.pem"
TLS_KEY="/etc/ssl/private/ssl-cert-snakeoil.key"
if [ "$ISSUE_SSL" = "1" ] && command -v certbot >/dev/null 2>&1; then
  if [ ! -f "/etc/letsencrypt/live/$MAIL_HOST/fullchain.pem" ]; then
    certbot certonly --nginx -d "$MAIL_HOST" --non-interactive --agree-tos --email "$ADMIN_EMAIL" || true
  fi
fi
if [ -f "/etc/letsencrypt/live/$MAIL_HOST/fullchain.pem" ] && [ -f "/etc/letsencrypt/live/$MAIL_HOST/privkey.pem" ]; then
  TLS_CERT="/etc/letsencrypt/live/$MAIL_HOST/fullchain.pem"
  TLS_KEY="/etc/letsencrypt/live/$MAIL_HOST/privkey.pem"
  echo "Using Let's Encrypt TLS certificate: $TLS_CERT"
else
  echo "Using fallback self-signed TLS (point A record for $MAIL_HOST first, then re-issue SSL)"
fi

echo "==> [4/6] Configuring Postfix (SMTP / Submission 587 / SMTPS 465)..."
postconf -e "myhostname = $MAIL_HOST"
postconf -e "mydomain = $DOMAIN"
postconf -e "myorigin = \$mydomain"
postconf -e "mydestination = localhost"
postconf -e "virtual_mailbox_domains = $DOMAIN"
postconf -e "virtual_mailbox_base = /var/mail/vhosts"
postconf -e "virtual_mailbox_maps = hash:/etc/postfix/vmailbox"
postconf -e "virtual_minimum_uid = 100"
postconf -e "virtual_uid_maps = static:5000"
postconf -e "virtual_gid_maps = static:5000"
postconf -e "virtual_transport = lmtp:unix:private/dovecot-lmtp"
postconf -e "smtpd_sasl_type = dovecot"
postconf -e "smtpd_sasl_path = private/auth"
postconf -e "smtpd_sasl_auth_enable = yes"
postconf -e "smtpd_tls_cert_file = $TLS_CERT"
postconf -e "smtpd_tls_key_file = $TLS_KEY"
postconf -e "smtpd_tls_security_level = may"
postconf -e "smtp_tls_security_level = may"
postconf -e "smtpd_recipient_restrictions = permit_sasl_authenticated, permit_mynetworks, reject_unauth_destination"
postconf -e "milter_default_action = accept"
postconf -e "milter_protocol = 6"
postconf -e "smtpd_milters = inet:127.0.0.1:8891"
postconf -e "non_smtpd_milters = inet:127.0.0.1:8891"

if ! grep -q "^submission inet" /etc/postfix/master.cf; then
cat <<'EOF' >> /etc/postfix/master.cf

submission inet n       -       y       -       -       smtpd
  -o syslog_name=postfix/submission
  -o smtpd_tls_security_level=encrypt
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_client_restrictions=permit_sasl_authenticated,reject

smtps     inet  n       -       y       -       -       smtpd
  -o syslog_name=postfix/smtps
  -o smtpd_tls_wrappermode=yes
  -o smtpd_sasl_auth_enable=yes
  -o smtpd_client_restrictions=permit_sasl_authenticated,reject
EOF
fi

touch /etc/postfix/vmailbox
grep -v "^$ADMIN_EMAIL " /etc/postfix/vmailbox > /etc/postfix/vmailbox.tmp 2>/dev/null || true
echo "$ADMIN_EMAIL $DOMAIN/$ADMIN_USER/" >> /etc/postfix/vmailbox.tmp
mv /etc/postfix/vmailbox.tmp /etc/postfix/vmailbox
postmap /etc/postfix/vmailbox

echo "==> [5/6] Configuring Dovecot (IMAP 993 + SASL + Virtual Users)..."
PASS_HASH=$(printf "%s" "$PW_B64" | base64 -d | openssl passwd -6 -stdin)
touch /etc/dovecot/users
chmod 640 /etc/dovecot/users
chown root:dovecot /etc/dovecot/users
grep -v "^$ADMIN_EMAIL:" /etc/dovecot/users > /etc/dovecot/users.tmp 2>/dev/null || true
printf "%s:%s:5000:5000::/var/mail/vhosts/%s/%s::\n" "$ADMIN_EMAIL" "$PASS_HASH" "$DOMAIN" "$ADMIN_USER" >> /etc/dovecot/users.tmp
mv /etc/dovecot/users.tmp /etc/dovecot/users
chmod 640 /etc/dovecot/users
chown root:dovecot /etc/dovecot/users

cat <<EOF > /etc/dovecot/conf.d/99-scc-mail.conf
mail_location = maildir:/var/mail/vhosts/%d/%n
mail_privileged_group = vmail
disable_plaintext_auth = yes
auth_mechanisms = plain login

passdb {{
  driver = passwd-file
  args = scheme=SHA512-CRYPT username_format=%u /etc/dovecot/users
}}
userdb {{
  driver = passwd-file
  args = username_format=%u /etc/dovecot/users
}}

ssl = required
ssl_cert = <$TLS_CERT
ssl_key = <$TLS_KEY

service lmtp {{
  unix_listener /var/spool/postfix/private/dovecot-lmtp {{
    mode = 0600
    user = postfix
    group = postfix
  }}
}}

service auth {{
  unix_listener /var/spool/postfix/private/auth {{
    mode = 0666
    user = postfix
    group = postfix
  }}
}}
EOF

echo "==> [6/6] Generating 2048-bit OpenDKIM key & restarting services..."
mkdir -p "/etc/opendkim/keys/$DOMAIN"
if [ ! -f "/etc/opendkim/keys/$DOMAIN/mail.private" ]; then
  opendkim-genkey -b 2048 -d "$DOMAIN" -D "/etc/opendkim/keys/$DOMAIN" -s mail -v
fi
chown -R opendkim:opendkim /etc/opendkim
chmod 600 "/etc/opendkim/keys/$DOMAIN/mail.private"

cat <<EOF > /etc/opendkim.conf
AutoRestart             Yes
AutoRestartRate         10/1h
UMask                   002
Syslog                  yes
SyslogSuccess           Yes
LogWhy                  Yes
Canonicalization        relaxed/simple
Mode                    sv
SubDomains              no
Socket                  inet:8891@localhost
PidFile                 /run/opendkim/opendkim.pid
UserID                  opendkim:opendkim
KeyTable                refile:/etc/opendkim/KeyTable
SigningTable            refile:/etc/opendkim/SigningTable
ExternalIgnoreList      /etc/opendkim/TrustedHosts
InternalHosts           /etc/opendkim/TrustedHosts
EOF

echo "mail._domainkey.$DOMAIN $DOMAIN:mail:/etc/opendkim/keys/$DOMAIN/mail.private" > /etc/opendkim/KeyTable
echo "*@$DOMAIN mail._domainkey.$DOMAIN" > /etc/opendkim/SigningTable
printf "127.0.0.1\nlocalhost\n$DOMAIN\n$MAIL_HOST\n" > /etc/opendkim/TrustedHosts
mkdir -p /run/opendkim && chown opendkim:opendkim /run/opendkim

if [ "$OPEN_FW" = "1" ] && command -v ufw >/dev/null 2>&1; then
  ufw allow 25/tcp >/dev/null 2>&1 || true
  ufw allow 465/tcp >/dev/null 2>&1 || true
  ufw allow 587/tcp >/dev/null 2>&1 || true
  ufw allow 993/tcp >/dev/null 2>&1 || true
fi

systemctl enable postfix dovecot opendkim >/dev/null 2>&1 || true
systemctl restart opendkim
systemctl restart dovecot
systemctl restart postfix

echo "MAIL_SERVER_READY"
"#,
        apt_helper = APT_LOCK_HELPER,
        domain = domain,
        mail_host = mail_hostname,
        admin_email = admin_email,
        admin_user = admin_user,
        pw_b64 = pw_b64,
        open_fw = if opts.open_firewall { "1" } else { "0" },
        issue_ssl = if opts.issue_ssl { "1" } else { "0" },
    );

    let out_res = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(300)).await
    };
    script.zeroize();

    let (ok, log_text, err_msg) = match out_res {
        Ok(out) => {
            let combined = redact_secrets(&out.combined());
            if out.exit_status.unwrap_or(1) == 0 && combined.contains("MAIL_SERVER_READY") {
                (true, combined, None)
            } else {
                (false, combined.clone(), Some(format!("Mail setup exited with {:?}", out.exit_status)))
            }
        }
        Err(e) => (false, e.to_string(), Some(e.to_string())),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server.clone()),
                action: "INSTALL_MAIL_SERVER".into(),
                target: Some(mail_hostname.clone()),
                status: if ok { "success".into() } else { "failed".into() },
                detail: err_msg.clone().or_else(|| Some(format!("Configured mail server for {}", domain))),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    if !ok {
        return Err(CommandError::Internal(format!(
            "Mail server setup failed: {}\n{}",
            err_msg.unwrap_or_default(),
            log_text
        )));
    }

    let status = inspect_mail_status_inner(&state, app_handle, &clean_server).await?;

    Ok(MailInstallResult {
        success: true,
        message: format!(
            "Mail server installed for {} ({}) with mailbox {}",
            domain, mail_hostname, admin_email
        ),
        log: log_text,
        status,
    })
}

#[tauri::command]
pub async fn create_mailbox(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    mut opts: CreateMailboxOptions,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        opts.password.zeroize();
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let (email, user, domain) = validate_email(&opts.email)?;
    if opts.password.len() < 8 {
        opts.password.zeroize();
        return Err(CommandError::InvalidInput(
            "Mailbox password must be at least 8 characters".into(),
        ));
    }

    let pw_b64 = B64.encode(opts.password.as_bytes());
    opts.password.zeroize();

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let mut script = format!(
        r#"
set -euo pipefail
EMAIL="{email}"
USER="{user}"
DOMAIN="{domain}"
PW_B64="{pw_b64}"

mkdir -p "/var/mail/vhosts/$DOMAIN/$USER"
chown -R vmail:vmail "/var/mail/vhosts/$DOMAIN/$USER"
chmod -R 770 "/var/mail/vhosts/$DOMAIN/$USER"

# Ensure domain is listed in virtual_mailbox_domains
CURR_DOMS=$(postconf -h virtual_mailbox_domains 2>/dev/null || echo "")
if ! printf "%s" "$CURR_DOMS" | grep -qw "$DOMAIN"; then
  if [ -z "$CURR_DOMS" ]; then
    postconf -e "virtual_mailbox_domains = $DOMAIN"
  else
    postconf -e "virtual_mailbox_domains = $CURR_DOMS, $DOMAIN"
  fi
fi

touch /etc/postfix/vmailbox
grep -v "^$EMAIL " /etc/postfix/vmailbox > /etc/postfix/vmailbox.tmp 2>/dev/null || true
echo "$EMAIL $DOMAIN/$USER/" >> /etc/postfix/vmailbox.tmp
mv /etc/postfix/vmailbox.tmp /etc/postfix/vmailbox
postmap /etc/postfix/vmailbox

PASS_HASH=$(printf "%s" "$PW_B64" | base64 -d | openssl passwd -6 -stdin)
touch /etc/dovecot/users
grep -v "^$EMAIL:" /etc/dovecot/users > /etc/dovecot/users.tmp 2>/dev/null || true
printf "%s:%s:5000:5000::/var/mail/vhosts/%s/%s::\n" "$EMAIL" "$PASS_HASH" "$DOMAIN" "$USER" >> /etc/dovecot/users.tmp
mv /etc/dovecot/users.tmp /etc/dovecot/users
chmod 640 /etc/dovecot/users
chown root:dovecot /etc/dovecot/users

systemctl reload postfix 2>/dev/null || systemctl restart postfix
echo "MAILBOX_CREATED"
"#,
        email = email,
        user = user,
        domain = domain,
        pw_b64 = pw_b64,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(30)).await
    };
    script.zeroize();

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Mailbox {} created/updated successfully", email))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to create mailbox: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "CREATE_MAILBOX".into(),
                target: Some(email),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn delete_mailbox(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    email: String,
    purge_data: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let (clean_email, user, domain) = validate_email(&email)?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
EMAIL="{email}"
USER="{user}"
DOMAIN="{domain}"
PURGE="{purge}"

if [ -f /etc/dovecot/users ]; then
  grep -v "^$EMAIL:" /etc/dovecot/users > /etc/dovecot/users.tmp 2>/dev/null || true
  mv /etc/dovecot/users.tmp /etc/dovecot/users
  chmod 640 /etc/dovecot/users
  chown root:dovecot /etc/dovecot/users
fi

if [ -f /etc/postfix/vmailbox ]; then
  grep -v "^$EMAIL " /etc/postfix/vmailbox > /etc/postfix/vmailbox.tmp 2>/dev/null || true
  mv /etc/postfix/vmailbox.tmp /etc/postfix/vmailbox
  postmap /etc/postfix/vmailbox
fi

if [ "$PURGE" = "1" ] && [ -d "/var/mail/vhosts/$DOMAIN/$USER" ]; then
  rm -rf "/var/mail/vhosts/$DOMAIN/$USER"
fi

systemctl reload postfix 2>/dev/null || true
echo "MAILBOX_DELETED"
"#,
        email = clean_email,
        user = user,
        domain = domain,
        purge = if purge_data { "1" } else { "0" },
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(30)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Deleted mailbox {}", clean_email))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to delete mailbox: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "DELETE_MAILBOX".into(),
                target: Some(clean_email),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn send_test_email(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    from_email: String,
    to_email: String,
    subject: Option<String>,
    body: Option<String>,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let (clean_from, _, _) = validate_email(&from_email)?;
    let (clean_to, _, _) = validate_email(&to_email)?;

    let subj = subject
        .unwrap_or_else(|| "Server Command Center â€” Mail Server Test".into())
        .replace(['\r', '\n'], " ");
    let msg_body = body.unwrap_or_else(|| {
        "Hello! This is a test email sent directly from your Server Command Center mail server (Postfix + OpenDKIM)."
            .into()
    });

    let raw_mail = format!(
        "From: {}\r\nTo: {}\r\nSubject: {}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n{}\r\n",
        clean_from, clean_to, subj, msg_body
    );
    let mail_b64 = B64.encode(raw_mail.as_bytes());

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
printf "%s" "{mail_b64}" | base64 -d | /usr/sbin/sendmail -t -f "{from}"
echo "TEST_EMAIL_QUEUED"
"#,
        mail_b64 = mail_b64,
        from = clean_from,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(20)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Test email queued from {} to {}", clean_from, clean_to))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to send test email: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "SEND_TEST_EMAIL".into(),
                target: Some(clean_to),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn toggle_mail_services(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    action: String,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_action = match action.trim() {
        "restart" => "restart",
        "start" => "start",
        "stop" => "stop",
        _ => {
            return Err(CommandError::InvalidInput(
                "Action must be 'start', 'stop', or 'restart'".into(),
            ))
        }
    };

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        "systemctl {act} opendkim dovecot postfix && echo 'MAIL_SERVICES_OK'",
        act = clean_action
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(30)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Mail services {} completed", clean_action))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to {} mail services: {}",
            clean_action,
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: format!("MAIL_SERVICES_{}", clean_action.to_uppercase()),
                target: Some("postfix/dovecot/opendkim".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

// ============================================================================
// Agency Mail Suite: 1-Click Cloudflare DNS Sync, Live Deliverability Check,
// Aliases / Catch-All Forwarding, Mail Queue & Delivery Logs
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareMailDnsSyncResult {
    pub created: usize,
    pub updated: usize,
    pub details: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeliverabilityCheck {
    pub id: String,
    pub label: String,
    pub status: String, // "pass" | "warn" | "fail"
    pub found: String,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeliverabilityReport {
    pub score: u32,
    pub port_25_open: bool,
    pub checks: Vec<DeliverabilityCheck>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailAlias {
    pub source: String,
    pub destination: String,
    pub is_catchall: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailLogsAndQueue {
    pub queue_output: String,
    pub mail_log: String,
}

#[tauri::command]
pub async fn sync_mail_dns_to_cloudflare(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    account_id: String,
    zone_id: String,
) -> CommandResult<CloudflareMailDnsSyncResult> {
    use serde_json::{json, Value};

    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    let clean_zone = zone_id.trim().to_string();
    if clean_server.is_empty() || clean_zone.is_empty() {
        return Err(CommandError::InvalidInput(
            "Server ID and Cloudflare Zone ID are required".into(),
        ));
    }

    let status = inspect_mail_status_inner(&state, app_handle, &clean_server).await?;
    if !status.installed || status.domain.is_empty() {
        return Err(CommandError::InvalidInput(
            "Mail server must be installed with a domain before syncing DNS".into(),
        ));
    }
    if status.server_ip.is_empty() {
        return Err(CommandError::InvalidInput(
            "Could not detect server public IPv4 address".into(),
        ));
    }

    let mut token = crate::commands::cloudflare::load_cf_token(&account_id)?;

    // Fetch existing DNS records in zone so we cleanly upsert without duplicates
    let existing_val = crate::commands::cloudflare::cf_api_request(
        "GET",
        &format!("/zones/{}/dns_records?per_page=100", clean_zone),
        &token,
        None,
    )
    .await;

    let existing_records: Vec<Value> = match existing_val {
        Ok(val) => val
            .get("result")
            .and_then(|r| r.as_array())
            .cloned()
            .unwrap_or_default(),
        Err(e) => {
            token.zeroize();
            return Err(e);
        }
    };

    let domain = status.domain.clone();
    let mail_host = if status.mail_hostname.is_empty() {
        format!("mail.{}", domain)
    } else {
        status.mail_hostname.clone()
    };

    // Build desired records: (type, full_name, content, priority, proxied, match_prefix_for_txt)
    let mut desired: Vec<(&str, String, String, Option<u16>, bool, Option<&str>)> = vec![
        ("A", mail_host.clone(), status.server_ip.clone(), None, false, None),
        ("MX", domain.clone(), mail_host.clone(), Some(10), false, None),
        (
            "TXT",
            domain.clone(),
            format!("v=spf1 mx a:{} ip4:{} ~all", mail_host, status.server_ip),
            None,
            false,
            Some("v=spf1"),
        ),
        (
            "TXT",
            format!("_dmarc.{}", domain),
            format!("v=DMARC1; p=quarantine; rua=mailto:postmaster@{}; pct=100", domain),
            None,
            false,
            Some("v=DMARC1"),
        ),
    ];

    if !status.dkim_public_record.is_empty() {
        desired.push((
            "TXT",
            format!("{}._domainkey.{}", status.dkim_selector, domain),
            status.dkim_public_record.clone(),
            None,
            false,
            Some("v=DKIM1"),
        ));
    }

    let mut created = 0usize;
    let mut updated = 0usize;
    let mut details = Vec::new();

    for (rec_type, name, content, priority, proxied, txt_prefix) in desired {
        let matched_id = existing_records.iter().find_map(|r| {
            let r_type = r.get("type").and_then(|v| v.as_str())?;
            let r_name = r.get("name").and_then(|v| v.as_str())?;
            let r_content = r.get("content").and_then(|v| v.as_str()).unwrap_or("");
            if !r_type.eq_ignore_ascii_case(rec_type) || !r_name.eq_ignore_ascii_case(&name) {
                return None;
            }
            if let Some(prefix) = txt_prefix {
                let unquoted = r_content.trim_matches('"');
                if !unquoted.starts_with(prefix) {
                    return None;
                }
            }
            r.get("id").and_then(|v| v.as_str()).map(String::from)
        });

        let mut payload = json!({
            "type": rec_type,
            "name": name,
            "content": content,
            "ttl": 1,
            "proxied": proxied
        });
        if let Some(prio) = priority {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert("priority".into(), json!(prio));
            }
        }

        if let Some(rec_id) = matched_id {
            let path = format!("/zones/{}/dns_records/{}", clean_zone, rec_id);
            let res = crate::commands::cloudflare::cf_api_request("PUT", &path, &token, Some(&payload)).await;
            match res {
                Ok(_) => {
                    updated += 1;
                    details.push(format!("Updated {} {}", rec_type, name));
                }
                Err(e) => {
                    details.push(format!("Failed to update {} {}: {}", rec_type, name, e));
                }
            }
        } else {
            let path = format!("/zones/{}/dns_records", clean_zone);
            let res = crate::commands::cloudflare::cf_api_request("POST", &path, &token, Some(&payload)).await;
            match res {
                Ok(_) => {
                    created += 1;
                    details.push(format!("Created {} {}", rec_type, name));
                }
                Err(e) => {
                    details.push(format!("Failed to create {} {}: {}", rec_type, name, e));
                }
            }
        }
    }

    token.zeroize();

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "SYNC_MAIL_DNS_CLOUDFLARE".into(),
                target: Some(domain),
                status: "success".into(),
                detail: Some(format!("Created {}, updated {} mail DNS records", created, updated)),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    Ok(CloudflareMailDnsSyncResult {
        created,
        updated,
        details,
    })
}

#[tauri::command]
pub async fn verify_mail_deliverability(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<DeliverabilityReport> {
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let status = inspect_mail_status_inner(&state, app_handle.clone(), &clean_server).await?;
    if !status.installed || status.domain.is_empty() {
        return Err(CommandError::InvalidInput(
            "Install the mail server first to run deliverability verification".into(),
        ));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server, state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let domain = status.domain.clone();
    let mail_host = if status.mail_hostname.is_empty() {
        format!("mail.{}", domain)
    } else {
        status.mail_hostname.clone()
    };
    let ip = status.server_ip.clone();
    let selector = status.dkim_selector.clone();

    let script = format!(
        r#"
DOMAIN="{domain}"
MAIL_HOST="{mail_host}"
IP="{ip}"
SEL="{selector}"

dns_query() {{
  if command -v dig >/dev/null 2>&1; then
    dig +short +time=3 +tries=1 "$1" "$2" 2>/dev/null | tr '\n' ' ' | sed 's/ $//'
  elif command -v host >/dev/null 2>&1; then
    host -W 3 -t "$1" "$2" 2>/dev/null | tr '\n' ' ' | sed 's/ $//'
  else
    python3 -c 'import socket,sys; print(socket.gethostbyname(sys.argv[1]))' "$2" 2>/dev/null || echo ""
  fi
}}

A_REC=$(dns_query A "$MAIL_HOST")
MX_REC=$(dns_query MX "$DOMAIN")
SPF_REC=$(dns_query TXT "$DOMAIN" | grep -oE 'v=spf1[^"]*' | head -n1 || true)
DKIM_REC=$(dns_query TXT "$SEL._domainkey.$DOMAIN" | tr -d '"' | head -c 140 || true)
DMARC_REC=$(dns_query TXT "_dmarc.$DOMAIN" | tr -d '"' | head -c 140 || true)

PTR_REC=""
if [ -n "$IP" ]; then
  if command -v dig >/dev/null 2>&1; then
    PTR_REC=$(dig +short +time=3 +tries=1 -x "$IP" 2>/dev/null | head -n1 | sed 's/\.$//')
  elif command -v host >/dev/null 2>&1; then
    PTR_REC=$(host -W 3 "$IP" 2>/dev/null | awk '{{print $NF}}' | head -n1 | sed 's/\.$//')
  fi
fi

PORT25="0"
if timeout 4 bash -c '</dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null; then
  PORT25="1"
fi

printf "A\t%s\n" "$A_REC"
printf "MX\t%s\n" "$MX_REC"
printf "SPF\t%s\n" "$SPF_REC"
printf "DKIM\t%s\n" "$DKIM_REC"
printf "DMARC\t%s\n" "$DMARC_REC"
printf "PTR\t%s\n" "$PTR_REC"
printf "PORT25\t%s\n" "$PORT25"
"#,
        domain = domain,
        mail_host = mail_host,
        ip = ip,
        selector = selector,
    );

    let out = exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(25)).await?;

    let mut a_rec = String::new();
    let mut mx_rec = String::new();
    let mut spf_rec = String::new();
    let mut dkim_rec = String::new();
    let mut dmarc_rec = String::new();
    let mut ptr_rec = String::new();
    let mut port_25_open = false;

    for line in out.stdout.lines() {
        if let Some((k, v)) = line.split_once('\t') {
            match k {
                "A" => a_rec = v.trim().to_string(),
                "MX" => mx_rec = v.trim().to_string(),
                "SPF" => spf_rec = v.trim().to_string(),
                "DKIM" => dkim_rec = v.trim().to_string(),
                "DMARC" => dmarc_rec = v.trim().to_string(),
                "PTR" => ptr_rec = v.trim().to_string(),
                "PORT25" => port_25_open = v.trim() == "1",
                _ => {}
            }
        }
    }

    let mut checks = Vec::new();
    let mut earned = 0u32;

    // 1. A Record (15 pts)
    let a_ok = !ip.is_empty() && a_rec.contains(&ip);
    if a_ok {
        earned += 15;
    }
    checks.push(DeliverabilityCheck {
        id: "a_record".into(),
        label: format!("A Record ({})", mail_host),
        status: if a_ok { "pass".into() } else { "fail".into() },
        found: if a_rec.is_empty() { "Not found".into() } else { a_rec },
        recommendation: format!("Point {} A record to {} (DNS-Only / grey cloud).", mail_host, ip),
    });

    // 2. MX Record (15 pts)
    let mx_ok = mx_rec.to_ascii_lowercase().contains(&mail_host.to_ascii_lowercase());
    if mx_ok {
        earned += 15;
    }
    checks.push(DeliverabilityCheck {
        id: "mx_record".into(),
        label: format!("MX Record ({})", domain),
        status: if mx_ok { "pass".into() } else { "fail".into() },
        found: if mx_rec.is_empty() { "Not found".into() } else { mx_rec },
        recommendation: format!("Set MX record for {} to {} (Priority 10).", domain, mail_host),
    });

    // 3. SPF Record (15 pts)
    let spf_ok = spf_rec.contains("v=spf1");
    if spf_ok {
        earned += 15;
    }
    checks.push(DeliverabilityCheck {
        id: "spf_record".into(),
        label: "SPF Record (TXT)".into(),
        status: if spf_ok { "pass".into() } else { "fail".into() },
        found: if spf_rec.is_empty() { "Not found".into() } else { spf_rec },
        recommendation: format!("Publish TXT v=spf1 mx a:{} ip4:{} ~all on {}.", mail_host, ip, domain),
    });

    // 4. DKIM Record (15 pts)
    let dkim_ok = dkim_rec.contains("v=DKIM1");
    if dkim_ok {
        earned += 15;
    }
    checks.push(DeliverabilityCheck {
        id: "dkim_record".into(),
        label: format!("DKIM Key ({}._domainkey)", selector),
        status: if dkim_ok { "pass".into() } else { "fail".into() },
        found: if dkim_rec.is_empty() { "Not found".into() } else { dkim_rec },
        recommendation: "Push or copy the generated 2048-bit DKIM TXT record to your DNS.".into(),
    });

    // 5. DMARC Record (10 pts)
    let dmarc_ok = dmarc_rec.contains("v=DMARC1");
    if dmarc_ok {
        earned += 10;
    }
    checks.push(DeliverabilityCheck {
        id: "dmarc_record".into(),
        label: "DMARC Policy (_dmarc)".into(),
        status: if dmarc_ok { "pass".into() } else { "warn".into() },
        found: if dmarc_rec.is_empty() { "Not found".into() } else { dmarc_rec },
        recommendation: format!("Add _dmarc.{} TXT v=DMARC1; p=quarantine; rua=mailto:postmaster@{}.", domain, domain),
    });

    // 6. PTR / Reverse DNS (10 pts)
    let ptr_ok = !ptr_rec.is_empty() && ptr_rec.eq_ignore_ascii_case(&mail_host);
    if ptr_ok {
        earned += 10;
    }
    checks.push(DeliverabilityCheck {
        id: "ptr_record".into(),
        label: format!("Reverse DNS / PTR ({})", ip),
        status: if ptr_ok { "pass".into() } else { "warn".into() },
        found: if ptr_rec.is_empty() { "Not set".into() } else { ptr_rec },
        recommendation: format!("Set Reverse DNS (rDNS) in your VPS provider panel to {}.", mail_host),
    });

    // 7. Outbound Port 25 (10 pts)
    if port_25_open {
        earned += 10;
    }
    checks.push(DeliverabilityCheck {
        id: "port_25".into(),
        label: "Outbound Port 25 (SMTP)".into(),
        status: if port_25_open { "pass".into() } else { "fail".into() },
        found: if port_25_open { "Reachable (gmail-smtp-in:25)".into() } else { "Blocked by VPS provider".into() },
        recommendation: "Request outbound port 25 unblock from your VPS host, or configure an SMTP relay.".into(),
    });

    // 8. Valid TLS Cert (10 pts)
    if status.has_tls_cert {
        earned += 10;
    }
    checks.push(DeliverabilityCheck {
        id: "tls_cert".into(),
        label: "Let's Encrypt TLS Certificate".into(),
        status: if status.has_tls_cert { "pass".into() } else { "warn".into() },
        found: if status.has_tls_cert { status.tls_cert_path } else { "Self-signed fallback".into() },
        recommendation: format!("Point {} A record first, then re-run Setup with Let's Encrypt enabled.", mail_host),
    });

    Ok(DeliverabilityReport {
        score: earned,
        port_25_open,
        checks,
    })
}

fn validate_alias_source(input: &str) -> CommandResult<String> {
    let clean = input.trim().to_ascii_lowercase();
    if let Some(dom) = clean.strip_prefix('@') {
        let valid_dom = validate_domain(dom, "catch-all domain")?;
        return Ok(format!("@{}", valid_dom));
    }
    let (email, _, _) = validate_email(&clean)?;
    Ok(email)
}

#[tauri::command]
pub async fn list_mail_aliases(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<Vec<MailAlias>> {
    if server_id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let sudo = resolve_sudo_context(&state.db, server_id.trim())?;
    let session_arc = state
        .session_manager
        .get_or_connect(server_id.trim().to_string(), state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = r#"
if [ -f /etc/postfix/virtual ]; then
  grep -vE '^\s*(#|$)' /etc/postfix/virtual | awk '{print $1 "\t" $2}'
fi
"#;
    let out = exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(15)).await?;
    let mut aliases = Vec::new();
    for line in out.stdout.lines() {
        if let Some((src, dst)) = line.split_once('\t') {
            let s = src.trim().to_string();
            let d = dst.trim().to_string();
            if !s.is_empty() && !d.is_empty() {
                aliases.push(MailAlias {
                    is_catchall: s.starts_with('@'),
                    source: s,
                    destination: d,
                });
            }
        }
    }
    Ok(aliases)
}

#[tauri::command]
pub async fn upsert_mail_alias(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source: String,
    destination: String,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_source = validate_alias_source(&source)?;
    let (clean_dest, _, _) = validate_email(&destination)?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
SRC="{src}"
DST="{dst}"
touch /etc/postfix/virtual
grep -v "^$SRC " /etc/postfix/virtual > /etc/postfix/virtual.tmp 2>/dev/null || true
echo "$SRC $DST" >> /etc/postfix/virtual.tmp
mv /etc/postfix/virtual.tmp /etc/postfix/virtual
postmap /etc/postfix/virtual
postconf -e "virtual_alias_maps = hash:/etc/postfix/virtual"
systemctl reload postfix 2>/dev/null || systemctl restart postfix
echo "ALIAS_SAVED"
"#,
        src = clean_source,
        dst = clean_dest,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(25)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok(format!("Alias {} -> {} saved", clean_source, clean_dest))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to save alias: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "UPSERT_MAIL_ALIAS".into(),
                target: Some(format!("{} -> {}", clean_source, clean_dest)),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn delete_mail_alias(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    source: String,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_source = validate_alias_source(&source)?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
SRC="{src}"
if [ -f /etc/postfix/virtual ]; then
  grep -v "^$SRC " /etc/postfix/virtual > /etc/postfix/virtual.tmp 2>/dev/null || true
  mv /etc/postfix/virtual.tmp /etc/postfix/virtual
  postmap /etc/postfix/virtual
  systemctl reload postfix 2>/dev/null || true
fi
echo "ALIAS_DELETED"
"#,
        src = clean_source,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(20)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok(format!("Deleted alias {}", clean_source)),
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to delete alias: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "DELETE_MAIL_ALIAS".into(),
                target: Some(clean_source),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn get_mail_logs_and_queue(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
) -> CommandResult<MailLogsAndQueue> {
    if server_id.trim().is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let sudo = resolve_sudo_context(&state.db, server_id.trim())?;
    let session_arc = state
        .session_manager
        .get_or_connect(server_id.trim().to_string(), state.db.clone(), app_handle)
        .await?;
    let mut session = session_arc.lock().await;

    let script = r#"
echo "===QUEUE==="
postqueue -p 2>/dev/null || mailq 2>/dev/null || echo "Queue empty"
echo "===LOGS==="
if [ -f /var/log/mail.log ]; then
  tail -n 80 /var/log/mail.log 2>/dev/null || true
else
  journalctl -u postfix -u dovecot -u opendkim -n 80 --no-pager 2>/dev/null || echo "No mail logs found"
fi
"#;

    let out = exec_privileged_bash(&mut session, &sudo, script, Duration::from_secs(20)).await?;
    let cleaned = redact_secrets(&out.stdout);
    let (queue_part, log_part) = cleaned
        .split_once("===LOGS===")
        .unwrap_or((cleaned.as_str(), ""));
    let queue_output = queue_part.replace("===QUEUE===", "").trim().to_string();

    Ok(MailLogsAndQueue {
        queue_output,
        mail_log: log_part.trim().to_string(),
    })
}

#[tauri::command]
pub async fn flush_mail_queue(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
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

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, "postqueue -f && echo 'FLUSHED'", Duration::from_secs(20)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => Ok("Mail queue flushed â€” Postfix is retrying delivery".into()),
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to flush queue: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "FLUSH_MAIL_QUEUE".into(),
                target: Some("postfix".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}


// ============================================================================
// v1.9.0 Agency Mail Completion: 1-Click SnappyMail Webmail, SMTP Relay
// Fallback (Port 25 Bypass), Multi-Domain DKIM & Fail2ban Mail Shield
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
pub struct ConfigureSmtpRelayOptions {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddMailDomainResult {
    pub domain: String,
    pub dkim_public_record: String,
    pub dns_records: Vec<MailDnsRecord>,
}

#[tauri::command]
pub async fn install_webmail(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    webmail_domain: String,
    issue_ssl: bool,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let clean_host = validate_domain(&webmail_domain, "webmail hostname")?;

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
{apt_helper}
HOST="{host}"
ISSUE_SSL="{ssl}"

apt_update_safe
apt_install_safe nginx php-fpm php-curl php-xml php-mbstring php-zip unzip curl

PHP_SOCK=$(ls /run/php/php*-fpm.sock 2>/dev/null | head -n1 || true)
if [ -z "$PHP_SOCK" ]; then
  PHP_SVC=$(systemctl list-unit-files | awk '/php.*fpm\.service/ {{print $1; exit}}')
  [ -n "$PHP_SVC" ] && systemctl enable --now "$PHP_SVC" >/dev/null 2>&1 || true
  PHP_SOCK=$(ls /run/php/php*-fpm.sock 2>/dev/null | head -n1 || echo "/run/php/php-fpm.sock")
fi

mkdir -p /var/www/snappymail
if [ ! -f /var/www/snappymail/index.php ]; then
  curl -fsSL https://snappymail.eu/repository/latest.tar.gz -o /tmp/snappymail.tar.gz
  tar -xzf /tmp/snappymail.tar.gz -C /var/www/snappymail
  rm -f /tmp/snappymail.tar.gz
fi
chown -R www-data:www-data /var/www/snappymail
find /var/www/snappymail -type d -exec chmod 755 {{}} \;
find /var/www/snappymail -type f -exec chmod 644 {{}} \;

cat <<EOF > "/etc/nginx/sites-available/$HOST"
server {{
    listen 80;
    server_name $HOST;
    root /var/www/snappymail;
    index index.php;

    client_max_body_size 30M;

    location ^~ /data {{
        deny all;
    }}

    location / {{
        try_files \$uri \$uri/ /index.php?\$args;
    }}

    location ~ \.php$ {{
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:$PHP_SOCK;
    }}
}}
EOF

ln -sfn "/etc/nginx/sites-available/$HOST" "/etc/nginx/sites-enabled/$HOST"
nginx -t
systemctl reload nginx

if [ "$ISSUE_SSL" = "1" ] && command -v certbot >/dev/null 2>&1; then
  certbot --nginx -d "$HOST" --non-interactive --agree-tos --register-unsafely-without-email --redirect || true
fi

echo "WEBMAIL_READY:https://$HOST"
"#,
        apt_helper = APT_LOCK_HELPER,
        host = clean_host,
        ssl = if issue_ssl { "1" } else { "0" },
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(240)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 && o.stdout.contains("WEBMAIL_READY:") => {
            Ok(format!("SnappyMail Webmail installed at https://{}", clean_host))
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Webmail installation failed: {}",
            redact_secrets(o.combined().trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "INSTALL_WEBMAIL".into(),
                target: Some(clean_host),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn configure_smtp_relay(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    mut opts: ConfigureSmtpRelayOptions,
) -> CommandResult<String> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        opts.password.zeroize();
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }

    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let mut script = if !opts.enabled {
        opts.password.zeroize();
        r#"
set -euo pipefail
postconf -e "relayhost ="
postconf -e "smtp_sasl_auth_enable = no"
rm -f /etc/postfix/sasl_passwd /etc/postfix/sasl_passwd.db
systemctl reload postfix 2>/dev/null || systemctl restart postfix
echo "RELAY_DISABLED"
"#
        .to_string()
    } else {
        let clean_host = validate_domain(&opts.host, "SMTP relay host")?;
        if opts.port == 0 || opts.username.trim().is_empty() || opts.password.trim().is_empty() {
            opts.password.zeroize();
            return Err(CommandError::InvalidInput(
                "Relay host, port, username, and password are required".into(),
            ));
        }
        let mut cred_line = format!(
            "[{}]:{} {}:{}\n",
            clean_host,
            opts.port,
            opts.username.trim(),
            opts.password.trim()
        );
        opts.password.zeroize();
        let cred_b64 = B64.encode(cred_line.as_bytes());
        cred_line.zeroize();

        format!(
            r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
{apt_helper}
if ! dpkg -s libsasl2-modules >/dev/null 2>&1; then
  apt_update_safe && apt_install_safe libsasl2-modules
fi

printf "%s" "{cred_b64}" | base64 -d > /etc/postfix/sasl_passwd
chmod 600 /etc/postfix/sasl_passwd
postmap /etc/postfix/sasl_passwd
chmod 600 /etc/postfix/sasl_passwd.db

postconf -e "relayhost = [{host}]:{port}"
postconf -e "smtp_sasl_auth_enable = yes"
postconf -e "smtp_sasl_password_maps = hash:/etc/postfix/sasl_passwd"
postconf -e "smtp_sasl_security_options = noanonymous"
postconf -e "smtp_tls_security_level = encrypt"
postconf -e "smtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt"

systemctl reload postfix 2>/dev/null || systemctl restart postfix
echo "RELAY_CONFIGURED"
"#,
            apt_helper = APT_LOCK_HELPER,
            cred_b64 = cred_b64,
            host = clean_host,
            port = opts.port,
        )
    };

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(120)).await
    };
    script.zeroize();

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            if opts.enabled {
                Ok(format!("Configured SMTP relay [{}]:{}", opts.host.trim(), opts.port))
            } else {
                Ok("Disabled SMTP relay — Postfix will deliver directly via port 25".into())
            }
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to configure SMTP relay: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "CONFIGURE_SMTP_RELAY".into(),
                target: Some(if opts.enabled { opts.host } else { "direct".into() }),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn add_mail_domain(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
    new_domain: String,
) -> CommandResult<AddMailDomainResult> {
    let started = Instant::now();
    let clean_server = server_id.trim().to_string();
    if clean_server.is_empty() {
        return Err(CommandError::InvalidInput("Server ID cannot be empty".into()));
    }
    let domain = validate_domain(&new_domain, "domain")?;

    let status = inspect_mail_status_inner(&state, app_handle.clone(), &clean_server).await?;
    let sudo = resolve_sudo_context(&state.db, &clean_server)?;
    let session_arc = state
        .session_manager
        .get_or_connect(clean_server.clone(), state.db.clone(), app_handle)
        .await?;

    let script = format!(
        r#"
set -euo pipefail
DOMAIN="{domain}"

CURR=$(postconf -h virtual_mailbox_domains 2>/dev/null || echo "")
if ! printf "%s" "$CURR" | grep -qw "$DOMAIN"; then
  if [ -z "$CURR" ]; then
    postconf -e "virtual_mailbox_domains = $DOMAIN"
  else
    postconf -e "virtual_mailbox_domains = $CURR, $DOMAIN"
  fi
fi

mkdir -p "/var/mail/vhosts/$DOMAIN"
chown -R vmail:vmail "/var/mail/vhosts/$DOMAIN"

mkdir -p "/etc/opendkim/keys/$DOMAIN"
if [ ! -f "/etc/opendkim/keys/$DOMAIN/mail.private" ]; then
  opendkim-genkey -b 2048 -d "$DOMAIN" -D "/etc/opendkim/keys/$DOMAIN" -s mail -v >/dev/null 2>&1
fi
chown -R opendkim:opendkim "/etc/opendkim/keys/$DOMAIN"
chmod 600 "/etc/opendkim/keys/$DOMAIN/mail.private"

touch /etc/opendkim/KeyTable /etc/opendkim/SigningTable /etc/opendkim/TrustedHosts
grep -q "mail._domainkey.$DOMAIN " /etc/opendkim/KeyTable 2>/dev/null || echo "mail._domainkey.$DOMAIN $DOMAIN:mail:/etc/opendkim/keys/$DOMAIN/mail.private" >> /etc/opendkim/KeyTable
grep -q "*@$DOMAIN " /etc/opendkim/SigningTable 2>/dev/null || echo "*@$DOMAIN mail._domainkey.$DOMAIN" >> /etc/opendkim/SigningTable
grep -qx "$DOMAIN" /etc/opendkim/TrustedHosts 2>/dev/null || echo "$DOMAIN" >> /etc/opendkim/TrustedHosts

systemctl restart opendkim
systemctl reload postfix 2>/dev/null || systemctl restart postfix

DKIM_VAL=$(tr -d '\n\r\t' < "/etc/opendkim/keys/$DOMAIN/mail.txt" | sed -E 's/.*\((.*)\).*/\1/' | sed 's/"//g; s/  */ /g' | sed 's/^ //; s/ $//')
printf "DKIM_VAL\t%s\n" "$DKIM_VAL"
"#,
        domain = domain,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(35)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            let dkim_val = o
                .stdout
                .lines()
                .find_map(|l| l.strip_prefix("DKIM_VAL\t"))
                .unwrap_or("")
                .trim()
                .to_string();
            let dns_records = build_dns_records(
                &domain,
                &status.mail_hostname,
                &status.server_ip,
                "mail",
                &dkim_val,
            );
            Ok(AddMailDomainResult {
                domain: domain.clone(),
                dkim_public_record: dkim_val,
                dns_records,
            })
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to add mail domain: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "ADD_MAIL_DOMAIN".into(),
                target: Some(domain),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}

#[tauri::command]
pub async fn enable_mail_fail2ban(
    state: tauri::State<'_, AppState>,
    app_handle: tauri::AppHandle,
    server_id: String,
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

    let script = format!(
        r#"
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
{apt_helper}
if ! command -v fail2ban-client >/dev/null 2>&1; then
  apt_update_safe
  apt_install_safe fail2ban
fi

mkdir -p /etc/fail2ban/jail.d
cat <<'EOF' > /etc/fail2ban/jail.d/scc-mail.conf
[postfix]
enabled = true
port = smtp,465,submission
maxretry = 5
bantime = 1h
findtime = 10m

[postfix-sasl]
enabled = true
port = smtp,465,submission
maxretry = 5
bantime = 1h
findtime = 10m

[dovecot]
enabled = true
port = pop3,pop3s,imap,imaps,submission,465,sieve
maxretry = 5
bantime = 1h
findtime = 10m
EOF

systemctl enable fail2ban >/dev/null 2>&1 || true
systemctl restart fail2ban
echo "FAIL2BAN_MAIL_ACTIVE"
"#,
        apt_helper = APT_LOCK_HELPER,
    );

    let out = {
        let mut session = session_arc.lock().await;
        exec_privileged_bash(&mut session, &sudo, &script, Duration::from_secs(150)).await
    };

    let res = match out {
        Ok(o) if o.exit_status.unwrap_or(1) == 0 => {
            Ok("Fail2ban mail brute-force shield enabled (Postfix, Postfix-SASL, Dovecot)".into())
        }
        Ok(o) => Err(CommandError::Internal(format!(
            "Failed to enable Fail2ban mail shield: {}",
            redact_secrets(o.stderr.trim())
        ))),
        Err(e) => Err(e),
    };

    if let Ok(conn) = state.db.lock() {
        log_activity(
            &conn,
            ActivityEntry {
                server_id: Some(clean_server),
                action: "ENABLE_MAIL_FAIL2BAN".into(),
                target: Some("postfix/dovecot".into()),
                status: if res.is_ok() { "success".into() } else { "failed".into() },
                detail: res.as_ref().err().map(|e| e.to_string()),
                duration_ms: Some(started.elapsed().as_millis() as i64),
            },
        );
    }

    res
}
