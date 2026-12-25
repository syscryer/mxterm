use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::{general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex as TokioMutex;
use tokio::task::AbortHandle;

use crate::app_error::AppError;
use crate::connections::{
    ConnectionAuthKind, ConnectionCredentialMode, ConnectionJumpKind, ConnectionProfile,
    ConnectionProtocol, ConnectionProxyKind, RdpCertificatePolicy, RdpDisplayMode, RdpGatewayMode,
    RdpRenderMode, RdpRunnerKind, RdpSecurityCredentialMode, VncPerformancePreset, VncRenderMode,
    VncRunnerKind, VncScaleMode, VncSecurityCredentialMode,
};
use crate::remote_exec_pool::{RemoteExecRetry, RemoteExecSessionPool};
use crate::remote_files::{
    download_sftp_file, upload_sftp_file, SftpProgressCallback, TransferCancelToken,
};
use crate::ssh_config::{ResolvedSshConfig, RuntimeCredentialInput};
use crate::storage_repository::StorageRepository;
use crate::storage_vault::{SecretStore, VaultState};
use crate::terminal::serial::{
    SerialBackspaceMode, SerialDataBits, SerialFlowControl, SerialParity, SerialStopBits,
};
use crate::terminal::session::{
    ExecOutput, ReusableExecSession, ReusableSftpSession, SshConnectionContext,
};
use crate::terminal::telnet::{TelnetBackspaceMode, TelnetEnterMode};
use crate::webdav_sync::WebDavSyncService;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const MCP_SETTINGS_KEY: &str = "mcp.default";
pub const DEFAULT_REMOTE_HOST: &str = "0.0.0.0";
pub const DEFAULT_REMOTE_PORT: u16 = 8765;
const FINISHED_COMMAND_TASK_TTL_MS: u128 = 30 * 60 * 1000;
const SERVER_MONITOR_TIMEOUT_SECONDS: u64 = 20;
const SERVER_MONITOR_MAX_OUTPUT_BYTES: usize = 128 * 1024;
const REMOTE_LOG_MAX_BYTES: u64 = 2 * 1024 * 1024;
const REMOTE_LOG_TAIL_BYTES: usize = 128 * 1024;
const REMOTE_HEALTH_INTERVAL_SECONDS: u64 = 15;
const REMOTE_HEALTH_FAILURE_THRESHOLD: u32 = 3;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static MCP_EXEC_SESSION_POOL: OnceLock<RemoteExecSessionPool> = OnceLock::new();
static MCP_COMMAND_TASKS: OnceLock<CommandTaskRegistry> = OnceLock::new();

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct McpSettings {
    pub enabled: bool,
    pub expose_connections: bool,
    pub ssh_operations_enabled: bool,
    pub allow_dangerous_commands: bool,
    #[serde(default)]
    pub remote_enabled: bool,
    #[serde(default = "default_remote_host")]
    pub remote_host: String,
    #[serde(default = "default_remote_port")]
    pub remote_port: u16,
    #[serde(default)]
    pub remote_token: Option<String>,
    #[serde(default)]
    pub remote_token_hash: Option<String>,
    #[serde(default)]
    pub remote_token_preview: Option<String>,
    #[serde(default = "default_connection_exposure_mode")]
    pub connection_exposure_mode: McpConnectionExposureMode,
    #[serde(default)]
    pub exposed_connection_ids: Vec<String>,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            expose_connections: false,
            ssh_operations_enabled: false,
            allow_dangerous_commands: false,
            remote_enabled: false,
            remote_host: DEFAULT_REMOTE_HOST.to_string(),
            remote_port: DEFAULT_REMOTE_PORT,
            remote_token: None,
            remote_token_hash: None,
            remote_token_preview: None,
            connection_exposure_mode: McpConnectionExposureMode::All,
            exposed_connection_ids: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct McpSettingsInput {
    pub enabled: bool,
    pub expose_connections: bool,
    pub ssh_operations_enabled: bool,
    pub allow_dangerous_commands: bool,
    #[serde(default)]
    pub remote_enabled: bool,
    #[serde(default = "default_remote_host")]
    pub remote_host: String,
    #[serde(default = "default_remote_port")]
    pub remote_port: u16,
    #[serde(default)]
    pub remote_token: Option<String>,
    #[serde(default = "default_connection_exposure_mode")]
    pub connection_exposure_mode: McpConnectionExposureMode,
    #[serde(default)]
    pub exposed_connection_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpConnectionExposureMode {
    All,
    Custom,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpStatus {
    pub enabled: bool,
    pub expose_connections: bool,
    pub ssh_operations_enabled: bool,
    pub allow_dangerous_commands: bool,
    pub stdio_only: bool,
    pub remote_enabled: bool,
    pub remote_host: String,
    pub remote_port: u16,
    pub tools: Vec<&'static str>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpRemoteServiceStatus {
    pub enabled: bool,
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub sse_url: String,
    pub pid: Option<u32>,
    pub token_saved: bool,
    pub token_preview: Option<String>,
    pub error: Option<String>,
    pub healthy: bool,
    pub started_at: Option<String>,
    pub last_health_at: Option<String>,
    pub restart_count: u32,
    pub consecutive_failures: u32,
    pub log_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpRemoteLogOutput {
    pub content: String,
    pub path: String,
    pub truncated: bool,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpUpdateBlockerStatus {
    pub process_count: u32,
    pub managed_remote_running: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpSettingsOutput {
    pub enabled: bool,
    pub expose_connections: bool,
    pub ssh_operations_enabled: bool,
    pub allow_dangerous_commands: bool,
    pub remote_enabled: bool,
    pub remote_host: String,
    pub remote_port: u16,
    pub remote_token: Option<String>,
    pub remote_token_saved: bool,
    pub remote_token_preview: Option<String>,
    pub generated_remote_token: Option<String>,
    pub remote_status: McpRemoteServiceStatus,
    pub connection_exposure_mode: McpConnectionExposureMode,
    pub exposed_connection_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpLocalNetworkInfo {
    pub primary_ip: Option<String>,
    pub ip_addresses: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpConnectionDto {
    pub id: String,
    pub name: String,
    pub protocol: ConnectionProtocol,
    pub group: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub credential_mode: ConnectionCredentialMode,
    pub auth_kind: Option<ConnectionAuthKind>,
    pub credential_id: Option<String>,
    pub has_inline_secret: bool,
    pub has_saved_credential: bool,
    pub private_key_path_saved: bool,
    pub proxy: McpProxyDto,
    pub jump: McpJumpDto,
    pub rdp: Option<McpRdpDto>,
    pub vnc: Option<McpVncDto>,
    pub telnet: Option<McpTelnetDto>,
    pub serial: Option<McpSerialDto>,
    pub notes: Option<String>,
    pub is_favorite: bool,
    pub last_connected_at: Option<String>,
    pub remote_os_id: Option<String>,
    pub remote_os_name: Option<String>,
    pub remote_os_version: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub redacted: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpProxyDto {
    pub kind: ConnectionProxyKind,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username_saved: bool,
    pub password_saved: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpJumpDto {
    pub kind: ConnectionJumpKind,
    pub jump_connection_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpRdpDto {
    pub domain: Option<String>,
    pub display_mode: RdpDisplayMode,
    pub use_multimon: bool,
    pub dynamic_resize: bool,
    pub render_mode: RdpRenderMode,
    pub preferred_runner: Option<RdpRunnerKind>,
    pub credential_mode: RdpSecurityCredentialMode,
    pub certificate_policy: RdpCertificatePolicy,
    pub gateway_mode: Option<RdpGatewayMode>,
    pub remote_app_enabled: bool,
    pub raw_rdp_settings_saved: bool,
    pub raw_runner_args_saved: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpVncDto {
    pub scale_mode: VncScaleMode,
    pub resize_session: bool,
    pub clip_viewport: bool,
    pub view_only: bool,
    pub clipboard: bool,
    pub shared: bool,
    pub performance_preset: VncPerformancePreset,
    pub quality_level: Option<u8>,
    pub compression_level: Option<u8>,
    pub render_mode: VncRenderMode,
    pub preferred_runner: Option<VncRunnerKind>,
    pub credential_mode: VncSecurityCredentialMode,
    pub raw_runner_args_saved: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpTelnetDto {
    pub enter_mode: TelnetEnterMode,
    pub backspace_mode: TelnetBackspaceMode,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpSerialDto {
    pub port_name: String,
    pub baud_rate: u32,
    pub data_bits: SerialDataBits,
    pub parity: SerialParity,
    pub stop_bits: SerialStopBits,
    pub flow_control: SerialFlowControl,
    pub backspace_mode: SerialBackspaceMode,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpCommandResult {
    pub connection_id: String,
    pub command: String,
    pub exit_status: Option<u32>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub duration_ms: u128,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpTaskRecord {
    pub task_id: String,
    pub connection_id: String,
    pub command: String,
    pub status: String,
    pub created_at_ms: u128,
    pub started_at_ms: Option<u128>,
    pub finished_at_ms: Option<u128>,
    pub result: Option<McpCommandResult>,
    pub error: Option<AppError>,
}

struct McpTaskEntry {
    record: McpTaskRecord,
    abort_handle: Option<AbortHandle>,
    session: Option<Arc<ReusableExecSession>>,
}

#[derive(Clone, Debug, Serialize)]
pub struct McpTransferResult {
    pub connection_id: String,
    pub local_path: String,
    pub remote_path: String,
    pub directory: bool,
    pub ok: bool,
    pub bytes_transferred: u64,
    pub duration_ms: u128,
}

#[derive(Clone, Debug, Serialize)]
pub struct DangerousCommand {
    pub reason: &'static str,
}

pub fn load_settings(repository: &StorageRepository) -> Result<McpSettings, AppError> {
    Ok(repository
        .app_setting_get::<McpSettings>(MCP_SETTINGS_KEY)?
        .unwrap_or_default())
}

pub fn save_settings(
    repository: &StorageRepository,
    input: McpSettingsInput,
    now: &str,
) -> Result<(McpSettings, Option<String>), AppError> {
    let existing = load_settings(repository).unwrap_or_default();
    let remote_host = normalize_remote_host(input.remote_host)?;
    let remote_port = validate_remote_port(input.remote_port)?;
    let (remote_token, remote_token_hash, remote_token_preview, generated_token) =
        next_remote_token_state(&existing, input.remote_enabled, input.remote_token)?;
    let settings = McpSettings {
        enabled: input.enabled,
        expose_connections: input.expose_connections,
        ssh_operations_enabled: input.ssh_operations_enabled,
        allow_dangerous_commands: input.allow_dangerous_commands,
        remote_enabled: input.remote_enabled,
        remote_host,
        remote_port,
        remote_token,
        remote_token_hash,
        remote_token_preview,
        connection_exposure_mode: input.connection_exposure_mode,
        exposed_connection_ids: normalize_connection_ids(input.exposed_connection_ids),
    };
    repository.app_setting_set(MCP_SETTINGS_KEY, &settings, now)?;
    Ok((settings, generated_token))
}

fn default_connection_exposure_mode() -> McpConnectionExposureMode {
    McpConnectionExposureMode::All
}

fn default_remote_host() -> String {
    DEFAULT_REMOTE_HOST.to_string()
}

fn default_remote_port() -> u16 {
    DEFAULT_REMOTE_PORT
}

fn normalize_remote_host(host: String) -> Result<String, AppError> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(
            "mcp_remote_host_missing",
            "请输入远程 MCP 监听地址。",
            "remote_host is empty",
            true,
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_remote_port(port: u16) -> Result<u16, AppError> {
    if port == 0 {
        return Err(AppError::new(
            "mcp_remote_port_invalid",
            "远程 MCP 端口必须在 1 到 65535 之间。",
            "remote_port is 0",
            true,
        ));
    }
    Ok(port)
}

fn next_remote_token_state(
    existing: &McpSettings,
    remote_enabled: bool,
    input_token: Option<String>,
) -> Result<
    (
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    ),
    AppError,
> {
    if let Some(token) = input_token.map(|value| value.trim().to_string()) {
        if token.is_empty() {
            return Err(AppError::new(
                "mcp_remote_token_missing",
                "请输入远程 MCP token。",
                "remote_token is empty",
                true,
            ));
        }
        return Ok((
            Some(token.clone()),
            Some(hash_remote_token(&token)),
            Some(remote_token_preview(&token)),
            None,
        ));
    }

    if !remote_enabled || existing.remote_token_hash.is_some() {
        return Ok((
            existing.remote_token.clone(),
            existing.remote_token_hash.clone(),
            existing.remote_token_preview.clone(),
            None,
        ));
    }
    let token = generate_remote_token()?;
    Ok((
        Some(token.clone()),
        Some(hash_remote_token(&token)),
        Some(remote_token_preview(&token)),
        Some(token),
    ))
}

pub fn generate_remote_token() -> Result<String, AppError> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| {
        AppError::new(
            "mcp_remote_token_generate_failed",
            "远程 MCP token 生成失败。",
            error,
            true,
        )
    })?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

pub fn hash_remote_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
}

fn remote_token_preview(token: &str) -> String {
    let suffix = token
        .chars()
        .rev()
        .take(6)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<String>();
    format!("...{suffix}")
}

pub fn verify_remote_token(token: &str, expected_hash: &str) -> bool {
    let actual = hash_remote_token(token.trim());
    constant_time_eq(actual.as_bytes(), expected_hash.trim().as_bytes())
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right.iter())
        .fold(0_u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

pub fn local_network_info() -> McpLocalNetworkInfo {
    let mut addresses = BTreeSet::new();
    for target in [
        SocketAddr::from((Ipv4Addr::new(8, 8, 8, 8), 80)),
        SocketAddr::from((Ipv4Addr::new(1, 1, 1, 1), 80)),
    ] {
        if let Some(ip) = local_ip_for_target(target) {
            addresses.insert(ip.to_string());
        }
    }
    let ip_addresses = addresses.into_iter().collect::<Vec<_>>();
    McpLocalNetworkInfo {
        primary_ip: ip_addresses.first().cloned(),
        ip_addresses,
    }
}

fn local_ip_for_target(target: SocketAddr) -> Option<IpAddr> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect(target).ok()?;
    let local = socket.local_addr().ok()?.ip();
    is_remote_usable_ip(&local).then_some(local)
}

fn is_remote_usable_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(value) => {
            !value.is_loopback()
                && !value.is_unspecified()
                && !value.is_broadcast()
                && !value.is_link_local()
        }
        IpAddr::V6(value) => !value.is_loopback() && !value.is_unspecified(),
    }
}

fn normalize_connection_ids(ids: Vec<String>) -> Vec<String> {
    ids.into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

pub fn status(settings: &McpSettings) -> McpStatus {
    let mut tools = vec!["get_mxterm_mcp_status"];
    if settings.enabled && settings.expose_connections {
        tools.extend(["list_connections", "search_connections", "get_connection"]);
    }
    if settings.enabled && settings.ssh_operations_enabled {
        tools.extend([
            "test_connection",
            "execute_command",
            "execute_command_async",
            "get_task_status",
            "get_task_output",
            "cancel_task",
            "server_monitor",
            "upload_file",
            "download_file",
            "upload_directory",
            "download_directory",
            "execute_script",
        ]);
    }
    McpStatus {
        enabled: settings.enabled,
        expose_connections: settings.expose_connections,
        ssh_operations_enabled: settings.ssh_operations_enabled,
        allow_dangerous_commands: settings.allow_dangerous_commands,
        stdio_only: true,
        remote_enabled: settings.remote_enabled,
        remote_host: settings.remote_host.clone(),
        remote_port: settings.remote_port,
        tools,
    }
}

pub fn redacted_connection(profile: ConnectionProfile) -> McpConnectionDto {
    let auth_kind = match profile.credential_mode {
        ConnectionCredentialMode::Saved => None,
        ConnectionCredentialMode::Inline => profile.inline_auth_kind.clone(),
        ConnectionCredentialMode::Prompt => profile.prompt_auth_kind.clone(),
    };
    let rdp = profile.rdp.as_ref().map(|rdp| McpRdpDto {
        domain: rdp.domain.clone(),
        display_mode: rdp.display.mode.clone(),
        use_multimon: rdp.display.use_multimon,
        dynamic_resize: rdp.display.dynamic_resize,
        render_mode: rdp.runner.render_mode.clone(),
        preferred_runner: rdp.runner.preferred_runner.clone(),
        credential_mode: rdp.security.credential_mode.clone(),
        certificate_policy: rdp.security.certificate_policy.clone(),
        gateway_mode: rdp.gateway.as_ref().map(|gateway| gateway.mode.clone()),
        remote_app_enabled: rdp.remote_app.enabled,
        raw_rdp_settings_saved: rdp.raw_rdp_settings.is_some(),
        raw_runner_args_saved: rdp.raw_runner_args.is_some(),
    });
    let vnc = profile.vnc.as_ref().map(|vnc| McpVncDto {
        scale_mode: vnc.display.scale_mode.clone(),
        resize_session: vnc.display.resize_session,
        clip_viewport: vnc.display.clip_viewport,
        view_only: vnc.input.view_only,
        clipboard: vnc.input.clipboard,
        shared: vnc.input.shared,
        performance_preset: vnc.performance.preset.clone(),
        quality_level: vnc.performance.quality_level,
        compression_level: vnc.performance.compression_level,
        render_mode: vnc.runner.render_mode.clone(),
        preferred_runner: vnc.runner.preferred_runner.clone(),
        credential_mode: vnc.security.credential_mode.clone(),
        raw_runner_args_saved: vnc.raw_runner_args.is_some(),
    });
    let telnet = profile.telnet.as_ref().map(|telnet| McpTelnetDto {
        enter_mode: telnet.enter_mode,
        backspace_mode: telnet.backspace_mode,
    });
    let serial = profile.serial.as_ref().map(|serial| McpSerialDto {
        port_name: serial.port_name.clone(),
        baud_rate: serial.baud_rate,
        data_bits: serial.data_bits,
        parity: serial.parity,
        stop_bits: serial.stop_bits,
        flow_control: serial.flow_control,
        backspace_mode: serial.backspace_mode,
    });
    McpConnectionDto {
        id: profile.id,
        name: profile.name,
        protocol: profile.protocol,
        group: profile.group,
        host: profile.host,
        port: profile.port,
        username: profile.username,
        credential_mode: profile.credential_mode.clone(),
        auth_kind,
        credential_id: profile.credential_id.clone(),
        has_inline_secret: profile.credential_mode == ConnectionCredentialMode::Inline
            && profile.inline_auth_kind.is_some(),
        has_saved_credential: profile.credential_mode == ConnectionCredentialMode::Saved
            && profile.credential_id.is_some(),
        private_key_path_saved: profile.inline_private_key_path.is_some(),
        proxy: McpProxyDto {
            kind: profile.proxy.kind,
            host: profile.proxy.host,
            port: profile.proxy.port,
            username_saved: profile.proxy.username.is_some(),
            password_saved: profile.proxy.password.is_some(),
        },
        jump: McpJumpDto {
            kind: profile.jump.kind,
            jump_connection_id: profile.jump.jump_connection_id,
        },
        rdp,
        vnc,
        telnet,
        serial,
        notes: profile.notes,
        is_favorite: profile.is_favorite,
        last_connected_at: profile.last_connected_at,
        remote_os_id: profile.remote_os_id,
        remote_os_name: profile.remote_os_name,
        remote_os_version: profile.remote_os_version,
        created_at: profile.created_at,
        updated_at: profile.updated_at,
        redacted: true,
    }
}

pub fn search_matches(connection: &McpConnectionDto, query: &str) -> bool {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    [
        connection.id.as_str(),
        connection.name.as_str(),
        match connection.protocol {
            ConnectionProtocol::Ssh => "ssh",
            ConnectionProtocol::Rdp => "rdp",
            ConnectionProtocol::Vnc => "vnc",
            ConnectionProtocol::Uulan => "uulan",
            ConnectionProtocol::Telnet => "telnet",
            ConnectionProtocol::Serial => "serial",
        },
        connection.host.as_str(),
        connection.username.as_str(),
        connection.group.as_deref().unwrap_or_default(),
        connection.notes.as_deref().unwrap_or_default(),
        connection.remote_os_id.as_deref().unwrap_or_default(),
        connection.remote_os_name.as_deref().unwrap_or_default(),
    ]
    .iter()
    .any(|value| value.to_lowercase().contains(&query))
}

pub fn connection_is_exposed(settings: &McpSettings, connection_id: &str) -> bool {
    match settings.connection_exposure_mode {
        McpConnectionExposureMode::All => true,
        McpConnectionExposureMode::Custom => settings
            .exposed_connection_ids
            .iter()
            .any(|id| id == connection_id),
    }
}

pub fn connection_is_supported(connection: &ConnectionProfile) -> bool {
    connection.protocol == ConnectionProtocol::Ssh
}

pub fn exposed_connections(
    settings: &McpSettings,
    connections: Vec<ConnectionProfile>,
) -> Vec<ConnectionProfile> {
    connections
        .into_iter()
        .filter(connection_is_supported)
        .filter(|connection| connection_is_exposed(settings, &connection.id))
        .collect()
}

pub fn default_app_data_dir() -> Result<PathBuf, AppError> {
    if let Ok(value) = env::var("MXTERM_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    #[cfg(windows)]
    {
        let appdata = env::var_os("APPDATA").ok_or_else(|| {
            AppError::new(
                "mcp_data_dir_missing",
                "无法定位 MXterm 数据目录。",
                "APPDATA missing",
                true,
            )
        })?;
        return Ok(PathBuf::from(appdata).join("com.mxterm.app"));
    }
    #[cfg(target_os = "macos")]
    {
        let home = env::var_os("HOME").ok_or_else(|| {
            AppError::new(
                "mcp_data_dir_missing",
                "无法定位 MXterm 数据目录。",
                "HOME missing",
                true,
            )
        })?;
        return Ok(PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("com.mxterm.app"));
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let base = env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))
            .ok_or_else(|| {
                AppError::new(
                    "mcp_data_dir_missing",
                    "无法定位 MXterm 数据目录。",
                    "HOME missing",
                    true,
                )
            })?;
        Ok(base.join("com.mxterm.app"))
    }
}

pub fn local_secret_store(root: &Path) -> Result<Arc<dyn SecretStore>, AppError> {
    let state = VaultState::default();
    state.unlock_local(root)?;
    state.secret_store()
}

pub fn repository_for_metadata(root: &Path) -> Result<StorageRepository, AppError> {
    StorageRepository::open_root(
        root,
        Arc::new(crate::storage_vault::InMemorySecretStore::default()),
    )
}

pub fn repository_for_ssh(root: &Path) -> Result<StorageRepository, AppError> {
    StorageRepository::open_root(root, local_secret_store(root)?)
}

pub fn ensure_enabled(settings: &McpSettings) -> Result<(), AppError> {
    if settings.enabled {
        Ok(())
    } else {
        Err(AppError::new(
            "mcp_disabled",
            "MXterm MCP 尚未启用。",
            "mcp.enabled=false",
            true,
        ))
    }
}

pub fn ensure_connections_enabled(settings: &McpSettings) -> Result<(), AppError> {
    ensure_enabled(settings)?;
    if settings.expose_connections {
        Ok(())
    } else {
        Err(AppError::new(
            "mcp_connections_disabled",
            "MCP 连接信息暴露尚未启用。",
            "mcp.expose_connections=false",
            true,
        ))
    }
}

pub fn ensure_ssh_enabled(settings: &McpSettings) -> Result<(), AppError> {
    ensure_enabled(settings)?;
    if settings.ssh_operations_enabled {
        Ok(())
    } else {
        Err(AppError::new(
            "mcp_ssh_disabled",
            "MCP SSH 操作尚未启用。",
            "mcp.ssh_operations_enabled=false",
            true,
        ))
    }
}

pub fn ensure_connection_exposed(
    settings: &McpSettings,
    connection_id: &str,
) -> Result<(), AppError> {
    if connection_is_exposed(settings, connection_id.trim()) {
        Ok(())
    } else {
        Err(AppError::new(
            "mcp_connection_not_exposed",
            "该连接未开放给 MCP。",
            format!("connection_id={}", connection_id.trim()),
            true,
        ))
    }
}

pub fn reject_plaintext_credential_args(args: &Value) -> Result<(), AppError> {
    let Some(object) = args.as_object() else {
        return Ok(());
    };
    for forbidden in [
        "host",
        "user",
        "username",
        "password",
        "passphrase",
        "private_key",
        "private_key_content",
    ] {
        if object.contains_key(forbidden) {
            return Err(AppError::new(
                "mcp_plaintext_credentials_rejected",
                "MCP 工具只允许使用 MXterm 已保存的 connection_id。",
                format!("forbidden argument: {forbidden}"),
                true,
            ));
        }
    }
    Ok(())
}

pub fn detect_dangerous_command(command: &str) -> Option<DangerousCommand> {
    let normalized = command.to_lowercase();
    let compact = normalized.split_whitespace().collect::<Vec<_>>().join(" ");
    let checks: [(&str, &str); 13] = [
        ("rm -rf /", "recursive delete from root"),
        ("rm -fr /", "recursive delete from root"),
        ("mkfs", "filesystem format command"),
        ("dd if=/dev/zero", "raw disk overwrite"),
        ("dd if=/dev/random", "raw disk overwrite"),
        ("shutdown", "system shutdown"),
        ("reboot", "system reboot"),
        ("halt", "system halt"),
        (":(){", "fork bomb"),
        ("chmod -r 777 /", "recursive root permission change"),
        ("chown -r", "recursive ownership change"),
        ("> /dev/", "direct device write"),
        ("wipefs", "filesystem signature wipe"),
    ];
    checks
        .iter()
        .find(|(needle, _)| compact.contains(needle))
        .map(|(_, reason)| DangerousCommand { reason })
}

/// MCP deliberately does not apply a default or an upper bound to command
/// execution. The caller (normally the agent/tool runner) owns that policy.
/// `0` is treated as "no MCP timeout" as well, which is convenient for callers
/// that use zero as an explicit unlimited value.
fn command_timeout(seconds: Option<u64>) -> Option<Duration> {
    seconds
        .filter(|seconds| *seconds > 0)
        .map(Duration::from_secs)
}

fn mcp_exec_session_pool() -> &'static RemoteExecSessionPool {
    MCP_EXEC_SESSION_POOL.get_or_init(RemoteExecSessionPool::default)
}

pub async fn execute_command(
    root: &Path,
    connection_id: &str,
    command: &str,
    timeout_seconds: Option<u64>,
    max_output_bytes: Option<usize>,
    confirm_dangerous: bool,
    settings: &McpSettings,
) -> Result<McpCommandResult, AppError> {
    let command = authorize_command(settings, connection_id, command, confirm_dangerous)?;
    let started = now_millis();
    let (config, context) = resolve_ssh(root, connection_id)?;
    let pool = mcp_exec_session_pool();
    let output = match command_timeout(timeout_seconds) {
        Some(timeout) => match tokio::time::timeout(
            timeout,
            pool.exec_with_context(&context, &config, command, RemoteExecRetry::ReconnectOnce),
        )
        .await
        {
            Ok(output) => output?,
            Err(_) => {
                // Evict the shared handle in the background so a half-open dead
                // connection does not remain cached for subsequent requests,
                // while allowing any sibling channels to finish before closing.
                pool.invalidate_connection_detached(&config.connection_id)
                    .await;
                return Err(command_timeout_error(timeout));
            }
        },
        None => {
            pool.exec_with_context(&context, &config, command, RemoteExecRetry::ReconnectOnce)
                .await?
        }
    };
    Ok(finish_command_result(
        root,
        "execute_command",
        config.connection_id,
        command,
        output,
        max_output_bytes,
        started,
    ))
}

fn authorize_command<'a>(
    settings: &McpSettings,
    connection_id: &str,
    command: &'a str,
    confirm_dangerous: bool,
) -> Result<&'a str, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    let command = require_command(command)?;
    if let Some(danger) = detect_dangerous_command(command) {
        if !settings.allow_dangerous_commands || !confirm_dangerous {
            return Err(AppError::new(
                "mcp_dangerous_command_rejected",
                "命令被危险命令策略拦截。",
                danger.reason,
                true,
            ));
        }
    }
    Ok(command)
}

fn command_timeout_error(timeout: Duration) -> AppError {
    AppError::new(
        "mcp_command_timeout",
        "MCP SSH 命令执行超时。",
        format!("timeout_seconds={}", timeout.as_secs()),
        true,
    )
}

fn finish_command_result(
    root: &Path,
    operation: &str,
    connection_id: String,
    command: &str,
    output: ExecOutput,
    max_output_bytes: Option<usize>,
    started: u128,
) -> McpCommandResult {
    let (stdout, stdout_truncated) = bytes_to_limited_string(&output.stdout, max_output_bytes);
    let (stderr, stderr_truncated) = bytes_to_limited_string(&output.stderr, max_output_bytes);
    let result = McpCommandResult {
        connection_id,
        command: command.to_string(),
        exit_status: output.exit_status,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
        duration_ms: now_millis().saturating_sub(started),
    };
    audit(
        root,
        operation,
        &result.connection_id,
        true,
        json!({
            "command": command,
            "exit_status": result.exit_status,
            "duration_ms": result.duration_ms,
        }),
    );
    result
}

type CommandTaskRegistry = Arc<TokioMutex<BTreeMap<String, McpTaskEntry>>>;

fn command_task_registry() -> &'static CommandTaskRegistry {
    MCP_COMMAND_TASKS.get_or_init(|| Arc::new(TokioMutex::new(BTreeMap::new())))
}

fn task_record_summary(record: &McpTaskRecord) -> Value {
    serde_json::to_value(record).unwrap_or_else(|_| {
        json!({
            "task_id": record.task_id,
            "status": record.status,
        })
    })
}

fn is_terminal_task_status(status: &str) -> bool {
    matches!(status, "succeeded" | "failed" | "timed_out" | "cancelled")
}

fn is_expired_command_task(record: &McpTaskRecord, now_ms: u128) -> bool {
    is_terminal_task_status(&record.status)
        && record.finished_at_ms.is_some_and(|finished_at_ms| {
            now_ms.saturating_sub(finished_at_ms) >= FINISHED_COMMAND_TASK_TTL_MS
        })
}

fn prune_expired_command_tasks(tasks: &mut BTreeMap<String, McpTaskEntry>, now_ms: u128) {
    tasks.retain(|_, entry| !is_expired_command_task(&entry.record, now_ms));
}

pub async fn start_command_task(
    root: &Path,
    connection_id: &str,
    command: &str,
    timeout_seconds: Option<u64>,
    max_output_bytes: Option<usize>,
    confirm_dangerous: bool,
    settings: &McpSettings,
) -> Result<Value, AppError> {
    let command = authorize_command(settings, connection_id, command, confirm_dangerous)?;
    let timeout = command_timeout(timeout_seconds);
    let (config, context) = resolve_ssh(root, connection_id)?;
    let task_id = uuid::Uuid::new_v4().to_string();
    let record = McpTaskRecord {
        task_id: task_id.clone(),
        connection_id: config.connection_id.clone(),
        command: command.to_string(),
        status: "queued".to_string(),
        created_at_ms: now_millis(),
        started_at_ms: None,
        finished_at_ms: None,
        result: None,
        error: None,
    };
    let registry = Arc::clone(command_task_registry());
    let mut tasks = registry.lock().await;
    prune_expired_command_tasks(&mut tasks, now_millis());
    tasks.insert(
        task_id.clone(),
        McpTaskEntry {
            record,
            abort_handle: None,
            session: None,
        },
    );
    let worker = tokio::spawn(run_command_task(
        Arc::clone(&registry),
        task_id.clone(),
        root.to_path_buf(),
        config,
        context,
        command.to_string(),
        timeout,
        max_output_bytes,
    ));
    if let Some(entry) = tasks.get_mut(&task_id) {
        entry.abort_handle = Some(worker.abort_handle());
    }
    drop(tasks);
    Ok(json!({
        "task_id": task_id,
        "status": "queued",
        "timeout_seconds": timeout.map(|value| value.as_secs()),
    }))
}

#[allow(clippy::too_many_arguments)]
async fn run_command_task(
    registry: CommandTaskRegistry,
    task_id: String,
    root: PathBuf,
    config: ResolvedSshConfig,
    context: SshConnectionContext,
    command: String,
    timeout: Option<Duration>,
    max_output_bytes: Option<usize>,
) {
    if !mark_command_task_running(&registry, &task_id).await {
        return;
    }
    let started = now_millis();
    let execution = async {
        let session =
            Arc::new(ReusableExecSession::connect_resolved_with_context(&context, &config).await?);
        if !attach_command_task_session(&registry, &task_id, &session).await {
            session.close().await;
            return Err(AppError::new(
                "mcp_task_cancelled",
                "MCP 异步任务已取消。",
                format!("task_id={task_id}"),
                true,
            ));
        }
        session.exec(&command).await
    };
    let output = match timeout {
        Some(timeout) => match tokio::time::timeout(timeout, execution).await {
            Ok(output) => output,
            Err(_) => Err(command_timeout_error(timeout)),
        },
        None => execution.await,
    };
    let session = registry
        .lock()
        .await
        .get_mut(&task_id)
        .and_then(|entry| entry.session.take());
    if let Some(session) = session {
        session.close().await;
    }
    let result = match output {
        Ok(output) => Ok(finish_command_result(
            &root,
            "execute_command_async",
            config.connection_id.clone(),
            &command,
            output,
            max_output_bytes,
            started,
        )),
        Err(error) => Err(error),
    };
    finish_command_task(&registry, &task_id, result).await;
}

async fn mark_command_task_running(registry: &CommandTaskRegistry, task_id: &str) -> bool {
    let mut tasks = registry.lock().await;
    let Some(entry) = tasks.get_mut(task_id) else {
        return false;
    };
    if entry.record.status != "queued" {
        return false;
    }
    entry.record.status = "running".to_string();
    entry.record.started_at_ms = Some(now_millis());
    true
}

async fn attach_command_task_session(
    registry: &CommandTaskRegistry,
    task_id: &str,
    session: &Arc<ReusableExecSession>,
) -> bool {
    let mut tasks = registry.lock().await;
    match tasks.get_mut(task_id) {
        Some(entry) if entry.record.status == "running" => {
            entry.session = Some(Arc::clone(session));
            true
        }
        _ => false,
    }
}

async fn finish_command_task(
    registry: &CommandTaskRegistry,
    task_id: &str,
    result: Result<McpCommandResult, AppError>,
) {
    let mut tasks = registry.lock().await;
    let Some(entry) = tasks.get_mut(task_id) else {
        return;
    };
    entry.abort_handle = None;
    if entry.record.status != "running" {
        return;
    }
    entry.record.finished_at_ms = Some(now_millis());
    match result {
        Ok(result) => {
            entry.record.status = "succeeded".to_string();
            entry.record.result = Some(result);
        }
        Err(error) => {
            entry.record.status = if error.code == "mcp_command_timeout" {
                "timed_out".to_string()
            } else {
                "failed".to_string()
            };
            entry.record.error = Some(error);
        }
    }
}

pub async fn get_command_task(task_id: &str) -> Result<Value, AppError> {
    let mut tasks = command_task_registry().lock().await;
    prune_expired_command_tasks(&mut tasks, now_millis());
    tasks
        .get(task_id.trim())
        .map(|entry| task_record_summary(&entry.record))
        .ok_or_else(|| {
            AppError::new(
                "mcp_task_not_found",
                "MCP 任务不存在或已过期。",
                format!("task_id={task_id}"),
                true,
            )
        })
}

pub async fn get_command_task_output(task_id: &str) -> Result<Value, AppError> {
    let task = get_command_task(task_id).await?;
    Ok(json!({
        "task_id": task.get("task_id").cloned().unwrap_or(Value::Null),
        "status": task.get("status").cloned().unwrap_or(Value::Null),
        "result": task.get("result").cloned().unwrap_or(Value::Null),
        "error": task.get("error").cloned().unwrap_or(Value::Null),
    }))
}

pub async fn cancel_command_task(task_id: &str) -> Result<Value, AppError> {
    let mut tasks = command_task_registry().lock().await;
    let entry = tasks.get_mut(task_id.trim()).ok_or_else(|| {
        AppError::new(
            "mcp_task_not_found",
            "MCP 任务不存在或已过期。",
            format!("task_id={task_id}"),
            true,
        )
    })?;
    if is_terminal_task_status(&entry.record.status) {
        return Ok(task_record_summary(&entry.record));
    }
    let abort_handle = entry.abort_handle.take();
    let session = entry.session.take();
    entry.record.status = "cancelled".to_string();
    entry.record.finished_at_ms = Some(now_millis());
    let summary = task_record_summary(&entry.record);
    drop(tasks);
    if let Some(abort_handle) = abort_handle {
        abort_handle.abort();
    }
    // Closing the task-owned SSH session gives a running remote command a chance
    // to receive the disconnect instead of leaving it detached on the host.
    if let Some(session) = session {
        tokio::spawn(async move {
            session.close().await;
        });
    }
    Ok(summary)
}

pub async fn test_connection(
    root: &Path,
    connection_id: &str,
    settings: &McpSettings,
) -> Result<Value, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    let (config, context) = resolve_ssh(root, connection_id)?;
    mcp_exec_session_pool()
        .warm_with_context(&context, &config)
        .await?;
    audit(
        root,
        "test_connection",
        &config.connection_id,
        true,
        json!({}),
    );
    Ok(json!({ "ok": true, "connection_id": config.connection_id }))
}

pub async fn server_monitor(
    root: &Path,
    connection_id: &str,
    settings: &McpSettings,
) -> Result<McpCommandResult, AppError> {
    let command = "printf 'HOSTNAME\\0'; hostname 2>/dev/null; printf '\\nUPTIME\\0'; uptime 2>/dev/null; printf '\\nMEMORY\\0'; free -h 2>/dev/null; printf '\\nDISK\\0'; df -h 2>/dev/null | head -20";
    execute_command(
        root,
        connection_id,
        command,
        Some(SERVER_MONITOR_TIMEOUT_SECONDS),
        Some(SERVER_MONITOR_MAX_OUTPUT_BYTES),
        false,
        settings,
    )
    .await
}

pub async fn upload_file(
    root: &Path,
    connection_id: &str,
    local_path: &Path,
    remote_path: &str,
    settings: &McpSettings,
) -> Result<McpTransferResult, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    validate_local_read_path(local_path, false)?;
    let remote_path = require_remote_path(remote_path)?;
    let started = now_millis();
    let (config, context) = resolve_ssh(root, connection_id)?;
    let session = ReusableSftpSession::connect_resolved_with_context(&context, &config).await?;
    let bytes_transferred = upload_file_inner(session.sftp(), local_path, remote_path).await?;
    session.close().await;
    let duration_ms = now_millis().saturating_sub(started);
    audit(
        root,
        "upload_file",
        &config.connection_id,
        true,
        json!({ "remote_path": remote_path, "bytes_transferred": bytes_transferred, "duration_ms": duration_ms }),
    );
    Ok(McpTransferResult {
        connection_id: config.connection_id,
        local_path: local_path.to_string_lossy().to_string(),
        remote_path: remote_path.to_string(),
        directory: false,
        ok: true,
        bytes_transferred,
        duration_ms,
    })
}

pub async fn download_file(
    root: &Path,
    connection_id: &str,
    remote_path: &str,
    local_path: &Path,
    settings: &McpSettings,
) -> Result<McpTransferResult, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    validate_local_write_path(local_path)?;
    let remote_path = require_remote_path(remote_path)?;
    let started = now_millis();
    let (config, context) = resolve_ssh(root, connection_id)?;
    let session = ReusableSftpSession::connect_resolved_with_context(&context, &config).await?;
    let bytes_transferred = download_file_inner(session.sftp(), remote_path, local_path).await?;
    session.close().await;
    let duration_ms = now_millis().saturating_sub(started);
    audit(
        root,
        "download_file",
        &config.connection_id,
        true,
        json!({ "remote_path": remote_path, "bytes_transferred": bytes_transferred, "duration_ms": duration_ms }),
    );
    Ok(McpTransferResult {
        connection_id: config.connection_id,
        local_path: local_path.to_string_lossy().to_string(),
        remote_path: remote_path.to_string(),
        directory: false,
        ok: true,
        bytes_transferred,
        duration_ms,
    })
}

pub async fn upload_directory(
    root: &Path,
    connection_id: &str,
    local_path: &Path,
    remote_path: &str,
    settings: &McpSettings,
) -> Result<McpTransferResult, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    validate_local_read_path(local_path, true)?;
    let remote_path = require_remote_path(remote_path)?;
    let started = now_millis();
    let (config, context) = resolve_ssh(root, connection_id)?;
    let session = ReusableSftpSession::connect_resolved_with_context(&context, &config).await?;
    let bytes_transferred = upload_directory_inner(session.sftp(), local_path, remote_path).await?;
    session.close().await;
    let duration_ms = now_millis().saturating_sub(started);
    audit(
        root,
        "upload_directory",
        &config.connection_id,
        true,
        json!({ "remote_path": remote_path, "bytes_transferred": bytes_transferred, "duration_ms": duration_ms }),
    );
    Ok(McpTransferResult {
        connection_id: config.connection_id,
        local_path: local_path.to_string_lossy().to_string(),
        remote_path: remote_path.to_string(),
        directory: true,
        ok: true,
        bytes_transferred,
        duration_ms,
    })
}

pub async fn download_directory(
    root: &Path,
    connection_id: &str,
    remote_path: &str,
    local_path: &Path,
    settings: &McpSettings,
) -> Result<McpTransferResult, AppError> {
    ensure_ssh_enabled(settings)?;
    ensure_connection_exposed(settings, connection_id)?;
    validate_local_directory_target(local_path)?;
    let remote_path = require_remote_path(remote_path)?;
    let started = now_millis();
    let (config, context) = resolve_ssh(root, connection_id)?;
    let session = ReusableSftpSession::connect_resolved_with_context(&context, &config).await?;
    let bytes_transferred =
        download_directory_inner(session.sftp(), remote_path, local_path).await?;
    session.close().await;
    let duration_ms = now_millis().saturating_sub(started);
    audit(
        root,
        "download_directory",
        &config.connection_id,
        true,
        json!({ "remote_path": remote_path, "bytes_transferred": bytes_transferred, "duration_ms": duration_ms }),
    );
    Ok(McpTransferResult {
        connection_id: config.connection_id,
        local_path: local_path.to_string_lossy().to_string(),
        remote_path: remote_path.to_string(),
        directory: true,
        ok: true,
        bytes_transferred,
        duration_ms,
    })
}

pub async fn execute_script(
    root: &Path,
    connection_id: &str,
    script_path: &Path,
    interpreter: Option<&str>,
    args: Option<&str>,
    timeout_seconds: Option<u64>,
    max_output_bytes: Option<usize>,
    settings: &McpSettings,
) -> Result<McpCommandResult, AppError> {
    validate_local_read_path(script_path, false)?;
    let name = script_path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("script.sh")
        .replace(['/', '\\', ' ', '\'', '"'], "_");
    let remote_path = format!("/tmp/mxterm-mcp-{}-{name}", now_millis());
    upload_file(root, connection_id, script_path, &remote_path, settings).await?;
    let interpreter = interpreter.unwrap_or("sh").trim();
    let args = args.unwrap_or("").trim();
    let command = format!(
        "chmod +x {} && {} {} {} ; status=$?; rm -f {}; exit $status",
        shell_quote(&remote_path),
        shell_quote(interpreter),
        shell_quote(&remote_path),
        args,
        shell_quote(&remote_path)
    );
    execute_command(
        root,
        connection_id,
        &command,
        timeout_seconds,
        max_output_bytes,
        true,
        settings,
    )
    .await
}

fn resolve_ssh(
    root: &Path,
    connection_id: &str,
) -> Result<(ResolvedSshConfig, SshConnectionContext), AppError> {
    let store = local_secret_store(root)?;
    let repo = StorageRepository::open_root(root, Arc::clone(&store))?;
    let config =
        repo.resolve_saved_connection(connection_id.trim(), None::<RuntimeCredentialInput>)?;
    Ok((
        config,
        SshConnectionContext::from_parts(root.to_path_buf(), store),
    ))
}

fn require_command(command: &str) -> Result<&str, AppError> {
    let command = command.trim();
    if command.is_empty() {
        Err(AppError::new(
            "mcp_command_missing",
            "请输入要执行的命令。",
            "command is empty",
            true,
        ))
    } else {
        Ok(command)
    }
}

fn require_remote_path(path: &str) -> Result<&str, AppError> {
    let path = path.trim();
    if path.is_empty() || path == "/" {
        Err(AppError::new(
            "mcp_remote_path_invalid",
            "远程路径不能为空或根目录。",
            path,
            true,
        ))
    } else {
        Ok(path)
    }
}

fn validate_local_read_path(path: &Path, directory: bool) -> Result<(), AppError> {
    let meta = fs::metadata(path).map_err(|error| {
        AppError::new("mcp_local_path_missing", "本地路径不存在。", error, true)
    })?;
    if directory && !meta.is_dir() {
        return Err(AppError::new(
            "mcp_local_path_invalid",
            "本地路径不是目录。",
            path.display(),
            true,
        ));
    }
    if !directory && !meta.is_file() {
        return Err(AppError::new(
            "mcp_local_path_invalid",
            "本地路径不是文件。",
            path.display(),
            true,
        ));
    }
    Ok(())
}

fn validate_local_write_path(path: &Path) -> Result<(), AppError> {
    if path.as_os_str().is_empty() {
        return Err(AppError::new(
            "mcp_local_path_invalid",
            "本地路径不能为空。",
            "empty path",
            true,
        ));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            AppError::new(
                "mcp_local_path_create_failed",
                "本地父目录创建失败。",
                error,
                true,
            )
        })?;
    }
    Ok(())
}

fn validate_local_directory_target(path: &Path) -> Result<(), AppError> {
    if path.as_os_str().is_empty() {
        return Err(AppError::new(
            "mcp_local_path_invalid",
            "本地目录不能为空。",
            "empty path",
            true,
        ));
    }
    fs::create_dir_all(path).map_err(|error| {
        AppError::new(
            "mcp_local_path_create_failed",
            "本地目录创建失败。",
            error,
            true,
        )
    })
}

async fn upload_file_inner(
    sftp: &russh_sftp::client::SftpSession,
    local_path: &Path,
    remote_path: &str,
) -> Result<u64, AppError> {
    let total_bytes = tokio::fs::metadata(local_path)
        .await
        .map_err(|error| {
            AppError::new(
                "mcp_upload_local_open_failed",
                "本地文件打开失败。",
                error,
                true,
            )
        })?
        .len();
    let progress: SftpProgressCallback = Arc::new(|_, _| {});
    upload_sftp_file(
        sftp,
        local_path,
        remote_path,
        total_bytes,
        0,
        progress,
        &TransferCancelToken::default(),
    )
    .await?;
    Ok(total_bytes)
}

async fn download_file_inner(
    sftp: &russh_sftp::client::SftpSession,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, AppError> {
    let total_bytes = sftp
        .metadata(remote_path.to_string())
        .await
        .map_err(|error| {
            AppError::new(
                "mcp_download_remote_open_failed",
                "远程文件打开失败。",
                error,
                true,
            )
        })?
        .len();
    let progress: SftpProgressCallback = Arc::new(|_, _| {});
    download_sftp_file(
        sftp,
        remote_path,
        local_path,
        total_bytes,
        0,
        progress,
        &TransferCancelToken::default(),
    )
    .await?;
    Ok(total_bytes)
}

async fn upload_directory_inner(
    sftp: &russh_sftp::client::SftpSession,
    local_path: &Path,
    remote_path: &str,
) -> Result<u64, AppError> {
    let mut stack = vec![(local_path.to_path_buf(), remote_path.to_string())];
    let mut bytes_transferred = 0_u64;
    while let Some((local_dir, remote_dir)) = stack.pop() {
        let _ = sftp.create_dir(remote_dir.clone()).await;
        for entry in fs::read_dir(&local_dir).map_err(|error| {
            AppError::new(
                "mcp_upload_directory_read_failed",
                "本地目录读取失败。",
                error,
                true,
            )
        })? {
            let entry = entry.map_err(|error| {
                AppError::new(
                    "mcp_upload_directory_read_failed",
                    "本地目录读取失败。",
                    error,
                    true,
                )
            })?;
            let local_child = entry.path();
            let remote_child = format!(
                "{}/{}",
                remote_dir.trim_end_matches('/'),
                entry.file_name().to_string_lossy()
            );
            if entry
                .file_type()
                .map_err(|error| {
                    AppError::new(
                        "mcp_upload_directory_read_failed",
                        "本地目录读取失败。",
                        error,
                        true,
                    )
                })?
                .is_dir()
            {
                stack.push((local_child, remote_child));
            } else {
                bytes_transferred += upload_file_inner(sftp, &local_child, &remote_child).await?;
            }
        }
    }
    Ok(bytes_transferred)
}

async fn download_directory_inner(
    sftp: &russh_sftp::client::SftpSession,
    remote_path: &str,
    local_path: &Path,
) -> Result<u64, AppError> {
    let mut stack = vec![(remote_path.to_string(), local_path.to_path_buf())];
    let mut bytes_transferred = 0_u64;
    while let Some((remote_dir, local_dir)) = stack.pop() {
        tokio::fs::create_dir_all(&local_dir)
            .await
            .map_err(|error| {
                AppError::new(
                    "mcp_download_directory_create_failed",
                    "本地目录创建失败。",
                    error,
                    true,
                )
            })?;
        let entries = sftp.read_dir(remote_dir.clone()).await.map_err(|error| {
            AppError::new(
                "mcp_download_directory_read_failed",
                "远程目录读取失败。",
                error,
                true,
            )
        })?;
        for entry in entries {
            let name = entry.file_name();
            let remote_child = format!("{}/{}", remote_dir.trim_end_matches('/'), name);
            let local_child = local_dir.join(name);
            if entry.file_type().is_dir() {
                stack.push((remote_child, local_child));
            } else {
                bytes_transferred += download_file_inner(sftp, &remote_child, &local_child).await?;
            }
        }
    }
    Ok(bytes_transferred)
}

fn bytes_to_limited_string(bytes: &[u8], limit: Option<usize>) -> (String, bool) {
    let Some(limit) = limit.filter(|limit| *limit > 0) else {
        return (String::from_utf8_lossy(bytes).to_string(), false);
    };
    let truncated = bytes.len() > limit;
    let slice = if truncated { &bytes[..limit] } else { bytes };
    (String::from_utf8_lossy(slice).to_string(), truncated)
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub fn now_timestamp() -> Result<String, AppError> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| AppError::new("mcp_clock_invalid", "系统时间异常。", error, false))?
        .as_secs()
        .to_string())
}

pub fn sidecar_executable_path() -> Result<PathBuf, AppError> {
    let current_exe = env::current_exe().map_err(|error| {
        AppError::new(
            "mcp_executable_path_failed",
            "无法定位 MXterm MCP 可执行文件路径。",
            error,
            true,
        )
    })?;
    let parent = current_exe.parent().ok_or_else(|| {
        AppError::new(
            "mcp_executable_path_failed",
            "无法定位 MXterm MCP 可执行文件路径。",
            current_exe.display(),
            true,
        )
    })?;
    Ok(parent.join(sidecar_executable_name()))
}

fn sidecar_executable_name() -> &'static str {
    if cfg!(windows) {
        "mxterm-mcp.exe"
    } else {
        "mxterm-mcp"
    }
}

#[cfg(windows)]
fn running_mcp_process_count() -> Result<u32, AppError> {
    let mut command = Command::new("tasklist");
    command
        .args(["/FI", "IMAGENAME eq mxterm-mcp.exe", "/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW);
    let output = command.output().map_err(|error| {
        AppError::new(
            "mcp_update_process_check_failed",
            "MCP 进程检查失败。",
            error,
            true,
        )
    })?;
    if !output.status.success() {
        return Err(AppError::new(
            "mcp_update_process_check_failed",
            "MCP 进程检查失败。",
            String::from_utf8_lossy(&output.stderr),
            true,
        ));
    }
    let output = String::from_utf8_lossy(&output.stdout);
    Ok(parse_tasklist_mcp_process_count(&output))
}

#[cfg(windows)]
fn parse_tasklist_mcp_process_count(output: &str) -> u32 {
    output
        .lines()
        .filter(|line| {
            line.trim_start()
                .to_ascii_lowercase()
                .starts_with("\"mxterm-mcp.exe\",")
        })
        .count() as u32
}

#[cfg(not(windows))]
fn running_mcp_process_count() -> Result<u32, AppError> {
    Ok(0)
}

#[cfg(windows)]
fn terminate_external_mcp_processes() -> Result<(), AppError> {
    if running_mcp_process_count()? == 0 {
        return Ok(());
    }
    let mut command = Command::new("taskkill");
    command
        .args(["/IM", "mxterm-mcp.exe", "/F", "/T"])
        .creation_flags(CREATE_NO_WINDOW);
    let output = command.output().map_err(|error| {
        AppError::new(
            "mcp_update_process_stop_failed",
            "无法关闭阻止更新的 MCP 进程。",
            error,
            true,
        )
    })?;
    if output.status.success() || running_mcp_process_count()? == 0 {
        return Ok(());
    }
    Err(AppError::new(
        "mcp_update_process_stop_failed",
        "无法关闭阻止更新的 MCP 进程。",
        String::from_utf8_lossy(&output.stderr),
        true,
    ))
}

#[cfg(not(windows))]
fn terminate_external_mcp_processes() -> Result<(), AppError> {
    Ok(())
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

fn audit(root: &Path, operation: &str, connection_id: &str, success: bool, detail: Value) {
    let dir = root.join("logs");
    let _ = fs::create_dir_all(&dir);
    let line = json!({
        "timestamp_ms": now_millis(),
        "operation": operation,
        "connection_id": connection_id,
        "success": success,
        "detail": detail,
    })
    .to_string();
    let path = dir.join("mcp_audit.log");
    let _ = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .and_then(|mut file| {
            use std::io::Write as _;
            writeln!(file, "{line}")
        });
}

pub fn connection_summary(
    repository: &StorageRepository,
    settings: &McpSettings,
) -> Result<Value, AppError> {
    let now = now_timestamp()?;
    let webdav = WebDavSyncService::load_settings(repository, &now).ok();
    let exposed_connection_count =
        exposed_connections(settings, repository.connection_list()?).len();
    Ok(json!({
        "connections": exposed_connection_count,
        "webdav": webdav.map(|settings| json!({
            "enabled": settings.enabled,
            "base_url_saved": !settings.base_url.trim().is_empty(),
            "username_saved": settings.username.is_some(),
            "password_saved": settings.password_saved,
        })),
    }))
}

#[derive(Default)]
pub struct McpRemoteServiceManager {
    state: Mutex<McpRemoteServiceRuntime>,
}

#[derive(Default)]
struct McpRemoteServiceRuntime {
    child: Option<Child>,
    signature: Option<String>,
    last_error: Option<String>,
    started_at: Option<String>,
    last_health_at: Option<String>,
    restart_count: u32,
    consecutive_failures: u32,
    healthy: bool,
    supervisor_started: bool,
    log_path: Option<String>,
    update_preparing: bool,
}

impl McpRemoteServiceManager {
    pub fn reconcile(&self, app: &AppHandle, settings: &McpSettings) -> McpRemoteServiceStatus {
        let mut runtime = self.lock_runtime();
        refresh_remote_child(settings, &mut runtime);
        if !settings.remote_enabled {
            stop_remote_child(&mut runtime);
            runtime.last_error = None;
            return remote_service_status(settings, &runtime);
        }

        let Some(token_hash) = settings.remote_token_hash.as_deref() else {
            stop_remote_child(&mut runtime);
            runtime.last_error = Some("远程 MCP token 尚未生成。".to_string());
            return remote_service_status(settings, &runtime);
        };
        let signature = remote_service_signature(app, settings, token_hash);
        if runtime.child.is_some() && runtime.signature.as_deref() == Some(signature.as_str()) {
            return remote_service_status(settings, &runtime);
        }

        stop_remote_child(&mut runtime);
        match spawn_remote_child(app, settings, token_hash) {
            Ok(child) => {
                runtime.child = Some(child);
                runtime.signature = Some(signature);
                runtime.last_error = None;
                runtime.started_at = now_timestamp().ok();
                runtime.consecutive_failures = 0;
                runtime.healthy = true;
                runtime.log_path = remote_log_path(&app_data_dir(app).unwrap_or_default())
                    .to_str()
                    .map(str::to_string);
                append_remote_log(app, "INFO", "remote MCP service started");
            }
            Err(error) => {
                append_remote_log(
                    app,
                    "ERROR",
                    &format!("remote MCP service start failed: {}", error.message),
                );
                runtime.last_error = Some(error.message);
            }
        }
        remote_service_status(settings, &runtime)
    }

    pub fn status(&self, settings: &McpSettings) -> McpRemoteServiceStatus {
        let mut runtime = self.lock_runtime();
        refresh_remote_child(settings, &mut runtime);
        remote_service_status(settings, &runtime)
    }

    pub fn stop(&self, settings: &McpSettings) -> McpRemoteServiceStatus {
        let mut runtime = self.lock_runtime();
        stop_remote_child(&mut runtime);
        runtime.last_error = None;
        remote_service_status(settings, &runtime)
    }

    pub fn restart(&self, app: &AppHandle, settings: &McpSettings) -> McpRemoteServiceStatus {
        {
            let mut runtime = self.lock_runtime();
            stop_remote_child(&mut runtime);
            runtime.last_error = None;
        }
        self.reconcile(app, settings)
    }

    fn mark_health(&self, healthy: bool, error: Option<String>) -> bool {
        let mut runtime = self.lock_runtime();
        runtime.last_health_at = now_timestamp().ok();
        runtime.healthy = healthy;
        if healthy {
            runtime.consecutive_failures = 0;
            return false;
        }
        runtime.consecutive_failures = runtime.consecutive_failures.saturating_add(1);
        runtime.last_error = error;
        runtime.consecutive_failures >= REMOTE_HEALTH_FAILURE_THRESHOLD
    }

    fn mark_automatic_restart(&self) {
        let mut runtime = self.lock_runtime();
        runtime.restart_count = runtime.restart_count.saturating_add(1);
        runtime.consecutive_failures = 0;
    }

    fn start_supervisor_once(&self) -> bool {
        let mut runtime = self.lock_runtime();
        if runtime.supervisor_started {
            return false;
        }
        runtime.supervisor_started = true;
        true
    }

    fn is_update_preparing(&self) -> bool {
        self.lock_runtime().update_preparing
    }

    fn prepare_for_update(&self) {
        let mut runtime = self.lock_runtime();
        runtime.update_preparing = true;
        stop_remote_child(&mut runtime);
        runtime.healthy = false;
        runtime.last_error = None;
    }

    fn resume_after_update_failure(&self) {
        self.lock_runtime().update_preparing = false;
    }

    fn lock_runtime(&self) -> std::sync::MutexGuard<'_, McpRemoteServiceRuntime> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Drop for McpRemoteServiceManager {
    fn drop(&mut self) {
        if let Ok(runtime) = self.state.get_mut() {
            stop_remote_child(runtime);
        }
    }
}

fn remote_service_signature(app: &AppHandle, settings: &McpSettings, token_hash: &str) -> String {
    let data_dir = app_data_dir(app)
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default();
    format!(
        "{}:{}:{}:{}",
        settings.remote_host, settings.remote_port, token_hash, data_dir
    )
}

fn spawn_remote_child(
    app: &AppHandle,
    settings: &McpSettings,
    token_hash: &str,
) -> Result<Child, AppError> {
    let executable = sidecar_executable_path()?;
    let data_dir = app_data_dir(app)?;
    let log_file = open_remote_log_file(&data_dir, true)?;
    let log_error = log_file.try_clone().map_err(|error| {
        AppError::new(
            "mcp_remote_log_open_failed",
            "远程 MCP 日志文件打开失败。",
            error,
            true,
        )
    })?;
    let mut command = Command::new(&executable);
    command
        .arg("serve")
        .arg("--host")
        .arg(&settings.remote_host)
        .arg("--port")
        .arg(settings.remote_port.to_string())
        .arg("--token-sha256")
        .arg(token_hash)
        .arg("--data-dir")
        .arg(data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_error));
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command.spawn().map_err(|error| {
        AppError::new(
            "mcp_remote_service_start_failed",
            "远程 MCP 服务启动失败。",
            format!("{}: {error}", executable.display()),
            true,
        )
    })
}

fn refresh_remote_child(settings: &McpSettings, runtime: &mut McpRemoteServiceRuntime) {
    let Some(child) = runtime.child.as_mut() else {
        return;
    };
    match child.try_wait() {
        Ok(Some(status)) => {
            runtime.child = None;
            runtime.signature = None;
            if settings.remote_enabled {
                runtime.last_error = Some(format!("远程 MCP 服务已退出：{status}"));
                runtime.healthy = false;
            }
        }
        Ok(None) => {}
        Err(error) => {
            runtime.child = None;
            runtime.signature = None;
            runtime.last_error = Some(format!("远程 MCP 服务状态读取失败：{error}"));
            runtime.healthy = false;
        }
    }
}

fn stop_remote_child(runtime: &mut McpRemoteServiceRuntime) {
    if let Some(mut child) = runtime.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    runtime.signature = None;
}

fn remote_service_status(
    settings: &McpSettings,
    runtime: &McpRemoteServiceRuntime,
) -> McpRemoteServiceStatus {
    let running = runtime.child.is_some();
    let host = settings.remote_host.clone();
    let port = settings.remote_port;
    let base = format!("http://{host}:{port}");
    McpRemoteServiceStatus {
        enabled: settings.remote_enabled,
        running,
        host,
        port,
        url: format!("{base}/mcp"),
        sse_url: format!("{base}/sse"),
        pid: runtime.child.as_ref().map(Child::id),
        token_saved: settings.remote_token_hash.is_some(),
        token_preview: settings.remote_token_preview.clone(),
        error: runtime.last_error.clone(),
        healthy: running && runtime.healthy,
        started_at: runtime.started_at.clone(),
        last_health_at: runtime.last_health_at.clone(),
        restart_count: runtime.restart_count,
        consecutive_failures: runtime.consecutive_failures,
        log_path: runtime.log_path.clone(),
    }
}

fn remote_log_path(data_dir: &Path) -> PathBuf {
    data_dir.join("logs").join("mcp-remote.log")
}

fn open_remote_log_file(data_dir: &Path, rotate: bool) -> Result<fs::File, AppError> {
    let path = remote_log_path(data_dir);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            AppError::new(
                "mcp_remote_log_create_failed",
                "远程 MCP 日志目录创建失败。",
                error,
                true,
            )
        })?;
    }
    if rotate && fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0) >= REMOTE_LOG_MAX_BYTES {
        let previous = path.with_extension("log.1");
        let _ = fs::remove_file(&previous);
        let _ = fs::rename(&path, previous);
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| {
            AppError::new(
                "mcp_remote_log_open_failed",
                "远程 MCP 日志文件打开失败。",
                error,
                true,
            )
        })
}

