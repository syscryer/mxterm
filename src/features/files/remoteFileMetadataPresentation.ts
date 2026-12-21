import { t, getLanguage } from "../../shared/i18n/language.ts";
import type { RemoteFileKind } from "./remoteFileTypes";

export function formatRemoteFileIdentity(
  name: string | null,
  id: number | null,
  idLabel: "GID" | "UID",
) {
  const normalizedName = name?.trim();
  if (normalizedName && normalizedName.toLowerCase() !== "unknown") {
    return normalizedName;
  }
  return id !== null && Number.isFinite(id) ? `${idLabel} ${id.toString()}` : t("未知", "Unknown");
}

export function formatRemoteFileTimestamp(timestamp: number | null, unavailableLabel: string) {
  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return unavailableLabel;
  }
  const milliseconds = timestamp > 10_000_000_000 ? timestamp : timestamp * 1000;
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime()) ? unavailableLabel : date.toLocaleString(getLanguage());
}

export function remoteFileKindLabel(kind: RemoteFileKind) {
  const labels: Record<RemoteFileKind, string> = {
    directory: t("目录", "Directory"),
    file: t("文件", "File"),
    other: t("其他", "Other"),
    symlink: t("符号链接", "Symlink"),
  };
  return labels[kind];
}

export function shouldShowRemoteFileSize(kind: RemoteFileKind) {
  return kind !== "directory";
}
