/**
 * 端到端验收（P1）：主题注入 + sendPrompt 回填 + 链接放行。
 *
 *   node_modules/electron/dist/electron.exe scripts/test-widget-p1.cjs
 * 期望末行 "ALL CHECKS PASSED"，退出码 0。
 *
 * 与前一阶段脚本的分工：
 *   test-widget-sandbox.cjs  —— CSP 继承 / 隔离 / 双向 postMessage 这三条机制事实
 *   test-widget-panel.cjs    —— 协议 + 骨架能跑起来、高度报回来
 *   test-widget-p1.cjs（本文件）—— 主题变量真的落到面板里、sendPrompt 真的回到宿主、
 *                                  javascript: 链接被挡住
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

// 直接复用主进程源文件里的骨架：把 TS 里 SANDBOX_SCRIPT 那段抽出来，
// 避免这里再抄一份导致「测试绿了但实现变了」。
function loadSandboxScript() {
  // 源文件可能是 CRLF：先删掉单独的 \r，避免截断点落在 \r 上留下孤立回车
  // （js 源里写成两行很容易被写坏，所以用字符码，不写字面反斜杠）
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
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");

const SANDBOX_DOC = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>html,body{margin:0;height:auto;overflow:visible}</style>
</head><body><div id="root"></div><script>${loadSandboxScript()}</script></body></html>`;

// 宿主给的面板代码：读 var(--color-background-primary) 与别名，点按钮 sendPrompt
const WIDGET_HTML = `<div style="padding:12px;font:13px system-ui">
  <!-- 这块 div 真正消费 var()，用来验证「变量注入了」而不只是「变量写了」 -->
  <div id="bg" style="height:10px;background:var(--color-background-primary)"></div>
  <div id="acc" style="height:10px;background:var(--accent)"></div>
  <button id="send">回填</button>
  <script>
    var bg = getComputedStyle(document.getElementById('bg')).backgroundColor;
    var acc = getComputedStyle(document.getElementById('acc')).backgroundColor;
    var alias = getComputedStyle(document.documentElement).getPropertyValue('--color-background-primary').trim();
    parent.postMessage({ source: 'mpi-widget', type: 'probe', bg: bg, acc: acc, alias: alias }, '*');
    document.getElementById('send').addEventListener('click', function () {
      window.sendPrompt('面板回填的文字');
      window.sendPrompt('x'.repeat(2000));           // 验截断
      window.openLink('javascript:alert(1)');        // 应被沙箱挡掉
      window.openLink('https://example.com/ok');     // 应放行
    });
    // 自点：宿主跨源拿不到面板 DOM，必须由面板自己触发
    setTimeout(function () { document.getElementById('send').click(); }, 350);
  </script>
</div>`;

function hostHtml() {
  const token = randomUUID();
  sessions.add(token);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' blob:; frame-src 'self' ${SCHEME}:; style-src 'self' 'unsafe-inline';">
<style>html,body{margin:0}iframe{width:100%;height:200px;border:0}</style>
</head><body>
<iframe id="panel" sandbox="allow-scripts allow-forms allow-modals allow-downloads"
  src="${SCHEME}://${token}${SANDBOX_PATH}"></iframe>
<script>
  var WIDGET = ${JSON.stringify(WIDGET_HTML).replace(/<\/script/gi, "<\\/script")};
  var frame = document.getElementById('panel');
  window.__r = { ready: 0, probe: null, prompts: [], links: [], themeAcked: false };

  function themeVars() {
    // 模拟宿主 :root 上的设计变量（值取 MPI 的亮色 token 基线）
    return {
      '--surface': 'rgb(255, 255, 255)',
      '--text': 'rgb(29, 30, 27)',
      '--border': 'rgb(231, 231, 225)',
      '--accent': 'rgb(46, 125, 82)'
    };
  }

  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d) return;
    if (d.source === 'mpi-widget') {
      if (d.type === 'widget:ready') {
        window.__r.ready++;
        frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:theme', vars: themeVars(), isDark: false }, '*');
        setTimeout(function () {
          frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:finalize', html: WIDGET }, '*');
        }, 50);
      }
      if (d.type === 'probe') window.__r.probe = d;
      if (d.type === 'widget:sendPrompt') window.__r.prompts.push(d.text);
      if (d.type === 'widget:openLink') window.__r.links.push(d.href);
    }
  });

  var t = setInterval(function () {
    if (window.__r.ready) return clearInterval(t);
    frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:host-ready' }, '*');
  }, 200);

  // 等面板渲染完点按钮，收集结果
  setTimeout(function () { document.title = 'P1 ' + JSON.stringify(window.__r); }, 1200);

  // 从宿主侧直接触发点击（跨源拿不到 DOM，所以改由内联脚本自动执行）
  // —— 这里改用 postMessage 让面板自己点：见 WIDGET_HTML 里的 probe 逻辑，
  //    按钮点击由 setTimeout 模拟，不依赖宿主跨源访问。
</script>
<script>
  // 面板加载完成后由它自己执行：这里通过再次 finalize 传一段自执行代码不可行（脚本只跑一次），
  // 所以用「宿主发 update 触发 morph + 面板内已有监听」的方式不可靠。
  // 结论：把点击逻辑放进面板的定时器里。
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
    height: 500,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });

  let settled = false;
  const timer = setInterval(() => {
    const title = win.webContents.getTitle() || "";
    if (title.indexOf("P1 ") !== 0 || settled) return;
    let r;
    try {
      r = JSON.parse(title.slice(3));
    } catch {
      return;
    }
    if (!r.probe) return;
    settled = true;
    clearInterval(timer);

    console.log("--- 观测值 ---");
    console.log(JSON.stringify(r));
    console.log("--- 断言 ---");

    // 主题：别名 --color-background-primary 应被映射到宿主的 --surface（白）
    check(String(r.probe.alias || "").includes("255") || String(r.probe.alias || "").includes("#fff"),
      "P1-1 主题变量注入：别名 --color-background-primary 落到宿主 --surface", r.probe.alias);
    check(String(r.probe.bg || "").includes("255"),
      "P1-2 面板里消费 var(--color-background-primary) 的元素拿到宿主底色", r.probe.bg);
    check(String(r.probe.acc || "").includes("46") || String(r.probe.acc || "").includes("green"),
      "P1-2b 直接使用 MPI 变量名 --accent 也生效", r.probe.acc);

    // sendPrompt：沙箱截断并转发；文本不做协议过滤（就是一段字）
    const prompts = r.prompts || [];
    check(prompts.length >= 2, "P1-3 sendPrompt 到达宿主", JSON.stringify(prompts.map((t) => t.slice(0, 20))));
    check(prompts.length > 0 && prompts.every((t) => t.length <= 500), "P1-4 sendPrompt 文本被截断到 500 字符", JSON.stringify(prompts.map((t) => t.length)));

    // openLink：javascript: 必须被沙箱自己挡掉，https 放行
    const links = r.links || [];
    check(!links.some((l) => /^javascript:/i.test(l)), "P1-5 javascript: 链接被沙箱拦截", JSON.stringify(links));
    check(links.some((l) => l.startsWith("https://")), "P1-6 https 链接放行到宿主", JSON.stringify(links));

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
  }, 10000);
});

app.on("window-all-closed", () => app.quit());