fn append_remote_log(app: &AppHandle, level: &str, message: &str) {
    let Ok(data_dir) = app_data_dir(app) else {
        return;
    };
    let Ok(mut file) = open_remote_log_file(&data_dir, false) else {
        return;
    };
    let timestamp = now_timestamp().unwrap_or_else(|_| "unknown-time".to_string());
    let safe_message = message.replace(['\r', '\n'], " ");
    let _ = writeln!(file, "{timestamp} {level} supervisor {safe_message}");
}

fn remote_health_probe_host(host: &str) -> String {
    let host = host.trim();
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) if ip.is_unspecified() => Ipv4Addr::LOCALHOST.to_string(),
        Ok(IpAddr::V6(ip)) if ip.is_unspecified() => Ipv6Addr::LOCALHOST.to_string(),
        _ => host.to_string(),
    }
}

async fn remote_service_health_check(host: &str, port: u16) -> bool {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    let probe_host = remote_health_probe_host(host);
    let Ok(Ok(mut stream)) = tokio::time::timeout(
        Duration::from_secs(3),
        TcpStream::connect((probe_host.as_str(), port)),
    )
    .await
    else {
        return false;
    };
    if stream
        .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await
        .is_err()
    {
        return false;
    }
    let mut response = Vec::with_capacity(512);
    let read_result = tokio::time::timeout(Duration::from_secs(3), async {
        let mut chunk = [0_u8; 512];
        while response.len() < 4096 {
            let size = stream.read(&mut chunk).await?;
            if size == 0 {
                break;
            }
            response.extend_from_slice(&chunk[..size]);
            if response.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        Ok::<(), std::io::Error>(())
    })
    .await;
    read_result.is_ok()
        && String::from_utf8_lossy(&response)
            .lines()
            .next()
            .is_some_and(|line| line.starts_with("HTTP/1.1 200 "))
}

pub fn start_remote_service_supervisor(app: AppHandle) {
    let should_start = {
        let manager = app.state::<McpRemoteServiceManager>();
        manager.start_supervisor_once()
    };
    if !should_start {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(REMOTE_HEALTH_INTERVAL_SECONDS)).await;
            let Ok(repository) = settings_repository_for_app(&app) else {
                continue;
            };
            let Ok(settings) = load_settings(&repository) else {
                continue;
            };
            let manager = app.state::<McpRemoteServiceManager>();
            if manager.is_update_preparing() {
                continue;
            }
            if !settings.remote_enabled {
                let _ = manager.stop(&settings);
                continue;
            }

            let status = manager.status(&settings);
            let healthy = status.running
                && remote_service_health_check(&settings.remote_host, settings.remote_port).await;
            if manager.is_update_preparing() {
                continue;
            }
            if manager.mark_health(
                healthy,
                (!healthy).then(|| "远程 MCP 健康检查失败。".to_string()),
            ) {
                append_remote_log(
                    &app,
                    "WARN",
                    "health check threshold reached; restarting service",
                );
                manager.mark_automatic_restart();
                let status = manager.restart(&app, &settings);
                if status.running {
                    append_remote_log(&app, "INFO", "remote MCP service restarted automatically");
                } else {
                    append_remote_log(&app, "ERROR", "automatic remote MCP restart failed");
                }
            }
        }
    });
}

