import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteFileTree, selectedEntriesInVisibleOrder } from "../src/features/files/remoteFilePaths.ts";
import { calculateVirtualWindow } from "../src/shared/ui/virtualWindow.ts";

const entry = (path, type = "file") => ({ path, type, name: path.split("/").pop() });
const directory = (path) => entry(path, "directory");

test("expanded rows account for empty folders without selecting their hints", () => {
  const root = [directory("/a"), directory("/b"), directory("/c"), entry("/z")];
  const listing = { "/a": [directory("/a/sub")], "/a/sub": [entry("/a/sub/.hidden")], "/b": [] };
  const expanded = { "/a": true, "/a/sub": true, "/b": true, "/c": true };
  const { rows, indexByPath } = buildRemoteFileTree(root, listing, expanded, false, "/b");
  assert.deepEqual(rows.map(({ entry, empty, depth }) => [depth, empty ? null : entry.path]), [
    [0, "/a"], [1, "/a/sub"], [1, null], [0, "/b"], [0, "/c"], [0, "/z"],
  ]);
  assert.equal(indexByPath.get("/a/sub"), 1);
  assert.equal(indexByPath.get("/z"), 5);
  const updated = buildRemoteFileTree(root, listing, expanded, true, null);
  assert.equal(updated.indexByPath.get("/a/sub/.hidden"), 2);
  assert.equal(updated.rows[4].empty, true);
  assert.equal(updated.indexByPath.get("/z"), 6);
  const collapsed = buildRemoteFileTree(root, listing, {}, true, null);
  assert.equal(collapsed.rows.length, 4);
  assert.equal(collapsed.indexByPath.has("/a/sub"), false);
});

test("selection follows global tree order across windows and keeps hidden selections last", () => {
  const entries = Array.from({ length: 10000 }, (_, i) => entry("/" + i));
  const { indexByPath } = buildRemoteFileTree(entries, {}, {}, true, null);
  const selected = [entries[9500], entry("/hidden"), entries[2], entries[501]];
  const ordered = selectedEntriesInVisibleOrder(Object.fromEntries(selected.map(e => [e.path, e])), indexByPath);
  assert.deepEqual(ordered.map(e => e.path), ["/2", "/501", "/9500", "/hidden"]);
});

test("file viewport stays bounded and clamps stale scroll positions after collapse", () => {
  const options = { rowHeight: 26, viewportHeight: 652, overscan: 8 };
  for (const scrollTop of [0, 26 * 5200 + 13, 260000]) {
    const window = calculateVirtualWindow({ ...options, itemCount: 10000, scrollTop });
    const rendered = window.endIndexExclusive - window.startIndex;
    assert.ok(rendered <= 42);
    assert.equal(window.topPadding + rendered * 26 + window.bottomPadding, 260000);
    if (scrollTop === 260000) assert.equal(window.endIndexExclusive, 10000);
  }
  const small = calculateVirtualWindow({ ...options, itemCount: 7, scrollTop: 260000 });
  assert.equal(small.startIndex, 0);
  assert.equal(small.endIndexExclusive, 7);
});

test("bulk delete scope keeps siblings and excludes descendants only under selected directories", async () => {
  const { createRemoteFileDeleteTarget } = await import("../src/features/files/remoteFileActions.ts");
  const entries = [entry("/app/log/a"), entry("/app1/file"), directory("/app/log"),
    directory("/app/"), entry("/app1/file"), entry("/link", "symlink"), entry("/link/log")];
  const target = createRemoteFileDeleteTarget("one", entries);
  assert.deepEqual(target.entries.map(e => e.path), ["/app", "/link", "/link/log", "/app1/file"]);
  assert.ok(target.includesTab({ connectionId: "one", path: "/app/log/a" }));
  assert.ok(!target.includesTab({ connectionId: "one", path: "/app1/log/a" }));
  assert.ok(!target.includesTab({ connectionId: "two", path: "/app/log/a" }));
  assert.equal(entries[3].path, "/app/");
});

test("bulk delete preparation preserves all 10,000 independent paths", async () => {
  const { createRemoteFileDeleteTarget } = await import("../src/features/files/remoteFileActions.ts");
  const entries = Array.from({ length: 10000 }, (_, i) => directory("/dir" + i));
  const target = createRemoteFileDeleteTarget("one", entries);
  assert.equal(target.entries.length, entries.length);
  assert.equal(target.includesTab({ connectionId: "one", path: "/dir9999/nested/file" }), true);
});
