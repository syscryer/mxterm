import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

import {
  applyLanguage, getLanguage, normalizeLanguage, refreshSystemLanguage,
  resolveLanguage, subscribeLanguage, t,
} from "../src/shared/i18n/language.ts";
import {
  transferDisplayStatusLabel, transferItemSizeText, transferStageLabel,
} from "../src/features/files/remoteFileTransferUtils.ts";

test("existing settings without a language and invalid values follow the system", () => {
  for (const value of [null, undefined, false, "fr", "system", {}, ["en"]]) {
    assert.equal(normalizeLanguage(value), "system");
  }
  for (const locale of ["zh", "zh-CN", "zh-Hant-TW", "zh_HK", "ZH-SG"]) {
    assert.equal(resolveLanguage("system", locale), "zh-CN");
  }
  for (const locale of ["en-US", "fr-CA", "ja-JP", "zhx", ""]) {
    assert.equal(resolveLanguage("system", locale), "en");
  }
  assert.equal(resolveLanguage(normalizeLanguage("en"), "zh-CN"), "en");
  assert.equal(resolveLanguage(normalizeLanguage("zh-CN"), "en"), "zh-CN");
});

test("switching updates display labels, preserving data and transfer semantics", (context) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const system = { language: "de-DE" };
  Object.defineProperty(globalThis, "navigator", { value: system, configurable: true });
  globalThis.document = { documentElement: {} };
  const calls = [];
  const unsubscribe = subscribeLanguage(() => calls.push(getLanguage()));
  context.after(() => {
    unsubscribe();
    applyLanguage("zh-CN");
    delete globalThis.document;
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
  });

  const item = Object.freeze({ stage: "扫描目录", status: "running", kind: "directory", progressDetail: "压缩包 1 KB" });
  const input = "用户名 $& {1} {0}";
  applyLanguage("system");
  assert.equal(document.documentElement.lang, "en");
  assert.equal(t("{0} 的文件 {1}", "File {1} for {0}", input, 7), "File 7 for " + input);
  assert.equal(transferDisplayStatusLabel(item), "Scanning");
  assert.equal(transferStageLabel(item.stage), "Scan folder");
  assert.equal(transferStageLabel(input), input);
  assert.equal(transferItemSizeText(item), "Archive 1 KB");
  applyLanguage("en");
  system.language = "zh-TW";
  refreshSystemLanguage();
  assert.equal(getLanguage(), "en");
  applyLanguage("system");
  assert.equal(transferDisplayStatusLabel(item), "扫描中");
  assert.equal(transferItemSizeText(item), "压缩包 1 KB");
  assert.equal(document.documentElement.lang, "zh-CN");
  system.language = "en-US";
  refreshSystemLanguage();
  unsubscribe();
  applyLanguage("zh-CN");
  assert.deepEqual(calls, ["en", "zh-CN", "en"]);
});

test("bilingual UI messages have matching placeholders and arguments", () => {
  const placeholders = (value) => [...value.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])).sort();
  for (const entry of readdirSync("src", { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const text = readFileSync(path, "utf8");
    if (!text.includes("i18n/language")) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
        const [zh, en, ...args] = node.arguments;
        const location = path + ":" + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1);
        assert.ok(ts.isStringLiteral(en) && en.text.trim().length > 0, location);
        if (ts.isStringLiteral(zh)) {
          assert.deepEqual(placeholders(zh.text), placeholders(en.text), location);
          assert.deepEqual([...new Set(placeholders(en.text))], args.map((_, i) => i).sort(), location);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
});
