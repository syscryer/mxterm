import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const sourcePath = path.resolve("src/features/connections/ConnectionSystemLogo.tsx");
const sourceCode = await readFile(sourcePath, "utf8");
const transpiled = ts.transpileModule(sourceCode, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
  },
}).outputText;

const tempDir = await mkdtemp(path.join(process.cwd(), ".tmp-connection-system-logo-"));
const tempFile = path.join(tempDir, "ConnectionSystemLogo.mjs");
await writeFile(tempFile, transpiled, "utf8");

const logoModule = await import(pathToFileURL(tempFile).href);
const { inferConnectionSystemKind } = logoModule;

test("Kylin distributions use a dedicated system icon even with stale Ubuntu notes", () => {
  for (const remote_os_id of ["kylin", "KylinLinux", "kylin-server", "kylinos"]) {
    assert.equal(inferConnectionSystemKind({ remote_os_id, notes: "Ubuntu" }), "kylin", remote_os_id);
  }
  for (const remote_os_name of ["Kylin Linux Advanced Server V10", "银河麒麟高级服务器操作系统", "银河麒麟桌面操作系统 V10"]) {
    assert.equal(inferConnectionSystemKind({ remote_os_name }), "kylin", remote_os_name);
  }
  assert.equal(logoModule.getConnectionSystemLabel("kylin"), "Kylin Linux");
});

test("Kylin variants retain their own identity and the probe wins over local hints", () => {
  for (const [kind, label, names] of [
    ["openkylin", "openKylin", ["openKylin", "Open Kylin", "开放麒麟"]],
    ["neokylin", "NeoKylin", ["NeoKylin", "Neo-Kylin", "中标麒麟"]],
    ["ubuntukylin", "Ubuntu Kylin", ["Ubuntu Kylin", "UbuntuKylin", "优麒麟"]],
  ]) {
    assert.equal(logoModule.getConnectionSystemLabel(kind), label);
    for (const name of names) {
      assert.equal(inferConnectionSystemKind({ remote_os_name: name, notes: "银河麒麟" }), kind);
      assert.equal(inferConnectionSystemKind({ name }), kind);
    }
  }
  assert.equal(inferConnectionSystemKind({ remote_os_id: "kylin", notes: "openKylin" }), "kylin");
  assert.equal(inferConnectionSystemKind({ remote_os_id: "ubuntu", remote_os_name: "Ubuntu Kylin" }), "ubuntukylin");
});

test("Kylin uses the faceted symbol in both compact and full size", () => {
  for (const compact of [true, false]) {
    const markup = renderToStaticMarkup(logoModule.ConnectionSystemLogo({
      connection: { remote_os_id: "kylin" },
      compact,
    }));
    assert.match(markup, /title="Kylin Linux"/);
    assert.match(markup, /data-system-kind="kylin"/);
    assert.ok((markup.match(/<path /g) ?? []).length > 1);
    assert.doesNotMatch(markup, /<image|<img/);
  }
});

test("system hints respect protocol and probe priority and avoid application names", () => {
  for (const protocol of ["rdp", "vnc", "uulan"]) {
    assert.equal(inferConnectionSystemKind({ protocol, remote_os_id: "kylin" }), protocol);
  }
  assert.equal(inferConnectionSystemKind({ remote_os_id: "debian", name: "Kylin" }), "debian");
  assert.equal(inferConnectionSystemKind({ name: "demo_kylinV10" }), "kylin");
  assert.equal(inferConnectionSystemKind({ notes: "麒麟 V10" }), "kylin");
  assert.equal(inferConnectionSystemKind({ name: "Apache Kylin" }), "linux");
  assert.equal(inferConnectionSystemKind({ name: "skylink" }), "linux");
});

test("other distribution IDs have their own logos", () => {
  for (const remote_os_id of ["deepin", "linuxmint", "kali", "manjaro", "gentoo", "nixos"]) {
    assert.equal(inferConnectionSystemKind({ remote_os_id }), remote_os_id);
    assert.ok(logoModule.getConnectionSystemLabel(remote_os_id));
  }
});

test("RDP connections keep protocol icon instead of falling back to linux", () => {
  const kind = inferConnectionSystemKind({
    id: "rdp-demo",
    protocol: "rdp",
    name: "Windows desktop",
    host: "10.0.0.8",
    port: 3389,
  });

  assert.equal(kind, "rdp");
});

test("VNC connections keep protocol icon instead of falling back to linux", () => {
  const kind = inferConnectionSystemKind({
    id: "vnc-demo",
    protocol: "vnc",
    name: "Remote desktop",
    host: "10.0.0.9",
    port: 5900,
  });

  assert.equal(kind, "vnc");
});

await rm(tempDir, { recursive: true, force: true });