pub fn mcp_settings_output(
    settings: McpSettings,
    generated_remote_token: Option<String>,
    remote_status: McpRemoteServiceStatus,
) -> McpSettingsOutput {
    McpSettingsOutput {
        enabled: settings.enabled,
        expose_connections: settings.expose_connections,
        ssh_operations_enabled: settings.ssh_operations_enabled,
        allow_dangerous_commands: settings.allow_dangerous_commands,
        remote_enabled: settings.remote_enabled,
        remote_host: settings.remote_host,
        remote_port: settings.remote_port,
        remote_token: settings.remote_token,
        remote_token_saved: settings.remote_token_hash.is_some(),
        remote_token_preview: settings.remote_token_preview,
        generated_remote_token,
        remote_status,
        connection_exposure_mode: settings.connection_exposure_mode,
        exposed_connection_ids: settings.exposed_connection_ids,
    }
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path().app_data_dir().map_err(|error| {
        AppError::new(
            "mcp_data_dir_missing",
            "无法定位 MXterm 数据目录。",
            error,
            true,
        )
    })
}

fn settings_repository_for_app(app: &AppHandle) -> Result<StorageRepository, AppError> {
    repository_for_metadata(&app_data_dir(app)?)
}

pub fn start_remote_service_from_settings(
    app: &AppHandle,
    manager: &McpRemoteServiceManager,
) -> Result<McpRemoteServiceStatus, AppError> {
    let repository = settings_repository_for_app(app)?;
    let settings = load_settings(&repository)?;
    Ok(manager.reconcile(app, &settings))
}

