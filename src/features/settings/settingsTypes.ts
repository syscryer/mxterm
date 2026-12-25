import { t, normalizeLanguage, type LanguagePreference } from "../../shared/i18n/language";
import type { CSSProperties } from "react";
import type {
  LocalTerminalProfileInput,
  LocalTerminalSettings,
} from "../terminal/localTerminalTypes";
import { defaultShortcutBindings } from "../shortcuts/shortcutRegistry";
import { normalizeShortcutBindings } from "../shortcuts/shortcutValidation";

import {
  defaultTerminalColorSchemeId,
  getTerminalColorScheme,
  type TerminalColorSchemeId,
} from "./terminalColorSchemes";

export type SettingsSectionId =
  | "basic"
  | "credentials"
  | "mcp"
  | "ai"
  | "security"
  | "sync"
  | "shortcuts"
  | "appearance"
  | "remoteDesktop"
  | "terminalTheme"
  | "localTerminal";
export type ThemeMode = "system" | "light" | "dark";
export type AccentColor = "blue" | "slate" | "emerald" | "amber" | "rose" | "violet" | "custom";
export type FontSettingMode = "preset" | "custom";
export type InterfaceDensity = "comfortable" | "compact";
export type IconSize = "small" | "medium" | "large";
export type WindowMaterialMode = "auto" | "mica" | "acrylic" | "micaAlt" | "macosGlass";
export type TerminalCursorStyle = "block" | "bar" | "underline";
export type FileTransferConflictPolicy = "ask" | "overwrite" | "skip" | "rename";
export type FileTransferTimestampFormat =
  | "yyyyMMddHHmm"
  | "yyyyMMdd-HHmm"
  | "yyyy-MM-dd-HHmm";
export type FileTransferConcurrency = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
export type TerminalFontPreset =
  | "cascadia-code"
  | "jetbrains-mono"
  | "fira-code"
  | "source-code-pro"
  | "iosevka"
  | "hack"
  | "noto-sans-mono";
export type UiFontPreset =
  | "system"
  | "segoe-ui"
  | "microsoft-yahei"
  | "noto-sans-sc";

export type RemoteFileOpenMode = "split" | "unified";

export interface BasicSettings {
  language: LanguagePreference;
  autoCheckAppUpdate: boolean;
  closeWindowToTray: boolean;
  filePanelFollowsActiveConnection: boolean;
  keepFailedTerminalTabs: boolean;
  reopenLastTerminal: boolean;
  remoteFileOpenMode: RemoteFileOpenMode;
  restoreWorkspaceOnLaunch: boolean;
  recentConnectionLimit: 5 | 10 | 15 | 20 | 30 | 50;
}

export interface AppearanceSettings {
  accentColor: AccentColor;
  accentColorCustom: string;
  cursorBlink: boolean;
  cursorStyle: TerminalCursorStyle;
  density: InterfaceDensity;
  iconSize: IconSize;
  rememberPaneWidths: boolean;
  terminalFontCustom: string;
  terminalFontMode: FontSettingMode;
  terminalFontPreset: TerminalFontPreset;
  terminalFontSize: 12 | 13 | 14 | 15 | 16;
  themeMode: ThemeMode;
  uiFontCustom: string;
  uiFontMode: FontSettingMode;
  uiFontPreset: UiFontPreset;
  uiFontSize: 12 | 13 | 14 | 15;
  windowMaterial: WindowMaterialMode;
}

export interface SecuritySettings {
  masterPasswordEnabled: boolean;
  allowPasswordReveal: boolean;
  autoLockMinutes: 0 | 5 | 15 | 30 | 60;
}

export interface TerminalThemeSettings {
  scheme: TerminalColorSchemeId;
}

export interface FileTransferSettings {
  compressDirectories: boolean;
  concurrentTransfers: FileTransferConcurrency;
  conflictPolicyDefault: FileTransferConflictPolicy;
  downloadRoot: string;
  groupBySession: boolean;
  keepArchives: boolean;
  timestampDirectory: boolean;
  timestampFormat: FileTransferTimestampFormat;
}

export interface ShortcutSettings {
  bindings: Record<string, string | null>;
}

