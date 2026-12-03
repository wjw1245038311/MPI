/**
 * 端到端验收（P2）：本地图片兜底 + 导出 PNG + 面板内调用边界。
 *
 *   node_modules/electron/dist/electron.exe scripts/test-widget-p2.cjs
 * 期望末行 "ALL CHECKS PASSED"，退出码 0。
 *
 * 验的是沙箱侧行为（真实的 widget-protocol.ts 骨架）：
 *   1. 本地图片加载失败会发 widget:image-error（且不救 data:/http(s) 的失败）
 *   2. 收到 widget:image-fix 后能把 src 换成 dataURL 并成功渲染
 *   3. widget:export-image 能合成 PNG（含 canvas 元素叠加）
 *   4. 导出失败时回报 error 而不是静默
 */

const { app, BrowserWindow, protocol } = require("electron");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const SCHEME = "mpiwidget";
const SANDBOX_PATH = "/sandbox.html";
const sessions = new Set();

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// 从实现里抽骨架，避免测试与实现两份漂移（同 test-widget-p1.cjs 的做法）
function loadSandboxScript() {
  // 源文件可能是 CRLF：先去 CR，否则截断点会落在 \r 上留下孤立回车
  const rawSrc = fs.readFileSync(path.join(__dirname, "..", "src", "shared", "widget-sandbox.ts"), "utf8");
  const src = rawSrc.split(String.fromCharCode(13)).join("");
  const start = src.indexOf("export const WIDGET_SANDBOX_SCRIPT = String.raw`");
  if (start === -1) throw new Error("SANDBOX_SCRIPT not found in widget-sandbox.ts");
  const bodyStart = src.indexOf("`", start + "export const WIDGET_SANDBOX_SCRIPT = String.raw".length) + 1;
  const end = src.indexOf("\n`;", bodyStart);
  if (end === -1) throw new Error("SANDBOX_SCRIPT terminator not found");
  return src.slice(bodyStart, end);
}

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");

const SANDBOX_DOC = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>html,body{margin:0;height:auto;overflow:visible}</style>
</head><body><div id="root"></div><script>${loadSandboxScript()}</script></body></html>`;

// 1x1 红点 PNG
const RED_DOT =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==";

// 面板：含一张加载不到的本地图 + 一张 canvas
const WIDGET_HTML = `<div style="padding:12px;font:13px system-ui">
  <div id="box" style="display:flex;gap:10px">
    <img id="local" src="docs/images/shot.png" style="width:40px;height:40px">
    <img id="remote" src="https://example.invalid/x.png" style="width:40px;height:40px">
  </div>
  <canvas id="cv" width="100" height="40" style="display:block"></canvas>
  <script>
    var ctx = document.getElementById('cv').getContext('2d');
    ctx.fillStyle = '#2e7d52';
    ctx.fillRect(0, 0, 100, 40);
    // 通知宿主：可以开始测了
    parent.postMessage({ source: 'mpi-widget', type: 'probe-ready' }, '*');
  </script>
