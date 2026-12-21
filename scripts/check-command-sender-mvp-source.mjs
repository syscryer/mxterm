import { readFileSync } from "node:fs";
import { workspaceFunction, workspaceShell } from "./workspace-source.mjs";

const appSelect = readFileSync("src/shared/ui/AppSelect.tsx", "utf8");
const appCss = readFileSync("src/styles/app.css", "utf8");
const send = workspaceFunction("sendCommandTextToTargets");
const panel = workspaceFunction("renderCommandSenderPanel");

for (const needle of [
  "terminalWrite",
  "CommandSenderDeliveryStatus",
  "CommandSenderTarget",
  "commandSenderOpen",
  "commandSenderTargets",
  "selectedCommandTargetKeys",
  "commandSenderInput",
  "commandHistoryEntries",
  "commandHistoryList(",
  "commandHistoryRecord(",
  "commandSenderRisky",
  "sendCommandToTargets",
  "buildCommandSenderTargets",
  "terminalWrite(target.sessionId, payload)",
  "activateCommandSenderTarget",
  "command-sender-toggle",
  "terminal-subtab-actions",
  "terminal-subtab-panel-toggle",
  "PanelRightOpen",
  "command-sender-panel",
  "命令操作台",
  "Command Sender",
  "发送并回车",
  "发送不回车",
  "未发送",
  "已写入",
  "发送失败",
]) {
  if (!workspaceShell.includes(needle)) {
    throw new Error(`WorkspaceShell is missing Command Sender contract: ${needle}`);
  }
}

for (const needle of [
  ".command-sender-panel",
  ".command-sender-console",
  ".command-sender-target",
  ".command-sender-target.selected",
  ".command-sender-toggle.active",
  ".terminal-subtab-actions",
  ".terminal-subtab-panel-toggle",
  ".command-sender-actions",
  ".command-sender-risk-warning",
]) {
  if (!appCss.includes(needle)) {
    throw new Error(`app.css is missing Command Sender styles: ${needle}`);
  }
}

