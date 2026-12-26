// Coordinate the two adapters without editing a running development tree during verification.
import { execFileSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const root = dirname(dirname(script));
const upstream = "https://github.com/jizizr/uulan";
const sha = /^[0-9a-f]{40}$/;
const manifests = {
  "uulan-viewer/Cargo.toml": ["uulan-core"],
  "uulan-host/Cargo.toml": ["uulan-core", "uulan-host-core"],
  "uulan-host/web/Cargo.toml": ["uulan-core", "uulan-host-core"],
  "uulan-host/web-viewer/Cargo.toml": ["uulan-web-viewer"],
};
const locks = ["Cargo.lock", "uulan-host/web-viewer/Cargo.lock"];
const read = path => readFileSync(path, "utf8");
const output = (cwd, cmd, args) => execFileSync(cmd, args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 32 * 1024 * 1024,
});
const git = (cwd, ...args) => output(cwd, "git", args).trimEnd();

export function options(args) {
  const check = args.includes("--check");
  const rest = args.filter(a => a !== "--check");
  if (rest.length > 1 || (rest.length && !sha.test(rest[0]))) {
    throw Error("用法 npm run update:uulan -- [40 位小写提交哈希] [--check]");
  }
  return { target: rest[0], check: check || !rest.length };
}

// Only update the named upstream dependencies. Fail if a manifest changed shape.
export function pin(file, content, target) {
  const pending = new Set(manifests[file]);
  const revisions = new Set();
  const next = content.replace(/^uulan-[\w-]+[ \t]*=.*$/gm, line => {
    const name = line.split(/\s*=/)[0];
    const rev = line.match(/\brev = "([a-f0-9]{40})"/)?.[1];
    if (!pending.delete(name) || !line.includes('git = "' + upstream + '"') || !rev) {
      throw Error(file + " 中的依赖需要重新审核 " + name);
    }
    revisions.add(rev);
    return line.replace(rev, target ?? rev);
  });
  if (pending.size || revisions.size !== 1) throw Error(file + " 的依赖缺失或版本不一致");
  return { current: [...revisions][0], next };
}

export function verifyLock(file, content, rev) {
  const expected = "git+" + upstream + "?rev=" + rev + "#" + rev;
  const required = new Set(["uulan-core", file === locks[0] ? "uulan-host-core" : "uulan-web-viewer"]);
  for (const block of content.split("[[package]]")) {
    const name = block.match(/^name = "(uulan-[^"]+)"/m)?.[1];
    const source = block.match(/^source = "([^"]+)"/m)?.[1];
    if (!name && !source?.startsWith("git+" + upstream + "?")) continue;
    if (source !== expected) throw Error(file + " 的源码版本不匹配 " + name);
    required.delete(name);
  }
  if (required.size) throw Error(file + " 缺少 " + [...required].join(", "));
}

