import { t } from "../../shared/i18n/language";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  Archive,
  ArrowLeft,
  Bot,
  Check,
  Clock3,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileKey,
  Folder,
  FolderOpen,
  Globe2,
  HardDrive,
  Keyboard,
  ListPlus,
  KeyRound,
  Languages,
  Layers,
  Boxes,
  Loader2,
  LockKeyhole,
  Monitor,
  MonitorPlay,
  Moon,
  Palette,
  PanelLeft,
  Plus,
  Pencil,
  Power,
  RefreshCw,
  RotateCcw,
  Rows3,
  Save,
  Search,
  Shield,
  ShieldCheck,
  Server,
  Settings,
  Sun,
  Terminal,
  Trash2,
  Type,
  Undo2,
  Waypoints,
  X,
  Zap,
} from "lucide-react";

import { AppSelect } from "../../shared/ui/AppSelect";
import { Tooltip } from "../../shared/ui/Tooltip";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { usernameInputAttributes } from "../../shared/ui/inputAttributes";
import {
  selectLocalDownloadDirectory,
  selectLocalPrivateKeyFile,
} from "../../shared/tauri/dialog";
import {
  aiProviderConfigDelete,
  aiProviderConfigList,
  aiProviderModelsList,
  aiProviderConfigRevealApiKey,
  aiProviderConfigSave,
  aiProviderConfigTest,
  credentialRevealSecret,
  localTerminalListProfiles,
  mcpExecutablePath,
  mcpLocalNetworkInfo,
  mcpRemoteLogClear,
  mcpRemoteLogRead,
  mcpRemoteServiceRestart,
  mcpRemoteServiceStatus,
  mcpRemoteTokenRotate,
  mcpSettingsGet,
  mcpSettingsSave,
} from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import type {
  ConnectionAuthKind,
  ConnectionProfile,
  CredentialProfile,
  CredentialProfileInput,
} from "../connections/connectionTypes";
import {
  getTerminalAnsiSwatches,
  getTerminalColorScheme,
  getTerminalColorSchemes,
  getTerminalColorSchemeTone,
  isTerminalColorSchemesReady,
  loadTerminalColorSchemes,
  onTerminalColorSchemesReady,
  type TerminalColorSchemeTone,
} from "./terminalColorSchemes";
import {
  accentColorPresets,
  defaultSettings,
  type FileTransferConcurrency,
  type FileTransferConflictPolicy,
  type FileTransferSettings,
  type FileTransferTimestampFormat,
  normalizeFontFamilyInput,
  normalizeHexColor,
  normalizeLocalTerminalProfileInput,
  terminalFontPresets,
  type AccentColor,
  type AiSettings,
  type AppearanceSettings,
  type BasicSettings,
  type CommandSettings,
  type FontSettingMode,
  type MxtermSettings,
  type SecuritySettings,
  type SettingsSectionId,
  type ShortcutSettings,
  type TerminalThemeSettings,
  type TerminalFontPreset,
  type TerminalCursorStyle,
  type UiFontPreset,
  type WindowMaterialMode,
  uiFontPresets,
} from "./settingsTypes";
import { getWindowMaterialLabel } from "../../shared/tauri/windowMaterial";
import {
  SegmentedControl,
  SettingsRow,
  SettingsToggle,
  Stepper,
} from "./SettingsControls";
import type {
  LocalTerminalProfile,
  LocalTerminalProfileInput,
  LocalTerminalSettings,
} from "../terminal/localTerminalTypes";
import { LocalTerminalIcon } from "../terminal/LocalTerminalIcons";
import { formatError, formatSettingsError } from "./settingsError";
import { RemoteDesktopSettings } from "./RemoteDesktopSettings";
import { resolveDesktopPlatform } from "../../shared/tauri/platformCapabilities";
import { WebDavSyncSettingsSection } from "./WebDavSyncSettingsSection";
import { ShortcutSettingsSection } from "./ShortcutSettingsSection";
import {
  defaultMcpSettings,
  type McpLocalNetworkInfo,
  type McpRemoteLogOutput,
  type McpSettings,
} from "./mcpSettingsTypes";
import type { UseAppUpdateResult } from "./useAppUpdate";
import type {
  AiApiFormat,
  AiProviderConfig,
  AiProviderConfigInput,
  AiProviderKind,
  AiProviderModelOption,
  AiModelConfig,
} from "../ai/aiTypes";

interface SettingsViewProps {
  appUpdate: UseAppUpdateResult;
  connections: ConnectionProfile[];
  credentials: CredentialProfile[];
  credentialError?: string | null;
  credentialLoading?: boolean;
  effectiveWindowMaterial: WindowMaterialMode;
  hidden?: boolean;
  settings: MxtermSettings;
  activeSection?: SettingsSectionId;
  activeSectionRequestKey?: number;
  supportedWindowMaterials: WindowMaterialMode[];
  onReset: () => void;
  onReturnWorkspace: () => void;
  onSaveCredential: (input: CredentialProfileInput) => Promise<void>;
  onDeleteCredential: (credential: CredentialProfile) => Promise<void>;
  secretVaultBusy?: boolean;
  secretVaultError?: string | null;
  onDisableMasterPassword: () => Promise<boolean>;
  onEnableMasterPassword: (masterPassword: string) => Promise<boolean>;
  onUnlockSecuritySettings: (masterPassword: string) => Promise<boolean>;
  onUpdateAppearance: (update: Partial<AppearanceSettings>) => void;
  onUpdateAi: (update: Partial<AiSettings>) => void;
  onUpdateBasic: (update: Partial<BasicSettings>) => void;
  onUpdateCommand: (update: Partial<CommandSettings>) => void;
  onUpdateFileTransfer: (update: Partial<FileTransferSettings>) => void;
  onUpdateLocalTerminal: (update: Partial<LocalTerminalSettings>) => void;
  onUpdateSecurity: (update: Partial<SecuritySettings>) => void;
  onUpdateShortcuts: (update: Partial<ShortcutSettings>) => void;
  onUpdateTerminalTheme: (update: Partial<TerminalThemeSettings>) => void;
}

const settingsSections: Array<{
  description: string;
  icon: typeof Settings;
  id: SettingsSectionId;
  label: string;
}> = [
  { id: "basic", get label() { return t("基础设置", "General"); }, get description() { return t("语言、启动与连接", "Language, startup and connections"); }, icon: Settings },
  { id: "credentials", get label() { return t("账号管理", "Accounts"); }, get description() { return t("复用登录账号（用户名+密码/私钥）", "Saved login credentials"); }, icon: Shield },
  { id: "mcp", label: "MCP", get description() { return t("AI Agent 连接与受控 SSH 工具", "Agent access and SSH tools"); }, icon: Waypoints },
  { id: "ai", label: "AI", get description() { return t("对话模型配置与 API Key", "Models and API keys"); }, icon: Bot },
  { id: "security", get label() { return t("安全", "Security"); }, get description() { return t("安全密码与本机保护", "Master password and vault"); }, icon: ShieldCheck },
  { id: "sync", get label() { return t("同步", "Sync"); }, get description() { return t("WebDAV 手动同步", "Manual WebDAV sync"); }, icon: Cloud },
  { id: "shortcuts", get label() { return t("快捷键", "Shortcuts"); }, get description() { return t("应用内键盘操作与冲突管理", "Keys and conflicts"); }, icon: Keyboard },
  { id: "appearance", get label() { return t("外观", "Appearance"); }, get description() { return t("主题、密度与强调色", "Theme, density and accent"); }, icon: Palette },
  { id: "localTerminal", get label() { return t("终端设置", "Terminal settings"); }, get description() { return t("终端行为与 profile 管理", "Behavior and profiles"); }, icon: HardDrive },
  { id: "terminalTheme", get label() { return t("终端配色", "Terminal colors"); }, get description() { return t("终端 ANSI 主题方案", "ANSI color schemes"); }, icon: Terminal },
  { id: "remoteDesktop", get label() { return t("远程桌面", "Remote desktop"); }, get description() { return t("UULAN 控制端与本机被控", "UULAN viewer and host"); }, icon: MonitorPlay },
];

const credentialKindOptions: Array<{
  label: string;
  value: ConnectionAuthKind;
}> = [
  { get label() { return t("密码账号", "Password account"); }, value: "password" },
  { get label() { return t("私钥账号", "Private key account"); }, value: "private_key" },
];

