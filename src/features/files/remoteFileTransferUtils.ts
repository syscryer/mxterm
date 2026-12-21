import { t, getLanguage } from "../../shared/i18n/language.ts";
import type {
  RemoteFileTransferItem,
  TransferDirection,
  TransferKind,
  TransferStatus,
} from "./remoteFileTransferTypes";

export function clampTransferProgress(progress: number) {
  if (!Number.isFinite(progress)) {
    return 0;
  }
  return Math.max(0, Math.min(100, progress));
}

export function transferProgressPercent(loadedBytes: number, totalBytes: number) {
  if (totalBytes <= 0) {
    return 0;
  }
  return (Math.max(0, loadedBytes) / totalBytes) * 100;
}

export function interpolateTransferProgress(
  start: number,
  end: number,
  loadedBytes: number,
  totalBytes: number,
) {
  if (totalBytes <= 0) {
    return end;
  }
  const ratio = Math.max(0, Math.min(1, loadedBytes / totalBytes));
  return start + (end - start) * ratio;
}

export function formatTransferProgressBytes(loadedBytes: number, totalBytes: number) {
  if (totalBytes <= 0) {
    return formatFileSize(loadedBytes);
  }
  return `${formatFileSize(loadedBytes)} / ${formatFileSize(totalBytes)}`;
}

export function createTransferSpeedTracker() {
  const startedAt = performance.now();
  let lastSampleAt = startedAt;
  let lastLoadedBytes = 0;
  let lastSpeedBytesPerSecond: number | null = null;

  return {
    sample(loadedBytes: number) {
      const now = performance.now();
      const elapsedMs = now - lastSampleAt;
      const totalElapsedMs = now - startedAt;
      if (elapsedMs >= 250 || loadedBytes === 0 || lastSpeedBytesPerSecond === null) {
        const deltaBytes = Math.max(0, loadedBytes - lastLoadedBytes);
        lastSpeedBytesPerSecond =
          elapsedMs > 0
            ? (deltaBytes / elapsedMs) * 1000
            : totalElapsedMs > 0
              ? (loadedBytes / totalElapsedMs) * 1000
              : 0;
        lastLoadedBytes = loadedBytes;
        lastSampleAt = now;
      }
      return formatTransferSpeed(
        lastSpeedBytesPerSecond ??
          (totalElapsedMs > 0 ? (loadedBytes / totalElapsedMs) * 1000 : 0),
      );
    },
  };
}

export function calculateTransferAverageSpeed(loadedBytes: number, startedAt: number) {
  const elapsedSeconds = Math.max(0.001, (Date.now() - startedAt) / 1000);
  return Math.max(0, loadedBytes / elapsedSeconds);
}

export function formatTransferSpeed(bytesPerSecond: number) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return null;
  }
  return `${formatFileSize(bytesPerSecond)}/s`;
}

export function transferFileTypeClass(item: RemoteFileTransferItem) {
  if (item.kind === "directory") {
    return "directory";
  }
  const name = item.name.toLowerCase();
  if (
    name.endsWith(".tar.gz") ||
    name.endsWith(".tgz") ||
    name.endsWith(".zip") ||
    name.endsWith(".gz") ||
    name.endsWith(".7z") ||
    name.endsWith(".rar")
  ) {
    return "archive";
  }
  if (name.endsWith(".log")) {
    return "log";
  }
  return "file";
}

export function transferFileTypeLabel(item: RemoteFileTransferItem) {
  if (item.kind === "directory") {
    return null;
  }
  const name = item.name.toLowerCase();
  if (name.endsWith(".tar.gz") || name.endsWith(".tgz")) return "TGZ";
  if (name.endsWith(".zip")) return "ZIP";
  if (name.endsWith(".gz")) return "GZ";
  if (name.endsWith(".7z")) return "7Z";
  if (name.endsWith(".rar")) return "RAR";
  if (name.endsWith(".log")) return "LOG";
  const extension = item.name.includes(".") ? item.name.split(".").pop() || "" : "";
  return extension.length > 0 && extension.length <= 4 ? extension.toUpperCase() : null;
}

export function transferItemSizeText(item: RemoteFileTransferItem) {
  if (item.progressDetail?.startsWith("压缩包 ")) {
    return t("压缩包 {0}", "Archive {0}", item.progressDetail.slice(4));
  }
  if (item.progressDetail?.includes(" / ")) return item.progressDetail;
  return transferKindLabel(item.kind);
}

export function transferDirectionLabel(direction: TransferDirection) {
  return direction === "upload" ? t("上传", "Upload") : t("下载", "Download");
}

