import { Loader2, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n/language";
import { uulanDiscover, uulanEstimate } from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { AppSelect } from "../../shared/ui/AppSelect";
import { SegmentedControl } from "../../shared/ui/SegmentedControl";
import { uulanLabels, useUulanDefaults, type UulanSwitch } from "./uulanPreferences";
import { uulanCodecLabel, uulanQualityLabel, type UulanConfig, type UulanDevice, type UulanDisplay, type UulanEstimate } from "./connectionTypes";

function dimensions(display: Pick<UulanDisplay, "width" | "height">) {
  return `${display.width}×${display.height}`;
}

export function validUulanBitrate(config: UulanConfig) {
  return Number.isInteger(config.custom_mbps) && config.custom_mbps >= 2 && config.custom_mbps <= 400;
}

type Query = "lan" | "displays";

export function useUulanDevices(enabled: boolean, host: string, port: number) {
  const [devices, setDevices] = useState<UulanDevice[]>([]);
  const [probe, setProbe] = useState<UulanDevice | null>(null);
  const [loading, setLoading] = useState<Query | null>(null);
  const [notice, setNotice] = useState<{ query: Query; text: string } | null>(null);
  const sequence = useRef(0);
  const address = host.trim();
  const canRefresh = Number.isInteger(port) && port > 0 && port <= 65533;
  const canProbe = canRefresh && Boolean(address) && !/[\s:\p{Cc}]/u.test(address);

  useEffect(() => {
    setDevices([]);
  }, [enabled]);

  useEffect(() => {
    setProbe(null);
    setNotice(null);
    setLoading(null);
    return () => { sequence.current++; };
  }, [enabled, address, port]);

  async function refresh(query: Query) {
    const id = ++sequence.current;
    setLoading(query);
    setNotice(null);
    try {
      if (!hasTauriRuntime()) throw new Error(t("请在 Windows 桌面版读取设备。", "Use the Windows app to discover devices."));
      const found = query === "lan"
        ? await uulanDiscover(null, port, canProbe ? address : null)
        : await uulanDiscover(address, port);
      if (id !== sequence.current) return;
      setProbe(query === "displays" ? found[0] ?? null : null);
      if (query === "lan") setDevices(found);
      if (!found.length || (query === "displays" && !found[0].displays.length)) {
        setNotice({ query, text: query === "lan"
          ? t("未发现设备，可手动填写地址。", "No devices found. Enter a host manually.")
          : t("未读取到显示器，仍可按地址连接主显示器。", "No displays reported. You can still connect to the primary display.") });
      }
    } catch (error) {
      if (id !== sequence.current) return;
      if (query === "lan") setDevices([]);
      setNotice({ query, text: (error as { message?: string })?.message || t("读取设备失败，请重试。", "Could not read devices. Try again.") });
    } finally {
      if (id === sequence.current) setLoading(null);
    }
  }

  const selected = devices.find(d => d.host === address && d.port === port);
  // Selecting a result can also change the port. Only manual port edits invalidate the list.
  const clearDevices = () => setDevices([]);
  return { devices, selected, displays: (probe ?? selected)?.displays ?? [], refresh, clearDevices, canRefresh, canProbe, loading, notice };
}

type Discovery = ReturnType<typeof useUulanDevices>;

function RefreshButton({ query, discovery }: { query: Query; discovery: Discovery }) {
  const active = discovery.loading === query;
  return (
    <button type="button" className="settings-action-button credential-manage-button"
      disabled={Boolean(discovery.loading) || !(query === "lan" ? discovery.canRefresh : discovery.canProbe)}
      onClick={() => void discovery.refresh(query)}>
      {active ? <Loader2 className="ui-icon spin" aria-hidden /> : <RefreshCw className="ui-icon" aria-hidden />}
      {active ? t("读取中", "Loading") : query === "lan" ? t("刷新", "Refresh") : t("读取显示器", "Load displays")}
    </button>
  );
}

export function UulanDevicePicker({ discovery, onPick }: {
  discovery: Discovery;
  onPick: (device: UulanDevice) => void;
}) {
  const { devices, selected, notice } = discovery;
  const title = t("局域网设备", "LAN devices");
  const key = (d: UulanDevice) => `${d.host}:${d.port}`;
  return (
    <>
      <div className="credential-select-row">
        <label>
          <span>{title}</span>
          <AppSelect ariaLabel={title} disabled={!devices.length || Boolean(discovery.loading)}
            placeholder={devices.length ? t("选择设备（{0}）", "Select a device ({0})", devices.length) : t("点击刷新查找设备，或直接填写主机", "Refresh to discover devices or enter a host below")}
            value={selected ? key(selected) : ""}
            menuOptionHeight={48}
            options={devices.map(d => {
              const main = d.displays.find(item => item.main) ?? d.displays[0];
              const link = [d.via, d.remote_via].filter(Boolean).join(" → ");
              return {
                value: key(d),
                label: `${d.name || d.host} · ${d.os}`,
                description: [key(d), link, main && dimensions(main)].filter(Boolean).join(" · "),
              };
            })}
            onChange={value => {
              const device = devices.find(d => key(d) === value);
              if (device) onPick(device);
            }} />
        </label>
        <RefreshButton query="lan" discovery={discovery} />
      </div>
      {notice?.query === "lan" && <p className="connection-dialog-note" role="status">{notice.text}</p>}
    </>
  );
}

function VideoEstimate({ config, display }: { config: UulanConfig; display?: UulanDisplay }) {
  const [estimate, setEstimate] = useState<UulanEstimate | null>(null);
  const [error, setError] = useState("");
  const valid = validUulanBitrate(config);
  const { display_id, resolution, quality, custom_mbps, fps, h264, hevc, chroma_444 } = config;
  const width = display?.width;
  const height = display?.height;
  useEffect(() => {
    setEstimate(null);
    setError("");
    if (!valid || !hasTauriRuntime()) return;
    let current = true;
    void uulanEstimate({ display_id, resolution, quality, custom_mbps, fps, h264, hevc, chroma_444 },
      width && height ? [width, height] : null)
      .then(result => { if (current) setEstimate(result); })
      .catch(() => { if (current) setError(t("暂时无法预估码率。", "Bitrate estimate unavailable.")); });
    return () => { current = false; };
  }, [display_id, resolution, quality, custom_mbps, fps, h264, hevc, chroma_444, width, height, valid]);
  if (!valid) return <p role="alert" className="connection-dialog-note">{t("请输入 2–400 之间的整数码率。", "Enter a whole number from 2 to 400 Mbit/s.")}</p>;
  return (
    <p className="connection-dialog-note" role="status">
      {estimate ? <>
        {t("预估", "Estimate")} · {dimensions(estimate)} @ {config.fps} FPS · {uulanCodecLabel(config)} · {Math.round(estimate.bitrate_kbps / 1000)} Mbit/s
        <br />
        {display ? t("分辨率为上限，实际画面随显示器和窗口大小调整。", "Resolution is a ceiling. The stream adapts to the display and window size.")
          : t("尚未读取显示器，按 2560×1440 估算。", "Assuming 2560×1440 until display details are available.")}
      </> : error || (hasTauriRuntime() ? t("正在估算…", "Estimating…") : t("Windows 桌面版提供码率预估。", "Bitrate estimates are available in the Windows app."))}
    </p>
  );
}

export function UulanVideoSettings({ config, discovery, onChange }: {
  config: UulanConfig;
  discovery: Discovery;
  onChange: (config: UulanConfig) => void;
}) {
  const { defaults, error, retry } = useUulanDefaults();
  const labels = uulanLabels();
  const keys = Object.keys(labels) as UulanSwitch[];
  const enabled = t("开启", "On");
  const disabled = t("关闭", "Off");
  const patch = (values: Partial<UulanConfig>) => onChange({ ...config, ...values });
  const { displays, notice } = discovery;
  const primary = displays.find(d => d.main) ?? displays.find(d => d.id === 0);
  const display = config.display_id === 0 ? primary : displays.find(d => d.id === config.display_id);
  const displayLabel = t("显示器", "Display");
  const resolutionLabel = t("分辨率上限", "Resolution limit");
  const fpsLabel = t("目标帧率", "Target FPS");
  const qualityLabel = t("画质", "Quality");
  const codecLabel = t("视频编码", "Video codec");
  const options = [
    { value: "0", label: [t("主显示器", "Primary display"), primary?.name, primary && dimensions(primary)].filter(Boolean).join(" · ") },
    ...displays.filter(d => d.id !== 0).map(d => ({
      label: `${d.name || t("显示器 {0}", "Display {0}", d.id)} · ${dimensions(d)}`, value: String(d.id),
    })),
  ];
  if (config.display_id && !options.some(o => o.value === String(config.display_id))) {
    options.push({ value: String(config.display_id), label: t("已保存的显示器 #{0}（请刷新）", "Saved display #{0} (refresh)", config.display_id) });
  }

  return (
    <div className="connection-dialog-fields">
      <div className="credential-select-row">
        <label>
          <span>{displayLabel}</span>
          <AppSelect ariaLabel={displayLabel} value={String(config.display_id)} options={options}
            onChange={value => patch({ display_id: Number(value) })} />
        </label>
        <RefreshButton query="displays" discovery={discovery} />
      </div>
      {notice?.query === "displays" && <p className="connection-dialog-note" role="status">{notice.text}</p>}
      <div className="form-grid form-grid-wide">
        <label>
          <span>{resolutionLabel}</span>
          <AppSelect<UulanConfig["resolution"]> ariaLabel={resolutionLabel} value={config.resolution}
            options={[
              { value: "native", label: t("不限制（原生分辨率）", "Native resolution") },
              { value: "r2160", label: "4K · 3840×2160" },
              { value: "r1944", label: "1944p · 3456×1944" },
              { value: "r1800", label: "1800p · 3200×1800" },
              { value: "r1440", label: "2K · 2560×1440" },
              { value: "r1080", label: "1080p · 1920×1080" },
              { value: "r720", label: "720p · 1280×720" },
            ]} onChange={resolution => patch({ resolution })} />
        </label>
        <label>
          <span>{codecLabel}</span>
          <AppSelect ariaLabel={codecLabel} value={config.h264 ? "h264" : config.hevc ? "hevc" : "auto"}
            options={[
              { value: "auto", label: t("自动", "Auto") },
              { value: "hevc", label: "HEVC (H.265)" },
              { value: "h264", label: "H.264" },
            ]} onChange={codec => patch({ h264: codec === "h264", hevc: codec === "hevc" })} />
        </label>
      </div>
      <div className="connection-choice-row">
        <span>{fpsLabel}</span>
        <SegmentedControl ariaLabel={fpsLabel} value={String(config.fps)}
          options={[30, 60, 90, 120, 144].map(fps => ({ label: String(fps), value: String(fps) }))}
          onChange={value => patch({ fps: Number(value) })} />
      </div>
      <div className="connection-choice-row">
        <span>{qualityLabel}</span>
        <SegmentedControl<UulanConfig["quality"]> ariaLabel={qualityLabel} value={config.quality}
          options={([ "smooth", "high", "ultra", "original", "custom" ] as const)
            .map(value => ({ value, label: uulanQualityLabel(value) }))}
          onChange={quality => patch({ quality })} />
      </div>
      {(config.quality === "custom" || !validUulanBitrate(config)) && (
        <label>
          <span>{t("自定义码率（Mbit/s）", "Custom bitrate (Mbit/s)")}</span>
          <input type="number" min={2} max={400} step={1} required value={Number.isNaN(config.custom_mbps) ? "" : config.custom_mbps}
            onChange={event => patch({ custom_mbps: event.target.valueAsNumber })} />
        </label>
      )}
      <VideoEstimate config={config} display={display} />
      <div className="dialog-section dialog-section-last">
        <strong className="dialog-section-title">{t("会话偏好", "Session preferences")}</strong>
        <p className="connection-dialog-note">
          {t("仅适用于此连接。全局默认值可在「设置 → 远程桌面」修改。", "Overrides apply only to this profile. Change defaults in Settings → Remote desktop.")}
        </p>
        {error && <div className="settings-path-error" role="alert">{error} <button type="button"
          className="settings-action-button" onClick={retry}>{t("重试", "Retry")}</button></div>}
        <div className="uulan-overrides">
          {keys.map(key => {
            const inherit = defaults
              ? t("跟随全局（{0}）", "Default ({0})", defaults[key] ? enabled : disabled)
              : t("跟随全局", "Default");
            return (
              <label key={key}>
                <span>{labels[key]}</span>
                <AppSelect ariaLabel={labels[key]} value={config[key] == null ? "inherit" : config[key] ? "on" : "off"}
                  options={[{ value: "inherit", label: inherit }, { value: "on", label: enabled }, { value: "off", label: disabled }]}
                  onChange={value => patch({ [key]: value === "inherit" ? null : value === "on" })} />
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}
