import { t } from "../../shared/i18n/language";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FolderOpen,
  Loader2,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { AppSelect } from "../../shared/ui/AppSelect";
import {
  connectionTransferExport,
  connectionTransferImport,
  connectionTransferPreview,
} from "../../shared/tauri/commands";
import {
  selectConnectionTransferExportPath,
  selectConnectionTransferImportPath,
} from "../../shared/tauri/dialog";
import type {
  ConnectionTransferConflictStrategy,
  ConnectionTransferExportResult,
  ConnectionTransferImportResult,
  ConnectionTransferMode,
  ConnectionTransferPreviewResult,
} from "./connectionTransferTypes";

interface ConnectionTransferDialogProps {
  mode: ConnectionTransferMode;
  open: boolean;
  onImported: () => void | Promise<void>;
  onOpenChange: (open: boolean) => void;
}

const conflictOptions = [
  { get label() { return t("跳过本地已有项", "Skip existing items"); }, value: "skip" },
  { get label() { return t("使用导入内容覆盖", "Overwrite with imported data"); }, value: "overwrite" },
] satisfies Array<{ label: string; value: ConnectionTransferConflictStrategy }>;

export function ConnectionTransferDialog({
  mode,
  open,
  onImported,
  onOpenChange,
}: ConnectionTransferDialogProps) {
  const [path, setPath] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [strategy, setStrategy] = useState<ConnectionTransferConflictStrategy>("skip");
  const [preview, setPreview] = useState<ConnectionTransferPreviewResult | null>(null);
  const [exportResult, setExportResult] = useState<ConnectionTransferExportResult | null>(null);
  const [importResult, setImportResult] = useState<ConnectionTransferImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setPath("");
    setPassword("");
    setPasswordConfirmation("");
    setShowPassword(false);
    setStrategy("skip");
    setPreview(null);
    setExportResult(null);
    setImportResult(null);
    setBusy(false);
    setError(null);
  }, [mode, open]);

  function changePassword(value: string) {
    setPassword(value);
    setPreview(null);
    setError(null);
  }

  async function choosePath() {
    setError(null);
    try {
      const selected =
        mode === "import"
          ? await selectConnectionTransferImportPath()
          : await selectConnectionTransferExportPath();
      if (selected) {
        setPath(selected);
        setPreview(null);
      }
    } catch (selectionError) {
      setError(formatError(selectionError, t("无法打开文件选择器。", "Could not open the file picker.")));
    }
  }

  async function exportConnections(event: FormEvent) {
    event.preventDefault();
    if (!path) {
      setError(t("请先选择导出位置。", "Choose a destination first."));
      return;
    }
    if (!password) {
      setError(t("请输入导出密码。", "Enter an export password."));
      return;
    }
    if (password !== passwordConfirmation) {
      setError(t("两次输入的密码不一致。", "Passwords do not match."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setExportResult(await connectionTransferExport(path, password));
      setPassword("");
      setPasswordConfirmation("");
    } catch (exportError) {
      setError(formatError(exportError, t("连接导出失败。", "Connection export failed.")));
    } finally {
      setBusy(false);
    }
  }

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    if (!path) {
      setError(t("请先选择连接迁移文件。", "Select a connection archive."));
      return;
    }
    if (!password) {
      setError(t("请输入文件密码。", "Enter the file password."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setPreview(await connectionTransferPreview(path, password));
    } catch (previewError) {
      setPreview(null);
      setError(formatError(previewError, t("连接迁移文件预检失败。", "Archive validation failed.")));
    } finally {
      setBusy(false);
    }
  }

  async function importConnections() {
    if (!preview) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await connectionTransferImport(
        path,
        password,
        preview.fingerprint,
        strategy,
      );
      setImportResult(result);
      setPassword("");
    } catch (importError) {
      setError(formatError(importError, t("连接导入失败。", "Connection import failed.")));
      setBusy(false);
      return;
    }
    try {
      await onImported();
    } catch (refreshError) {
      setError(formatError(refreshError, t("导入已完成，但连接列表刷新失败，请手动刷新。", "Import completed. Refresh the connection list manually.")));
    } finally {
      setBusy(false);
    }
  }

  const complete = Boolean(exportResult || importResult);
  const title = mode === "import" ? t("导入连接", "Import connections") : t("导出连接", "Export connections");

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        <Dialog.Content
          className="connection-transfer-dialog"
          onInteractOutside={(event) => busy && event.preventDefault()}
          onPointerDownOutside={(event) => busy && event.preventDefault()}
        >
          <header className="connection-transfer-header">
            <span className="connection-transfer-heading-icon" aria-hidden="true">
              {mode === "import" ? <Upload className="ui-icon" /> : <Download className="ui-icon" />}
            </span>
            <span>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description>
                {mode === "import"
                  ? t("预检后再写入连接、分组、账号和加密凭据。", "Review connections, groups, accounts and encrypted credentials before importing.")
                  : t("导出全部连接、分组、账号和保存凭据。", "Export all connections, groups, accounts and saved credentials.")}
              </Dialog.Description>
            </span>
            <Dialog.Close asChild>
              <button className="connection-transfer-close" disabled={busy} type="button" aria-label={t("关闭", "Close")}>
                <X className="ui-icon" aria-hidden="true" />
              </button>
            </Dialog.Close>
          </header>

          <div className="connection-transfer-body">
            {complete ? (
              <>
                <TransferComplete mode={mode} exportResult={exportResult} importResult={importResult} />
                {error ? <p className="connection-transfer-error connection-transfer-complete-error" role="alert">{error}</p> : null}
              </>
            ) : mode === "export" ? (
              <form className="connection-transfer-form" onSubmit={(event) => void exportConnections(event)}>
                <FilePicker path={path} busy={busy} label={t("导出位置", "Destination")} onChoose={() => void choosePath()} />
                <PasswordField
                  id="connection-transfer-export-password"
                  label={t("导出密码", "Export password")}
                  value={password}
                  visible={showPassword}
                  busy={busy}
                  onChange={changePassword}
                  onToggle={() => setShowPassword((visible) => !visible)}
                />
                <label className="connection-transfer-field" htmlFor="connection-transfer-export-confirmation">
                  <span>{t("确认密码", "Confirm password")}</span>
                  <input
                    id="connection-transfer-export-confirmation"
                    autoComplete="new-password"
                    disabled={busy}
                    type={showPassword ? "text" : "password"}
                    value={passwordConfirmation}
                    onChange={(event) => {
                      setPasswordConfirmation(event.target.value);
                      setError(null);
                    }}
                  />
                </label>
                <p className="connection-transfer-note">
                  <ShieldCheck className="ui-icon" aria-hidden="true" />
                  {t("私钥文件不会打包；密码和私钥口令仅以 AES-256-GCM 密文保存。", "Private key files are excluded. Passwords and passphrases use AES-256-GCM encryption.")}
                </p>
                {error ? <p className="connection-transfer-error" role="alert">{error}</p> : null}
                <footer className="connection-transfer-actions">
                  <Dialog.Close asChild><button disabled={busy} type="button">{t("取消", "Cancel")}</button></Dialog.Close>
                  <button className="primary-button" disabled={busy} type="submit">
                    {busy ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <Download className="ui-icon" aria-hidden="true" />}
                    {t("导出", "Export")}
                  </button>
                </footer>
              </form>
            ) : (
              <form className="connection-transfer-form" onSubmit={(event) => void runPreview(event)}>
                <FilePicker path={path} busy={busy} label={t("迁移文件", "Archive")} onChoose={() => void choosePath()} />
                <PasswordField
                  id="connection-transfer-import-password"
                  label={t("文件密码", "File password")}
                  value={password}
                  visible={showPassword}
                  busy={busy}
                  onChange={changePassword}
                  onToggle={() => setShowPassword((visible) => !visible)}
                />
                {preview ? (
                  <PreviewPanel
                    preview={preview}
                    strategy={strategy}
                    busy={busy}
                    onStrategyChange={setStrategy}
                  />
                ) : null}
                {error ? <p className="connection-transfer-error" role="alert">{error}</p> : null}
                <footer className="connection-transfer-actions">
                  <Dialog.Close asChild><button disabled={busy} type="button">{t("取消", "Cancel")}</button></Dialog.Close>
                  {preview ? (
                    <button className="primary-button" disabled={busy} type="button" onClick={() => void importConnections()}>
                      {busy ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <Upload className="ui-icon" aria-hidden="true" />}
                      {t("确认导入", "Confirm import")}
                    </button>
                  ) : (
                    <button className="primary-button" disabled={busy} type="submit">
                      {busy ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <ShieldCheck className="ui-icon" aria-hidden="true" />}
                      {t("预检", "Validate")}
                    </button>
                  )}
                </footer>
              </form>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function FilePicker({ path, busy, label, onChoose }: { path: string; busy: boolean; label: string; onChoose: () => void }) {
  return (
    <div className="connection-transfer-field">
      <span>{label}</span>
      <button className="connection-transfer-file" disabled={busy} type="button" title={path || undefined} onClick={onChoose}>
        <FileJson className="ui-icon" aria-hidden="true" />
        <span>{path ? fileName(path) : t("尚未选择文件", "No file selected")}</span>
        <FolderOpen className="ui-icon" aria-hidden="true" />
      </button>
    </div>
  );
}

function PasswordField({ id, label, value, visible, busy, onChange, onToggle }: { id: string; label: string; value: string; visible: boolean; busy: boolean; onChange: (value: string) => void; onToggle: () => void }) {
  return (
    <label className="connection-transfer-field" htmlFor={id}>
      <span>{label}</span>
      <span className="connection-transfer-password">
        <input id={id} autoComplete="new-password" disabled={busy} type={visible ? "text" : "password"} value={value} onChange={(event) => onChange(event.target.value)} />
        <button disabled={busy} type="button" aria-label={visible ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")} onClick={onToggle}>
          {visible ? <EyeOff className="ui-icon" aria-hidden="true" /> : <Eye className="ui-icon" aria-hidden="true" />}
        </button>
      </span>
    </label>
  );
}

function PreviewPanel({ preview, strategy, busy, onStrategyChange }: { preview: ConnectionTransferPreviewResult; strategy: ConnectionTransferConflictStrategy; busy: boolean; onStrategyChange: (value: ConnectionTransferConflictStrategy) => void }) {
  const { summary } = preview;
  return (
    <section className="connection-transfer-preview" aria-label={t("预检结果", "Validation results")}>
      <div className="connection-transfer-stats">
        <TransferStat label={t("连接", "Connections")} value={summary.connections} />
        <TransferStat label={t("账号", "Accounts")} value={summary.credentials} />
        <TransferStat label={t("分组", "Groups")} value={summary.groups} />
      </div>
      <label className="connection-transfer-field">
        <span>{t("冲突处理", "Conflicts")}</span>
        <AppSelect ariaLabel={t("冲突处理", "Conflicts")} disabled={busy} options={conflictOptions} value={strategy} onChange={onStrategyChange} />
      </label>
      {summary.private_key_warnings.length ? (
        <div className="connection-transfer-warning">
          <AlertTriangle className="ui-icon" aria-hidden="true" />
          <span>
            <strong>{summary.private_key_warnings.length.toString()} {t("个私钥路径当前不可访问", " inaccessible private key paths")}</strong>
            <ul>
              {summary.private_key_warnings.map((path) => <li key={path} title={path}>{path}</li>)}
            </ul>
          </span>
        </div>
      ) : null}
    </section>
  );
}

function TransferStat({ label, value }: { label: string; value: { total: number; new: number; conflicts: number } }) {
  return <div><strong>{value.total.toString()}</strong><span>{label}</span><small>{t("新增", "New")} {value.new.toString()} {t("· 冲突", "· Conflicts")} {value.conflicts.toString()}</small></div>;
}

function TransferComplete({ mode, exportResult, importResult }: { mode: ConnectionTransferMode; exportResult: ConnectionTransferExportResult | null; importResult: ConnectionTransferImportResult | null }) {
  const connectionCount = exportResult?.connections ?? (importResult ? importResult.connections.created + importResult.connections.updated : 0);
  return (
    <div className="connection-transfer-complete">
      <CheckCircle2 className="ui-icon" aria-hidden="true" />
      <strong>{mode === "import" ? t("连接已导入", "Connections imported") : t("连接已导出", "Connections exported")}</strong>
      <span>{connectionCount.toString()} {t("个连接，", " connections, ")}{(exportResult?.credentials ?? (importResult ? importResult.credentials.created + importResult.credentials.updated : 0)).toString()} {t("个账号", " accounts")}</span>
      {exportResult ? <small>{exportResult.file_name}</small> : null}
      <Dialog.Close asChild><button className="primary-button" type="button">{t("完成", "Done")}</button></Dialog.Close>
    </div>
  );
}

function fileName(path: string) {
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] || path;
}

function formatError(error: unknown, fallback: string) {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = String((error as { message: unknown }).message).trim();
    return message || fallback;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return fallback;
}