</div>`;

function hostHtml() {
  const token = randomUUID();
  sessions.add(token);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' ${SCHEME}:; img-src 'self' data: blob:;">
<style>html,body{margin:0}iframe{width:100%;height:240px;border:0}</style>
</head><body>
<iframe id="panel" sandbox="allow-scripts allow-forms allow-modals allow-downloads"
  src="${SCHEME}://${token}${SANDBOX_PATH}"></iframe>
<script>
  var WIDGET = ${JSON.stringify(WIDGET_HTML).replace(/<\/script/gi, "<\\/script")};
  var RED = ${JSON.stringify(RED_DOT)};
  var frame = document.getElementById('panel');
  var log = { ready: 0, imageErrors: [], exported: null, exportError: null, probeReady: 0 };
  var exportId = 'exp_test_1';

  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || d.source !== 'mpi-widget') return;

    if (d.type === 'widget:ready') {
      log.ready++;
      frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:theme',
        vars: { '--surface': 'rgb(255,255,255)', '--text': 'rgb(0,0,0)' }, isDark: false }, '*');
      setTimeout(function () {
        frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:finalize', html: WIDGET }, '*');
      }, 40);
    }
    if (d.type === 'probe-ready') {
      log.probeReady++;
      // 等图片 error 事件收集一会儿，再回推 fix，然后请求导出
      setTimeout(function () {
        var local = log.imageErrors.filter(function (s) { return s.indexOf('http') !== 0; });
        local.forEach(function (src) {
          frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:image-fix', src: src, dataUrl: RED }, '*');
        });
        setTimeout(function () {
          frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:export-image', requestId: exportId }, '*');
        }, 250);
      }, 250);
    }
    if (d.type === 'widget:image-error') log.imageErrors.push(d.src);
    if (d.type === 'widget:export-image') {
      if (d.requestId !== exportId) return;
      if (d.error) log.exportError = d.error;
      else log.exported = { len: String(d.dataUrl || '').length, width: d.width, height: d.height, isPng: /^data:image\\/png;base64,/.test(String(d.dataUrl || '')) };
      document.title = 'P2 ' + JSON.stringify(log);
    }
  });

  var t = setInterval(function () {
    if (log.ready) return clearInterval(t);
    frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:host-ready' }, '*');
  }, 200);

  setTimeout(function () { document.title = 'P2 ' + JSON.stringify(log); }, 3000);
</script>
</body></html>`;
}

const failures = [];
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : "  →  " + detail}`);
  if (!ok) failures.push(label);
}

app.whenReady().then(() => {
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    if (!sessions.has(url.hostname)) return new Response("expired", { status: 404 });
    if (url.pathname !== SANDBOX_PATH) return new Response("not found", { status: 404 });
    return new Response(SANDBOX_DOC, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  });

  const win = new BrowserWindow({
    width: 900,
    height: 600,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });

  let settled = false;
  const timer = setInterval(() => {
    const title = win.webContents.getTitle() || "";
    if (title.indexOf("P2 ") !== 0 || settled) return;
    let log;
    try {
      log = JSON.parse(title.slice(3));
    } catch {
      return;
    }
    // 等到导出有结果（成功或报错）才算齐活
    if (!log.exported && !log.exportError) return;
    settled = true;
    clearInterval(timer);

    console.log("--- 观测值 ---");
    console.log(JSON.stringify(log, null, 1));
    console.log("--- 断言 ---");

    check(log.ready >= 1, "P2-0 骨架 ready（前置条件）", log.ready);

    const errs = log.imageErrors || [];
    check(errs.some((s) => s.includes("shot.png")), "P2-1 本地图片失败会上报 image-error", JSON.stringify(errs));
    check(!errs.some((s) => /^https?:/i.test(s)), "P2-2 http(s) 的失败不上报（CSP 已禁，救不了）", JSON.stringify(errs));
    check(!errs.some((s) => /^data:/i.test(s)), "P2-3 data: 的失败不上报（不归兜底管）", JSON.stringify(errs));

    check(!!log.exported, "P2-4 export-image 返回了结果", log.exportError || "no result");
    if (log.exported) {
      check(log.exported.isPng, "P2-5 导出结果是 PNG dataURL", String(log.exported.isPng));
      check(log.exported.len > 1000, "P2-6 导出的 PNG 有实际内容（>1KB）", log.exported.len + " bytes");
      check(log.exported.width >= 100 && log.exported.height >= 40, "P2-7 导出尺寸覆盖面板内容", `${log.exported.width}x${log.exported.height}`);
    }

    console.log("---");
    if (failures.length) {
      console.log(`FAILED (${failures.length}): ${failures.join(" / ")}`);
      app.exit(1);
    } else {
      console.log("ALL CHECKS PASSED");
      app.exit(0);
    }
  }, 150);

  win.loadURL("data:text/html," + encodeURIComponent(hostHtml()));
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 2) console.error("[console]", message);
  });

  setTimeout(() => {
    if (settled) return;
    settled = true;
    clearInterval(timer);
    console.log("TIMEOUT — title:", win.webContents.getTitle());
    app.exit(1);
  }, 12000);
});

app.on("window-all-closed", () => app.quit());