if (/\.command-sender-toggle[^{]*\{(?:(?!\n\})[\s\S])*margin-left:\s*auto;/.test(appCss)) {
  throw new Error("Command Sender toggle must not be pushed to the far edge over the right-panel expand button.");
}

// The scrollable list takes the remaining space, keeping the controls on the right.
if (!/\.workbench-tab-scroll-list\s*\{[^}]*flex:\s*1 1 auto;/.test(appCss) ||
    !/\.terminal-subtab-actions\s*\{[^}]*flex:\s*0 0 auto;/.test(appCss)) {
  throw new Error("Terminal subtab action group should own the far-right alignment.");
}

if (/right-collapse-button-floating/.test(workspaceShell) || /\.right-collapse-button-floating/.test(appCss)) {
  throw new Error("Right pane expand button should live in the terminal toolbar action group, not as a floating overlay.");
}

for (const needle of [
  ".app-select-menu::-webkit-scrollbar",
  ".app-select-menu::-webkit-scrollbar-button",
  ".app-select-menu::-webkit-scrollbar-thumb",
  ".app-select-menu::-webkit-scrollbar-thumb:active",
  "scrollbar-color: color-mix(in srgb, var(--mx-subtle)",
]) {
  if (!appCss.includes(needle)) {
    throw new Error(`AppSelect portal menu is missing shared scrollbar styling: ${needle}`);
  }
}

if (/syncInput|同步输入中：/.test(workspaceShell)) {
  throw new Error("Command Sender MVP must not implement real Sync Input behavior.");
}

for (const needle of [
  "menuMinWidth?: number",
  "optionCount: number",
  "menuChromeHeight",
  "menuBorderY",
  "optionCount * optionHeight + menuChromeHeight",
  "handleMenuWheel",
  "onWheel={handleMenuWheel}",
  "menuMinWidth={176}",
]) {
  const source = needle === "menuMinWidth={176}" ? panel : appSelect;
  if (!source.includes(needle)) {
    throw new Error(`Command Sender compact selects must support wider menus: ${needle}`);
  }
}

if (!/function handleMenuWheel\(event: ReactWheelEvent<HTMLDivElement>\)[\s\S]*scrollTop[\s\S]*event\.deltaY[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);/.test(appSelect)) {
  throw new Error("Command Sender AppSelect menus must keep wheel scrolling usable inside modal scroll locks.");
}

const toolbar = workspaceShell.match(
  /<nav\s+className=\{`terminal-subtabs\b(?:(?!<\/nav>)[\s\S])*?<\/nav>/,
)?.[0];
const actions = toolbar?.match(/<div className="terminal-subtab-actions">[\s\S]*?<\/div>/)?.[0];
if (!actions || !toolbar.includes('className="workbench-tab-scroll-list"')) {
  throw new Error("Terminal subtabs must contain a scrolling tab list and a separate action group.");
}

const buttons = actions.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
const sender = buttons.find((button) => button.includes("command-sender-toggle"));
if (!sender?.includes("<Send ") || sender.includes("<Clipboard ") || !sender.includes("onClick={openCommandSender}")) {
  throw new Error("The terminal action group must open Command Sender with the send icon.");
}

const toggle = buttons.find((button) => button.includes("terminal-subtab-panel-toggle"));
if (!toggle?.includes("setRightPaneCollapsed((collapsed) => !collapsed)") ||
    !/rightPaneCollapsed \? \(\s*<PanelRightOpen [^>]*\/>\s*\) : \(\s*<PanelRightClose /.test(toggle)) {
  throw new Error("The terminal action group must toggle the right pane and show the matching open/close icon.");
}

if (appSelect.includes("Math.max(50, optionCount * 34 + 16)")) {
  throw new Error("AppSelect menu height must account for menu border and padding to avoid fake scrollbars.");
}

if (workspaceShell.includes("commandSenderAppendEnter") || workspaceShell.includes("发送时追加回车")) {
  throw new Error("Command Sender must use explicit send buttons instead of an append-enter checkbox.");
}

const keyDown = workspaceFunction("handleCommandSenderInputKeyDown");
if (!keyDown.includes('(event.ctrlKey || event.metaKey) && event.key === "Enter"') ||
    !keyDown.includes("void sendCommandToTargets(true);") ||
    !panel.includes("onKeyDown={handleCommandSenderInputKeyDown}") ||
    !panel.includes("onClick={() => void sendCommandToTargets(true)}") ||
    !panel.includes("onClick={() => void sendCommandToTargets(false)}")) {
  throw new Error("Keep both send actions and the Ctrl/Cmd+Enter shortcut wired to Command Sender.");
}

if (send.includes("Promise.all") ||
    !/for \(const target of targets\)[\s\S]*?await terminalWrite\(target\.sessionId, payload\);[\s\S]*?successfulTargets\.push\(target\);/.test(send)) {
  throw new Error("Command Sender must await each target write before counting it as successful.");
}

if (!send.includes("const successCount = successfulTargets.length;") ||
    !/if \(successCount > 0 && historyCommand && hasTauriRuntime\(\)\) \{\s*try \{\s*const historyEntry = await commandHistoryRecord\(/.test(send) ||
    !send.includes('source: "command_sender"') || !send.includes("target_count: successCount")) {
  throw new Error("Command Sender must record history only for successful writes, with the actual target count.");
}

if (!/setCommandSenderLastSentLabel\([\s\S]*?if \(options\.clearInput \?\? true\) \{\s*clearCommandSenderInput\(\);/.test(send) ||
    !workspaceFunction("clearCommandSenderInput").includes('setCommandSenderInput("");')) {
  throw new Error("Command Sender must clear the input by default after a completed send attempt.");
}

console.log("Command Sender MVP source check passed.");
