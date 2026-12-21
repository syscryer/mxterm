import { t } from "../i18n/language";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";

import {
  getAppRuntimeInfoCommand,
  type AppDistributionMode,
  type AppRuntimeInfo,
} from "./commands";
import { hasTauriRuntime } from "./runtime";

const repositoryUrl = "https://github.com/syscryer/mxterm";
const fallbackVersion = "0.1.0";

export type AppUpdateCheckStatus = "available" | "latest" | "failed" | "unsupported";

export interface AppUpdateCheckResult {
  message: string;
  runtimeInfo: AppRuntimeInfo;
  status: AppUpdateCheckStatus;
  update?: Update;
  version?: string;
}

export interface AppUpdateCheckOptions {
  silent?: boolean;
}

interface UpdateDownloadProgressState {
  downloaded: number;
  total: number;
}

export async function getAppRuntimeInfo(): Promise<AppRuntimeInfo> {
  if (!hasTauriRuntime()) {
    return {
      version: fallbackVersion,
      repositoryUrl,
      distributionMode: "web",
      isTauri: false,
    };
  }

  const runtimeInfo = await getAppRuntimeInfoCommand();
  return normalizeRuntimeInfo(runtimeInfo);
}

export async function checkForAppUpdate(
  options: AppUpdateCheckOptions = {},
): Promise<AppUpdateCheckResult | null> {
  let runtimeInfo: AppRuntimeInfo;
  try {
    runtimeInfo = await getAppRuntimeInfo();
  } catch (error) {
    if (options.silent) {
      return null;
    }
    return {
      status: "failed",
      message: formatUnknownError(error, t("运行时信息读取失败。", "Could not read runtime information.")),
      runtimeInfo: webRuntimeInfo(),
    };
  }

  const unsupportedMessage = getUnsupportedUpdateMessage(runtimeInfo);
  if (unsupportedMessage) {
    return {
      status: "unsupported",
      message: unsupportedMessage,
      runtimeInfo,
    };
  }

  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 30_000 });
    if (!update) {
      return {
        status: "latest",
        message: t("当前已是最新版本。", "You have the latest version."),
        runtimeInfo,
      };
    }

    const version = normalizeString(update.version) || undefined;
    return {
      status: "available",
      message: normalizeString(update.body) || (version ? t("发现新版本 {0}。", "Version {0} is available.", version) : t("发现新版本。", "New version available.")),
      runtimeInfo,
      update,
      version,
    };
  } catch (error) {
    if (options.silent) {
      return null;
    }
    return {
      status: "failed",
      message: formatUnknownError(error, t("检查更新失败。", "Update check failed.")),
      runtimeInfo,
    };
  }
}

export async function installAppUpdate(
  update: Update,
  onProgress?: (message: string) => void,
): Promise<void> {
  const progress: UpdateDownloadProgressState = {
    downloaded: 0,
    total: 0,
  };

  try {
    onProgress?.(t("正在准备更新...", "Preparing update…"));
    await update.downloadAndInstall((event) => {
      onProgress?.(formatUpdateDownloadProgress(event, progress));
    });
    onProgress?.(t("更新安装完成，正在重启应用...", "Installed. Restarting…"));
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } finally {
    await update.close().catch(() => undefined);
  }
}

export function formatUpdateDownloadProgress(
  event: DownloadEvent,
  state: UpdateDownloadProgressState,
) {
  if (event.event === "Started") {
    state.downloaded = 0;
    state.total = event.data.contentLength ?? 0;
  }
  if (event.event === "Progress") {
    state.downloaded += event.data.chunkLength;
  }
  if (event.event === "Finished") {
    return t("更新包下载完成，正在安装...", "Download complete. Installing…");
  }
  if (state.total <= 0) {
    return t("正在下载更新包...", "Downloading update…");
  }

  const percent = Math.min(100, Math.round((state.downloaded / state.total) * 100));
  return t("正在下载更新包... {0}%", "Downloading update… {0}%", percent.toString());
}

export function getUnsupportedUpdateMessage(runtimeInfo: AppRuntimeInfo) {
  if (!runtimeInfo.isTauri || runtimeInfo.distributionMode === "web") {
    return t("Web 预览不支持应用内更新，请在桌面端使用。", "Use the desktop app for updates.");
  }
  if (import.meta.env.DEV) {
    return t("开发模式不会检查应用更新。", "Updates are disabled in development.");
  }
  if (runtimeInfo.distributionMode === "desktop-portable") {
    return t("Windows 绿色版需到 GitHub Release 手动下载新版本。", "Download portable updates from GitHub Releases.");
  }
  if (runtimeInfo.distributionMode === "desktop-package") {
    return t("当前 Linux 安装包需手动下载，AppImage 才支持应用内更新。", "Download Linux packages manually. In-app updates require AppImage.");
  }
  return null;
}

export function formatAppDistributionMode(mode: AppDistributionMode) {
  const labels: Record<AppDistributionMode, string> = {
    "desktop-appimage": "Linux AppImage",
    "desktop-installer": t("桌面安装版", "Desktop installer"),
    "desktop-package": "Linux deb/rpm",
    "desktop-portable": t("Windows 绿色版", "Windows portable"),
    web: t("Web 预览", "Web preview"),
  };
  return labels[mode];
}

function normalizeRuntimeInfo(value: unknown): AppRuntimeInfo {
  const record = isRecord(value) ? value : {};
  return {
    version: normalizeString(record.version) || fallbackVersion,
    repositoryUrl:
      normalizeString(record.repositoryUrl) || normalizeString(record.repository_url) || repositoryUrl,
    distributionMode: normalizeDistributionMode(
      record.distributionMode || record.distribution_mode,
    ),
    isTauri: record.isTauri !== false && record.is_tauri !== false,
  };
}

function normalizeDistributionMode(value: unknown): AppDistributionMode {
  if (
    value === "desktop-installer" ||
    value === "desktop-portable" ||
    value === "desktop-appimage" ||
    value === "desktop-package" ||
    value === "web"
  ) {
    return value;
  }
  return hasTauriRuntime() ? "desktop-installer" : "web";
}

function webRuntimeInfo(): AppRuntimeInfo {
  return {
    version: fallbackVersion,
    repositoryUrl,
    distributionMode: "web",
    isTauri: false,
  };
}

function formatUnknownError(error: unknown, fallback: string) {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return fallback;
}

function normalizeString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
