import assert from "node:assert/strict";
import test from "node:test";
import { RemoteFileDocument } from "../src/features/editor/remoteFileDocument.ts";
import { createRemoteFileEditorActions } from "../src/features/editor/remoteFileEditorActions.ts";
import { createRemoteFileTabRename, remoteFileTabId } from "../src/features/files/remoteFileActions.ts";

function editor(initial = "A") {
  let tabs = [];
  const writes = [];
  const reads = [];
  let conflict;
  let fullReads = 0;
  let notifications = 0;
  function render() {
    return createRemoteFileEditorActions({
      tabs,
      setTabs(update) {
        const previous = tabs[0]?.document;
        tabs = update(tabs);
        if (previous !== tabs[0]?.document) previous?.dispose();
      },
      read: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
      write: (input) => new Promise((resolve, reject) => writes.push({ input, resolve, reject })),
      onSaved() {},
      onConflict(metadata) { conflict = metadata; },
      formatError: (error) => error.message,
    });
  }
  function reopen(saved = "") {
    tabs[0]?.document.dispose();
    const loading = saved === null;
    tabs = [{
      id: "file", connectionId: "connection", path: "/file",
      document: new RemoteFileDocument(saved ?? ""), dirty: false,
      saveState: loading ? "loading" : "ready",
      metadata: loading ? null : { mtime: 1, size: saved.length },
    }];
  }
  function edit(content, version) {
    const { document } = tabs[0];
    const model = document.getOrCreateModel((text) => ({
      text, version: 1, disposed: false,
      getAlternativeVersionId() { return this.version; },
      getValueLength() { return this.text.length; },
      getValue(_, preserveBOM) {
        assert.equal(preserveBOM, true);
        fullReads++;
        return this.text;
      },
      pushStackElement() {},
      dispose() { this.disposed = true; },
    }));
    model.text = content;
    model.version = version ?? model.version + 1;
    document.onEdit((dirty) => {
      notifications++;
      render().handleRemoteFileChange(document, dirty);
    });
  }
  reopen();
  if (initial) edit(initial);
  return {
    get tab() { return tabs[0]; },
    get conflict() { return conflict; },
    get fullReads() { return fullReads; },
    get notifications() { return notifications; },
    writes, reads, render, edit, reopen,
    save: (overwrite) => render().saveRemoteFile("file", overwrite),
    reload: () => render().reloadRemoteFile("file"),
    load: () => render().loadRemoteFileTab(tabs[0]),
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
  e.writes[0].resolve({ mtime: 2, size: 1 });
  await first;
  assert.equal(e.tab.document.model.text, "AB");
  assert.equal(e.tab.document.savedContent, "A");
  assert.equal(e.tab.dirty, true);
  assert.equal(e.tab.saveState, "dirty");

  const second = e.save();
  assert.deepEqual(e.writes[1].input, {
    connectionId: "connection", path: "/file", content: "AB", expectedMtime: 2, expectedSize: 1, overwrite: false,
  });
  e.writes[1].resolve({ mtime: 3, size: 2 });
  await second;
  assert.equal(e.tab.document.savedContent, "AB");
  assert.equal(e.tab.dirty, false);
  assert.equal(e.tab.saveState, "saved");
});

test("undo to the old version still needs close protection until the write settles", async () => {
  const e = editor();
  const pending = e.save();
  e.edit("", 1);
  assert.equal(e.tab.dirty, true);
  e.writes[0].resolve({ mtime: 2, size: 1 });
  await pending;
  assert.equal(e.tab.dirty, true);
  assert.equal(e.tab.document.model.text, "");
  assert.equal(e.tab.document.savedContent, "A");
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
  assert.equal(e.tab.document.savedContent, "");
  const overwrite = e.save(true);
  assert.equal(e.writes[2].input.overwrite, true);
  assert.equal(e.writes[2].input.content, "AB");
  e.writes[2].resolve({ mtime: 3, size: 2 });
  await overwrite;
  assert.equal(e.tab.dirty, false);
});

test("a late response cannot update a reopened tab at the same path", async () => {
  const e = editor();
  const pending = e.save();
  e.reopen();
  e.edit("new");
  const next = e.save();
  e.writes[0].resolve({ mtime: 2, size: 1 });
  await pending;
  assert.equal(e.tab.saveState, "saving");
  assert.equal(e.tab.document.savedContent, "");
  e.writes[1].resolve({ mtime: 3, size: 3 });
  await next;
  assert.equal(e.tab.document.savedContent, "new");
});

test("typing in a 2 MiB model sends only dirty transitions and reads one snapshot at save", async () => {
  const e = editor(null);
  const original = "x".repeat(2 * 1024 * 1024);
  e.reopen(original);
  for (let i = 1; i <= 1000; i++) e.edit(original + i);
  assert.equal(e.fullReads, 0);
  assert.equal(e.notifications, 1);
  const save = e.save();
  e.writes[0].resolve({ mtime: 2, size: original.length + 4 });
  await save;
  assert.equal(e.fullReads, 1);
  e.edit(original, 1);
  assert.equal(e.tab.dirty, true);
  e.edit(original + 1000, 1001);
  assert.equal(e.tab.dirty, false);
  assert.equal(e.fullReads, 1);
});

