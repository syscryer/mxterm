import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/features/terminal/terminalRecentOutput.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { TerminalRecentOutputStore } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("AI reads accepted output from its own tab on demand and closing the tab releases it", () => {
  const store = new TerminalRecentOutputStore();
  const local = store.sourceFor("local");
  const ssh = store.sourceFor("ssh");
  store.append("ssh", "\x1b]0;title\x07\x1b[32mhello\x1b[0m\r\n");
  store.append("local", "local output");
  assert.equal(ssh.read(), "hello\r\n");
  assert.equal(local.read(), "local output");
  store.retain(new Set(["local"]));
  assert.equal(ssh.read(), "");
  assert.equal(ssh.hasText(), false);
  assert.equal(local.read(), "local output");
});

test("availability changes only when the trimmed 12,000 character tail becomes empty or nonempty", () => {
  const store = new TerminalRecentOutputStore();
  const source = store.sourceFor("a");
  const changes = [];
  const stop = source.subscribe(() => changes.push(source.hasText()));
  store.append("a", " \t\r\n\x1b[0m");
  store.append("b", "background");
  assert.equal(source.hasText(), false);
  for (let i = 0; i < 10_000; i++) store.append("a", "output");
  assert.deepEqual(changes, [true]);
  store.append("a", " ".repeat(11_999));
  assert.equal(source.hasText(), true);
  store.append("a", "\n");
  assert.equal(source.read().trim(), "");
  store.append("a", "🪐");
  assert.deepEqual(changes, [true, false, true]);
  stop();
  store.append("a", "\r\n".repeat(12_000));
  assert.equal(source.hasText(), false);
  assert.equal(changes.length, 3);
});

test("mixed Unicode batches and oversized writes match the previous code-point tail", () => {
  const store = new TerminalRecentOutputStore();
  const source = store.sourceFor("a");
  let expected = "";
  for (const value of ["🪐".repeat(30_000), "x", "🪐中\n".repeat(3900), "ab".repeat(5000), "ß".repeat(13000)]) {
    store.append("a", value);
    expected = Array.from(expected + value).slice(-12_000).join("");
    assert.equal(source.read(), expected);
  }
});

test("the workspace forwards both local and SSH batches without projecting output into React state", () => {
  const workspace = readFileSync(new URL("../src/features/layout/WorkspaceShell.tsx", import.meta.url), "utf8");
  assert.equal(workspace.match(/onRecentOutput=\{recentOutput\.append\}/g)?.length, 2);
  assert.doesNotMatch(workspace, /setTerminalRecentOutputByTabId|recentOutput\.read\(/);
  const panel = readFileSync(new URL("../src/features/ai/AiAssistantPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /active && contextMenuOpen \? recentTerminalOutput : null/);
  assert.match(panel, /agentModeEnabled && !current\.streamState\?\.request\s*\? recentTerminalOutput\?\.read\(\)/);
});