#[tauri::command]
pub fn mcp_settings_get(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpSettingsOutput, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    let status = manager.status(&settings);
    Ok(mcp_settings_output(settings, None, status))
}

#[tauri::command]
pub fn mcp_settings_save(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
    request: McpSettingsInput,
) -> Result<McpSettingsOutput, AppError> {
    let repository = settings_repository_for_app(&app)?;
    let (settings, generated_token) = save_settings(&repository, request, &now_timestamp()?)?;
    manager.resume_after_update_failure();
    let status = manager.reconcile(&app, &settings);
    Ok(mcp_settings_output(settings, generated_token, status))
}

#[tauri::command]
pub fn mcp_executable_path() -> Result<String, AppError> {
    Ok(sidecar_executable_path()?.to_string_lossy().to_string())
}

#[tauri::command]
pub fn mcp_local_network_info() -> McpLocalNetworkInfo {
    local_network_info()
}

#[tauri::command]
pub fn mcp_remote_service_status(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpRemoteServiceStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    Ok(manager.status(&settings))
}

#[tauri::command]
pub fn mcp_remote_service_start(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpRemoteServiceStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    manager.resume_after_update_failure();
    Ok(manager.reconcile(&app, &settings))
}

#[tauri::command]
pub fn mcp_remote_service_stop(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpRemoteServiceStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    Ok(manager.stop(&settings))
}

