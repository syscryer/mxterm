import { t } from "../i18n/language";
import { open, save } from "@tauri-apps/plugin-dialog";

function normalizeSelectedPaths(selected: string | string[] | null) {
  if (!selected) {
    return [];
  }
  return Array.isArray(selected) ? selected : [selected];
}

export async function selectLocalUploadFiles() {
  const selected = await open({
    multiple: true,
    title: t("选择上传文件", "Select files to upload"),
  });
  return normalizeSelectedPaths(selected);
}

export async function selectLocalUploadDirectories() {
  const selected = await open({
    directory: true,
    multiple: true,
    recursive: true,
    title: t("选择上传文件夹", "Select folder to upload"),
  });
  return normalizeSelectedPaths(selected);
}

export async function selectLocalDownloadDirectory() {
  const selected = await open({
    directory: true,
    multiple: false,
    title: t("选择下载目录", "Choose download folder"),
  });
  return normalizeSelectedPaths(selected)[0] || null;
}

export async function selectUulanCoverImage() {
  const selected = await open({
    multiple: false,
    title: t("选择隐私屏图片", "Choose privacy screen image"),
    filters: [{ name: t("图片", "Images"), extensions: ["png", "jpg", "jpeg", "bmp", "gif", "tif", "tiff"] }],
  });
  return normalizeSelectedPaths(selected)[0] || null;
}

export async function selectAiWorkspaceDirectory() {
  const selected = await open({ directory: true, multiple: false, title: t("选择 AI 工作目录", "Select AI workspace") });
  return normalizeSelectedPaths(selected)[0] || null;
}

export async function selectLocalPrivateKeyFile() {
  const selected = await open({
    multiple: false,
    title: t("选择私钥文件", "Select private key"),
  });
  return normalizeSelectedPaths(selected)[0] || null;
}

export async function selectDockerLogSavePath(defaultName: string) {
  return save({
    defaultPath: defaultName,
    filters: [
      {
        extensions: ["log", "txt"],
        name: t("日志文件", "Log files"),
      },
    ],
    title: t("保存容器日志", "Save container logs"),
  });
}

export async function selectConnectionTransferImportPath() {
  const selected = await open({
    multiple: false,
    filters: [
      {
        extensions: ["json"],
        name: t("mXterm 连接迁移文件", "MXterm connection archive"),
      },
    ],
    title: t("选择连接迁移文件", "Select connection archive"),
  });
  return normalizeSelectedPaths(selected)[0] || null;
}

export async function selectConnectionTransferExportPath() {
  return save({
    defaultPath: `mxterm-connections-${new Date().toISOString().slice(0, 10)}.mxterm-connections.json`,
    filters: [
      {
        extensions: ["json"],
        name: t("mXterm 连接迁移文件", "MXterm connection archive"),
      },
    ],
    title: t("导出连接", "Export connections"),
  });
}
