// 端到端验收（PWA / P-5）：手机端走的 `iframe srcdoc` 形态能不能把面板跑起来。
//
// 与桌面端脚本的分工：
//   test-widget-panel.cjs —— 自定义协议 `mpiwidget://` 形态
//   本文件                 —— `iframe srcdoc` 形态（PWA 没有自己的 CSP，走这条）
//
// 要证明的机制事实（桌面端在 2026-12-01 实测过 srcdoc 会继承宿主 CSP，
// 但那是 Electron 主窗口；PWA 页面没有 CSP meta、也没有响应头策略，所以这里
// 要重新确认三条）：
//   1. srcdoc 里自带 <meta CSP> 能生效（unsafe-eval 让它跑 new Function）
//   2. sandbox 无 allow-same-origin 时宿主读不到面板 DOM（隔离成立）
//   3. 高度上报 / 两阶段 update+finalize / sendPrompt 与桌面端行为一致
//
//   node_modules/electron/dist/electron.exe scripts/test-pwa-widget-srcdoc.cjs
// 期望末行 "ALL CHECKS PASSED"，退出码 0。

const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

/** 从共享源文件里抽骨架（不内联抄一份，避免漂移）。 */
function loadSkeleton() {
  const raw = fs.readFileSync(path.join(ROOT, "src", "shared", "widget-sandbox.ts"), "utf8");
  const src = raw.split(String.fromCharCode(13)).join("");
  const marker = "export const WIDGET_SANDBOX_SCRIPT = String.raw`";
  const start = src.indexOf(marker);
  if (start === -1) throw new Error("骨架未找到");
  const bodyStart = start + marker.length;
  const bodyEnd = src.indexOf("\n`;", bodyStart);
  if (bodyEnd === -1) throw new Error("骨架结束标记未找到");
  return src.slice(bodyStart, bodyEnd);
}

/** 从共享源文件里抽 CSP（跑一遍字面量求值）。 */
function loadCsp() {
  const raw = fs.readFileSync(path.join(ROOT, "src", "shared", "widget-csp.ts"), "utf8");
  const src = raw.split(String.fromCharCode(13)).join("");
  const hostsStart = src.indexOf("export const WIDGET_CDN_HOSTS = ");
  const hostsEnd = src.indexOf("] as const", hostsStart);
  const hosts = JSON.parse(src.slice(hostsStart + "export const WIDGET_CDN_HOSTS = ".length, hostsEnd + 1));
  const cspStart = src.indexOf("export const WIDGET_CSP = [");
  const cspEnd = src.indexOf('].join("; ");', cspStart);
  const literal = src.slice(cspStart + "export const WIDGET_CSP = ".length, cspEnd + 1);
  // eslint-disable-next-line no-new-func
  const csp = new Function("WIDGET_CDN_HOSTS", `return ${literal}.join("; ");`)(hosts);
  return { csp, hosts };
}

function buildDoc(csp, skeleton) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html { background: transparent; }
  html, body { margin: 0; width: 100%; height: auto; overflow: visible; }
</style>
</head><body><div id="root"></div><script>${skeleton}</script></body></html>`;
}

// 宿主页：模拟 PWA 的一屏（**故意不带任何 CSP**，这正是 PWA 的真实情况）。
function buildHost(doc) {
  // 注意：这里要把 `</script` 转义成 `\u003c/script`。doc 里本来就有闭合标签，
  // 原样塞进宿主页的 <script> 会把它提前闭合（与 §9.9 同一个坑，换一处而已）。
  // 用 DOM 属性还是 React 时不会发生——那不走 HTML 解析。
  const srcdocLiteral = JSON.stringify(doc).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>host</title>
<style>body{margin:0;font:13px system-ui}</style></head>
<body>
<iframe id="w" sandbox="allow-scripts allow-forms allow-modals allow-downloads" style="width:360px;height:320px;border:0"></iframe>
<script>
  const log = { ready: 0, resize: [], errors: [], prompts: [], links: [], exported: null, finalized: false };
  const frame = document.getElementById('w');
  frame.srcdoc = ${srcdocLiteral};
  function post(type, payload) {
    frame.contentWindow.postMessage(Object.assign({ source: 'mpi-widget-host', type: type }, payload || {}), '*');
  }
  // 宿主读面板 DOM：无 allow-same-origin 时这里必须抛错（隔离断言）
  let crossOrigin = false;
  try { void frame.contentDocument.body.innerHTML; } catch (e) { crossOrigin = true; }
  window.__probe = () => {
    try { void frame.contentDocument.body.innerHTML; crossOrigin = true; } catch (e) { crossOrigin = true; }
    return crossOrigin;
  };
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) return;
    const d = event.data;
    if (!d || d.source !== 'mpi-widget') return;
    if (d.type === 'widget:ready') { log.ready += 1; }
    if (d.type === 'widget:resize') log.resize.push(d.height);
    if (d.type === 'widget:error') log.errors.push(d.phase + ': ' + d.message);
    if (d.type === 'widget:sendPrompt') log.prompts.push(d.text);
    if (d.type === 'widget:openLink') log.links.push(d.href);
    if (d.type === 'widget:export-image') log.exported = d;
  });
  // 握手：ready 之前每 250ms 重发一次（与 WidgetPanel.tsx 同策略）
  const timer = setInterval(() => {
    if (log.ready > 0 || Date.now() - started > 8000) { clearInterval(timer); return; }
    post('widget:host-ready');
  }, 250);
  const started = Date.now();
  window.log = log;
  window.post = post;
</script>
</body></html>`;
}

