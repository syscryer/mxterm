import { t, getLanguage } from "../../shared/i18n/language";
import * as Dialog from "@radix-ui/react-dialog";
import {
  CheckCircle2,
  KeyRound,
  Loader2,
  LockKeyhole,
  Network,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";

import type { ConnectionAuthKind, ConnectionProfile } from "../connections/connectionTypes";
import { parseHostKeyError, type ParsedHostKeyError } from "../connections/hostKeyErrors";
import {
  knownHostTrust,
  tunnelDelete,
  tunnelList,
  tunnelStart,
  tunnelStop,
  tunnelUpsert,
} from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { AppSelect } from "../../shared/ui/AppSelect";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { Tooltip } from "../../shared/ui/Tooltip";
import type {
  TunnelKind,
  TunnelRule,
  TunnelRuleInput,
  TunnelRuleWithState,
  TunnelRuntimeCredentialInput,
  TunnelStatus,
} from "./tunnelTypes";

interface TunnelPanelProps {
  activeConnectionId?: string | null;
  connections: ConnectionProfile[];
}

interface TunnelFormState {
  autoStart: boolean;
  connectionId: string;
  id?: string;
  kind: TunnelKind;
  localHost: string;
  localPort: string;
  name: string;
  remoteHost: string;
  remotePort: string;
}

interface CredentialPromptState {
  authKind: ConnectionAuthKind;
  error?: string | null;
  password: string;
  privateKeyPassphrase: string;
  privateKeyPath: string;
  rule: TunnelRule;
  submitting: boolean;
}

interface HostKeyPromptState {
  credential?: TunnelRuntimeCredentialInput;
  error?: string | null;
  parsed: ParsedHostKeyError;
  rule: TunnelRule;
  submitting: boolean;
}

const authKindOptions: Array<{ label: string; value: ConnectionAuthKind }> = [
  { get label() { return t("密码", "Password"); }, value: "password" },
  { get label() { return t("私钥", "Private key"); }, value: "private_key" },
];

const tunnelKindOptions: Array<{ label: string; value: TunnelKind }> = [
  { get label() { return t("本地转发", "Local"); }, value: "local" },
  { get label() { return t("动态 SOCKS", "Dynamic SOCKS"); }, value: "dynamic" },
  { get label() { return t("远程转发", "Remote"); }, value: "remote" },
];

export function TunnelPanel({ activeConnectionId = null, connections }: TunnelPanelProps) {
  const [items, setItems] = useState<TunnelRuleWithState[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const [form, setForm] = useState<TunnelFormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyRuleId, setBusyRuleId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TunnelRule | null>(null);
  const [credentialPrompt, setCredentialPrompt] = useState<CredentialPromptState | null>(null);
  const [hostKeyPrompt, setHostKeyPrompt] = useState<HostKeyPromptState | null>(null);

  const connectionById = useMemo(
    () => new Map(connections.map((connection) => [connection.id, connection])),
    [connections],
  );
  const connectionOptions = useMemo(
    () =>
      connections.length
        ? connections.map((connection) => ({
            label: connection.name || `${connection.host}:${connection.port.toString()}`,
            value: connection.id,
          }))
        : [{ disabled: true, label: t("暂无连接", "No connections"), value: "" }],
    [getLanguage(), connections],
  );
  const sortedItems = useMemo(() => [...items].sort(compareTunnelItems), [items]);
  const runningCount = items.filter((item) => item.state.status === "running").length;
  const credentialRequiredCount = items.filter(
    (item) => item.state.status === "credential_required",
  ).length;

  useEffect(() => {
    void loadTunnels();
  }, []);

  async function loadTunnels() {
    setLoading(true);
    setError(null);
    setUnavailableReason(null);
    try {
      if (!hasTauriRuntime()) {
        setItems(previewTunnelItems(connections[0]?.id || "preview-connection"));
        return;
      }
      const nextItems = await tunnelList();
      setItems(nextItems);
    } catch (nextError) {
      if (isTauriCommandMissingError(nextError, "tunnel_list")) {
        setItems([]);
        setUnavailableReason(t("刚更新隧道功能后需要重启应用，重启后这里会加载隧道规则。", "Restart MXterm to load rules after the tunnel update."));
        return;
      }
      setError(formatError(nextError));
    } finally {
      setLoading(false);
    }
  }

  function openCreateForm() {
    const connectionId = activeConnectionId || connections[0]?.id || "";
    setForm({
      autoStart: false,
      connectionId,
      kind: "local",
      localHost: "127.0.0.1",
      localPort: "15432",
      name: "",
      remoteHost: "127.0.0.1",
      remotePort: "5432",
    });
    setFormError(null);
  }

  function openEditForm(rule: TunnelRule) {
    setForm({
      autoStart: rule.auto_start,
      connectionId: rule.connection_id,
      id: rule.id,
      kind: rule.kind,
      localHost: rule.local_host,
      localPort: rule.local_port.toString(),
      name: rule.name,
      remoteHost: rule.remote_host,
      remotePort: rule.remote_port.toString(),
    });
    setFormError(null);
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) {
      return;
    }

    let input: TunnelRuleInput;
    try {
      input = formToInput(form);
    } catch (nextError) {
      setFormError(formatError(nextError));
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const saved = hasTauriRuntime()
        ? await tunnelUpsert(input)
        : previewSavedTunnel(input, connections[0]?.id || "preview-connection");
      upsertItem(saved);
      setForm(null);
    } catch (nextError) {
      setFormError(formatError(nextError));
    } finally {
      setSaving(false);
    }
  }

  async function startRule(rule: TunnelRule, credential?: TunnelRuntimeCredentialInput) {
    setBusyRuleId(rule.id);
    setError(null);
    try {
      const started = hasTauriRuntime()
        ? await tunnelStart(rule.id, credential)
        : previewWithStatus(rule, "running");
      upsertItem(started);
      setCredentialPrompt(null);
      setHostKeyPrompt(null);
    } catch (nextError) {
      const hostKeyError = parseHostKeyError(nextError);
      if (hostKeyError) {
        setHostKeyPrompt({
          credential,
          parsed: hostKeyError,
          rule,
          submitting: false,
        });
        return;
      }
      if (isCredentialPromptError(nextError)) {
        const connection = connectionById.get(rule.connection_id);
        setCredentialPrompt({
          authKind: connection?.prompt_auth_kind || "password",
          password: "",
          privateKeyPassphrase: "",
          privateKeyPath: "",
          rule,
          submitting: false,
        });
        void loadTunnels();
        return;
      }
      setError(formatError(nextError));
      void loadTunnels();
    } finally {
      setBusyRuleId(null);
    }
  }

  async function stopRule(rule: TunnelRule) {
    setBusyRuleId(rule.id);
    setError(null);
    try {
      const stopped = hasTauriRuntime()
        ? await tunnelStop(rule.id)
        : previewWithStatus(rule, "stopped");
      upsertItem(stopped);
    } catch (nextError) {
      setError(formatError(nextError));
      void loadTunnels();
    } finally {
      setBusyRuleId(null);
    }
  }

  async function confirmDeleteRule() {
    if (!deleteTarget) {
      return;
    }
    const rule = deleteTarget;
    setError(null);
    try {
      if (hasTauriRuntime()) {
        await tunnelDelete(rule.id);
      }
      setItems((current) => current.filter((item) => item.rule.id !== rule.id));
    } catch (nextError) {
      setError(formatError(nextError));
      void loadTunnels();
    } finally {
      setDeleteTarget(null);
    }
  }

  async function submitCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credentialPrompt) {
      return;
    }
    const credential = credentialPromptToInput(credentialPrompt);
    if (!credential) {
      setCredentialPrompt({ ...credentialPrompt, error: t("请填写密码或私钥路径。", "Enter a password or private key path.") });
      return;
    }
    setCredentialPrompt({ ...credentialPrompt, error: null, submitting: true });
    await startRule(credentialPrompt.rule, credential);
  }

  async function trustHostKeyAndRetry() {
    if (!hostKeyPrompt) {
      return;
    }
    setHostKeyPrompt({ ...hostKeyPrompt, error: null, submitting: true });
    try {
      await knownHostTrust(hostKeyPrompt.parsed.hostKey);
      await startRule(hostKeyPrompt.rule, hostKeyPrompt.credential);
    } catch (nextError) {
      setHostKeyPrompt({
        ...hostKeyPrompt,
        error: formatError(nextError),
        submitting: false,
      });
    }
  }

  function upsertItem(item: TunnelRuleWithState) {
    setItems((current) => {
      const index = current.findIndex((existing) => existing.rule.id === item.rule.id);
      if (index < 0) {
        return [...current, item];
      }
      const next = [...current];
      next[index] = item;
      return next;
    });
  }

  return (
    <div className="tunnel-tool-body">
      <section className="tunnel-panel" aria-label={t("SSH 隧道", "SSH tunnels")}>
        <header className="tunnel-panel-head">
          <span>
            <strong>{t("隧道", "Tunnels")}</strong>
            <small>
              {t("运行", "Running")} {runningCount.toString()} {t("个", " total")}
              {credentialRequiredCount > 0 ? t(" · {0} 个需要凭据", " · {0} need credentials", credentialRequiredCount.toString()) : ""}
            </small>
          </span>
          <div className="tunnel-head-actions">
            <Tooltip label={t("刷新隧道", "Refresh tunnels")}>
              <button className="mini-action" type="button" aria-label={t("刷新隧道", "Refresh tunnels")} onClick={() => void loadTunnels()}>
                <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
              </button>
            </Tooltip>
            <button
              className="tunnel-primary-button"
              type="button"
              disabled={connections.length === 0 || Boolean(unavailableReason)}
              onClick={openCreateForm}
            >
              <Plus className="ui-icon" aria-hidden="true" />
              {t("新建", "New")}
            </button>
          </div>
        </header>

        {error ? <p className="tunnel-inline-error">{error}</p> : null}

        <div className="tunnel-list">
          {sortedItems.length === 0 ? (
            <div className="tunnel-empty">
              <Network className="ui-icon" aria-hidden="true" />
              <strong>{unavailableReason ? t("隧道功能需要重启后启用", "Restart to enable tunnels") : connections.length ? t("还没有隧道规则", "No tunnel rules") : t("暂无可用 SSH 连接", "No SSH connections")}</strong>
              <small>{unavailableReason || (connections.length ? t("可创建本地转发、动态 SOCKS 或远程转发规则。", "Create local, dynamic SOCKS or remote forwarding rules.") : t("先创建 SSH 连接后再配置端口转发。", "Create an SSH connection before setting up forwarding."))}</small>
              {connections.length && !unavailableReason ? (
                <button type="button" onClick={openCreateForm}>
                  <Plus className="ui-icon" aria-hidden="true" />
                  {t("新建规则", "New rule")}
                </button>
              ) : null}
            </div>
          ) : (
            sortedItems.map((item) => {
              const rule = item.rule;
              const state = item.state;
              const connection = connectionById.get(rule.connection_id);
              const busy = busyRuleId === rule.id || state.status === "starting";
              const running = state.status === "running";
              return (
                <article className={`tunnel-item ${state.status}`} key={rule.id}>
                  <header>
                    <span className="tunnel-item-title">
                      <Network className="ui-icon" aria-hidden="true" />
                      <strong title={rule.name}>{rule.name}</strong>
                    </span>
                    <span className={`tunnel-status ${state.status}`}>{tunnelStatusLabel(state.status)}</span>
                  </header>
                  <div className="tunnel-route">
                    {formatTunnelRoute(rule).map((part, index) =>
                      part === "→" ? (
                        <span aria-hidden="true" key={`${rule.id}-arrow-${index.toString()}`}>→</span>
                      ) : (
                        <code key={`${rule.id}-${part}`}>{part}</code>
                      ),
                    )}
                  </div>
                  <div className="tunnel-meta">
                    <span>{connection?.name || t("连接不存在", "Missing connection")}</span>
                    <em>{tunnelKindLabel(rule.kind)}</em>
                    {rule.auto_start ? <em>{t("自动启动", "Auto-start")}</em> : null}
                    {state.active_connections > 0 ? <em>{state.active_connections.toString()} {t("路连接", " connections")}</em> : null}
                  </div>
                  {state.last_error ? <p className="tunnel-item-error">{state.last_error}</p> : null}
                  <footer>
                    {running ? (
                      <button type="button" disabled={busy} onClick={() => void stopRule(rule)}>
                        <Square className="ui-icon" aria-hidden="true" />
                        {t("停止", "Stop")}
                      </button>
                    ) : (
                      <button type="button" disabled={busy} onClick={() => void startRule(rule)}>
                        {busy ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <Play className="ui-icon" aria-hidden="true" />}
                        {t("启动", "Start")}
                      </button>
                    )}
                    <Tooltip label={running ? t("请先停止隧道", "Stop the tunnel first") : t("编辑规则", "Edit rule")}>
                      <button className="tunnel-icon-button" type="button" disabled={running || busy} aria-label={t("编辑规则", "Edit rule")} onClick={() => openEditForm(rule)}>
                        <Pencil className="ui-icon" aria-hidden="true" />
                      </button>
                    </Tooltip>
                    <Tooltip label={t("删除规则", "Delete rule")}>
                      <button className="tunnel-icon-button danger" type="button" disabled={busy} aria-label={t("删除规则", "Delete rule")} onClick={() => setDeleteTarget(rule)}>
                        <Trash2 className="ui-icon" aria-hidden="true" />
                      </button>
                    </Tooltip>
                  </footer>
                </article>
              );
            })
          )}
        </div>
      </section>

      <TunnelRuleDialog
        connectionOptions={connectionOptions}
        form={form}
        formError={formError}
        saving={saving}
        onChange={setForm}
        onClose={() => setForm(null)}
        onSubmit={submitForm}
      />
      <CredentialPromptDialog
        prompt={credentialPrompt}
        onAuthKindChange={(authKind) => credentialPrompt && setCredentialPrompt({ ...credentialPrompt, authKind })}
        onChange={setCredentialPrompt}
        onClose={() => setCredentialPrompt(null)}
        onSubmit={submitCredential}
      />
      <HostKeyPromptDialog
        prompt={hostKeyPrompt}
        onClose={() => setHostKeyPrompt(null)}
        onTrust={() => void trustHostKeyAndRetry()}
      />
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("删除隧道规则", "Delete tunnel rule")}
        description={deleteTarget ? t("确认删除“{0}”吗？运行中的隧道会先停止。", "Delete “{0}”? Running tunnels will stop first.", deleteTarget.name) : ""}
        confirmLabel={t("删除", "Delete")}
        onConfirm={confirmDeleteRule}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}