#[tauri::command]
pub fn mcp_remote_service_restart(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpRemoteServiceStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    manager.resume_after_update_failure();
    Ok(manager.restart(&app, &settings))
}

#[tauri::command]
pub fn mcp_update_blockers(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpUpdateBlockerStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    let managed_remote_running = manager.status(&settings).running;
    Ok(McpUpdateBlockerStatus {
        process_count: running_mcp_process_count()?.max(u32::from(managed_remote_running)),
        managed_remote_running,
    })
}

#[tauri::command]
pub fn mcp_prepare_for_update(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpUpdateBlockerStatus, AppError> {
    let settings = load_settings(&settings_repository_for_app(&app)?)?;
    let managed_remote_running = manager.status(&settings).running;
    let process_count = running_mcp_process_count()?.max(u32::from(managed_remote_running));
    manager.prepare_for_update();
    if let Err(error) = terminate_external_mcp_processes() {
        manager.resume_after_update_failure();
        let _ = manager.reconcile(&app, &settings);
        return Err(error);
    }
    append_remote_log(&app, "INFO", "MCP processes stopped for application update");
    Ok(McpUpdateBlockerStatus {
        process_count,
        managed_remote_running,
    })
}

#[tauri::command]
pub fn mcp_remote_log_read(app: AppHandle) -> Result<McpRemoteLogOutput, AppError> {
    let path = remote_log_path(&app_data_dir(&app)?);
    if !path.exists() {
        drop(open_remote_log_file(&app_data_dir(&app)?, false)?);
    }
    let bytes = fs::read(&path).map_err(|error| {
        AppError::new(
            "mcp_remote_log_read_failed",
            "远程 MCP 日志读取失败。",
            error,
            true,
        )
    })?;
    let length = bytes.len();
    let truncated = length > REMOTE_LOG_TAIL_BYTES;
    let tail_start = length.saturating_sub(REMOTE_LOG_TAIL_BYTES);
    let content = String::from_utf8_lossy(&bytes[tail_start..]).into_owned();
    Ok(McpRemoteLogOutput {
        content,
        path: path.to_string_lossy().to_string(),
        truncated,
        updated_at: now_timestamp()?,
    })
}

#[tauri::command]
pub fn mcp_remote_log_clear(app: AppHandle) -> Result<McpRemoteLogOutput, AppError> {
    let path = remote_log_path(&app_data_dir(&app)?);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| {
            AppError::new(
                "mcp_remote_log_clear_failed",
                "远程 MCP 日志清空失败。",
                error,
                true,
            )
        })?;
    }
    fs::write(&path, []).map_err(|error| {
        AppError::new(
            "mcp_remote_log_clear_failed",
            "远程 MCP 日志清空失败。",
            error,
            true,
        )
    })?;
    Ok(McpRemoteLogOutput {
        content: String::new(),
        path: path.to_string_lossy().to_string(),
        truncated: false,
        updated_at: now_timestamp()?,
    })
}

