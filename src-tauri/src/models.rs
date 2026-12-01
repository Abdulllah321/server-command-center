use std::fmt;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

fn default_sudo_mode() -> String {
    "auto".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Server {
    pub id: String,
    pub name: String,
    pub hostname: String,
    pub ssh_port: u16,
    pub username: String,
    pub os: Option<String>,
    pub provider: Option<String>,
    pub environment: String, // 'production', 'staging', 'dev'
    pub description: Option<String>,
    pub status: String,
    pub last_checked_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub tags: Option<Vec<String>>,
    #[serde(default = "default_sudo_mode")]
    pub sudo_mode: String,
    #[serde(default)]
    pub has_sudo_password: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ServerTag {
    pub server_id: String,
    pub tag: String,
}

#[derive(Serialize, Deserialize)]
pub struct ServerPayload {
    pub name: String,
    pub hostname: String,
    pub ssh_port: u16,
    pub username: String,
    pub os: Option<String>,
    pub provider: Option<String>,
    pub environment: String,
    pub description: Option<String>,
    pub tags: Vec<String>,
    #[serde(default)]
    pub sudo_mode: Option<String>,
    #[serde(default)]
    pub sudo_password: Option<String>,
}

impl fmt::Debug for ServerPayload {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServerPayload")
            .field("name", &self.name)
            .field("hostname", &self.hostname)
            .field("ssh_port", &self.ssh_port)
            .field("username", &self.username)
            .field("environment", &self.environment)
            .field("sudo_mode", &self.sudo_mode)
            .field("sudo_password", &self.sudo_password.as_ref().map(|_| "***REDACTED***"))
            .finish()
    }
}

impl Drop for ServerPayload {
    fn drop(&mut self) {
        self.sudo_password.zeroize();
    }
}

#[derive(Serialize, Deserialize)]
pub struct ServerUpdatePayload {
    pub name: Option<String>,
    pub hostname: Option<String>,
    pub ssh_port: Option<u16>,
    pub username: Option<String>,
    pub os: Option<String>,
    pub provider: Option<String>,
    pub environment: Option<String>,
    pub description: Option<String>,
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub sudo_mode: Option<String>,
    #[serde(default)]
    pub sudo_password: Option<String>,
    #[serde(default)]
    pub clear_sudo_password: Option<bool>,
}

impl fmt::Debug for ServerUpdatePayload {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServerUpdatePayload")
            .field("name", &self.name)
            .field("hostname", &self.hostname)
            .field("ssh_port", &self.ssh_port)
            .field("username", &self.username)
            .field("environment", &self.environment)
            .field("sudo_mode", &self.sudo_mode)
            .field("sudo_password", &self.sudo_password.as_ref().map(|_| "***REDACTED***"))
            .field("clear_sudo_password", &self.clear_sudo_password)
            .finish()
    }
}

impl Drop for ServerUpdatePayload {
    fn drop(&mut self) {
        self.sudo_password.zeroize();
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CredentialMetadata {
    pub id: String,
    pub server_id: String,
    pub auth_method: String,
    pub key_fingerprint: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct CredentialMetadataExtended {
    pub id: String,
    pub server_id: String,
    pub server_name: String,
    pub auth_method: String,
    pub key_fingerprint: Option<String>,
    pub created_at: String,
}

#[derive(Serialize, Deserialize)]
pub struct CreateCredentialPayload {
    pub server_id: String,
    pub auth_method: String,
    pub secret_payload: String,
    pub key_fingerprint: Option<String>,
    pub master_password: Option<String>,
}

impl std::fmt::Debug for CreateCredentialPayload {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CreateCredentialPayload")
            .field("server_id", &self.server_id)
            .field("auth_method", &self.auth_method)
            .field("secret_payload", &"***REDACTED***")
            .field("key_fingerprint", &self.key_fingerprint)
            .field("master_password", &"***REDACTED***")
            .finish()
    }
}
