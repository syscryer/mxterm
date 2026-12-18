import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// Exercise the workspace handlers without loading Monaco or starting a desktop webview.
const source = readFileSync(new URL("../src/features/layout/WorkspaceShell.tsx", import.meta.url), "utf8");
const file = ts.createSourceFile("WorkspaceShell.tsx", source, ts.ScriptTarget.Latest, true);
const workspace = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "WorkspaceShell");
const handlers = ["saveRemoteFile", "updateRemoteFileTab", "handleRemoteFileChange", "isRemoteFileConflict"];
const declarations = [...workspace.body.statements, ...file.statements]
  .filter((node) => ts.isFunctionDeclaration(node) && handlers.includes(node.name?.text))
  .map((node) => node.getText(file));
assert.equal(declarations.length, handlers.length);
const { outputText } = ts.transpileModule(`
  export function bind(remoteFileTabs, setRemoteFileTabs, savingRemoteFilesRef, remoteFileWrite, setPendingRemoteFileConflict) {
    const hasTauriRuntime = () => true;
    const triggerRemoteFileRefresh = () => {};
    const remotePathParent = () => "/";
    const formatError = (error) => error.message;
    ${declarations.join("\n")}
    return { saveRemoteFile, handleRemoteFileChange };
  }
`, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { bind } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function editor() {
  let tabs = [{
    id: "file", connectionId: "connection", path: "/file",
    content: "A", savedContent: "", dirty: true, saveState: "dirty",
    metadata: { mtime: 1, size: 0 },
  }];
  const saving = { current: new WeakSet() };
  const writes = [];
  let conflict;
  function render() {
    return bind(tabs, (update) => { tabs = update(tabs); }, saving, (input) => {
      return new Promise((resolve, reject) => writes.push({ input, resolve, reject }));
    }, (metadata) => { conflict = metadata; });
  }
  return {
    get tab() { return tabs[0]; },
    get conflict() { return conflict; },
    writes,
    render,
    edit: (content) => render().handleRemoteFileChange("file", content),
    save: (overwrite) => render().saveRemoteFile("file", overwrite),
    replace: (tab) => { tabs = [tab]; },
  };
}

test("edits during a save remain dirty and the next save uses the acknowledged metadata", async () => {
  const e = editor();
  const { saveRemoteFile } = e.render();
  const first = saveRemoteFile("file");
  await saveRemoteFile("file");
  e.edit("AB");
  assert.equal(e.tab.saveState, "saving");
  await e.save();
  assert.equal(e.writes.length, 1);
  assert.equal(e.writes[0].input.content, "A");
  e.writes[0].resolve({ metadata: { mtime: 2, size: 1 } });
  await first;
  assert.equal(e.tab.content, "AB");
  assert.equal(e.tab.savedContent, "A");
  assert.equal(e.tab.dirty, true);
  assert.equal(e.tab.saveState, "dirty");

  const second = e.save();
  assert.deepEqual(e.writes[1].input, {
    connectionId: "connection", path: "/file", content: "AB", expectedMtime: 2, expectedSize: 1, overwrite: false,
  });
  e.writes[1].resolve({ metadata: { mtime: 3, size: 2 } });
  await second;
  assert.equal(e.tab.savedContent, "AB");
  assert.equal(e.tab.dirty, false);
  assert.equal(e.tab.saveState, "saved");
});

test("undo to the old version still needs close protection until the write settles", async () => {
  const e = editor();
  const pending = e.save();
  e.edit("");
  assert.equal(e.tab.dirty, true);
  e.writes[0].resolve({ metadata: { mtime: 2, size: 1 } });
  await pending;
  assert.equal(e.tab.dirty, true);
  assert.equal(e.tab.content, "");
  assert.equal(e.tab.savedContent, "A");
});

test("failed and conflicting writes preserve edits and allow an explicit overwrite", async () => {
  const e = editor();
  const pending = e.save();
  e.edit("AB");
  e.writes[0].reject(new Error("failed"));
  await pending;
  assert.equal(e.tab.saveState, "error");
  assert.equal(e.tab.dirty, true);
  const retry = e.save();
  e.writes[1].reject({ code: "remote_file_conflict", message: "conflict" });
  await retry;
  assert.equal(e.tab.saveState, "conflict");
  assert.equal(e.conflict, e.tab.metadata);
  assert.equal(e.tab.savedContent, "");
  const overwrite = e.save(true);
  assert.equal(e.writes[2].input.overwrite, true);
  assert.equal(e.writes[2].input.content, "AB");
  e.writes[2].resolve({ metadata: { mtime: 3, size: 2 } });
  await overwrite;
  assert.equal(e.tab.dirty, false);
});

test("a late response cannot update a reopened tab at the same path", async () => {
  const e = editor();
  const pending = e.save();
  const reopened = { ...e.tab, metadata: { ...e.tab.metadata }, content: "new", saveState: "dirty" };
  e.replace(reopened);
  const next = e.save();
  e.writes[0].resolve({ metadata: { mtime: 2, size: 1 } });
  await pending;
  assert.equal(e.tab.saveState, "saving");
  assert.equal(e.tab.savedContent, "");
  e.writes[1].resolve({ metadata: { mtime: 3, size: 3 } });
  await next;
  assert.equal(e.tab.savedContent, "new");
});
