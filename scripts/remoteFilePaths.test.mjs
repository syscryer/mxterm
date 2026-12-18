import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/features/files/remoteFilePaths.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { sortRemoteFileEntries, visibleEntries } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("directory order preserves type precedence, locale and case tie-breaks without mutating input", () => {
  const types = ["directory", "symlink", "file", "other"];
  const names = ["日志2", "日志10", ".env", "A", "a", "á", "Å", "Ω", "z"];
  const entries = Object.freeze(names.flatMap((name) =>
    [...types].reverse().map((type) => ({ name, type, path: "/" + name })),
  ));
  const expected = types.flatMap((type) => entries.filter((entry) => entry.type === type)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      a.name.localeCompare(b.name)));
  assert.deepEqual(sortRemoteFileEntries(entries), expected);
});

test("visibility changes preserve the cached order and show-all reuses the array", () => {
  const entries = Object.freeze(["z", ".hidden", "a"].map((name) => ({ name, type: "file" })));
  assert.equal(visibleEntries(entries, true), entries);
  assert.deepEqual(visibleEntries(entries, false), [entries[0], entries[2]]);
});