export function transferKindLabel(kind: TransferKind) {
  return kind === "directory" ? t("目录", "Directory") : t("文件", "File");
}

export function transferSourcePath(item: RemoteFileTransferItem) {
  if (item.direction === "upload") {
    return item.localPath || t("本地选择的文件", "Selected files");
  }
  return item.remotePath;
}

export function transferTargetPath(item: RemoteFileTransferItem) {
  if (item.direction === "upload") {
    return item.remotePath;
  }
  return item.localPath || t("本地下载目录", "Local downloads folder");
}

export function formatTransferDetailTime(timestamp: number) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return "--";
  }
  return date.toLocaleString(getLanguage(), {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "2-digit",
    day: "2-digit",
  });
}

export function transferStatusLabel(status: TransferStatus) {
  const labels: Record<TransferStatus, string> = {
    canceled: t("已取消", "Canceled"),
    error: t("失败", "Failed"),
    queued: t("等待", "Waiting"),
    running: t("进行中", "Active"),
    skipped: t("已跳过", "Skipped"),
    success: t("完成", "Done"),
  };
  return labels[status];
}

export function transferInlineErrorText(error: string) {
  return error
    .split(/\r?\n/)
    .map((line) => normalizeErrorText(line))
    .filter(Boolean)
    .join("；");
}

export function transferDisplayStatusLabel(item: RemoteFileTransferItem) {
  if (item.status !== "running" && item.status !== "queued") {
    return transferStatusLabel(item.status);
  }

  const stage = item.stage.trim();
  if (!stage) {
    return transferStatusLabel(item.status);
  }
  if (stage.includes("等待")) {
    return t("等待", "Waiting");
  }
  if (stage.includes("压缩") || stage.includes("打包") || stage.includes("tar.gz")) {
    return t("压缩中", "Compressing");
  }
  if (stage.includes("扫描")) {
    return t("扫描中", "Scanning");
  }
  if (stage.includes("检查") || stage.includes("准备")) {
    return t("准备中", "Preparing");
  }
  if (stage.includes("下载")) {
    return t("下载中", "Downloading");
  }
  if (stage.includes("上传")) {
    return t("上传中", "Uploading");
  }
  if (stage.includes("解压")) {
    return t("解压中", "Extracting");
  }
  return transferStatusLabel(item.status);
}

export function formatFileSize(size: number) {
  if (size < 1024) return `${size.toString()} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${(size / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function normalizeErrorText(message: string) {
  return message.replace(/^Error:\s*/i, "").trim();
}

// Stages come from the transfer store. Keep the source values stable across locale changes.
export function transferStageLabel(stage: string) {
  switch (stage) {
    case "已取消": return t(stage, "Canceled");
    case "等待远端确认": return t(stage, "Waiting for remote confirmation");
    case "压缩中": return t(stage, "Compressing");
    case "上传中": return t(stage, "Uploading");
    case "下载中": return t(stage, "Downloading");
    case "传输失败": return t(stage, "Transfer failed");
    case "重试失败": return t(stage, "Retry failed");
    case "检查本地目标": return t(stage, "Check local destination");
    case "检查本地目标失败": return t(stage, "Local destination check failed");
    case "检查同名目标": return t(stage, "Check for conflicts");
    case "检查同名目标失败": return t(stage, "Conflict check failed");
    case "选择失败": return t(stage, "Selection failed");
    case "等待上传": return t(stage, "Waiting to upload");
    case "准备重试": return t(stage, "Preparing to retry");
    case "上传失败": return t(stage, "Upload failed");
    case "打包并上传目录": return t(stage, "Pack and upload folder");
    case "扫描目录": return t(stage, "Scan folder");
    case "目录上传失败": return t(stage, "Folder upload failed");
    case "写入本地上传缓存": return t(stage, "Write upload cache");
    case "等待打包": return t(stage, "Waiting to pack");
    case "上传归档并远程解压": return t(stage, "Upload and extract remotely");
    case "本地打包 tar.gz": return t(stage, "Create local tar.gz");
    case "压缩 tar.gz": return t(stage, "Compress tar.gz");
    case "已跳过": return t(stage, "Skipped");
    case "上传完成": return t(stage, "Upload complete");
    case "目录上传完成": return t(stage, "Folder upload complete");
    case "等待扫描": return t(stage, "Waiting to scan");
    case "等待下载": return t(stage, "Waiting to download");
    case "准备下载": return t(stage, "Preparing download");
    case "模拟目录下载": return t(stage, "Simulate folder download");
    case "下载到本地": return t(stage, "Download to computer");
    case "下载失败": return t(stage, "Download failed");
    case "下载完成": return t(stage, "Download complete");
    default: return stage;
  }
}