// A successful build alone cannot detect a string replacement that silently stopped matching.
export function verifyAdapters(get) {
  const rules = [
    ["uulan-viewer/src/upstream/clipboard.rs", /GetClipboardSequenceNumber\(\) != expected \|\| !super::transfer::still_focused\(hwnd\)/],
    ["uulan-viewer/src/upstream/pipeline.rs", /cur\.s\.presented\.store\(true, Relaxed\)/],
    ["uulan-host/src/host/platform.rs", /& !\(CAP_SECURE_DESKTOP \| CAP_VIRTUAL_DISPLAY \| CAP_SUPER_SCREEN \| CAP_PRIVACY_DISPLAYS_OFF\)/],
    ["uulan-host/web/src/relay.rs", /ensure!\(value\(query, "host"\)\.unwrap_or_default\(\)\.is_empty\(\)/, /Target::from_query/],
    ["uulan-host/web/src/relay.rs", /Ipv4Addr::LOCALHOST, port/, /"others": (?!false)/],
    ["uulan-host/web/src/http.rs", /"X-Frame-Options", "DENY"/, /\/api\/devices/],
    ["uulan-host/web/page/index.html", /id="password-text".*autocomplete="off"/, /password-keep|id="manual"/],
    ["uulan-host/web/page/main.js", /session\.clipboard && document\.hasFocus\(\)/, /home\.remember\(|fromClipboard\(|d\.password\s*=/],
    ["uulan-host/web/build.rs", /"--release", "--locked"/],
    ["uulan-viewer/src/upstream/clipboard.rs", /fn encode_image\(raw:/, /wic::decode_bgra\(png\)/],
    ["uulan-host/src/host/privacy.rs", /u64::from\(w\) \* u64::from\(h\) > 120_000_000/],
    ["uulan-host/src/host/privacy.rs", /if p\.decoding \{ return; \}/],
    ["uulan-host/src/win/clipboard.rs", /let off = u32::try_from/],
    ["uulan-host/web/page/main.js", /current !== session \|\| !sharing\(\)/],
    ["uulan-host/web/src/cert.rs", /let page = make\(QUIC_DAYS\)\?;/],
    ["uulan-host/LICENSE", /Copyright \(c\) Intel Corporation/],
  ];
  for (const [file, required, forbidden] of rules) {
    const code = get(file);
    if (!required.test(code) || forbidden?.test(code)) throw Error("请复核适配逻辑 " + file);
  }
}

function generated(file) {
  return /^uulan-(viewer|host)\/LICENSE$/.test(file)
    || file.startsWith("uulan-viewer/src/upstream/")
    || /^uulan-host\/(web\/(build\.rs|src\/.+|page\/.+)|src\/(pixels\.rs|(host|win)\/(?!mod\.rs).+\.rs))$/.test(file);
}

function metadata(cwd, platform, locked) {
  return JSON.parse(output(cwd, "cargo", [
    "metadata", "--format-version", "1", "--filter-platform", platform, ...(locked ? ["--locked"] : []),
  ]));
}

function generate(temp, dir, target, current, pages) {
  const locked = current === target;
  // Cargo needs the web crate root to resolve dependencies before generation.
  writeFileSync(join(dir, "uulan-host/web/src/lib.rs"), "");
  const desktop = metadata(dir, "x86_64-pc-windows-msvc", locked);
  metadata(join(dir, "uulan-host/web-viewer"), "wasm32-unknown-unknown", locked);
  for (const file of locks) verifyLock(file, read(join(dir, file)), target);
  const core = desktop.packages.find(p => p.name === "uulan-core");
  const source = git(dirname(core.manifest_path), "rev-parse", "--show-toplevel");
  if (git(source, "rev-parse", "HEAD") !== target ||
      git(source, "status", "--porcelain", "--untracked-files=all", "--", "LICENSE", "client/src", "crates")) {
    throw Error("Cargo 源码检出版本不符或含本地修改，请检查 " + source);
  }
  const license = read(join(source, "LICENSE")).replaceAll("\r\n", "\n").trim();
  if (license !== read(join(root, "src-tauri/uulan-viewer/LICENSE")).replaceAll("\r\n", "\n").trim()) {
    throw Error("上游许可证或署名有变化，请先审核 LICENSE");
  }
  const incoming = readdirSync(join(source, "crates/web/page")).filter(f => f !== "icon.png");
  if (incoming.sort().join("\n") !== pages.sort().join("\n")) {
    throw Error("网页文件清单变化，请复核新增或移除的资源 " + incoming.join(", "));
  }
  for (const role of ["viewer", "host"]) {
    const name = "update-uulan-" + role + ".mjs";
    copyFileSync(join(root, "scripts", name), join(temp, "scripts", name));
    output(temp, process.execPath, [join("scripts", name), source]);
  }
  verifyAdapters(file => read(join(dir, file)));
}

function regress(dir) {
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: dir, stdio: "inherit" });
  run(process.execPath, ["--test", join(root, "scripts/rdp-session.test.mjs"), join(root, "scripts/update-uulan.test.mjs")]);
  for (const part of ["uulan-viewer", "uulan-host"]) {
    // These standalone crates have no committed locks. Seed resolution with the desktop versions.
    copyFileSync(join(dir, "Cargo.lock"), join(dir, part, "Cargo.lock"));
    // Prune the desktop lock to this crate before enforcing it during the test.
    metadata(join(dir, part), "x86_64-pc-windows-msvc", false);
    run("cargo", ["test", "--locked", "--manifest-path", part + "/Cargo.toml", "--lib"]);
  }
  run("cargo", ["check", "--locked", "--tests", "--bins"]);
  // The Windows test executable needs Common Controls v6. Select the executable from this build.
  const manifest = join(dir, "test.manifest");
  writeFileSync(manifest, '<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">' +
    '<dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" ' +
    'version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>' +
    '</dependentAssembly></dependency></assembly>');
  const messages = output(dir, "cargo", [
    "rustc", "--locked", "--lib", "--profile", "test", "--message-format=json-render-diagnostics", "--",
    "-C", "link-arg=/MANIFEST:EMBED", "-C", "link-arg=/MANIFESTINPUT:" + manifest,
  ]);
  const artifact = messages.trim().split("\n").map(line => JSON.parse(line))
    .find(m => m.target?.name === "m_xterm_lib" && m.profile?.test && m.executable);
  if (!artifact) throw Error("未找到本次构建的桌面测试程序");
  run(artifact.executable, ["uulan::", "rdp::", "--test-threads=1"]);
}

export function assertCleanTargets(base, changes) {
  if (!changes.length) return;
  const dirty = git(base, "status", "--porcelain", "--", ...changes.map(c => c.file));
  if (dirty) throw Error("请先保留以下文件的工作区及暂存改动\n" + dirty);
}

export function publish(dir, changes) {
  const path = item => join(dir, item.file);
  for (const item of changes) {
    if (read(path(item)) !== item.before) throw Error("验证期间文件已变化 " + item.file);
  }
  const written = [];
  try {
    for (const item of changes) {
      written.push(item);
      writeFileSync(path(item), item.after);
    }
  } catch (error) {
    const failed = [];
    for (const item of written.reverse()) {
      try {
        writeFileSync(path(item), item.before);
      } catch (restoreError) {
        failed.push(restoreError.message);
      }
    }
    if (failed.length) throw Error([error.message, "回滚未完成", ...failed].join("\n"));
    throw error;
  }
}

function update(temp, { target, check }) {
  const base = join(root, "src-tauri");
  const dir = join(temp, "src-tauri");
  mkdirSync(join(temp, "scripts"));
  const tracked = git(base, "ls-files", "-z", "--", ".").split("\0").filter(Boolean);
  const before = new Map();
  const pages = [];
  let current;
  for (const file of tracked) {
    const from = join(base, file);
    const to = join(dir, file);
    mkdirSync(dirname(to), { recursive: true });
    if (generated(file) || file in manifests || locks.includes(file)) before.set(file, read(from));
    if (file.startsWith("uulan-host/web/page/")) pages.push(file.split("/").at(-1));
    if (file in manifests) {
      const pinning = pin(file, before.get(file), target);
      current ??= pinning.current;
      if (current !== pinning.current) throw Error("各端锁定的版本不一致 " + file);
      writeFileSync(to, pinning.next);
    } else if (!generated(file)) {
      copyFileSync(from, to);
    }
  }
  for (const file of [...Object.keys(manifests), ...locks]) {
    if (!before.has(file)) throw Error("缺少受版本控制的文件 " + file);
  }
  target ??= current;
  console.log("UULAN", current, "→", target, check ? "只检查" : "验证后写入");
  generate(temp, dir, target, current, pages);
  const changes = [];
  for (const [file, original] of before) {
    const after = read(join(dir, file));
    if (generated(file) && /\.(rs|js)$/.test(file) && !after.startsWith("// uulan " + target + " ")) {
      throw Error("生成文件版本不匹配 " + file);
    }
    if (after === original) continue;
    console.log(original.replaceAll(current, target) === after ? "仅版本" : "内容变化", file);
    changes.push({ file, before: original, after });
  }
  console.log("已核对", before.size, "个文件，差异", changes.length, "个");
  if (!check && changes.length) {
    assertCleanTargets(base, changes);
  }
  regress(dir);
  if (check && changes.length) throw Error("检查发现差异，工作区未写入");
  if (!check) {
    assertCleanTargets(base, changes);
    publish(base, changes);
  }
  console.log("验证通过", changes.length ? "已更新，请审核 git diff" : "工作区无需更新");
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try {
    const opts = options(process.argv.slice(2));
    if (process.platform !== "win32" || process.arch !== "x64") throw Error("请在 Windows x64 执行完整适配验证");
    process.env.CARGO_TARGET_DIR = resolve(process.env.CARGO_TARGET_DIR || join(root, "src-tauri/target"));
    const temp = mkdtempSync(join(tmpdir(), "mxterm-uulan-"));
    try {
      update(temp, opts);
    } finally {
      rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
