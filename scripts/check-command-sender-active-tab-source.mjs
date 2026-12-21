import assert from "node:assert/strict";
import { workspaceFunction } from "./workspace-source.mjs";

const sync = workspaceFunction("syncCommandSenderTargetTab");
assert.match(sync, /setCommandSenderTargetTabByConnectionId\([\s\S]*?\[connectionId\]: tabId/);
assert.match(sync, /setSelectedCommandTargetKeys\([\s\S]*?keyConnectionId === connectionId \? commandSenderTargetKey\(connectionId, tabId\) : key/);

const focus = workspaceFunction("focusTerminalSplitPane");
assert.match(workspaceFunction("activateTerminalSplitTab"), /focusTerminalSplitPane\(nextPane\.id\)/);

for (const [kind, suffix, connectionId, activation] of [
  ["ssh", "TerminalTab", "tab.connectionId", "rememberActiveTab(tab);"],
  ["local", "LocalTerminalTab", "localCommandSenderTargetId", "setActiveLocalTerminalTabId(tab.id);"],
]) {
  const activate = workspaceFunction("activate" + suffix);
  const standalone = workspaceFunction("activateStandalone" + suffix);
  assert.ok(activate.includes('findTerminalSplitPaneByBinding(terminalSplitLayout, { kind: "' + kind + '", tabId: tab.id })'));
  assert.match(activate, /if \(pane\) \{\s*activateTerminalSplitTab\(pane\.id\);\s*return;\s*\}/);
  assert.ok(activate.includes("activateStandalone" + suffix + "(tab);"));

  const update = "syncCommandSenderTargetTab(" + connectionId + ", tab.id);";
  assert.ok(standalone.includes(activation) && standalone.indexOf(update) > standalone.indexOf(activation),
    kind + " standalone activation must sync the Command Sender target");
  const select = kind === "ssh" ? "setActiveTabId(tab.id);" : activation;
  assert.ok(focus.includes(select) && focus.slice(focus.indexOf(select) + select.length).trimStart().startsWith(update),
    kind + " split pane focus must sync the Command Sender target");
}

console.log("Command Sender active-tab source check passed.");
