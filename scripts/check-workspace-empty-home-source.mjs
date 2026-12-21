import assert from "node:assert/strict";
import ts from "typescript";
import { shouldSwitchAfterRdpClose } from "../src/features/layout/rdpSession.ts";
import { workspaceFunction } from "./workspace-source.mjs";

// Run the actual close handlers with in-memory session refs and record their
// navigation decisions. No WebView, native sessions or React mount required.
const handlers = [
  "removeRdpSessionsLocally",
  "removeVncSessionsLocally",
  "returnHomeWhenWorkspaceEmpty",
].map(workspaceFunction).join("\n");
const { outputText } = ts.transpileModule(`
  export function createHandlers({
    activeWorkspaceMode, activeConnectionId, activeVncSessionId, selectedRdpTabRef,
    rdpSessionsRef, vncSessionsRef, terminalTabsRef, localTerminalTabsRef,
    publishRdpSessions, setVncSessions, shouldSwitchAfterRdpClose,
    activateRdpSession, activateVncSession, activateTerminalTab, activateLocalTerminalTab,
    setActiveConnectionId, setActiveTabId, setActiveRdpSessionId, setActiveVncSessionId,
    setActiveLocalTerminalTabId, setActiveWorkspaceMode, setHomeActive,
  }) {
    ${handlers}
    return { removeRdpSessionsLocally, removeVncSessionsLocally, returnHomeWhenWorkspaceEmpty };
  }
`, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { createHandlers } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function exercise(mode, remaining) {
  const closing = { id: "closing", connectionId: "first" };
  const other = { id: "other", connectionId: "second" };
  const sessions = (kind) => ({ current: [
    ...(mode === kind ? [closing] : []),
    ...(remaining === kind ? [other] : []),
  ] });
  const rdpSessionsRef = sessions("rdp");
  const vncSessionsRef = sessions("vnc");
  const changes = {};
  const record = (field) => (value) => { changes[field] = value; };
  const activate = (kind) => (session) => {
    assert.equal(session.id, other.id);
    changes.mode = kind;
  };
  const workspace = createHandlers({
    activeWorkspaceMode: mode,
    activeConnectionId: closing.connectionId,
    activeVncSessionId: mode === "vnc" ? closing.id : null,
    selectedRdpTabRef: { current: mode === "rdp" ? closing.id : null },
    rdpSessionsRef, vncSessionsRef,
    terminalTabsRef: sessions("ssh"),
    localTerminalTabsRef: sessions("local"),
    publishRdpSessions: (next) => { rdpSessionsRef.current = next; },
    setVncSessions: (update) => { vncSessionsRef.current = update(vncSessionsRef.current); },
    shouldSwitchAfterRdpClose,
    activateRdpSession: activate("rdp"),
    activateVncSession: activate("vnc"),
    activateTerminalTab: activate("ssh"),
    activateLocalTerminalTab: activate("local"),
    setActiveConnectionId: record("connection"),
    setActiveTabId: record("ssh"),
    setActiveRdpSessionId: record("rdp"),
    setActiveVncSessionId: record("vnc"),
    setActiveLocalTerminalTabId: record("local"),
    setActiveWorkspaceMode: record("mode"),
    setHomeActive: record("home"),
  });
  if (mode === "rdp") workspace.removeRdpSessionsLocally([closing.id]);
  else workspace.removeVncSessionsLocally([closing.id]);
  const current = mode === "rdp" ? rdpSessionsRef.current : vncSessionsRef.current;
  assert.deepEqual(current, remaining === mode ? [other] : []);
  if (remaining) {
    assert.equal(changes.mode, remaining, `Closing ${mode} should activate the remaining ${remaining} session`);
    if (mode === "vnc" && remaining === "vnc") {
      assert.equal(changes.vnc, other.id);
      assert.equal(changes.connection, other.connectionId);
    }
    workspace.returnHomeWhenWorkspaceEmpty();
    assert.notEqual(changes.home, true, `A remaining ${remaining} session must prevent returning Home`);
    assert.equal(changes.mode, remaining);
  } else {
    assert.deepEqual(changes, {
      connection: null, ssh: null, rdp: null, vnc: null, local: null, mode: "home", home: true,
    }, `Closing the last ${mode} session should clear active IDs and return Home`);
  }
}

for (const mode of ["rdp", "vnc"]) {
  for (const remaining of [null, "rdp", "vnc", "ssh", "local"]) exercise(mode, remaining);
}
console.log("Workspace empty-home source check passed.");