export interface CommandSettings {
  recordTerminalInputHistory: boolean;
}

export interface AiSettings {
  runningSendBehavior: "queue" | "immediate";
}

export interface MxtermSettings {
  ai: AiSettings;
  appearance: AppearanceSettings;
  basic: BasicSettings;
  command: CommandSettings;
  fileTransfer: FileTransferSettings;
  localTerminal: LocalTerminalSettings;
  security: SecuritySettings;
  shortcuts: ShortcutSettings;
  terminalTheme: TerminalThemeSettings;
}

export const accentColorPresets: Array<{
  dark: string;
  label: string;
  light: string;
  value: Exclude<AccentColor, "custom" | "slate">;
}> = [
  { value: "blue", get label() { return t("蓝", "Blue"); }, light: "#2374C6", dark: "#73B7FF" },
  { value: "emerald", get label() { return t("绿", "Green"); }, light: "#168264", dark: "#57D8AE" },
  { value: "amber", get label() { return t("琥", "Amber"); }, light: "#C97A19", dark: "#FFBF66" },
  { value: "rose", get label() { return t("玫", "Rose"); }, light: "#C85F82", dark: "#FF9DB8" },
  { value: "violet", get label() { return t("紫", "Purple"); }, light: "#7460DE", dark: "#AC9CFF" },
];

const legacyAccentColors: Record<Extract<AccentColor, "slate">, { light: string; dark: string }> = {
  slate: { light: "#64748B", dark: "#94A3B8" },
};

export const uiFontPresets: Array<{
  label: string;
  stack: string;
  value: UiFontPreset;
}> = [
  {
    value: "system",
    get label() { return t("系统默认", "System default"); },
    stack: "system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif",
  },
  {
    value: "segoe-ui",
    label: "Segoe UI",
    stack: "\"Segoe UI Variable Text\", \"Segoe UI\", \"Microsoft YaHei UI\", system-ui, sans-serif",
  },
  {
    value: "microsoft-yahei",
    get label() { return t("微软雅黑", "Microsoft YaHei"); },
    stack: "\"Microsoft YaHei UI\", \"Microsoft YaHei\", \"Segoe UI\", sans-serif",
  },
  {
    value: "noto-sans-sc",
    label: "Noto Sans SC",
    stack: "\"Noto Sans SC\", \"Source Han Sans SC\", \"Microsoft YaHei UI\", sans-serif",
  },
];

export const terminalFontPresets: Array<{
  label: string;
  stack: string;
  value: TerminalFontPreset;
}> = [
  {
    value: "cascadia-code",
    label: "Cascadia Code",
    stack: "\"Cascadia Code\", \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "jetbrains-mono",
    label: "JetBrains Mono",
    stack: "\"JetBrains Mono\", \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "fira-code",
    label: "Fira Code",
    stack: "\"Fira Code\", \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "source-code-pro",
    label: "Source Code Pro",
    stack: "\"Source Code Pro\", \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "iosevka",
    label: "Iosevka",
    stack: "Iosevka, \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "hack",
    label: "Hack",
    stack: "Hack, \"Cascadia Mono\", Consolas, monospace",
  },
  {
    value: "noto-sans-mono",
    label: "Noto Sans Mono",
    stack: "\"Noto Sans Mono\", \"Cascadia Mono\", Consolas, monospace",
  },
];

