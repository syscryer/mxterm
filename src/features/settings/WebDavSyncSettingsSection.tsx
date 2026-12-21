import { t, getLanguage } from "../../shared/i18n/language";
import { useEffect, useState, type FormEvent } from "react";
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Wifi,
} from "lucide-react";

import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { usernameInputAttributes } from "../../shared/ui/inputAttributes";
import {
  webdavDownloadSnapshot,
  webdavFetchRemoteInfo,
  webdavSettingsGet,
  webdavSettingsSave,
  webdavTestConnection,
  webdavUploadSnapshot,
} from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { SettingsRow, SettingsToggle } from "./SettingsControls";
import type {
  WebDavRemoteInfo,
  WebDavSettings,
  WebDavSettingsInput,
  WebDavSyncResult,
} from "./webdavSyncTypes";

type WebDavBusyAction = "load" | "save" | "test" | "remote" | "upload" | "download" | null;
type WebDavConfirmAction = "upload" | "download" | null;

interface WebDavSyncFormState {
  enabled: boolean;
  base_url: string;
  username: string;
  password: string;
  password_touched: boolean;
  remote_root: string;
  profile: string;
}

export function WebDavSyncSettingsSection() {
  const [settings, setSettings] = useState<WebDavSettings | null>(null);
  const [form, setForm] = useState<WebDavSyncFormState>(() =>
    formFromSettings(previewWebDavSettings()),
  );
  const [syncPassword, setSyncPassword] = useState("");
  const [remoteInfo, setRemoteInfo] = useState<WebDavRemoteInfo | null>(null);
  const [busyAction, setBusyAction] = useState<WebDavBusyAction>(null);
  const [confirmAction, setConfirmAction] = useState<WebDavConfirmAction>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWebDavPassword, setShowWebDavPassword] = useState(false);
  const [showSyncPassword, setShowSyncPassword] = useState(false);
  const runtimeAvailable = hasTauriRuntime();
  const busy = busyAction !== null;
  const passwordStatus = form.password_touched
    ? form.password.trim()
      ? t("将更新密码", "Password will be updated")
      : t("将清空密码", "Password will be cleared")
    : settings?.password_saved
      ? t("已保存密码", "Password saved")
      : t("未保存密码", "No password saved");

  useEffect(() => {
    let disposed = false;

    async function load() {
      setBusyAction("load");
      setError(null);
      try {
        const loaded = runtimeAvailable ? await webdavSettingsGet() : previewWebDavSettings();
        if (disposed) {
          return;
        }
        setSettings(loaded);
        setForm(formFromSettings(loaded));
      } catch (nextError) {
        if (!disposed) {
          setError(formatWebDavError(nextError));
        }
      } finally {
        if (!disposed) {
          setBusyAction(null);
        }
      }
    }

    void load();
    return () => {
      disposed = true;
    };
  }, [runtimeAvailable]);

  async function runAction<T>(action: Exclude<WebDavBusyAction, null>, task: () => Promise<T>) {
    setBusyAction(action);
    setError(null);
    setMessage(null);
    try {
      return await task();
    } catch (nextError) {
      setError(formatWebDavError(nextError));
      return null;
    } finally {
      setBusyAction(null);
    }
  }

  async function submitSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!runtimeAvailable) {
      setError(t("桌面模式下才能保存 WebDAV 设置。", "Save WebDAV settings in the desktop app."));
      return;
    }

    const saved = await runAction("save", () => webdavSettingsSave(formToInput(form)));
    if (saved) {
      setSettings(saved);
      setForm(formFromSettings(saved));
      setMessage(t("WebDAV 设置已保存。", "WebDAV settings saved."));
    }
  }

  async function testConnection() {
    if (!runtimeAvailable) {
      setError(t("桌面模式下才能测试 WebDAV 连接。", "Test WebDAV in the desktop app."));
      return;
    }

    const result = await runAction("test", () => webdavTestConnection(formToInput(form)));
    if (result?.ok) {
      setMessage(result.message || t("WebDAV 连接正常。", "WebDAV connected."));
    }
  }

  async function fetchRemoteInfo() {
    if (!runtimeAvailable) {
      setError(t("桌面模式下才能读取远端快照。", "Read snapshots in the desktop app."));
      return;
    }

    const result = await runAction("remote", () => webdavFetchRemoteInfo());
    if (result) {
      setRemoteInfo(result);
      setMessage(remoteInfoMessage(result));
    }
  }

  async function confirmUpload() {
    if (!runtimeAvailable) {
      setError(t("桌面模式下才能上传同步快照。", "Upload snapshots in the desktop app."));
      return;
    }

    const result = await runAction("upload", () =>
      webdavUploadSnapshot({
        sync_password: trimmedOrNull(syncPassword),
      }),
    );
    if (result) {
      setMessage(syncResultMessage(result));
      setRemoteInfo(null);
    }
  }

  async function confirmDownload() {
    if (!runtimeAvailable) {
      setError(t("桌面模式下才能下载同步快照。", "Download snapshots in the desktop app."));
      return;
    }

    const result = await runAction("download", () =>
      webdavDownloadSnapshot({
        sync_password: trimmedOrNull(syncPassword),
      }),
    );
    if (result) {
      setMessage(syncResultMessage(result));
      setRemoteInfo(null);
    }
  }

  return (
    <section className="settings-page-section webdav-sync-section">
      <header className="settings-section-head settings-section-head-row">
        <span>
          <h1>{t("同步", "Sync")}</h1>
          <p>{t("通过 WebDAV 手动上传或下载连接、账号、隧道和安全快照。", "Manually sync connections, accounts, tunnels and security snapshots over WebDAV.")}</p>
        </span>
        <span className={`webdav-sync-state ${form.enabled ? "enabled" : ""}`}>
          {busyAction === "load" ? t("读取中", "Reading") : form.enabled ? t("已启用", "Enabled") : t("未启用", "Disabled")}
        </span>
      </header>

      <form className="settings-panel webdav-sync-panel" onSubmit={submitSettings}>
        <SettingsRow
          className="webdav-sync-enable-row"
          icon={Cloud}
          title={t("WebDAV 同步", "WebDAV sync")}
          description={t("默认关闭；启用后仍只在你点击上传或下载时同步。", "Off by default. Sync only runs when you upload or download.")}
        >
          <SettingsToggle
            checked={form.enabled}
            label={t("启用 WebDAV 同步", "Enable WebDAV sync")}
            onChange={(enabled) => setForm((current) => ({ ...current, enabled }))}
          />
        </SettingsRow>

        <div className="webdav-sync-fields">
          <label className="credential-field credential-field-full">
            <span>{t("服务地址", "Server address")}</span>
            <input
              className="settings-input"
              value={form.base_url}
              placeholder="https://dav.example.com/remote.php/dav/files/user"
              spellCheck={false}
              onChange={(event) => {
                const value = event.target?.value;
                if (value !== undefined) {
                  setForm((current) => ({ ...current, base_url: value }));
                }
              }}
            />
          </label>

          <label className="credential-field">
            <span>{t("用户名", "Username")}</span>
            <input
              className="settings-input"
              {...usernameInputAttributes}
              value={form.username}
              autoComplete="username"
              onChange={(event) => {
                const value = event.target?.value;
                if (value !== undefined) {
                  setForm((current) => ({ ...current, username: value }));
                }
              }}
            />
          </label>

          <label className="credential-field">
            <span>{t("WebDAV 密码（{0}）", "WebDAV password ({0})", passwordStatus)}</span>
            <div className="credential-secret-field">
              <LockKeyhole className="ui-icon" aria-hidden="true" />
              <input
                type={showWebDavPassword ? "text" : "password"}
                value={form.password}
                autoComplete="current-password"
                placeholder={settings?.password_saved ? t("留空保留已保存密码", "Leave blank to keep saved password") : t("输入 WebDAV 密码", "Enter WebDAV password")}
                onChange={(event) => {
                  const value = event.target?.value;
                  if (value !== undefined) {
                    setForm((current) => ({
                      ...current,
                      password: value,
                      password_touched: true,
                    }));
                  }
                }}
              />
              <button
                type="button"
                aria-label={showWebDavPassword ? t("隐藏 WebDAV 密码", "Hide WebDAV password") : t("显示 WebDAV 密码", "Show WebDAV password")}
                onClick={() => setShowWebDavPassword((value) => !value)}
              >
                {showWebDavPassword ? (
                  <EyeOff className="ui-icon" aria-hidden="true" />
                ) : (
                  <Eye className="ui-icon" aria-hidden="true" />
                )}
              </button>
            </div>
          </label>

          <label className="credential-field">
            <span>{t("远端目录", "Remote folder")}</span>
            <input
              className="settings-input"
              value={form.remote_root}
              spellCheck={false}
              onChange={(event) => {
                const value = event.target?.value;
                if (value !== undefined) {
                  setForm((current) => ({ ...current, remote_root: value }));
                }
              }}
            />
          </label>

          <label className="credential-field">
            <span>Profile</span>
            <input
              className="settings-input"
              value={form.profile}
              spellCheck={false}
              onChange={(event) => {
                const value = event.target?.value;
                if (value !== undefined) {
                  setForm((current) => ({ ...current, profile: value }));
                }
              }}
            />
          </label>
        </div>

        <footer className="credential-form-actions webdav-sync-actions">
          <span className="webdav-sync-action-note">
            {runtimeAvailable ? t("先保存配置，再执行远端读取或同步操作。", "Save settings before reading or syncing.") : t("桌面模式下才能保存和同步。", "Save and sync in the desktop app.")}
          </span>
          <div>
            <button
              type="button"
              disabled={busy || !runtimeAvailable}
              onClick={() => void testConnection()}
            >
              <Wifi className="ui-icon" aria-hidden="true" />
              {busyAction === "test" ? t("测试中", "Testing") : t("测试连接", "Test connection")}
            </button>
            <button className="primary-button" type="submit" disabled={busy || !runtimeAvailable}>
              <Save className="ui-icon" aria-hidden="true" />
              {busyAction === "save" ? t("保存中", "Saving") : t("保存设置", "Save settings")}
            </button>
          </div>
        </footer>
      </form>

      <div className="webdav-sync-grid">
        <section className="settings-panel webdav-sync-card" aria-label={t("远端快照", "Remote snapshot")}>
          <header className="local-terminal-panel-head">
            <span>
              <strong>{t("远端快照", "Remote snapshot")}</strong>
              <small>{remoteInfo ? remoteInfoSummary(remoteInfo) : t("读取 manifest.json 后显示", "Load manifest.json to view")}</small>
            </span>
            <button
              className="settings-action-button"
              type="button"
              disabled={busy || !runtimeAvailable}
              onClick={() => void fetchRemoteInfo()}
            >
              <RefreshCw className="ui-icon" aria-hidden="true" />
              {busyAction === "remote" ? t("读取中", "Reading") : t("读取远端", "Read remote")}
            </button>
          </header>

          {remoteInfo ? (
            <div className="webdav-remote-info">
              <div className="webdav-remote-summary">
                <span className={`webdav-remote-badge ${remoteInfo.compatible ? "ok" : "warn"}`}>
                  {remoteInfo.compatible ? t("兼容", "Compatible") : remoteInfo.exists ? t("不兼容", "Incompatible") : t("空目录", "Empty folder")}
                </span>
                <small>{remoteInfo.exists ? t("远端 manifest.json 已读取", "Remote manifest.json loaded") : t("远端还没有快照", "No remote snapshot")}</small>
              </div>
              <dl>
                <div>
                  <dt>{t("来源设备", "Source device")}</dt>
                  <dd>{remoteInfo.device_name || t("无", "None")}</dd>
                </div>
                <div>
                  <dt>{t("快照时间", "Snapshot time")}</dt>
                  <dd>{formatTimestamp(remoteInfo.created_at)}</dd>
                </div>
                <div>
                  <dt>{t("协议版本", "Protocol version")}</dt>
                  <dd>{remoteInfo.protocol_version ?? t("无", "None")}</dd>
                </div>
                <div>
                  <dt>{t("数据大小", "Data size")}</dt>
                  <dd>{formatBytes(remoteInfo.data_size)}</dd>
                </div>
                <div>
                  <dt>Secrets</dt>
                  <dd>{remoteInfo.secrets_size ? formatBytes(remoteInfo.secrets_size) : t("无", "None")}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <p className="settings-note">{t("保存设置后读取远端信息，确认远端是否已有快照。", "Save settings and check the remote folder for a snapshot.")}</p>
          )}
        </section>

        <section className="settings-panel webdav-sync-card" aria-label={t("同步操作", "Sync actions")}>
          <header className="local-terminal-panel-head">
            <span>
              <strong>{t("手动同步", "Manual sync")}</strong>
              <small>{t("同步主密码只用于本次加密或解密云端 secrets，不会保存。", "The sync password encrypts or decrypts remote secrets for this operation only. It is never saved.")}</small>
            </span>
            <ShieldCheck className="ui-icon" aria-hidden="true" />
          </header>

          <div className="webdav-operation-body">
            <label className="credential-field">
              <span>{t("同步主密码", "Sync password")}</span>
              <div className="credential-secret-field">
                <KeyRound className="ui-icon" aria-hidden="true" />
                <input
                  type={showSyncPassword ? "text" : "password"}
                  value={syncPassword}
                  autoComplete="new-password"
                  placeholder={t("上传含密码快照时必填", "Required when uploading passwords")}
                  onChange={(event) => {
                    const value = event.target?.value;
                    if (value !== undefined) {
                      setSyncPassword(value);
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={showSyncPassword ? t("隐藏同步主密码", "Hide sync password") : t("显示同步主密码", "Show sync password")}
                  onClick={() => setShowSyncPassword((value) => !value)}
                >
                  {showSyncPassword ? (
                    <EyeOff className="ui-icon" aria-hidden="true" />
                  ) : (
                    <Eye className="ui-icon" aria-hidden="true" />
                  )}
                </button>
              </div>
            </label>

            <div className="webdav-operation-actions">
              <button
                className="settings-action-button"
                type="button"
                disabled={busy || !runtimeAvailable}
                onClick={() => setConfirmAction("upload")}
              >
                <CloudUpload className="ui-icon" aria-hidden="true" />
                {busyAction === "upload" ? t("上传中", "Uploading") : t("上传本机", "Upload local")}
              </button>
              <button
                className="settings-action-button danger-button"
                type="button"
                disabled={busy || !runtimeAvailable}
                onClick={() => setConfirmAction("download")}
              >
                <CloudDownload className="ui-icon" aria-hidden="true" />
                {busyAction === "download" ? t("下载中", "Downloading") : t("下载远端", "Download remote")}
              </button>
            </div>
          </div>
        </section>
      </div>

      {message ? (
        <p className="webdav-sync-message" role="status">
          <Database className="ui-icon" aria-hidden="true" />
          <span>{message}</span>
        </p>
      ) : null}

      {error ? (
        <p className="form-error webdav-sync-message" role="alert">
          <Server className="ui-icon" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : null}

      {!runtimeAvailable ? (
        <p className="settings-note">{t("浏览器预览只展示布局，WebDAV 操作需要在 Tauri 桌面模式中执行。", "WebDAV actions require the desktop app.")}</p>
      ) : null}

      <ConfirmDialog
        confirmLabel={t("上传覆盖", "Overwrite remote")}
        description={t("会用本机当前同步快照覆盖远端 latest。manifest 会最后上传，避免远端指向未完成的快照。", "Replace the latest remote snapshot with local data. The manifest uploads last to avoid incomplete snapshots.")}
        open={confirmAction === "upload"}
        title={t("上传本机快照", "Upload local snapshot")}
        onConfirm={confirmUpload}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmAction(null);
          }
        }}
      />

      <ConfirmDialog
        confirmLabel={t("下载导入", "Download and import")}
        description={t("会用远端快照覆盖本机同步范围数据；导入前会由快照层创建本机备份。", "Replace synced local data with the remote snapshot. A local backup will be created first.")}
        open={confirmAction === "download"}
        title={t("下载远端快照", "Download remote snapshot")}
        onConfirm={confirmDownload}
        onOpenChange={(open) => {
          if (!open) {
            setConfirmAction(null);
          }
        }}
      />
    </section>
  );
}

