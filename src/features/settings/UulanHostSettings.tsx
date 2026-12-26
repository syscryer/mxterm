import { useEffect, useRef, useState } from "react";
import { Cable, Eye, EyeOff, Globe, KeyRound, Monitor, PlugZap, Power, RefreshCw, Unplug } from "lucide-react";
import { t } from "../../shared/i18n/language";
import { uulanHost, type UulanHostAction, type UulanHostStatus, type UulanHostSystem } from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { SettingsRow, SettingsToggle } from "./SettingsControls";
import { formatSettingsError } from "./settingsError";

export function UulanHostSettings() {
  const [state, setState] = useState<UulanHostStatus | null>(null);
  const [system, setSystem] = useState<UulanHostSystem>();
  const [port, setPort] = useState("47800");
  const [password, setPassword] = useState("");
  const [revealed, setRevealed] = useState("");
  const [web, setWeb] = useState(false);
  const [pending, setPending] = useState<UulanHostAction["kind"] | null>(null);
  const [error, setError] = useState("");
  const [inspectError, setInspectError] = useState("");
  const [checking, setChecking] = useState(false);
  const actionId = useRef(0);
  const inspectId = useRef(0);
  const busy = useRef(false);
  const polling = useRef(false);
  const visible = useRef(0);
  const running = !!state?.running;
  const webEnabled = running ? state.web_port !== null : web;
  const maxPort = webEnabled ? 65532 : 65533;
  const valid = /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= maxPort;
  const webPort = running ? state.web_port : valid ? Number(port) + 3 : null;
  const addresses = system?.addresses ?? [];
  const locked = !!pending || running;
  const passwordLabel = t("临时密码", "Temporary password");
  const webLabel = t("网页控制", "Web access");
  const reload = t("刷新", "Refresh");

  function hide() {
    ++visible.current;
    setRevealed("");
  }

  async function inspect() {
    const id = ++inspectId.current;
    setInspectError("");
    setChecking(true);
    try {
      const result = await uulanHost({ kind: "inspect" });
      if (id === inspectId.current) setSystem(result.system);
    } catch (reason) {
      if (id === inspectId.current) {
        setSystem(undefined);
        setInspectError(formatSettingsError(reason, t("无法读取本机地址。", "Unable to read host addresses.")));
      }
    } finally {
      if (id === inspectId.current) setChecking(false);
    }
  }

  async function run(action: UulanHostAction, poll = false) {
    if (busy.current || (poll && polling.current)) return;
    if (poll) polling.current = true;
    const id = ++actionId.current;
    const shown = visible.current;
    if (!poll) {
      busy.current = true;
      setPending(action.kind);
      setError("");
    }
    try {
      const { password: secret, ...next } = await uulanHost(action);
      if (id !== actionId.current) return;
      setState(next);
      setError("");
      if (!next.running) hide();
      if (next.port) {
        setPort(String(next.port));
        setWeb(next.web_port !== null);
        setPassword("");
      }
      if (secret && !document.hidden && shown === visible.current) setRevealed(secret);
    } catch (reason) {
      if (id !== actionId.current) return;
      hide();
      setError(formatSettingsError(reason, t("无法读取被控状态。", "Unable to read host status.")));
      // A worker failure may have ended the session. Ask the manager before offering Start again.
      if (action.kind !== "start") setState(null);
    } finally {
      if (poll) polling.current = false;
      if (id === actionId.current && !poll) {
        busy.current = false;
        setPending(null);
      }
    }
  }

  useEffect(() => {
    if (!hasTauriRuntime()) return;
    const visibility = () => { if (document.hidden) hide(); };
    document.addEventListener("visibilitychange", visibility);
    const refresh = () => {
      void inspect();
      void run({ kind: "status" }, true);
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("blur", hide);
    return () => {
      polling.current = false;
      ++actionId.current;
      ++inspectId.current;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void run({ kind: "status" }, true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(hide, 30000);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  if (!hasTauriRuntime()) {
    return <p role="status">{t("请在 Windows 桌面版中设置 UULAN。", "Use the Windows app to configure UULAN.")}</p>;
  }
  const start = t("开启被控", "Start hosting");
  const stop = t("关闭被控", "Stop hosting");
  const portLabel = t("控制端口", "Control port");
  const empty = t("未找到可用的 IPv4 地址", "No IPv4 address found");
  return (
    <div className="settings-panel" aria-busy={!!pending}>
      {!state && !error && <p role="status">{t("正在读取被控状态…", "Checking host status…")}</p>}
      {state && <>
        <SettingsRow icon={Power} title={running ? t("已开启本机被控", "Hosting is on") : t("允许临时控制本机", "Allow temporary control")}
          description={t("对方可操作桌面、文件和剪贴板。托盘中仍可连接，关闭被控或退出后密码失效。", "Viewers can control the desktop and access files and the clipboard. Hosting stays on in the tray. Stop hosting or quit mXterm to expire the password.")}>
          <button type="button" className={running ? "settings-action-button danger-button" : "settings-action-button primary-button"}
            disabled={!!pending || (!running && !valid)}
            onClick={() => void run(running ? { kind: "stop" } : { kind: "start", port: Number(port), password, web })}>
            {pending === "start" ? t("正在开启…", "Starting…") : pending === "stop" ? t("正在关闭…", "Stopping…") : running ? stop : start}
          </button>
        </SettingsRow>
        {running && <SettingsRow icon={PlugZap} title={t("当前连接", "Current viewer")}
          description={<span role="status">{state.peer || t("等待连接", "Waiting for a viewer")}</span>}>
          {state.peer && <button type="button" className="settings-action-button" disabled={!!pending}
            onClick={() => void run({ kind: "disconnect" })}><Unplug className="ui-icon" />{t("断开连接", "Disconnect")}</button>}
        </SettingsRow>}
        <SettingsRow icon={Monitor} title={system?.name ?? t("本机地址", "Host addresses")}
          description={inspectError
            ? <span className="settings-path-error" role="alert">{inspectError}</span>
            : <span className="host-address">{checking && !system ? t("正在检测…", "Checking…") : addresses.join("  ·  ") || empty}</span>}>
          <button type="button" className="settings-action-button" disabled={checking} onClick={() => void inspect()}><RefreshCw className="ui-icon" />{checking ? t("正在检测…", "Checking…") : reload}</button>
        </SettingsRow>
        <SettingsRow icon={Cable} title={portLabel}
          description={valid ? t("媒体与设备发现还会使用后两个 UDP 端口。", "Media and discovery use the next two UDP ports.")
            : <span className="settings-path-error" role="alert">{t("请输入 1 到 ", "Enter 1 to ")}{maxPort}</span>}>
          <input className="settings-input host-port" aria-label={portLabel} inputMode="numeric" aria-invalid={!valid}
            disabled={locked} value={port} onChange={e => { setPort(e.target.value); setError(""); }} />
        </SettingsRow>
        <SettingsRow icon={KeyRound} title={passwordLabel}
          description={running ? t("切换窗口或 30 秒后自动隐藏。", "Hidden after 30 seconds or when you switch windows.")
            : t("留空则每次随机生成，也可手填至少 8 个字符。", "Leave blank to generate a new password or enter at least 8 characters.")}>
          {running ? <>
            {revealed && <input readOnly aria-label={passwordLabel} className="settings-input host-password" value={revealed} onFocus={e => e.target.select()} />}
            <button type="button" className="settings-action-button" disabled={!!pending}
              onClick={() => revealed ? hide() : void run({ kind: "reveal" })}>
              {revealed ? <EyeOff className="ui-icon" /> : <Eye className="ui-icon" />}
              {revealed ? t("隐藏", "Hide") : t("显示密码", "Show password")}
            </button>
          </> : <input className="settings-input host-password" type="password" autoComplete="new-password" aria-label={passwordLabel}
            disabled={locked} placeholder={t("自动生成", "Generate on start")} value={password}
            onChange={e => { setPassword(e.target.value); setError(""); }} />}
        </SettingsRow>
        <SettingsRow icon={Globe} title={webLabel} description={<>
          {t("仅连接本机。HTTPS 使用临时自签名证书，浏览器会提示验证。", "This PC only. Browsers warn about the temporary self-signed HTTPS certificate.")}
          {webEnabled && webPort && addresses.map(ip => <span key={ip} className="host-address">{`https://${ip}:${webPort}`}</span>)}
        </>}>
          <SettingsToggle label={webLabel} disabled={locked} checked={webEnabled} onChange={setWeb} />
        </SettingsRow>
      </>}
      {error && <p className="settings-path-error" role="alert">{error} {!state && <button className="settings-action-button"
        disabled={!!pending} type="button" onClick={() => void run({ kind: "status" })}>{t("重试", "Retry")}</button>}</p>}
    </div>
  );
}