export const defaultSettings: MxtermSettings = {
  ai: {
    runningSendBehavior: "queue",
  },
  basic: {
    language: "system",
    autoCheckAppUpdate: true,
    closeWindowToTray: true,
    filePanelFollowsActiveConnection: true,
    keepFailedTerminalTabs: true,
    reopenLastTerminal: false,
    remoteFileOpenMode: "split",
    restoreWorkspaceOnLaunch: true,
    recentConnectionLimit: 5,
  },
  fileTransfer: {
    conflictPolicyDefault: "ask",
    concurrentTransfers: 3,
    downloadRoot: "",
    groupBySession: true,
    keepArchives: false,
    compressDirectories: true,
    timestampDirectory: true,
    timestampFormat: "yyyyMMddHHmm",
  },
  localTerminal: {
    ctrlVPaste: true,
    defaultProfileId: null,
    hiddenProfileIds: [],
    customProfiles: [],
    reopenLastLocalWorkspace: true,
  },
  security: {
    masterPasswordEnabled: false,
    allowPasswordReveal: true,
    autoLockMinutes: 15,
  },
  shortcuts: {
    bindings: { ...defaultShortcutBindings },
  },
  command: {
    recordTerminalInputHistory: false,
  },
  appearance: {
    accentColor: "blue",
    accentColorCustom: "#2374C6",
    cursorBlink: true,
    cursorStyle: "block",
    density: "comfortable",
    iconSize: "medium",
    rememberPaneWidths: true,
    terminalFontCustom: "\"Cascadia Code\", \"Cascadia Mono\", Consolas, monospace",
    terminalFontMode: "preset",
    terminalFontPreset: "cascadia-code",
    terminalFontSize: 13,
    themeMode: "system",
    uiFontCustom: "\"Segoe UI Variable Text\", \"Segoe UI\", \"Microsoft YaHei UI\", system-ui, sans-serif",
    uiFontMode: "preset",
    uiFontPreset: "segoe-ui",
    uiFontSize: 14,
    windowMaterial: "auto",
  },
  terminalTheme: {
    scheme: defaultTerminalColorSchemeId,
  },
};