function TunnelRuleDialog({
  connectionOptions,
  form,
  formError,
  saving,
  onChange,
  onClose,
  onSubmit,
}: {
  connectionOptions: Array<{ disabled?: boolean; label: string; value: string }>;
  form: TunnelFormState | null;
  formError: string | null;
  saving: boolean;
  onChange: (form: TunnelFormState) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const copy = form ? tunnelFormCopy(form.kind) : tunnelFormCopy("local");

  function changeKind(kind: TunnelKind) {
    if (!form) {
      return;
    }
    const next: TunnelFormState = { ...form, kind };
    if (kind === "dynamic") {
      next.remoteHost = "";
      next.remotePort = "1";
      if (form.localPort === "15432") {
        next.localPort = "1080";
      }
    } else if (kind === "remote") {
      if (!form.remoteHost.trim()) {
        next.remoteHost = "127.0.0.1";
      }
      if (form.remotePort === "1" || form.remotePort === "5432") {
        next.remotePort = "18080";
      }
      if (form.localPort === "15432") {
        next.localPort = "8080";
      }
    } else {
      if (!form.remoteHost.trim()) {
        next.remoteHost = "127.0.0.1";
      }
      if (form.remotePort === "1" || form.remotePort === "18080") {
        next.remotePort = "5432";
      }
    }
    onChange(next);
  }

  return (
    <Dialog.Root open={Boolean(form)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        {form ? (
          <Dialog.Content className="tunnel-dialog">
            <form onSubmit={onSubmit}>
              <header className="dialog-head">
                <span className="dialog-title-group">
                  <Dialog.Title>{form.id ? t("编辑隧道", "Edit tunnel") : t("新建隧道", "New tunnel")}</Dialog.Title>
                  <Dialog.Description className="dialog-subtitle">{copy.description}</Dialog.Description>
                </span>
                <Dialog.Close asChild>
                  <button className="icon-button dialog-close-button" type="button" aria-label={t("关闭", "Close")}>
                    <X className="ui-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </header>
              <div className="dialog-body tunnel-dialog-body">
                <label>
                  <span>{t("名称", "Name")}</span>
                  <input value={form.name} placeholder={t("例如：远端 PostgreSQL", "e.g. Remote PostgreSQL")} onChange={(event) => onChange({ ...form, name: event.currentTarget.value })} />
                </label>
                <label>
                  <span>{t("类型", "Type")}</span>
                  <AppSelect ariaLabel={t("隧道类型", "Tunnel type")} value={form.kind} options={tunnelKindOptions} onChange={changeKind} />
                </label>
                <label>
                  <span>{t("SSH 连接", "SSH connection")}</span>
                  <AppSelect ariaLabel={t("SSH 连接", "SSH connection")} value={form.connectionId} options={connectionOptions} onChange={(connectionId) => onChange({ ...form, connectionId })} />
                </label>
                <div className="tunnel-form-grid">
                  <label>
                    <span>{copy.localHostLabel}</span>
                    <input value={form.localHost} onChange={(event) => onChange({ ...form, localHost: event.currentTarget.value })} />
                  </label>
                  <label>
                    <span>{copy.localPortLabel}</span>
                    <input inputMode="numeric" value={form.localPort} onChange={(event) => onChange({ ...form, localPort: event.currentTarget.value })} />
                  </label>
                </div>
                {form.kind === "dynamic" ? (
                  <p className="tunnel-helper-note">{t("无认证 SOCKS5，仅支持 TCP CONNECT。", "SOCKS5 without authentication. TCP CONNECT only.")}</p>
                ) : (
                  <div className="tunnel-form-grid">
                    <label>
                      <span>{copy.remoteHostLabel}</span>
                      <input value={form.remoteHost} onChange={(event) => onChange({ ...form, remoteHost: event.currentTarget.value })} />
                    </label>
                    <label>
                      <span>{copy.remotePortLabel}</span>
                      <input inputMode="numeric" value={form.remotePort} onChange={(event) => onChange({ ...form, remotePort: event.currentTarget.value })} />
                    </label>
                  </div>
                )}
                <label className="tunnel-check-row">
                  <input type="checkbox" checked={form.autoStart} onChange={(event) => onChange({ ...form, autoStart: event.currentTarget.checked })} />
                  <span>
                    <strong>{t("应用启动后自动启动", "Start on launch")}</strong>
                    <small>{t("prompt 凭据连接会标记为需要手动输入。", "Connections set to prompt require manual credentials.")}</small>
                  </span>
                </label>
                {formError ? <p className="remote-file-dialog-error">{formError}</p> : null}
              </div>
              <footer className="dialog-actions tunnel-dialog-actions">
                <span />
                <Dialog.Close asChild>
                  <button type="button" disabled={saving}>{t("取消", "Cancel")}</button>
                </Dialog.Close>
                <button className="primary-button" type="submit" disabled={saving}>
                  {saving ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : null}
                  {t("保存", "Save")}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CredentialPromptDialog({
  prompt,
  onAuthKindChange,
  onChange,
  onClose,
  onSubmit,
}: {
  prompt: CredentialPromptState | null;
  onAuthKindChange: (authKind: ConnectionAuthKind) => void;
  onChange: (prompt: CredentialPromptState) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <Dialog.Root open={Boolean(prompt)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        {prompt ? (
          <Dialog.Content className="tunnel-dialog tunnel-credential-dialog">
            <form onSubmit={onSubmit}>
              <header className="dialog-head">
                <span className="dialog-title-group">
                  <Dialog.Title>{t("输入本次凭据", "Enter credentials")}</Dialog.Title>
                  <Dialog.Description className="dialog-subtitle">{prompt.rule.name} {t("不会保存这些内容", "Credentials will not be saved")}</Dialog.Description>
                </span>
                <Dialog.Close asChild>
                  <button className="icon-button dialog-close-button" type="button" aria-label={t("关闭", "Close")}>
                    <X className="ui-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </header>
              <div className="dialog-body tunnel-dialog-body">
                <div className="tunnel-dialog-icon-head">
                  <KeyRound className="ui-icon" aria-hidden="true" />
                  <span>{t("该连接使用 prompt 凭据模式。", "This connection prompts for credentials.")}</span>
                </div>
                <label>
                  <span>{t("认证方式", "Authentication")}</span>
                  <AppSelect ariaLabel={t("认证方式", "Authentication")} value={prompt.authKind} options={authKindOptions} onChange={onAuthKindChange} />
                </label>
                {prompt.authKind === "password" ? (
                  <label>
                    <span>{t("密码", "Password")}</span>
                    <input type="password" value={prompt.password} onChange={(event) => onChange({ ...prompt, password: event.currentTarget.value })} />
                  </label>
                ) : (
                  <>
                    <label>
                      <span>{t("私钥路径", "Private key path")}</span>
                      <input value={prompt.privateKeyPath} placeholder="~/.ssh/id_ed25519" onChange={(event) => onChange({ ...prompt, privateKeyPath: event.currentTarget.value })} />
                    </label>
                    <label>
                      <span>{t("私钥口令", "Key passphrase")}</span>
                      <input type="password" value={prompt.privateKeyPassphrase} onChange={(event) => onChange({ ...prompt, privateKeyPassphrase: event.currentTarget.value })} />
                    </label>
                  </>
                )}
                {prompt.error ? <p className="remote-file-dialog-error">{prompt.error}</p> : null}
              </div>
              <footer className="dialog-actions tunnel-dialog-actions">
                <span />
                <Dialog.Close asChild>
                  <button type="button" disabled={prompt.submitting}>{t("取消", "Cancel")}</button>
                </Dialog.Close>
                <button className="primary-button" type="submit" disabled={prompt.submitting}>
                  {prompt.submitting ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : null}
                  {t("继续启动", "Continue")}
                </button>
              </footer>
            </form>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function HostKeyPromptDialog({
  prompt,
  onClose,
  onTrust,
}: {
  prompt: HostKeyPromptState | null;
  onClose: () => void;
  onTrust: () => void;
}) {
  return (
    <Dialog.Root open={Boolean(prompt)} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-backdrop" />
        {prompt ? (
          <Dialog.Content className="tunnel-dialog tunnel-host-key-dialog">
            <header className="dialog-head">
              <span className="dialog-title-group">
                <Dialog.Title>{t("确认主机密钥", "Confirm host key")}</Dialog.Title>
                <Dialog.Description className="dialog-subtitle">{prompt.parsed.decision === "changed" ? t("主机密钥已变化", "Host key changed") : prompt.parsed.hostKey.key_algorithm}</Dialog.Description>
              </span>
              <Dialog.Close asChild>
                <button className="icon-button dialog-close-button" type="button" aria-label={t("关闭", "Close")}>
                  <X className="ui-icon" aria-hidden="true" />
                </button>
              </Dialog.Close>
            </header>
            <div className="dialog-body tunnel-dialog-body">
              <div className="tunnel-dialog-icon-head warning">
                <LockKeyhole className="ui-icon" aria-hidden="true" />
                <span>{t("信任后会重试启动该隧道。", "Trust and retry starting this tunnel.")}</span>
              </div>
              {prompt.parsed.oldFingerprint ? <code>{t("旧指纹：", "Previous fingerprint: ")}{prompt.parsed.oldFingerprint}</code> : null}
              <code>{prompt.parsed.hostKey.fingerprint_sha256}</code>
              {prompt.error ? <p className="remote-file-dialog-error">{prompt.error}</p> : null}
            </div>
            <footer className="dialog-actions tunnel-dialog-actions">
              <span />
              <Dialog.Close asChild>
                <button type="button" disabled={prompt.submitting}>{t("取消", "Cancel")}</button>
              </Dialog.Close>
              <button className="primary-button" type="button" disabled={prompt.submitting} onClick={onTrust}>
                {prompt.submitting ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <CheckCircle2 className="ui-icon" aria-hidden="true" />}
                {t("信任并继续", "Trust and continue")}
              </button>
            </footer>
          </Dialog.Content>
        ) : null}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function formToInput(form: TunnelFormState): TunnelRuleInput {
  const copy = tunnelFormCopy(form.kind);
  const localPort = parsePort(form.localPort, t("{0}无效。", "Invalid {0}.", copy.localPortLabel));
  const remotePort = form.kind === "dynamic" ? 1 : parsePort(form.remotePort, t("{0}无效。", "Invalid {0}.", copy.remotePortLabel));
  if (!form.connectionId.trim()) {
    throw new Error(t("请选择 SSH 连接。", "Select an SSH connection."));
  }
  if (!form.localHost.trim()) {
    throw new Error(t("请填写{0}。", "Enter {0}.", copy.localHostLabel));
  }
  if (form.kind !== "dynamic" && !form.remoteHost.trim()) {
    throw new Error(t("请填写{0}。", "Enter {0}.", copy.remoteHostLabel));
  }
  return {
    auto_start: form.autoStart,
    connection_id: form.connectionId.trim(),
    id: form.id,
    kind: form.kind,
    local_host: form.localHost.trim(),
    local_port: localPort,
    name: form.name.trim() || undefined,
    remote_host: form.kind === "dynamic" ? "" : form.remoteHost.trim(),
    remote_port: remotePort,
  };
}

function parsePort(value: string, message: string) {
  const port = Number(value.trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(message);
  }
  return port;
}

function credentialPromptToInput(prompt: CredentialPromptState): TunnelRuntimeCredentialInput | null {
  if (prompt.authKind === "password") {
    return prompt.password.trim()
      ? {
          auth_kind: "password",
          password: prompt.password,
        }
      : null;
  }
  return prompt.privateKeyPath.trim()
    ? {
        auth_kind: "private_key",
        private_key_passphrase: prompt.privateKeyPassphrase || undefined,
        private_key_path: prompt.privateKeyPath.trim(),
      }
    : null;
}

function compareTunnelItems(left: TunnelRuleWithState, right: TunnelRuleWithState) {
  const statusDelta = statusPriority(right.state.status) - statusPriority(left.state.status);
  if (statusDelta !== 0) {
    return statusDelta;
  }
  return left.rule.name.localeCompare(right.rule.name, "zh-Hans-CN");
}

function statusPriority(status: TunnelStatus) {
  const priorities: Record<TunnelStatus, number> = {
    credential_required: 3,
    failed: 4,
    running: 5,
    starting: 6,
    stopped: 1,
  };
  return priorities[status];
}

function tunnelStatusLabel(status: TunnelStatus) {
  const labels: Record<TunnelStatus, string> = {
    credential_required: t("需要凭据", "Credentials required"),
    failed: t("失败", "Failed"),
    running: t("运行中", "Running"),
    starting: t("启动中", "Starting"),
    stopped: t("已停止", "Stopped"),
  };
  return labels[status];
}

function tunnelKindLabel(kind: TunnelKind) {
  const labels: Record<TunnelKind, string> = {
    dynamic: t("动态 SOCKS", "Dynamic SOCKS"),
    local: t("本地转发", "Local"),
    remote: t("远程转发", "Remote"),
  };
  return labels[kind];
}

function formatTunnelRoute(rule: TunnelRule) {
  const local = `${rule.local_host}:${rule.local_port.toString()}`;
  const remote = `${rule.remote_host}:${rule.remote_port.toString()}`;
  if (rule.kind === "dynamic") {
    return [local, "→", "SOCKS5 over SSH"];
  }
  if (rule.kind === "remote") {
    return [remote, "→", local];
  }
  return [local, "→", remote];
}

function formatDefaultTunnelName(input: TunnelRuleInput) {
  const local = `${input.local_host}:${input.local_port.toString()}`;
  const remote = `${input.remote_host}:${input.remote_port.toString()}`;
  if (input.kind === "dynamic") {
    return `D ${local} SOCKS`;
  }
  if (input.kind === "remote") {
    return `R ${remote} -> ${local}`;
  }
  return `L ${local} -> ${remote}`;
}

function tunnelFormCopy(kind: TunnelKind) {
  if (kind === "dynamic") {
    return {
      description: t("本机 SOCKS5 代理通过 SSH 访问远端网络", "Access a remote network via a local SOCKS5 proxy over SSH"),
      localHostLabel: t("本地 SOCKS 地址", "SOCKS address"),
      localPortLabel: t("本地 SOCKS 端口", "SOCKS port"),
      remoteHostLabel: t("远端目标地址", "Remote destination"),
      remotePortLabel: t("远端目标端口", "Destination port"),
    };
  }
  if (kind === "remote") {
    return {
      description: t("远端监听端口转发到本机服务", "Forward a remote port to a local service"),
      localHostLabel: t("本机目标地址", "Local target"),
      localPortLabel: t("本机目标端口", "Local target port"),
      remoteHostLabel: t("远端监听地址", "Remote bind address"),
      remotePortLabel: t("远端监听端口", "Remote bind port"),
    };
  }
  return {
    description: t("本地端口转发到远端网络目标", "Forward a local port to a remote destination"),
    localHostLabel: t("本地监听地址", "Local bind address"),
    localPortLabel: t("本地监听端口", "Local bind port"),
    remoteHostLabel: t("远端目标地址", "Remote destination"),
    remotePortLabel: t("远端目标端口", "Destination port"),
  };
}

function isCredentialPromptError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code: unknown }).code) === "credential_prompt_required"
  );
}

function isTauriCommandMissingError(error: unknown, commandName: string) {
  const message = formatError(error).toLowerCase();
  const normalizedCommandName = commandName.toLowerCase();
  const singleQuote = String.fromCharCode(39);
  return (
    message.includes(`command ${normalizedCommandName} not found`) ||
    message.includes(`command ${singleQuote}${normalizedCommandName}${singleQuote} not found`) ||
    message.includes(`command "${normalizedCommandName}" not found`)
  );
}

function formatError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function previewTunnelItems(connectionId: string): TunnelRuleWithState[] {
  const rule: TunnelRule = {
    auto_start: false,
    connection_id: connectionId,
    created_at: "preview",
    id: "preview-tunnel",
    kind: "local",
    local_host: "127.0.0.1",
    local_port: 15432,
    name: t("预览数据库隧道", "Preview database tunnel"),
    remote_host: "127.0.0.1",
    remote_port: 5432,
    updated_at: "preview",
  };
  return [previewWithStatus(rule, "stopped")];
}

function previewSavedTunnel(input: TunnelRuleInput, fallbackConnectionId: string): TunnelRuleWithState {
  const rule: TunnelRule = {
    auto_start: input.auto_start,
    connection_id: input.connection_id || fallbackConnectionId,
    created_at: "preview",
    id: input.id || `preview-${Date.now().toString()}`,
    kind: input.kind,
    local_host: input.local_host,
    local_port: input.local_port,
    name: input.name || formatDefaultTunnelName(input),
    remote_host: input.remote_host,
    remote_port: input.remote_port,
    updated_at: "preview",
  };
  return previewWithStatus(rule, "stopped");
}

function previewWithStatus(rule: TunnelRule, status: TunnelStatus): TunnelRuleWithState {
  return {
    rule,
    state: {
      active_connections: status === "running" ? 1 : 0,
      bound_host: status === "running" ? rule.local_host : null,
      bound_port: status === "running" ? rule.local_port : null,
      last_error: null,
      last_error_code: null,
      rule_id: rule.id,
      started_at: status === "running" ? "preview" : null,
      status,
    },
  };
}