#[tauri::command]
pub fn mcp_remote_token_rotate(
    app: AppHandle,
    manager: State<'_, McpRemoteServiceManager>,
) -> Result<McpSettingsOutput, AppError> {
    let repository = settings_repository_for_app(&app)?;
    let mut settings = load_settings(&repository)?;
    let token = generate_remote_token()?;
    settings.remote_token = Some(token.clone());
    settings.remote_token_hash = Some(hash_remote_token(&token));
    settings.remote_token_preview = Some(remote_token_preview(&token));
    repository.app_setting_set(MCP_SETTINGS_KEY, &settings, &now_timestamp()?)?;
    let status = manager.restart(&app, &settings);
    Ok(mcp_settings_output(settings, Some(token), status))
}

pub fn tool_schemas() -> Vec<Value> {
    vec![
        tool(
            "get_mxterm_mcp_status",
            "Get MXterm MCP status.",
            json!({ "type": "object", "properties": {} }),
        ),
        tool(
            "list_connections",
            "List redacted saved MXterm connections.",
            json!({ "type": "object", "properties": {} }),
        ),
        tool(
            "search_connections",
            "Search redacted saved MXterm connections.",
            json!({ "type": "object", "properties": { "query": { "type": "string" } }, "required": ["query"] }),
        ),
        tool(
            "get_connection",
            "Get one redacted saved connection by id.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" } }, "required": ["connection_id"] }),
        ),
        tool(
            "test_connection",
            "Test a saved SSH connection.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" } }, "required": ["connection_id"] }),
        ),
        tool(
            "execute_command",
            "Execute an SSH command. MCP does not impose a timeout or output limit unless the caller explicitly supplies one.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "command": { "type": "string" }, "timeout_seconds": { "type": "integer", "minimum": 0, "description": "Optional caller-controlled timeout in seconds; omitted or 0 means no MCP timeout." }, "max_output_bytes": { "type": "integer", "minimum": 0, "description": "Optional output limit in bytes; omitted or 0 means return the complete output." }, "confirm_dangerous": { "type": "boolean" } }, "required": ["connection_id", "command"] }),
        ),
        tool(
            "execute_command_async",
            "Start an SSH command in the background and return a task id. Poll get_task_status or get_task_output, and use cancel_task when needed. MCP does not impose a timeout or output limit unless supplied.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "command": { "type": "string" }, "timeout_seconds": { "type": "integer", "minimum": 0, "description": "Optional caller-controlled timeout in seconds; omitted or 0 means no MCP timeout." }, "max_output_bytes": { "type": "integer", "minimum": 0, "description": "Optional output limit in bytes; omitted or 0 means return the complete output." }, "confirm_dangerous": { "type": "boolean" } }, "required": ["connection_id", "command"] }),
        ),
        tool(
            "get_task_status",
            "Get the status and final result of an asynchronous SSH command.",
            json!({ "type": "object", "properties": { "task_id": { "type": "string" } }, "required": ["task_id"] }),
        ),
        tool(
            "get_task_output",
            "Get the output and error of an asynchronous SSH command.",
            json!({ "type": "object", "properties": { "task_id": { "type": "string" } }, "required": ["task_id"] }),
        ),
        tool(
            "cancel_task",
            "Cancel an asynchronous SSH command that is still running.",
            json!({ "type": "object", "properties": { "task_id": { "type": "string" } }, "required": ["task_id"] }),
        ),
        tool(
            "server_monitor",
            "Collect a server monitor snapshot.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" } }, "required": ["connection_id"] }),
        ),
        tool(
            "upload_file",
            "Upload a local file to a saved SSH connection.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "local_path": { "type": "string" }, "remote_path": { "type": "string" } }, "required": ["connection_id", "local_path", "remote_path"] }),
        ),
        tool(
            "download_file",
            "Download a remote file to a local path.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "remote_path": { "type": "string" }, "local_path": { "type": "string" } }, "required": ["connection_id", "remote_path", "local_path"] }),
        ),
        tool(
            "upload_directory",
            "Upload a local directory recursively.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "local_path": { "type": "string" }, "remote_path": { "type": "string" } }, "required": ["connection_id", "local_path", "remote_path"] }),
        ),
        tool(
            "download_directory",
            "Download a remote directory recursively.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "remote_path": { "type": "string" }, "local_path": { "type": "string" } }, "required": ["connection_id", "remote_path", "local_path"] }),
        ),
        tool(
            "execute_script",
            "Upload and execute a local script.",
            json!({ "type": "object", "properties": { "connection_id": { "type": "string" }, "script_path": { "type": "string" }, "interpreter": { "type": "string" }, "args": { "type": "string" }, "timeout_seconds": { "type": "integer", "minimum": 0, "description": "Optional caller-controlled timeout in seconds; omitted or 0 means no MCP timeout." }, "max_output_bytes": { "type": "integer", "minimum": 0, "description": "Optional output limit in bytes; omitted or 0 means return the complete output." } }, "required": ["connection_id", "script_path"] }),
        ),
    ]
}