export function normalizeSettings(value: unknown): MxtermSettings {
  const record = isRecord(value) ? value : {};
  const ai = isRecord(record.ai) ? record.ai : {};
  const basic = isRecord(record.basic) ? record.basic : {};
  const fileTransfer = isRecord(record.fileTransfer) ? record.fileTransfer : {};
  const localTerminal = isRecord(record.localTerminal) ? record.localTerminal : {};
  const command = isRecord(record.command) ? record.command : {};
  const security = isRecord(record.security) ? record.security : {};
  const shortcuts = isRecord(record.shortcuts) ? record.shortcuts : {};
  const appearance = isRecord(record.appearance) ? record.appearance : {};
  const terminalTheme = isRecord(record.terminalTheme) ? record.terminalTheme : {};

  return {
    ai: {
      runningSendBehavior: normalizeOneOf(
        ai.runningSendBehavior,
        ["queue", "immediate"],
        defaultSettings.ai.runningSendBehavior,
      ),
    },
    basic: {
      language: normalizeLanguage(basic.language),
      autoCheckAppUpdate: normalizeBoolean(
        basic.autoCheckAppUpdate,
        defaultSettings.basic.autoCheckAppUpdate,
      ),
      closeWindowToTray: normalizeBoolean(
        basic.closeWindowToTray,
        defaultSettings.basic.closeWindowToTray,
      ),
      filePanelFollowsActiveConnection: normalizeBoolean(
        basic.filePanelFollowsActiveConnection,
        defaultSettings.basic.filePanelFollowsActiveConnection,
      ),
      keepFailedTerminalTabs: normalizeBoolean(
        basic.keepFailedTerminalTabs,
        defaultSettings.basic.keepFailedTerminalTabs,
      ),
      reopenLastTerminal: normalizeBoolean(
        basic.reopenLastTerminal,
        defaultSettings.basic.reopenLastTerminal,
      ),
      remoteFileOpenMode: normalizeOneOf(
        basic.remoteFileOpenMode,
        ["split", "unified"],
        defaultSettings.basic.remoteFileOpenMode,
      ),
      restoreWorkspaceOnLaunch: normalizeBoolean(
        basic.restoreWorkspaceOnLaunch,
        defaultSettings.basic.restoreWorkspaceOnLaunch,
      ),
      recentConnectionLimit: normalizeNumber(
        basic.recentConnectionLimit,
        [5, 10, 15, 20, 30, 50],
        defaultSettings.basic.recentConnectionLimit,
      ),
    },
    fileTransfer: {
      conflictPolicyDefault: normalizeOneOf(
        fileTransfer.conflictPolicyDefault,
        ["ask", "overwrite", "skip", "rename"],
        defaultSettings.fileTransfer.conflictPolicyDefault,
      ),
      concurrentTransfers: normalizeNumber(
        fileTransfer.concurrentTransfers,
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const,
        defaultSettings.fileTransfer.concurrentTransfers,
      ),
      downloadRoot: normalizePathInput(
        fileTransfer.downloadRoot,
        defaultSettings.fileTransfer.downloadRoot,
      ),
      groupBySession: normalizeBoolean(
        fileTransfer.groupBySession,
        defaultSettings.fileTransfer.groupBySession,
      ),
      compressDirectories: normalizeBoolean(
        fileTransfer.compressDirectories,
        defaultSettings.fileTransfer.compressDirectories,
      ),
      keepArchives: normalizeBoolean(
        fileTransfer.keepArchives,
        defaultSettings.fileTransfer.keepArchives,
      ),
      timestampDirectory: normalizeBoolean(
        fileTransfer.timestampDirectory,
        defaultSettings.fileTransfer.timestampDirectory,
      ),
      timestampFormat: normalizeOneOf(
        fileTransfer.timestampFormat,
        ["yyyyMMddHHmm", "yyyyMMdd-HHmm", "yyyy-MM-dd-HHmm"],
        defaultSettings.fileTransfer.timestampFormat,
      ),
    },
    localTerminal: {
      ctrlVPaste: normalizeBoolean(
        localTerminal.ctrlVPaste,
        defaultSettings.localTerminal.ctrlVPaste,
      ),
      defaultProfileId: normalizeOptionalString(
        localTerminal.defaultProfileId,
        defaultSettings.localTerminal.defaultProfileId,
      ),
      hiddenProfileIds: normalizeStringArray(localTerminal.hiddenProfileIds),
      customProfiles: normalizeLocalTerminalProfiles(localTerminal.customProfiles),
      reopenLastLocalWorkspace: normalizeBoolean(
        localTerminal.reopenLastLocalWorkspace,
        defaultSettings.localTerminal.reopenLastLocalWorkspace,
      ),
    },
    command: {
      recordTerminalInputHistory: normalizeBoolean(
        command.recordTerminalInputHistory,
        defaultSettings.command.recordTerminalInputHistory,
      ),
    },
    security: {
      masterPasswordEnabled: normalizeBoolean(
        security.masterPasswordEnabled,
        defaultSettings.security.masterPasswordEnabled,
      ),
      allowPasswordReveal: normalizeBoolean(
        security.allowPasswordReveal,
        defaultSettings.security.allowPasswordReveal,
      ),
      autoLockMinutes: normalizeNumber(
        security.autoLockMinutes,
        [0, 5, 15, 30, 60],
        defaultSettings.security.autoLockMinutes,
      ),
    },
    shortcuts: {
      bindings: normalizeShortcutBindings(
        shortcuts.bindings,
        defaultSettings.shortcuts.bindings,
      ),
    },
    appearance: {
      accentColor: normalizeOneOf(
        appearance.accentColor,
        ["blue", "slate", "emerald", "amber", "rose", "violet", "custom"],
        defaultSettings.appearance.accentColor,
      ),
      accentColorCustom: normalizeHexColor(
        appearance.accentColorCustom,
        defaultSettings.appearance.accentColorCustom,
      ),
      cursorBlink: normalizeBoolean(
        appearance.cursorBlink,
        defaultSettings.appearance.cursorBlink,
      ),
      cursorStyle: normalizeOneOf(
        appearance.cursorStyle,
        ["block", "bar", "underline"],
        defaultSettings.appearance.cursorStyle,
      ),
      density: normalizeOneOf(
        appearance.density,
        ["comfortable", "compact"],
        defaultSettings.appearance.density,
      ),
      iconSize: normalizeOneOf(
        appearance.iconSize,
        ["small", "medium", "large"],
        defaultSettings.appearance.iconSize,
      ),
      rememberPaneWidths: normalizeBoolean(
        appearance.rememberPaneWidths,
        defaultSettings.appearance.rememberPaneWidths,
      ),
      terminalFontCustom: normalizeFontFamilyInput(
        appearance.terminalFontCustom,
        defaultSettings.appearance.terminalFontCustom,
      ),
      terminalFontMode: normalizeOneOf(
        appearance.terminalFontMode,
        ["preset", "custom"],
        defaultSettings.appearance.terminalFontMode,
      ),
      terminalFontPreset: normalizeOneOf(
        appearance.terminalFontPreset,
        terminalFontPresets.map((preset) => preset.value),
        defaultSettings.appearance.terminalFontPreset,
      ),
      terminalFontSize: normalizeNumber(
        appearance.terminalFontSize,
        [12, 13, 14, 15, 16],
        defaultSettings.appearance.terminalFontSize,
      ),
      themeMode: normalizeOneOf(
        appearance.themeMode,
        ["system", "light", "dark"],
        defaultSettings.appearance.themeMode,
      ),
      uiFontCustom: normalizeFontFamilyInput(
        appearance.uiFontCustom,
        defaultSettings.appearance.uiFontCustom,
      ),
      uiFontMode: normalizeOneOf(
        appearance.uiFontMode,
        ["preset", "custom"],
        defaultSettings.appearance.uiFontMode,
      ),
      uiFontPreset: normalizeOneOf(
        appearance.uiFontPreset,
        uiFontPresets.map((preset) => preset.value),
        defaultSettings.appearance.uiFontPreset,
      ),
      uiFontSize: normalizeNumber(
        appearance.uiFontSize,
        [12, 13, 14, 15],
        defaultSettings.appearance.uiFontSize,
      ),
      windowMaterial: normalizeOneOf(
        appearance.windowMaterial,
        ["auto", "mica", "acrylic", "micaAlt", "macosGlass"],
        defaultSettings.appearance.windowMaterial,
      ),
    },
    terminalTheme: {
      // 仅校验为非空字符串，不依赖完整配色列表（列表已拆为按需加载的独立
      // chunk，规范化阶段尚未就绪）。无效/不存在的 id 在运行时由
      // getTerminalColorScheme 兜底回退到默认方案，不会导致渲染异常。
      scheme:
        typeof terminalTheme.scheme === "string" && terminalTheme.scheme.trim().length > 0
          ? terminalTheme.scheme
          : defaultSettings.terminalTheme.scheme,
    },
  };
}

