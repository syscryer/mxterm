use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::app_error::AppError;
use crate::storage::{load_json_document, write_json_document, JsonStoreErrorLabels};
use crate::terminal::serial::{
    SerialBackspaceMode, SerialDataBits, SerialFlowControl, SerialParity, SerialStopBits,
};
use crate::terminal::telnet::{TelnetBackspaceMode, TelnetEnterMode};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionAuthKind {
    Password,
    PrivateKey,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionCredentialMode {
    Saved,
    Inline,
    Prompt,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionProxyKind {
    None,
    HttpConnect,
    Socks5,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionJumpKind {
    None,
    SshJump,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionProtocol {
    Ssh,
    Rdp,
    Vnc,
    Uulan,
    Telnet,
    Serial,
}

impl Default for ConnectionProtocol {
    fn default() -> Self {
        Self::Ssh
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpDisplayMode {
    Embedded,
    Windowed,
    Fullscreen,
    AllMonitors,
}

impl Default for RdpDisplayMode {
    fn default() -> Self {
        Self::Embedded
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpAudioMode {
    Local,
    Remote,
    Disabled,
}

impl Default for RdpAudioMode {
    fn default() -> Self {
        Self::Local
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpGatewayMode {
    Disabled,
    Auto,
    Explicit,
}

impl Default for RdpGatewayMode {
    fn default() -> Self {
        Self::Disabled
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpGatewayCredentialSource {
    Same,
    Prompt,
}

impl Default for RdpGatewayCredentialSource {
    fn default() -> Self {
        Self::Prompt
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpPerformancePreset {
    Auto,
    Lan,
    Balanced,
    LowBandwidth,
}

impl Default for RdpPerformancePreset {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpSecurityCredentialMode {
    Prompt,
    Saved,
    OsStore,
}

impl Default for RdpSecurityCredentialMode {
    fn default() -> Self {
        Self::Prompt
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpNetworkLevelAuthentication {
    Auto,
    Enabled,
    Disabled,
}

impl Default for RdpNetworkLevelAuthentication {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpCertificatePolicy {
    Trust,
    Prompt,
    Strict,
}

impl Default for RdpCertificatePolicy {
    fn default() -> Self {
        Self::Prompt
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpRenderMode {
    Embedded,
    External,
    Custom,
}

impl Default for RdpRenderMode {
    fn default() -> Self {
        Self::Embedded
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RdpRunnerKind {
    #[serde(rename = "mstsc_activex")]
    MstscActiveX,
    Uulan,
    Mstsc,
    Freerdp,
    MacosApp,
    Custom,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpDisplayConfig {
    #[serde(default)]
    pub mode: RdpDisplayMode,
    #[serde(default)]
    pub width: Option<u16>,
    #[serde(default)]
    pub height: Option<u16>,
    #[serde(default = "default_true")]
    pub dynamic_resize: bool,
    #[serde(default)]
    pub use_multimon: bool,
}

impl Default for RdpDisplayConfig {
    fn default() -> Self {
        Self {
            mode: RdpDisplayMode::Embedded,
            width: Some(1440),
            height: Some(900),
            dynamic_resize: true,
            use_multimon: false,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpResourceConfig {
    #[serde(default = "default_true")]
    pub clipboard: bool,
    #[serde(default)]
    pub audio: RdpAudioMode,
    #[serde(default)]
    pub drives: bool,
    #[serde(default)]
    pub printers: bool,
    #[serde(default)]
    pub smart_cards: bool,
}

impl Default for RdpResourceConfig {
    fn default() -> Self {
        Self {
            clipboard: true,
            audio: RdpAudioMode::Local,
            drives: false,
            printers: false,
            smart_cards: false,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpGatewayConfig {
    #[serde(default)]
    pub mode: RdpGatewayMode,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub credential_source: RdpGatewayCredentialSource,
}

impl Default for RdpGatewayConfig {
    fn default() -> Self {
        Self {
            mode: RdpGatewayMode::Disabled,
            host: None,
            credential_source: RdpGatewayCredentialSource::Prompt,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpRemoteAppConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub program: Option<String>,
    #[serde(default)]
    pub working_dir: Option<String>,
    #[serde(default)]
    pub args: Option<String>,
}

impl Default for RdpRemoteAppConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            program: None,
            working_dir: None,
            args: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpPerformanceConfig {
    #[serde(default)]
    pub preset: RdpPerformancePreset,
    #[serde(default)]
    pub desktop_background: bool,
    #[serde(default = "default_true")]
    pub font_smoothing: bool,
    #[serde(default = "default_true")]
    pub visual_styles: bool,
}

impl Default for RdpPerformanceConfig {
    fn default() -> Self {
        Self {
            preset: RdpPerformancePreset::Auto,
            desktop_background: false,
            font_smoothing: true,
            visual_styles: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpSecurityConfig {
    #[serde(default)]
    pub credential_mode: RdpSecurityCredentialMode,
    #[serde(default)]
    pub nla: RdpNetworkLevelAuthentication,
    #[serde(default)]
    pub certificate_policy: RdpCertificatePolicy,
}

impl Default for RdpSecurityConfig {
    fn default() -> Self {
        Self {
            credential_mode: RdpSecurityCredentialMode::Prompt,
            nla: RdpNetworkLevelAuthentication::Auto,
            certificate_policy: RdpCertificatePolicy::Prompt,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpRunnerConfig {
    #[serde(default)]
    pub render_mode: RdpRenderMode,
    #[serde(default)]
    pub preferred_runner: Option<RdpRunnerKind>,
    #[serde(default)]
    pub custom_executable: Option<String>,
    #[serde(default)]
    pub custom_args_template: Option<String>,
}

impl Default for RdpRunnerConfig {
    fn default() -> Self {
        Self {
            render_mode: RdpRenderMode::Embedded,
            preferred_runner: None,
            custom_executable: None,
            custom_args_template: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct RdpConnectionConfig {
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub display: RdpDisplayConfig,
    #[serde(default)]
    pub resources: RdpResourceConfig,
    #[serde(default)]
    pub gateway: Option<RdpGatewayConfig>,
    #[serde(default)]
    pub remote_app: RdpRemoteAppConfig,
    #[serde(default)]
    pub performance: RdpPerformanceConfig,
    #[serde(default)]
    pub security: RdpSecurityConfig,
    #[serde(default)]
    pub runner: RdpRunnerConfig,
    #[serde(default)]
    pub raw_rdp_settings: Option<String>,
    #[serde(default)]
    pub raw_runner_args: Option<String>,
}

impl Default for RdpConnectionConfig {
    fn default() -> Self {
        Self {
            domain: None,
            display: RdpDisplayConfig::default(),
            resources: RdpResourceConfig::default(),
            gateway: None,
            remote_app: RdpRemoteAppConfig::default(),
            performance: RdpPerformanceConfig::default(),
            security: RdpSecurityConfig::default(),
            runner: RdpRunnerConfig::default(),
            raw_rdp_settings: None,
            raw_runner_args: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VncScaleMode {
    Fit,
    Stretch,
    Actual,
}

impl Default for VncScaleMode {
    fn default() -> Self {
        Self::Fit
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VncPerformancePreset {
    Auto,
    Quality,
    Balanced,
    LowBandwidth,
}

impl Default for VncPerformancePreset {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VncSecurityCredentialMode {
    Prompt,
    Saved,
}

impl Default for VncSecurityCredentialMode {
    fn default() -> Self {
        Self::Prompt
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VncRenderMode {
    Embedded,
    Windowed,
    External,
    Custom,
}

impl Default for VncRenderMode {
    fn default() -> Self {
        Self::Embedded
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VncRunnerKind {
    Novnc,
    Vncviewer,
    Tigervnc,
    Realvnc,
    Custom,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncDisplayConfig {
    #[serde(default)]
    pub scale_mode: VncScaleMode,
    #[serde(default = "default_true")]
    pub resize_session: bool,
    #[serde(default = "default_true")]
    pub clip_viewport: bool,
}

impl Default for VncDisplayConfig {
    fn default() -> Self {
        Self {
            scale_mode: VncScaleMode::Fit,
            resize_session: true,
            clip_viewport: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncInputConfig {
    #[serde(default)]
    pub view_only: bool,
    #[serde(default = "default_true")]
    pub clipboard: bool,
    #[serde(default = "default_true")]
    pub shared: bool,
}

impl Default for VncInputConfig {
    fn default() -> Self {
        Self {
            view_only: false,
            clipboard: true,
            shared: true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncPerformanceConfig {
    #[serde(default)]
    pub preset: VncPerformancePreset,
    #[serde(default)]
    pub quality_level: Option<u8>,
    #[serde(default)]
    pub compression_level: Option<u8>,
}

impl Default for VncPerformanceConfig {
    fn default() -> Self {
        Self {
            preset: VncPerformancePreset::Auto,
            quality_level: Some(7),
            compression_level: Some(0),
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncSecurityConfig {
    #[serde(default)]
    pub credential_mode: VncSecurityCredentialMode,
}

impl Default for VncSecurityConfig {
    fn default() -> Self {
        Self {
            credential_mode: VncSecurityCredentialMode::Prompt,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncRunnerConfig {
    #[serde(default)]
    pub render_mode: VncRenderMode,
    #[serde(default)]
    pub preferred_runner: Option<VncRunnerKind>,
    #[serde(default)]
    pub custom_executable: Option<String>,
    #[serde(default)]
    pub custom_args_template: Option<String>,
}

impl Default for VncRunnerConfig {
    fn default() -> Self {
        Self {
            render_mode: VncRenderMode::Embedded,
            preferred_runner: Some(VncRunnerKind::Novnc),
            custom_executable: None,
            custom_args_template: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UulanResolution {
    Native,
    R720,
    R1080,
    R1440,
    R1800,
    R1944,
    R2160,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UulanQuality {
    Smooth,
    High,
    Ultra,
    Original,
    Custom,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default)]
pub struct UulanConfig {
    pub display_id: u32,
    pub resolution: UulanResolution,
    pub quality: UulanQuality,
    pub custom_mbps: u32,
    pub hevc: bool,
    pub fps: u16,
    // Preserve explicit values in older profiles. Omit inherited switches for older readers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chroma_444: Option<bool>,
    pub h264: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clipboard: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swap_ctrl_cmd: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fullscreen: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vsync: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor_in_video: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_stats: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_toolbar: Option<bool>,
}

impl Default for UulanConfig {
    fn default() -> Self {
        Self {
            display_id: 0,
            resolution: UulanResolution::Native,
            quality: UulanQuality::Ultra,
            custom_mbps: 80,
            hevc: false,
            fps: 60,
            audio: None,
            chroma_444: None,
            clipboard: None,
            swap_ctrl_cmd: None,
            fullscreen: None,
            vsync: None,
            cursor_in_video: None,
            show_stats: None,
            show_toolbar: None,
            h264: false,
        }
    }
}

impl UulanConfig {
    pub(crate) fn validate_endpoint(host: &str, port: u16) -> Result<(), AppError> {
        if !(1..=65533).contains(&port)
            || host.is_empty()
            || host.chars().any(|c| c.is_whitespace() || c.is_control())
            || host.contains(':')
        {
            return Err(AppError::new(
                "uulan_endpoint_invalid",
                "请填写 IPv4 地址或主机名，端口范围为 1–65533。",
                "invalid UULAN host or port",
                true,
            ));
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), AppError> {
        if !matches!(self.fps, 30 | 60 | 90 | 120 | 144)
            || (self.h264 && self.hevc)
            || !(2..=400).contains(&self.custom_mbps)
        {
            return Err(AppError::new(
                "uulan_video_invalid",
                "请检查 UULAN 帧率、编码和码率（2–400 Mbit/s）。",
                "invalid UULAN settings",
                true,
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VncConnectionConfig {
    #[serde(default)]
    pub display: VncDisplayConfig,
    #[serde(default)]
    pub input: VncInputConfig,
    #[serde(default)]
    pub performance: VncPerformanceConfig,
    #[serde(default)]
    pub security: VncSecurityConfig,
    #[serde(default)]
    pub runner: VncRunnerConfig,
    #[serde(default)]
    pub raw_runner_args: Option<String>,
}

impl Default for VncConnectionConfig {
    fn default() -> Self {
        Self {
            display: VncDisplayConfig::default(),
            input: VncInputConfig::default(),
            performance: VncPerformanceConfig::default(),
            security: VncSecurityConfig::default(),
            runner: VncRunnerConfig::default(),
            raw_runner_args: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConnectionProxyConfig {
    pub kind: ConnectionProxyKind,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

impl Default for ConnectionProxyConfig {
    fn default() -> Self {
        Self {
            kind: ConnectionProxyKind::None,
            host: None,
            port: None,
            username: None,
            password: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConnectionJumpConfig {
    pub kind: ConnectionJumpKind,
    #[serde(default)]
    pub jump_connection_id: Option<String>,
}

impl Default for ConnectionJumpConfig {
    fn default() -> Self {
        Self {
            kind: ConnectionJumpKind::None,
            jump_connection_id: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConnectionAdvancedConfig {
    pub connect_timeout_ms: u64,
    pub auth_timeout_ms: u64,
    pub keepalive_interval_ms: u64,
    #[serde(default = "default_terminal_encoding")]
    pub terminal_encoding: String,
    #[serde(default, skip_serializing_if = "X11ForwardingConfig::is_default")]
    pub x11_forwarding: X11ForwardingConfig,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
pub struct X11ForwardingConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub trusted: bool,
    #[serde(default)]
    pub display: Option<String>,
    #[serde(default)]
    pub xauth_path: Option<String>,
}

impl X11ForwardingConfig {
    // Transfer bundles hash serialized metadata. Preserve the old representation when absent.
    fn is_default(&self) -> bool {
        self == &Self::default()
    }
}

impl Default for ConnectionAdvancedConfig {
    fn default() -> Self {
        Self {
            connect_timeout_ms: 30_000,
            auth_timeout_ms: 45_000,
            keepalive_interval_ms: 20_000,
            terminal_encoding: default_terminal_encoding(),
            x11_forwarding: X11ForwardingConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct TelnetConnectionConfig {
    pub enter_mode: TelnetEnterMode,
    pub backspace_mode: TelnetBackspaceMode,
}

impl Default for TelnetConnectionConfig {
    fn default() -> Self {
        Self {
            enter_mode: TelnetEnterMode::CrLf,
            backspace_mode: TelnetBackspaceMode::Del,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct SerialConnectionConfig {
    pub port_name: String,
    pub baud_rate: u32,
    pub data_bits: SerialDataBits,
    pub parity: SerialParity,
    pub stop_bits: SerialStopBits,
    pub flow_control: SerialFlowControl,
    pub backspace_mode: SerialBackspaceMode,
}

impl Default for SerialConnectionConfig {
    fn default() -> Self {
        Self {
            port_name: String::new(),
            baud_rate: 9_600,
            data_bits: SerialDataBits::Eight,
            parity: SerialParity::None,
            stop_bits: SerialStopBits::One,
            flow_control: SerialFlowControl::None,
            backspace_mode: SerialBackspaceMode::Del,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConnectionProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub source_connection_id: Option<String>,
    #[serde(default)]
    pub protocol: ConnectionProtocol,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub group: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default = "default_credential_mode")]
    pub credential_mode: ConnectionCredentialMode,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub inline_auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub inline_password: Option<String>,
    #[serde(default)]
    pub inline_password_touched: bool,
    #[serde(default)]
    pub inline_private_key_path: Option<String>,
    #[serde(default)]
    pub inline_private_key_passphrase: Option<String>,
    #[serde(default)]
    pub inline_private_key_passphrase_touched: bool,
    #[serde(default)]
    pub prompt_auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub proxy: ConnectionProxyConfig,
    #[serde(default)]
    pub jump: ConnectionJumpConfig,
    #[serde(default)]
    pub advanced: ConnectionAdvancedConfig,
    #[serde(default)]
    pub rdp: Option<RdpConnectionConfig>,
    #[serde(default)]
    pub vnc: Option<VncConnectionConfig>,
    #[serde(default)]
    pub uulan: Option<crate::connections::UulanConfig>,
    #[serde(default)]
    pub telnet: Option<TelnetConnectionConfig>,
    #[serde(default)]
    pub serial: Option<SerialConnectionConfig>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub is_favorite: Option<bool>,
    #[serde(default)]
    pub last_connected_at: Option<String>,
    #[serde(default)]
    pub remote_os_id: Option<String>,
    #[serde(default)]
    pub remote_os_name: Option<String>,
    #[serde(default)]
    pub remote_os_version: Option<String>,
    #[serde(default)]
    pub auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidatedConnectionProfileInput {
    pub id: Option<String>,
    pub protocol: ConnectionProtocol,
    pub name: String,
    pub group: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub credential_mode: ConnectionCredentialMode,
    pub credential_id: Option<String>,
    pub inline_auth_kind: Option<ConnectionAuthKind>,
    pub inline_password: Option<String>,
    pub inline_password_touched: bool,
    pub inline_private_key_path: Option<String>,
    pub inline_private_key_passphrase: Option<String>,
    pub inline_private_key_passphrase_touched: bool,
    pub prompt_auth_kind: Option<ConnectionAuthKind>,
    pub proxy: ConnectionProxyConfig,
    pub jump: ConnectionJumpConfig,
    pub advanced: ConnectionAdvancedConfig,
    pub rdp: Option<RdpConnectionConfig>,
    pub vnc: Option<VncConnectionConfig>,
    pub uulan: Option<crate::connections::UulanConfig>,
    pub telnet: Option<TelnetConnectionConfig>,
    pub serial: Option<SerialConnectionConfig>,
    pub notes: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub protocol: ConnectionProtocol,
    #[serde(default)]
    pub group: Option<String>,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default = "default_credential_mode")]
    pub credential_mode: ConnectionCredentialMode,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub inline_auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub inline_password: Option<String>,
    #[serde(default)]
    pub inline_private_key_path: Option<String>,
    #[serde(default)]
    pub inline_private_key_passphrase: Option<String>,
    #[serde(default)]
    pub prompt_auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub proxy: ConnectionProxyConfig,
    #[serde(default)]
    pub jump: ConnectionJumpConfig,
    #[serde(default)]
    pub advanced: ConnectionAdvancedConfig,
    #[serde(default)]
    pub rdp: Option<RdpConnectionConfig>,
    #[serde(default)]
    pub vnc: Option<VncConnectionConfig>,
    #[serde(default)]
    pub uulan: Option<crate::connections::UulanConfig>,
    #[serde(default)]
    pub telnet: Option<TelnetConnectionConfig>,
    #[serde(default)]
    pub serial: Option<SerialConnectionConfig>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub is_favorite: bool,
    #[serde(default)]
    pub last_connected_at: Option<String>,
    #[serde(default)]
    pub remote_os_id: Option<String>,
    #[serde(default)]
    pub remote_os_name: Option<String>,
    #[serde(default)]
    pub remote_os_version: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub auth_kind: Option<ConnectionAuthKind>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub private_key_path: Option<String>,
    #[serde(default)]
    pub private_key_passphrase: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ConnectionRemoteSystemInfo {
    pub os_id: Option<String>,
    pub os_name: Option<String>,
    pub os_version: Option<String>,
}

impl ConnectionRemoteSystemInfo {
    pub fn is_empty(&self) -> bool {
        self.os_id.is_none() && self.os_name.is_none() && self.os_version.is_none()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct ConnectionStoreDocument {
    version: u16,
    profiles: Vec<ConnectionProfile>,
}

#[allow(dead_code)]
pub struct ConnectionStore {
    path: PathBuf,
    document: ConnectionStoreDocument,
}

fn connection_store_error_labels() -> JsonStoreErrorLabels {
    JsonStoreErrorLabels {
        create_dir_code: "connection_store_create_dir_failed",
        create_dir_message: "连接仓库目录创建失败。",
        parse_code: "connection_store_parse_failed",
        parse_message: "连接仓库文件格式无效。",
        read_code: "connection_store_read_failed",
        read_message: "连接仓库读取失败。",
        serialize_code: "connection_store_serialize_failed",
        serialize_message: "连接仓库序列化失败。",
        write_code: "connection_store_write_failed",
        write_message: "连接仓库写入失败。",
    }
}

#[allow(dead_code)]
impl ConnectionStore {
    pub fn load(path: PathBuf) -> Result<Self, AppError> {
        let mut document = load_json_document(
            &path,
            || ConnectionStoreDocument {
                version: 2,
                profiles: Vec::new(),
            },
            connection_store_error_labels(),
        )?;
        document.version = 2;
        document.profiles = document
            .profiles
            .into_iter()
            .map(migrate_profile)
            .collect::<Vec<_>>();

        Ok(Self { path, document })
    }

    pub fn list(&self) -> Vec<ConnectionProfile> {
        self.document.profiles.clone()
    }

    pub fn get(&self, id: &str) -> Option<ConnectionProfile> {
        self.document
            .profiles
            .iter()
            .find(|profile| profile.id == id)
            .cloned()
    }

    pub fn upsert(
        &mut self,
        input: ConnectionProfileInput,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let validated = validate_profile_input(&input)?;
        let id = validated
            .id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        let existing_index = self
            .document
            .profiles
            .iter()
            .position(|profile| profile.id == id);
        let existing_profile = existing_index.and_then(|index| self.document.profiles.get(index));
        let created_at = existing_profile
            .map(|profile| profile.created_at.clone())
            .unwrap_or_else(|| now.to_string());
        let is_favorite = input.is_favorite.unwrap_or_else(|| {
            existing_profile
                .map(|profile| profile.is_favorite)
                .unwrap_or(false)
        });
        let last_connected_at = trim_optional(input.last_connected_at.as_ref())
            .or_else(|| existing_profile.and_then(|profile| profile.last_connected_at.clone()));
        let target_unchanged = existing_profile.is_some_and(|profile| {
            profile.protocol == validated.protocol
                && profile.host == validated.host
                && profile.port == validated.port
                && profile.username == validated.username
        });
        let remote_os_id = trim_optional(input.remote_os_id.as_ref()).or_else(|| {
            target_unchanged
                .then(|| existing_profile.and_then(|profile| profile.remote_os_id.clone()))
                .flatten()
        });
        let remote_os_name = trim_optional(input.remote_os_name.as_ref()).or_else(|| {
            target_unchanged
                .then(|| existing_profile.and_then(|profile| profile.remote_os_name.clone()))
                .flatten()
        });
        let remote_os_version = trim_optional(input.remote_os_version.as_ref()).or_else(|| {
            target_unchanged
                .then(|| existing_profile.and_then(|profile| profile.remote_os_version.clone()))
                .flatten()
        });

        let profile = ConnectionProfile {
            id,
            name: validated.name,
            protocol: validated.protocol,
            group: validated.group,
            host: validated.host,
            port: validated.port,
            username: validated.username,
            credential_mode: validated.credential_mode,
            credential_id: validated.credential_id,
            inline_auth_kind: validated.inline_auth_kind,
            inline_password: validated.inline_password,
            inline_private_key_path: validated.inline_private_key_path,
            inline_private_key_passphrase: validated.inline_private_key_passphrase,
            prompt_auth_kind: validated.prompt_auth_kind,
            proxy: validated.proxy,
            jump: validated.jump,
            advanced: validated.advanced,
            rdp: validated.rdp,
            vnc: validated.vnc,
            uulan: validated.uulan,
            telnet: validated.telnet,
            serial: validated.serial,
            notes: validated.notes,
            is_favorite,
            last_connected_at,
            remote_os_id,
            remote_os_name,
            remote_os_version,
            created_at,
            updated_at: now.to_string(),
            auth_kind: None,
            password: None,
            private_key_path: None,
            private_key_passphrase: None,
        };

        if let Some(index) = existing_index {
            self.document.profiles[index] = profile.clone();
        } else {
            self.document.profiles.push(profile.clone());
        }

        self.save()?;
        Ok(profile)
    }

    pub fn delete(&mut self, id: &str) -> Result<(), AppError> {
        let original_len = self.document.profiles.len();
        self.document.profiles.retain(|profile| profile.id != id);
        if self.document.profiles.len() == original_len {
            return Err(AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            ));
        }

        self.save()
    }

    pub fn set_favorite(
        &mut self,
        id: &str,
        is_favorite: bool,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let index = self
            .document
            .profiles
            .iter()
            .position(|profile| profile.id == id)
            .ok_or_else(|| {
                AppError::new(
                    "connection_missing",
                    "连接不存在。",
                    format!("connection_id={id}"),
                    false,
                )
            })?;

        self.document.profiles[index].is_favorite = is_favorite;
        self.document.profiles[index].updated_at = now.to_string();
        let profile = self.document.profiles[index].clone();
        self.save()?;
        Ok(profile)
    }

    pub fn mark_connected(&mut self, id: &str, now: &str) -> Result<ConnectionProfile, AppError> {
        let index = self
            .document
            .profiles
            .iter()
            .position(|profile| profile.id == id)
            .ok_or_else(|| {
                AppError::new(
                    "connection_missing",
                    "连接不存在。",
                    format!("connection_id={id}"),
                    false,
                )
            })?;

        self.document.profiles[index].last_connected_at = Some(now.to_string());
        let profile = self.document.profiles[index].clone();
        self.save()?;
        Ok(profile)
    }

    pub fn update_remote_system(
        &mut self,
        id: &str,
        system: ConnectionRemoteSystemInfo,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let index = self
            .document
            .profiles
            .iter()
            .position(|profile| profile.id == id)
            .ok_or_else(|| {
                AppError::new(
                    "connection_missing",
                    "连接不存在。",
                    format!("connection_id={id}"),
                    false,
                )
            })?;

        self.document.profiles[index].remote_os_id = system.os_id;
        self.document.profiles[index].remote_os_name = system.os_name;
        self.document.profiles[index].remote_os_version = system.os_version;
        self.document.profiles[index].updated_at = now.to_string();
        let profile = self.document.profiles[index].clone();
        self.save()?;
        Ok(profile)
    }

    fn save(&self) -> Result<(), AppError> {
        write_json_document(
            &self.path,
            &ConnectionStoreDocument {
                version: 2,
                profiles: self
                    .document
                    .profiles
                    .iter()
                    .cloned()
                    .map(strip_legacy_profile_fields)
                    .collect(),
            },
            connection_store_error_labels(),
        )
    }
}

pub fn validate_profile_input(
    input: &ConnectionProfileInput,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let host = input.host.trim().to_string();
    if host.is_empty() {
        return Err(AppError::new(
            "connection_host_missing",
            match input.protocol {
                ConnectionProtocol::Ssh => "请填写 SSH 主机。",
                ConnectionProtocol::Rdp => "请填写 RDP 主机。",
                ConnectionProtocol::Vnc => "请填写 VNC 主机。",
                ConnectionProtocol::Uulan => "请填写 UULAN 主机。",
                ConnectionProtocol::Telnet => "请填写 Telnet 主机。",
                ConnectionProtocol::Serial => "请选择串口。",
            },
            "host is empty",
            true,
        ));
    }

    if input.port == 0 {
        return Err(AppError::new(
            "connection_port_invalid",
            match input.protocol {
                ConnectionProtocol::Ssh => "SSH 端口无效。",
                ConnectionProtocol::Rdp => "RDP 端口无效。",
                ConnectionProtocol::Vnc => "VNC 端口无效。",
                ConnectionProtocol::Uulan => "UULAN 端口无效。",
                ConnectionProtocol::Telnet => "Telnet 端口无效。",
                ConnectionProtocol::Serial => "串口占位端口无效。",
            },
            "port is 0",
            true,
        ));
    }

    if input.protocol == ConnectionProtocol::Telnet {
        return validate_telnet_profile_input(input, host);
    }

    if input.protocol == ConnectionProtocol::Serial {
        return validate_serial_profile_input(input, host);
    }

    let username = input.username.trim().to_string();
    if username.is_empty() && input.protocol != ConnectionProtocol::Uulan {
        return Err(AppError::new(
            "connection_username_missing",
            match input.protocol {
                ConnectionProtocol::Ssh => "请填写 SSH 用户名。",
                ConnectionProtocol::Rdp => "请填写 RDP 用户名。",
                ConnectionProtocol::Vnc => "请填写 VNC 用户名。",
                ConnectionProtocol::Uulan => "请填写 UULAN 用户名。",
                ConnectionProtocol::Telnet => "请填写 Telnet 用户名。",
                ConnectionProtocol::Serial => "请选择串口。",
            },
            "username is empty",
            true,
        ));
    }

    match input.protocol {
        ConnectionProtocol::Ssh => validate_ssh_profile_input(input, host, username),
        ConnectionProtocol::Rdp => validate_rdp_profile_input(input, host, username),
        ConnectionProtocol::Vnc | ConnectionProtocol::Uulan => {
            validate_viewer_profile_input(input, host, username)
        }
        ConnectionProtocol::Telnet => {
            unreachable!("telnet profile handled before username validation")
        }
        ConnectionProtocol::Serial => {
            unreachable!("serial profile handled before username validation")
        }
    }
}

fn validate_ssh_profile_input(
    input: &ConnectionProfileInput,
    host: String,
    username: String,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let credential_mode = normalize_credential_mode(input);
    let inline_auth_kind = normalize_inline_auth_kind(input);
    let inline_password = trim_optional(input.inline_password.as_ref())
        .or_else(|| trim_optional(input.password.as_ref()));
    let inline_private_key_path = trim_optional(input.inline_private_key_path.as_ref())
        .or_else(|| trim_optional(input.private_key_path.as_ref()));
    let inline_private_key_passphrase = trim_optional(input.inline_private_key_passphrase.as_ref())
        .or_else(|| trim_optional(input.private_key_passphrase.as_ref()));
    let inline_password_touched = input.inline_password_touched || inline_password.is_some();
    let inline_private_key_passphrase_touched =
        input.inline_private_key_passphrase_touched || inline_private_key_passphrase.is_some();
    let credential_id = trim_optional(input.credential_id.as_ref());
    let prompt_auth_kind = input.prompt_auth_kind.clone();
    let existing_profile_id = trim_optional(input.id.as_ref())
        .or_else(|| trim_optional(input.source_connection_id.as_ref()));

    let (
        credential_id,
        inline_auth_kind,
        inline_password,
        inline_password_touched,
        inline_private_key_path,
        inline_private_key_passphrase,
        inline_private_key_passphrase_touched,
        prompt_auth_kind,
    ) = match credential_mode {
        ConnectionCredentialMode::Saved => {
            let Some(credential_id) = credential_id else {
                return Err(AppError::new(
                    "connection_credential_missing",
                    "请选择保存的凭据。",
                    "credential_id is empty",
                    true,
                ));
            };
            (
                Some(credential_id),
                None,
                None,
                false,
                None,
                None,
                false,
                None,
            )
        }
        ConnectionCredentialMode::Inline => {
            let auth_kind = inline_auth_kind.unwrap_or(ConnectionAuthKind::Password);
            match auth_kind {
                ConnectionAuthKind::Password
                    if inline_password.is_none()
                        && (inline_password_touched || existing_profile_id.is_none()) =>
                {
                    return Err(AppError::new(
                        "connection_password_missing",
                        "请填写 SSH 密码。",
                        "inline password is empty",
                        true,
                    ));
                }
                ConnectionAuthKind::PrivateKey if inline_private_key_path.is_none() => {
                    return Err(AppError::new(
                        "connection_private_key_missing",
                        "请选择 SSH 私钥。",
                        "inline private key path is empty",
                        true,
                    ));
                }
                _ => {}
            }
            match auth_kind {
                ConnectionAuthKind::Password => (
                    None,
                    Some(ConnectionAuthKind::Password),
                    inline_password,
                    inline_password_touched,
                    None,
                    None,
                    false,
                    None,
                ),
                ConnectionAuthKind::PrivateKey => (
                    None,
                    Some(ConnectionAuthKind::PrivateKey),
                    None,
                    false,
                    inline_private_key_path,
                    inline_private_key_passphrase,
                    inline_private_key_passphrase_touched,
                    None,
                ),
            }
        }
        ConnectionCredentialMode::Prompt => {
            let auth_kind = prompt_auth_kind.unwrap_or(ConnectionAuthKind::Password);
            (None, None, None, false, None, None, false, Some(auth_kind))
        }
    };

    let proxy = validate_proxy_config(&input.proxy)?;
    let jump = validate_jump_config(&input.jump)?;
    let advanced = validate_advanced_config(&input.advanced)?;
    let name = input
        .name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("{username}@{host}"));

    Ok(ValidatedConnectionProfileInput {
        id: trim_optional(input.id.as_ref()),
        protocol: ConnectionProtocol::Ssh,
        name,
        group: trim_optional(input.group.as_ref()),
        host,
        port: input.port,
        username,
        credential_mode,
        credential_id,
        inline_auth_kind,
        inline_password,
        inline_password_touched,
        inline_private_key_path,
        inline_private_key_passphrase,
        inline_private_key_passphrase_touched,
        prompt_auth_kind,
        proxy,
        jump,
        advanced,
        rdp: None,
        vnc: None,
        uulan: None,
        telnet: None,
        serial: None,
        notes: trim_optional(input.notes.as_ref()),
    })
}

fn validate_rdp_profile_input(
    input: &ConnectionProfileInput,
    host: String,
    username: String,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let host = validate_rdp_line_value(host, "host")?;
    let username = validate_rdp_line_value(username, "username")?;
    let credential_mode = normalize_credential_mode(input);
    let inline_auth_kind = normalize_inline_auth_kind(input);
    let inline_password = trim_optional(input.inline_password.as_ref())
        .or_else(|| trim_optional(input.password.as_ref()));
    let inline_password_touched = input.inline_password_touched || inline_password.is_some();
    let credential_id = trim_optional(input.credential_id.as_ref());
    let existing_profile_id = trim_optional(input.id.as_ref())
        .or_else(|| trim_optional(input.source_connection_id.as_ref()));
    let (credential_id, inline_auth_kind, inline_password, inline_password_touched) =
        match credential_mode {
            ConnectionCredentialMode::Saved => {
                let Some(credential_id) = credential_id else {
                    return Err(AppError::new(
                        "connection_credential_missing",
                        "请选择保存的 RDP 密码凭据。",
                        "credential_id is empty",
                        true,
                    ));
                };
                (Some(credential_id), None, None, false)
            }
            ConnectionCredentialMode::Inline => {
                let auth_kind = inline_auth_kind.unwrap_or(ConnectionAuthKind::Password);
                if auth_kind != ConnectionAuthKind::Password {
                    return Err(AppError::new(
                        "rdp_credential_kind_unsupported",
                        "RDP 内置凭据仅支持密码。",
                        format!("inline_auth_kind={auth_kind:?}"),
                        true,
                    ));
                }
                if inline_password.is_none()
                    && (inline_password_touched || existing_profile_id.is_none())
                {
                    return Err(AppError::new(
                        "connection_password_missing",
                        "请填写 RDP 密码。",
                        "inline password is empty",
                        true,
                    ));
                }
                (
                    None,
                    Some(ConnectionAuthKind::Password),
                    inline_password,
                    inline_password_touched,
                )
            }
            ConnectionCredentialMode::Prompt => (None, None, None, false),
        };
    let rdp = validate_rdp_config(input.rdp.clone().unwrap_or_default())?;
    let name = input
        .name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("{username}@{host}"));

    Ok(ValidatedConnectionProfileInput {
        id: trim_optional(input.id.as_ref()),
        protocol: ConnectionProtocol::Rdp,
        name,
        group: trim_optional(input.group.as_ref()),
        host,
        port: input.port,
        username,
        credential_mode,
        credential_id,
        inline_auth_kind,
        inline_password,
        inline_password_touched,
        inline_private_key_path: None,
        inline_private_key_passphrase: None,
        inline_private_key_passphrase_touched: false,
        prompt_auth_kind: None,
        proxy: ConnectionProxyConfig::default(),
        jump: ConnectionJumpConfig::default(),
        advanced: ConnectionAdvancedConfig::default(),
        rdp: Some(rdp),
        vnc: None,
        uulan: None,
        telnet: None,
        serial: None,
        notes: trim_optional(input.notes.as_ref()),
    })
}

fn validate_viewer_profile_input(
    input: &ConnectionProfileInput,
    host: String,
    username: String,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let uulan = input.protocol == ConnectionProtocol::Uulan;
    let label = if uulan { "UULAN" } else { "VNC" };
    if uulan {
        UulanConfig::validate_endpoint(&host, input.port)?;
    }
    let host = validate_vnc_line_value(host, "host")?;
    let username = validate_vnc_line_value(username, "username")?;
    let credential_mode = normalize_credential_mode(input);
    let inline_auth_kind = normalize_inline_auth_kind(input);
    let inline_password = if uulan {
        input.inline_password.clone().filter(|v| !v.is_empty())
    } else {
        trim_optional(input.inline_password.as_ref())
            .or_else(|| trim_optional(input.password.as_ref()))
    };
    if uulan && credential_mode == ConnectionCredentialMode::Prompt {
        return Err(AppError::new(
            "connection_password_missing",
            "请为 UULAN 指定密码或密码凭据。",
            "password required",
            true,
        ));
    }
    let inline_password_touched = input.inline_password_touched || inline_password.is_some();
    let credential_id = trim_optional(input.credential_id.as_ref());
    let existing_profile_id = trim_optional(input.id.as_ref())
        .or_else(|| trim_optional(input.source_connection_id.as_ref()));
    let (credential_id, inline_auth_kind, inline_password, inline_password_touched) =
        match credential_mode {
            ConnectionCredentialMode::Saved => {
                let Some(credential_id) = credential_id else {
                    return Err(AppError::new(
                        "connection_credential_missing",
                        &format!("请选择保存的 {label} 密码凭据。"),
                        "credential_id is empty",
                        true,
                    ));
                };
                (Some(credential_id), None, None, false)
            }
            ConnectionCredentialMode::Inline => {
                let auth_kind = inline_auth_kind.unwrap_or(ConnectionAuthKind::Password);
                if auth_kind != ConnectionAuthKind::Password {
                    return Err(AppError::new(
                        if uulan {
                            "uulan_credential_kind_unsupported"
                        } else {
                            "vnc_credential_kind_unsupported"
                        },
                        &format!("{label} 内置凭据仅支持密码。"),
                        format!("inline_auth_kind={auth_kind:?}"),
                        true,
                    ));
                }
                if inline_password.is_none()
                    && (inline_password_touched || existing_profile_id.is_none())
                {
                    return Err(AppError::new(
                        "connection_password_missing",
                        &format!("请填写 {label} 密码。"),
                        "inline password is empty",
                        true,
                    ));
                }
                (
                    None,
                    Some(ConnectionAuthKind::Password),
                    inline_password,
                    inline_password_touched,
                )
            }
            ConnectionCredentialMode::Prompt => (None, None, None, false),
        };
    let (vnc, uulan) = if uulan {
        let config = input.uulan.clone().unwrap_or_default();
        config.validate()?;
        (None, Some(config))
    } else {
        (
            Some(validate_vnc_config(input.vnc.clone().unwrap_or_default())?),
            None,
        )
    };
    let name = input
        .name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            if uulan.is_some() {
                host.clone()
            } else {
                format!("{username}@{host}")
            }
        });

    Ok(ValidatedConnectionProfileInput {
        id: trim_optional(input.id.as_ref()),
        protocol: input.protocol.clone(),
        name,
        group: trim_optional(input.group.as_ref()),
        host,
        port: input.port,
        username: if uulan.is_some() {
            String::new()
        } else {
            username
        },
        credential_mode,
        credential_id,
        inline_auth_kind,
        inline_password,
        inline_password_touched,
        inline_private_key_path: None,
        inline_private_key_passphrase: None,
        inline_private_key_passphrase_touched: false,
        prompt_auth_kind: None,
        proxy: ConnectionProxyConfig::default(),
        jump: ConnectionJumpConfig::default(),
        advanced: ConnectionAdvancedConfig::default(),
        rdp: None,
        vnc,
        uulan,
        telnet: None,
        serial: None,
        notes: trim_optional(input.notes.as_ref()),
    })
}

fn validate_telnet_profile_input(
    input: &ConnectionProfileInput,
    host: String,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let telnet = input.telnet.clone().unwrap_or_default();
    let name = input
        .name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("Telnet {host}:{}", input.port));

    Ok(ValidatedConnectionProfileInput {
        id: trim_optional(input.id.as_ref()),
        protocol: ConnectionProtocol::Telnet,
        name,
        group: trim_optional(input.group.as_ref()),
        host,
        port: input.port,
        username: String::new(),
        credential_mode: ConnectionCredentialMode::Prompt,
        credential_id: None,
        inline_auth_kind: None,
        inline_password: None,
        inline_password_touched: false,
        inline_private_key_path: None,
        inline_private_key_passphrase: None,
        inline_private_key_passphrase_touched: false,
        prompt_auth_kind: None,
        proxy: ConnectionProxyConfig::default(),
        jump: ConnectionJumpConfig::default(),
        advanced: ConnectionAdvancedConfig::default(),
        rdp: None,
        vnc: None,
        uulan: None,
        telnet: Some(telnet),
        serial: None,
        notes: trim_optional(input.notes.as_ref()),
    })
}

fn validate_serial_profile_input(
    input: &ConnectionProfileInput,
    host: String,
) -> Result<ValidatedConnectionProfileInput, AppError> {
    let mut serial = input.serial.clone().unwrap_or_default();
    serial.port_name = trim_optional(Some(&serial.port_name)).unwrap_or(host);
    if serial.port_name.trim().is_empty() {
        return Err(AppError::new(
            "serial_port_missing",
            "请选择串口。",
            "serial port_name is empty",
            true,
        ));
    }
    if serial.baud_rate == 0 {
        return Err(AppError::new(
            "serial_baud_rate_invalid",
            "串口波特率无效。",
            "serial baud_rate is 0",
            true,
        ));
    }

    let name = input
        .name
        .as_ref()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("串口 {}", serial.port_name));

    Ok(ValidatedConnectionProfileInput {
        id: trim_optional(input.id.as_ref()),
        protocol: ConnectionProtocol::Serial,
        name,
        group: trim_optional(input.group.as_ref()),
        host: serial.port_name.clone(),
        port: 1,
        username: String::new(),
        credential_mode: ConnectionCredentialMode::Prompt,
        credential_id: None,
        inline_auth_kind: None,
        inline_password: None,
        inline_password_touched: false,
        inline_private_key_path: None,
        inline_private_key_passphrase: None,
        inline_private_key_passphrase_touched: false,
        prompt_auth_kind: None,
        proxy: ConnectionProxyConfig::default(),
        jump: ConnectionJumpConfig::default(),
        advanced: ConnectionAdvancedConfig::default(),
        rdp: None,
        vnc: None,
        uulan: None,
        telnet: None,
        serial: Some(serial),
        notes: trim_optional(input.notes.as_ref()),
    })
}

pub fn trim_optional(value: Option<&String>) -> Option<String> {
    value
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .map(ToOwned::to_owned)
}

pub fn validate_rdp_config(input: RdpConnectionConfig) -> Result<RdpConnectionConfig, AppError> {
    let display = validate_rdp_display(input.display)?;
    let resources = input.resources;
    let gateway = validate_rdp_gateway(input.gateway)?;
    let remote_app = validate_rdp_remote_app(input.remote_app)?;
    let runner = validate_rdp_runner(input.runner)?;
    let raw_rdp_settings = validate_raw_rdp_settings(input.raw_rdp_settings)?;
    let raw_runner_args = validate_raw_runner_args(input.raw_runner_args)?;

    Ok(RdpConnectionConfig {
        domain: validate_optional_rdp_line_value(trim_optional(input.domain.as_ref()), "domain")?,
        display,
        resources,
        gateway,
        remote_app,
        performance: input.performance,
        security: input.security,
        runner,
        raw_rdp_settings,
        raw_runner_args,
    })
}

fn validate_rdp_display(input: RdpDisplayConfig) -> Result<RdpDisplayConfig, AppError> {
    let width = validate_rdp_dimension(input.width, "width")?;
    let height = validate_rdp_dimension(input.height, "height")?;
    let use_multimon = input.use_multimon || matches!(input.mode, RdpDisplayMode::AllMonitors);

    Ok(RdpDisplayConfig {
        mode: input.mode,
        width,
        height,
        dynamic_resize: input.dynamic_resize,
        use_multimon,
    })
}

fn validate_rdp_dimension(value: Option<u16>, name: &str) -> Result<Option<u16>, AppError> {
    match value {
        Some(value) if value < 320 => Err(AppError::new(
            "rdp_display_dimension_invalid",
            "RDP 分辨率无效。",
            format!("{name}={value} is too small"),
            true,
        )),
        Some(value) if value > 16_384 => Err(AppError::new(
            "rdp_display_dimension_invalid",
            "RDP 分辨率无效。",
            format!("{name}={value} is too large"),
            true,
        )),
        other => Ok(other),
    }
}

fn validate_rdp_gateway(
    input: Option<RdpGatewayConfig>,
) -> Result<Option<RdpGatewayConfig>, AppError> {
    let Some(input) = input else {
        return Ok(None);
    };
    match input.mode {
        RdpGatewayMode::Disabled => Ok(None),
        RdpGatewayMode::Auto => Ok(Some(RdpGatewayConfig {
            mode: RdpGatewayMode::Auto,
            host: validate_optional_rdp_line_value(
                trim_optional(input.host.as_ref()),
                "gateway.host",
            )?,
            credential_source: input.credential_source,
        })),
        RdpGatewayMode::Explicit => {
            let host = validate_optional_rdp_line_value(
                trim_optional(input.host.as_ref()),
                "gateway.host",
            )?
            .ok_or_else(|| {
                AppError::new(
                    "rdp_gateway_host_missing",
                    "请填写 RDP 网关主机。",
                    "rdp gateway host is empty",
                    true,
                )
            })?;
            Ok(Some(RdpGatewayConfig {
                mode: RdpGatewayMode::Explicit,
                host: Some(host),
                credential_source: input.credential_source,
            }))
        }
    }
}

fn validate_rdp_remote_app(input: RdpRemoteAppConfig) -> Result<RdpRemoteAppConfig, AppError> {
    if !input.enabled {
        return Ok(RdpRemoteAppConfig::default());
    }
    let program = trim_optional(input.program.as_ref()).ok_or_else(|| {
        AppError::new(
            "rdp_remote_app_program_missing",
            "请填写 RemoteApp 程序路径。",
            "remote app program is empty",
            true,
        )
    })?;
    Ok(RdpRemoteAppConfig {
        enabled: true,
        program: Some(validate_rdp_line_value(program, "remote_app.program")?),
        working_dir: validate_optional_rdp_line_value(
            trim_optional(input.working_dir.as_ref()),
            "remote_app.working_dir",
        )?,
        args: validate_optional_rdp_line_value(
            trim_optional(input.args.as_ref()),
            "remote_app.args",
        )?,
    })
}

fn validate_rdp_runner(input: RdpRunnerConfig) -> Result<RdpRunnerConfig, AppError> {
    let custom_executable = validate_optional_rdp_line_value(
        trim_optional(input.custom_executable.as_ref()),
        "runner.custom_executable",
    )?;
    if input.render_mode == RdpRenderMode::Custom && custom_executable.is_none() {
        return Err(AppError::new(
            "rdp_custom_runner_missing",
            "请填写自定义 RDP 客户端路径。",
            "custom runner executable is empty",
            true,
        ));
    }

    Ok(RdpRunnerConfig {
        render_mode: input.render_mode,
        preferred_runner: input.preferred_runner,
        custom_executable,
        custom_args_template: validate_raw_runner_args(trim_optional(
            input.custom_args_template.as_ref(),
        ))?,
    })
}

fn validate_rdp_line_value(value: String, field: &str) -> Result<String, AppError> {
    if value.chars().any(|ch| ch.is_control()) {
        return Err(AppError::new(
            "rdp_field_invalid",
            "RDP 字段包含非法控制字符。",
            format!("{field} contains control character"),
            true,
        ));
    }
    Ok(value)
}

fn validate_optional_rdp_line_value(
    value: Option<String>,
    field: &str,
) -> Result<Option<String>, AppError> {
    value
        .map(|item| validate_rdp_line_value(item, field))
        .transpose()
}

pub fn validate_raw_rdp_settings(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = trim_optional(value.as_ref()) else {
        return Ok(None);
    };
    if raw.len() > 16 * 1024 {
        return Err(AppError::new(
            "rdp_raw_settings_invalid",
            "RDP 原始设置过长。",
            format!("raw_rdp_settings length={}", raw.len()),
            true,
        ));
    }
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.chars().any(|ch| ch.is_control()) {
            return Err(AppError::new(
                "rdp_raw_settings_invalid",
                "RDP 原始设置包含非法控制字符。",
                "raw rdp setting contains control character",
                true,
            ));
        }
        let lowered = line.to_ascii_lowercase();
        if lowered.starts_with("password") || lowered.contains("password 51:b:") {
            return Err(AppError::new(
                "rdp_raw_settings_secret_forbidden",
                "RDP 原始设置不能包含明文或加密密码字段。",
                "raw rdp setting contains password field",
                true,
            ));
        }
        let mut parts = line.splitn(3, ':');
        let key = parts.next().unwrap_or_default().trim();
        let kind = parts.next().unwrap_or_default().trim();
        if key.is_empty()
            || kind.len() != 1
            || !matches!(kind, "s" | "i" | "b")
            || parts.next().is_none()
        {
            return Err(AppError::new(
                "rdp_raw_settings_invalid",
                "RDP 原始设置格式无效。",
                format!("invalid raw rdp setting line={line}"),
                true,
            ));
        }
    }
    Ok(Some(raw))
}

pub fn validate_raw_runner_args(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = trim_optional(value.as_ref()) else {
        return Ok(None);
    };
    if raw.chars().any(|ch| ch.is_control()) {
        return Err(AppError::new(
            "rdp_runner_args_invalid",
            "RDP runner 参数包含非法控制字符。",
            "raw runner args contain control character",
            true,
        ));
    }
    let lowered = raw.to_ascii_lowercase();
    for forbidden in ["password", "passwd", "/p:", "/pass:", "--from-stdin"] {
        if lowered.contains(forbidden) {
            return Err(AppError::new(
                "rdp_runner_args_secret_forbidden",
                "RDP runner 参数不能包含密码字段。",
                format!("raw runner args contain {forbidden}"),
                true,
            ));
        }
    }
    Ok(Some(raw))
}

pub fn validate_vnc_config(input: VncConnectionConfig) -> Result<VncConnectionConfig, AppError> {
    let runner = validate_vnc_runner(input.runner)?;
    let raw_runner_args = validate_raw_vnc_runner_args(input.raw_runner_args)?;
    let performance = validate_vnc_performance(input.performance)?;

    Ok(VncConnectionConfig {
        display: input.display,
        input: input.input,
        performance,
        security: input.security,
        runner,
        raw_runner_args,
    })
}

fn validate_vnc_performance(input: VncPerformanceConfig) -> Result<VncPerformanceConfig, AppError> {
    if let Some(value) = input.quality_level {
        if value > 9 {
            return Err(AppError::new(
                "vnc_performance_invalid",
                "VNC 图像质量等级无效。",
                format!("quality_level={value}"),
                true,
            ));
        }
    }
    if let Some(value) = input.compression_level {
        if value > 9 {
            return Err(AppError::new(
                "vnc_performance_invalid",
                "VNC 压缩等级无效。",
                format!("compression_level={value}"),
                true,
            ));
        }
    }
    Ok(input)
}

fn validate_vnc_runner(input: VncRunnerConfig) -> Result<VncRunnerConfig, AppError> {
    let custom_executable = validate_optional_vnc_line_value(
        trim_optional(input.custom_executable.as_ref()),
        "runner.custom_executable",
    )?;
    if input.render_mode == VncRenderMode::Custom && custom_executable.is_none() {
        return Err(AppError::new(
            "vnc_custom_runner_missing",
            "请填写自定义 VNC 客户端路径。",
            "custom runner executable is empty",
            true,
        ));
    }

    Ok(VncRunnerConfig {
        render_mode: input.render_mode,
        preferred_runner: input.preferred_runner,
        custom_executable,
        custom_args_template: validate_raw_vnc_runner_args(trim_optional(
            input.custom_args_template.as_ref(),
        ))?,
    })
}

fn validate_vnc_line_value(value: String, field: &str) -> Result<String, AppError> {
    if value.chars().any(|ch| ch.is_control()) {
        return Err(AppError::new(
            "vnc_field_invalid",
            "VNC 字段包含非法控制字符。",
            format!("{field} contains control character"),
            true,
        ));
    }
    Ok(value)
}

fn validate_optional_vnc_line_value(
    value: Option<String>,
    field: &str,
) -> Result<Option<String>, AppError> {
    value
        .map(|item| validate_vnc_line_value(item, field))
        .transpose()
}

pub fn validate_raw_vnc_runner_args(value: Option<String>) -> Result<Option<String>, AppError> {
    let Some(raw) = trim_optional(value.as_ref()) else {
        return Ok(None);
    };
    if raw.chars().any(|ch| ch.is_control()) {
        return Err(AppError::new(
            "vnc_runner_args_invalid",
            "VNC runner 参数包含非法控制字符。",
            "raw runner args contain control character",
            true,
        ));
    }
    let lowered = raw.to_ascii_lowercase();
    for forbidden in [
        "password",
        "passwd",
        "passphrase",
        "--passwd",
        "--password",
        "-password",
        "-passwd",
        "vnc_password",
    ] {
        if lowered.contains(forbidden) {
            return Err(AppError::new(
                "vnc_runner_args_secret_forbidden",
                "VNC runner 参数不能包含密码字段。",
                format!("raw runner args contain {forbidden}"),
                true,
            ));
        }
    }
    Ok(Some(raw))
}

fn validate_proxy_config(input: &ConnectionProxyConfig) -> Result<ConnectionProxyConfig, AppError> {
    if input.kind == ConnectionProxyKind::None {
        return Ok(ConnectionProxyConfig::default());
    }

    let host = trim_optional(input.host.as_ref()).ok_or_else(|| {
        AppError::new(
            "connection_proxy_host_missing",
            "请填写代理主机。",
            "proxy host is empty",
            true,
        )
    })?;
    let port = input.port.filter(|port| *port > 0).ok_or_else(|| {
        AppError::new(
            "connection_proxy_port_invalid",
            "代理端口无效。",
            "proxy port is empty or 0",
            true,
        )
    })?;

    Ok(ConnectionProxyConfig {
        kind: input.kind.clone(),
        host: Some(host),
        port: Some(port),
        username: trim_optional(input.username.as_ref()),
        password: trim_optional(input.password.as_ref()),
    })
}

fn validate_jump_config(input: &ConnectionJumpConfig) -> Result<ConnectionJumpConfig, AppError> {
    match input.kind {
        ConnectionJumpKind::None => Ok(ConnectionJumpConfig::default()),
        ConnectionJumpKind::SshJump => {
            let jump_connection_id =
                trim_optional(input.jump_connection_id.as_ref()).ok_or_else(|| {
                    AppError::new(
                        "connection_jump_missing",
                        "请选择 SSH 跳板机连接。",
                        "jump_connection_id is empty",
                        true,
                    )
                })?;

            Ok(ConnectionJumpConfig {
                kind: ConnectionJumpKind::SshJump,
                jump_connection_id: Some(jump_connection_id),
            })
        }
    }
}

fn validate_advanced_config(
    input: &ConnectionAdvancedConfig,
) -> Result<ConnectionAdvancedConfig, AppError> {
    if input.connect_timeout_ms < 1_000 || input.connect_timeout_ms > 300_000 {
        return Err(AppError::new(
            "connection_connect_timeout_invalid",
            "连接超时时间无效。",
            format!("connect_timeout_ms={}", input.connect_timeout_ms),
            true,
        ));
    }
    if input.auth_timeout_ms < 1_000 || input.auth_timeout_ms > 300_000 {
        return Err(AppError::new(
            "connection_auth_timeout_invalid",
            "认证超时时间无效。",
            format!("auth_timeout_ms={}", input.auth_timeout_ms),
            true,
        ));
    }
    if input.keepalive_interval_ms < 5_000 || input.keepalive_interval_ms > 600_000 {
        return Err(AppError::new(
            "connection_keepalive_invalid",
            "心跳间隔无效。",
            format!("keepalive_interval_ms={}", input.keepalive_interval_ms),
            true,
        ));
    }

    let terminal_encoding = normalize_terminal_encoding(&input.terminal_encoding)?;

    Ok(ConnectionAdvancedConfig {
        connect_timeout_ms: input.connect_timeout_ms,
        auth_timeout_ms: input.auth_timeout_ms,
        keepalive_interval_ms: input.keepalive_interval_ms,
        terminal_encoding,
        x11_forwarding: crate::terminal::x11::validate_config(&input.x11_forwarding)?,
    })
}

fn normalize_credential_mode(input: &ConnectionProfileInput) -> ConnectionCredentialMode {
    if input.auth_kind.is_some() {
        return ConnectionCredentialMode::Inline;
    }
    input.credential_mode.clone()
}

fn normalize_inline_auth_kind(input: &ConnectionProfileInput) -> Option<ConnectionAuthKind> {
    input
        .inline_auth_kind
        .clone()
        .or_else(|| input.auth_kind.clone())
}

fn migrate_profile(mut profile: ConnectionProfile) -> ConnectionProfile {
    if profile.auth_kind.is_some() {
        let auth_kind = profile
            .auth_kind
            .clone()
            .unwrap_or(ConnectionAuthKind::Password);
        profile.credential_mode = ConnectionCredentialMode::Inline;
        profile.inline_auth_kind = Some(auth_kind.clone());
        match auth_kind {
            ConnectionAuthKind::Password => {
                profile.inline_password = trim_optional(profile.password.as_ref());
                profile.inline_private_key_path = None;
                profile.inline_private_key_passphrase = None;
            }
            ConnectionAuthKind::PrivateKey => {
                profile.inline_password = None;
                profile.inline_private_key_path = trim_optional(profile.private_key_path.as_ref());
                profile.inline_private_key_passphrase =
                    trim_optional(profile.private_key_passphrase.as_ref());
            }
        }
        profile.credential_id = None;
        profile.prompt_auth_kind = None;
    }
    strip_legacy_profile_fields(profile)
}

fn strip_legacy_profile_fields(mut profile: ConnectionProfile) -> ConnectionProfile {
    profile.auth_kind = None;
    profile.password = None;
    profile.private_key_path = None;
    profile.private_key_passphrase = None;
    profile
}

fn default_true() -> bool {
    true
}

fn default_credential_mode() -> ConnectionCredentialMode {
    ConnectionCredentialMode::Inline
}

fn default_terminal_encoding() -> String {
    "utf-8".to_string()
}

pub(crate) const SUPPORTED_TERMINAL_ENCODINGS: &[&str] = &[
    "utf-8",
    "gbk",
    "gb18030",
    "big5",
    "euc-jp",
    "iso-2022-jp",
    "shift-jis",
    "euc-kr",
];

pub(crate) fn normalize_terminal_encoding(value: &str) -> Result<String, AppError> {
    let normalized = value.trim().to_ascii_lowercase().replace('_', "-");
    let normalized = if normalized.is_empty() {
        default_terminal_encoding()
    } else {
        normalized
    };

    if SUPPORTED_TERMINAL_ENCODINGS.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::new(
            "connection_terminal_encoding_invalid",
            "终端显示编码无效。",
            format!("terminal_encoding={normalized}"),
            true,
        ))
    }
}

pub const REMOTE_SYSTEM_PROBE_COMMAND: &str =
    "cat /etc/os-release 2>/dev/null || uname -s 2>/dev/null || true";

pub fn parse_remote_system_probe(output: &[u8]) -> ConnectionRemoteSystemInfo {
    let text = String::from_utf8_lossy(output);
    let mut info = ConnectionRemoteSystemInfo::default();
    let mut saw_os_release_key = false;

    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }

        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        saw_os_release_key = true;
        let value = normalize_os_release_value(value);
        match key {
            "ID" => info.os_id = normalize_remote_os_id(&value),
            "NAME" => info.os_name = trim_string(&value),
            "VERSION_ID" => info.os_version = trim_string(&value),
            _ => {}
        }
    }

    if info.os_id.is_none() && !saw_os_release_key {
        info.os_id = text
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .and_then(normalize_remote_os_id);
    }

    info
}

fn normalize_os_release_value(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2 {
        let first = trimmed.as_bytes()[0];
        let last = trimmed.as_bytes()[trimmed.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return trimmed[1..trimmed.len() - 1]
                .replace("\\\"", "\"")
                .replace("\\'", "'")
                .replace("\\\\", "\\");
        }
    }
    trimmed.to_string()
}

fn normalize_remote_os_id(value: &str) -> Option<String> {
    let normalized = value.trim().to_ascii_lowercase().replace([' ', '_'], "-");
    let normalized = normalized.trim_matches('-');
    if normalized.is_empty() {
        return None;
    }

    Some(
        match normalized {
            "centos-linux" => "centos",
            "red-hat-enterprise-linux" => "rhel",
            "darwin" => "macos",
            other => other,
        }
        .to_string(),
    )
}

fn trim_string(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::{
        parse_remote_system_probe, validate_profile_input, ConnectionAdvancedConfig,
        ConnectionAuthKind, ConnectionCredentialMode, ConnectionJumpConfig, ConnectionJumpKind,
        ConnectionProfileInput, ConnectionProtocol, ConnectionProxyConfig, ConnectionProxyKind,
        ConnectionRemoteSystemInfo, ConnectionStore, RdpConnectionConfig, RdpGatewayConfig,
        RdpGatewayMode, SerialConnectionConfig, TelnetConnectionConfig, VncConnectionConfig,
        X11ForwardingConfig,
    };
    use crate::terminal::serial::{SerialBackspaceMode, SerialDataBits};
    use crate::terminal::telnet::{TelnetBackspaceMode, TelnetEnterMode};

    fn password_input() -> ConnectionProfileInput {
        ConnectionProfileInput {
            id: None,
            source_connection_id: None,
            protocol: ConnectionProtocol::Ssh,
            name: None,
            group: Some(" 生产 ".to_string()),
            host: "  example.com  ".to_string(),
            port: 22,
            username: "  root  ".to_string(),
            credential_mode: ConnectionCredentialMode::Inline,
            credential_id: None,
            inline_auth_kind: Some(ConnectionAuthKind::Password),
            inline_password: Some("secret".to_string()),
            inline_password_touched: true,
            inline_private_key_path: None,
            inline_private_key_passphrase: None,
            inline_private_key_passphrase_touched: false,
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
            is_favorite: None,
            last_connected_at: None,
            remote_os_id: None,
            remote_os_name: None,
            remote_os_version: None,
            auth_kind: None,
            password: None,
            private_key_path: None,
            private_key_passphrase: None,
        }
    }

    fn rdp_input() -> ConnectionProfileInput {
        ConnectionProfileInput {
            protocol: ConnectionProtocol::Rdp,
            port: 3389,
            username: " administrator ".to_string(),
            inline_password: Some("ssh-secret-ignored".to_string()),
            inline_password_touched: true,
            rdp: Some(RdpConnectionConfig {
                domain: Some(" CORP ".to_string()),
                gateway: Some(RdpGatewayConfig {
                    mode: RdpGatewayMode::Explicit,
                    host: Some(" gw.example.com ".to_string()),
                    ..RdpGatewayConfig::default()
                }),
                ..RdpConnectionConfig::default()
            }),
            ..password_input()
        }
    }

    fn vnc_input() -> ConnectionProfileInput {
        ConnectionProfileInput {
            protocol: ConnectionProtocol::Vnc,
            port: 5900,
            username: " user ".to_string(),
            vnc: Some(VncConnectionConfig::default()),
            ..password_input()
        }
    }

    #[test]
    fn validation_trims_fields_and_defaults_name() {
        let validated = validate_profile_input(&password_input()).unwrap();

        assert_eq!(validated.name, "root@example.com");
        assert_eq!(validated.group, Some("生产".to_string()));
        assert_eq!(validated.host, "example.com");
        assert_eq!(validated.username, "root");
        assert_eq!(validated.port, 22);
    }

    #[test]
    fn validation_rejects_blank_host() {
        let input = ConnectionProfileInput {
            host: "  ".to_string(),
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_host_missing");
    }

    #[test]
    fn validation_rejects_missing_inline_password() {
        let input = ConnectionProfileInput {
            inline_password: Some(" ".to_string()),
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_password_missing");
    }

    #[test]
    fn validation_rejects_missing_saved_credential() {
        let input = ConnectionProfileInput {
            credential_mode: ConnectionCredentialMode::Saved,
            credential_id: Some(" ".to_string()),
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_credential_missing");
    }

    #[test]
    fn validation_prompt_mode_does_not_require_secret() {
        let input = ConnectionProfileInput {
            credential_mode: ConnectionCredentialMode::Prompt,
            inline_password: None,
            prompt_auth_kind: Some(ConnectionAuthKind::PrivateKey),
            ..password_input()
        };

        let validated = validate_profile_input(&input).unwrap();

        assert_eq!(validated.credential_mode, ConnectionCredentialMode::Prompt);
        assert_eq!(
            validated.prompt_auth_kind,
            Some(ConnectionAuthKind::PrivateKey)
        );
        assert_eq!(validated.inline_password, None);
    }

    #[test]
    fn validation_rejects_invalid_proxy() {
        let input = ConnectionProfileInput {
            proxy: ConnectionProxyConfig {
                kind: ConnectionProxyKind::Socks5,
                host: Some(" ".to_string()),
                port: Some(1080),
                username: None,
                password: None,
            },
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_proxy_host_missing");
    }

    #[test]
    fn validation_accepts_proxy_and_advanced() {
        let input = ConnectionProfileInput {
            proxy: ConnectionProxyConfig {
                kind: ConnectionProxyKind::HttpConnect,
                host: Some("  proxy.local ".to_string()),
                port: Some(8080),
                username: Some(" user ".to_string()),
                password: Some(" pass ".to_string()),
            },
            advanced: ConnectionAdvancedConfig {
                connect_timeout_ms: 10_000,
                auth_timeout_ms: 20_000,
                keepalive_interval_ms: 30_000,
                terminal_encoding: "gbk".to_string(),
                x11_forwarding: X11ForwardingConfig::default(),
            },
            ..password_input()
        };

        let validated = validate_profile_input(&input).unwrap();

        assert_eq!(validated.proxy.host, Some("proxy.local".to_string()));
        assert_eq!(validated.proxy.username, Some("user".to_string()));
        assert_eq!(validated.advanced.auth_timeout_ms, 20_000);
        assert_eq!(validated.advanced.terminal_encoding, "gbk");
    }

    #[test]
    fn validation_rejects_invalid_terminal_encoding() {
        let input = ConnectionProfileInput {
            advanced: ConnectionAdvancedConfig {
                terminal_encoding: "utf-16".to_string(),
                ..ConnectionAdvancedConfig::default()
            },
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_terminal_encoding_invalid");
    }

    #[test]
    fn validation_rejects_missing_jump_connection() {
        let input = ConnectionProfileInput {
            jump: ConnectionJumpConfig {
                kind: ConnectionJumpKind::SshJump,
                jump_connection_id: Some(" ".to_string()),
            },
            ..password_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "connection_jump_missing");
    }

    #[test]
    fn validation_accepts_ssh_jump_connection() {
        let input = ConnectionProfileInput {
            jump: ConnectionJumpConfig {
                kind: ConnectionJumpKind::SshJump,
                jump_connection_id: Some("  conn-bastion-001 ".to_string()),
            },
            ..password_input()
        };

        let validated = validate_profile_input(&input).unwrap();

        assert_eq!(validated.jump.kind, ConnectionJumpKind::SshJump);
        assert_eq!(
            validated.jump.jump_connection_id,
            Some("conn-bastion-001".to_string())
        );
    }

    #[test]
    fn validation_accepts_rdp_and_clears_ssh_only_fields() {
        let validated = validate_profile_input(&rdp_input()).unwrap();

        assert_eq!(validated.protocol, ConnectionProtocol::Rdp);
        assert_eq!(validated.port, 3389);
        assert_eq!(validated.username, "administrator");
        assert_eq!(validated.credential_mode, ConnectionCredentialMode::Inline);
        assert_eq!(
            validated.inline_auth_kind,
            Some(ConnectionAuthKind::Password)
        );
        assert_eq!(
            validated.inline_password,
            Some("ssh-secret-ignored".to_string())
        );
        assert_eq!(validated.proxy, ConnectionProxyConfig::default());
        assert_eq!(validated.jump, ConnectionJumpConfig::default());
        assert_eq!(
            validated.rdp.as_ref().and_then(|rdp| rdp.domain.as_deref()),
            Some("CORP")
        );
        assert_eq!(
            validated
                .rdp
                .as_ref()
                .and_then(|rdp| rdp.gateway.as_ref())
                .and_then(|gateway| gateway.host.as_deref()),
            Some("gw.example.com")
        );
    }

    #[test]
    fn validation_accepts_vnc_and_clears_ssh_only_fields() {
        let validated = validate_profile_input(&vnc_input()).unwrap();

        assert_eq!(validated.protocol, ConnectionProtocol::Vnc);
        assert_eq!(validated.port, 5900);
        assert_eq!(validated.username, "user");
        assert_eq!(validated.credential_mode, ConnectionCredentialMode::Inline);
        assert_eq!(
            validated.inline_auth_kind,
            Some(ConnectionAuthKind::Password)
        );
        assert_eq!(validated.proxy, ConnectionProxyConfig::default());
        assert_eq!(validated.jump, ConnectionJumpConfig::default());
        assert!(validated.rdp.is_none());
        assert!(validated.vnc.is_some());
    }

    #[test]
    fn validation_accepts_telnet_and_clears_ssh_only_fields() {
        let input = ConnectionProfileInput {
            protocol: ConnectionProtocol::Telnet,
            host: " 192.0.2.30 ".to_string(),
            port: 23,
            username: "ignored".to_string(),
            telnet: Some(TelnetConnectionConfig {
                enter_mode: TelnetEnterMode::Cr,
                backspace_mode: TelnetBackspaceMode::CtrlH,
            }),
            ..password_input()
        };

        let validated = validate_profile_input(&input).unwrap();

        assert_eq!(validated.protocol, ConnectionProtocol::Telnet);
        assert_eq!(validated.name, "Telnet 192.0.2.30:23");
        assert_eq!(validated.username, "");
        assert_eq!(validated.credential_mode, ConnectionCredentialMode::Prompt);
        assert!(validated.inline_auth_kind.is_none());
        assert!(validated.inline_password.is_none());
        assert_eq!(validated.proxy, ConnectionProxyConfig::default());
        assert_eq!(validated.jump, ConnectionJumpConfig::default());
        assert_eq!(
            validated.telnet.as_ref().map(|item| item.enter_mode),
            Some(TelnetEnterMode::Cr)
        );
    }

    #[test]
    fn validation_accepts_serial_and_uses_port_name_as_host() {
        let input = ConnectionProfileInput {
            protocol: ConnectionProtocol::Serial,
            host: "COM3".to_string(),
            port: 1,
            username: "ignored".to_string(),
            serial: Some(SerialConnectionConfig {
                port_name: " COM4 ".to_string(),
                baud_rate: 115_200,
                data_bits: SerialDataBits::Seven,
                backspace_mode: SerialBackspaceMode::CtrlH,
                ..SerialConnectionConfig::default()
            }),
            ..password_input()
        };

        let validated = validate_profile_input(&input).unwrap();

        assert_eq!(validated.protocol, ConnectionProtocol::Serial);
        assert_eq!(validated.name, "串口 COM4");
        assert_eq!(validated.host, "COM4");
        assert_eq!(validated.port, 1);
        assert_eq!(validated.username, "");
        assert_eq!(validated.credential_mode, ConnectionCredentialMode::Prompt);
        assert!(validated.inline_auth_kind.is_none());
        assert_eq!(validated.proxy, ConnectionProxyConfig::default());
        assert_eq!(
            validated.serial.as_ref().map(|item| item.baud_rate),
            Some(115_200)
        );
    }

    #[test]
    fn validation_rejects_vnc_private_key_credentials() {
        let input = ConnectionProfileInput {
            inline_auth_kind: Some(ConnectionAuthKind::PrivateKey),
            inline_password: None,
            inline_private_key_path: Some("~/.ssh/id_ed25519".to_string()),
            ..vnc_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "vnc_credential_kind_unsupported");
    }

    #[test]
    fn validation_rejects_vnc_runner_secret_args() {
        let input = ConnectionProfileInput {
            vnc: Some(VncConnectionConfig {
                raw_runner_args: Some("--password abc".to_string()),
                ..VncConnectionConfig::default()
            }),
            ..vnc_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "vnc_runner_args_secret_forbidden");
    }

    #[test]
    fn validation_rejects_rdp_private_key_credentials() {
        let input = ConnectionProfileInput {
            inline_auth_kind: Some(ConnectionAuthKind::PrivateKey),
            inline_password: None,
            inline_private_key_path: Some("~/.ssh/id_ed25519".to_string()),
            ..rdp_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "rdp_credential_kind_unsupported");
    }

    #[test]
    fn validation_rejects_raw_rdp_password_setting() {
        let input = ConnectionProfileInput {
            rdp: Some(RdpConnectionConfig {
                raw_rdp_settings: Some("password 51:b:abc".to_string()),
                ..RdpConnectionConfig::default()
            }),
            ..rdp_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "rdp_raw_settings_secret_forbidden");
    }

    #[test]
    fn validation_rejects_rdp_line_injection_fields() {
        let input = ConnectionProfileInput {
            username: "administrator\r\npassword 51:b:abc".to_string(),
            ..rdp_input()
        };

        let error = validate_profile_input(&input).unwrap_err();

        assert_eq!(error.code, "rdp_field_invalid");
    }

    #[test]
    fn store_upsert_persists_and_loads_profiles() {
        let path = temp_store_path("roundtrip");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();

        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();

        let reloaded = ConnectionStore::load(path.clone()).unwrap();
        let profiles = reloaded.list();

        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, saved.id);
        assert_eq!(profiles[0].name, "root@example.com");
        assert_eq!(profiles[0].created_at, "2026-06-05T09:30:00+08:00");
        assert_eq!(profiles[0].auth_kind, None);

        let _ = fs::remove_file(path);
    }

    #[test]
    fn store_delete_removes_profile_and_persists() {
        let path = temp_store_path("delete");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();

        store.delete(&saved.id).unwrap();

        let reloaded = ConnectionStore::load(path.clone()).unwrap();
        assert!(reloaded.list().is_empty());

        let _ = fs::remove_file(path);
    }

    #[test]
    fn store_update_preserves_created_at_and_refreshes_updated_at() {
        let path = temp_store_path("update");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();

        let updated = store
            .upsert(
                ConnectionProfileInput {
                    id: Some(saved.id.clone()),
                    name: Some("prod".to_string()),
                    ..password_input()
                },
                "2026-06-05T09:45:00+08:00",
            )
            .unwrap();

        assert_eq!(updated.id, saved.id);
        assert_eq!(updated.name, "prod");
        assert_eq!(updated.created_at, "2026-06-05T09:30:00+08:00");
        assert_eq!(updated.updated_at, "2026-06-05T09:45:00+08:00");
        assert_eq!(store.list().len(), 1);

        let _ = fs::remove_file(path);
    }

    #[test]
    fn store_tracks_favorite_and_last_connected_at() {
        let path = temp_store_path("activity");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();

        let favorited = store
            .set_favorite(&saved.id, true, "2026-06-05T09:35:00+08:00")
            .unwrap();
        assert!(favorited.is_favorite);
        assert_eq!(favorited.last_connected_at, None);

        let connected = store
            .mark_connected(&saved.id, "2026-06-05T09:40:00+08:00")
            .unwrap();
        assert!(connected.is_favorite);
        assert_eq!(
            connected.last_connected_at,
            Some("2026-06-05T09:40:00+08:00".to_string())
        );

        let reloaded = ConnectionStore::load(path.clone()).unwrap();
        let profile = reloaded.get(&saved.id).unwrap();
        assert!(profile.is_favorite);
        assert_eq!(
            profile.last_connected_at,
            Some("2026-06-05T09:40:00+08:00".to_string())
        );

        let _ = fs::remove_file(path);
    }

    #[test]
    fn parse_remote_system_probe_reads_ubuntu_os_release() {
        let info = parse_remote_system_probe(
            br#"NAME="Ubuntu"
ID=ubuntu
VERSION_ID="22.04"
"#,
        );

        assert_eq!(info.os_id, Some("ubuntu".to_string()));
        assert_eq!(info.os_name, Some("Ubuntu".to_string()));
        assert_eq!(info.os_version, Some("22.04".to_string()));
    }

    #[test]
    fn parse_remote_system_probe_reads_centos7_os_release() {
        let info = parse_remote_system_probe(
            br#"NAME="CentOS Linux"
VERSION_ID="7"
ID="centos"
"#,
        );

        assert_eq!(info.os_id, Some("centos".to_string()));
        assert_eq!(info.os_name, Some("CentOS Linux".to_string()));
        assert_eq!(info.os_version, Some("7".to_string()));
    }

    #[test]
    fn store_updates_remote_system_and_persists() {
        let path = temp_store_path("remote-system");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();

        let updated = store
            .update_remote_system(
                &saved.id,
                ConnectionRemoteSystemInfo {
                    os_id: Some("ubuntu".to_string()),
                    os_name: Some("Ubuntu".to_string()),
                    os_version: Some("22.04".to_string()),
                },
                "2026-06-05T09:45:00+08:00",
            )
            .unwrap();

        assert_eq!(updated.remote_os_id, Some("ubuntu".to_string()));
        assert_eq!(updated.remote_os_name, Some("Ubuntu".to_string()));
        assert_eq!(updated.remote_os_version, Some("22.04".to_string()));

        let reloaded = ConnectionStore::load(path.clone()).unwrap();
        let profile = reloaded.get(&saved.id).unwrap();
        assert_eq!(profile.remote_os_id, Some("ubuntu".to_string()));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn store_upsert_preserves_remote_system_for_same_target() {
        let path = temp_store_path("remote-system-preserve");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();
        store
            .update_remote_system(
                &saved.id,
                ConnectionRemoteSystemInfo {
                    os_id: Some("centos".to_string()),
                    os_name: Some("CentOS Linux".to_string()),
                    os_version: Some("7".to_string()),
                },
                "2026-06-05T09:35:00+08:00",
            )
            .unwrap();

        let updated = store
            .upsert(
                ConnectionProfileInput {
                    id: Some(saved.id.clone()),
                    name: Some("renamed".to_string()),
                    ..password_input()
                },
                "2026-06-05T09:40:00+08:00",
            )
            .unwrap();

        assert_eq!(updated.remote_os_id, Some("centos".to_string()));
        assert_eq!(updated.remote_os_version, Some("7".to_string()));

        let _ = fs::remove_file(path);
    }

    #[test]
    fn store_upsert_clears_remote_system_when_target_changes() {
        let path = temp_store_path("remote-system-clear");
        let _ = fs::remove_file(&path);
        let mut store = ConnectionStore::load(path.clone()).unwrap();
        let saved = store
            .upsert(password_input(), "2026-06-05T09:30:00+08:00")
            .unwrap();
        store
            .update_remote_system(
                &saved.id,
                ConnectionRemoteSystemInfo {
                    os_id: Some("ubuntu".to_string()),
                    os_name: Some("Ubuntu".to_string()),
                    os_version: Some("22.04".to_string()),
                },
                "2026-06-05T09:35:00+08:00",
            )
            .unwrap();

        let updated = store
            .upsert(
                ConnectionProfileInput {
                    id: Some(saved.id.clone()),
                    host: "other.example.com".to_string(),
                    ..password_input()
                },
                "2026-06-05T09:40:00+08:00",
            )
            .unwrap();

        assert_eq!(updated.remote_os_id, None);
        assert_eq!(updated.remote_os_name, None);
        assert_eq!(updated.remote_os_version, None);

        let _ = fs::remove_file(path);
    }

    #[test]
    fn load_migrates_legacy_auth_fields_to_inline_mode() {
        let path = temp_store_path("legacy");
        let _ = fs::remove_file(&path);
        fs::write(
            &path,
            r#"{
  "version": 1,
  "profiles": [{
    "id": "old",
    "name": "old",
    "host": "example.com",
    "port": 22,
    "username": "root",
    "auth_kind": "password",
    "password": "secret",
    "private_key_path": "C:/old",
    "private_key_passphrase": "old",
    "notes": null,
    "created_at": "1",
    "updated_at": "1"
  }]
}"#,
        )
        .unwrap();

        let store = ConnectionStore::load(path.clone()).unwrap();
        let profile = store.get("old").unwrap();

        assert_eq!(profile.credential_mode, ConnectionCredentialMode::Inline);
        assert_eq!(profile.inline_auth_kind, Some(ConnectionAuthKind::Password));
        assert_eq!(profile.inline_password, Some("secret".to_string()));
        assert_eq!(profile.inline_private_key_path, None);
        assert_eq!(profile.password, None);

        let _ = fs::remove_file(path);
    }

    fn temp_store_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "mxterm-connections-{name}-{}.json",
            uuid::Uuid::new_v4()
        ))
    }
}
