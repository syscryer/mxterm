import { t } from "../../shared/i18n/language";
import type { ShortcutAction, ShortcutCategory } from "./shortcutTypes";

export const aiSendMessageShortcutActionId = "ai.sendMessage";

export const shortcutCategories: ShortcutCategory[] = [
  { id: "general", get label() { return t("通用", "General"); } },
  { id: "terminal", get label() { return t("终端", "Terminal"); } },
  { id: "search", get label() { return t("搜索", "Search"); } },
  { id: "tools", get label() { return t("工具", "Tools"); } },
];

export const shortcutActions: ShortcutAction[] = [
  {
    id: "connection.quickOpen",
    category: "general",
    get label() { return t("快速打开连接", "Quick connect"); },
    get description() { return t("打开连接搜索面板。", "Open the connection search panel."); },
    defaultBinding: "Ctrl+Shift+O",
    scope: "global",
    allowInTerminal: true,
  },
  {
    id: "settings.open",
    category: "general",
    get label() { return t("打开设置", "Open settings"); },
    get description() { return t("进入设置页面。", "Open Settings."); },
    defaultBinding: "Ctrl+,",
    scope: "global",
    allowInTerminal: true,
  },
  {
    id: "terminal.newTab",
    category: "terminal",
    get label() { return t("新建终端 Tab", "New terminal tab"); },
    get description() { return t("基于当前上下文新建 SSH 或本地终端 Tab。", "Open an SSH or local tab based on the current session."); },
    defaultBinding: "Ctrl+Shift+T",
    scope: "terminal",
    allowInTerminal: true,
  },
  {
    id: "terminal.closeTab",
    category: "terminal",
    get label() { return t("关闭当前终端 Tab", "Close terminal tab"); },
    get description() { return t("关闭当前活动的 SSH 或本地终端 Tab。", "Close the active SSH or local tab."); },
    defaultBinding: "Ctrl+Shift+W",
    scope: "terminal",
    allowInTerminal: true,
  },
  {
    id: "terminal.search.toggle",
    category: "search",
    get label() { return t("打开或关闭终端搜索", "Toggle terminal search"); },
    get description() { return t("切换当前终端的搜索条。", "Show or hide the search bar."); },
    defaultBinding: "Ctrl+Shift+F",
    scope: "terminal",
    allowInTerminal: true,
  },
  {
    id: "terminal.search.next",
    category: "search",
    get label() { return t("搜索下一个", "Find next"); },
    get description() { return t("跳转到当前终端搜索的下一个结果。", "Go to the next match."); },
    defaultBinding: "F3",
    scope: "terminal-search",
    allowInTerminal: true,
  },
  {
    id: "terminal.search.previous",
    category: "search",
    get label() { return t("搜索上一个", "Find previous"); },
    get description() { return t("跳转到当前终端搜索的上一个结果。", "Go to the previous match."); },
    defaultBinding: "Shift+F3",
    scope: "terminal-search",
    allowInTerminal: true,
  },
  {
    id: aiSendMessageShortcutActionId,
    category: "tools",
    get label() { return t("发送 AI 消息", "Send AI message"); },
    get description() { return t("在 AI 对话输入框中发送当前问题。", "Send the current question in chat."); },
    defaultBinding: "Enter",
    scope: "workspace",
    allowInTerminal: false,
  },
  {
    id: "commandSender.toggle",
    category: "tools",
    get label() { return t("打开或关闭 Command Sender", "Toggle command sender"); },
    get description() { return t("切换命令发送面板。", "Show or hide the command sender."); },
    defaultBinding: "Ctrl+Shift+K",
    scope: "workspace",
    allowInTerminal: true,
  },
];

export const defaultShortcutBindings: Record<string, string | null> = Object.fromEntries(
  shortcutActions.map((action) => [action.id, action.defaultBinding]),
);

export function getShortcutAction(actionId: string) {
  return shortcutActions.find((action) => action.id === actionId) || null;
}

export function resolveShortcutBindingById(
  bindings: Record<string, string | null | undefined>,
  actionId: string,
) {
  const action = getShortcutAction(actionId);
  return action ? resolveShortcutBinding(bindings, action) : null;
}

export function resolveShortcutBinding(
  bindings: Record<string, string | null | undefined>,
  action: ShortcutAction,
) {
  return Object.prototype.hasOwnProperty.call(bindings, action.id)
    ? bindings[action.id] ?? null
    : action.defaultBinding;
}