export function resolveSettingsStyle(settings: MxtermSettings): CSSProperties {
  const accent = resolveAccentColors(settings.appearance);
  const terminalScheme = getTerminalColorScheme(settings.terminalTheme.scheme);

  return {
    "--font-mono": resolveTerminalFontFamily(settings.appearance),
    "--font-ui": resolveUiFontFamily(settings.appearance),
    "--mx-primary-light": accent.light,
    "--mx-primary-dark": accent.dark,
    "--mx-settings-ui-font-size": `${settings.appearance.uiFontSize.toString()}px`,
    "--mx-terminal": terminalScheme.theme.background,
    "--mx-terminal-font-size": `${settings.appearance.terminalFontSize.toString()}px`,
    "--mx-ui-icon-size": iconSizeToPixels(settings.appearance.iconSize),
  } as CSSProperties;
}

export function resolveUiFontFamily(
  appearance: Pick<AppearanceSettings, "uiFontCustom" | "uiFontMode" | "uiFontPreset">,
) {
  if (appearance.uiFontMode === "custom") {
    return normalizeFontFamilyInput(
      appearance.uiFontCustom,
      defaultSettings.appearance.uiFontCustom,
    );
  }

  return (
    uiFontPresets.find((preset) => preset.value === appearance.uiFontPreset)?.stack ||
    defaultSettings.appearance.uiFontCustom
  );
}

export function resolveTerminalFontFamily(
  appearance: Pick<
    AppearanceSettings,
    "terminalFontCustom" | "terminalFontMode" | "terminalFontPreset"
  >,
) {
  if (appearance.terminalFontMode === "custom") {
    return normalizeFontFamilyInput(
      appearance.terminalFontCustom,
      defaultSettings.appearance.terminalFontCustom,
    );
  }

  return (
    terminalFontPresets.find((preset) => preset.value === appearance.terminalFontPreset)?.stack ||
    defaultSettings.appearance.terminalFontCustom
  );
}

export function resolveAccentColor(appearance: Pick<AppearanceSettings, "accentColor" | "accentColorCustom">) {
  return resolveAccentColors(appearance).light;
}

