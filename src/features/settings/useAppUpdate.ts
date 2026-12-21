import { t, getLanguage } from "../../shared/i18n/language";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";

import {
  checkForAppUpdate,
  formatAppDistributionMode,
  getAppRuntimeInfo,
  getUnsupportedUpdateMessage,
  installAppUpdate,
  type AppUpdateCheckResult,
} from "../../shared/tauri/appUpdate";
import type { AppRuntimeInfo } from "../../shared/tauri/commands";
import {
  mcpPrepareForUpdate,
  mcpRemoteServiceStart,
  mcpUpdateBlockers,
} from "../../shared/tauri/commands";

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "latest"
  | "available"
  | "installing"
  | "failed"
  | "unsupported";

export interface UseAppUpdateResult {
  canInstall: boolean;
  checkNow: () => Promise<void>;
  checking: boolean;
  currentVersion: string;
  dismissWorkspaceNotice: () => void;
  distributionLabel: string;
  installNow: () => Promise<void>;
  confirmInstallAfterMcpStop: () => Promise<void>;
  cancelInstallAfterMcpStop: () => void;
  mcpStopConfirmationOpen: boolean;
  mcpStopProcessCount: number;
  installProgress: string | null;
  installing: boolean;
  message: string | null;
  repositoryUrl: string;
  runtimeInfo: AppRuntimeInfo | null;
  status: AppUpdateStatus;
  statusLabel: string;
  updateVersion: string | null;
  workspaceNoticeLabel: string | null;
  workspaceNoticeVisible: boolean;
}

