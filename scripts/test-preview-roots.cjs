/**
 * 预览协议的「多资源根」回归测试。
 *
 * 背景：对话内面板 → 预览栏时，快照文件落在 <userData>/widget-snapshots/，
 * 而面板里的 <img src="resources/icon.png"> 是相对**项目目录**写的。
 * 修复前协议只认 dirname(文件) 当根，于是这类相对路径必然 404（真机已踩到）。
 *
 *   npx esbuild src/main/html-preview-protocol.ts --bundle --platform=node \
 *     --format=cjs --external:electron --outfile=tempfile/preview-roots-check/proto.cjs
 *   node_modules/electron/dist/electron.exe scripts/test-preview-roots.cjs
 * 期望末行 "ALL CHECKS PASSED"，退出码 0。
 *
 * 注意：不能用「data: 页面里 fetch 自定义协议」——那会让 Chromium 的 network
 * service 直接崩（实测 exit_code=143）。必须让窗口真正导航到目标页，再由页内脚本取资源。
 */

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

function buildFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pvroots-"));
  const proj = path.join(root, "project");
  const snap = path.join(root, "snapshots");
  fs.mkdirSync(path.join(proj, "resources"), { recursive: true });
  fs.mkdirSync(snap, { recursive: true });
  fs.writeFileSync(path.join(proj, "resources", "icon.png"), PNG);
  fs.writeFileSync(path.join(proj, "resources", "note.txt"), "hello");
  fs.writeFileSync(path.join(root, "secret.txt"), "TOP-SECRET");
  // 快照目录里只放 html，资源全在项目目录（模拟真实布局）
  fs.writeFileSync(
    path.join(snap, "panel.html"),
    '<html><body><img src="resources/icon.png"><p>panel</p></body></html>',
  );
  return { root, proj, snap, html: path.join(snap, "panel.html") };
}

const fixture = buildFixture();
const bundled = path.join(__dirname, "..", "tempfile", "preview-roots-check", "proto.cjs");
if (!fs.existsSync(bundled)) {
  console.error(`缺少打包产物：${bundled}`);
  console.error("先跑 scripts/test-preview-roots.cjs 顶部注释里的 esbuild 命令");
  app.exit(2);
}

// 必须在 app ready 之前
const proto = require(bundled);
proto.registerHtmlPreviewScheme();

const failures = [];
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : "  →  " + detail}`);
  if (!ok) failures.push(label);
}

/** 导航到 url，返回页面里各相对路径的 fetch 结果。 */
function probe(win, url, rels) {
  return new Promise((resolve) => {
    const onFail = (_e, code, desc) => resolve({ loaded: false, code, desc, results: {} });
    win.webContents.once("did-fail-load", onFail);
    win.webContents.once("did-finish-load", async () => {
      win.webContents.removeListener("did-fail-load", onFail);
      const results = await win.webContents.executeJavaScript(`
        (async () => {
          const out = {};
          for (const rel of ${JSON.stringify(rels)}) {
            try {
              const r = await fetch(rel);
              out[rel] = r.status;
            } catch (e) {
              out[rel] = 'ERR:' + e.name;
            }
          }
          return out;
        })()
      `).catch((e) => ({ error: String(e) }));
      resolve({ loaded: true, results });
    });
    win.loadURL(url).catch(() => resolve({ loaded: false, code: -1, desc: "loadURL threw", results: {} }));
  });
}

app.whenReady().then(async () => {
  proto.registerHtmlPreviewProtocol();

  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });
  const rels = ["resources/icon.png", "resources/note.txt", "../secret.txt"];

  // 场景 A：带额外根（修复后的路径）
  const withExtra = proto.createHtmlPreviewUrl(fixture.html, null, [fixture.proj]);
  const a = await probe(win, withExtra, rels);
  check(a.loaded, "A0 快照页可以加载（主根行为不变）", JSON.stringify(a));
  if (a.loaded) {
    check(a.results["resources/icon.png"] === 200, "A1 额外根生效：项目内图片可取到", String(a.results["resources/icon.png"]));
    check(a.results["resources/note.txt"] === 200, "A2 额外根对非图片资源同样生效", String(a.results["resources/note.txt"]));
    check(a.results["../secret.txt"] >= 400 || a.results["../secret.txt"] === 404,
      "A3 项目外文件被拒（额外根不是逃逸通道）", String(a.results["../secret.txt"]));
  } else {
    failures.push("A1", "A2", "A3");
  }

  // 场景 B：不带额外根（修复前的行为）—— 复现 bug
  const withoutExtra = proto.createHtmlPreviewUrl(fixture.html, null, []);
  const b = await probe(win, withoutExtra, ["resources/icon.png"]);
  check(
    b.loaded && b.results["resources/icon.png"] === 404,
    "B1 不给额外根时取不到（复现修复前的 404）",
    JSON.stringify(b),
  );

  console.log("---");
  if (failures.length) {
    console.log(`FAILED (${failures.length}): ${failures.join(" / ")}`);
    app.exit(1);
  } else {
    console.log("ALL CHECKS PASSED");
    app.exit(0);
  }
});

app.on("window-all-closed", () => app.quit());