pub fn tool_schemas_for_settings(settings: &McpSettings) -> Vec<Value> {
    let allowed = status(settings).tools;
    tool_schemas()
        .into_iter()
        .filter(|tool| {
            tool.get("name")
                .and_then(Value::as_str)
                .is_some_and(|name| allowed.contains(&name))
        })
        .collect()
}

fn tool(name: &str, description: &str, input_schema: Value) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
    })
}

pub fn value_get_str<'a>(arguments: &'a Value, key: &str) -> Result<&'a str, AppError> {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| AppError::new("mcp_argument_missing", "MCP 参数缺失。", key, true))
}

pub fn value_get_timeout_seconds(arguments: &Value) -> Result<Option<u64>, AppError> {
    match arguments.get("timeout_seconds") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value.as_u64().map(Some).ok_or_else(|| {
            AppError::new(
                "mcp_timeout_invalid",
                "MCP 命令超时必须是非负整数秒；0 表示不设置 MCP 超时。",
                format!("timeout_seconds={value}"),
                true,
            )
        }),
    }
}

pub fn value_get_max_output_bytes(arguments: &Value) -> Result<Option<usize>, AppError> {
    match arguments.get("max_output_bytes") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => {
            let parsed = value
                .as_u64()
                .and_then(|limit| usize::try_from(limit).ok())
                .ok_or_else(|| {
                    AppError::new(
                        "mcp_max_output_bytes_invalid",
                        "MCP 输出字节上限必须是非负整数；0 表示不限制输出。",
                        format!("max_output_bytes={value}"),
                        true,
                    )
                })?;
            Ok((parsed > 0).then_some(parsed))
        }
    }
}

pub fn value_get_bool(arguments: &Value, key: &str) -> bool {
    arguments.get(key).and_then(Value::as_bool).unwrap_or(false)
}

