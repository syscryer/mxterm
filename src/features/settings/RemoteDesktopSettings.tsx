import { useEffect, useRef, useState } from "react";
import { Activity, Clipboard, FolderOpen, Image, Keyboard, Maximize, MonitorPlay, MonitorUp, MousePointer2,
  PanelTop, RefreshCw, ScanText, Trash2, Volume2, type LucideIcon } from "lucide-react";
import { t } from "../../shared/i18n/language";
import { uulanDefaults, uulanLocalFiles } from "../../shared/tauri/commands";
import { selectLocalDownloadDirectory, selectUulanCoverImage } from "../../shared/tauri/dialog";
import type { UulanFileChange, UulanLocalFiles } from "../connections/connectionTypes";
import { uulanLabels, useUulanDefaults, type UulanSwitch } from "../connections/uulanPreferences";
import { UulanHostSettings } from "./UulanHostSettings";
import { SegmentedControl, SettingsRow, SettingsToggle } from "./SettingsControls";
import { formatSettingsError } from "./settingsError";

type Row = [UulanSwitch, LucideIcon, string];

export function RemoteDesktopSettings() {
  const [side, setSide] = useState<"viewer" | "host">("viewer");
  return (
    <section className="settings-page-section remote-desktop-settings">
      <header className="settings-section-head settings-section-head-row">
        <div>
          <h1>{t("远程桌面", "Remote desktop")}</h1>
          <p>{side === "viewer"
            ? t("UULAN 默认设置在下次连接时生效。连接中单独指定的选项优先，工具栏调整仅限当前会话。", "UULAN defaults apply on the next connection. Profile overrides take priority. Toolbar adjustments last for the current session.")
            : t("仅在可信网络开启。UULAN 原生连接的密码、音视频、输入、剪贴板和文件均为明文。", "Use only on trusted networks. Native UULAN sends passwords, video, audio, input, clipboard and files in cleartext.")}</p>
        </div>
        <SegmentedControl ariaLabel={t("UULAN 角色", "UULAN role")} value={side} onChange={setSide}
          options={[
            { value: "viewer", label: t("控制端", "Viewer"), icon: MonitorPlay },
            { value: "host", label: t("本机被控", "Host"), icon: MonitorUp },
          ]} />
      </header>
      {side === "host" ? <UulanHostSettings /> : <ViewerSettings />}
    </section>
  );
}

function ViewerSettings() {
  const { defaults, setDefaults, error, retry } = useUulanDefaults();
  const [saving, setSaving] = useState<UulanSwitch | null>(null);
  const [saveError, setSaveError] = useState<{ key: UulanSwitch; message: string } | null>(null);
  const labels = uulanLabels();
  const groups: Row[][] = [
    [
      ["audio", Volume2, t("播放对方电脑的声音。", "Listen to audio from the remote computer.")],
      ["clipboard", Clipboard, t("前台粘贴时发送本机内容，并接收对方复制的内容。文本、图片和文件均为明文。", "Send on paste and receive remote copies only in the foreground. Text, images and files are unencrypted.")],
      ["swap_ctrl_cmd", Keyboard, t("控制 Mac 时，Ctrl 对应 Command，Win 对应 Control。", "On a Mac, Ctrl sends Command and Win sends Control.")],
    ],
    [
      ["chroma_444", ScanText, t("让文字边缘更清晰。设备不支持时自动使用 4:2:0。", "Sharpen text edges. Use 4:2:0 when 4:4:4 is unavailable.")],
      ["vsync", RefreshCw, t("减少画面撕裂，可能增加一帧延迟。", "Reduce tearing at the cost of up to one frame of latency.")],
      ["cursor_in_video", MousePointer2, t("显示远端画面中的光标。关闭时使用本地光标，移动更跟手。", "Show the remote pointer in the stream. Turn off for a more responsive local pointer.")],
    ],
    [
      ["fullscreen", Maximize, t("前台连接成功后进入全屏。按 Ctrl + Alt + Enter 切换。", "Enter full screen on connect in the foreground. Press Ctrl + Alt + Enter to toggle.")],
      ["show_toolbar", PanelTop, t("全屏时移到顶部中央显示按钮。也可按 Ctrl + Alt + Shift + O 打开菜单。", "Move to the top center in full screen or press Ctrl + Alt + Shift + O to open the menu.")],
      ["show_stats", Activity, t("显示帧率、延迟和码率等实时数据。", "Show live frame rate, latency and bitrate.")],
    ],
  ];

  async function save(key: UulanSwitch, value: boolean) {
    if (!defaults || saving) return;
    setSaving(key);
    setSaveError(null);
    try {
      setDefaults(await uulanDefaults({ ...defaults, [key]: value }));
    } catch (reason) {
      setSaveError({ key, message: formatSettingsError(reason, t("保存失败，请重试。", "Could not save. Try again.")) });
    } finally {
      setSaving(null);
    }
  }

  return (
    <>
      {error ? <div className="settings-path-error" role="alert">{error} <button type="button"
        className="settings-action-button" onClick={retry}>{t("重试", "Retry")}</button></div>
        : !defaults && <p role="status">{t("正在读取设置…", "Loading settings…")}</p>}
      {defaults && groups.map(rows => (
        <div className="settings-panel" key={rows[0][0]} aria-busy={saving !== null}>
          {rows.map(([key, icon, description]) => (
            <SettingsRow key={key} icon={icon} title={labels[key]} description={<>
              {description}
              {saveError?.key === key && <span role="alert" className="settings-path-error">{saveError.message}</span>}
            </>}>
              <SettingsToggle label={labels[key]} checked={defaults[key]} disabled={saving !== null}
                onChange={next => void save(key, next)} />
            </SettingsRow>
          ))}
        </div>
      ))}
      <LocalFiles />
    </>
  );
}