function previewWebDavSettings(): WebDavSettings {
  return {
    enabled: false,
    base_url: "",
    username: null,
    password_saved: false,
    remote_root: "mxterm-sync",
    profile: "default",
    last_sync_at: null,
    last_snapshot_id: null,
    last_remote_device_name: null,
    last_error: null,
    updated_at: "",
  };
}

function formFromSettings(settings: WebDavSettings): WebDavSyncFormState {
  return {
    enabled: settings.enabled,
    base_url: settings.base_url,
    username: settings.username || "",
    password: "",
    password_touched: false,
    remote_root: settings.remote_root || "mxterm-sync",
    profile: settings.profile || "default",
  };
}

function formToInput(form: WebDavSyncFormState): WebDavSettingsInput {
  return {
    enabled: form.enabled,
    base_url: form.base_url.trim(),
    username: trimmedOrNull(form.username),
    password: form.password_touched ? form.password : undefined,
    password_touched: form.password_touched,
    remote_root: form.remote_root.trim() || "mxterm-sync",
    profile: form.profile.trim() || "default",
  };
}

function trimmedOrNull(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatWebDavError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function remoteInfoMessage(info: WebDavRemoteInfo) {
  if (!info.exists) {
    return t("远端目录还没有同步快照。", "No snapshots in the remote folder.");
  }
  if (!info.compatible) {
    return t("远端快照格式不兼容，不能下载导入。", "Cannot import this snapshot format.");
  }
  return t("远端快照信息已读取。", "Remote snapshot details loaded.");
}

function syncResultMessage(result: WebDavSyncResult) {
  const direction = result.uploaded ? t("上传完成", "Upload complete") : t("下载导入完成", "Import complete");
  const secretNote = result.secrets_skipped ? t("，未导入 secrets", ", secrets excluded") : "";
  return `${direction}：${result.device_name} / ${result.snapshot_id}${secretNote}`;
}

function remoteInfoSummary(info: WebDavRemoteInfo) {
  if (!info.exists) {
    return t("远端为空", "Remote folder empty");
  }
  if (!info.compatible) {
    return t("远端快照不兼容", "Incompatible snapshot");
  }
  return `${info.device_name || t("未知设备", "Unknown device")} · ${formatTimestamp(info.created_at)}`;
}

function formatTimestamp(value: string | null) {
  if (!value) {
    return t("无", "None");
  }
  const date = /^\d+$/.test(value) ? new Date(Number(value) * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(getLanguage());
}

function formatBytes(value: number | null) {
  if (!value || value <= 0) {
    return t("无", "None");
  }
  if (value < 1024) {
    return `${value.toString()} B`;
  }
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(1)} KB`;
  }
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}