export function resolveAccentColors(
  appearance: Pick<AppearanceSettings, "accentColor" | "accentColorCustom">,
) {
  if (appearance.accentColor === "custom") {
    const light = normalizeHexColor(
      appearance.accentColorCustom,
      defaultSettings.appearance.accentColorCustom,
    );
    return {
      light,
      dark: createDarkAccentColor(light),
    };
  }

  const preset =
    accentColorPresets.find((item) => item.value === appearance.accentColor) ||
    legacyAccentColors[appearance.accentColor as keyof typeof legacyAccentColors];

  return preset || {
    light: defaultSettings.appearance.accentColorCustom,
    dark: createDarkAccentColor(defaultSettings.appearance.accentColorCustom),
  };
}

export function normalizeHexColor(value: unknown, fallback: string) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (short) {
    const [red, green, blue] = short[1].split("");
    return `#${red}${red}${green}${green}${blue}${blue}`.toUpperCase();
  }

  const full = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  return full ? `#${full[1].toUpperCase()}` : fallback;
}

export function createDarkAccentColor(lightHex: string) {
  const normalized = normalizeHexColor(lightHex, defaultSettings.appearance.accentColorCustom);
  const red = Number.parseInt(normalized.slice(1, 3), 16);
  const green = Number.parseInt(normalized.slice(3, 5), 16);
  const blue = Number.parseInt(normalized.slice(5, 7), 16);
  const boost = 0.24;
  const mix = (channel: number) => Math.round(channel + (255 - channel) * boost);

  return `#${[mix(red), mix(green), mix(blue)]
    .map((channel) => channel.toString(16).padStart(2, "0").toUpperCase())
    .join("")}`;
}

function iconSizeToPixels(size: IconSize) {
  if (size === "small") return "14px";
  if (size === "large") return "18px";
  return "16px";
}

function normalizeBoolean(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

export function normalizeFontFamilyInput(value: unknown, fallback: string) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim().replace(/[;{}\n\r\t]/g, " ");
  return trimmed.length > 0 && trimmed.length <= 180 ? trimmed : fallback;
}

function normalizePathInput(value: unknown, fallback: string) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim().replace(/[<>"|?*\n\r\t]/g, "");
  return trimmed.length <= 260 ? trimmed : fallback;
}

function normalizeOptionalString(value: unknown, fallback: string | null) {
  if (typeof value !== "string") {
    return fallback;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function normalizeStringArray(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizeLocalTerminalProfiles(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeLocalTerminalProfile(item))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
}

export function normalizeLocalTerminalProfileInput(
  value: unknown,
): LocalTerminalProfileInput | null {
  return normalizeLocalTerminalProfile(value);
}

function normalizeLocalTerminalProfile(value: unknown) {
  if (!isRecord(value)) {
    return null;
  }

  const name = typeof value.name === "string" ? value.name.trim() : "";
  const kind = typeof value.kind === "string" ? value.kind.trim() : "";
  const command = typeof value.command === "string" ? value.command.trim() : "";
  if (!name || !kind || !command) {
    return null;
  }

  const env = isRecord(value.env)
    ? Object.fromEntries(
        Object.entries(value.env)
          .filter(([, item]) => typeof item === "string")
          .map(([key, item]) => [key, (item as string).trim()]),
      )
    : {};

  return {
    id: typeof value.id === "string" ? value.id.trim() || undefined : undefined,
    name,
    kind,
    platform: typeof value.platform === "string" ? value.platform.trim() || "all" : "all",
    source: typeof value.source === "string" ? value.source.trim() || "custom" : "custom",
    command,
    args: Array.isArray(value.args)
      ? value.args.filter((item): item is string => typeof item === "string")
      : [],
    cwd: typeof value.cwd === "string" ? value.cwd.trim() || null : null,
    env,
    icon: typeof value.icon === "string" ? value.icon.trim() || "terminal-shell" : "terminal-shell",
    hidden: typeof value.hidden === "boolean" ? value.hidden : false,
    detected: typeof value.detected === "boolean" ? value.detected : false,
  };
}

function normalizeNumber<T extends number>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "number" && allowed.includes(value as T) ? (value as T) : fallback;
}

function normalizeOneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && allowed.includes(value as T) ? (value as T) : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