test("retyping the baseline settles after a pause, and disposing cancels comparisons", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const e = editor();
  e.edit("");
  assert.equal(e.tab.dirty, true);
  t.mock.timers.tick(300);
  assert.equal(e.tab.dirty, false);
  assert.equal(e.fullReads, 1);
  e.edit("B");
  e.edit("");
  const model = e.tab.document.model;
  e.reopen();
  t.mock.timers.tick(300);
  assert.equal(model.disposed, true);
  assert.equal(e.fullReads, 1);
});

test("same-length edits made during a write use the actual submitted baseline", async () => {
  const e = editor();
  const save = e.save();
  e.edit("B");
  e.writes[0].resolve({ mtime: 2, size: 1 });
  await save;
  assert.equal(e.tab.dirty, true);
  const model = e.tab.document.model;
  e.render().discardRemoteFileChanges("file");
  assert.equal(e.tab.document.savedContent, "A");
  assert.equal(e.tab.dirty, false);
  assert.equal(model.disposed, true);
});

const success = {
  content: "loaded", metadata: { mtime: 2, size: 6 }, editable: true, is_binary: false, encoding: "utf-8",
};

test("failed or non-editable reads never expose an editable document and can retry", async () => {
  const e = editor(null);
  e.reopen(null);
  const initial = e.load();
  e.reads[0].reject(new Error("too large"));
  await initial;
  assert.equal(e.tab.error, "too large");
  for (const patch of [{ is_binary: true }, { editable: false }, { encoding: "other" }]) {
    const retry = e.reload();
    e.reads.at(-1).resolve({ ...success, ...patch });
    await retry;
    assert.equal(e.tab.saveState, "read-error");
    assert.equal(e.tab.metadata, null);
    assert.equal(e.tab.document.model, null);
  }
  const retry = e.reload();
  e.reads.at(-1).resolve(success);
  await retry;
  assert.equal(e.tab.document.savedContent, "loaded");
  assert.equal(e.tab.saveState, "ready");
});

test("failed reload keeps edits and metadata but blocks writes until recovery", async () => {
  const e = editor();
  const previous = e.tab;
  const reload = e.reload();
  await e.save();
  e.reads[0].reject(new Error("failed"));
  await reload;
  assert.equal(e.tab.saveState, "read-error");
  assert.equal(e.tab.dirty, true);
  assert.equal(e.tab.document.model.text, "A");
  assert.equal(e.tab.metadata, previous.metadata);
  await e.save(true);
  assert.equal(e.writes.length, 0);
  const retry = e.reload();
  e.reads[1].resolve(success);
  await retry;
  assert.equal(previous.document.model, null);
  assert.equal(e.tab.document.savedContent, "loaded");
});

test("deferred comparison cannot clear a read error", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const e = editor();
  e.edit("");
  const reload = e.reload();
  e.reads[0].reject(new Error("failed"));
  await reload;
  t.mock.timers.tick(300);
  assert.equal(e.tab.dirty, false);
  assert.equal(e.tab.saveState, "read-error");
});

test("late reads and conflicts cannot affect a replacement document", async () => {
  const e = editor();
  const save = e.save();
  e.reopen(null);
  const read = e.load();
  e.reopen("new");
  e.writes[0].reject({ code: "remote_file_conflict", message: "conflict" });
  e.reads[0].resolve(success);
  await Promise.all([save, read]);
  assert.equal(e.conflict, undefined);
  assert.equal(e.tab.document.savedContent, "new");
  assert.equal(e.tab.saveState, "ready");
});

test("renaming a folder follows its active file and preserves the same document", () => {
  const rename = createRemoteFileTabRename("c", "/a", "/b");
  const tab = { ...editor().tab, connectionId: "c", path: "/a/x", id: remoteFileTabId("c", "/a/x") };
  const moved = rename.tab(tab);
  assert.equal(moved.document, tab.document);
  assert.equal(moved.path, "/b/x");
  assert.equal(moved.id, rename.id(tab.id));
  assert.equal(moved.id, remoteFileTabId("c", "/b/x"));
  for (const id of [null, remoteFileTabId("d", "/a/x"), remoteFileTabId("c", "/ab/x")]) {
    assert.equal(rename.id(id), id);
  }
});

test("saving retyped unchanged text before the idle check skips the write", async () => {
  const e = editor();
  e.edit("");
  await e.save();
  assert.equal(e.writes.length, 0);
  assert.equal(e.tab.dirty, false);
});

test("an explicit overwrite after undo still sends the current content", async () => {
  const e = editor();
  const saving = e.save();
  e.edit("", 1);
  e.writes[0].reject({ code: "remote_file_conflict", message: "conflict" });
  await saving;
  assert.equal(e.tab.dirty, false);
  const overwrite = e.save(true);
  assert.equal(e.writes[1].input.content, "");
  assert.equal(e.writes[1].input.overwrite, true);
  e.writes[1].resolve({ mtime: 3, size: 0 });
  await overwrite;
  assert.equal(e.tab.saveState, "saved");
});

test("closing detaches immediately and releases the editor before its model exactly once", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { document } = editor().tab;
  const released = [];
  document.editor = { dispose: () => released.push("editor") };
  document.model.dispose = () => released.push("model");
  document.dispose();
  document.dispose();
  assert.equal(document.editor, null);
  assert.equal(document.model, null);
  assert.deepEqual(released, []);
  t.mock.timers.tick(100);
  assert.deepEqual(released, ["editor", "model"]);
});