pub fn settings_as_map(settings: &McpSettings) -> BTreeMap<&'static str, bool> {
    BTreeMap::from([
        ("enabled", settings.enabled),
        ("expose_connections", settings.expose_connections),
        ("ssh_operations_enabled", settings.ssh_operations_enabled),
        (
            "allow_dangerous_commands",
            settings.allow_dangerous_commands,
        ),
        ("remote_enabled", settings.remote_enabled),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connections::{
        ConnectionAdvancedConfig, ConnectionJumpConfig, ConnectionProxyConfig,
    };
    use crate::storage_vault::InMemorySecretStore;

    #[test]
    fn default_settings_only_expose_status_tool() {
        let settings = McpSettings::default();

        assert!(!settings.enabled);
        assert_eq!(status(&settings).tools, vec!["get_mxterm_mcp_status"]);
        let tool_names = tool_schemas_for_settings(&settings)
            .into_iter()
            .filter_map(|tool| {
                tool.get("name")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .collect::<Vec<_>>();
        assert_eq!(tool_names, vec!["get_mxterm_mcp_status"]);
    }

    #[test]
    fn enabled_settings_expose_connection_and_ssh_tools() {
        let settings = McpSettings {
            enabled: true,
            expose_connections: true,
            ssh_operations_enabled: true,
            allow_dangerous_commands: false,
            ..Default::default()
        };

        let tool_names = tool_schemas_for_settings(&settings)
            .into_iter()
            .filter_map(|tool| {
                tool.get("name")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .collect::<Vec<_>>();

        assert!(tool_names.contains(&"list_connections".to_string()));
        assert!(tool_names.contains(&"get_connection".to_string()));
        assert!(tool_names.contains(&"execute_command".to_string()));
        assert!(tool_names.contains(&"execute_command_async".to_string()));
        assert!(tool_names.contains(&"get_task_status".to_string()));
        assert!(tool_names.contains(&"get_task_output".to_string()));
        assert!(tool_names.contains(&"cancel_task".to_string()));
        assert!(tool_names.contains(&"upload_directory".to_string()));
        assert_eq!(tool_names.len(), status(&settings).tools.len());
    }

    #[test]
    fn command_timeout_is_only_applied_when_explicitly_requested() {
        assert_eq!(command_timeout(None), None);
        assert_eq!(command_timeout(Some(0)), None);
        assert_eq!(command_timeout(Some(60)).unwrap().as_secs(), 60);
        assert_eq!(command_timeout(Some(u64::MAX)).unwrap().as_secs(), u64::MAX);
    }

    #[test]
    fn remote_health_probe_uses_configured_listen_address() {
        assert_eq!(remote_health_probe_host("0.0.0.0"), "127.0.0.1");
        assert_eq!(remote_health_probe_host(" :: "), "::1");
        assert_eq!(remote_health_probe_host("10.0.0.8"), "10.0.0.8");
        assert_eq!(remote_health_probe_host("127.0.0.1"), "127.0.0.1");
        assert_eq!(remote_health_probe_host("::1"), "::1");
        assert_eq!(remote_health_probe_host("localhost"), "localhost");
    }

    #[test]
    fn timeout_argument_rejects_non_integer_values() {
        assert_eq!(value_get_timeout_seconds(&json!({})).unwrap(), None);
        assert_eq!(
            value_get_timeout_seconds(&json!({ "timeout_seconds": null })).unwrap(),
            None
        );
        assert_eq!(
            value_get_timeout_seconds(&json!({ "timeout_seconds": 60 })).unwrap(),
            Some(60)
        );
        for value in [json!(-5), json!("60"), json!(60.5)] {
            let error = value_get_timeout_seconds(&json!({ "timeout_seconds": value }))
                .expect_err("invalid timeout should be rejected");
            assert_eq!(error.code, "mcp_timeout_invalid");
        }
    }

    #[test]
    fn max_output_bytes_argument_treats_zero_as_unlimited_and_rejects_invalid_values() {
        assert_eq!(value_get_max_output_bytes(&json!({})).unwrap(), None);
        assert_eq!(
            value_get_max_output_bytes(&json!({ "max_output_bytes": null })).unwrap(),
            None
        );
        assert_eq!(
            value_get_max_output_bytes(&json!({ "max_output_bytes": 0 })).unwrap(),
            None
        );
        assert_eq!(
            value_get_max_output_bytes(&json!({ "max_output_bytes": 4096 })).unwrap(),
            Some(4096)
        );
        for value in [json!(-1), json!("1024"), json!(1.5), json!(true)] {
            let error = value_get_max_output_bytes(&json!({ "max_output_bytes": value }))
                .expect_err("invalid max_output_bytes should be rejected");
            assert_eq!(error.code, "mcp_max_output_bytes_invalid");
        }
    }

    #[test]
    fn bytes_to_limited_string_treats_none_and_zero_as_unlimited() {
        assert_eq!(
            bytes_to_limited_string(b"abcdef", None),
            ("abcdef".to_string(), false)
        );
        assert_eq!(
            bytes_to_limited_string(b"abcdef", Some(0)),
            ("abcdef".to_string(), false)
        );
        assert_eq!(
            bytes_to_limited_string(b"abcdef", Some(3)),
            ("abc".to_string(), true)
        );
    }

    fn task_entry(task_id: &str, status: &str, created_at_ms: u128) -> McpTaskEntry {
        McpTaskEntry {
            record: McpTaskRecord {
                task_id: task_id.to_string(),
                connection_id: "conn".to_string(),
                command: "true".to_string(),
                status: status.to_string(),
                created_at_ms,
                started_at_ms: None,
                finished_at_ms: is_terminal_task_status(status).then_some(created_at_ms),
                result: None,
                error: None,
            },
            abort_handle: None,
            session: None,
        }
    }

    #[test]
    fn command_task_cleanup_only_drops_expired_finished_tasks() {
        let now_ms = FINISHED_COMMAND_TASK_TTL_MS * 2;
        let mut tasks = BTreeMap::new();
        tasks.insert("expired".to_string(), task_entry("expired", "succeeded", 0));
        tasks.insert(
            "old-running".to_string(),
            task_entry("old-running", "running", 0),
        );
        for index in 1..4 {
            let task_id = format!("done-{index:03}");
            tasks.insert(
                task_id.clone(),
                task_entry(&task_id, "failed", now_ms - index as u128),
            );
        }
        prune_expired_command_tasks(&mut tasks, now_ms);
        assert!(!tasks.contains_key("expired"));
        assert!(tasks.contains_key("old-running"));
        assert_eq!(tasks.len(), 4);
    }

    #[test]
    fn terminal_task_statuses_are_not_restarted_or_counted_as_active() {
        for status in ["succeeded", "failed", "timed_out", "cancelled"] {
            assert!(is_terminal_task_status(status));
        }
        for status in ["queued", "running"] {
            assert!(!is_terminal_task_status(status));
        }
    }

    #[test]
    fn exposed_connections_only_include_ssh_profiles() {
        let settings = McpSettings {
            enabled: true,
            expose_connections: true,
            connection_exposure_mode: McpConnectionExposureMode::All,
            ..Default::default()
        };

        let connections = exposed_connections(
            &settings,
            vec![
                test_connection_profile("ssh-1", ConnectionProtocol::Ssh),
                test_connection_profile("rdp-1", ConnectionProtocol::Rdp),
                test_connection_profile("vnc-1", ConnectionProtocol::Vnc),
            ],
        );

        assert_eq!(connections.len(), 1);
        assert_eq!(connections[0].id, "ssh-1");
    }

    #[test]
    fn transfer_result_serializes_bytes_and_duration() {
        let result = McpTransferResult {
            connection_id: "conn".to_string(),
            local_path: "C:/tmp/a.bin".to_string(),
            remote_path: "/tmp/a.bin".to_string(),
            directory: false,
            ok: true,
            bytes_transferred: 128,
            duration_ms: 12,
        };

        let serialized = serde_json::to_value(result).unwrap();
        assert_eq!(serialized["bytes_transferred"], json!(128));
        assert_eq!(serialized["duration_ms"], json!(12));
    }

    #[test]
    fn plaintext_credential_arguments_are_rejected() {
        let error = reject_plaintext_credential_args(&json!({
            "connection_id": "saved",
            "password": "secret",
        }))
        .unwrap_err();

        assert_eq!(error.code, "mcp_plaintext_credentials_rejected");
    }

    #[test]
    fn dangerous_command_detector_catches_destructive_patterns() {
        let detected = detect_dangerous_command("sudo rm -rf / --no-preserve-root");

        assert_eq!(
            detected.map(|item| item.reason),
            Some("recursive delete from root")
        );
        assert!(detect_dangerous_command("uptime && df -h").is_none());
    }

    #[test]
    fn remote_token_hash_verifies_without_plaintext_sidecar_arg() {
        let token = "mx_test_token";
        let hash = hash_remote_token(token);

        assert!(verify_remote_token(token, &hash));
        assert!(!verify_remote_token("wrong-token", &hash));
        assert!(!hash.contains(token));
    }

    #[cfg(windows)]
    #[test]
    fn tasklist_parser_counts_only_mcp_sidecars() {
        let output = "\"mxterm-mcp.exe\",\"123\",\"Console\",\"1\",\"10,000 K\"\r\n\
                      \"MXTERM-MCP.EXE\",\"456\",\"Console\",\"1\",\"11,000 K\"\r\n\
                      \"m-xterm.exe\",\"789\",\"Console\",\"1\",\"90,000 K\"\r\n";
        assert_eq!(parse_tasklist_mcp_process_count(output), 2);
        assert_eq!(
            parse_tasklist_mcp_process_count("INFO: No tasks are running"),
            0
        );
    }

    #[test]
    fn remote_ip_filter_rejects_local_only_addresses() {
        assert!(!is_remote_usable_ip(&IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(!is_remote_usable_ip(&IpAddr::V4(Ipv4Addr::UNSPECIFIED)));
        assert!(!is_remote_usable_ip(&IpAddr::V4(Ipv4Addr::new(
            169, 254, 1, 1
        ))));
        assert!(is_remote_usable_ip(&IpAddr::V4(Ipv4Addr::new(
            192, 168, 1, 20
        ))));
    }

    #[test]
    fn enabling_remote_service_generates_token_once() {
        let root =
            std::env::temp_dir().join(format!("mxterm-mcp-settings-{}", uuid::Uuid::new_v4()));
        let repository =
            StorageRepository::open_root(&root, Arc::new(InMemorySecretStore::default())).unwrap();
        let request = McpSettingsInput {
            enabled: true,
            expose_connections: false,
            ssh_operations_enabled: false,
            allow_dangerous_commands: false,
            remote_enabled: true,
            remote_host: "0.0.0.0".to_string(),
            remote_port: 8765,
            remote_token: None,
            connection_exposure_mode: McpConnectionExposureMode::All,
            exposed_connection_ids: Vec::new(),
        };

        let (settings, generated) = save_settings(&repository, request.clone(), "1").unwrap();
        let token = generated.expect("remote token should be returned once");
        assert_eq!(settings.remote_token.as_deref(), Some(token.as_str()));
        assert!(settings.remote_token_hash.is_some());
        assert!(settings.remote_token_preview.is_some());
        assert!(verify_remote_token(
            &token,
            settings.remote_token_hash.as_deref().unwrap()
        ));

        let (settings_again, generated_again) = save_settings(&repository, request, "2").unwrap();
        assert!(generated_again.is_none());
        assert_eq!(settings_again.remote_token, settings.remote_token);
        assert_eq!(settings_again.remote_token_hash, settings.remote_token_hash);

        drop(repository);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn custom_remote_token_replaces_hash_and_preview() {
        let root =
            std::env::temp_dir().join(format!("mxterm-mcp-custom-token-{}", uuid::Uuid::new_v4()));
        let repository =
            StorageRepository::open_root(&root, Arc::new(InMemorySecretStore::default())).unwrap();
        let request = McpSettingsInput {
            enabled: true,
            expose_connections: false,
            ssh_operations_enabled: false,
            allow_dangerous_commands: false,
            remote_enabled: true,
            remote_host: "0.0.0.0".to_string(),
            remote_port: 8765,
            remote_token: Some("custom-token-value".to_string()),
            connection_exposure_mode: McpConnectionExposureMode::All,
            exposed_connection_ids: Vec::new(),
        };

        let (settings, generated) = save_settings(&repository, request, "1").unwrap();

        assert!(generated.is_none());
        assert_eq!(settings.remote_token.as_deref(), Some("custom-token-value"));
        assert!(verify_remote_token(
            "custom-token-value",
            settings.remote_token_hash.as_deref().unwrap()
        ));
        assert_eq!(settings.remote_token_preview.as_deref(), Some("...-value"));

        drop(repository);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn redacted_connection_serialization_excludes_secret_material() {
        let profile = ConnectionProfile {
            id: "conn-1".to_string(),
            name: "prod".to_string(),
            protocol: ConnectionProtocol::Ssh,
            group: Some("ops".to_string()),
            host: "10.0.0.10".to_string(),
            port: 22,
            username: "root".to_string(),
            credential_mode: ConnectionCredentialMode::Inline,
            credential_id: None,
            inline_auth_kind: Some(ConnectionAuthKind::PrivateKey),
            inline_password: Some("inline-password-secret".to_string()),
            inline_private_key_path: Some("C:/Users/me/.ssh/prod.pem".to_string()),
            inline_private_key_passphrase: Some("private-key-passphrase-secret".to_string()),
            prompt_auth_kind: None,
            proxy: ConnectionProxyConfig {
                kind: ConnectionProxyKind::Socks5,
                host: Some("proxy.local".to_string()),
                port: Some(1080),
                username: Some("proxy-user".to_string()),
                password: Some("proxy-password-secret".to_string()),
            },
            jump: Default::default(),
            advanced: ConnectionAdvancedConfig::default(),
            rdp: None,
            vnc: None,
            uulan: None,
            telnet: None,
            serial: None,
            notes: Some("linux".to_string()),
            is_favorite: true,
            last_connected_at: Some("123".to_string()),
            remote_os_id: Some("ubuntu".to_string()),
            remote_os_name: Some("Ubuntu".to_string()),
            remote_os_version: Some("24.04".to_string()),
            created_at: "1".to_string(),
            updated_at: "2".to_string(),
            auth_kind: None,
            password: Some("legacy-password-secret".to_string()),
            private_key_path: Some("legacy-key-path-secret".to_string()),
            private_key_passphrase: Some("legacy-passphrase-secret".to_string()),
        };

        let serialized = serde_json::to_string(&redacted_connection(profile)).unwrap();

        for secret in [
            "inline-password-secret",
            "private-key-passphrase-secret",
            "proxy-password-secret",
            "legacy-password-secret",
            "legacy-key-path-secret",
            "legacy-passphrase-secret",
            "prod.pem",
        ] {
            assert!(
                !serialized.contains(secret),
                "{secret} leaked in {serialized}"
            );
        }
        assert!(serialized.contains("\"redacted\":true"));
        assert!(serialized.contains("\"private_key_path_saved\":true"));
        assert!(serialized.contains("\"password_saved\":true"));
    }

    fn test_connection_profile(id: &str, protocol: ConnectionProtocol) -> ConnectionProfile {
        ConnectionProfile {
            id: id.to_string(),
            name: id.to_string(),
            protocol,
            group: None,
            host: "127.0.0.1".to_string(),
            port: 22,
            username: "root".to_string(),
            credential_mode: ConnectionCredentialMode::Prompt,
            credential_id: None,
            inline_auth_kind: None,
            inline_password: None,
            inline_private_key_path: None,
            inline_private_key_passphrase: None,
            prompt_auth_kind: None,
            proxy: ConnectionProxyConfig::default(),
            jump: ConnectionJumpConfig::default(),
            advanced: ConnectionAdvancedConfig::default(),
            rdp: None,
            vnc: None,
            uulan: None,
            telnet: None,
            serial: None,
            notes: None,
            is_favorite: false,
            last_connected_at: None,
            remote_os_id: None,
            remote_os_name: None,
            remote_os_version: None,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            auth_kind: None,
            password: None,
            private_key_path: None,
            private_key_passphrase: None,
        }
    }
}