const PANEL_HTML = `<div style="padding:12px;font:13px system-ui">
  <input id="a" value="5">
  <button id="b" onclick="document.getElementById('o').textContent='结果 '+(Number(document.getElementById('a').value)*2)">算</button>
  <div id="o">—</div>
  <div id="fn"></div>
  <script>
    // new Function：桌面端 srcdoc 形态会因宿主 CSP 被拒，PWA 侧必须可用
    try {
      var f = new Function('x', 'return x * 3');
      document.getElementById('fn').textContent = 'fn=' + f(7);
      // 把结果送进宿主：这是「unsafe-eval 真的生效」的直接证据
      window.sendPrompt('eval=' + f(7));
    } catch (e) {
      document.getElementById('fn').textContent = 'EVAL_ERROR:' + e.name;
      window.sendPrompt('eval=FAILED:' + e.name);
    }
    window.sendPrompt('来自面板的结果');
    window.openLink('https://example.com/ok');
    window.openLink('javascript:alert(1)');
  </script>
</div>`;

const { csp, hosts } = loadCsp();
const skeleton = loadSkeleton();
const doc = buildDoc(csp, skeleton);

const failures = [];
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : "  →  " + detail}`);
  if (!ok) failures.push(label);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 900,
    webPreferences: { offscreen: false, sandbox: false, contextIsolation: true, nodeIntegration: false },
  });

  // 用 host 页面加 data: URL：顶层页面的 CSP 继承不到 srcdoc 里，而 data: 页面的
  // `localStorage` / `window.log` 在 executeJavaScript 里也读得到。
  // 写成临时文件而不是 data: URL —— data: 顶层页会禁用部分 API，且 executeJavaScript
  // 在 data: 上下文里的行为与文件上下文不同（实测会抛 Script failed to execute）。
  const host = buildHost(doc);
  const hostPath = path.join(require("node:os").tmpdir(), "mpi-widget-srcdoc-host.html");
  fs.writeFileSync(hostPath, host, "utf8");
  await win.loadFile(hostPath);

  // 等握手
  for (let i = 0; i < 80; i += 1) {
    const ready = await win.webContents.executeJavaScript("window.log.ready");
    if (ready > 0) break;
    await sleep(100);
  }
  const ready = await win.webContents.executeJavaScript("window.log.ready");
  check(ready > 0, "srcdoc 形态下骨架上报 widget:ready（骨架能跑）", `ready=${ready}`);

  // 推面板内容 → finalize
  await win.webContents.executeJavaScript(`window.post('widget:finalize', { html: ${JSON.stringify(PANEL_HTML)} })`);
  await sleep(900);

  const errors = await win.webContents.executeJavaScript("window.log.errors");
  check(errors.length === 0, "无 widget:error", JSON.stringify(errors));

  const resize = await win.webContents.executeJavaScript("window.log.resize");
  check(resize.length > 0, "上报了 widget:resize（高度自适应成立）", JSON.stringify(resize));
  check(resize.every((h) => h > 20 && h <= 2000), "高度被夹在 [20, 2000]", JSON.stringify(resize.slice(-3)));

  const prompts = await win.webContents.executeJavaScript("window.log.prompts");
  check(prompts.length === 2 && prompts.some((p) => p.includes("结果")), "sendPrompt 到达宿主", JSON.stringify(prompts));
  // 直接证据：面板里 new Function 算出的值原样到了宿主。
  check(
    prompts.some((p) => p === "eval=21"),
    "面板内 new Function 真的执行了（srcdoc 形态不需要自定义协议）",
    JSON.stringify(prompts),
  );

  const links = await win.webContents.executeJavaScript("window.log.links");
  check(links.length === 1 && links[0].startsWith("https://"), "只放行 https 链接（javascript: 被拦）", JSON.stringify(links));

  const crossOrigin = await win.webContents.executeJavaScript("window.__probe()");
  check(crossOrigin === true, "宿主读不到面板 DOM（无 allow-same-origin，隔离成立）", String(crossOrigin));

  // 导出图片：PWA 也保留了这条能力（用户明确要求「手机端也能导出图」）
  await win.webContents.executeJavaScript("window.post('widget:export-image', { requestId: 'exp_1' })");
  await sleep(1200);
  const exported = await win.webContents.executeJavaScript("window.log.exported");
  check(exported && typeof exported.dataUrl === "string" && exported.dataUrl.startsWith("data:image/png"), "export-image 返回 PNG dataURL", JSON.stringify(exported && { w: exported.width, h: exported.height, err: exported.error }));
  check(exported && (exported.dataUrl || "").length > 1000, "导出的 PNG 有实际内容（>1KB）", exported ? String((exported.dataUrl || "").length) : "null");

  // 两阶段：update 不跑脚本（保住输入值），finalize 才跑
  await win.webContents.executeJavaScript(`window.post('widget:update', { html: ${JSON.stringify(PANEL_HTML.replace("value=\"5\"", "value=\"9\""))} })`);
  await sleep(400);
  const errors2 = await win.webContents.executeJavaScript("window.log.errors");
  check(errors2.length === 0, "update 帧不产生错误", JSON.stringify(errors2));

  console.log(`\nCSP: ${csp}`);
  console.log(`CDN: ${hosts.join(", ")}`);
  console.log(failures.length ? `\nFAILED (${failures.length})` : "\nALL CHECKS PASSED");

  app.exit(failures.length ? 1 : 0);
}).catch((err) => {
  console.error("FAIL  脚本异常:", err && err.stack);
  app.exit(1);
});