function LocalFiles() {
  const [files, setFiles] = useState<UulanLocalFiles | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const picker = useRef(false);

  async function update(change: UulanFileChange | null = null) {
    const id = ++request.current;
    setBusy(true);
    setError("");
    try {
      const result = await uulanLocalFiles(change);
      if (request.current === id) setFiles(result);
    } catch (reason) {
      if (request.current === id) setError(formatSettingsError(reason,
        t("无法读写本机文件设置。", "Could not access local file settings.")));
    } finally {
      if (request.current === id) setBusy(false);
    }
  }

  useEffect(() => {
    // The native viewer can change either value while the settings window is open.
    const refresh = () => { if (!picker.current) void update(); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { ++request.current; window.removeEventListener("focus", refresh); };
  }, []);

  async function pick(kind: "directory" | "cover") {
    if (picker.current || busy) return;
    picker.current = true;
    setBusy(true);
    const id = request.current;
    try {
      const path = await (kind === "directory" ? selectLocalDownloadDirectory() : selectUulanCoverImage());
      if (path && request.current === id) await update({ kind, path });
    } catch (reason) {
      if (request.current === id) setError(formatSettingsError(reason, t("无法打开选择窗口。", "Could not open the picker.")));
    } finally {
      picker.current = false;
      if (request.current === id) setBusy(false);
    }
  }

  const hasCover = Boolean(files?.thumbnail || files?.cover_error);
  return (
    <div className="settings-panel" aria-busy={busy}>
      {files && <>
        <SettingsRow icon={Image} title={t("隐私屏图片", "Privacy screen image")}
          description={t("仅保存在本机，手动开启隐私屏时发送。未选图片时显示黑屏。", "Stored locally and sent when you turn on the privacy screen. Leave empty for a black screen.")}>
          {files.thumbnail && <img className="settings-cover-preview" alt={t("隐私屏预览", "Privacy screen preview")}
            src={`data:image/png;base64,${files.thumbnail}`} />}
          <button type="button" className="settings-action-button" disabled={busy} onClick={() => void pick("cover")}>
            {hasCover ? t("更换图片", "Replace image") : t("选择图片", "Choose image")}
          </button>
          {hasCover && <button type="button" className="settings-action-button" disabled={busy}
            onClick={() => void update({ kind: "clear_cover" })}>
            <Trash2 className="ui-icon" aria-hidden="true" />{t("清除", "Clear")}
          </button>}
        </SettingsRow>
        {files.cover_error && <p role="alert" className="settings-path-error">{files.cover_error}</p>}
        <SettingsRow icon={FolderOpen} title={t("文件接收目录", "Receive folder")}
          description={files.directory || t("系统下载文件夹", "System Downloads folder")}>
          <button type="button" className="settings-action-button" disabled={busy} onClick={() => void pick("directory")}>
            <FolderOpen className="ui-icon" aria-hidden="true" />{t("更改目录", "Change folder")}
          </button>
        </SettingsRow>
      </>}
      {!files && busy && <p role="status">{t("正在读取文件设置…", "Loading file settings…")}</p>}
      {error && <p role="alert" className="settings-path-error">{error} <button type="button"
        className="settings-action-button" disabled={busy} onClick={() => void update()}>{t("重新读取", "Reload")}</button></p>}
    </div>
  );
}