export function SettingsView({
  appUpdate,
  connections,
  credentials,
  credentialError,
  credentialLoading = false,
  effectiveWindowMaterial,
  hidden = false,
  settings,
  activeSection: requestedActiveSection,
  activeSectionRequestKey,
  supportedWindowMaterials,
  onReset,
  onReturnWorkspace,
  onSaveCredential,
  onDeleteCredential,
  secretVaultBusy = false,
  secretVaultError = null,
  onDisableMasterPassword,
  onEnableMasterPassword,
  onUnlockSecuritySettings,
  onUpdateAppearance,
  onUpdateAi,
  onUpdateBasic,
  onUpdateCommand,
  onUpdateFileTransfer,
  onUpdateLocalTerminal,
  onUpdateSecurity,
  onUpdateShortcuts,
  onUpdateTerminalTheme,
}: SettingsViewProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>("basic");
  const [accentDraft, setAccentDraft] = useState(settings.appearance.accentColorCustom);
  const effectiveAllowPasswordReveal =
    !settings.security.masterPasswordEnabled || settings.security.allowPasswordReveal;

  useEffect(() => {
    setAccentDraft(settings.appearance.accentColorCustom);
  }, [settings.appearance.accentColorCustom]);

  useEffect(() => {
    if (requestedActiveSection) {
      setActiveSection(requestedActiveSection);
    }
  }, [requestedActiveSection, activeSectionRequestKey]);

  return (
    <section className="settings-view" hidden={hidden} aria-label={t("设置", "Settings")} aria-hidden={hidden}>
      <aside className="settings-sidebar app-sidebar" aria-label={t("设置分类", "Settings categories")}>
        <button className="settings-return" type="button" onClick={onReturnWorkspace}>
          <ArrowLeft className="ui-icon" aria-hidden="true" />
          <span>{t("返回工作区", "Back to workspace")}</span>
        </button>

        <nav className="settings-nav" aria-label={t("设置导航", "Settings navigation")}>
          {settingsSections.map((section) => {
            if (section.id === "remoteDesktop" && resolveDesktopPlatform() !== "windows") return null;
            const Icon = section.icon;
            return (
              <button
                className={`settings-nav-item ${activeSection === section.id ? "active" : ""}`}
                key={section.id}
                type="button"
                aria-current={activeSection === section.id ? "page" : undefined}
                onClick={() => setActiveSection(section.id)}
              >
                <Icon className="ui-icon" aria-hidden="true" />
                <span>
                  <strong>{section.label}</strong>
                  <small>{section.description}</small>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="settings-sidebar-foot">{t("设置会自动保存到本机。", "Changes are saved on this device.")}</div>
      </aside>

      <div className="settings-content">
        {activeSection === "basic" ? (
          <BasicSettingsSection
            appUpdate={appUpdate}
            fileTransferSettings={settings.fileTransfer}
            settings={settings.basic}
            onUpdate={onUpdateBasic}
            onUpdateFileTransfer={onUpdateFileTransfer}
          />
        ) : null}
        {activeSection === "appearance" ? (
          <AppearanceSettingsSection
            accentDraft={accentDraft}
            effectiveWindowMaterial={effectiveWindowMaterial}
            settings={settings.appearance}
            supportedWindowMaterials={supportedWindowMaterials}
            onAccentDraftChange={setAccentDraft}
            onReset={onReset}
            onUpdate={onUpdateAppearance}
          />
        ) : null}
        {activeSection === "localTerminal" ? (
          <LocalTerminalSettingsSection
            appearanceSettings={settings.appearance}
            basicSettings={settings.basic}
            commandSettings={settings.command}
            settings={settings.localTerminal}
            onUpdateAppearance={onUpdateAppearance}
            onUpdateBasic={onUpdateBasic}
            onUpdateCommand={onUpdateCommand}
            onUpdate={onUpdateLocalTerminal}
          />
        ) : null}
        {activeSection === "credentials" ? (
          <CredentialSettingsSection
            allowPasswordReveal={effectiveAllowPasswordReveal}
            credentials={credentials}
            error={credentialError || null}
            loading={credentialLoading}
            onDelete={onDeleteCredential}
            onSave={onSaveCredential}
          />
        ) : null}
        {activeSection === "security" ? (
          <SecuritySettingsSection
            busy={secretVaultBusy}
            error={secretVaultError}
            settings={settings.security}
            onDisableMasterPassword={onDisableMasterPassword}
            onEnableMasterPassword={onEnableMasterPassword}
            onUnlockSecuritySettings={onUnlockSecuritySettings}
            onUpdate={onUpdateSecurity}
          />
        ) : null}
        {activeSection === "mcp" ? <McpSettingsSection connections={connections} /> : null}
        {activeSection === "ai" ? <AiSettingsSection settings={settings.ai} onUpdate={onUpdateAi} /> : null}
        {activeSection === "sync" ? <WebDavSyncSettingsSection /> : null}
        {activeSection === "shortcuts" ? (
          <ShortcutSettingsSection
            settings={settings.shortcuts}
            onUpdate={onUpdateShortcuts}
          />
        ) : null}
        {activeSection === "remoteDesktop" && !hidden ? <RemoteDesktopSettings /> : null}
        {activeSection === "terminalTheme" ? (
          <TerminalThemeSettingsSection
            settings={settings.terminalTheme}
            onUpdate={onUpdateTerminalTheme}
          />
        ) : null}
      </div>
    </section>
  );
}

interface AiProviderDraft {
  id?: string;
  name: string;
  provider: AiProviderKind;
  api_format: AiApiFormat;
  endpoint: string;
  model: string;
  models: AiModelConfig[];
  api_key: string;
  api_key_touched: boolean;
}

interface AiModelEditorDraft {
  id: string;
  context_window: string;
  max_output_tokens: string;
  enabled: boolean;
}

const aiAccessModeOptions: Array<{ label: string; value: AiApiFormat }> = [
  { label: "Anthropic Messages（/v1/messages）", value: "anthropic" },
  { label: "Chat Completions（/chat/completions）", value: "openai_compatible" },
  { label: "Responses（/responses）", value: "responses" },
];

function AiSettingsSection({ settings, onUpdate }: {
  settings: AiSettings;
  onUpdate: (update: Partial<AiSettings>) => void;
}) {
  const desktopRuntime = hasTauriRuntime();
  const [configs, setConfigs] = useState<AiProviderConfig[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const selectedIdRef = useRef("");
  const [draft, setDraft] = useState<AiProviderDraft>(() => emptyAiProviderDraft());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [modelOptions, setModelOptions] = useState<AiProviderModelOption[]>([]);
  const [modelEditorOpen, setModelEditorOpen] = useState(false);
  const [modelEditorIndex, setModelEditorIndex] = useState<number | null>(null);
  const [modelEditorDraft, setModelEditorDraft] = useState<AiModelEditorDraft>(() => emptyAiModelEditorDraft());
  const [showApiKey, setShowApiKey] = useState(false);
  const [apiKeyRevealBusy, setApiKeyRevealBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AiProviderConfig | null>(null);
  const selectedConfig = configs.find((config) => config.id === selectedId) || null;
  const savedApiKeyCount = configs.filter((config) => config.api_key_saved).length;
  const apiKeyStatus = draft.api_key_touched
    ? draft.api_key.trim()
      ? t("将更新 API Key", "API key will be updated")
      : t("将清空 API Key", "API key will be removed")
    : selectedConfig?.api_key_saved
      ? draft.api_key
        ? t("已显示 API Key，未修改则保持原 Key", "Key visible. Leave unchanged to keep it.")
        : t("已保存 API Key", "API key saved")
      : t("未保存 API Key", "No API key saved");
  const formTitle = selectedConfig ? t("编辑配置", "Edit provider") : t("新增配置", "Add provider");
  const formDescription = selectedConfig
    ? `${formatAiAccessModeLabel(draft.api_format)} · ${draft.model || t("未设置模型", "No model selected")}`
    : t("配置名称用于在 AI 面板中切换；接入模式决定请求协议。", "The name identifies the provider in chat. The API format determines the protocol.");
  const modelSourceKey = [
    draft.api_format,
    draft.endpoint.trim(),
    draft.id || selectedConfig?.id || "",
    draft.api_key_touched ? draft.api_key.trim() : selectedConfig?.api_key_saved ? "__saved__" : "",
  ].join("|");
  const modelSourceKeyRef = useRef(modelSourceKey);
  const configuredModelIds = new Set(draft.models.map((model) => model.id));

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    if (modelSourceKeyRef.current === modelSourceKey) {
      return;
    }
    modelSourceKeyRef.current = modelSourceKey;
    setModelOptions([]);
    setModelsLoading(false);
  }, [modelSourceKey]);

  useEffect(() => {
    let disposed = false;
    async function load() {
      if (!desktopRuntime) {
        setConfigs([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      setTesting(false);
      setModelsLoading(false);
      setModelOptions([]);
      try {
        const next = await aiProviderConfigList();
        if (disposed) {
          return;
        }
        setConfigs(next);
        const nextSelected = selectedId && next.some((config) => config.id === selectedId)
          ? selectedId
          : next[0]?.id || "";
        setSelectedId(nextSelected);
        setDraft(nextSelected ? draftFromConfig(next.find((config) => config.id === nextSelected) || null) : emptyAiProviderDraft());
      } catch (nextError) {
        if (!disposed) {
          setError(formatSettingsError(nextError, t("AI 配置读取失败。", "Could not load AI settings.")));
        }
      } finally {
        if (!disposed) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktopRuntime]);

  function selectConfig(id: string) {
    setSelectedId(id);
    setDraft(draftFromConfig(configs.find((config) => config.id === id) || null));
    setShowApiKey(false);
    setApiKeyRevealBusy(false);
    setTesting(false);
    setModelsLoading(false);
    setModelOptions([]);
    setError(null);
    setMessage(null);
  }

  function newConfig() {
    setSelectedId("");
    setDraft(emptyAiProviderDraft());
    setShowApiKey(false);
    setApiKeyRevealBusy(false);
    setTesting(false);
    setModelsLoading(false);
    setModelOptions([]);
    setError(null);
    setMessage(null);
  }

  function resetDraft() {
    setDraft(draftFromConfig(selectedConfig));
    setShowApiKey(false);
    setApiKeyRevealBusy(false);
    setTesting(false);
    setModelsLoading(false);
    setModelOptions([]);
    setError(null);
    setMessage(null);
  }

  function openModelEditor(index: number | null, presetId = "") {
    const model = index === null ? null : draft.models[index];
    setModelEditorIndex(index);
    setModelEditorDraft(
      model
        ? {
            id: model.id,
            context_window: String(model.context_window),
            max_output_tokens: model.max_output_tokens ? String(model.max_output_tokens) : "",
            enabled: model.enabled,
          }
        : { ...emptyAiModelEditorDraft(), id: presetId },
    );
    setModelEditorOpen(true);
  }

  function commitModelEditor() {
    const id = modelEditorDraft.id.trim();
    const contextWindow = Number(modelEditorDraft.context_window.trim());
    const maxOutput = modelEditorDraft.max_output_tokens.trim()
      ? Number(modelEditorDraft.max_output_tokens.trim())
      : null;
    if (!id || !Number.isInteger(contextWindow) || contextWindow <= 0) {
      setError(t("模型 ID 和上下文窗口必须填写正整数。", "Enter a model ID and a positive context size."));
      return;
    }
    if (maxOutput !== null && (!Number.isInteger(maxOutput) || maxOutput <= 0)) {
      setError(t("最大输出 Token 必须是正整数。", "Maximum output tokens must be a positive integer."));
      return;
    }
    if (draft.models.some((model, index) => index !== modelEditorIndex && model.id === id)) {
      setError(t("模型 ID 已存在，请直接编辑已有模型。", "Model ID already exists. Edit that model instead."));
      return;
    }
    const nextModel: AiModelConfig = {
      id,
      context_window: contextWindow,
      max_output_tokens: maxOutput,
      enabled: modelEditorDraft.enabled,
    };
    setDraft((current) => {
      const models = [...current.models];
      if (modelEditorIndex === null) models.push(nextModel);
      else models[modelEditorIndex] = nextModel;
      return { ...current, models, model: current.model || id };
    });
    setModelEditorOpen(false);
    setError(null);
  }

  function removeModel(index: number) {
    setDraft((current) => {
      const models = current.models.filter((_, modelIndex) => modelIndex !== index);
      const model = current.model === current.models[index]?.id ? models[0]?.id || "" : current.model;
      return { ...current, models, model };
    });
  }

  function toggleModel(index: number, enabled: boolean) {
    setDraft((current) => ({
      ...current,
      models: current.models.map((model, modelIndex) =>
        modelIndex === index ? { ...model, enabled } : model,
      ),
    }));
  }

  async function reloadConfigs(selectId?: string) {
    const next = await aiProviderConfigList();
    setConfigs(next);
    const nextSelected = selectId || selectedId;
    if (nextSelected && next.some((config) => config.id === nextSelected)) {
      setSelectedId(nextSelected);
      setDraft(draftFromConfig(next.find((config) => config.id === nextSelected) || null));
    } else {
      setSelectedId(next[0]?.id || "");
      setDraft(draftFromConfig(next[0] || null));
    }
    setShowApiKey(false);
    setApiKeyRevealBusy(false);
    setTesting(false);
    setModelsLoading(false);
    setModelOptions([]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!desktopRuntime) {
      setError(t("桌面端才能保存 AI 配置。", "Save AI settings in the desktop app."));
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const input = buildAiProviderConfigInput(draft);
      const saved = await aiProviderConfigSave(input);
      await reloadConfigs(saved.id);
      setMessage(t("AI 配置已保存。", "AI settings saved."));
    } catch (nextError) {
      setError(formatSettingsError(nextError, t("AI 配置保存失败。", "Could not save AI settings.")));
    } finally {
      setSaving(false);
    }
  }

  async function testConfig() {
    if (!desktopRuntime) {
      setError(t("桌面端才能测试 AI 配置。", "Test AI settings in the desktop app."));
      return;
    }
    setTesting(true);
    setError(null);
    setMessage(null);
    try {
      const result = await aiProviderConfigTest(buildAiProviderConfigInput(draft));
      setMessage(result.message);
    } catch (nextError) {
      setError(formatSettingsError(nextError, t("AI 配置测试失败。", "AI test failed.")));
    } finally {
      setTesting(false);
    }
  }

  async function fetchModels() {
    if (!desktopRuntime) {
      setError(t("桌面端才能获取模型列表。", "Fetch models in the desktop app."));
      return;
    }
    setModelsLoading(true);
    setError(null);
    setMessage(null);
    const requestSourceKey = modelSourceKeyRef.current;
    try {
      const models = await aiProviderModelsList(buildAiProviderConfigInput(draft));
      if (modelSourceKeyRef.current !== requestSourceKey) {
        return;
      }
      setModelOptions(models);
      setMessage(t("已获取 {0} 个模型，可直接选择，也可以继续手填。", "Found {0} models. Pick one or enter an ID manually.", models.length.toString()));
    } catch (nextError) {
      if (modelSourceKeyRef.current !== requestSourceKey) {
        return;
      }
      setError(formatSettingsError(nextError, t("模型列表获取失败。", "Could not fetch models.")));
      setModelOptions([]);
    } finally {
      if (modelSourceKeyRef.current === requestSourceKey) {
        setModelsLoading(false);
      }
    }
  }

  async function confirmDeleteConfig() {
    if (!deleteTarget) {
      return;
    }
    try {
      await aiProviderConfigDelete(deleteTarget.id);
      setDeleteTarget(null);
      await reloadConfigs();
      setMessage(t("AI 配置已删除。", "Provider deleted."));
    } catch (nextError) {
      setError(formatSettingsError(nextError, t("AI 配置删除失败。", "Could not delete provider.")));
    }
  }

  async function toggleApiKeyVisibility() {
    if (showApiKey) {
      setShowApiKey(false);
      return;
    }
    if (draft.api_key_touched || draft.api_key || !selectedConfig?.api_key_saved) {
      setShowApiKey(true);
      return;
    }
    if (!desktopRuntime) {
      setError(t("桌面端才能查看已保存的 API Key。", "View saved keys in the desktop app."));
      return;
    }
    const configId = draft.id || selectedConfig.id;
    setApiKeyRevealBusy(true);
    setError(null);
    setMessage(null);
    try {
      const revealed = await aiProviderConfigRevealApiKey(configId);
      if (selectedIdRef.current !== configId) {
        return;
      }
      setDraft((current) =>
        current.id === configId
          ? {
              ...current,
              api_key: revealed.api_key,
              api_key_touched: false,
            }
          : current,
      );
      setShowApiKey(true);
    } catch (nextError) {
      setError(formatSettingsError(nextError, t("API Key 读取失败。", "Could not read API key.")));
    } finally {
      setApiKeyRevealBusy(false);
    }
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head">
        <h1>{t("模型设置", "Model settings")}</h1>
        <p>{t("管理自定义模型供应商，配置后可在聊天时选择使用。", "Configure model providers to use in chat.")}</p>
      </header>

      <SettingsRow icon={Bot} title={t("运行中发送", "Send during generation")}>
        <SegmentedControl<AiSettings["runningSendBehavior"]>
          options={[
            { value: "queue", label: t("加入队列", "Queue"), icon: ListPlus },
            { value: "immediate", label: t("立即插入", "Send now"), icon: Zap },
          ]}
          value={settings.runningSendBehavior}
          onChange={(runningSendBehavior) => onUpdate({ runningSendBehavior })}
        />
      </SettingsRow>

      <div className="ai-settings-layout">
        <section className="settings-panel ai-settings-list-panel" aria-label={t("AI 配置列表", "AI providers")}>
          <header className="ai-settings-list-head">
            <span>
                <strong>{t("供应商", "Provider")}</strong>
              <small>{aiConfigSummary(configs.length, savedApiKeyCount)}</small>
            </span>
            <button
              className="repository-icon-button"
              type="button"
              aria-label={t("新增 AI 配置", "Add AI provider")}
              disabled={loading || saving || testing || modelsLoading}
              onClick={newConfig}
            >
              <Plus className="ui-icon" aria-hidden="true" />
            </button>
          </header>

          <div className="ai-settings-list-body">
            {loading ? <p className="settings-note">{t("加载 AI 配置中...", "Loading providers…")}</p> : null}
            {configs.length === 0 && !loading ? (
              <div className="ai-settings-empty-state">
                <Bot className="ui-icon" aria-hidden="true" />
                <strong>{t("还没有保存 AI 配置", "No providers saved")}</strong>
                <small>{t("先添加配置名称、接入模式、API 地址和模型，AI 面板就可以直接切换使用。", "Add a name, API format, endpoint and model to switch providers in chat.")}</small>
                <div>
                  <button type="button" onClick={newConfig}>{t("新增配置", "Add provider")}</button>
                </div>
              </div>
            ) : null}
            {configs.map((config) => (
              <button
                className={`ai-settings-list-item ${selectedConfig?.id === config.id ? "active" : ""}`}
                key={config.id}
                type="button"
                title={config.endpoint}
                onClick={() => selectConfig(config.id)}
              >
                <span className="ai-settings-list-icon">
                  <Bot className="ui-icon" aria-hidden="true" />
                </span>
                <span className="ai-settings-list-copy">
                  <strong>{config.name}</strong>
                  <small>{aiConfigMetaSummary(config)}</small>
                </span>
                <span
                  className={`ai-settings-list-kind ${
                    config.api_key_saved ? "saved" : "missing"
                  }`}
                >
                  {config.api_key_saved ? t("已存 Key", "Key saved") : t("未存 Key", "No key")}
                </span>
              </button>
            ))}
          </div>
        </section>

        <form
          className="settings-panel ai-settings-form-panel ai-provider-form"
          onSubmit={(event) => void submit(event)}
        >
          <header className="ai-settings-form-head">
            <span className="ai-settings-form-icon">
              <Bot className="ui-icon" aria-hidden="true" />
            </span>
            <span>
              <strong>{formTitle}</strong>
              <small>{formDescription}</small>
            </span>
          </header>

          <div className="ai-settings-form-body">
            <SettingsRow
              className="ai-provider-row-field"
              icon={Bot}
              title={t("配置名称", "Provider name")}
              description={t("用于在列表和 AI 面板中识别这条配置。", "Identifies the provider here and in chat.")}
            >
              <input
                value={draft.name}
                placeholder={t("例如 MiniMax · MiniMax-M3", "e.g. MiniMax · MiniMax-M3")}
                onChange={(event) => {
                  const value = event.target?.value;
                  if (value !== undefined) {
                    setDraft((current) => ({ ...current, name: value }));
                  }
                }}
              />
            </SettingsRow>
            <SettingsRow
              className="ai-provider-row-field"
              icon={Server}
              title="Base URL"
              description={t("可填写官方 API、代理或企业网关地址。", "Enter an official API, proxy or gateway URL.")}
            >
              <input
                value={draft.endpoint}
                placeholder={
                  draft.api_format === "anthropic"
                    ? "https://api.example.com/anthropic"
                    : "https://api.openai.com/v1"
                }
                spellCheck={false}
                onChange={(event) => {
                  const value = event.target?.value;
                  if (value !== undefined) {
                    setDraft((current) => ({ ...current, endpoint: value }));
                  }
                }}
              />
            </SettingsRow>
            <SettingsRow
              className="ai-provider-row-field"
              icon={Layers}
              title={t("API 格式", "API format")}
              description={t("选择供应商实际使用的请求协议。", "Choose the protocol your provider accepts.")}
            >
              <AppSelect
                ariaLabel={t("AI 配置接入模式", "AI API format")}
                className="ai-settings-inline-select"
                options={aiAccessModeOptions}
                value={draft.api_format}
                onChange={(api_format) =>
                  setDraft((value) => ({
                    ...value,
                    api_format,
                    provider: providerFromAiApiFormat(api_format),
                  }))
                }
              />
            </SettingsRow>
            <SettingsRow
              className="ai-provider-row-field"
              icon={KeyRound}
              title="API Key"
              description={apiKeyStatus}
            >
              <div className="ai-api-key-field">
                <input
                  value={draft.api_key}
                  type={showApiKey ? "text" : "password"}
                  placeholder={selectedConfig?.api_key_saved ? t("留空保留已保存 key", "Leave blank to keep saved key") : t("粘贴 API Key", "Paste API key")}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => {
                    const value = event.target?.value;
                    if (value !== undefined) {
                      setDraft((current) => ({
                        ...current,
                        api_key: value,
                        api_key_touched: true,
                      }));
                    }
                  }}
                />
                <button
                  type="button"
                  aria-label={showApiKey ? t("隐藏 API Key", "Hide API key") : t("显示 API Key", "Show API key")}
                  disabled={apiKeyRevealBusy || loading || saving}
                  onClick={() => void toggleApiKeyVisibility()}
                >
                  {apiKeyRevealBusy ? (
                    <Loader2 className="ui-icon spin" aria-hidden="true" />
                  ) : showApiKey ? (
                    <EyeOff className="ui-icon" aria-hidden="true" />
                  ) : (
                    <Eye className="ui-icon" aria-hidden="true" />
                  )}
                </button>
              </div>
            </SettingsRow>
            <SettingsRow
              className="ai-provider-row-field ai-model-row-field"
              icon={Boxes}
              title={t("模型列表", "Models")}
              description={t("一个供应商可以配置多个模型；模型参数单独编辑。", "Each provider can have multiple models with individual settings.")}
            >
              <div className="ai-model-field ai-zcode-model-field">
                <div className="ai-model-list-head">
                  <span>{draft.models.length.toString()} {t("个已配置模型", " configured models")}</span>
                  <div className="ai-model-list-actions">
                    <button className="settings-action-button" type="button" disabled={loading || saving || testing || modelsLoading || !desktopRuntime} onClick={() => openModelEditor(null)}>
                      <Plus className="ui-icon" aria-hidden="true" />
                      <span>{t("添加模型", "Add model")}</span>
                    </button>
                    <button className="settings-action-button" type="button" disabled={loading || saving || testing || modelsLoading || !desktopRuntime} onClick={() => void fetchModels()}>
                      {modelsLoading ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <RefreshCw className="ui-icon" aria-hidden="true" />}
                      <span>{modelsLoading ? t("获取中", "Fetching") : t("获取模型", "Fetch models")}</span>
                    </button>
                  </div>
                </div>
                <div className="ai-configured-model-list">
                  {draft.models.length === 0 ? (
                    <div className="ai-model-empty">{t("当前没有配置模型，添加模型后可在聊天中使用。", "Add a model to use it in chat.")}</div>
                  ) : (
                    draft.models.map((model, index) => (
                      <div className={`ai-configured-model-row ${model.enabled ? "" : "is-disabled"}`} key={`${model.id}-${index.toString()}`}>
                        <span className="ai-configured-model-main">
                          <strong>{model.id}</strong>
                          <span>
                            <small>{formatTokenCount(model.context_window)} {t("上下文", "Context")}</small>
                            {model.max_output_tokens ? <small>{formatTokenCount(model.max_output_tokens)} {t("输出", "Output")}</small> : null}
                            {draft.model === model.id ? <small className="ai-model-default-badge">{t("默认", "Default")}</small> : null}
                          </span>
                        </span>
                        <span className="ai-configured-model-actions">
                          <button type="button" className="repository-icon-button" aria-label={t("设为默认模型 {0}", "Make {0} the default", model.id)} title={t("设为默认模型", "Set as default")} onClick={() => setDraft((current) => ({ ...current, model: model.id }))}>
                            <Check className={`ui-icon ${draft.model === model.id ? "is-active" : ""}`} aria-hidden="true" />
                          </button>
                          <button type="button" className="repository-icon-button" aria-label={t("编辑模型 {0}", "Edit {0}", model.id)} title={t("编辑模型", "Edit model")} onClick={() => openModelEditor(index)}>
                            <Pencil className="ui-icon" aria-hidden="true" />
                          </button>
                          <button type="button" className="repository-icon-button danger" aria-label={t("删除模型 {0}", "Delete {0}", model.id)} title={t("删除模型", "Delete model")} onClick={() => removeModel(index)}>
                            <Trash2 className="ui-icon" aria-hidden="true" />
                          </button>
                          <SettingsToggle checked={model.enabled} label={t("启用模型 {0}", "Enable {0}", model.id)} onChange={(enabled) => toggleModel(index, enabled)} />
                        </span>
                      </div>
                    ))
                  )}
                </div>
                {modelOptions.length > 0 ? (
                  <div className="ai-fetched-model-list" aria-label={t("接口返回的模型", "Models from API")}>
                    <div className="ai-model-list-subhead">{t("接口返回的全部模型", "All models from API")}</div>
                    {modelOptions.map((option) => (
                      <button key={option.id} type="button" className="ai-fetched-model-option" disabled={configuredModelIds.has(option.id)} onClick={() => openModelEditor(null, option.id)}>
                        <span><strong>{option.display_name?.trim() || option.id}</strong>{option.subtitle ? <small>{option.subtitle}</small> : null}</span>
                        <span>{configuredModelIds.has(option.id) ? t("已添加", "Added") : t("添加", "Add")}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </SettingsRow>
          </div>

          {!desktopRuntime ? (
            <p className="settings-note">{t("浏览器预览不能保存 AI 配置，请在桌面端操作。", "Save AI settings in the desktop app.")}</p>
          ) : null}
          {error ? <p className="ai-provider-feedback is-error" role="alert">{error}</p> : null}
          {message ? <p className="ai-provider-feedback is-success" role="status">{message}</p> : null}

          <footer className="ai-provider-form-actions">
            <div>
              {selectedConfig ? (
                <button
                  className="danger-button ai-provider-danger-button"
                  disabled={saving || testing || modelsLoading}
                  type="button"
                  onClick={() => setDeleteTarget(selectedConfig)}
                >
                  <Trash2 className="ui-icon" aria-hidden="true" />
                  {t("删除", "Delete")}
                </button>
              ) : null}
            </div>
            <div>
              <button
                disabled={saving || loading || testing || modelsLoading}
                type="button"
                onClick={resetDraft}
              >
                {selectedConfig ? t("重置", "Reset") : t("清空", "Clear")}
              </button>
              <button
                disabled={saving || loading || testing || modelsLoading || !desktopRuntime}
                type="button"
                onClick={() => void testConfig()}
              >
                {testing ? (
                  <Loader2 className="ui-icon spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="ui-icon" aria-hidden="true" />
                )}
                <span>{testing ? t("测试中", "Testing") : t("测试配置", "Test")}</span>
              </button>
              <button
                className="primary-button"
                type="submit"
                disabled={saving || loading || testing || modelsLoading || !desktopRuntime}
              >
                <Save className="ui-icon" aria-hidden="true" />
                <span>{saving ? t("保存中", "Saving") : t("保存配置", "Save settings")}</span>
              </button>
            </div>
          </footer>
        </form>
      </div>

      {modelEditorOpen ? (
        <Dialog.Root open={modelEditorOpen} onOpenChange={setModelEditorOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="dialog-backdrop ai-model-editor-backdrop" />
            <Dialog.Content className="ai-model-editor">
              <header>
                <div>
                  <Dialog.Title>{modelEditorIndex === null ? t("添加模型", "Add model") : t("编辑模型配置", "Edit model")}</Dialog.Title>
                  <Dialog.Description>{t("设置模型的上下文容量和输出上限。", "Set the context size and output limit.")}</Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button type="button" className="repository-icon-button" aria-label={t("关闭", "Close")}>
                    <X className="ui-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </header>
              <label>
                <span>{t("模型 ID", "Model ID")}</span>
                <input value={modelEditorDraft.id} spellCheck={false} autoFocus onChange={(event) => setModelEditorDraft((current) => ({ ...current, id: event.target.value }))} />
              </label>
              <label>
                <span>{t("上下文窗口", "Context window")}</span>
                <input inputMode="numeric" value={modelEditorDraft.context_window} onChange={(event) => setModelEditorDraft((current) => ({ ...current, context_window: event.target.value }))} />
              </label>
              <label>
                <span>{t("最大输出 Token", "Max output tokens")}</span>
                <input inputMode="numeric" placeholder={t("可选", "Optional")} value={modelEditorDraft.max_output_tokens} onChange={(event) => setModelEditorDraft((current) => ({ ...current, max_output_tokens: event.target.value }))} />
              </label>
              <footer>
                <button type="button" onClick={() => setModelEditorOpen(false)}>{t("取消", "Cancel")}</button>
                <button type="button" className="primary-button" onClick={commitModelEditor}>{t("保存", "Save")}</button>
              </footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("删除 AI 配置", "Delete AI provider")}
        description={t("确认删除“{0}”吗？API Key 也会从 vault 删除。", "Delete “{0}” and its API key from the vault?", deleteTarget?.name || t("该配置", "this provider"))}
        confirmLabel={t("删除", "Delete")}
        onConfirm={confirmDeleteConfig}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
      />
    </section>
  );
}

type McpClientConfigTab = "stdio" | "remote-http" | "legacy-sse";

function isSshConnection(connection: ConnectionProfile) {
  return (connection.protocol || "ssh") === "ssh";
}

function McpSettingsSection({ connections }: { connections: ConnectionProfile[] }) {
  const [settings, setSettings] = useState<McpSettings>(defaultMcpSettings);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeConfigTab, setActiveConfigTab] = useState<McpClientConfigTab>("stdio");
  const [copied, setCopied] = useState(false);
  const [remoteConfigCopied, setRemoteConfigCopied] = useState(false);
  const [legacySseConfigCopied, setLegacySseConfigCopied] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [remoteActionBusy, setRemoteActionBusy] = useState<string | null>(null);
  const [remoteLog, setRemoteLog] = useState<McpRemoteLogOutput | null>(null);
  const [remoteHostDraft, setRemoteHostDraft] = useState(defaultMcpSettings.remote_host);
  const [remotePortDraft, setRemotePortDraft] = useState(defaultMcpSettings.remote_port.toString());
  const [remoteTokenDraft, setRemoteTokenDraft] = useState("");
  const [localNetworkInfo, setLocalNetworkInfo] = useState<McpLocalNetworkInfo | null>(null);
  const desktopRuntime = hasTauriRuntime();
  const [executablePath, setExecutablePath] = useState("mxterm-mcp.exe");
  const [connectionExposureQuery, setConnectionExposureQuery] = useState("");
  const connectionExposureSearchQuery = connectionExposureQuery.trim();
  const connectionExposureSearchActive = connectionExposureSearchQuery.length > 0;
  const sshConnections = useMemo(
    () => connections.filter(isSshConnection),
    [connections],
  );
  const connectionIds = useMemo(
    () => sshConnections.map((connection) => connection.id),
    [sshConnections],
  );
  const filteredConnections = useMemo(() => {
    const query = connectionExposureSearchQuery.toLowerCase();
    if (!query) {
      return sshConnections;
    }
    return sshConnections.filter((connection) =>
      [
        connection.name,
        connection.group,
        connection.host,
        connection.username,
        connection.port.toString(),
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(query)),
    );
  }, [connectionExposureSearchQuery, sshConnections]);
  const filteredConnectionIds = useMemo(
    () => filteredConnections.map((connection) => connection.id),
    [filteredConnections],
  );
  const exposedConnectionIds = useMemo(
    () =>
      settings.connection_exposure_mode === "all"
        ? connectionIds
        : connectionIds.filter((id) => settings.exposed_connection_ids.includes(id)),
    [connectionIds, settings.connection_exposure_mode, settings.exposed_connection_ids],
  );
  const exposedConnectionIdSet = useMemo(
    () => new Set(exposedConnectionIds),
    [exposedConnectionIds],
  );
  const connectionExposureDisabled =
    loading || saving || !desktopRuntime || !settings.enabled || !settings.expose_connections;
  const connectionExposureBatchDisabled =
    connectionExposureDisabled || filteredConnectionIds.length === 0;
  const remoteStatus = settings.remote_status;
  const suggestedRemoteHost = localNetworkInfo?.primary_ip || null;
  const remoteDisplayHost =
    settings.remote_host === "0.0.0.0"
      ? suggestedRemoteHost || t("<本机局域网 IP>", "<local IP>")
      : settings.remote_host;
  const remoteMcpUrl = `http://${remoteDisplayHost}:${settings.remote_port.toString()}/mcp`;
  const remoteSseUrl = `http://${remoteDisplayHost}:${settings.remote_port.toString()}/sse`;
  const remoteToken = settings.remote_token || settings.generated_remote_token || null;
  const remoteTokenForSnippet = remoteToken || t("<你的 token>", "<your token>");
  const configSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            mxterm: {
              command: executablePath,
              args: [],
            },
          },
        },
        null,
        2,
      ),
    [executablePath],
  );
  const remoteConfigSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            mxterm: {
              type: "streamable-http",
              url: remoteMcpUrl,
              headers: {
                Authorization: `Bearer ${remoteTokenForSnippet}`,
              },
            },
          },
        },
        null,
        2,
      ),
    [remoteMcpUrl, remoteTokenForSnippet],
  );
  const legacySseConfigSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            mxterm: {
              type: "sse",
              url: remoteSseUrl,
              headers: {
                Authorization: `Bearer ${remoteTokenForSnippet}`,
              },
            },
          },
        },
        null,
        2,
      ),
    [remoteSseUrl, remoteTokenForSnippet],
  );
  const configTabs = [
    {
      id: "stdio" as const,
      label: "stdio client",
      title: t("stdio client 配置", "stdio client settings"),
      description: t("发布包中 sidecar 会随 MXterm 一起提供；开发期可替换为本地绝对路径。", "The desktop app includes the sidecar. During development, use a local absolute path."),
      snippet: configSnippet,
      copied,
      setCopied,
    },
    {
      id: "remote-http" as const,
      label: t("远程 HTTP client", "Remote HTTP client"),
      title: t("远程 HTTP client 配置", "Remote HTTP settings"),
      description:
        settings.remote_host === "0.0.0.0" && suggestedRemoteHost
          ? t("主入口使用 Streamable HTTP；已自动填入当前本机 IP。", "Streamable HTTP uses the local IP shown here.")
          : t("主入口使用 Streamable HTTP；监听 0.0.0.0 时会优先填入本机 IP。", "Streamable HTTP uses the local IP when listening on all interfaces."),
      snippet: remoteConfigSnippet,
      copied: remoteConfigCopied,
      setCopied: setRemoteConfigCopied,
    },
    {
      id: "legacy-sse" as const,
      label: t("旧版 SSE 兼容", "Legacy SSE"),
      title: t("旧版 SSE 兼容配置", "Legacy SSE settings"),
      description: t("少数旧客户端仍使用 `/sse` 和 `/messages` 双端点。", "Older clients may need both /sse and /messages."),
      snippet: legacySseConfigSnippet,
      copied: legacySseConfigCopied,
      setCopied: setLegacySseConfigCopied,
    },
  ];
  const activeConfig = configTabs.find((tab) => tab.id === activeConfigTab) ?? configTabs[0];

  useEffect(() => {
    setRemoteHostDraft(settings.remote_host);
    setRemotePortDraft(settings.remote_port.toString());
    setRemoteTokenDraft(remoteToken || "");
  }, [remoteToken, settings.remote_host, settings.remote_port]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!desktopRuntime) {
        setSettings(defaultMcpSettings);
        setLoading(false);
        return;
      }
      try {
        setLoading(true);
        const [next, nextRemoteLog] = await Promise.all([
          mcpSettingsGet(),
          mcpRemoteLogRead().catch(() => null),
        ]);
        const nextExecutablePath = await mcpExecutablePath().catch(() => executablePath);
        const nextLocalNetworkInfo = await mcpLocalNetworkInfo().catch(() => null);
        if (!cancelled) {
          setSettings(next);
          setRemoteLog(nextRemoteLog);
          setExecutablePath(nextExecutablePath);
          setLocalNetworkInfo(nextLocalNetworkInfo);
          setError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setError(error instanceof Error ? error.message : t("MCP 设置读取失败。", "Could not load MCP settings."));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [desktopRuntime]);

  async function saveUpdate(update: Partial<McpSettings>) {
    if (!desktopRuntime) {
      setError(t("需要在 MXterm 桌面端保存 MCP 设置。", "Save MCP settings in the desktop app."));
      return;
    }
    const previous = settings;
    const next = { ...settings, ...update };
    setSettings(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await mcpSettingsSave(next);
      setSettings(saved);
    } catch (error) {
      setSettings(previous);
      setError(error instanceof Error ? error.message : t("MCP 设置保存失败。", "Could not save MCP settings."));
    } finally {
      setSaving(false);
    }
  }

  function setAllConnectionExposure(exposed: boolean) {
    if (!connectionExposureSearchActive) {
      void saveUpdate(
        exposed
          ? {
              connection_exposure_mode: "all",
              exposed_connection_ids: [],
            }
          : {
              connection_exposure_mode: "custom",
              exposed_connection_ids: [],
            },
      );
      return;
    }

    const nextIds = new Set(exposedConnectionIds);
    for (const connectionId of filteredConnectionIds) {
      if (exposed) {
        nextIds.add(connectionId);
      } else {
        nextIds.delete(connectionId);
      }
    }
    void saveUpdate({
      connection_exposure_mode: "custom",
      exposed_connection_ids: connectionIds.filter((id) => nextIds.has(id)),
    });
  }

  function setConnectionExposure(connectionId: string, exposed: boolean) {
    const nextIds = new Set(exposedConnectionIds);
    if (exposed) {
      nextIds.add(connectionId);
    } else {
      nextIds.delete(connectionId);
    }
    void saveUpdate({
      connection_exposure_mode: "custom",
      exposed_connection_ids: connectionIds.filter((id) => nextIds.has(id)),
    });
  }

  async function copyText(text: string, onCopied: (copied: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      onCopied(true);
      window.setTimeout(() => onCopied(false), 1600);
    } catch {
      setError(t("无法写入剪贴板，可手动复制下方配置。", "Clipboard unavailable. Copy the settings below manually."));
    }
  }

  async function saveRemoteEndpoint() {
    const remote_host = remoteHostDraft.trim();
    const remote_port = Number(remotePortDraft);
    if (!remote_host) {
      setError(t("请输入远程 MCP 监听地址。", "Enter a listen address."));
      return;
    }
    if (!Number.isInteger(remote_port) || remote_port < 1 || remote_port > 65535) {
      setError(t("远程 MCP 端口必须在 1 到 65535 之间。", "Enter a port from 1 to 65535."));
      return;
    }
    if (remote_host === settings.remote_host && remote_port === settings.remote_port) {
      return;
    }
    await saveUpdate({ remote_host, remote_port });
  }

  async function saveRemoteToken() {
    const remote_token = remoteTokenDraft.trim();
    if (!remote_token) {
      if (settings.remote_token_saved) {
        setRemoteTokenDraft(remoteToken || "");
      } else {
        setError(t("请输入远程 MCP token。", "Enter a remote MCP token."));
      }
      return;
    }
    if (remote_token === remoteToken) {
      return;
    }
    await saveUpdate({ remote_token });
  }

  async function refreshRemoteStatus() {
    if (!desktopRuntime) {
      return;
    }
    setRemoteActionBusy("status");
    setError(null);
    try {
      const status = await mcpRemoteServiceStatus();
      setSettings((current) => ({
        ...current,
        remote_status: status,
        remote_token_saved: status.token_saved,
        remote_token_preview: status.token_preview,
      }));
    } catch (error) {
      setError(error instanceof Error ? error.message : t("远程 MCP 服务状态读取失败。", "Could not read MCP service status."));
    } finally {
      setRemoteActionBusy(null);
    }
  }

  async function restartRemoteService() {
    if (!desktopRuntime) {
      return;
    }
    setRemoteActionBusy("restart");
    setError(null);
    try {
      const status = await mcpRemoteServiceRestart();
      setSettings((current) => ({
        ...current,
        remote_status: status,
        remote_token_saved: status.token_saved,
        remote_token_preview: status.token_preview,
      }));
    } catch (error) {
      setError(error instanceof Error ? error.message : t("远程 MCP 服务重启失败。", "Could not restart MCP service."));
    } finally {
      setRemoteActionBusy(null);
    }
  }

  async function refreshRemoteLog() {
    if (!desktopRuntime) {
      return;
    }
    setRemoteActionBusy("log");
    try {
      setRemoteLog(await mcpRemoteLogRead());
    } catch (error) {
      setError(error instanceof Error ? error.message : t("远程 MCP 日志读取失败。", "Could not read MCP logs."));
    } finally {
      setRemoteActionBusy(null);
    }
  }

  async function clearRemoteLog() {
    if (!desktopRuntime) {
      return;
    }
    setRemoteActionBusy("clear-log");
    try {
      setRemoteLog(await mcpRemoteLogClear());
    } catch (error) {
      setError(error instanceof Error ? error.message : t("远程 MCP 日志清空失败。", "Could not clear MCP logs."));
    } finally {
      setRemoteActionBusy(null);
    }
  }

  async function rotateRemoteToken() {
    if (!desktopRuntime) {
      return;
    }
    setRemoteActionBusy("token");
    setError(null);
    try {
      const next = await mcpRemoteTokenRotate();
      setSettings(next);
      setTokenCopied(false);
    } catch (error) {
      setError(error instanceof Error ? error.message : t("远程 MCP token 重置失败。", "Could not reset token."));
    } finally {
      setRemoteActionBusy(null);
    }
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head">
        <h1>MCP</h1>
        <p>{t("把 MXterm 保存的连接提供给本机 AI Agent；SSH 操作必须单独开启。", "Share saved connections with local AI agents. Enable SSH actions separately.")}</p>
      </header>

      <div className="settings-panel mcp-settings-panel">
        <SettingsRow
          icon={Waypoints}
          title={t("启用 MXterm MCP", "Enable MXterm MCP")}
          description={t("默认关闭。关闭时 sidecar 只返回禁用状态，不暴露连接信息。", "Off by default. When disabled, the sidecar only reports its disabled status.")}
        >
          <SettingsToggle
            checked={settings.enabled}
            disabled={loading || saving || !desktopRuntime}
            label={t("启用 MXterm MCP", "Enable MXterm MCP")}
            onChange={(enabled) => void saveUpdate({ enabled })}
          />
        </SettingsRow>

        <SettingsRow
          icon={Server}
          title={t("暴露连接信息", "Share connection details")}
          description={t("只返回脱敏后的连接元数据，不返回密码、私钥口令或 vault 明文。", "Only sanitized metadata is shared. Passwords, passphrases and vault contents stay private.")}
        >
          <SettingsToggle
            checked={settings.expose_connections}
            disabled={loading || saving || !desktopRuntime || !settings.enabled}
            label={t("暴露连接信息", "Share connection details")}
            onChange={(expose_connections) => void saveUpdate({ expose_connections })}
          />
        </SettingsRow>

        <SettingsRow
          icon={Terminal}
          title={t("启用 SSH 操作", "Enable SSH actions")}
          description={t("允许 Agent 通过已保存 connection_id 测试连接、执行命令和传输文件。", "Allow agents to test saved connections, run commands and transfer files using connection_id.")}
        >
          <SettingsToggle
            checked={settings.ssh_operations_enabled}
            disabled={loading || saving || !desktopRuntime || !settings.enabled}
            label={t("启用 SSH 操作", "Enable SSH actions")}
            onChange={(ssh_operations_enabled) => void saveUpdate({ ssh_operations_enabled })}
          />
        </SettingsRow>

        <SettingsRow
          icon={ShieldCheck}
          title={t("允许危险命令确认", "Allow confirmation of dangerous commands")}
          description={t("关闭时直接拒绝危险命令；开启后仍需要 MCP 工具参数显式确认。", "Off rejects dangerous commands. On still requires explicit confirmation in MCP tool arguments.")}
        >
          <SettingsToggle
            checked={settings.allow_dangerous_commands}
            disabled={
              loading ||
              saving ||
              !desktopRuntime ||
              !settings.enabled ||
              !settings.ssh_operations_enabled
            }
            label={t("允许危险命令确认", "Allow confirmation of dangerous commands")}
            onChange={(allow_dangerous_commands) =>
              void saveUpdate({ allow_dangerous_commands })
            }
          />
        </SettingsRow>

        <SettingsRow
          icon={Globe2}
          title={t("远程 MCP 服务", "Remote MCP service")}
          description={t("开启后监听局域网地址，供其它机器上的 Agent 通过 HTTP/SSE 调用。", "Listen on the LAN so agents on other devices can connect over HTTP or SSE.")}
        >
          <SettingsToggle
            checked={settings.remote_enabled}
            disabled={loading || saving || !desktopRuntime || !settings.enabled}
            label={t("远程 MCP 服务", "Remote MCP service")}
            onChange={(remote_enabled) => void saveUpdate({ remote_enabled })}
          />
        </SettingsRow>

        <div className="mcp-remote-service-block">
          <div className="mcp-remote-fields">
            <label className="mcp-remote-field">
              <span>{t("监听地址", "Listen address")}</span>
              <input
                className="settings-input"
                value={remoteHostDraft}
                disabled={loading || saving || !desktopRuntime}
                onBlur={() => void saveRemoteEndpoint()}
                onChange={(event) => setRemoteHostDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </label>
            <label className="mcp-remote-field">
              <span>{t("端口", "Port")}</span>
              <input
                className="settings-input"
                type="number"
                min={1}
                max={65535}
                value={remotePortDraft}
                disabled={loading || saving || !desktopRuntime}
                onBlur={() => void saveRemoteEndpoint()}
                onChange={(event) => setRemotePortDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </label>
          </div>

          {settings.remote_host === "0.0.0.0" ? (
            <p className="settings-note">
              {suggestedRemoteHost
                ? t("客户端配置已使用本机 IP {0}；监听地址仍保持 0.0.0.0 以允许局域网访问。", "Client settings use {0}. The service still listens on all interfaces for LAN access.", suggestedRemoteHost)
                : t("暂未检测到可用于局域网访问的本机 IP，客户端配置中仍会显示占位符。", "No LAN address detected. Client settings show a placeholder.")}
            </p>
          ) : null}

          <div className="mcp-remote-actions">
            <span
              className={`mcp-remote-status ${
                remoteStatus?.running ? "is-running" : settings.remote_enabled ? "is-warn" : ""
              }`}
              title={remoteStatus?.pid ? `PID ${remoteStatus.pid.toString()}` : undefined}
            >
              {remoteStatus?.running
                ? remoteStatus.pid
                  ? t("服务运行中 · {0}", "Running · {0}", remoteStatus.pid.toString())
                  : t("服务运行中", "Running")
                : settings.remote_enabled
                ? t("服务未运行", "Not running")
                : t("服务已关闭", "Disabled")}
            </span>
            <button
              className="settings-action-button"
              type="button"
              disabled={!desktopRuntime || remoteActionBusy === "status"}
              onClick={() => void refreshRemoteStatus()}
            >
              {remoteActionBusy === "status" ? (
                <Loader2 className="ui-icon spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="ui-icon" aria-hidden="true" />
              )}
              <span>{t("刷新状态", "Refresh status")}</span>
            </button>
            <button
              className="settings-action-button"
              type="button"
              disabled={
                !desktopRuntime ||
                !settings.remote_enabled ||
                !settings.remote_token_saved ||
                remoteActionBusy === "restart"
              }
              onClick={() => void restartRemoteService()}
            >
              {remoteActionBusy === "restart" ? (
                <Loader2 className="ui-icon spin" aria-hidden="true" />
              ) : (
                <Power className="ui-icon" aria-hidden="true" />
              )}
              <span>{t("重启服务", "Restart service")}</span>
            </button>
          </div>

          <div className="mcp-remote-runtime-meta">
            <span>{t("健康状态：", "Health: ")}{remoteStatus?.healthy ? t("正常", "Healthy") : settings.remote_enabled ? t("检查中或异常", "Checking or unhealthy") : t("未启用", "Disabled")}</span>
            <span>{t("自动重启：", "Automatic restarts: ")}{(remoteStatus?.restart_count || 0).toString()} {t("次", " times")}</span>
            {remoteStatus?.started_at ? <span>{t("启动：", "Started: ")}{remoteStatus.started_at}</span> : null}
            {remoteStatus?.error ? <span className="is-error">{t("最近错误：", "Last error: ")}{remoteStatus.error}</span> : null}
          </div>

          <section className="mcp-remote-log" aria-label={t("远程 MCP 服务日志", "Remote MCP logs")}>
            <header>
              <div>
                <strong>{t("服务日志", "Service logs")}</strong>
                <small>{remoteLog?.truncated ? t("显示最近 128 KB", "Latest 128 KB") : remoteLog?.path || remoteStatus?.log_path || t("尚未读取", "Not loaded")}</small>
              </div>
              <div>
                <Tooltip label={t("刷新日志", "Refresh logs")}>
                  <button type="button" aria-label={t("刷新远程 MCP 日志", "Refresh MCP logs")} onClick={() => void refreshRemoteLog()}>
                    {remoteActionBusy === "log" ? <Loader2 className="ui-icon spin" aria-hidden="true" /> : <RefreshCw className="ui-icon" aria-hidden="true" />}
                  </button>
                </Tooltip>
                <Tooltip label={t("复制日志", "Copy logs")}>
                  <button type="button" aria-label={t("复制远程 MCP 日志", "Copy MCP logs")} disabled={!remoteLog?.content} onClick={() => void navigator.clipboard.writeText(remoteLog?.content || "")}>
                    <Copy className="ui-icon" aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip label={t("打开日志目录", "Open logs folder")}>
                  <button type="button" aria-label={t("打开远程 MCP 日志目录", "Open MCP logs folder")} disabled={!remoteLog?.path && !remoteStatus?.log_path} onClick={() => void revealItemInDir(remoteLog?.path || remoteStatus?.log_path || "")}>
                    <FolderOpen className="ui-icon" aria-hidden="true" />
                  </button>
                </Tooltip>
                <Tooltip label={t("清空日志", "Clear logs")}>
                  <button type="button" aria-label={t("清空远程 MCP 日志", "Clear MCP logs")} disabled={remoteActionBusy === "clear-log"} onClick={() => void clearRemoteLog()}>
                    <Trash2 className="ui-icon" aria-hidden="true" />
                  </button>
                </Tooltip>
              </div>
            </header>
            <pre>{remoteLog?.content || t("点击刷新查看远程 MCP 服务日志。", "Refresh to view remote MCP logs.")}</pre>
          </section>

          <div className="mcp-remote-token-line">
            <label className="mcp-remote-token-field">
              <span>{t("访问 token", "Access token")}</span>
              <input
                className="settings-input"
                value={remoteTokenDraft}
                placeholder={settings.remote_token_saved ? t("重置后可显示明文", "Reset to reveal") : t("自动生成或输入自定义 token", "Generate or enter a token")}
                disabled={loading || saving || !desktopRuntime}
                onBlur={() => void saveRemoteToken()}
                onChange={(event) => setRemoteTokenDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
              <small>
                {remoteToken
                  ? t("已保存{0}，配置 JSON 已自动填充", "Saved{0}. Client JSON updated", settings.remote_token_preview ? `（${settings.remote_token_preview}）` : "")
                  : settings.remote_token_saved
                  ? t("旧 token 未保存明文，重置后会自动填充配置 JSON", "Previous token unavailable. Reset to fill in the JSON")
                  : t("开启远程服务时自动生成并填充配置 JSON", "Generated when the remote service starts")}
              </small>
            </label>
            <div>
              <button
                className="settings-action-button"
                type="button"
                disabled={!desktopRuntime || remoteActionBusy === "token"}
                onClick={() => void rotateRemoteToken()}
              >
                {remoteActionBusy === "token" ? (
                  <Loader2 className="ui-icon spin" aria-hidden="true" />
                ) : (
                  <KeyRound className="ui-icon" aria-hidden="true" />
                )}
                <span>{t("重置 token", "Reset token")}</span>
              </button>
              <button
                className="settings-action-button"
                type="button"
                disabled={!remoteToken}
                onClick={() => void copyText(remoteToken || "", setTokenCopied)}
              >
                <Copy className="ui-icon" aria-hidden="true" />
                <span>{tokenCopied ? t("已复制", "Copied") : t("复制 token", "Copy token")}</span>
              </button>
            </div>
          </div>

          {remoteStatus?.error ? (
            <p className="settings-path-error" role="alert">
              {remoteStatus.error}
            </p>
          ) : null}
        </div>

        <div className="mcp-config-block">
          <div
            className="settings-segmented mcp-config-tabs"
            role="tablist"
            aria-label={t("MCP client 配置", "MCP client settings")}
          >
            {configTabs.map((tab) => (
              <button
                className={tab.id === activeConfigTab ? "active" : ""}
                id={`mcp-config-tab-${tab.id}`}
                key={tab.id}
                type="button"
                role="tab"
                aria-controls={`mcp-config-panel-${tab.id}`}
                aria-selected={tab.id === activeConfigTab}
                onClick={() => setActiveConfigTab(tab.id)}
              >
                <span>{tab.label}</span>
              </button>
            ))}
          </div>
          <div>
            <strong>{activeConfig.title}</strong>
            <small>{activeConfig.description}</small>
          </div>
          <button
            className="settings-action-button"
            type="button"
            disabled={!desktopRuntime}
            onClick={() => void copyText(activeConfig.snippet, activeConfig.setCopied)}
          >
            <Check className="ui-icon" aria-hidden="true" />
            <span>{activeConfig.copied ? t("已复制", "Copied") : t("复制配置", "Copy settings")}</span>
          </button>
          <pre
            id={`mcp-config-panel-${activeConfig.id}`}
            role="tabpanel"
            aria-labelledby={`mcp-config-tab-${activeConfig.id}`}
          >
            {activeConfig.snippet}
          </pre>
        </div>

        {!desktopRuntime ? (
          <p className="settings-note">{t("浏览器预览不能保存 MCP 设置，请在桌面端操作。", "Save MCP settings in the desktop app.")}</p>
        ) : null}
        {error ? (
          <p className="settings-path-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <div className="settings-panel mcp-connection-exposure-panel">
        <div className="mcp-connection-exposure-head">
          <span>
            <strong>{t("MCP 可用连接", "MCP connections")}</strong>
            <small>
              {connectionExposureSearchActive
                ? t("匹配 {0} / {1}，已开放 {2} 个 SSH 连接", "{0} of {1} match, {2} SSH connections shared", filteredConnections.length.toString(), sshConnections.length.toString(), exposedConnectionIds.length.toString())
                : settings.connection_exposure_mode === "all"
                ? t("默认开放全部 {0} 个 SSH 连接", "All {0} SSH connections shared by default", sshConnections.length.toString())
                : t("已开放 {0} / {1} 个 SSH 连接", "{0} of {1} SSH connections shared", exposedConnectionIds.length.toString(), sshConnections.length.toString())}
            </small>
          </span>
          <div>
            <button
              className="settings-action-button"
              type="button"
              disabled={connectionExposureBatchDisabled}
              onClick={() => setAllConnectionExposure(true)}
            >
              {connectionExposureSearchActive ? t("打开匹配", "Allow matches") : t("全部打开", "Allow all")}
            </button>
            <button
              className="settings-action-button"
              type="button"
              disabled={connectionExposureBatchDisabled}
              onClick={() => setAllConnectionExposure(false)}
            >
              {connectionExposureSearchActive ? t("关闭匹配", "Block matches") : t("全部关闭", "Close all")}
            </button>
          </div>
        </div>
        <div className="mcp-connection-exposure-tools">
          <label className="mcp-connection-search">
            <Search className="ui-icon" aria-hidden="true" />
            <input
              type="search"
              value={connectionExposureQuery}
              placeholder={t("搜索连接名、主机、用户或分组", "Search name, host, user or group")}
              aria-label={t("搜索 MCP 可用连接", "Search MCP connections")}
              onChange={(event) => setConnectionExposureQuery(event.currentTarget.value)}
            />
          </label>
        </div>
        <div className="mcp-connection-exposure-list">
          {sshConnections.length === 0 ? (
            <p className="settings-note">{t("还没有可供 MCP 使用的 SSH 连接。", "No SSH connections available to MCP.")}</p>
          ) : filteredConnections.length === 0 ? (
            <p className="settings-note">{t("没有匹配的连接。", "No matching connections.")}</p>
          ) : (
            filteredConnections.map((connection) => {
              const exposed = exposedConnectionIdSet.has(connection.id);
              return (
                <div className="mcp-connection-exposure-row" key={connection.id}>
                  <span>
                    <strong>{connection.name}</strong>
                    <small>
                      {connection.username}@{connection.host}:{connection.port.toString()}
                    </small>
                  </span>
                  <SettingsToggle
                    checked={exposed}
                    disabled={connectionExposureDisabled}
                    label={t("{0} MCP 暴露", "Share {0} with MCP", connection.name)}
                    onChange={(nextExposed) =>
                      setConnectionExposure(connection.id, nextExposed)
                    }
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}

function SecuritySettingsSection({
  busy,
  error,
  settings,
  onDisableMasterPassword,
  onEnableMasterPassword,
  onUnlockSecuritySettings,
  onUpdate,
}: {
  busy: boolean;
  error: string | null;
  settings: SecuritySettings;
  onDisableMasterPassword: () => Promise<boolean>;
  onEnableMasterPassword: (masterPassword: string) => Promise<boolean>;
  onUnlockSecuritySettings: (masterPassword: string) => Promise<boolean>;
  onUpdate: (update: Partial<SecuritySettings>) => void;
}) {
  const [enabling, setEnabling] = useState(false);
  const [settingsUnlocked, setSettingsUnlocked] = useState(false);
  const [masterPassword, setMasterPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [unlockPassword, setUnlockPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [nextPassword, setNextPassword] = useState("");
  const [nextConfirmPassword, setNextConfirmPassword] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings.masterPasswordEnabled) {
      setSettingsUnlocked(false);
      setUnlockPassword("");
      setChangingPassword(false);
    }
  }, [settings.masterPasswordEnabled]);

  async function submitEnable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = masterPassword.trim();
    if (!password) {
      setLocalError(t("请输入安全密码。", "Enter your master password."));
      return;
    }
    if (password !== confirmPassword.trim()) {
      setLocalError(t("两次输入的安全密码不一致。", "Master passwords do not match."));
      return;
    }

    setLocalError(null);
    const ok = await onEnableMasterPassword(password);
    if (ok) {
      onUpdate({ masterPasswordEnabled: true });
      setSettingsUnlocked(false);
      setMasterPassword("");
      setConfirmPassword("");
      setEnabling(false);
    }
  }

  async function submitUnlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = unlockPassword.trim();
    if (!password) {
      setLocalError(t("请输入安全密码。", "Enter your master password."));
      return;
    }
    setLocalError(null);
    const ok = await onUnlockSecuritySettings(password);
    if (ok) {
      setSettingsUnlocked(true);
      setUnlockPassword("");
    }
  }

  async function submitChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = nextPassword.trim();
    if (!password) {
      setLocalError(t("请输入新的安全密码。", "Enter a new master password."));
      return;
    }
    if (password !== nextConfirmPassword.trim()) {
      setLocalError(t("两次输入的安全密码不一致。", "Master passwords do not match."));
      return;
    }
    setLocalError(null);
    const ok = await onEnableMasterPassword(password);
    if (ok) {
      setChangingPassword(false);
      setNextPassword("");
      setNextConfirmPassword("");
    }
  }

  async function disableMasterPassword() {
    setLocalError(null);
    const ok = await onDisableMasterPassword();
    if (ok) {
      onUpdate({ masterPasswordEnabled: false });
      setEnabling(false);
      setSettingsUnlocked(false);
    }
  }

  const autoLockOptions = [
    { label: t("不自动锁定", "Never"), value: "0" },
    { label: t("5 分钟", "5 minutes"), value: "5" },
    { label: t("15 分钟", "15 minutes"), value: "15" },
    { label: t("30 分钟", "30 minutes"), value: "30" },
    { label: t("60 分钟", "60 minutes"), value: "60" },
  ];

  return (
    <section className="settings-page-section">
      <header className="settings-section-head">
        <h1>{t("安全", "Security")}</h1>
        <p>{t("默认无打扰；需要更强保护时，可开启总安全密码。", "Add a master password for stronger protection.")}</p>
      </header>

      <div className="settings-panel">
        <SettingsRow
          icon={LockKeyhole}
          title={t("高级安全保护", "Advanced protection")}
          description={
            settings.masterPasswordEnabled
              ? t("已开启。vault 使用安全密码加密，启动后必须解锁。", "The vault is encrypted with your master password. Unlock it at startup.")
              : t("默认关闭，适合个人使用；密码仍会加密保存到本机 vault。", "Off by default. Your passwords are still encrypted locally.")
          }
        >
          <SettingsToggle
            checked={settings.masterPasswordEnabled}
            label={t("高级安全保护", "Advanced protection")}
            onChange={(checked) => {
              if (checked) {
                setEnabling(true);
                setLocalError(null);
              } else if (settingsUnlocked) {
                void disableMasterPassword();
              }
            }}
            disabled={settings.masterPasswordEnabled && !settingsUnlocked}
          />
        </SettingsRow>

        {!settings.masterPasswordEnabled && enabling ? (
          <form className="settings-security-master-form" onSubmit={submitEnable}>
            <label className="credential-field">
              <span>{t("安全密码", "Master password")}</span>
              <input
                className="settings-input"
                type="password"
                autoComplete="new-password"
                value={masterPassword}
                onChange={(event) => setMasterPassword(event.currentTarget.value)}
              />
            </label>
            <label className="credential-field">
              <span>{t("确认安全密码", "Confirm master password")}</span>
              <input
                className="settings-input"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.currentTarget.value)}
              />
            </label>
            <div className="settings-security-master-actions">
              <button className="settings-action-button" type="submit" disabled={busy}>
                {t("启用", "Enabled")}
              </button>
              <button
                className="settings-action-button"
                type="button"
                disabled={busy}
                onClick={() => {
                  setEnabling(false);
                  setLocalError(null);
                  setMasterPassword("");
                  setConfirmPassword("");
                }}
              >
                {t("取消", "Cancel")}
              </button>
            </div>
          </form>
        ) : null}

        {settings.masterPasswordEnabled && !settingsUnlocked ? (
          <form className="settings-security-master-form" onSubmit={submitUnlock}>
            <label className="credential-field">
              <span>{t("安全密码", "Master password")}</span>
              <input
                className="settings-input"
                type="password"
                autoComplete="current-password"
                value={unlockPassword}
                onChange={(event) => setUnlockPassword(event.currentTarget.value)}
              />
            </label>
            <div className="settings-security-master-actions">
              <button className="settings-action-button" type="submit" disabled={busy}>
                {t("解锁安全设置", "Unlock security settings")}
              </button>
            </div>
          </form>
        ) : null}

        {settings.masterPasswordEnabled && settingsUnlocked ? (
          <>
            <SettingsRow
              icon={Clock3}
              title={t("闲置自动锁定", "Lock when idle")}
              description={t("锁定后会清除内存中的 vault 解锁状态，需要重新输入安全密码。", "Locking clears the unlocked vault from memory. Enter your master password to reopen it.")}
            >
              <AppSelect
                ariaLabel={t("闲置自动锁定", "Lock when idle")}
                className="settings-select"
                value={String(settings.autoLockMinutes)}
                options={autoLockOptions}
                onChange={(value) =>
                  onUpdate({ autoLockMinutes: Number(value) as SecuritySettings["autoLockMinutes"] })
                }
              />
            </SettingsRow>

            <SettingsRow
              icon={Eye}
              title={t("允许查看已保存密码", "Allow revealing saved passwords")}
              description={t("关闭后，连接编辑和账号管理不显示眼睛按钮，只能替换密码。", "Turn off to hide reveal buttons. You can still replace passwords.")}
            >
              <SettingsToggle
                checked={settings.allowPasswordReveal}
                label={t("允许查看已保存密码", "Allow revealing saved passwords")}
                onChange={(allowPasswordReveal) => onUpdate({ allowPasswordReveal })}
              />
            </SettingsRow>

            {changingPassword ? (
              <form className="settings-security-master-form" onSubmit={submitChangePassword}>
                <label className="credential-field">
                  <span>{t("新的安全密码", "New master password")}</span>
                  <input
                    className="settings-input"
                    type="password"
                    autoComplete="new-password"
                    value={nextPassword}
                    onChange={(event) => setNextPassword(event.currentTarget.value)}
                  />
                </label>
                <label className="credential-field">
                  <span>{t("确认安全密码", "Confirm master password")}</span>
                  <input
                    className="settings-input"
                    type="password"
                    autoComplete="new-password"
                    value={nextConfirmPassword}
                    onChange={(event) => setNextConfirmPassword(event.currentTarget.value)}
                  />
                </label>
                <div className="settings-security-master-actions">
                  <button className="settings-action-button" type="submit" disabled={busy}>
                    {t("保存新密码", "Save new password")}
                  </button>
                  <button
                    className="settings-action-button"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setChangingPassword(false);
                      setNextPassword("");
                      setNextConfirmPassword("");
                    }}
                  >
                    {t("取消", "Cancel")}
                  </button>
                </div>
              </form>
            ) : (
              <div className="settings-security-master-actions">
                <button
                  className="settings-action-button"
                  type="button"
                  disabled={busy}
                  onClick={() => setChangingPassword(true)}
                >
                  {t("修改安全密码", "Change master password")}
                </button>
                <button
                  className="danger-button credential-danger-button"
                  type="button"
                  disabled={busy}
                  onClick={() => void disableMasterPassword()}
                >
                  {t("关闭高级保护", "Disable protection")}
                </button>
              </div>
            )}
          </>
        ) : null}

        <p className="settings-note">
          {t("高级保护关闭时不会明文保存密码；开启后如果忘记安全密码，已保存的密码和口令无法恢复。", "Passwords are encrypted even when protection is off. If you forget your master password, saved credentials cannot be recovered.")}
        </p>

        {localError || error ? (
          <p className="settings-path-error" role="alert">
            {localError || error}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function CredentialSettingsSection({
  allowPasswordReveal,
  credentials,
  error,
  loading,
  onDelete,
  onSave,
}: {
  allowPasswordReveal: boolean;
  credentials: CredentialProfile[];
  error: string | null;
  loading: boolean;
  onDelete: (credential: CredentialProfile) => Promise<void>;
  onSave: (input: CredentialProfileInput) => Promise<void>;
}) {
  const [editing, setEditing] = useState<CredentialProfile | null>(null);
  const [form, setForm] = useState<CredentialProfileInput>(emptyCredentialForm());
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CredentialProfile | null>(null);
  const [kindFilter, setKindFilter] = useState<"all" | ConnectionAuthKind>("all");
  const [query, setQuery] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const passwordCount = credentials.filter((credential) => credential.kind === "password").length;
  const privateKeyCount = credentials.length - passwordCount;
  const filteredCredentials = useMemo(
    () =>
      credentials.filter((credential) => {
        const matchesKind = kindFilter === "all" || credential.kind === kindFilter;
        const keyword = query.trim().toLowerCase();
        const matchesQuery =
          !keyword ||
          credential.name.toLowerCase().includes(keyword) ||
          (credential.username || "").toLowerCase().includes(keyword) ||
          (credential.notes || "").toLowerCase().includes(keyword);
        return matchesKind && matchesQuery;
      }),
    [credentials, kindFilter, query],
  );
  const editingKindLabel = form.kind === "private_key" ? t("私钥", "Private key") : t("密码", "Password");

  function startCreate(kind: ConnectionAuthKind = "password") {
    setEditing(null);
    setForm(emptyCredentialForm(kind));
    setFormError(null);
    setShowSecret(false);
    setShowPassphrase(false);
  }

  function startEdit(credential: CredentialProfile) {
    setEditing(credential);
    setForm({
      id: credential.id,
      kind: credential.kind,
      name: credential.name,
      username: credential.username || "",
      notes: credential.notes || "",
      password: "",
      password_touched: false,
      private_key_passphrase: "",
      private_key_passphrase_touched: false,
      private_key_path: credential.private_key_path || "",
    });
    setFormError(null);
    setShowSecret(false);
    setShowPassphrase(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await onSave(form);
      startCreate(form.kind);
    } catch (nextError) {
      setFormError(formatError(nextError));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) {
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await onDelete(deleteTarget);
      if (editing?.id === deleteTarget.id) {
        startCreate(deleteTarget.kind);
      }
      setDeleteTarget(null);
    } catch (nextError) {
      setFormError(formatError(nextError));
    } finally {
      setBusy(false);
    }
  }

  async function choosePrivateKeyPath() {
    if (!hasTauriRuntime()) {
      return;
    }
    setFormError(null);
    try {
      const selectedPath = await selectLocalPrivateKeyFile();
      if (selectedPath) {
        setForm((current) => ({ ...current, private_key_path: selectedPath }));
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : t("无法打开私钥文件选择器", "Could not open the private key picker"));
    }
  }

  return (
    <section className="settings-page-section credential-page-section">
      <header className="settings-section-head settings-section-head-row">
        <span>
          <h1>{t("账号管理", "Accounts")}</h1>
          <p>{t("保存可复用的登录账号（用户名 + 密码或私钥），连接时直接引用。", "Reuse a username and password or private key across connections.")}</p>
        </span>
        <button
          className="repository-primary-button credential-new-button"
          type="button"
          onClick={() => startCreate()}
        >
          <Plus className="ui-icon" aria-hidden="true" />
          <span>{t("新增账号", "Add account")}</span>
        </button>
      </header>

      <div className="credential-settings-layout">
        <section className="settings-panel credential-list-panel" aria-label={t("账号列表", "Accounts")}>
          <header className="credential-list-head">
            <span>
              <strong>{t("账号库", "Saved accounts")}</strong>
              <small>{credentialSummary(credentials.length, passwordCount, privateKeyCount)}</small>
            </span>
            <button
              className="repository-icon-button"
              type="button"
              aria-label={t("新增私钥账号", "Add private key account")}
              onClick={() => startCreate("private_key")}
            >
              <FileKey className="ui-icon" aria-hidden="true" />
            </button>
          </header>

          <div className="credential-list-tools">
            <label className="credential-search">
              <Search className="ui-icon" aria-hidden="true" />
              <input
                value={query}
                placeholder={t("搜索账号", "Search accounts")}
                aria-label={t("搜索账号", "Search accounts")}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <SegmentedControl
              value={kindFilter}
              options={[
                { value: "all", label: t("全部", "All") },
                { value: "password", label: t("密码账号", "Password account") },
                { value: "private_key", label: t("私钥账号", "Private key account") },
              ]}
              onChange={setKindFilter}
            />
          </div>

          <div className="credential-list-body">
            {loading ? <p className="settings-note">{t("加载账号中...", "Loading accounts…")}</p> : null}
            {error ? <p className="form-error credential-list-error">{error}</p> : null}
            {credentials.length === 0 && !loading ? (
              <div className="credential-empty-state">
                <ShieldCheck className="ui-icon" aria-hidden="true" />
                <strong>{t("还没有保存账号", "No accounts yet")}</strong>
                <small>{t("先添加一个账号（用户名 + 密码或私钥），连接配置里可以直接引用。", "Add an account to reuse its credentials across connections.")}</small>
                <div>
                  <button type="button" onClick={() => startCreate("password")}>
                    {t("新建密码账号", "New password account")}
                  </button>
                  <button type="button" onClick={() => startCreate("private_key")}>
                    {t("新建私钥账号", "New private key account")}
                  </button>
                </div>
              </div>
            ) : null}
            {credentials.length > 0 && filteredCredentials.length === 0 ? (
              <p className="settings-note">{t("没有匹配的账号。", "No matching accounts.")}</p>
            ) : null}
            {filteredCredentials.map((credential) => {
              const Icon = credential.kind === "private_key" ? FileKey : KeyRound;
              return (
                <button
                  className={`credential-list-item ${
                    editing?.id === credential.id ? "active" : ""
                  }`}
                  key={credential.id}
                  type="button"
                  onClick={() => startEdit(credential)}
                >
                  <span className="credential-list-icon">
                    <Icon className="ui-icon" aria-hidden="true" />
                  </span>
                  <span className="credential-list-copy">
                    <strong>{credential.name}</strong>
                    <small>
                      {credential.username || t("未设置用户名", "No username")}
                      {` · ${credential.kind === "private_key" ? t("私钥账号", "Private key account") : t("密码账号", "Password account")}`}
                      {credential.notes ? ` · ${credential.notes}` : ""}
                    </small>
                  </span>
                  <span className="credential-list-kind">
                    {credential.kind === "private_key" ? t("私钥账号", "Private key account") : t("密码账号", "Password account")}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <form className="settings-panel credential-form-panel" onSubmit={submit}>
          <header className="credential-form-head">
            <span className="credential-form-icon">
              {form.kind === "private_key" ? (
                <FileKey className="ui-icon" aria-hidden="true" />
              ) : (
                <KeyRound className="ui-icon" aria-hidden="true" />
              )}
            </span>
            <span>
              <strong>{editing ? t("编辑账号", "Edit account") : t("新增{0}账号", "Add account · {0}", editingKindLabel)}</strong>
              <small>{t("账号包含用户名和认证材料，不包含主机、端口。", "Accounts store a username and credentials without a host or port.")}</small>
            </span>
          </header>

          <div className="credential-form-body">
            <label className="credential-field credential-field-name">
              <span>{t("名称", "Name")}</span>
              <input
                className="settings-input"
                value={form.name || ""}
                placeholder={t("例如：生产只读账号", "e.g. Read-only access")}
                aria-label={t("账号名称", "Account name")}
                onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
              />
            </label>
            <label className="credential-field credential-field-kind">
              <span>{t("类型", "Type")}</span>
              <AppSelect
                ariaLabel={t("账号认证类型", "Authentication type")}
                className="settings-select"
                value={form.kind}
                options={credentialKindOptions}
                onChange={(kind) => {
                  setForm(emptyCredentialForm(kind, form));
                  setShowSecret(false);
                  setShowPassphrase(false);
                }}
              />
            </label>

            <label className="credential-field credential-field-full">
              <span>{t("用户名", "Username")}</span>
              <input
                className="settings-input"
                {...usernameInputAttributes}
                value={form.username || ""}
                placeholder={t("例如：root、deploy", "e.g. root, deploy")}
                aria-label={t("账号用户名", "Username")}
                onChange={(event) => setForm({ ...form, username: event.currentTarget.value })}
              />
            </label>

            {form.kind === "password" ? (
              <label className="credential-field credential-field-full">
                <span>{t("账号密码", "Account password")}</span>
                <div className="credential-secret-field">
                  <LockKeyhole className="ui-icon" aria-hidden="true" />
                  <input
                    type={showSecret ? "text" : "password"}
                    value={form.password || ""}
                    placeholder={editing ? t("已保存，留空保留", "Leave blank to keep saved value") : t("输入账号密码", "Enter account password")}
                    aria-label={t("账号密码", "Account password")}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        password: event.currentTarget.value,
                        password_touched: true,
                      })
                    }
                  />
                  {allowPasswordReveal ? (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={showSecret ? t("隐藏密码", "Hide password") : t("显示密码", "Show password")}
                      onClick={() => void toggleCredentialSecretVisibility()}
                    >
                      {showSecret ? (
                        <EyeOff className="ui-icon" aria-hidden="true" />
                      ) : (
                        <Eye className="ui-icon" aria-hidden="true" />
                      )}
                    </button>
                  ) : null}
                </div>
              </label>
            ) : (
              <>
                <label className="credential-field credential-field-full">
                  <span>{t("账号私钥路径", "Private key path")}</span>
                  <div className="settings-path-picker credential-private-key-picker">
                    <input
                      className="settings-input settings-path-input"
                      value={form.private_key_path || ""}
                      placeholder="~/.ssh/id_ed25519"
                      aria-label={t("账号私钥路径", "Private key path")}
                      onChange={(event) =>
                        setForm({ ...form, private_key_path: event.currentTarget.value })
                      }
                    />
                    <button
                      className="settings-action-button settings-path-button"
                      type="button"
                      aria-label={t("选择账号私钥文件", "Select private key")}
                      onClick={choosePrivateKeyPath}
                    >
                      <FolderOpen className="ui-icon" aria-hidden="true" />
                      <span>{t("选择", "Browse")}</span>
                    </button>
                  </div>
                </label>
                <label className="credential-field credential-field-full">
                  <span>{t("账号私钥口令", "Passphrase")}</span>
                  <div className="credential-secret-field">
                    <LockKeyhole className="ui-icon" aria-hidden="true" />
                    <input
                      type={showPassphrase ? "text" : "password"}
                      value={form.private_key_passphrase || ""}
                      placeholder={editing ? t("已保存，留空保留", "Leave blank to keep saved value") : t("可选", "Optional")}
                      aria-label={t("账号私钥口令", "Passphrase")}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          private_key_passphrase: event.currentTarget.value,
                          private_key_passphrase_touched: true,
                        })
                      }
                    />
                    {allowPasswordReveal ? (
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={showPassphrase ? t("隐藏私钥口令", "Hide passphrase") : t("显示私钥口令", "Show passphrase")}
                        onClick={() => void toggleCredentialPassphraseVisibility()}
                      >
                        {showPassphrase ? (
                          <EyeOff className="ui-icon" aria-hidden="true" />
                        ) : (
                          <Eye className="ui-icon" aria-hidden="true" />
                        )}
                      </button>
                    ) : null}
                  </div>
                </label>
              </>
            )}

            <label className="credential-field credential-field-full">
              <span>{t("备注", "Notes")}</span>
              <textarea
                className="settings-input credential-notes-input"
                value={form.notes || ""}
                placeholder={t("可选，用于本机识别和检索。", "Optional notes for local searches.")}
                aria-label={t("账号备注", "Account notes")}
                onChange={(event) => setForm({ ...form, notes: event.currentTarget.value })}
              />
            </label>
          </div>

          {formError ? <p className="form-error credential-form-error">{formError}</p> : null}

          <footer className="credential-form-actions">
            <div>
              {editing ? (
                <button
                  className="danger-button credential-danger-button"
                  disabled={busy}
                  type="button"
                  onClick={() => setDeleteTarget(editing)}
                >
                  <Trash2 className="ui-icon" aria-hidden="true" />
                  {t("删除", "Delete")}
                </button>
              ) : null}
            </div>
            <div>
              <button disabled={busy} type="button" onClick={() => startCreate(form.kind)}>
                {t("清空", "Clear")}
              </button>
              <button className="primary-button" disabled={busy} type="submit">
                <ShieldCheck className="ui-icon" aria-hidden="true" />
                {t("保存账号", "Save account")}
              </button>
            </div>
          </footer>
        </form>
      </div>

      <ConfirmDialog
        confirmLabel={t("删除", "Delete")}
        description={
          deleteTarget
            ? t("确认删除账号“{0}”吗？如果已有连接正在使用它，请先修改这些连接后再删除。", "Delete “{0}”? Update connections using this account first.", deleteTarget.name)
            : ""
        }
        open={Boolean(deleteTarget)}
        title={t("删除账号", "Delete account")}
        onConfirm={confirmDelete}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
      />
    </section>
  );

  async function toggleCredentialSecretVisibility() {
    if (showSecret) {
      setShowSecret(false);
      return;
    }
    if (!form.password && editing?.id) {
      await revealCredentialSecret("password");
      return;
    }
    setShowSecret(true);
  }

  async function toggleCredentialPassphraseVisibility() {
    if (showPassphrase) {
      setShowPassphrase(false);
      return;
    }
    if (!form.private_key_passphrase && editing?.id) {
      await revealCredentialSecret("private_key");
      return;
    }
    setShowPassphrase(true);
  }

  async function revealCredentialSecret(kind: ConnectionAuthKind) {
    if (!editing?.id) {
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const secret = await credentialRevealSecret(editing.id);
      if (secret.kind !== kind) {
        return;
      }
      if (kind === "password") {
        setForm((current) => ({
          ...current,
          password: secret.password || "",
          password_touched: false,
        }));
        setShowSecret(true);
      } else {
        setForm((current) => ({
          ...current,
          private_key_passphrase: secret.private_key_passphrase || "",
          private_key_passphrase_touched: false,
        }));
        setShowPassphrase(true);
      }
    } catch (nextError) {
      setFormError(formatError(nextError));
    } finally {
      setBusy(false);
    }
  }
}

function emptyCredentialForm(
  kind: ConnectionAuthKind = "password",
  base?: CredentialProfileInput,
): CredentialProfileInput {
  return {
    id: base?.id,
    kind,
    name: base?.name || "",
    username: base?.username || "",
    notes: base?.notes || "",
    password: kind === "password" ? base?.password || "" : "",
    password_touched: false,
    private_key_passphrase:
      kind === "private_key" ? base?.private_key_passphrase || "" : "",
    private_key_passphrase_touched: false,
    private_key_path: kind === "private_key" ? base?.private_key_path || "" : "",
  };
}

function credentialSummary(total: number, passwordCount: number, privateKeyCount: number) {
  if (total === 0) {
    return t("0 项账号", "No accounts");
  }
  return t("{0} 项 · {1} 密码 · {2} 私钥", "{0} total · {1} password · {2} key", total.toString(), passwordCount.toString(), privateKeyCount.toString());
}

function emptyAiProviderDraft(): AiProviderDraft {
  return {
    name: "",
    provider: "openai",
    api_format: "openai_compatible",
    endpoint: "",
    model: "",
    models: [],
    api_key: "",
    api_key_touched: false,
  };
}

function emptyAiModelEditorDraft(): AiModelEditorDraft {
  return {
    id: "",
    context_window: "200000",
    max_output_tokens: "",
    enabled: true,
  };
}

function draftFromConfig(config: AiProviderConfig | null): AiProviderDraft {
  if (!config) {
    return emptyAiProviderDraft();
  }
  return {
    id: config.id,
    name: config.name,
    provider: config.provider,
    api_format: config.api_format,
    endpoint: config.endpoint,
    model: config.model,
    models: config.models?.map((model) => ({ ...model })) || (config.model ? [{ id: config.model, context_window: 200000, max_output_tokens: null, enabled: true }] : []),
    api_key: "",
    api_key_touched: false,
  };
}

function buildAiProviderConfigInput(draft: AiProviderDraft): AiProviderConfigInput {
  return {
    id: draft.id,
    name: draft.name,
    provider: draft.provider,
    api_format: draft.api_format,
    endpoint: draft.endpoint,
    model: draft.model,
    models: draft.models,
    api_key: draft.api_key_touched ? draft.api_key : draft.api_key || undefined,
    api_key_touched: draft.api_key_touched,
  };
}

function formatTokenCount(value: number) {
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}K`;
  return value.toString();
}

function providerFromAiApiFormat(apiFormat: AiApiFormat): AiProviderKind {
  return apiFormat === "anthropic" ? "claude" : "openai";
}

function formatAiAccessModeLabel(apiFormat: AiApiFormat) {
  if (apiFormat === "anthropic") return "Anthropic Messages";
  if (apiFormat === "responses") return "Responses";
  return "Chat Completions";
}

function aiConfigSummary(total: number, savedApiKeyCount: number) {
  if (total === 0) {
    return t("0 项配置", "No providers");
  }
  return t("{0} 项 · {1} 项已存 Key", "{0} total · {1} with keys", total.toString(), savedApiKeyCount.toString());
}

function aiConfigMetaSummary(config: Pick<AiProviderConfig, "provider" | "api_format" | "model" | "endpoint">) {
  return [
    formatAiAccessModeLabel(config.api_format),
    config.model,
    summarizeAiEndpoint(config.endpoint),
  ]
    .filter(Boolean)
    .join(" · ");
}

function summarizeAiEndpoint(endpoint: string) {
  try {
    const parsed = new URL(endpoint);
    const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.host}${path}`;
  } catch {
    return endpoint.replace(/^https?:\/\//u, "");
  }
}

async function openExternalUrl(url: string) {
  if (hasTauriRuntime()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }

  window.open(url, "_blank", "noopener,noreferrer");
}

function BasicSettingsSection({
  appUpdate,
  fileTransferSettings,
  settings,
  onUpdate,
  onUpdateFileTransfer,
}: {
  appUpdate: UseAppUpdateResult;
  fileTransferSettings: FileTransferSettings;
  settings: BasicSettings;
  onUpdate: (update: Partial<BasicSettings>) => void;
  onUpdateFileTransfer: (update: Partial<FileTransferSettings>) => void;
}) {
  const [downloadRootError, setDownloadRootError] = useState<string | null>(null);
  const hasCustomDownloadRoot = fileTransferSettings.downloadRoot.trim().length > 0;

  async function chooseDownloadRoot() {
    if (!hasTauriRuntime()) {
      return;
    }
    setDownloadRootError(null);
    try {
      const selectedPath = await selectLocalDownloadDirectory();
      if (selectedPath) {
        onUpdateFileTransfer({ downloadRoot: selectedPath });
      }
    } catch (error) {
      setDownloadRootError(error instanceof Error ? error.message : t("无法打开目录选择器", "Could not open folder picker"));
    }
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head">
        <h1>{t("基础设置", "General")}</h1>
        <p>{t("管理界面语言、启动、连接和文件传输。", "Manage language, startup, connections and file transfers.")}</p>
      </header>

      <div className="settings-panel">
        <SettingsRow
          icon={Languages}
          title={t("界面语言", "Interface language")}
          description={t("切换后立即生效，无需重启。", "Changes take effect immediately.")}
        >
          <AppSelect<BasicSettings["language"]>
            ariaLabel={t("界面语言", "Interface language")}
            menuMinWidth={150}
            value={settings.language}
            options={[
              { label: t("跟随系统", "Follow system"), value: "system" },
              { label: "简体中文", value: "zh-CN" },
              { label: "English", value: "en" },
            ]}
            onChange={(language) => onUpdate({ language })}
          />
        </SettingsRow>
      </div>

      <div className="settings-panel settings-update-panel" id="settings-app-update">
        <SettingsRow
          icon={Download}
          title={t("应用更新", "App updates")}
          description={
            <span>
              {t("当前", "Current")} {appUpdate.currentVersion} · {appUpdate.distributionLabel}
            </span>
          }
        >
          <div className="settings-update-control">
            <div className="settings-update-status" role="status">
              <strong>{appUpdate.statusLabel}</strong>
              <small>{appUpdate.message || t("通过 GitHub Release 检查新版本。", "Check GitHub Releases for updates.")}</small>
            </div>
            <div className="settings-update-actions">
              <button
                className="settings-action-button"
                type="button"
                disabled={appUpdate.checking || appUpdate.installing}
                onClick={() => void appUpdate.checkNow()}
              >
                <RefreshCw
                  className={`ui-icon ${appUpdate.checking ? "spin" : ""}`}
                  aria-hidden="true"
                />
                <span>{appUpdate.checking ? t("检查中", "Checking") : t("立即检查", "Check now")}</span>
              </button>
              <button
                className="settings-action-button"
                type="button"
                disabled={!appUpdate.canInstall || appUpdate.checking || appUpdate.installing}
                onClick={() => void appUpdate.installNow()}
              >
                {appUpdate.installing ? (
                  <Loader2 className="ui-icon spin" aria-hidden="true" />
                ) : (
                  <Download className="ui-icon" aria-hidden="true" />
                )}
                <span>{appUpdate.installing ? t("安装中", "Installing") : t("安装并重启", "Install and restart")}</span>
              </button>
              <button
                className="settings-action-button"
                type="button"
                onClick={() => void openExternalUrl(appUpdate.repositoryUrl)}
              >
                <ExternalLink className="ui-icon" aria-hidden="true" />
                <span>GitHub</span>
              </button>
            </div>
          </div>
        </SettingsRow>
        <SettingsRow
          icon={RefreshCw}
          title={t("自动检查更新", "Check for updates automatically")}
          description={t("启动后静默检查新版本；不会自动下载或安装。", "Check at startup without downloading or installing updates.")}
        >
          <SettingsToggle
            checked={settings.autoCheckAppUpdate}
            label={t("自动检查更新", "Check for updates automatically")}
            onChange={(autoCheckAppUpdate) => onUpdate({ autoCheckAppUpdate })}
          />
        </SettingsRow>
      </div>

      <div className="settings-panel">
        <SettingsRow
          icon={RotateCcw}
          title={t("启动时恢复布局", "Restore layout on startup")}
          description={t("重新打开应用后恢复上次的工作区布局。", "Reopen the last workspace layout.")}
        >
          <SettingsToggle
            checked={settings.restoreWorkspaceOnLaunch}
            label={t("启动时恢复布局", "Restore layout on startup")}
            onChange={(restoreWorkspaceOnLaunch) => onUpdate({ restoreWorkspaceOnLaunch })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Power}
          title={t("关闭窗口时最小化到系统托盘", "Minimize to tray on close")}
          description={t("关闭主窗口后继续在后台运行，可从托盘恢复或退出 MXterm。", "Keep MXterm running in the background. Restore or quit from the tray.")}
        >
          <SettingsToggle
            checked={settings.closeWindowToTray}
            label={t("关闭窗口时最小化到系统托盘", "Minimize to tray on close")}
            onChange={(closeWindowToTray) => onUpdate({ closeWindowToTray })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Server}
          title={t("保留失败页", "Keep failed tabs open")}
          description={t("连接失败时保留当前会话页，方便查看原因、重试或编辑连接。", "Review errors, retry or edit the connection after a failure.")}
        >
          <SettingsToggle
            checked={settings.keepFailedTerminalTabs}
            label={t("保留失败页", "Keep failed tabs open")}
            onChange={(keepFailedTerminalTabs) => onUpdate({ keepFailedTerminalTabs })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Folder}
          title={t("文件面板跟随连接", "Follow active connection")}
          description={t("切换活动连接时，右侧文件面板跟随当前会话。", "Show files for the active session in the right panel.")}
        >
          <SettingsToggle
            checked={settings.filePanelFollowsActiveConnection}
            label={t("文件面板跟随连接", "Follow active connection")}
            onChange={(filePanelFollowsActiveConnection) =>
              onUpdate({ filePanelFollowsActiveConnection })
            }
          />
        </SettingsRow>
        <SettingsRow
          icon={Rows3}
          title={t("远程文件打开方式", "Remote file layout")}
          description={t("控制新会话中远程文件编辑器和终端的默认布局。", "Choose how new sessions display the editor and terminal.")}
        >
          <AppSelect
            ariaLabel={t("远程文件打开方式", "Remote file layout")}
            menuMinWidth={150}
            value={settings.remoteFileOpenMode}
            options={[
              { label: t("上下分屏", "Vertical split"), value: "split" },
              { label: t("统一 tab", "Shared tabs"), value: "unified" },
            ]}
            onChange={(remoteFileOpenMode) => onUpdate({ remoteFileOpenMode })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Clock3}
          title={t("左侧最近连接", "Recent connections")}
          description={t("限制左侧连接树“最近”分组展示数量。", "Set the number of recent connections shown in the sidebar.")}
        >
          <Stepper
            value={settings.recentConnectionLimit}
            values={[5, 10, 15, 20, 30, 50] as const}
            onChange={(recentConnectionLimit) => onUpdate({ recentConnectionLimit })}
          />
        </SettingsRow>
      </div>

      <div className="settings-panel">
        <SettingsRow
          icon={Download}
          title={t("下载根目录", "Download folder")}
          description={
            hasCustomDownloadRoot
              ? t("使用自定义本地根目录，可随时恢复系统默认。", "Using a custom folder. Reset to use Downloads.")
              : t("未设置时使用系统 Downloads，可选择自定义目录。", "Use the system Downloads folder or choose another folder.")
          }
        >
          <div className="settings-path-control">
            <div className="settings-path-picker">
              <input
                className="settings-input settings-path-input"
                value={fileTransferSettings.downloadRoot}
                placeholder={t("使用系统 Downloads", "System Downloads folder")}
                spellCheck={false}
                aria-label={t("下载根目录", "Download folder")}
                onChange={(event) => {
                  setDownloadRootError(null);
                  onUpdateFileTransfer({ downloadRoot: event.currentTarget.value });
                }}
              />
              <button
                className="settings-action-button settings-path-button"
                type="button"
                disabled={!hasTauriRuntime()}
                title={hasTauriRuntime() ? t("选择下载目录", "Choose download folder") : t("桌面模式可选择目录", "Choose a folder in the desktop app")}
                onClick={() => void chooseDownloadRoot()}
              >
                <FolderOpen className="ui-icon" aria-hidden="true" />
                <span>{t("选择", "Browse")}</span>
              </button>
              <button
                className="settings-action-button settings-path-button"
                type="button"
                disabled={!hasCustomDownloadRoot}
                title={t("恢复系统 Downloads", "Restore Downloads folder")}
                onClick={() => {
                  setDownloadRootError(null);
                  onUpdateFileTransfer({ downloadRoot: "" });
                }}
              >
                <X className="ui-icon" aria-hidden="true" />
                <span>{t("默认", "Default")}</span>
              </button>
            </div>
            {downloadRootError ? <small className="settings-path-error">{downloadRootError}</small> : null}
          </div>
        </SettingsRow>
        <SettingsRow
          icon={Waypoints}
          title={t("文件传输并发数", "Concurrent transfers")}
          description={t("同时执行的上传和下载任务数；超过后进入传输队列等待。", "Limit simultaneous uploads and downloads. Additional tasks wait in the queue.")}
        >
          <Stepper<FileTransferConcurrency>
            value={fileTransferSettings.concurrentTransfers}
            values={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const}
            onChange={(concurrentTransfers) =>
              onUpdateFileTransfer({ concurrentTransfers })
            }
          />
        </SettingsRow>
        <SettingsRow
          icon={Folder}
          title={t("按连接分组", "Group by connection")}
          description={t("下载到 <连接名称>/<时间戳> 子目录。", "Download to <connection>/<timestamp> subfolders.")}
        >
          <SettingsToggle
            checked={fileTransferSettings.groupBySession}
            label={t("按连接分组", "Group by connection")}
            onChange={(groupBySession) => onUpdateFileTransfer({ groupBySession })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Clock3}
          title={t("时间戳目录", "Timestamp folders")}
          description={t("每轮下载放入独立时间戳目录。", "Use a separate folder for each download batch.")}
        >
          <SettingsToggle
            checked={fileTransferSettings.timestampDirectory}
            label={t("时间戳目录", "Timestamp folders")}
            onChange={(timestampDirectory) => onUpdateFileTransfer({ timestampDirectory })}
          />
        </SettingsRow>
        <SettingsRow icon={Clock3} title={t("时间戳格式", "Timestamp format")} description={t("用于默认下载目录命名。", "Choose how to name download folders.")}>
          <SegmentedControl<FileTransferTimestampFormat>
            value={fileTransferSettings.timestampFormat}
            options={[
              { value: "yyyyMMddHHmm", label: t("紧凑", "Compact") },
              { value: "yyyyMMdd-HHmm", label: t("短横", "Hyphenated") },
              { value: "yyyy-MM-dd-HHmm", label: t("日期", "Date") },
            ]}
            onChange={(timestampFormat) => onUpdateFileTransfer({ timestampFormat })}
          />
        </SettingsRow>
        <SettingsRow icon={Save} title={t("保留压缩包", "Keep archives")} description={t("目录上传/下载后保留中间 tar.gz。", "Keep the temporary tar.gz after transferring a folder.")}>
          <SettingsToggle
            checked={fileTransferSettings.keepArchives}
            label={t("保留压缩包", "Keep archives")}
            onChange={(keepArchives) => onUpdateFileTransfer({ keepArchives })}
          />
        </SettingsRow>
        <SettingsRow icon={Archive} title={t("压缩目录传输", "Compress folders")} description={t("上传/下载目录时打包成 tar.gz 传输，节省带宽。服务器或本机缺少 tar 时自动降级为逐文件传输。", "Transfer folders as tar.gz to save bandwidth. If either machine lacks tar, files transfer individually.")}>
          <SettingsToggle
            checked={fileTransferSettings.compressDirectories}
            label={t("压缩目录传输", "Compress folders")}
            onChange={(compressDirectories) =>
              onUpdateFileTransfer({ compressDirectories })
            }
          />
        </SettingsRow>
        <SettingsRow icon={Rows3} title={t("同名冲突", "Name conflicts")} description={t("上传/下载遇到同名目标时的默认策略。", "Choose how to handle existing files during transfers.")}>
          <SegmentedControl<FileTransferConflictPolicy>
            value={fileTransferSettings.conflictPolicyDefault}
            options={[
              { value: "ask", label: t("询问", "Ask") },
              { value: "rename", label: t("重命名", "Rename") },
              { value: "overwrite", label: t("覆盖", "Overwrite") },
              { value: "skip", label: t("跳过", "Skip") },
            ]}
            onChange={(conflictPolicyDefault) =>
              onUpdateFileTransfer({ conflictPolicyDefault })
            }
          />
        </SettingsRow>
      </div>

      <ConfirmDialog
        open={appUpdate.mcpStopConfirmationOpen}
        title={t("关闭 MCP 后安装更新", "Stop MCP and install")}
        description={t("检测到 {0} 个 MCP 进程正在使用更新文件。继续会关闭这些进程，并中断其它 Agent 当前的 MCP 调用，然后安装更新并重启 MXterm。", "{0} MCP processes are using update files. Continuing stops them and interrupts active agent calls, then installs the update and restarts MXterm.", appUpdate.mcpStopProcessCount.toString())}
        confirmLabel={t("关闭并安装", "Stop and install")}
        onConfirm={appUpdate.confirmInstallAfterMcpStop}
        onOpenChange={(open) => {
          if (!open) {
            appUpdate.cancelInstallAfterMcpStop();
          }
        }}
      />
    </section>
  );
}

function AppearanceSettingsSection({
  accentDraft,
  effectiveWindowMaterial,
  settings,
  supportedWindowMaterials,
  onAccentDraftChange,
  onReset,
  onUpdate,
}: {
  accentDraft: string;
  effectiveWindowMaterial: WindowMaterialMode;
  settings: AppearanceSettings;
  supportedWindowMaterials: WindowMaterialMode[];
  onAccentDraftChange: (value: string) => void;
  onReset: () => void;
  onUpdate: (update: Partial<AppearanceSettings>) => void;
}) {
  const [uiFontDraft, setUiFontDraft] = useState(settings.uiFontCustom);
  const [terminalFontDraft, setTerminalFontDraft] = useState(settings.terminalFontCustom);
  const windowMaterialDescription =
    supportedWindowMaterials.length > 1
      ? t("选择窗口背景材质；不支持的平台会自动回退。", "Choose a window material. Unsupported platforms use the default.")
      : t("当前平台仅支持默认窗口背景。", "Only the default window background is available.");

  useEffect(() => {
    setUiFontDraft(settings.uiFontCustom);
  }, [settings.uiFontCustom]);

  useEffect(() => {
    setTerminalFontDraft(settings.terminalFontCustom);
  }, [settings.terminalFontCustom]);

  function commitCustomAccent(value: string) {
    const nextColor = normalizeHexColor(value, defaultSettings.appearance.accentColorCustom);
    onAccentDraftChange(nextColor);
    onUpdate({
      accentColor: "custom",
      accentColorCustom: nextColor,
    });
  }

  function commitUiFontFamily(value: string) {
    const nextValue = normalizeFontFamilyInput(
      value,
      defaultSettings.appearance.uiFontCustom,
    );
    setUiFontDraft(nextValue);
    onUpdate({ uiFontCustom: nextValue });
  }

  function commitTerminalFontFamily(value: string) {
    const nextValue = normalizeFontFamilyInput(
      value,
      defaultSettings.appearance.terminalFontCustom,
    );
    setTerminalFontDraft(nextValue);
    onUpdate({ terminalFontCustom: nextValue });
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head">
        <h1>{t("外观", "Appearance")}</h1>
        <p>{t("调整 MXterm 的主题、窗口材质、界面字体、密度和面板细节。", "Customize the theme, window material, fonts and spacing.")}</p>
      </header>

      <div className="appearance-preview" aria-hidden="true">
        <div className="appearance-preview-sidebar">
          <span className="appearance-preview-accent" />
          <span />
          <span />
          <span className="short" />
        </div>
        <div className="appearance-preview-main">
          <div className="appearance-preview-toolbar">
            <span>{t("MXterm 预览", "MXterm preview")}</span>
            <i />
          </div>
          <div className="appearance-preview-workbench">
            <div className="appearance-preview-terminal">
              <code>$ ssh prod-core</code>
              <code>connected to 10.0.0.16</code>
              <code>~/apps/mxterm $</code>
            </div>
            <div className="appearance-preview-files">
              <span>src</span>
              <span>logs</span>
              <span>deploy.sh</span>
            </div>
          </div>
        </div>
      </div>

      <div className="settings-panel">
        <SettingsRow icon={Monitor} title={t("主题模式", "Theme")} description={t("浅色、深色和系统主题会同步应用到整个工作区。", "Apply a light, dark or system theme to the entire workspace.")}>
          <SegmentedControl
            value={settings.themeMode}
            options={[
              { value: "system", label: t("系统", "System"), icon: Monitor },
              { value: "light", label: t("浅色", "Light"), icon: Sun },
              { value: "dark", label: t("深色", "Dark"), icon: Moon },
            ]}
            onChange={(themeMode) => onUpdate({ themeMode })}
          />
        </SettingsRow>

        <SettingsRow icon={Layers} title={t("窗口材质", "Window material")} description={windowMaterialDescription}>
          <SegmentedControl<WindowMaterialMode>
            value={effectiveWindowMaterial}
            options={supportedWindowMaterials.map((material) => ({
              value: material,
              label: getWindowMaterialLabel(material),
            }))}
            onChange={(windowMaterial) => onUpdate({ windowMaterial })}
          />
        </SettingsRow>

        <SettingsRow icon={Palette} title={t("强调色", "Accent color")} description={t("用于选中态、关键按钮和焦点高亮。", "Used for selections, primary buttons and focus indicators.")}>
          <div className="settings-accent-picker">
            {accentColorPresets.map((preset) => (
              <button
                className={settings.accentColor === preset.value ? "active" : ""}
                key={preset.value}
                type="button"
                aria-label={t("选择{0}色", "Choose {0}", preset.label)}
                title={preset.label}
                onClick={() => onUpdate({ accentColor: preset.value })}
              >
                <span
                  className="settings-accent-swatch"
                  style={{ "--settings-accent-swatch": preset.light } as CSSProperties}
                />
                <span>{preset.label}</span>
              </button>
            ))}
            <label
              className={`settings-accent-custom ${
                settings.accentColor === "custom" ? "active" : ""
              }`}
              title={t("自定义强调色", "Custom accent")}
            >
              <input
                type="color"
                value={normalizeHexColor(accentDraft, defaultSettings.appearance.accentColorCustom)}
                aria-label={t("选择自定义强调色", "Choose accent color")}
                onChange={(event) => commitCustomAccent(event.target.value)}
              />
              <span
                className="settings-accent-swatch"
                style={{
                  "--settings-accent-swatch": normalizeHexColor(
                    accentDraft,
                    defaultSettings.appearance.accentColorCustom,
                  ),
                } as CSSProperties}
              />
              <span>{t("自选", "Custom")}</span>
            </label>
            <input
              className="settings-input settings-accent-value-input"
              value={accentDraft}
              maxLength={7}
              spellCheck={false}
              aria-label={t("自定义强调色值", "Accent color value")}
              onFocus={() => {
                if (settings.accentColor !== "custom") {
                  onUpdate({ accentColor: "custom" as AccentColor });
                }
              }}
              onChange={(event) => onAccentDraftChange(event.target.value)}
              onBlur={() => commitCustomAccent(accentDraft)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitCustomAccent(accentDraft);
                }
              }}
            />
          </div>
        </SettingsRow>

        <SettingsRow icon={Rows3} title={t("界面密度", "Density")} description={t("影响连接树、文件树、工具栏和设置行距。", "Adjust spacing in trees, toolbars and settings.")}>
          <SegmentedControl
            value={settings.density}
            options={[
              { value: "comfortable", label: t("舒适", "Comfortable") },
              { value: "compact", label: t("紧凑", "Compact") },
            ]}
            onChange={(density) => onUpdate({ density })}
          />
        </SettingsRow>

        <SettingsRow icon={Type} title={t("界面字体", "Interface font")} description={t("用于菜单、侧栏、按钮和设置页。", "Used in menus, sidebars, buttons and settings.")}>
          <FontFamilyControl<UiFontPreset>
            modeValue={settings.uiFontMode}
            onModeChange={(uiFontMode) => onUpdate({ uiFontMode })}
            presetValue={settings.uiFontPreset}
            presetOptions={uiFontPresets}
            onPresetChange={(uiFontPreset) => onUpdate({ uiFontPreset })}
            customValue={uiFontDraft}
            customPlaceholder={t("例如 \"Microsoft YaHei UI\", \"Segoe UI\", sans-serif", "e.g. \"Segoe UI\", sans-serif")}
            onCustomChange={setUiFontDraft}
            onCustomCommit={() => commitUiFontFamily(uiFontDraft)}
          />
        </SettingsRow>

        <SettingsRow icon={Terminal} title={t("终端字体", "Terminal font")} description={t("用于 xterm 会话、预览和等宽文本。", "Used in terminal sessions, previews and monospace text.")}>
          <FontFamilyControl<TerminalFontPreset>
            modeValue={settings.terminalFontMode}
            onModeChange={(terminalFontMode) => onUpdate({ terminalFontMode })}
            presetValue={settings.terminalFontPreset}
            presetOptions={terminalFontPresets}
            onPresetChange={(terminalFontPreset) => onUpdate({ terminalFontPreset })}
            customValue={terminalFontDraft}
            customPlaceholder={t("例如 \"JetBrains Mono\", \"Cascadia Mono\", Consolas, monospace", "e.g. \"JetBrains Mono\", Consolas, monospace")}
            onCustomChange={setTerminalFontDraft}
            onCustomCommit={() => commitTerminalFontFamily(terminalFontDraft)}
          />
        </SettingsRow>

        <SettingsRow icon={Type} title={t("UI 字号", "Interface font size")} description={t("调整菜单、侧栏、按钮和设置页文字。", "Adjust menu, sidebar, button and settings text.")}>
          <Stepper
            value={settings.uiFontSize}
            values={[12, 13, 14, 15] as const}
            onChange={(uiFontSize) => onUpdate({ uiFontSize })}
          />
        </SettingsRow>

        <SettingsRow icon={Terminal} title={t("终端字号", "Terminal font size")} description={t("调整 xterm 会话字号并自动重新适配尺寸。", "Resize text and refit terminal sessions.")}>
          <Stepper
            value={settings.terminalFontSize}
            values={[12, 13, 14, 15, 16] as const}
            onChange={(terminalFontSize) => onUpdate({ terminalFontSize })}
          />
        </SettingsRow>

        <SettingsRow icon={PanelLeft} title={t("图标大小", "Icon size")} description={t("影响连接树、文件树和工具按钮图标。", "Applies to trees and tool buttons.")}>
          <SegmentedControl
            value={settings.iconSize}
            options={[
              { value: "small", label: t("小", "Small") },
              { value: "medium", label: t("中", "Medium") },
              { value: "large", label: t("大", "Large") },
            ]}
            onChange={(iconSize) => onUpdate({ iconSize })}
          />
        </SettingsRow>

        <SettingsRow icon={PanelLeft} title={t("记住面板宽度", "Remember panel widths")} description={t("保留左侧连接仓库和右侧文件面板拖拽宽度。", "Keep the widths of the connection sidebar and file panel.")}>
          <SettingsToggle
            checked={settings.rememberPaneWidths}
            label={t("记住面板宽度", "Remember panel widths")}
            onChange={(rememberPaneWidths) => onUpdate({ rememberPaneWidths })}
          />
        </SettingsRow>

        <SettingsRow icon={RotateCcw} title={t("恢复默认外观", "Reset appearance")} description={t("恢复外观、终端显示和终端配色默认值。", "Restore appearance, terminal display and color defaults.")}>
          <button className="settings-action-button" type="button" onClick={onReset}>
            <RotateCcw className="ui-icon" aria-hidden="true" />
            <span>{t("重置", "Reset")}</span>
          </button>
        </SettingsRow>
      </div>
    </section>
  );
}

function FontFamilyControl<TPreset extends string>({
  modeValue,
  onModeChange,
  presetValue,
  presetOptions,
  onPresetChange,
  customValue,
  customPlaceholder,
  onCustomChange,
  onCustomCommit,
}: {
  modeValue: FontSettingMode;
  onModeChange: (value: FontSettingMode) => void;
  presetValue: TPreset;
  presetOptions: ReadonlyArray<{ label: string; value: TPreset }>;
  onPresetChange: (value: TPreset) => void;
  customValue: string;
  customPlaceholder: string;
  onCustomChange: (value: string) => void;
  onCustomCommit: () => void;
}) {
  return (
    <div className="settings-font-control">
      <div className="settings-font-main">
        <SegmentedControl
          value={modeValue}
          options={[
            { value: "preset", label: t("预设", "Preset") },
            { value: "custom", label: t("自定义", "Custom") },
          ]}
          onChange={onModeChange}
        />
        {modeValue === "custom" ? (
          <input
            className="settings-input settings-font-custom-input"
            value={customValue}
            placeholder={customPlaceholder}
            title={t("支持直接输入字体名，或输入完整 font-family 栈。", "Enter a font name or a font-family list.")}
            aria-label={t("自定义字体", "Custom font")}
            spellCheck={false}
            onChange={(event) => onCustomChange(event.currentTarget.value)}
            onBlur={onCustomCommit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onCustomCommit();
              }
            }}
          />
        ) : (
          <AppSelect
            ariaLabel={t("选择字体预设", "Choose a font")}
            className="settings-select"
            value={presetValue}
            options={presetOptions.map((preset) => ({
              label: preset.label,
              value: preset.value,
            }))}
            onChange={onPresetChange}
          />
        )}
      </div>
    </div>
  );
}

function LocalTerminalSettingsSection({
  appearanceSettings,
  basicSettings,
  commandSettings,
  settings,
  onUpdate,
  onUpdateAppearance,
  onUpdateBasic,
  onUpdateCommand,
}: {
  appearanceSettings: AppearanceSettings;
  basicSettings: BasicSettings;
  commandSettings: CommandSettings;
  settings: LocalTerminalSettings;
  onUpdate: (update: Partial<LocalTerminalSettings>) => void;
  onUpdateAppearance: (update: Partial<AppearanceSettings>) => void;
  onUpdateBasic: (update: Partial<BasicSettings>) => void;
  onUpdateCommand: (update: Partial<CommandSettings>) => void;
}) {
  const [detectedProfiles, setDetectedProfiles] = useState<LocalTerminalProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingProfile, setEditingProfile] = useState<LocalTerminalProfileInput | null>(null);
  const [form, setForm] = useState<LocalTerminalProfileInput>(emptyLocalTerminalProfile());
  const [formError, setFormError] = useState<string | null>(null);
  const customProfiles = settings.customProfiles
    .map((profile) => normalizeLocalTerminalProfileInput(profile))
    .filter((profile): profile is LocalTerminalProfileInput => Boolean(profile));
  const profileOptions = [...detectedProfiles, ...customProfiles];
  const visibleDetectedProfiles = detectedProfiles.filter(
    (profile) => !settings.hiddenProfileIds.includes(profile.id),
  );

  useEffect(() => {
    let disposed = false;

    async function loadProfiles() {
      setLoading(true);
      setError(null);
      try {
        const profiles = hasTauriRuntime()
          ? await localTerminalListProfiles()
          : previewSettingsLocalTerminalProfiles();
        if (!disposed) {
          setDetectedProfiles(profiles);
        }
      } catch (nextError) {
        if (!disposed) {
          setError(formatError(nextError));
          setDetectedProfiles(previewSettingsLocalTerminalProfiles());
        }
      } finally {
        if (!disposed) {
          setLoading(false);
        }
      }
    }

    void loadProfiles();
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (editingProfile) {
      setForm(editingProfile);
    }
  }, [editingProfile]);

  const currentDefaultOption = profileOptions.find(
    (profile) => profile.id === settings.defaultProfileId,
  );
  const effectiveDefaultOption = currentDefaultOption || profileOptions[0] || null;

  function toggleHiddenProfile(profileId: string, hidden: boolean) {
    const nextHiddenIds = hidden
      ? [...new Set([...settings.hiddenProfileIds, profileId])]
      : settings.hiddenProfileIds.filter((id) => id !== profileId);
    onUpdate({ hiddenProfileIds: nextHiddenIds });
  }

  function resetForm() {
    setEditingProfile(null);
    setForm(emptyLocalTerminalProfile());
    setFormError(null);
  }

  function saveCustomProfile() {
    const normalized = normalizeLocalTerminalProfileInput(form);
    if (!normalized || !normalized.name || !normalized.command) {
      setFormError(t("名称、类型和命令不能为空。", "Name, type and command are required."));
      return;
    }

    const nextCustomProfiles = [...settings.customProfiles];
    const nextId = normalized.id || editingProfile?.id || `custom-${Date.now().toString()}`;
    const nextProfile = { ...normalized, id: nextId };
    const existingIndex = nextCustomProfiles.findIndex((item) => item.id === nextProfile.id);
    if (existingIndex >= 0) {
      nextCustomProfiles[existingIndex] = nextProfile;
    } else {
      nextCustomProfiles.push(nextProfile);
    }

    onUpdate({ customProfiles: nextCustomProfiles });
    resetForm();
  }

  function deleteCustomProfile(profileId?: string) {
    if (!profileId) {
      return;
    }
    onUpdate({
      customProfiles: settings.customProfiles.filter((item) => item.id !== profileId),
      defaultProfileId:
        settings.defaultProfileId === profileId ? visibleDetectedProfiles[0]?.id || null : settings.defaultProfileId,
    });
    if (editingProfile?.id === profileId) {
      resetForm();
    }
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head settings-section-head-row">
        <span>
          <h1>{t("终端设置", "Terminal settings")}</h1>
          <p>{t("统一管理终端粘贴行为、光标、默认本地 Shell 和 profile。", "Manage paste behavior, cursor, default shell and profiles.")}</p>
        </span>
        <button className="repository-primary-button" type="button" onClick={resetForm}>
          <Plus className="ui-icon" aria-hidden="true" />
          <span>{t("新增终端 profile", "Add terminal profile")}</span>
        </button>
      </header>

      <div className="settings-panel">
        <SettingsRow
          className="settings-row-compact settings-local-terminal-default-row"
          icon={HardDrive}
          title={t("默认终端", "Default terminal")}
        >
          <div className="settings-local-terminal-default">
            <AppSelect
              ariaLabel={t("默认终端", "Default terminal")}
              className="settings-select"
              options={profileOptions.map((profile) => ({
                label: (
                  <span className="local-terminal-menu-label">
                    <LocalTerminalIcon className="ui-icon" kind={profile.kind} title={profile.name} />
                    <span>{profile.name}</span>
                  </span>
                ),
                value: profile.id || `custom-fallback-${profile.name}`,
              }))}
              placeholder={loading ? t("探测中", "Checking") : t("选择默认终端", "Choose default terminal")}
              value={effectiveDefaultOption?.id || ""}
              onChange={(defaultProfileId) => onUpdate({ defaultProfileId })}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          icon={Terminal}
          title={t("自动打开上次终端", "Reopen last terminal")}
          description={t("启动时回到上次活动连接和终端标签。", "Return to the last active connection and terminal tab.")}
        >
          <SettingsToggle
            checked={basicSettings.reopenLastTerminal}
            label={t("自动打开上次终端", "Reopen last terminal")}
            onChange={(reopenLastTerminal) => onUpdateBasic({ reopenLastTerminal })}
          />
        </SettingsRow>
        <SettingsRow
          icon={RotateCcw}
          title={t("恢复本地工作区", "Restore local workspace")}
          description={t("后续预留：启动时恢复上次本地终端工作区。", "Planned support for restoring the local terminal workspace.")}
        >
          <SettingsToggle
            checked={settings.reopenLastLocalWorkspace}
            label={t("恢复本地工作区", "Restore local workspace")}
            onChange={(reopenLastLocalWorkspace) => onUpdate({ reopenLastLocalWorkspace })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Keyboard}
          title={t("Ctrl+V 粘贴到终端", "Paste with Ctrl+V")}
          description={t("开启后终端聚焦时 Ctrl+V 直接粘贴剪贴板内容；关闭后该按键交给 shell、Vim 或其他终端程序处理。", "Paste when the terminal is focused. Turn off to pass Ctrl+V to the shell, Vim or other programs.")}
        >
          <SettingsToggle
            checked={settings.ctrlVPaste}
            label={t("Ctrl+V 粘贴到终端", "Paste with Ctrl+V")}
            onChange={(ctrlVPaste) => onUpdate({ ctrlVPaste })}
          />
        </SettingsRow>
        <SettingsRow
          icon={Terminal}
          title={t("记录终端输入", "Record terminal input")}
          description={t("开启后，将普通回车命令保存到历史；控制序列、Tab 和疑似敏感输入会丢弃。", "Save commands submitted with Enter. Skip control sequences, Tab and potentially sensitive input.")}
        >
          <SettingsToggle
            checked={commandSettings.recordTerminalInputHistory}
            label={t("记录终端输入", "Record terminal input")}
            onChange={(recordTerminalInputHistory) =>
              onUpdateCommand({ recordTerminalInputHistory })
            }
          />
        </SettingsRow>
      </div>

      <div className="settings-panel">
        <SettingsRow icon={Terminal} title={t("光标样式", "Cursor style")} description={t("控制终端光标外观，已打开会话会即时更新。", "Apply the cursor style to open sessions immediately.")}>
          <SegmentedControl<TerminalCursorStyle>
            value={appearanceSettings.cursorStyle}
            options={[
              { value: "block", label: t("块", "Block") },
              { value: "bar", label: t("竖线", "Bar") },
              { value: "underline", label: t("下划线", "Underline") },
            ]}
            onChange={(cursorStyle) => onUpdateAppearance({ cursorStyle })}
          />
        </SettingsRow>
        <SettingsRow icon={Terminal} title={t("光标闪烁", "Blink cursor")} description={t("关闭后使用静态光标，适合长时间阅读或录屏。", "Turn off for a steady cursor while reading or recording.")}>
          <SettingsToggle
            checked={appearanceSettings.cursorBlink}
            label={t("启用光标闪烁", "Enable cursor blinking")}
            onChange={(cursorBlink) => onUpdateAppearance({ cursorBlink })}
          />
        </SettingsRow>
      </div>

      <div className="settings-panel local-terminal-detected-panel">
        <header className="local-terminal-panel-head">
          <span>
            <strong>{t("自动探测", "Auto-detect")}</strong>
            <small>{loading ? t("探测中...", "Detecting…") : t("{0} 项", "{0} items", detectedProfiles.length.toString())}</small>
          </span>
          {error ? <small className="form-error">{error}</small> : null}
        </header>
        <div className="local-terminal-profile-list">
          {detectedProfiles.map((profile) => {
            const hidden = settings.hiddenProfileIds.includes(profile.id);
            return (
              <div className={`local-terminal-profile-card ${hidden ? "is-hidden-profile" : ""}`} key={profile.id}>
                <div className="local-terminal-profile-main">
                  <span className="local-terminal-profile-icon">
                    <LocalTerminalIcon className="ui-icon" kind={profile.kind} title={profile.name} />
                  </span>
                  <span>
                    <strong>{profile.name}</strong>
                    <small>{profile.command}</small>
                  </span>
                </div>
                <button
                  className="settings-action-button"
                  type="button"
                  onClick={() => toggleHiddenProfile(profile.id, !hidden)}
                >
                  {hidden ? t("显示", "Display") : t("隐藏", "Hide")}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="local-terminal-settings-grid">
        <section className="settings-panel local-terminal-custom-list">
          <header className="local-terminal-panel-head">
            <span>
              <strong>{t("自定义 profile", "Custom profiles")}</strong>
              <small>{customProfiles.length.toString()} {t("项", " items")}</small>
            </span>
          </header>
          <div className="local-terminal-profile-list">
            {customProfiles.length === 0 ? (
              <p className="settings-note">{t("还没有自定义 profile。", "No custom profiles.")}</p>
            ) : (
              customProfiles.map((profile, index) => (
                <div className="local-terminal-profile-card" key={profile.id || `custom-${index.toString()}`}>
                  <div className="local-terminal-profile-main">
                    <span className="local-terminal-profile-icon">
                      <LocalTerminalIcon className="ui-icon" kind={profile.kind} title={profile.name} />
                    </span>
                    <span>
                      <strong>{profile.name}</strong>
                      <small>{profile.command}</small>
                    </span>
                  </div>
                  <div className="local-terminal-profile-actions">
                    <button
                      className="settings-action-button"
                      type="button"
                      onClick={() => setEditingProfile(profile)}
                    >
                      {t("编辑", "Edit")}
                    </button>
                    <button
                      className="settings-action-button danger-button"
                      type="button"
                      onClick={() => deleteCustomProfile(profile.id)}
                    >
                      {t("删除", "Delete")}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="settings-panel local-terminal-custom-form">
          <header className="local-terminal-panel-head">
            <span>
              <strong>{editingProfile ? t("编辑自定义 profile", "Edit custom profile") : t("新增自定义 profile", "New custom profile")}</strong>
              <small>{t("用于补充 Git Bash、WSL 包装脚本或团队约定命令。", "Add Git Bash, WSL wrappers or custom commands.")}</small>
            </span>
          </header>
          <div className="local-terminal-form-grid">
            <label>
              <span>{t("名称", "Name")}</span>
              <input
                className="settings-input"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
              />
            </label>
            <label>
              <span>{t("类型", "Type")}</span>
              <input
                className="settings-input"
                value={form.kind}
                placeholder={t("例如 powershell、wsl、custom", "e.g. powershell, wsl, custom")}
                onChange={(event) => setForm({ ...form, kind: event.currentTarget.value })}
              />
            </label>
            <label className="local-terminal-form-span">
              <span>{t("命令", "Commands")}</span>
              <input
                className="settings-input"
                value={form.command}
                placeholder={t("例如 C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe", "e.g. C:\\Program Files\\PowerShell\\7\\pwsh.exe")}
                onChange={(event) => setForm({ ...form, command: event.currentTarget.value })}
              />
            </label>
            <label className="local-terminal-form-span">
              <span>{t("参数", "Arguments")}</span>
              <input
                className="settings-input"
                value={form.args.join(" ")}
                placeholder={t("例如 -NoLogo -NoProfile", "e.g. -NoLogo -NoProfile")}
                onChange={(event) =>
                  setForm({
                    ...form,
                    args: event.currentTarget.value
                      .split(/\s+/)
                      .map((item) => item.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <label className="local-terminal-form-span">
              <span>{t("启动目录", "Start directory")}</span>
              <input
                className="settings-input"
                value={form.cwd || ""}
                placeholder={t("可选", "Optional")}
                onChange={(event) => setForm({ ...form, cwd: event.currentTarget.value })}
              />
            </label>
          </div>
          {formError ? <p className="form-error">{formError}</p> : null}
          <footer className="credential-form-actions">
            <div />
            <div>
              <button type="button" onClick={resetForm}>
                {t("清空", "Clear")}
              </button>
              <button className="primary-button" type="button" onClick={saveCustomProfile}>
                {t("保存 profile", "Save profile")}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </section>
  );
}

function emptyLocalTerminalProfile(): LocalTerminalProfileInput {
  return {
    args: [],
    command: "",
    cwd: "",
    detected: false,
    env: {},
    hidden: false,
    icon: "terminal-shell",
    id: undefined,
    kind: "custom",
    name: "",
    platform: "all",
    source: "custom",
  };
}

function previewSettingsLocalTerminalProfiles(): LocalTerminalProfile[] {
  return [
    {
      args: ["-NoLogo", "-NoProfile"],
      command: "pwsh.exe",
      cwd: null,
      detected: true,
      env: {},
      hidden: false,
      icon: "terminal-powershell",
      id: "pwsh",
      kind: "powershell_core",
      name: "PowerShell 7",
      platform: "windows",
      source: "detected",
    },
    {
      args: [],
      command: "cmd.exe",
      cwd: null,
      detected: true,
      env: {},
      hidden: false,
      icon: "terminal-cmd",
      id: "cmd",
      kind: "cmd",
      name: t("命令提示符", "Command Prompt"),
      platform: "windows",
      source: "detected",
    },
  ];
}

function TerminalThemeSettingsSection({
  settings,
  onUpdate,
}: {
  settings: TerminalThemeSettings;
  onUpdate: (update: Partial<TerminalThemeSettings>) => void;
}) {
  const [terminalSchemeQuery, setTerminalSchemeQuery] = useState("");
  const [terminalSchemeTone, setTerminalSchemeTone] =
    useState<"all" | TerminalColorSchemeTone>("all");
  // 配色方案数据（约 280KB / 531 项）已拆为独立 chunk。进入本页时主动加载，
  // 加载完成前只渲染轻量状态，避免设置页打开瞬间同步铺开大列表。
  const [schemesReady, setSchemesReady] = useState(() => isTerminalColorSchemesReady());
  const [schemesLoadError, setSchemesLoadError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const unsubscribe = onTerminalColorSchemesReady(() => {
      if (active) {
        setSchemesReady(true);
        setSchemesLoadError(null);
      }
    });
    void loadTerminalColorSchemes().catch((error) => {
      if (active) {
        setSchemesLoadError(formatError(error));
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  const allTerminalColorSchemes = useMemo(
    () => (schemesReady ? getTerminalColorSchemes() : []),
    [schemesReady],
  );
  const selectedScheme = useMemo(
    () => getTerminalColorScheme(settings.scheme),
    [settings.scheme, schemesReady],
  );
  const filteredTerminalColorSchemes = useMemo(() => {
    const query = terminalSchemeQuery.trim().toLowerCase();

    return allTerminalColorSchemes.filter((scheme) => {
      const matchesQuery =
        !query ||
        [scheme.name, scheme.id, scheme.source].some((value) =>
          value.toLowerCase().includes(query),
        );
      const matchesTone =
        terminalSchemeTone === "all" ||
        getTerminalColorSchemeTone(scheme) === terminalSchemeTone;

      return matchesQuery && matchesTone;
    });
  }, [allTerminalColorSchemes, terminalSchemeQuery, terminalSchemeTone]);

  const schemePageSize = 36;
  const [visibleSchemeCount, setVisibleSchemeCount] = useState(schemePageSize);
  const schemeListRef = useRef<HTMLDivElement | null>(null);
  const schemeSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVisibleSchemeCount(schemePageSize);
  }, [schemePageSize, terminalSchemeQuery, terminalSchemeTone]);

  useEffect(() => {
    const total = filteredTerminalColorSchemes.length;
    const root = schemeListRef.current?.closest(".settings-content") ?? null;
    const node = schemeSentinelRef.current;
    if (!node) {
      return;
    }
    // observer 只在筛选结果变化时重建一次，不随 visibleSchemeCount 变化重建。
    // 这样每次翻页用的是同一个 observer，不会因重建导致首帧回调连环触发，
    // 进而避免打开终端配色瞬间把 531 张卡片几乎同步铺开（"打开就卡"）。
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        // 首帧防误触发：列表刚挂载时布局未稳定，sentinel 可能短暂落入
        // rootMargin 内。仅当 sentinel 实际位于 root 下边界附近时才加载下一批，
        // 避免打开瞬间一次性铺开全部卡片。
        const rootRect = entry.rootBounds;
        if (rootRect) {
          const distance = entry.boundingClientRect.top - rootRect.bottom;
          if (distance > 0 && distance > rootRect.height) {
            return;
          }
        }
        setVisibleSchemeCount((prev) =>
          prev >= total ? prev : Math.min(prev + schemePageSize, total),
        );
      },
      { root, rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [filteredTerminalColorSchemes.length, schemePageSize]);

  return (
    <section className="settings-page-section terminal-theme-section">
      <header className="settings-section-head settings-section-head-row">
        <span>
          <h1>{t("终端配色", "Terminal colors")}</h1>
          <p>{t("选择终端 surface 的 ANSI 配色方案，不改变整个应用主题。", "Choose an ANSI color scheme for terminals only.")}</p>
        </span>
        <Tooltip label={t("自定义方案后续接入", "Custom schemes coming later")}>
          <button className="settings-action-button" type="button" disabled>
            <Plus className="ui-icon" aria-hidden="true" />
            <span>{t("新增", "New")}</span>
          </button>
        </Tooltip>
      </header>

      <div className="terminal-scheme-toolbar">
        <div className="terminal-scheme-tools">
          <label className="terminal-scheme-search">
            <Search className="ui-icon" aria-hidden="true" />
            <input
              type="search"
              value={terminalSchemeQuery}
              aria-label={t("搜索终端配色方案", "Search terminal colors")}
              placeholder={t("搜索配色方案", "Search schemes")}
              onChange={(event) => setTerminalSchemeQuery(event.currentTarget.value)}
            />
          </label>
          <SegmentedControl
            value={terminalSchemeTone}
            options={[
              { value: "all", label: t("全部", "All") },
              { value: "dark", label: t("暗色", "Dark"), icon: Moon },
              { value: "light", label: t("亮色", "Light"), icon: Sun },
            ]}
            onChange={setTerminalSchemeTone}
          />
        </div>
        <span className="terminal-scheme-count">
          {schemesReady
            ? `${filteredTerminalColorSchemes.length.toString()} / ${allTerminalColorSchemes.length.toString()}`
            : t("加载中", "Loading")}
        </span>
      </div>

      <div ref={schemeListRef} className="terminal-scheme-list" aria-label={t("终端配色方案", "Terminal schemes")}>
        {schemesLoadError ? (
          <div className="terminal-scheme-empty" role="status">
            {t("配色方案加载失败：", "Could not load schemes: ")}{schemesLoadError}
          </div>
        ) : !schemesReady ? (
          <div className="terminal-scheme-empty" role="status">
            {t("正在加载配色方案...", "Loading schemes…")}
          </div>
        ) : filteredTerminalColorSchemes.length > 0 ? (
          <>
            {filteredTerminalColorSchemes.slice(0, visibleSchemeCount).map((scheme) => (
              <button
                className={`terminal-scheme-card ${
                  settings.scheme === scheme.id ? "active" : ""
                }`}
                key={scheme.id}
                type="button"
                aria-pressed={settings.scheme === scheme.id}
                onClick={() => onUpdate({ scheme: scheme.id })}
                style={{
                  "--terminal-scheme-bg": scheme.theme.background,
                  "--terminal-scheme-fg": scheme.theme.foreground,
                } as CSSProperties}
              >
                <span className="terminal-scheme-preview">
                  <span className="terminal-scheme-prompt">{scheme.name}</span>
                  <span className="terminal-scheme-command">$ ls --color</span>
                </span>
                <span className="terminal-scheme-meta">
                  <strong>{scheme.name}</strong>
                  <small>{scheme.source}</small>
                </span>
                <span className="terminal-scheme-swatches" aria-hidden="true">
                  {getTerminalAnsiSwatches(scheme).map((color, index) => (
                    <span
                      key={`${scheme.id}-${color}-${index.toString()}`}
                      style={{ "--terminal-swatch": color } as CSSProperties}
                    />
                  ))}
                </span>
                {settings.scheme === scheme.id ? (
                  <span className="terminal-scheme-check" aria-hidden="true">
                    <Check className="ui-icon" />
                  </span>
                ) : null}
              </button>
            ))}
            {visibleSchemeCount < filteredTerminalColorSchemes.length ? (
              <div ref={schemeSentinelRef} className="terminal-scheme-sentinel" aria-hidden="true" />
            ) : null}
          </>
        ) : (
          <div className="terminal-scheme-empty" role="status">
            {t("未找到匹配的配色方案。", "No matching schemes.")}
          </div>
        )}
      </div>

      <footer className="terminal-scheme-actions">
        <span>
          {t("当前方案：", "Current scheme:")}<strong>{selectedScheme.name}</strong>
        </span>
        <div>
          <button className="settings-action-button" type="button" disabled>
            <Save className="ui-icon" aria-hidden="true" />
            <span>{t("已保存", "Saved")}</span>
          </button>
          <button
            className="settings-action-button"
            type="button"
            onClick={() => onUpdate({ scheme: defaultSettings.terminalTheme.scheme })}
          >
            <Undo2 className="ui-icon" aria-hidden="true" />
            <span>{t("放弃更改", "Discard changes")}</span>
          </button>
        </div>
      </footer>
    </section>
  );
}
