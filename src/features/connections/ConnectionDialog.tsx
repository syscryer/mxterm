import { t, getLanguage } from "../../shared/i18n/language";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  Cable,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Monitor,
  MonitorPlay,
  RefreshCw,
  Terminal,
  TerminalSquare,
  X,
} from "lucide-react";
import { FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { UulanDevicePicker, UulanVideoSettings, useUulanDevices, validUulanBitrate } from "./UulanSettings";
import { AppSelect } from "../../shared/ui/AppSelect";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { usernameInputAttributes } from "../../shared/ui/inputAttributes";
import {
  connectionRevealInlineSecret,
  rdpTestRunner,
  serialListPorts,
  vncTestRunner,
} from "../../shared/tauri/commands";
import {
  getPlatformCapabilities,
  resolveDesktopPlatform,
} from "../../shared/tauri/platformCapabilities";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import type {
  ConnectionAuthKind,
  ConnectionCredentialMode,
  ConnectionProtocol,
  ConnectionProfile,
  ConnectionProfileInput,
  ConnectionProxyKind,
  ConnectionTerminalEncoding,
  CredentialProfile,
  HostKeyInfo,
  RdpAudioMode,
  RdpCertificatePolicy,
  RdpConnectionConfig,
  RdpDisplayMode,
  RdpGatewayMode,
  RdpNetworkLevelAuthentication,
  RdpPerformancePreset,
  RdpRenderMode,
  SerialConnectionConfig,
  VncConnectionConfig,
  VncPerformancePreset,
  VncRenderMode,
  VncScaleMode,
} from "./connectionTypes";
import {
  defaultAdvancedConfig,
  defaultJumpConfig,
  defaultProxyConfig,
  defaultRdpConfig,
  defaultSerialConfig,
  defaultTelnetConfig,
  defaultVncConfig,
  defaultUulanConfig,
  defaultRdpExternalRunnerForPlatform,
  formatRdpRunnerKind,
  formatVncRunnerKind,
  normalizeTerminalEncoding,
  normalizeX11ForwardingConfig,
  rdpExternalModeLabelForPlatform,
  rdpExternalModeNoteForPlatform,
  terminalEncodingOptions,
  vncPerformancePresetDefaults,
} from "./connectionTypes";
import {
  parseHostKeyError,
  type ParsedHostKeyError,
} from "./hostKeyErrors";
import type {
  CharacterBackspaceMode,
  SerialDataBits,
  SerialFlowControl,
  SerialParity,
  SerialPortEntry,
  SerialStopBits,
  TelnetEnterMode,
} from "../terminal/characterSessionTypes";

interface ConnectionDialogProps {
  connection: ConnectionProfile | null;
  connections: ConnectionProfile[];
  credentials: CredentialProfile[];
  defaultGroup?: string | null;
  duplicate?: boolean;
  groups: ConnectionDialogGroup[];
  allowPasswordReveal: boolean;
  open: boolean;
  onClose: () => void;
  onDelete: (connection: ConnectionProfile) => Promise<void>;
  onManageCredentials: () => void;
  onSave: (input: ConnectionProfileInput) => Promise<void>;
  onTest: (input: ConnectionProfileInput) => Promise<void>;
  onTrustHostKey: (hostKey: HostKeyInfo) => Promise<void>;
}

interface ConnectionDialogGroup {
  id: string;
  name: string;
  parentId?: string | null;
}

interface GroupOption {
  label: string;
  value: string;
}

type ConnectionDialogTab = "basic" | "proxy" | "rdp" | "vnc" | "uulan" | "advanced";
type ConnectionTestState = "idle" | "running" | "success" | "error" | "host-key";
type ConnectionNetworkPathMode = "direct" | "proxy" | "ssh_jump";

interface DialogFeedback {
  detail: string;
  hostKey?: HostKeyInfo | null;
  hostKeyDecision?: ParsedHostKeyError["decision"] | null;
  oldHostKeyFingerprint?: string | null;
  title: string;
  rawMessage?: string | null;
}

const emptyForm: ConnectionProfileInput = {
  protocol: "ssh",
  name: "",
  group: "",
  host: "",
  port: 22,
  username: "",
  credential_mode: "inline",
  credential_id: "",
  inline_auth_kind: "password",
  inline_password: "",
  inline_password_touched: false,
  inline_private_key_path: "",
  inline_private_key_passphrase: "",
  inline_private_key_passphrase_touched: false,
  prompt_auth_kind: "password",
  jump: defaultJumpConfig,
  proxy: defaultProxyConfig,
  advanced: defaultAdvancedConfig,
  rdp: defaultRdpConfig,
  vnc: defaultVncConfig,
  telnet: defaultTelnetConfig,
  serial: defaultSerialConfig,
  notes: "",
};

const protocolDefaultPorts = {
  ssh: 22,
  rdp: 3389,
  uulan: 47800,
  vnc: 5900,
  telnet: 23,
  serial: 1,
} as const;

const protocolOptions: Array<{
  icon: typeof Terminal;
  label: string;
  value: ConnectionProtocol;
}> = [
  { icon: Terminal, label: "SSH", value: "ssh" },
  { icon: Monitor, label: "RDP", value: "rdp" },
  { icon: MonitorPlay, label: "UULAN", value: "uulan" },
  { icon: MonitorPlay, label: "VNC", value: "vnc" },
  { icon: TerminalSquare, label: "Telnet", value: "telnet" },
  { icon: Cable, get label() { return t("串口", "Serial"); }, value: "serial" },
];

const credentialModeOptions: Array<{
  label: string;
  value: ConnectionCredentialMode;
}> = [
  { get label() { return t("使用保存的账号", "Saved account"); }, value: "saved" },
  { get label() { return t("在此连接中保存", "Save with connection"); }, value: "inline" },
  { get label() { return t("每次询问", "Ask every time"); }, value: "prompt" },
];

const authKindOptions: Array<{
  label: string;
  value: ConnectionAuthKind;
}> = [
  { get label() { return t("密码", "Password"); }, value: "password" },
  { get label() { return t("私钥", "Private key"); }, value: "private_key" },
];

const networkPathOptions: Array<{
  label: string;
  value: ConnectionNetworkPathMode;
}> = [
  { get label() { return t("直连", "Direct"); }, value: "direct" },
  { get label() { return t("网络代理", "Proxy"); }, value: "proxy" },
  { get label() { return t("SSH 跳板机", "SSH jump host"); }, value: "ssh_jump" },
];

const proxyKindOptions: Array<{
  label: string;
  value: Exclude<ConnectionProxyKind, "none">;
}> = [
  { label: "HTTP CONNECT", value: "http_connect" },
  { label: "SOCKS5", value: "socks5" },
];

const rdpDisplayOptions: Array<{ label: string; value: RdpDisplayMode }> = [
  { get label() { return t("禁用", "Disabled"); }, value: "embedded" },
  { get label() { return t("允许（单显示器）", "Allow on one display"); }, value: "fullscreen" },
  { get label() { return t("允许（所有显示器）", "Allow on all displays"); }, value: "all_monitors" },
];

const rdpResolutionModeOptions: Array<{ label: string; value: "adaptive" | "fixed" }> = [
  { get label() { return t("适应窗口大小", "Fit window"); }, value: "adaptive" },
  { get label() { return t("固定分辨率", "Fixed resolution"); }, value: "fixed" },
];

const rdpAudioOptions: Array<{ label: string; value: RdpAudioMode }> = [
  { get label() { return t("本机播放", "Play locally"); }, value: "local" },
  { get label() { return t("远端播放", "Play remotely"); }, value: "remote" },
  { get label() { return t("禁用", "Disabled"); }, value: "disabled" },
];

const rdpGatewayOptions: Array<{ label: string; value: RdpGatewayMode }> = [
  { get label() { return t("关闭", "Close"); }, value: "disabled" },
  { get label() { return t("自动", "Automatic"); }, value: "auto" },
  { get label() { return t("指定网关", "Custom gateway"); }, value: "explicit" },
];

const rdpPerformanceOptions: Array<{ label: string; value: RdpPerformancePreset }> = [
  { get label() { return t("自动", "Automatic"); }, value: "auto" },
  { get label() { return t("局域网", "LAN"); }, value: "lan" },
  { get label() { return t("均衡", "Balanced"); }, value: "balanced" },
  { get label() { return t("低带宽", "Low bandwidth"); }, value: "low_bandwidth" },
];

const vncRunnerModeOptions: Array<{ label: string; value: VncRenderMode }> = [
  { get label() { return t("内嵌 noVNC", "Embedded noVNC"); }, value: "embedded" },
  { get label() { return t("RDP 窗口 noVNC", "noVNC in RDP window"); }, value: "windowed" },
  { get label() { return t("外部 Viewer", "External viewer"); }, value: "external" },
  { get label() { return t("自定义客户端", "Custom client"); }, value: "custom" },
];

const vncScaleModeOptions: Array<{ label: string; value: VncScaleMode }> = [
  { get label() { return t("适应窗口", "Fit window"); }, value: "fit" },
  { get label() { return t("拉伸填满", "Stretch to fill"); }, value: "stretch" },
  { get label() { return t("原始尺寸", "Actual size"); }, value: "actual" },
];

const vncPerformanceOptions: Array<{ label: string; value: VncPerformancePreset }> = [
  { get label() { return t("自动", "Automatic"); }, value: "auto" },
  { get label() { return t("画质优先", "High quality"); }, value: "quality" },
  { get label() { return t("均衡", "Balanced"); }, value: "balanced" },
  { get label() { return t("低带宽", "Low bandwidth"); }, value: "low_bandwidth" },
];

const telnetEnterModeOptions: Array<{ label: string; value: TelnetEnterMode }> = [
  { label: "CRLF", value: "crlf" },
  { label: "CR", value: "cr" },
  { label: "LF", value: "lf" },
];

const backspaceModeOptions: Array<{ label: string; value: CharacterBackspaceMode }> = [
  { label: "DEL", value: "del" },
  { label: "Ctrl+H", value: "ctrl_h" },
];

const serialDataBitsOptions: Array<{ label: string; value: SerialDataBits }> = [
  { label: "5", value: "five" },
  { label: "6", value: "six" },
  { label: "7", value: "seven" },
  { label: "8", value: "eight" },
];

const serialParityOptions: Array<{ label: string; value: SerialParity }> = [
  { label: "None", value: "none" },
  { label: "Odd", value: "odd" },
  { label: "Even", value: "even" },
];

const serialStopBitsOptions: Array<{ label: string; value: SerialStopBits }> = [
  { label: "1", value: "one" },
  { label: "2", value: "two" },
];

const serialFlowControlOptions: Array<{ label: string; value: SerialFlowControl }> = [
  { get label() { return t("无", "None"); }, value: "none" },
  { get label() { return t("软件", "Software"); }, value: "software" },
  { get label() { return t("硬件", "Hardware"); }, value: "hardware" },
];

const rdpNlaOptions: Array<{ label: string; value: RdpNetworkLevelAuthentication }> = [
  { get label() { return t("自动", "Automatic"); }, value: "auto" },
  { get label() { return t("启用", "Enabled"); }, value: "enabled" },
  { get label() { return t("禁用", "Disabled"); }, value: "disabled" },
];

const rdpCertificateOptions: Array<{ label: string; value: RdpCertificatePolicy }> = [
  { get label() { return t("警告后可继续", "Warn and allow"); }, value: "prompt" },
  { get label() { return t("信任证书错误", "Ignore certificate errors"); }, value: "trust" },
  { get label() { return t("严格校验", "Strict validation"); }, value: "strict" },
];

export function ConnectionDialog({
  connection,
  connections,
  credentials,
  defaultGroup,
  duplicate = false,
  groups,
  allowPasswordReveal,
  open,
  onClose,
  onDelete,
  onManageCredentials,
  onSave,
  onTest,
  onTrustHostKey,
}: ConnectionDialogProps) {
  const [form, setForm] = useState<ConnectionProfileInput>(emptyForm);
  const [activeTab, setActiveTab] = useState<ConnectionDialogTab>("basic");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<DialogFeedback | null>(null);
  const [testState, setTestState] = useState<ConnectionTestState>("idle");
  const [showPassword, setShowPassword] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [showProxyPassword, setShowProxyPassword] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [revealBusy, setRevealBusy] = useState(false);
  const busyRef = useRef(false);
  const revealRequest = useRef(0);
  useLayoutEffect(() => {
    setRevealBusy(false);
    return () => { ++revealRequest.current; };
  }, [open, connection, form.protocol, form.host, form.port, form.credential_mode,
    form.inline_auth_kind, form.inline_password, form.inline_private_key_passphrase]);
  useLayoutEffect(() => { setShowPassword(false); }, [form.credential_mode]);
  const groupOptions = useMemo(
    () => buildGroupOptions(groups, form.group || ""),
    [getLanguage(), form.group, groups],
  );
  const desktopPlatform = useMemo(() => resolveDesktopPlatform(), []);
  const platformCapabilities = useMemo(
    () => getPlatformCapabilities(desktopPlatform),
    [desktopPlatform],
  );
  const defaultRdpExternalRunner = useMemo(
    () => defaultRdpExternalRunnerForPlatform(desktopPlatform),
    [desktopPlatform],
  );
  const rdpRunnerModeOptions = useMemo<Array<{ label: string; value: RdpRenderMode }>>(
    () => {
      const options: Array<{ label: string; value: RdpRenderMode }> = [];
      if (platformCapabilities.supportsEmbeddedRdp) {
        options.push({ label: t("内置宿主", "Built-in host"), value: "embedded" });
      }
      options.push({
        label: rdpExternalModeLabelForPlatform(desktopPlatform),
        value: "external",
      });
      return options;
    },
    [getLanguage(), desktopPlatform, platformCapabilities.supportsEmbeddedRdp],
  );
  const rdpExternalModeNote = useMemo(
    () => rdpExternalModeNoteForPlatform(desktopPlatform),
    [desktopPlatform],
  );
  const protocol = form.protocol || "ssh";
  const isUulan = protocol === "uulan";
  const uulan = form.uulan ?? defaultUulanConfig;
  const discovery = useUulanDevices(open && isUulan, isUulan ? form.host : "", isUulan ? form.port : 0);
  const isRdp = protocol === "rdp";
  const isVnc = protocol === "vnc";
  const isTelnet = protocol === "telnet";
  const isSerial = protocol === "serial";
  const isCharacterProtocol = isTelnet || isSerial;
  const dialogTabs: Array<[ConnectionDialogTab, string]> = isRdp
    ? [
        ["basic", t("基本", "General")],
        ["rdp", "RDP"],
        ["advanced", t("高级", "Advanced")],
      ]
    : isVnc
      ? [
          ["basic", t("基本", "General")],
          ["vnc", "VNC"],
          ["advanced", t("高级", "Advanced")],
        ]
      : isUulan
        ? [["basic", t("基本", "General")], ["uulan", t("画面", "Video")]]
      : isCharacterProtocol
        ? [["basic", t("基本", "General")]]
    : [
        ["basic", t("基本", "General")],
        ["proxy", t("网络路径", "Network")],
        ["advanced", t("高级", "Advanced")],
      ];
  const [serialPorts, setSerialPorts] = useState<SerialPortEntry[]>([]);
  const [serialPortsLoading, setSerialPortsLoading] = useState(false);
  const [serialPortsError, setSerialPortsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    setActiveTab("basic");
    busyRef.current = false;
    setBusy(false);
    setFeedback(null);
    setTestState("idle");
    setShowPassword(false);
    setShowPassphrase(false);
    setShowProxyPassword(false);
    setRevealBusy(false);
    setDeleteConfirmOpen(false);
    setForm(
      connection
        ? duplicate
          ? duplicateFormFromConnection(connection, connections, groups)
          : formFromConnection(connection, groups)
        : { ...emptyForm, group: normalizeGroupName(defaultGroup) },
    );
  }, [connection, connections, defaultGroup, duplicate, groups, open]);

  useEffect(() => {
    if (!open || protocol !== "serial") {
      return;
    }
    void refreshSerialPorts();
  }, [open, protocol]);

  if (!open) {
    return null;
  }

  function changeDesktopTarget(host: string, port: number) {
    if (!isUulan || (host.trim() === form.host.trim() && port === form.port)) {
      setForm({ ...form, host, port });
      return;
    }
    setShowPassword(false);
    setFeedback(null);
    setTestState("idle");
    setForm({
      ...form, host, port, uulan: { ...uulan, display_id: 0 },
      credential_id: "", inline_password: "", inline_password_touched: true,
    });
  }

  function validateUulanForm() {
    const password = form.credential_mode === "saved" ? form.credential_id
      : form.inline_password || (!form.inline_password_touched && connection?.protocol === "uulan" && connection.credential_mode === "inline");
    if (!discovery.canProbe || !password) {
      setActiveTab("basic");
      setTestState("error");
      setFeedback({
        title: t("请检查地址、端口和密码", "Check host, port and password"),
        detail: t("请填写主机和端口（1–65533），并提供密码或选择密码账号。", "Enter a host and port (1–65533), plus a password or saved account."),
      });
      return false;
    }
    if (!validUulanBitrate(uulan)) {
      setActiveTab("uulan");
      setTestState("error");
      setFeedback({ title: t("自定义码率无效", "Invalid bitrate"), detail: t("请输入 2–400 之间的整数。", "Enter an integer from 2 to 400.") });
      return false;
    }
    return true;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isUulan && !validateUulanForm()) return;
    const validation = isRdp || isVnc || isUulan || isCharacterProtocol ? null : validateNetworkPath(form);
    if (validation) {
      setActiveTab("proxy");
      setTestState("error");
      setFeedback(validation);
      return;
    }

    await runAction(async () => {
      await onSave(normalizeForSubmit(form, credentials));
      onClose();
    });
  }

  async function testConnection() {
    if (busyRef.current) {
      return;
    }

    if (isUulan) {
      if (!validateUulanForm()) return;
      setTestState("success");
      setFeedback({
        title: t("配置已检查", "Settings checked"),
        detail: t("仅检查本地配置。打开标签时才会连接，避免中断其他控制端。", "Local check only. Connecting may disconnect another viewer."),
      });
      return;
    }
    if (isRdp) {
      await runRdpRunnerProbe();
      return;
    }

    if (isVnc) {
      await runVncRunnerProbe();
      return;
    }

    if (isCharacterProtocol) {
      setTestState("success");
      setFeedback({
        detail: t("Telnet 和串口会在打开标签页时建立运行时会话；当前表单会先保存为连接配置。", "Save the profile now. Telnet and serial sessions start when you open a tab."),
        title: t("配置可保存", "Ready to save"),
      });
      return;
    }

    const validation = validateNetworkPath(form);
    if (validation) {
      setActiveTab("proxy");
      setTestState("error");
      setFeedback(validation);
      return;
    }

    await runConnectionTest(normalizeForSubmit(form, credentials));
  }

  async function runRdpRunnerProbe() {
    busyRef.current = true;
    setBusy(true);
    setTestState("running");
    setFeedback({
      detail: t("正在检查本机 RDP runner 能力，不会发起远程登录。", "Checking the local RDP client without signing in remotely."),
      title: t("正在检查 RDP runner", "Checking RDP client"),
    });

    try {
      if (!hasTauriRuntime()) {
        setTestState("success");
        setFeedback({
          detail: t("浏览器预览模式使用静态 runner 状态，桌面运行时会执行真实探测。", "Preview uses sample client status. The desktop app checks the installed client."),
          title: t("RDP runner 预览可用", "RDP preview available"),
        });
        return;
      }
      const result = await rdpTestRunner((form.rdp || defaultRdpConfig).runner);
      if (result.default_runner) {
        const availabilityDetail = t("{0} 可用。{1}", "{0} available. {1}", formatRdpRunnerKind(result.default_runner), result.supports_embedded
            ? t("当前平台支持嵌入式会话。", "Embedded sessions supported.")
            : t("嵌入式 host 暂不可用时会自动外部启动。", "An external client will open if the embedded host is unavailable."));
        setTestState("success");
        setFeedback({
          detail: result.setup_hint
            ? `${availabilityDetail}${result.setup_hint}`
            : availabilityDetail,
          title: t("RDP runner 检查通过", "RDP client ready"),
        });
      } else {
        setTestState("error");
        setFeedback({
          detail: result.setup_hint || t("未找到可用 RDP runner，请确认系统远程桌面组件可用。", "No RDP client found. Check your remote desktop installation."),
          title: t("未找到可用 RDP runner", "No RDP client found"),
        });
      }
    } catch (nextError) {
      setTestState("error");
      setFeedback(describeDialogError(nextError));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function runVncRunnerProbe() {
    busyRef.current = true;
    setBusy(true);
    setTestState("running");
    setFeedback({
      detail: t("正在检查本机 VNC runner 能力，不会发起远程登录。", "Checking the local VNC client without signing in remotely."),
      title: t("正在检查 VNC runner", "Checking VNC client"),
    });

    try {
      if (!hasTauriRuntime()) {
        setTestState("success");
        setFeedback({
          detail: t("浏览器预览模式使用静态 runner 状态，桌面运行时会执行真实探测。", "Preview uses sample client status. The desktop app checks the installed client."),
          title: t("VNC runner 预览可用", "VNC preview available"),
        });
        return;
      }
      const result = await vncTestRunner((form.vnc || defaultVncConfig).runner);
      if (result.default_runner) {
        setTestState("success");
        setFeedback({
          detail: t("{0} 可用。{1}", "{0} available. {1}", formatVncRunnerKind(result.default_runner), result.supports_embedded ? t("当前平台支持内嵌 noVNC 会话。", "Embedded noVNC supported.") : t("可使用外部 viewer。", "External viewers supported.")),
          title: t("VNC runner 检查通过", "VNC client ready"),
        });
      } else {
        setTestState("error");
        setFeedback({
          detail: result.setup_hint || t("未找到可用 VNC runner，请确认 noVNC 或外部 viewer 配置可用。", "No VNC client found. Check noVNC or external viewer settings."),
          title: t("未找到可用 VNC runner", "No VNC client found"),
        });
      }
    } catch (nextError) {
      setTestState("error");
      setFeedback(describeDialogError(nextError));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function trustHostKeyAndContinueTest() {
    if (busyRef.current || !feedback?.hostKey) {
      return;
    }

    const input = normalizeForSubmit(form, credentials);
    busyRef.current = true;
    setBusy(true);
    setFeedback({
      detail:
        feedback.hostKeyDecision === "changed"
          ? t("正在更新本机保存的主机密钥信任，然后继续测试。", "Updating trusted host key before resuming the test.")
          : t("正在保存本机主机密钥信任，然后继续测试。", "Saving trusted host key before resuming the test."),
      title: t("正在确认主机密钥", "Verifying host key"),
    });
    setTestState("running");

    try {
      await onTrustHostKey(feedback.hostKey);
    } catch (nextError) {
      setTestState("error");
      setFeedback(describeDialogError(nextError));
      busyRef.current = false;
      setBusy(false);
      return;
    }

    busyRef.current = false;
    setBusy(false);
    await runConnectionTest(input);
  }

  async function runConnectionTest(input: ConnectionProfileInput) {
    busyRef.current = true;
    setBusy(true);
    setFeedback({
      detail: t("测试会复用当前表单配置，不会打开终端。", "Test these settings without opening a terminal."),
      title: t("{0} 正在检查", "Checking {0}", formatAddress(input)),
    });
    setTestState("running");

    try {
      await onTest(input);
      setTestState("success");
      setFeedback({
        detail: t("当前配置可以继续保存。", "You can save these settings."),
        title: t("连接测试通过", "Connection test passed"),
      });
    } catch (nextError) {
      setActiveTab(tabForError(nextError));
      const hostKeyError = parseHostKeyError(nextError);
      if (hostKeyError) {
        setTestState("host-key");
        setFeedback(describeHostKeyFeedback(hostKeyError));
      } else {
        setTestState("error");
        setFeedback(describeDialogError(nextError));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function remove() {
    if (!connection) {
      return;
    }

    await runAction(async () => {
      await onDelete(connection);
      onClose();
    });
  }

  async function runAction(action: () => Promise<void>) {
    if (busyRef.current) {
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setFeedback(null);

    try {
      await action();
    } catch (nextError) {
      setActiveTab(tabForError(nextError));
      setTestState("error");
      setFeedback(describeDialogError(nextError));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function refreshSerialPorts() {
    setSerialPortsLoading(true);
    setSerialPortsError(null);
    try {
      if (!hasTauriRuntime()) {
        const previewPorts = [
          { description: "USB Serial", port_name: "COM3", port_type: "usb" },
          { description: "Bluetooth", port_name: "COM4", port_type: "bluetooth" },
        ];
        setSerialPorts(previewPorts);
        setForm((current) => {
          if ((current.protocol || "ssh") !== "serial" || current.serial?.port_name) {
            return current;
          }
          return {
            ...current,
            host: previewPorts[0]?.port_name || current.host,
            serial: {
              ...withDefaultSerialConfig(current.serial),
              port_name: previewPorts[0]?.port_name || "",
            },
          };
        });
        return;
      }

      const ports = await serialListPorts();
      setSerialPorts(ports);
      setForm((current) => {
        if ((current.protocol || "ssh") !== "serial" || current.serial?.port_name) {
          return current;
        }
        return {
          ...current,
          host: ports[0]?.port_name || current.host,
          serial: {
            ...withDefaultSerialConfig(current.serial),
            port_name: ports[0]?.port_name || "",
          },
        };
      });
    } catch (error) {
      setSerialPortsError(formatError(error));
    } finally {
      setSerialPortsLoading(false);
    }
  }

  return (
    <>
      <Dialog.Root
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            onClose();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-backdrop" />
          <Dialog.Content
            asChild
            onInteractOutside={(event) => event.preventDefault()}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <form className="connection-dialog" onSubmit={submit}>
              <header className="dialog-head">
                <div className="dialog-title-group">
                  <Dialog.Title asChild>
                    <strong>{duplicate ? t("复制连接", "Duplicate connection") : connection ? t("编辑连接", "Edit connection") : t("新增连接", "Add connection")}</strong>
                  </Dialog.Title>
                  <Dialog.Description className="dialog-subtitle">
                    {form.host
                      ? formatAddress(form)
                      : isUulan ? t("通过 Windows 原生窗口控制局域网设备。", "Control a LAN device from Windows.")
                      : isRdp
                        ? t("保存一条可跨平台启动的 RDP 连接配置。", "Save a cross-platform RDP connection.")
                        : isVnc
                          ? t("保存一条 noVNC 或外部 viewer VNC 连接配置。", "Save a VNC connection for noVNC or an external viewer.")
                          : isTelnet
                            ? t("保存一条 Telnet 字符终端连接配置。", "Save a Telnet terminal connection.")
                            : isSerial
                              ? t("保存一条串口字符终端连接配置。", "Save a serial terminal connection.")
                              : t("保存一条可维护的 SSH 连接配置。", "Save an SSH connection.")}
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button className="icon-button dialog-close-button" type="button" aria-label={t("关闭", "Close")}>
                    <X className="ui-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </header>

              <div className="protocol-switch" aria-label={t("连接协议", "Protocol")}>
                {protocolOptions.map((item) => {
                  const Icon = item.icon;
                  const active = protocol === item.value;
                  return (
                    <button
                      className={`protocol-chip ${active ? "active" : ""}`}
                      key={item.value}
                      type="button"
                      aria-current={active ? "true" : undefined}
                      onClick={() => changeProtocol(item.value)}
                    >
                      <Icon className="ui-icon" aria-hidden="true" />
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <nav className="connection-dialog-tabs" aria-label={t("连接配置页签", "Connection tabs")}>
                {dialogTabs.map(([id, label]) => (
                  <button
                    className={activeTab === id ? "active" : ""}
                    key={id}
                    type="button"
                    aria-current={activeTab === id ? "page" : undefined}
                    onClick={() => setActiveTab(id as ConnectionDialogTab)}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              <div className="dialog-body connection-dialog-body">
                {activeTab === "basic" ? renderBasicTab() : null}
                {activeTab === "proxy" && !isRdp && !isVnc ? renderProxyTab() : null}
                {activeTab === "rdp" && isRdp ? renderRdpTab() : null}
                {activeTab === "vnc" && isVnc ? renderVncTab() : null}
                {activeTab === "uulan" && isUulan && (
                  <UulanVideoSettings config={uulan} discovery={discovery}
                    onChange={next => setForm({ ...form, uulan: next })} />
                )}
                {activeTab === "advanced" ? renderAdvancedTab() : null}
              </div>

              {feedback ? (
                <div
                  className={`conn-feedback ${testState}`}
                  role={testState === "error" || testState === "host-key" ? "alert" : "status"}
                >
                  <span className="fb-icon" aria-hidden="true">
                    {testState === "running" ? (
                      <Loader2 className="ui-icon spin" />
                    ) : testState === "success" ? (
                      <CheckCircle2 className="ui-icon" />
                    ) : (
                      <AlertTriangle className="ui-icon" />
                    )}
                  </span>
                  <div className="fb-body">
                    <strong className="fb-title">{feedback.title}</strong>
                    <span className="fb-detail">
                      {feedback.detail}
                      {feedback.rawMessage && testState !== "host-key" ? (
                        <>
                          {" "}
                          {t("原因：", "Reason: ")}<code>{feedback.rawMessage}</code>
                        </>
                      ) : null}
                    </span>
                    {feedback.hostKey ? (
                      <dl className="fb-host-key">
                        <div>
                          <dt>{t("主机", "Host")}</dt>
                          <dd>{feedback.hostKey.host}:{feedback.hostKey.port.toString()}</dd>
                        </div>
                        <div>
                          <dt>{t("算法", "Algorithm")}</dt>
                          <dd>{feedback.hostKey.key_algorithm}</dd>
                        </div>
                        {feedback.oldHostKeyFingerprint ? (
                          <div>
                            <dt>{t("已保存指纹", "Saved fingerprint")}</dt>
                            <dd>{feedback.oldHostKeyFingerprint}</dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>
                            {feedback.oldHostKeyFingerprint ? t("当前指纹", "Current fingerprint") : t("SHA256 指纹", "SHA256 fingerprint")}
                          </dt>
                          <dd>{feedback.hostKey.fingerprint_sha256}</dd>
                        </div>
                      </dl>
                    ) : null}
                    {testState === "error" ? (
                      <div className="fb-actions">
                        <button
                          className="fb-primary"
                          type="button"
                          disabled={busy}
                          onClick={testConnection}
                        >
                          <RefreshCw className="ui-icon" aria-hidden="true" />
                          <span>{t("重试", "Retry")}</span>
                        </button>
                      </div>
                    ) : null}
                    {testState === "host-key" ? (
                      <div className="fb-actions">
                        <button
                          className="fb-primary"
                          type="button"
                          disabled={busy}
                          onClick={trustHostKeyAndContinueTest}
                        >
                          <RefreshCw className="ui-icon" aria-hidden="true" />
                          <span>
                            {feedback.hostKeyDecision === "changed"
                              ? t("更新信任并继续测试", "Update trust and test")
                              : t("信任并继续测试", "Trust and test")}
                          </span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <footer className="dialog-actions connection-dialog-actions">
                <div className="dialog-action-left">
                  {connection && !duplicate ? (
                    <button
                      className="danger-button"
                      disabled={busy}
                      type="button"
                      onClick={() => setDeleteConfirmOpen(true)}
                    >
                      {t("删除", "Delete")}
                    </button>
                  ) : null}
                  <button
                    className="test-connection-button"
                    disabled={busy}
                    type="button"
                    onClick={testConnection}
                  >
                    {isRdp || isVnc ? t("检查 Runner", "Check client") : isCharacterProtocol || isUulan ? t("检查配置", "Check settings") : t("测试连接", "Test connection")}
                  </button>
                </div>
                <div className="dialog-action-right">
                  <Dialog.Close asChild>
                    <button disabled={busy} type="button">
                      {t("取消", "Cancel")}
                    </button>
                  </Dialog.Close>
                  <button className="primary-button" disabled={busy} type="submit">
                    {duplicate ? t("创建副本", "Create copy") : connection ? t("保存连接", "Save connection") : t("创建连接", "Create connection")}
                  </button>
                </div>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {connection && !duplicate ? (
        <ConfirmDialog
          confirmLabel={t("删除", "Delete")}
          description={t("确认删除连接“{0}”吗？这个操作无法撤销。", "Delete “{0}”? This cannot be undone.", connection.name)}
          open={deleteConfirmOpen}
          title={t("删除连接", "Delete connection")}
          onConfirm={remove}
          onOpenChange={setDeleteConfirmOpen}
        />
      ) : null}
    </>
  );

  function renderBasicTab() {
    const credentialMode = form.credential_mode || "inline";
    const inlineAuthKind = form.inline_auth_kind || "password";
    const showGroupField = groupOptions.length > 0 || Boolean(form.group?.trim());
    const rdp = form.rdp || defaultRdpConfig;
    const passwordCredentials = credentials.filter((credential) => credential.kind === "password");
    const desktopProtocolName = isUulan ? "UULAN" : isRdp ? "RDP" : "VNC";
    const desktopDefaultPort = isRdp ? 3389 : 5900;

    if (isTelnet) {
      const telnet = withDefaultTelnetConfig(form.telnet);
      return (
        <div className="connection-dialog-fields">
          <div className={`form-grid ${showGroupField ? "form-grid-wide" : "form-grid-single"}`}>
            <label>
              <span>{t("名称（可以为空）", "Name (optional)")}</span>
              <input
                value={form.name || ""}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={t("例如：交换机 Telnet", "e.g. Switch Telnet")}
              />
            </label>
            {showGroupField ? (
              <label>
                <span>{t("分组", "Group")}</span>
                <AppSelect
                  ariaLabel={t("分组", "Group")}
                  value={form.group || ""}
                  options={[
                    { label: t("不分组", "No group"), value: "" },
                    ...groupOptions.map((group) => ({
                      label: group.label,
                      value: group.value,
                    })),
                  ]}
                  onChange={(group) => setForm({ ...form, group })}
                />
              </label>
            ) : null}
          </div>
          <div className="form-grid">
            <label>
              <span>{t("主机", "Host")}</span>
              <input
                required
                value={form.host}
                onChange={(event) => setForm({ ...form, host: event.target.value })}
                placeholder={t("请输入主机地址", "Enter host address")}
              />
            </label>
            <label>
              <span>{t("端口", "Port")}</span>
              <input
                inputMode="numeric"
                required
                value={form.port.toString()}
                onChange={(event) =>
                  setForm({ ...form, port: Number(event.target.value) || 23 })
                }
              />
            </label>
          </div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("回车模式", "Enter key")}</span>
              <AppSelect
                ariaLabel={t("回车模式", "Enter key")}
                value={telnet.enter_mode}
                options={telnetEnterModeOptions}
                onChange={(enterMode) =>
                  setForm({
                    ...form,
                    telnet: { ...telnet, enter_mode: enterMode },
                  })
                }
              />
            </label>
            <label>
              <span>{t("退格模式", "Backspace key")}</span>
              <AppSelect
                ariaLabel={t("退格模式", "Backspace key")}
                value={telnet.backspace_mode}
                options={backspaceModeOptions}
                onChange={(backspaceMode) =>
                  setForm({
                    ...form,
                    telnet: { ...telnet, backspace_mode: backspaceMode },
                  })
                }
              />
            </label>
          </div>
          <label>
            <span>{t("说明", "Notes")}</span>
            <textarea
              rows={3}
              value={form.notes || ""}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
              placeholder={t("可记录设备型号、网络区域、登录提示等。", "Device model, network zone or login instructions")}
            />
          </label>
        </div>
      );
    }

    if (isSerial) {
      const serial = withDefaultSerialConfig(form.serial);
      const serialPortOptions =
        serialPorts.length > 0
          ? serialPorts.map((port) => ({
              label: port.description ? `${port.port_name} · ${port.description}` : port.port_name,
              value: port.port_name,
            }))
          : [
              {
                disabled: true,
                label: serialPortsLoading ? t("正在读取串口", "Reading ports") : t("暂无可用串口", "No serial ports available"),
                value: "",
              },
            ];
      return (
        <div className="connection-dialog-fields">
          <div className={`form-grid ${showGroupField ? "form-grid-wide" : "form-grid-single"}`}>
            <label>
              <span>{t("名称（可以为空）", "Name (optional)")}</span>
              <input
                value={form.name || ""}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder={t("例如：开发板 Console", "e.g. Board console")}
              />
            </label>
            {showGroupField ? (
              <label>
                <span>{t("分组", "Group")}</span>
                <AppSelect
                  ariaLabel={t("分组", "Group")}
                  value={form.group || ""}
                  options={[
                    { label: t("不分组", "No group"), value: "" },
                    ...groupOptions.map((group) => ({
                      label: group.label,
                      value: group.value,
                    })),
                  ]}
                  onChange={(group) => setForm({ ...form, group })}
                />
              </label>
            ) : null}
          </div>
          <div className="credential-select-row">
            <label>
              <span>{t("串口", "Serial")}</span>
              <AppSelect
                ariaLabel={t("串口", "Serial")}
                disabled={serialPortsLoading || serialPorts.length === 0}
                value={serial.port_name}
                options={serialPortOptions}
                menuMinWidth={220}
                onChange={(portName) =>
                  setForm({
                    ...form,
                    host: portName,
                    serial: { ...serial, port_name: portName },
                  })
                }
              />
            </label>
            <button
              className="settings-action-button credential-manage-button"
              type="button"
              disabled={serialPortsLoading}
              onClick={() => void refreshSerialPorts()}
            >
              <RefreshCw className={`ui-icon ${serialPortsLoading ? "spin" : ""}`} aria-hidden="true" />
              {t("刷新", "Refresh")}
            </button>
          </div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("波特率", "Baud rate")}</span>
              <input
                inputMode="numeric"
                required
                value={serial.baud_rate.toString()}
                onChange={(event) =>
                  setForm({
                    ...form,
                    serial: {
                      ...serial,
                      baud_rate: Number(event.target.value) || defaultSerialConfig.baud_rate,
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("退格模式", "Backspace key")}</span>
              <AppSelect
                ariaLabel={t("退格模式", "Backspace key")}
                value={serial.backspace_mode}
                options={backspaceModeOptions}
                onChange={(backspaceMode) =>
                  setForm({
                    ...form,
                    serial: { ...serial, backspace_mode: backspaceMode },
                  })
                }
              />
            </label>
          </div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("数据位", "Data bits")}</span>
              <AppSelect
                ariaLabel={t("数据位", "Data bits")}
                value={serial.data_bits}
                options={serialDataBitsOptions}
                onChange={(dataBits) =>
                  setForm({ ...form, serial: { ...serial, data_bits: dataBits } })
                }
              />
            </label>
            <label>
              <span>{t("校验位", "Parity")}</span>
              <AppSelect
                ariaLabel={t("校验位", "Parity")}
                value={serial.parity}
                options={serialParityOptions}
                onChange={(parity) =>
                  setForm({ ...form, serial: { ...serial, parity } })
                }
              />
            </label>
          </div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("停止位", "Stop bits")}</span>
              <AppSelect
                ariaLabel={t("停止位", "Stop bits")}
                value={serial.stop_bits}
                options={serialStopBitsOptions}
                onChange={(stopBits) =>
                  setForm({ ...form, serial: { ...serial, stop_bits: stopBits } })
                }
              />
            </label>
            <label>
              <span>{t("流控", "Flow control")}</span>
              <AppSelect
                ariaLabel={t("流控", "Flow control")}
                value={serial.flow_control}
                options={serialFlowControlOptions}
                onChange={(flowControl) =>
                  setForm({ ...form, serial: { ...serial, flow_control: flowControl } })
                }
              />
            </label>
          </div>
          {serialPortsError ? (
            <p className="connection-dialog-note">{serialPortsError}</p>
          ) : null}
          <label>
            <span>{t("说明", "Notes")}</span>
            <textarea
              rows={3}
              value={form.notes || ""}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
              placeholder={t("可记录设备型号、线缆、调试用途等。", "Device model, cable or debugging notes")}
            />
          </label>
        </div>
      );
    }

    if (isRdp || isVnc || isUulan) {
      return (
        <div className="connection-dialog-fields">
          <div className={`form-grid ${showGroupField ? "form-grid-wide" : "form-grid-single"}`}>
            <label>
              <span>{t("名称（可以为空）", "Name (optional)")}</span>
              <input
              value={form.name || ""}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder={isUulan ? "Mac mini" : isRdp ? t("例如：办公 Windows", "e.g. Office Windows") : t("例如：Linux 图形桌面", "e.g. Linux desktop")}
            />
            </label>
            {showGroupField ? (
              <label>
                <span>{t("分组", "Group")}</span>
                <AppSelect
                  ariaLabel={t("分组", "Group")}
                  value={form.group || ""}
                  options={[
                    { label: t("不分组", "No group"), value: "" },
                    ...groupOptions.map((group) => ({
                      label: group.label,
                      value: group.value,
                    })),
                  ]}
                  onChange={(group) => setForm({ ...form, group })}
                />
              </label>
            ) : null}
          </div>

          {isUulan && (
            <UulanDevicePicker discovery={discovery} onPick={device => changeDesktopTarget(device.host, device.port)} />
          )}

          <div className="form-grid">
            <label>
              <span>{t("主机", "Host")}</span>
              <input
                required
                value={form.host}
                onChange={(event) => changeDesktopTarget(event.target.value, form.port)}
                placeholder={t("请输入主机地址", "Enter host address")}
              />
            </label>
            <label>
              <span>{t("端口", "Port")}</span>
              <input
                inputMode="numeric"
                required
                value={isUulan && !form.port ? "" : form.port.toString()}
                type={isUulan ? "number" : "text"}
                min={isUulan ? 1 : undefined}
                max={isUulan ? 65533 : undefined}
                onChange={(event) => {
                  if (isUulan) discovery.clearDevices();
                  changeDesktopTarget(form.host, isUulan ? Number(event.target.value) : Number(event.target.value) || desktopDefaultPort);
                }}
              />
            </label>
          </div>

          <div className={isUulan ? "form-grid form-grid-single" : "form-grid form-grid-wide"}>
            <label>
              <span>{t("账号来源", "Credentials")}</span>
              <AppSelect
                ariaLabel={t("账号来源", "Credentials")}
                value={credentialMode}
                options={isUulan ? credentialModeOptions.filter((o) => o.value !== "prompt") : credentialModeOptions}
                onChange={(credentialMode) =>
                  setForm({
                    ...form,
                    credential_mode: credentialMode,
                    credential_id: credentialMode === "saved" ? form.credential_id : "",
                    inline_auth_kind: "password",
                    inline_password:
                      credentialMode === "inline" ? form.inline_password || "" : "",
                    inline_password_touched:
                      (isUulan || credentialMode === "inline") && Boolean(form.inline_password_touched),
                    inline_private_key_path: "",
                    inline_private_key_passphrase: "",
                    inline_private_key_passphrase_touched: false,
                    prompt_auth_kind: undefined,
                  })
                }
              />
            </label>
            {!isUulan && <label>
              <span>{isRdp ? t("域", "Domain") : t("用户名", "Username")}</span>
              {isRdp ? (
                <input
                  value={rdp.domain || ""}
                  onChange={(event) => updateRdp({ domain: event.target.value })}
                  placeholder={t("可选", "Optional")}
                />
              ) : (
                <input
                  required
                  {...usernameInputAttributes}
                  value={form.username}
                  onChange={(event) => setForm({ ...form, username: event.target.value })}
                  placeholder="vncuser"
                />
              )}
            </label>}
          </div>

          {credentialMode === "saved" ? (
            <div className="credential-select-row">
              <label>
                <span>{t("选择账号", "Select account")}</span>
                <AppSelect
                  ariaLabel={t("选择账号", "Select account")}
                  value={form.credential_id || ""}
                  options={[
                    { label: t("选择密码账号", "Select password account"), value: "" },
                    ...passwordCredentials.map((credential) => ({
                      label: t("{0}{1} · 密码", "{0}{1} · Password", credential.name, credential.username ? `（${credential.username}）` : ""),
                      value: credential.id,
                    })),
                  ]}
                  onChange={(credentialId) =>
                    setForm({
                      ...form,
                      credential_id: credentialId,
                      inline_auth_kind: "password",
                      inline_password: "",
                      inline_password_touched: isUulan && Boolean(form.inline_password_touched),
                    })
                  }
                />
              </label>
              <button
                className="settings-action-button credential-manage-button"
                type="button"
                onClick={onManageCredentials}
              >
                {t("管理", "Manage")}
              </button>
            </div>
          ) : null}

          {credentialMode !== "saved" && (isRdp || credentialMode === "inline") ? (
            <div className={isUulan ? "form-grid form-grid-single" : "form-grid form-grid-wide"}>
              {isRdp ? (
                <label>
                  <span>{t("用户名", "Username")}</span>
                  <input
                    required
                    {...usernameInputAttributes}
                    value={form.username}
                    onChange={(event) => setForm({ ...form, username: event.target.value })}
                    placeholder={t("请输入用户名", "Enter username")}
                  />
                </label>
              ) : null}
              {credentialMode === "inline" ? (
                <label>
                  <span>{t("密码", "Password")}</span>
                  <div className="input-with-toggle">
                    <input
                      type={showPassword ? "text" : "password"}
                      value={form.inline_password || ""}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          inline_auth_kind: "password",
                          inline_password: event.target.value,
                          inline_password_touched: true,
                        })
                      }
                      placeholder={
                        connection?.id && connection.protocol === form.protocol && connection.credential_mode === "inline"
                          && !form.inline_password && !form.inline_password_touched
                          ? t("已保存，留空保留", "Leave blank to keep saved value")
                          : t("输入 {0} 密码", "Enter {0} password", desktopProtocolName)
                      }
                    />
                    {allowPasswordReveal ? (
                      <button
                        className="field-toggle"
                        type="button"
                        disabled={revealBusy}
                        aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                        onClick={() => void toggleInlinePasswordVisibility()}
                      >
                        {showPassword ? (
                          <EyeOff className="ui-icon" aria-hidden="true" />
                        ) : (
                          <Eye className="ui-icon" aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>
                </label>
              ) : null}
            </div>
          ) : null}

          {isUulan ? (
            <p className="connection-dialog-note" role="note">
              {t("控制端仅限 Windows。密码、画面、输入、剪贴板（含图片）和文件均为明文，请用可信网络和独立密码。", "Trusted networks only. Passwords, screen, input, clipboard data (including images) and files travel unencrypted. Use a unique password. Windows viewer only.")}
            </p>
          ) : credentialMode === "prompt" ? (
            <p className="connection-dialog-note">
              {isRdp
                ? t("连接时由系统 RDP 客户端提示凭据；内嵌模式也会保留这个安全兜底。", "The system RDP client prompts for credentials when connecting, including in embedded mode.")
                : t("连接时由 noVNC 安全提示凭据；保存连接本身不会写入密码。", "noVNC prompts for credentials when connecting. No password is saved.")}
            </p>
          ) : (
            <p className="connection-dialog-note">
              {isRdp
                ? t("保存的 RDP 密码只进入 MXterm vault，并且仅在 Windows 内嵌 ActiveX 模式中内存注入；外部 runner 仍会提示凭据。", "Only the MXterm vault stores RDP passwords. Windows embedded ActiveX receives them in memory. External clients prompt separately.")
                : t("保存的 VNC 密码只进入 MXterm vault，并且仅在 noVNC 内嵌或 RDP 窗口模式中以内存字段传入；外部 viewer 仍会提示凭据。", "Only the MXterm vault stores VNC passwords. Embedded and RDP window modes pass them to noVNC in memory. External viewers prompt separately.")}
            </p>
          )}

          <label>
            <span>{t("说明", "Notes")}</span>
            <textarea
              rows={3}
              value={form.notes || ""}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
              placeholder={t("可记录用途、环境、连接注意事项。", "Purpose, environment or connection notes")}
            />
          </label>
        </div>
      );
    }

    return (
      <div className="connection-dialog-fields">
        {/* 目标：名称/分组、主机/端口 平铺，无分组标题 */}
        <div className={`form-grid ${showGroupField ? "form-grid-wide" : "form-grid-single"}`}>
          <label>
            <span>{t("名称（可以为空）", "Name (optional)")}</span>
            <input
              value={form.name || ""}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder={t("例如：生产跳板", "e.g. Production bastion")}
            />
          </label>
          {showGroupField ? (
            <label>
              <span>{t("分组", "Group")}</span>
              <AppSelect
                ariaLabel={t("分组", "Group")}
                value={form.group || ""}
                options={[
                  { label: t("不分组", "No group"), value: "" },
                  ...groupOptions.map((group) => ({
                    label: group.label,
                    value: group.value,
                  })),
                ]}
                onChange={(group) => setForm({ ...form, group })}
              />
            </label>
          ) : null}
        </div>

        <div className="form-grid">
          <label>
            <span>{t("主机", "Host")}</span>
            <input
              required
              value={form.host}
              onChange={(event) => setForm({ ...form, host: event.target.value })}
              placeholder={t("请输入主机地址", "Enter host address")}
            />
          </label>
          <label>
            <span>{t("端口", "Port")}</span>
            <input
              inputMode="numeric"
              required
              value={form.port.toString()}
              onChange={(event) =>
                setForm({ ...form, port: Number(event.target.value) || 22 })
              }
            />
          </label>
        </div>

        {/* 登录账号 */}
        {credentialMode === "inline" ? (
          <>
            {/* 账号来源 + 认证方式 并排 */}
            <div className="form-grid form-grid-wide">
              <label>
                <span>{t("账号来源", "Credentials")}</span>
                <AppSelect
                  ariaLabel={t("账号来源", "Credentials")}
                  value={credentialMode}
                  options={credentialModeOptions}
                  onChange={(credentialMode) =>
                    setForm({
                      ...form,
                      credential_mode: credentialMode,
                    })
                  }
                />
              </label>
              <label>
                <span>{t("认证方式", "Authentication")}</span>
                <AppSelect
                  ariaLabel={t("认证方式", "Authentication")}
                  value={inlineAuthKind}
                  options={authKindOptions}
                  onChange={changeInlineAuthKind}
                />
              </label>
            </div>

            {/* 用户名 + 密码 并排（密码模式）；用户名单行（私钥模式） */}
            {inlineAuthKind === "password" ? (
              <div className="form-grid form-grid-wide">
                <label>
                  <span>{t("用户名", "Username")}</span>
                  <input
                    required
                    {...usernameInputAttributes}
                    value={form.username}
                    onChange={(event) => setForm({ ...form, username: event.target.value })}
                    placeholder={t("请输入用户名", "Enter username")}
                  />
                </label>
                <label>
                  <span>{t("密码", "Password")}</span>
                  <div className="input-with-toggle">
                    <input
                      type={showPassword ? "text" : "password"}
                      value={form.inline_password || ""}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          inline_password: event.target.value,
                          inline_password_touched: true,
                        })
                      }
                      placeholder={
                        connection?.id && connection.protocol === form.protocol && connection.credential_mode === "inline"
                          && !form.inline_password && !form.inline_password_touched
                          ? t("已保存，留空保留", "Leave blank to keep saved value")
                          : t("输入密码", "Enter password")
                      }
                    />
                    {allowPasswordReveal ? (
                      <button
                        className="field-toggle"
                        type="button"
                        disabled={revealBusy}
                        aria-label={showPassword ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                        onClick={() => void toggleInlinePasswordVisibility()}
                      >
                        {showPassword ? (
                          <EyeOff className="ui-icon" aria-hidden="true" />
                        ) : (
                          <Eye className="ui-icon" aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>
                </label>
              </div>
            ) : (
              <label>
                <span>{t("用户名", "Username")}</span>
                <input
                  required
                  {...usernameInputAttributes}
                  value={form.username}
                  onChange={(event) => setForm({ ...form, username: event.target.value })}
                  placeholder={t("请输入用户名", "Enter username")}
                />
              </label>
            )}

            {/* 私钥字段（仅私钥模式） */}
            {inlineAuthKind === "private_key" ? (
              <>
                <label>
                  <span>{t("私钥路径", "Private key path")}</span>
                  <input
                    value={form.inline_private_key_path || ""}
                    onChange={(event) =>
                      setForm({ ...form, inline_private_key_path: event.target.value })
                    }
                    placeholder="~/.ssh/id_ed25519"
                  />
                </label>
                <label>
                  <span>{t("私钥口令", "Key passphrase")}</span>
                  <div className="input-with-toggle">
                    <input
                      type={showPassphrase ? "text" : "password"}
                      value={form.inline_private_key_passphrase || ""}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          inline_private_key_passphrase: event.target.value,
                          inline_private_key_passphrase_touched: true,
                        })
                      }
                      placeholder={
                        connection?.id && !form.inline_private_key_passphrase
                          ? t("已保存，留空保留", "Leave blank to keep saved value")
                          : t("输入私钥口令", "Enter passphrase")
                      }
                    />
                    {allowPasswordReveal ? (
                      <button
                        className="field-toggle"
                        type="button"
                        disabled={revealBusy}
                        aria-label={showPassphrase ? t("隐藏私钥口令", "Hide passphrase") : t("显示私钥口令", "Show passphrase")}
                        onClick={() => void toggleInlinePassphraseVisibility()}
                      >
                        {showPassphrase ? (
                          <EyeOff className="ui-icon" aria-hidden="true" />
                        ) : (
                          <Eye className="ui-icon" aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>
                </label>
              </>
            ) : null}
          </>
        ) : null}

        {credentialMode === "saved" ? (
          <>
            <label>
              <span>{t("账号来源", "Credentials")}</span>
              <AppSelect
                ariaLabel={t("账号来源", "Credentials")}
                value={credentialMode}
                options={credentialModeOptions}
                onChange={(credentialMode) =>
                  setForm({
                    ...form,
                    credential_mode: credentialMode,
                  })
                }
              />
            </label>
            <div className="credential-select-row">
              <label>
                <span>{t("选择账号", "Select account")}</span>
                <AppSelect
                  ariaLabel={t("选择账号", "Select account")}
                  value={form.credential_id || ""}
                  options={[
                    { label: t("选择账号", "Select account"), value: "" },
                    ...credentials.map((credential) => ({
                      label: `${credential.name}${credential.username ? `（${credential.username}）` : ""} · ${
                        credential.kind === "password" ? t("密码", "Password") : t("私钥", "Private key")
                      }`,
                      value: credential.id,
                    })),
                  ]}
                  onChange={(credentialId) => setForm({ ...form, credential_id: credentialId })}
                />
              </label>
              <button
                className="settings-action-button credential-manage-button"
                type="button"
                onClick={onManageCredentials}
              >
                {t("管理", "Manage")}
              </button>
            </div>
          </>
        ) : null}

        {credentialMode === "prompt" ? (
          <>
            <label>
              <span>{t("账号来源", "Credentials")}</span>
              <AppSelect
                ariaLabel={t("账号来源", "Credentials")}
                value={credentialMode}
                options={credentialModeOptions}
                onChange={(credentialMode) =>
                  setForm({
                    ...form,
                    credential_mode: credentialMode,
                  })
                }
              />
            </label>
            <p className="connection-dialog-note">
              {t("连接时弹出密码或私钥输入，不在本机保存认证材料。", "Enter a password or private key when connecting. Credentials are not saved locally.")}
            </p>
          </>
        ) : null}

        {/* 备注 */}
        <label>
          <span>{t("说明", "Notes")}</span>
          <textarea
            rows={3}
            value={form.notes || ""}
            onChange={(event) => setForm({ ...form, notes: event.target.value })}
            placeholder={t("可记录用途、环境、连接注意事项。", "Purpose, environment or connection notes")}
          />
        </label>
      </div>
    );
  }

  function renderProxyTab() {
    const proxy = form.proxy || defaultProxyConfig;
    const jump = form.jump || defaultJumpConfig;
    const networkPathMode: ConnectionNetworkPathMode =
      jump.kind === "ssh_jump" ? "ssh_jump" : proxy.kind === "none" ? "direct" : "proxy";
    const jumpCandidates = connections.filter((item) => item.id !== connection?.id);

    return (
      <section className="dialog-section dialog-section-last">
        <div className="dialog-section-title">{t("网络路径", "Network")}</div>

        <label>
          <span>{t("连接方式", "Connection type")}</span>
          <AppSelect
            ariaLabel={t("连接方式", "Connection type")}
            value={networkPathMode}
            options={networkPathOptions}
            onChange={(mode) => {
              setForm({
                ...form,
                proxy:
                  mode === "proxy"
                    ? {
                        ...defaultProxyConfig,
                        kind: "http_connect",
                      }
                    : defaultProxyConfig,
                jump:
                  mode === "ssh_jump"
                    ? {
                        kind: "ssh_jump",
                        jump_connection_id: jumpCandidates[0]?.id || "",
                  }
                    : defaultJumpConfig,
              });
            }}
          />
        </label>

        {networkPathMode === "proxy" ? (
          <>
            <label>
              <span>{t("代理类型", "Proxy type")}</span>
              <AppSelect
                ariaLabel={t("代理类型", "Proxy type")}
                value={proxy.kind === "none" ? "http_connect" : proxy.kind}
                options={proxyKindOptions}
                onChange={(proxyKind) =>
                  setForm({
                    ...form,
                    proxy: {
                      ...defaultProxyConfig,
                      kind: proxyKind,
                    },
                    jump: defaultJumpConfig,
                  })
                }
              />
            </label>

            <div className="form-grid">
              <label>
                <span>{t("代理主机", "Proxy host")}</span>
                <input
                  value={proxy.host || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      proxy: { ...proxy, host: event.target.value },
                      jump: defaultJumpConfig,
                    })
                  }
                  placeholder="proxy.local"
                />
              </label>
              <label>
                <span>{t("代理端口", "Proxy port")}</span>
                <input
                  inputMode="numeric"
                  value={(proxy.port || "").toString()}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      proxy: { ...proxy, port: Number(event.target.value) || undefined },
                      jump: defaultJumpConfig,
                    })
                  }
                  placeholder="1080"
                />
              </label>
            </div>

            <div className="form-grid form-grid-wide">
              <label>
                <span>{t("代理用户名", "Proxy username")}</span>
                <input
                  {...usernameInputAttributes}
                  value={proxy.username || ""}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      proxy: { ...proxy, username: event.target.value },
                      jump: defaultJumpConfig,
                    })
                  }
                />
              </label>
              <label>
                <span>{t("代理密码", "Proxy password")}</span>
                <div className="input-with-toggle">
                  <input
                    type={showProxyPassword ? "text" : "password"}
                    value={proxy.password || ""}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        proxy: { ...proxy, password: event.target.value },
                        jump: defaultJumpConfig,
                      })
                    }
                  />
                  <button
                    className="field-toggle"
                    type="button"
                    aria-label={showProxyPassword ? t("隐藏代理密码", "Hide proxy password") : t("显示代理密码", "Show proxy password")}
                    onClick={() => setShowProxyPassword((value) => !value)}
                  >
                    {showProxyPassword ? (
                      <EyeOff className="ui-icon" aria-hidden="true" />
                    ) : (
                      <Eye className="ui-icon" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </label>
            </div>
          </>
        ) : null}

        {networkPathMode === "ssh_jump" ? (
          <>
            <label>
              <span>{t("跳板机连接", "Jump host")}</span>
              <AppSelect
                ariaLabel={t("跳板机连接", "Jump host")}
                value={jump.jump_connection_id || ""}
                options={[
                  { label: t("选择跳板机", "Select jump host"), value: "" },
                  ...jumpCandidates.map((item) => ({
                    label: `${item.name} · ${item.username}@${item.host}:${item.port.toString()}`,
                    value: item.id,
                  })),
                ]}
                disabled={jumpCandidates.length === 0}
                onChange={(jumpConnectionId) =>
                  setForm({
                    ...form,
                    proxy: defaultProxyConfig,
                    jump: {
                      kind: "ssh_jump",
                      jump_connection_id: jumpConnectionId,
                    },
                  })
                }
              />
            </label>
            <p className="connection-dialog-note">
              {t("当前连接会先登录跳板机，再通过 SSH 通道访问目标主机。", "Sign in to the jump host first, then reach the target over SSH.")}
            </p>
          </>
        ) : null}

        {networkPathMode === "direct" ? (
          <p className="connection-dialog-note">{t("当前连接将直接访问 SSH 主机。", "Connect directly to the SSH host.")}</p>
        ) : null}
      </section>
    );
  }

  function renderRdpTab() {
    const rdp = withDefaultRdpConfig(form.rdp);
    const gatewayMode = rdp.gateway?.mode || "disabled";
    const runnerRenderMode: Exclude<RdpRenderMode, "custom"> =
      rdp.runner.render_mode === "external" || !platformCapabilities.supportsEmbeddedRdp
        ? "external"
        : "embedded";
    const fullScreenMode: RdpDisplayMode =
      rdp.display.mode === "windowed" ? "embedded" : rdp.display.mode;
    const resolutionMode = rdp.display.dynamic_resize ? "adaptive" : "fixed";
    const fixedResolution = resolutionMode === "fixed";

    return (
      <div className="connection-dialog-fields">
        <section className="dialog-section">
          <div className="dialog-section-title">{t("显示", "Display")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("打开方式", "Open with")}</span>
              <AppSelect
                ariaLabel={t("RDP 打开方式", "RDP client")}
                value={runnerRenderMode}
                options={rdpRunnerModeOptions}
                onChange={(renderMode) =>
                  updateRdp({
                    runner: {
                      ...rdp.runner,
                      render_mode: renderMode,
                      preferred_runner:
                        renderMode === "external" ? defaultRdpExternalRunner : undefined,
                      custom_executable: undefined,
                      custom_args_template: undefined,
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("全屏模式", "Full screen")}</span>
              <AppSelect
                ariaLabel={t("RDP 全屏模式", "RDP full screen")}
                value={fullScreenMode}
                options={rdpDisplayOptions}
                onChange={(mode) =>
                  updateRdp({
                    display: {
                      ...rdp.display,
                      mode,
                      use_multimon: mode === "all_monitors",
                    },
                  })
                }
              />
            </label>
          </div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("分辨率", "Resolution")}</span>
              <AppSelect
                ariaLabel={t("RDP 分辨率", "RDP resolution")}
                value={resolutionMode}
                options={rdpResolutionModeOptions}
                onChange={(mode) =>
                  updateRdp({
                    display: {
                      ...rdp.display,
                      dynamic_resize: mode === "adaptive",
                    },
                  })
                }
              />
            </label>
            {fixedResolution ? (
              <>
                <label>
                  <span>{t("宽度", "Width")}</span>
                  <input
                    inputMode="numeric"
                    value={(rdp.display.width || "").toString()}
                    onChange={(event) =>
                      updateRdp({
                        display: {
                          ...rdp.display,
                          width: Number(event.target.value) || undefined,
                        },
                      })
                    }
                  />
                </label>
                <label>
                  <span>{t("高度", "Height")}</span>
                  <input
                    inputMode="numeric"
                    value={(rdp.display.height || "").toString()}
                    onChange={(event) =>
                      updateRdp({
                        display: {
                          ...rdp.display,
                          height: Number(event.target.value) || undefined,
                        },
                      })
                    }
                  />
                </label>
              </>
            ) : null}
            <label>
              <span>{t("缩放", "Scale")}</span>
              <span className="connection-dialog-scale-check">
                <input type="checkbox" checked readOnly />
                <span>{t("跟随系统", "System default")}</span>
              </span>
            </label>
          </div>
          {runnerRenderMode === "external" ? (
            <p className="connection-dialog-note connection-dialog-note-inline">
              {rdpExternalModeNote}
            </p>
          ) : null}
        </section>

        <section className="dialog-section">
          <div className="dialog-section-title">{t("资源重定向", "Redirection")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("音频", "Audio")}</span>
              <AppSelect
                ariaLabel={t("RDP 音频", "RDP audio")}
                value={rdp.resources.audio}
                options={rdpAudioOptions}
                onChange={(audio) =>
                  updateRdp({
                    resources: {
                      ...rdp.resources,
                      audio,
                    },
                  })
                }
              />
            </label>
          </div>
          <div className="connection-dialog-checks">
            {[
              ["clipboard", t("剪贴板", "Clipboard")],
              ["drives", t("磁盘", "Drives")],
              ["printers", t("打印机", "Printers")],
              ["smart_cards", t("智能卡", "Smart cards")],
            ].map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={Boolean(rdp.resources[key as keyof typeof rdp.resources])}
                  onChange={(event) =>
                    updateRdp({
                      resources: {
                        ...rdp.resources,
                        [key]: event.target.checked,
                      },
                    })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </section>

        <section className="dialog-section">
          <div className="dialog-section-title">{t("网关与 RemoteApp", "Gateway and RemoteApp")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("网关", "Gateway")}</span>
              <AppSelect
                ariaLabel={t("RDP 网关", "RDP gateway")}
                value={gatewayMode}
                options={rdpGatewayOptions}
                onChange={(mode) =>
                  updateRdp({
                    gateway:
                      mode === "disabled"
                        ? { ...defaultRdpConfig.gateway!, mode: "disabled" }
                        : {
                            ...(rdp.gateway || defaultRdpConfig.gateway!),
                            mode,
                          },
                  })
                }
              />
            </label>
            <label>
              <span>{t("网关主机", "Gateway host")}</span>
              <input
                disabled={gatewayMode === "disabled"}
                value={rdp.gateway?.host || ""}
                onChange={(event) =>
                  updateRdp({
                    gateway: {
                      ...(rdp.gateway || defaultRdpConfig.gateway!),
                      mode: gatewayMode === "disabled" ? "explicit" : gatewayMode,
                      host: event.target.value,
                    },
                  })
                }
                placeholder="gateway.example.com"
              />
            </label>
          </div>

          <div className="connection-dialog-checks">
            <label>
              <input
                type="checkbox"
                checked={rdp.remote_app.enabled}
                onChange={(event) =>
                  updateRdp({
                    remote_app: {
                      ...rdp.remote_app,
                      enabled: event.target.checked,
                    },
                  })
                }
              />
              <span>RemoteApp</span>
            </label>
          </div>
          {rdp.remote_app.enabled ? (
            <div className="form-grid form-grid-wide">
              <label>
                <span>{t("程序", "Program")}</span>
                <input
                  value={rdp.remote_app.program || ""}
                  onChange={(event) =>
                    updateRdp({
                      remote_app: {
                        ...rdp.remote_app,
                        program: event.target.value,
                      },
                    })
                  }
                  placeholder={t("RemoteApp 名称或程序路径", "RemoteApp name or path")}
                />
              </label>
              <label>
                <span>{t("参数", "Arguments")}</span>
                <input
                  value={rdp.remote_app.args || ""}
                  onChange={(event) =>
                    updateRdp({
                      remote_app: {
                        ...rdp.remote_app,
                        args: event.target.value,
                      },
                    })
                  }
                />
              </label>
            </div>
          ) : null}
        </section>

      </div>
    );
  }

  function renderVncTab() {
    const vnc = withDefaultVncConfig(form.vnc);
    const renderMode = vnc.runner.render_mode;

    return (
      <div className="connection-dialog-fields">
        <section className="dialog-section">
          <div className="dialog-section-title">{t("显示", "Display")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("打开方式", "Open with")}</span>
              <AppSelect
                ariaLabel={t("VNC 打开方式", "VNC client")}
                value={renderMode}
                options={vncRunnerModeOptions}
                onChange={(nextRenderMode) =>
                  updateVnc({
                    runner: {
                      ...vnc.runner,
                      render_mode: nextRenderMode,
                      preferred_runner:
                        nextRenderMode === "embedded" || nextRenderMode === "windowed"
                          ? "novnc"
                          : "vncviewer",
                      custom_executable:
                        nextRenderMode === "custom" ? vnc.runner.custom_executable || "" : "",
                      custom_args_template:
                        nextRenderMode === "custom" ? vnc.runner.custom_args_template || "" : "",
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("缩放模式", "Scaling")}</span>
              <AppSelect
                ariaLabel={t("VNC 缩放模式", "VNC scaling")}
                value={vnc.display.scale_mode}
                options={vncScaleModeOptions}
                onChange={(scaleMode) =>
                  updateVnc({
                    display: {
                      ...vnc.display,
                      scale_mode: scaleMode,
                    },
                  })
                }
              />
            </label>
          </div>
          <div className="connection-dialog-checks">
            <label>
              <input
                type="checkbox"
                checked={vnc.display.resize_session}
                onChange={(event) =>
                  updateVnc({
                    display: {
                      ...vnc.display,
                      resize_session: event.target.checked,
                    },
                  })
                }
              />
              <span>{t("请求远端分辨率跟随窗口", "Resize remote desktop to window")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={vnc.display.clip_viewport}
                onChange={(event) =>
                  updateVnc({
                    display: {
                      ...vnc.display,
                      clip_viewport: event.target.checked,
                    },
                  })
                }
              />
              <span>{t("裁剪视口", "Clip viewport")}</span>
            </label>
          </div>
        </section>

        <section className="dialog-section">
          <div className="dialog-section-title">{t("输入", "Input")}</div>
          <div className="connection-dialog-checks">
            <label>
              <input
                type="checkbox"
                checked={vnc.input.shared}
                onChange={(event) =>
                  updateVnc({
                    input: {
                      ...vnc.input,
                      shared: event.target.checked,
                    },
                  })
                }
              />
              <span>{t("共享会话", "Shared session")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={vnc.input.clipboard}
                onChange={(event) =>
                  updateVnc({
                    input: {
                      ...vnc.input,
                      clipboard: event.target.checked,
                    },
                  })
                }
              />
              <span>{t("剪贴板", "Clipboard")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={vnc.input.view_only}
                onChange={(event) =>
                  updateVnc({
                    input: {
                      ...vnc.input,
                      view_only: event.target.checked,
                    },
                  })
                }
              />
              <span>{t("只看不控", "View only")}</span>
            </label>
          </div>
        </section>

        <section className="dialog-section">
          <div className="dialog-section-title">{t("性能", "Performance")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("预设", "Preset")}</span>
              <AppSelect
                ariaLabel={t("VNC 性能预设", "VNC performance")}
                value={vnc.performance.preset}
                options={vncPerformanceOptions}
                onChange={(preset) => {
                  const presetDefaults = vncPerformancePresetDefaults[preset];
                  updateVnc({
                    performance: {
                      ...vnc.performance,
                      preset,
                      quality_level: presetDefaults.quality_level,
                      compression_level: presetDefaults.compression_level,
                    },
                  });
                }}
              />
            </label>
            <label>
              <span>{t("质量等级", "Quality")}</span>
              <input
                inputMode="numeric"
                min={0}
                max={9}
                value={(
                  vnc.performance.quality_level ??
                  vncPerformancePresetDefaults[vnc.performance.preset].quality_level
                ).toString()}
                onChange={(event) =>
                  updateVnc({
                    performance: {
                      ...vnc.performance,
                      quality_level: Number(event.target.value) || 0,
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("压缩等级", "Compression")}</span>
              <input
                inputMode="numeric"
                min={0}
                max={9}
                value={(
                  vnc.performance.compression_level ??
                  vncPerformancePresetDefaults[vnc.performance.preset].compression_level
                ).toString()}
                onChange={(event) =>
                  updateVnc({
                    performance: {
                      ...vnc.performance,
                      compression_level: Number(event.target.value) || 0,
                    },
                  })
                }
              />
            </label>
          </div>
        </section>

        <section className="dialog-section dialog-section-last">
          <div className="dialog-section-title">Runner</div>
          {renderMode === "custom" ? (
            <div className="form-grid form-grid-wide">
              <label>
                <span>{t("客户端路径", "Client path")}</span>
                <input
                  value={vnc.runner.custom_executable || ""}
                  onChange={(event) =>
                    updateVnc({
                      runner: {
                        ...vnc.runner,
                        custom_executable: event.target.value,
                      },
                    })
                  }
                  placeholder="vncviewer.exe"
                />
              </label>
              <label>
                <span>{t("参数模板", "Argument template")}</span>
                <input
                  value={vnc.runner.custom_args_template || ""}
                  onChange={(event) =>
                    updateVnc({
                      runner: {
                        ...vnc.runner,
                        custom_args_template: event.target.value,
                      },
                    })
                  }
                  placeholder="{target}"
                />
              </label>
            </div>
          ) : null}
          <label>
            <span>{t("附加 runner 参数", "Extra client arguments")}</span>
            <textarea
              rows={3}
              value={vnc.raw_runner_args || ""}
              onChange={(event) => updateVnc({ raw_runner_args: event.target.value })}
              placeholder={t("仅用于外部 viewer，不要写入 password/passwd 参数", "External viewers only. Omit password and passwd arguments.")}
            />
          </label>
          <p className="connection-dialog-note">
            {t("内嵌和 RDP 窗口模式使用 noVNC 与 MXterm 本地桥接；外部 viewer 不会接收保存的密码。", "Embedded and RDP windows use noVNC and the local bridge. External viewers never receive saved passwords.")}
          </p>
        </section>
      </div>
    );
  }

  function renderAdvancedTab() {
    if (isVnc) {
      return (
        <section className="dialog-section dialog-section-last">
          <div className="dialog-section-title">{t("高级", "Advanced")}</div>
          <p className="connection-dialog-note">
            {t("VNC v1 不使用 SSH 代理、跳板机或终端编码；显示、输入、性能和 runner 设置请在 VNC 页调整。", "VNC v1 does not use SSH proxies, jump hosts or terminal encoding. Adjust display, input, performance and client options under VNC.")}
          </p>
        </section>
      );
    }

    if (isRdp) {
      const rdp = withDefaultRdpConfig(form.rdp);
      return (
        <section className="dialog-section dialog-section-last">
          <div className="dialog-section-title">{t("性能与安全", "Performance and security")}</div>
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("性能预设", "Performance preset")}</span>
              <AppSelect
                ariaLabel={t("RDP 性能预设", "RDP performance")}
                value={rdp.performance.preset}
                options={rdpPerformanceOptions}
                onChange={(preset) =>
                  updateRdp({
                    performance: {
                      ...rdp.performance,
                      preset,
                    },
                  })
                }
              />
            </label>
          </div>
          <p className="connection-dialog-note">
            {t("RDP 登录账号与密码在基础页配置；高级安全项只控制 NLA 与证书策略。", "Set RDP credentials under General. Advanced security controls NLA and certificate handling.")}
          </p>
          <div className="form-grid form-grid-wide">
            <label>
              <span>NLA</span>
              <AppSelect
                ariaLabel="RDP NLA"
                value={rdp.security.nla}
                options={rdpNlaOptions}
                onChange={(nla) =>
                  updateRdp({
                    security: {
                      ...rdp.security,
                      nla,
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("证书策略", "Certificates")}</span>
              <AppSelect
                ariaLabel={t("RDP 证书策略", "RDP certificates")}
                value={rdp.security.certificate_policy}
                options={rdpCertificateOptions}
                onChange={(certificatePolicy) =>
                  updateRdp({
                    security: {
                      ...rdp.security,
                      certificate_policy: certificatePolicy,
                    },
                  })
                }
              />
            </label>
          </div>
          <div className="connection-dialog-checks">
            {[
              ["desktop_background", t("桌面背景", "Wallpaper")],
              ["font_smoothing", t("字体平滑", "Font smoothing")],
              ["visual_styles", t("视觉样式", "Visual styles")],
            ].map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={Boolean(rdp.performance[key as keyof typeof rdp.performance])}
                  onChange={(event) =>
                    updateRdp({
                      performance: {
                        ...rdp.performance,
                        [key]: event.target.checked,
                      },
                    })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <label>
            <span>{t("原始 .rdp 设置", "Raw .rdp options")}</span>
            <textarea
              rows={4}
              value={rdp.raw_rdp_settings || ""}
              onChange={(event) => updateRdp({ raw_rdp_settings: event.target.value })}
              placeholder={t("每行形如 key:type:value，不要写入 password 字段", "One key:type:value per line. Omit password fields.")}
            />
          </label>
        </section>
      );
    }

    const advanced = form.advanced || defaultAdvancedConfig;
    return (
      <section className="dialog-section dialog-section-last">
        <div className="dialog-section-title">{t("高级", "Advanced")}</div>
        <div className="form-grid form-grid-wide">
          <label>
            <span>{t("连接超时（毫秒）", "Connect timeout (ms)")}</span>
            <input
              inputMode="numeric"
              value={advanced.connect_timeout_ms.toString()}
              onChange={(event) =>
                setForm({
                  ...form,
                  advanced: {
                    ...advanced,
                    connect_timeout_ms: Number(event.target.value) || 30_000,
                  },
                })
              }
            />
          </label>
          <label>
            <span>{t("认证超时（毫秒）", "Auth timeout (ms)")}</span>
            <input
              inputMode="numeric"
              value={advanced.auth_timeout_ms.toString()}
              onChange={(event) =>
                setForm({
                  ...form,
                  advanced: {
                    ...advanced,
                    auth_timeout_ms: Number(event.target.value) || 45_000,
                  },
                })
              }
            />
          </label>
        </div>
        <div className="form-grid form-grid-wide">
          <label>
            <span>{t("心跳间隔（毫秒）", "Keepalive (ms)")}</span>
            <input
              inputMode="numeric"
              value={advanced.keepalive_interval_ms.toString()}
              onChange={(event) =>
                setForm({
                  ...form,
                  advanced: {
                    ...advanced,
                    keepalive_interval_ms: Number(event.target.value) || 20_000,
                  },
                })
              }
            />
          </label>
          <label>
            <span>{t("终端显示编码", "Terminal encoding")}</span>
            <AppSelect
              ariaLabel={t("终端显示编码", "Terminal encoding")}
              value={normalizeTerminalEncoding(advanced.terminal_encoding)}
              options={terminalEncodingOptions}
              onChange={(terminalEncoding) =>
                setForm({
                  ...form,
                  advanced: {
                    ...advanced,
                    terminal_encoding: terminalEncoding as ConnectionTerminalEncoding,
                  },
                })
              }
            />
          </label>
        </div>
        <div className="connection-dialog-checks">
          <label>
            <input
              type="checkbox"
              checked={advanced.x11_forwarding?.enabled === true}
              onChange={(event) =>
                setForm({
                  ...form,
                  advanced: {
                    ...advanced,
                    x11_forwarding: {
                      ...(advanced.x11_forwarding || defaultAdvancedConfig.x11_forwarding),
                      enabled: event.target.checked,
                    },
                  },
                })
              }
            />
            <span>{t("启用 X11 Forwarding", "Enable X11 forwarding")}</span>
          </label>
        </div>
        {advanced.x11_forwarding?.enabled ? (
          <div className="form-grid form-grid-wide">
            <label>
              <span>{t("X11 访问权限", "X11 access")}</span>
              <AppSelect
                ariaLabel={t("X11 访问权限", "X11 access")}
                value={advanced.x11_forwarding.trusted ? "trusted" : "untrusted"}
                options={[
                  { label: t("非信任（-X）", "Untrusted (-X)"), value: "untrusted" },
                  { label: t("信任（-Y）", "Trusted (-Y)"), value: "trusted" },
                ]}
                onChange={(value) =>
                  setForm({
                    ...form,
                    advanced: {
                      ...advanced,
                      x11_forwarding: {
                        ...advanced.x11_forwarding,
                        enabled: true,
                        trusted: value === "trusted",
                      },
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("本地 X11 Display", "Local X11 display")}</span>
              <input
                placeholder={t("自动检测，例如 127.0.0.1:0 或 :0", "Auto-detect, e.g. :0")}
                value={advanced.x11_forwarding.display || ""}
                onChange={(event) =>
                  setForm({
                    ...form,
                    advanced: {
                      ...advanced,
                      x11_forwarding: {
                        ...(advanced.x11_forwarding || defaultAdvancedConfig.x11_forwarding),
                        display: event.target.value,
                      },
                    },
                  })
                }
              />
            </label>
            <label>
              <span>{t("xauth 路径（可选）", "xauth path (optional)")}</span>
              <input
                placeholder={t("自动查找 xauth", "Find xauth automatically")}
                value={advanced.x11_forwarding.xauth_path || ""}
                onChange={(event) =>
                  setForm({
                    ...form,
                    advanced: {
                      ...advanced,
                      x11_forwarding: {
                        ...(advanced.x11_forwarding || defaultAdvancedConfig.x11_forwarding),
                        xauth_path: event.target.value,
                      },
                    },
                  })
                }
              />
            </label>
          </div>
        ) : null}
        {advanced.x11_forwarding?.enabled ? (
          <p className="connection-dialog-note">
            {t("需要本机运行 X Server 并配置 xauth，图形窗口在本机桌面打开。", "A local X server and xauth are required. Windows open on this computer.")}
            {advanced.x11_forwarding.trusted
              ? t("信任模式允许远端程序访问本地 X 会话，请仅用于可信主机。", "Trusted mode grants remote programs access to your local X session. Only use it with trusted hosts.")
              : t("非信任模式需要 X Server 支持 SECURITY 扩展，20 分钟后启动新的图形程序需重新连接。", "Untrusted mode requires the X SECURITY extension. Reconnect after 20 minutes to launch new GUI apps.")}
          </p>
        ) : null}
      </section>
    );
  }

  function changeProtocol(nextProtocol: ConnectionProtocol) {
    if (nextProtocol === protocol) {
      return;
    }
    setFeedback(null);
    setTestState("idle");
    setActiveTab("basic");
    setShowPassword(false);
    setForm((current) => {
      const serialEndpoint = usesSerialEndpoint(current);
      // A LAN session sends its password in cleartext. Never carry another protocol's secret over.
      if (nextProtocol === "uulan" || current.protocol === "uulan") {
        current = { ...current, port: protocolDefaultPorts[nextProtocol], username: "",
          credential_mode: "inline", credential_id: "", inline_password: "", inline_password_touched: true };
      }
      if (nextProtocol === "rdp") {
        return {
          ...current,
          protocol: "rdp",
          host: serialEndpoint ? "" : current.host,
          port: serialEndpoint
            ? protocolDefaultPorts.rdp
            : current.port === protocolDefaultPorts.ssh
              ? protocolDefaultPorts.rdp
              : current.port,
          credential_mode: current.credential_mode || "inline",
          credential_id: current.credential_mode === "saved" ? current.credential_id || "" : "",
          inline_auth_kind: "password",
          inline_password: current.credential_mode === "inline" ? current.inline_password || "" : "",
          inline_password_touched:
            current.credential_mode === "inline" ? current.inline_password_touched || false : false,
          inline_private_key_path: "",
          inline_private_key_passphrase: "",
          inline_private_key_passphrase_touched: false,
          prompt_auth_kind: undefined,
          proxy: defaultProxyConfig,
          jump: defaultJumpConfig,
          advanced: defaultAdvancedConfig,
          rdp: withDefaultRdpConfig(current.rdp),
          vnc: withDefaultVncConfig(current.vnc),
        };
      }

      if (nextProtocol === "vnc" || nextProtocol === "uulan") {
        return {
          ...current,
          protocol: nextProtocol,
          uulan: nextProtocol === "uulan" ? current.uulan ?? defaultUulanConfig : undefined,
          host: serialEndpoint ? "" : current.host,
          port: nextProtocol === "uulan" ? protocolDefaultPorts.uulan : serialEndpoint
            ? protocolDefaultPorts.vnc
            : current.port === protocolDefaultPorts.ssh || current.port === protocolDefaultPorts.rdp
              ? protocolDefaultPorts.vnc
              : current.port,
          credential_mode: current.credential_mode || "inline",
          credential_id: current.credential_mode === "saved" ? current.credential_id || "" : "",
          inline_auth_kind: "password",
          inline_password: current.credential_mode === "inline" ? current.inline_password || "" : "",
          inline_password_touched:
            current.credential_mode === "inline" ? current.inline_password_touched || false : false,
          inline_private_key_path: "",
          inline_private_key_passphrase: "",
          inline_private_key_passphrase_touched: false,
          prompt_auth_kind: undefined,
          proxy: defaultProxyConfig,
          jump: defaultJumpConfig,
          advanced: defaultAdvancedConfig,
          rdp: withDefaultRdpConfig(current.rdp),
          vnc: withDefaultVncConfig(current.vnc),
        };
      }

      if (nextProtocol === "telnet") {
        return {
          ...current,
          protocol: "telnet",
          host: serialEndpoint ? "" : current.host,
          port: serialEndpoint
            ? protocolDefaultPorts.telnet
            : current.port === protocolDefaultPorts.ssh ||
                current.port === protocolDefaultPorts.rdp ||
                current.port === protocolDefaultPorts.vnc
              ? protocolDefaultPorts.telnet
              : current.port,
          username: "",
          credential_mode: "prompt",
          credential_id: "",
          inline_auth_kind: undefined,
          inline_password: "",
          inline_password_touched: false,
          inline_private_key_path: "",
          inline_private_key_passphrase: "",
          inline_private_key_passphrase_touched: false,
          prompt_auth_kind: undefined,
          proxy: defaultProxyConfig,
          jump: defaultJumpConfig,
          advanced: defaultAdvancedConfig,
          rdp: withDefaultRdpConfig(current.rdp),
          vnc: withDefaultVncConfig(current.vnc),
          telnet: withDefaultTelnetConfig(current.telnet),
          serial: withDefaultSerialConfig(current.serial),
        };
      }

      if (nextProtocol === "serial") {
        const serial = withDefaultSerialConfig(current.serial);
        return {
          ...current,
          protocol: "serial",
          host: serial.port_name || current.host,
          port: 1,
          username: "",
          credential_mode: "prompt",
          credential_id: "",
          inline_auth_kind: undefined,
          inline_password: "",
          inline_password_touched: false,
          inline_private_key_path: "",
          inline_private_key_passphrase: "",
          inline_private_key_passphrase_touched: false,
          prompt_auth_kind: undefined,
          proxy: defaultProxyConfig,
          jump: defaultJumpConfig,
          advanced: defaultAdvancedConfig,
          rdp: withDefaultRdpConfig(current.rdp),
          vnc: withDefaultVncConfig(current.vnc),
          telnet: withDefaultTelnetConfig(current.telnet),
          serial,
        };
      }

      return {
        ...current,
        protocol: "ssh",
        host: serialEndpoint ? "" : current.host,
        port: serialEndpoint
          ? protocolDefaultPorts.ssh
          : current.port === protocolDefaultPorts.rdp ||
              current.port === protocolDefaultPorts.vnc ||
              current.port === protocolDefaultPorts.telnet ||
              current.port === protocolDefaultPorts.serial
            ? protocolDefaultPorts.ssh
            : current.port,
        credential_mode:
          current.credential_mode === "prompt" ? "inline" : current.credential_mode,
        inline_auth_kind: current.inline_auth_kind || "password",
        proxy: current.proxy || defaultProxyConfig,
        jump: current.jump || defaultJumpConfig,
        advanced: current.advanced || defaultAdvancedConfig,
      };
    });
  }

  function updateRdp(patch: Partial<RdpConnectionConfig>) {
    setForm((current) => ({
      ...current,
      rdp: withDefaultRdpConfig({
        ...withDefaultRdpConfig(current.rdp),
        ...patch,
      }),
    }));
  }

  function updateVnc(patch: Partial<VncConnectionConfig>) {
    setForm((current) => ({
      ...current,
      vnc: withDefaultVncConfig({
        ...withDefaultVncConfig(current.vnc),
        ...patch,
      }),
    }));
  }

  function changeInlineAuthKind(authKind: ConnectionAuthKind) {
    setForm(
      authKind === "password"
        ? {
            ...form,
            inline_auth_kind: "password",
            inline_password_touched: true,
            inline_private_key_path: "",
            inline_private_key_passphrase: "",
            inline_private_key_passphrase_touched: false,
          }
        : {
            ...form,
            inline_auth_kind: "private_key",
            inline_password: "",
            inline_password_touched: false,
            inline_private_key_passphrase_touched: false,
          },
    );
  }

  async function toggleInlinePasswordVisibility() {
    if (showPassword) {
      setShowPassword(false);
      return;
    }
    if (!form.inline_password && !form.inline_password_touched && connection?.protocol === form.protocol && connection?.id) {
      await revealInlineSecret("password");
      return;
    }
    setShowPassword(true);
  }

  async function toggleInlinePassphraseVisibility() {
    if (showPassphrase) {
      setShowPassphrase(false);
      return;
    }
    if (!form.inline_private_key_passphrase && connection?.id) {
      await revealInlineSecret("private_key");
      return;
    }
    setShowPassphrase(true);
  }

  async function revealInlineSecret(authKind: ConnectionAuthKind) {
    if (!connection?.id) {
      return;
    }
    const id = ++revealRequest.current;
    setRevealBusy(true);
    setFeedback(null);
    try {
      const secret = await connectionRevealInlineSecret(connection.id);
      if (id !== revealRequest.current || secret.auth_kind !== authKind) {
        return;
      }
      if (authKind === "password") {
        setForm((current) => current.protocol !== connection.protocol || current.inline_password_touched ? current : ({
          ...current,
          inline_password: secret.password || "",
          inline_password_touched: false,
        }));
        setShowPassword(true);
      } else {
        setForm((current) => ({
          ...current,
          inline_private_key_passphrase: secret.private_key_passphrase || "",
          inline_private_key_passphrase_touched: false,
        }));
        setShowPassphrase(true);
      }
    } catch (nextError) {
      if (id !== revealRequest.current) return;
      setTestState("error");
      setFeedback(describeDialogError(nextError));
    } finally {
      if (id === revealRequest.current) setRevealBusy(false);
    }
  }
}

function formFromConnection(
  connection: ConnectionProfile,
  groups: ConnectionDialogGroup[] = [],
): ConnectionProfileInput {
  const credentialMode = connection.credential_mode || "inline";
  const legacyAuthKind =
    connection.auth_kind ||
    (connection.private_key_path ? "private_key" : "password");
  const inlineAuthKind = connection.inline_auth_kind || legacyAuthKind;

  return {
    id: connection.id,
    protocol: connection.protocol || "ssh",
    name: connection.name,
    group: resolveGroupName(connection.group, groups),
    host: connection.host,
    port: connection.port,
    username: connection.username,
    credential_mode: credentialMode,
    credential_id: connection.credential_id || "",
    inline_auth_kind: inlineAuthKind,
    inline_password: "",
    inline_password_touched: false,
    inline_private_key_path:
      connection.inline_private_key_path || connection.private_key_path || "",
    inline_private_key_passphrase: "",
    inline_private_key_passphrase_touched: false,
    prompt_auth_kind: connection.prompt_auth_kind || inlineAuthKind || "password",
    jump: connection.jump || defaultJumpConfig,
    proxy: {
      ...defaultProxyConfig,
      ...connection.proxy,
    },
    advanced: {
      ...defaultAdvancedConfig,
      ...connection.advanced,
    },
    rdp: withDefaultRdpConfig(connection.rdp),
    vnc: withDefaultVncConfig(connection.vnc),
    uulan: connection.protocol === "uulan" ? { ...defaultUulanConfig, ...connection.uulan } : undefined,
    telnet: withDefaultTelnetConfig(connection.telnet),
    serial: withDefaultSerialConfig(connection.serial),
    notes: connection.notes || "",
    is_favorite: connection.is_favorite,
    last_connected_at: connection.last_connected_at || "",
    remote_os_id: connection.remote_os_id || "",
    remote_os_name: connection.remote_os_name || "",
    remote_os_version: connection.remote_os_version || "",
  };
}

function duplicateFormFromConnection(
  connection: ConnectionProfile,
  connections: ConnectionProfile[],
  groups: ConnectionDialogGroup[] = [],
): ConnectionProfileInput {
  return {
    ...formFromConnection(connection, groups),
    id: undefined,
    source_connection_id: connection.id,
    name: nextDuplicateConnectionName(connection.name, connections),
    is_favorite: false,
    last_connected_at: undefined,
    remote_os_id: undefined,
    remote_os_name: undefined,
    remote_os_version: undefined,
  };
}

function nextDuplicateConnectionName(name: string, connections: ConnectionProfile[]) {
  const names = new Set(connections.map((connection) => connection.name.trim().toLocaleLowerCase()));
  const baseName = t("{0} - 副本", "{0} - Copy", name.trim());
  if (!names.has(baseName.toLocaleLowerCase())) {
    return baseName;
  }
  let suffix = 2;
  while (names.has(`${baseName} (${suffix.toString()})`.toLocaleLowerCase())) {
    suffix += 1;
  }
  return `${baseName} (${suffix.toString()})`;
}

function normalizeForSubmit(
  form: ConnectionProfileInput,
  credentials: CredentialProfile[],
): ConnectionProfileInput {
  if ((form.protocol || "ssh") === "rdp") {
    const savedCredential =
      form.credential_mode === "saved" && form.credential_id
        ? credentials.find((credential) => credential.id === form.credential_id)
        : null;
    const credentialMode = form.credential_mode || "prompt";

    return {
      ...form,
      protocol: "rdp",
      username:
        credentialMode === "saved" ? savedCredential?.username || form.username : form.username,
      port: Number(form.port) || 3389,
      credential_mode: credentialMode,
      credential_id: credentialMode === "saved" ? form.credential_id?.trim() || "" : undefined,
      inline_auth_kind: credentialMode === "inline" ? "password" : undefined,
      inline_password: credentialMode === "inline" ? form.inline_password : undefined,
      inline_password_touched:
        credentialMode === "inline" ? form.inline_password_touched || false : false,
      inline_private_key_path: undefined,
      inline_private_key_passphrase: undefined,
      inline_private_key_passphrase_touched: false,
      prompt_auth_kind: undefined,
      proxy: { kind: "none" },
      jump: { kind: "none" },
      advanced: defaultAdvancedConfig,
      rdp: withDefaultRdpConfig(form.rdp),
      vnc: undefined,
      uulan: undefined,
      telnet: undefined,
      serial: undefined,
    };
  }

  if (form.protocol === "uulan" || form.protocol === "vnc") {
    const savedCredential =
      form.credential_mode === "saved" && form.credential_id
        ? credentials.find((credential) => credential.id === form.credential_id)
        : null;
    const credentialMode = form.credential_mode || "prompt";

    const viewer = {
      ...form,
      credential_mode: credentialMode,
      credential_id: credentialMode === "saved" ? form.credential_id?.trim() || "" : undefined,
      inline_auth_kind: credentialMode === "inline" ? "password" : undefined,
      inline_password: credentialMode === "inline" ? form.inline_password : undefined,
      inline_password_touched:
        credentialMode === "inline" ? form.inline_password_touched || false : false,
      inline_private_key_path: undefined,
      inline_private_key_passphrase: undefined,
      inline_private_key_passphrase_touched: false,
      prompt_auth_kind: undefined,
      proxy: { kind: "none" },
      jump: { kind: "none" },
      advanced: defaultAdvancedConfig,
    } as const;

    if (form.protocol === "uulan") {
      return {
        ...viewer,
        protocol: "uulan",
        username: "",
        port: Number(form.port),
        uulan: form.uulan ?? defaultUulanConfig,
        vnc: undefined,
        rdp: undefined,
        telnet: undefined,
        serial: undefined,
      };
    }
    return {
      ...viewer,
      protocol: "vnc",
      username: credentialMode === "saved" ? savedCredential?.username || form.username : form.username,
      port: Number(form.port) || 5900,
      vnc: withDefaultVncConfig(form.vnc),
      uulan: undefined,
      rdp: undefined,
      telnet: undefined,
      serial: undefined,
    };
  }

  if ((form.protocol || "ssh") === "telnet") {
    return {
      ...form,
      protocol: "telnet",
      username: "",
      port: Number(form.port) || 23,
      credential_mode: "prompt",
      credential_id: undefined,
      inline_auth_kind: undefined,
      inline_password: undefined,
      inline_password_touched: false,
      inline_private_key_path: undefined,
      inline_private_key_passphrase: undefined,
      inline_private_key_passphrase_touched: false,
      prompt_auth_kind: undefined,
      proxy: { kind: "none" },
      jump: { kind: "none" },
      advanced: defaultAdvancedConfig,
      rdp: undefined,
      vnc: undefined,
      uulan: undefined,
      telnet: withDefaultTelnetConfig(form.telnet),
      serial: undefined,
    };
  }

  if ((form.protocol || "ssh") === "serial") {
    const serial = withDefaultSerialConfig(form.serial);
    const portName = serial.port_name || form.host;
    return {
      ...form,
      protocol: "serial",
      host: portName,
      port: 1,
      username: "",
      credential_mode: "prompt",
      credential_id: undefined,
      inline_auth_kind: undefined,
      inline_password: undefined,
      inline_password_touched: false,
      inline_private_key_path: undefined,
      inline_private_key_passphrase: undefined,
      inline_private_key_passphrase_touched: false,
      prompt_auth_kind: undefined,
      proxy: { kind: "none" },
      jump: { kind: "none" },
      advanced: defaultAdvancedConfig,
      rdp: undefined,
      vnc: undefined,
      uulan: undefined,
      telnet: undefined,
      serial: {
        ...serial,
        port_name: portName,
      },
    };
  }

  const jump = form.jump || defaultJumpConfig;
  const proxy = form.proxy || defaultProxyConfig;
  const savedUsername =
    form.credential_mode === "saved" && form.credential_id
      ? credentials.find((credential) => credential.id === form.credential_id)?.username || ""
      : "";

  return {
    ...form,
    protocol: "ssh",
    // saved 模式：用户名从所选账号回填，保证连接快照完整且后端校验通过
    username: form.credential_mode === "saved" ? savedUsername : form.username,
    port: Number(form.port) || 22,
    proxy:
      jump.kind === "ssh_jump" || proxy.kind === "none"
        ? { kind: "none" }
        : {
            ...proxy,
            port: Number(proxy.port) || undefined,
          },
    jump:
      jump.kind === "ssh_jump"
        ? {
            kind: "ssh_jump",
            jump_connection_id: jump.jump_connection_id?.trim() || "",
          }
        : { kind: "none" },
    advanced: {
      auth_timeout_ms:
        Number(form.advanced.auth_timeout_ms) || defaultAdvancedConfig.auth_timeout_ms,
      connect_timeout_ms:
        Number(form.advanced.connect_timeout_ms) ||
        defaultAdvancedConfig.connect_timeout_ms,
      keepalive_interval_ms:
        Number(form.advanced.keepalive_interval_ms) ||
        defaultAdvancedConfig.keepalive_interval_ms,
      terminal_encoding: normalizeTerminalEncoding(form.advanced.terminal_encoding),
      x11_forwarding: normalizeX11ForwardingConfig(form.advanced.x11_forwarding),
    },
    rdp: undefined,
    vnc: undefined,
    uulan: undefined,
    telnet: undefined,
    serial: undefined,
  };
}

function validateNetworkPath(form: ConnectionProfileInput): DialogFeedback | null {
  if (form.jump?.kind !== "ssh_jump" || form.jump.jump_connection_id?.trim()) {
    return null;
  }

  return {
    detail: t("SSH 跳板机模式需要选择一条已保存连接。", "Choose a saved connection as the SSH jump host."),
    title: t("请选择跳板机连接", "Select a jump host"),
  };
}

function buildGroupOptions(groups: ConnectionDialogGroup[], currentGroup: string): GroupOption[] {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const seenValues = new Set<string>();
  const options = groups.reduce<GroupOption[]>((items, group) => {
    const value = normalizeGroupName(group.name);
    if (!value || seenValues.has(value)) {
      return items;
    }

    seenValues.add(value);
    items.push({
      label: groupPathLabel(group, groupById),
      value,
    });
    return items;
  }, []);
  const trimmedCurrentGroup = normalizeGroupName(currentGroup);

  if (
    trimmedCurrentGroup &&
    !options.some((option) => option.value === trimmedCurrentGroup)
  ) {
    options.push({
      label: trimmedCurrentGroup,
      value: trimmedCurrentGroup,
    });
  }

  return options;
}

function resolveGroupName(
  value: string | null | undefined,
  groups: ConnectionDialogGroup[],
) {
  const groupName = normalizeGroupName(value);
  if (!groupName) {
    return "";
  }

  if (groups.some((group) => normalizeGroupName(group.name) === groupName)) {
    return groupName;
  }

  const legacyGroup = groups.find((group) => group.id === groupName);
  return normalizeGroupName(legacyGroup?.name) || groupName;
}

function normalizeGroupName(value: string | null | undefined) {
  return value?.trim() || "";
}

function withDefaultRdpConfig(value?: RdpConnectionConfig | null): RdpConnectionConfig {
  return {
    ...defaultRdpConfig,
    ...value,
    display: {
      ...defaultRdpConfig.display,
      ...value?.display,
    },
    resources: {
      ...defaultRdpConfig.resources,
      ...value?.resources,
    },
    gateway: {
      ...defaultRdpConfig.gateway!,
      ...value?.gateway,
    },
    remote_app: {
      ...defaultRdpConfig.remote_app,
      ...value?.remote_app,
    },
    performance: {
      ...defaultRdpConfig.performance,
      ...value?.performance,
    },
    security: {
      ...defaultRdpConfig.security,
      ...value?.security,
    },
    runner: {
      ...defaultRdpConfig.runner,
      ...value?.runner,
    },
  };
}

function withDefaultVncConfig(value?: VncConnectionConfig | null): VncConnectionConfig {
  return {
    ...defaultVncConfig,
    ...value,
    display: {
      ...defaultVncConfig.display,
      ...value?.display,
    },
    input: {
      ...defaultVncConfig.input,
      ...value?.input,
    },
    performance: {
      ...defaultVncConfig.performance,
      ...value?.performance,
    },
    security: {
      ...defaultVncConfig.security,
      ...value?.security,
    },
    runner: {
      ...defaultVncConfig.runner,
      ...value?.runner,
    },
  };
}

function withDefaultTelnetConfig(value?: ConnectionProfileInput["telnet"]): NonNullable<ConnectionProfileInput["telnet"]> {
  return {
    ...defaultTelnetConfig,
    ...value,
  };
}

function withDefaultSerialConfig(value?: SerialConnectionConfig | null): SerialConnectionConfig {
  return {
    ...defaultSerialConfig,
    ...value,
    baud_rate: Number(value?.baud_rate) || defaultSerialConfig.baud_rate,
    port_name: value?.port_name || "",
  };
}

function usesSerialEndpoint(form: ConnectionProfileInput): boolean {
  const serial = withDefaultSerialConfig(form.serial);
  return (
    (form.protocol || "ssh") === "serial" ||
    (form.port === protocolDefaultPorts.serial && Boolean(serial.port_name) && form.host === serial.port_name)
  );
}

function groupPathLabel(
  group: ConnectionDialogGroup,
  groupById: Map<string, ConnectionDialogGroup>,
) {
  const names = [group.name];
  let parentId = group.parentId || null;
  const visited = new Set<string>([group.id]);

  while (parentId && !visited.has(parentId)) {
    const parent = groupById.get(parentId);
    if (!parent) {
      break;
    }
    names.unshift(parent.name);
    visited.add(parent.id);
    parentId = parent.parentId || null;
  }

  return names.join(" / ");
}

function tabForError(error: unknown): ConnectionDialogTab {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  if (code.startsWith("connection_proxy_")) {
    return "proxy";
  }
  if (code.startsWith("rdp_raw_") || code.startsWith("rdp_runner_")) {
    return "advanced";
  }
  if (code.startsWith("rdp_")) {
    return "rdp";
  }
  if (code === "uulan_video_invalid") return "uulan";
  if (code.startsWith("vnc_")) {
    return "vnc";
  }
  if (
    code === "connection_connect_timeout_invalid" ||
    code === "connection_auth_timeout_invalid" ||
    code === "connection_keepalive_invalid" ||
    code === "connection_terminal_encoding_invalid" ||
    code.startsWith("x11_")
  ) {
    return "advanced";
  }
  return "basic";
}

function describeHostKeyFeedback(error: ParsedHostKeyError): DialogFeedback {
  if (error.decision === "changed") {
    return {
      detail: t("检测到主机 SSH 指纹已变化。若非预期的重装或换密钥，请谨慎处理。", "The SSH fingerprint changed. Verify any reinstall or key rotation before proceeding."),
      hostKey: error.hostKey,
      hostKeyDecision: error.decision,
      oldHostKeyFingerprint: error.oldFingerprint,
      title: t("主机密钥已变化，连接已阻断", "Host key changed. Connection blocked."),
    };
  }

  return {
    detail: t("首次连接该主机，需要确认主机密钥。核对指纹无误后再信任并继续测试。", "First connection to this host. Verify the fingerprint before trusting it and continuing the test."),
    hostKey: error.hostKey,
    hostKeyDecision: error.decision,
    oldHostKeyFingerprint: null,
    title: t("首次连接该主机，需要确认主机密钥", "Verify the host key for this first connection"),
  };
}

function describeDialogError(error: unknown): DialogFeedback {
  const code = errorCode(error);
  const rawMessage = errorRawMessage(error);
  const raw = rawMessage.toLowerCase();

  if (isTimeoutError(code, raw)) {
    return {
      title: t("连接超时", "Connection timed out"),
      detail: t("在限定时间内无法连接到目标主机，请检查 IP、端口、防火墙、代理或网络连通性。", "Check the host address, port, firewall, proxy and network."),
      rawMessage,
    };
  }

  if (raw.includes("connection refused") || raw.includes("actively refused")) {
    return {
      title: t("端口无法连接", "Port unavailable"),
      detail: t("目标主机拒绝了连接，请确认 SSH 服务已启动、端口正确，或安全组允许访问。", "Connection refused. Check the SSH service, port and security group."),
      rawMessage,
    };
  }

  if (raw.includes("no route") || raw.includes("unreachable")) {
    return {
      title: t("主机不可达", "Host unreachable"),
      detail: t("本机到目标主机没有可用路由，请检查 VPN、网段、网关或代理配置。", "No route to the host. Check the VPN, subnet, gateway or proxy."),
      rawMessage,
    };
  }

  if (code.includes("auth") || raw.includes("auth")) {
    return {
      title: t("认证失败", "Authentication failed"),
      detail: t("请检查账号的用户名、密码或私钥是否匹配服务器配置。", "Verify the username, password or private key against the server configuration."),
      rawMessage,
    };
  }

  if (code.startsWith("proxy_") || code.includes("proxy")) {
    return {
      title: t("代理连接失败", "Proxy connection failed"),
      detail: t("请检查代理类型、代理地址端口以及代理用户名密码。", "Check the proxy type, address, port and credentials."),
      rawMessage,
    };
  }

  return {
    title: formatError(error),
    detail: t("请根据提示调整配置后重试。", "Review these settings and retry."),
    rawMessage,
  };
}

function formatAddress(connection: ConnectionProfileInput) {
  const username = connection.username || "user";
  const host = connection.host || "host";
  const protocol = connection.protocol || "ssh";
  if (protocol === "rdp") {
    return `RDP ${username}@${host}:${connection.port.toString()}`;
  }
  if (protocol === "uulan") return `UULAN ${host}:${connection.port}`;
  if (protocol === "vnc") {
    return `VNC ${username}@${host}:${connection.port.toString()}`;
  }
  if (protocol === "telnet") {
    return `Telnet ${host}:${connection.port.toString()}`;
  }
  if (protocol === "serial") {
    return t("串口 {0}", "Serial {0}", connection.serial?.port_name || host);
  }
  return `${username}@${host}:${connection.port.toString()}`;
}

function formatError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }

  return String(error);
}

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

function errorRawMessage(error: unknown) {
  return typeof error === "object" && error !== null && "raw_message" in error
    ? normalizeErrorText((error as { raw_message: unknown }).raw_message)
    : normalizeErrorText(error);
}

function normalizeErrorText(value: unknown) {
  return String(value ?? "")
    .replace(/^Error:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isTimeoutError(code: string, raw: string) {
  return code.includes("timeout") ||
    raw.includes("timeout") ||
    raw.includes("timed out") ||
    raw.includes("operation timed out") ||
    raw.includes("10060") ||
    raw.includes("一段时间内没有正确答复") ||
    raw.includes("连接的主机没有反应");
}
