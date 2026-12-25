import { useEffect, useState } from "react";
import { t } from "../../shared/i18n/language";
import { uulanDefaults } from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import type { UulanDefaults } from "./connectionTypes";

export type UulanSwitch = keyof UulanDefaults;

export function uulanLabels(): Record<UulanSwitch, string> {
  return {
    audio: t("播放远程声音", "Play remote audio"),
    clipboard: t("剪贴板同步", "Clipboard sync"),
    swap_ctrl_cmd: t("Ctrl 与 Command 互换", "Swap Ctrl and Command"),
    chroma_444: t("优先 4:4:4 色彩", "Prefer 4:4:4 color"),
    vsync: t("垂直同步", "Vertical sync"),
    cursor_in_video: t("光标画进视频", "Include cursor in video"),
    fullscreen: t("全屏启动", "Start in full screen"),
    show_toolbar: t("全屏悬浮按钮", "Full-screen menu button"),
    show_stats: t("显示统计", "Show statistics"),
  };
}

export function useUulanDefaults() {
  const [defaults, setDefaults] = useState<UulanDefaults | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    if (!hasTauriRuntime()) {
      setError(t("请在 Windows 桌面版中设置 UULAN。", "Use the Windows app to configure UULAN."));
      return;
    }
    void uulanDefaults().then(value => {
      if (current) setDefaults(value);
    }).catch((reason: unknown) => {
      if (current) setError(typeof reason === "object" && reason && "message" in reason
        ? String(reason.message) : t("无法读取 UULAN 默认设置。", "Could not load UULAN defaults."));
    });
    return () => { current = false; };
  }, [attempt]);
  return { defaults, setDefaults, error, retry: () => setAttempt(n => n + 1) };
}
