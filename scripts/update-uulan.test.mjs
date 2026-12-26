import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { assertCleanTargets, options, pin, publish, verifyAdapters, verifyLock } from "./update-uulan.mjs";

const old = "a".repeat(40);
const next = "b".repeat(40);
const repo = "https://github.com/jizizr/uulan";

test("only explicit commit IDs can write, a bare invocation checks the current revision", () => {
  assert.equal(options([]).check, true);
  assert.deepEqual(options([next, "--check"]), { target: next, check: true });
  assert.deepEqual(options([next]), { target: next, check: false });
  for (const args of [["main"], [next.slice(1)], ["--force"], [old, next]]) {
    assert.throws(() => options(args));
  }
});

test("pin only the reviewed upstream dependencies, reject partial/mixed versions", () => {
  const file = "uulan-host/Cargo.toml";
  const line = name => name + ' = { git = "' + repo + '", rev = "' + old + '" }\n';
  const both = line("uulan-core") + line("uulan-host-core");
  const other = line("some-other-dependency");
  assert.deepEqual(pin(file, both + other, next), { current: old, next: both.replaceAll(old, next) + other });
  for (const input of [line("uulan-core"), both.replace(old, next), both.replace(repo, "elsewhere")]) {
    assert.throws(() => pin(file, input, next));
  }
});

test("both locks must contain the expected crates at the exact resolved commit", () => {
  const block = name => '[[package]]\nname = "' + name + '"\nsource = "git+' + repo + '?rev=' + next + '#' + next + '"\n';
  const core = block("uulan-core");
  const web = core + block("uulan-web-viewer");
  verifyLock("Cargo.lock", core + block("uulan-host-core"), next);
  verifyLock("uulan-host/web-viewer/Cargo.lock", web, next);
  assert.throws(() => verifyLock("Cargo.lock", web, next));
  assert.throws(() => verifyLock("uulan-host/web-viewer/Cargo.lock", web.replace("#" + next, "#" + old), next));
});

test("detect loss of the foreground, web access and desktop restrictions", () => {
  const get = file => readFileSync(new URL("../src-tauri/" + file, import.meta.url), "utf8");
  verifyAdapters(get);
  for (const marker of ["document.hasFocus()", "CAP_SECURE_DESKTOP", "still_focused", "X-Frame-Options", "encode_image", "p.decoding", "120_000_000", "u32::try_from"]) {
    assert.throws(() => verifyAdapters(file => get(file).replaceAll(marker, "")), /复核适配/);
  }
  assert.throws(() => verifyAdapters(file => get(file) + "\nhome.remember(d);"), /main.js/);
});

test("staged changes block regeneration only for affected paths", t => {
  const dir = mkdtempSync(join(tmpdir(), "mxterm-update-index-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir });
  git("init", "--quiet");
  writeFileSync(join(dir, "viewer"), "local");
  git("add", "viewer");
  assert.throws(() => assertCleanTargets(dir, [{ file: "viewer" }]), /viewer/);
  assertCleanTargets(dir, [{ file: "host" }]);
});

test("publish checks every destination before writing and leaves unrelated files alone", t => {
  const dir = mkdtempSync(join(tmpdir(), "mxterm-update-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const changes = ["a", "b"].map(file => ({ file, before: old, after: next }));
  const put = (file, value) => writeFileSync(join(dir, file), value);
  const get = file => readFileSync(join(dir, file), "utf8");
  put("a", old);
  put("b", "local edits");
  put("other", "keep");
  assert.throws(() => publish(dir, changes), /文件已变化/);
  assert.equal(get("a"), old);
  assert.equal(get("b"), "local edits");
  put("b", old);
  publish(dir, changes);
  assert.deepEqual(["a", "b", "other"].map(get), [next, next, "keep"]);
});