export function useAppUpdate({
  autoCheckEnabled,
}: {
  autoCheckEnabled: boolean;
}): UseAppUpdateResult {
  const [runtimeInfo, setRuntimeInfo] = useState<AppRuntimeInfo | null>(null);
  const [status, setStatus] = useState<AppUpdateStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [installProgress, setInstallProgress] = useState<string | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [mcpStopConfirmationOpen, setMcpStopConfirmationOpen] = useState(false);
  const [mcpStopProcessCount, setMcpStopProcessCount] = useState(0);
  const lastAutoCheckVersionRef = useRef<string | null>(null);

  useEffect(() => {
    let disposed = false;

    async function loadRuntimeInfo() {
      try {
        const nextRuntimeInfo = await getAppRuntimeInfo();
        if (disposed) {
          return;
        }
        setRuntimeInfo(nextRuntimeInfo);
        const unsupportedMessage = getUnsupportedUpdateMessage(nextRuntimeInfo);
        if (unsupportedMessage) {
          setStatus("unsupported");
          setMessage(unsupportedMessage);
        } else {
          setStatus("idle");
          setMessage(null);
        }
      } catch (error) {
        if (!disposed) {
          setStatus("failed");
          setMessage(formatError(error, t("运行时信息读取失败。", "Could not read runtime information.")));
        }
      }
    }

    void loadRuntimeInfo();
    return () => {
      disposed = true;
    };
  }, []);

  const applyCheckResult = useCallback((result: AppUpdateCheckResult) => {
    setRuntimeInfo(result.runtimeInfo);
    setMessage(result.message);
    setInstallProgress(null);

    if (result.status === "available") {
      setStatus("available");
      setUpdate(result.update ?? null);
      setUpdateVersion(result.version ?? null);
      return;
    }

    setStatus(result.status);
    setUpdate(null);
    setUpdateVersion(null);
  }, []);

  const runCheck = useCallback(
    async (silent: boolean) => {
      setStatus("checking");
      setMessage(silent ? null : t("正在检查 GitHub Release...", "Checking GitHub Releases…"));
      setInstallProgress(null);

      const result = await checkForAppUpdate({ silent });
      if (result) {
        applyCheckResult(result);
        return;
      }

      if (!silent) {
        setStatus("failed");
        setMessage(t("检查更新失败，请稍后重试。", "Update check failed. Try again later."));
      } else if (runtimeInfo) {
        const unsupportedMessage = getUnsupportedUpdateMessage(runtimeInfo);
        setStatus(unsupportedMessage ? "unsupported" : "idle");
        setMessage(unsupportedMessage);
      }
    },
    [applyCheckResult, runtimeInfo],
  );

  useEffect(() => {
    if (!autoCheckEnabled || !runtimeInfo) {
      return;
    }
    if (getUnsupportedUpdateMessage(runtimeInfo)) {
      return;
    }
    if (lastAutoCheckVersionRef.current === runtimeInfo.version) {
      return;
    }

    lastAutoCheckVersionRef.current = runtimeInfo.version;
    void runCheck(true);
  }, [autoCheckEnabled, runtimeInfo, runCheck]);

  const checkNow = useCallback(async () => {
    await runCheck(false);
  }, [runCheck]);

  const performInstall = useCallback(async (stopMcpProcesses: boolean) => {
    if (!update) {
      setStatus("failed");
      setMessage(t("没有可安装的更新，请先检查更新。", "Check for updates before installing."));
      return;
    }

    setStatus("installing");
    setInstallProgress(t("正在准备更新...", "Preparing update…"));
    setMessage(null);
    let mcpStopped = false;
    try {
      if (stopMcpProcesses) {
        setInstallProgress(t("正在关闭 MCP 服务...", "Stopping MCP…"));
        await mcpPrepareForUpdate();
        mcpStopped = true;
      }
      await installAppUpdate(update, setInstallProgress);
    } catch (error) {
      if (mcpStopped) {
        await mcpRemoteServiceStart().catch(() => undefined);
      }
      setStatus("failed");
      setMessage(formatError(error, t("安装更新失败，请到 GitHub Release 手动下载。", "Update failed. Download the release from GitHub.")));
    }
  }, [update]);

  const installNow = useCallback(async () => {
    if (!update) {
      setStatus("failed");
      setMessage(t("没有可安装的更新，请先检查更新。", "Check for updates before installing."));
      return;
    }
    try {
      const blockers = await mcpUpdateBlockers();
      if (blockers.process_count > 0) {
        setMcpStopProcessCount(blockers.process_count);
        setMcpStopConfirmationOpen(true);
        return;
      }
      await performInstall(false);
    } catch (error) {
      setStatus("failed");
      setMessage(formatError(error, t("MCP 进程检查失败，暂时无法安装更新。", "Could not check MCP processes. Installation paused.")));
    }
  }, [performInstall, update]);

  const confirmInstallAfterMcpStop = useCallback(async () => {
    setMcpStopConfirmationOpen(false);
    await performInstall(true);
  }, [performInstall]);

  const cancelInstallAfterMcpStop = useCallback(() => {
    setMcpStopConfirmationOpen(false);
  }, []);

  const dismissWorkspaceNotice = useCallback(() => {
    if (updateVersion) {
      setDismissedVersion(updateVersion);
    }
  }, [updateVersion]);

  const workspaceNoticeVisible =
    status === "available" && Boolean(updateVersion) && dismissedVersion !== updateVersion;

  const statusLabel = useMemo(() => {
    if (status === "checking") return t("检查中", "Checking");
    if (status === "latest") return t("已是最新", "Up to date");
    if (status === "available") return updateVersion ? t("发现 {0}", "{0} available", updateVersion) : t("发现新版本", "Update available");
    if (status === "installing") return t("安装中", "Installing");
    if (status === "failed") return t("检查失败", "Check failed");
    if (status === "unsupported") return t("不支持自动更新", "Automatic updates unavailable");
    return autoCheckEnabled ? t("自动检查已开启", "Automatic checks enabled") : t("自动检查已关闭", "Automatic checks disabled");
  }, [getLanguage(), autoCheckEnabled, status, updateVersion]);

  return {
    canInstall: status === "available" && Boolean(update),
    checkNow,
    checking: status === "checking",
    currentVersion: runtimeInfo?.version || "--",
    dismissWorkspaceNotice,
    distributionLabel: runtimeInfo
      ? formatAppDistributionMode(runtimeInfo.distributionMode)
      : t("读取中", "Reading"),
    installNow,
    confirmInstallAfterMcpStop,
    cancelInstallAfterMcpStop,
    installProgress,
    installing: status === "installing",
    mcpStopConfirmationOpen,
    mcpStopProcessCount,
    message: status === "unsupported" && runtimeInfo
      ? getUnsupportedUpdateMessage(runtimeInfo)
      : status === "latest" ? t("当前已是最新版本。", "You’re up to date.")
      : status === "installing" ? installProgress : message,
    repositoryUrl: runtimeInfo?.repositoryUrl || "https://github.com/syscryer/mxterm",
    runtimeInfo,
    status,
    statusLabel,
    updateVersion,
    workspaceNoticeLabel:
      status === "available" ? (updateVersion ? t("发现新版本 {0}", "Version {0} available", updateVersion) : t("有可用更新", "Update available")) : null,
    workspaceNoticeVisible,
  };
}

function formatError(error: unknown, fallback: string) {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return fallback;
}
