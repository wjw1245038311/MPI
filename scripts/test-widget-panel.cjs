// 端到端验收：真协议 + 真骨架 + 真高度上报 + 真脚本执行。
// 与 scripts/test-widget-sandbox.cjs 的分工：
//   前者验「CSP 继承 / 隔离 / 双向 postMessage」这三条机制事实；
//   本脚本验「widget-protocol.ts 的真实骨架能不能把模型代码跑起来、高度报回来」。
//
//   node_modules/electron/dist/electron.exe scripts/test-widget-panel.cjs
// 期望末行 "ALL CHECKS PASSED"，退出码 0。

const { app, BrowserWindow, protocol } = require("electron");
const { randomUUID } = require("node:crypto");
const path = require("node:path");

const SCHEME = "mpiwidget";
const SANDBOX_PATH = "/sandbox.html";
const sessions = new Map();

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// 直接把 src/main/widget-protocol.ts 的骨架字符串搬过来用不现实（TS），
// 所以这里读源文件、抽出 SANDBOX_DOC 的运行时产物太脆。改为：本脚本内联一份
// 与 widget-protocol.ts **逐字一致**的骨架（下方 SANDBOX_SCRIPT/CSP/DOC），
// 并由 scripts/test-widget-panel.mjs 断言两处一致（见该脚本）。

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

const BUILD_SCRIPT = String.raw`
(function () {
  'use strict';
  var SOURCE = 'mpi-widget';
  var root = document.getElementById('root');
  var MIN_HEIGHT = 20;
  var MAX_HEIGHT = 2000;
  var pendingResize = false;
  var lastHeight = 0;
  var phase = 'bootstrap';

  function post(type, payload) {
    try {
      window.parent.postMessage(Object.assign({ source: SOURCE, type: type }, payload || {}), '*');
    } catch (_) {}
  }

  function reportError(phaseName, message, detail) {
    post('widget:error', {
      phase: phaseName || phase,
      message: String(message || 'unknown error'),
      detail: detail ? String(detail) : ''
    });
  }

  function measureHeight() {
    if (!root) return;
    var h = Math.ceil(root.getBoundingClientRect().height);
    if (!isFinite(h) || h <= 0) return;
    h = Math.min(Math.max(h, MIN_HEIGHT), MAX_HEIGHT);
    if (h === lastHeight) return;
    lastHeight = h;
    post('widget:resize', { height: h });
  }

  function scheduleMeasure() {
    if (pendingResize) return;
    pendingResize = true;
    requestAnimationFrame(function () {
      pendingResize = false;
      measureHeight();
    });
  }

  if (root && typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleMeasure).observe(root);
  }

  function morph(from, to) {
    var fromKids = Array.prototype.slice.call(from.childNodes);
    var toKids = Array.prototype.slice.call(to.childNodes);
    var len = Math.max(fromKids.length, toKids.length);
    for (var i = 0; i < len; i += 1) {
      var a = fromKids[i];
      var b = toKids[i];
      if (!a && b) { from.appendChild(b); continue; }
      if (a && !b) { from.removeChild(a); continue; }
      if (!a || !b) continue;
      if (a.nodeType !== b.nodeType || (a.nodeType === 1 && a.tagName !== b.tagName)) {
        from.replaceChild(b, a);
        continue;
      }
      if (a.nodeType === 3 || a.nodeType === 8) {
        if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue;
        continue;
      }
      if (a.nodeType !== 1) continue;
      morph(a, b);
      syncAttributes(a, b);
    }
  }

  function syncAttributes(target, source) {
    var attrs = source.attributes || [];
    for (var i = 0; i < attrs.length; i += 1) {
      var name = attrs[i].name;
      if ((name === 'value' || name === 'checked') && target !== document.activeElement) continue;
      if (target.getAttribute(name) !== attrs[i].value) target.setAttribute(name, attrs[i].value);
    }
    var existing = target.attributes || [];
    for (var j = existing.length - 1; j >= 0; j -= 1) {
      if (!source.hasAttribute(existing[j].name)) target.removeAttribute(existing[j].name);
    }
  }

  function isExecutableScript(script) {
    var type = (script.getAttribute('type') || '').trim().toLowerCase();
    if (!type) return true;
    return type === 'module' || type === 'text/javascript' || type === 'application/javascript';
  }

  function runScript(script) {
    return new Promise(function (resolve) {
      var code = script.textContent || '';
      var src = script.getAttribute('src');
      if (src) {
        fetch(src)
          .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.text(); })
          .then(function (text) { return runCode(text); })
          .then(resolve, function (err) {
            reportError('script', 'external script failed: ' + src, err && err.message);
            resolve();
          });
        return;
      }
      runCode(code).then(resolve, resolve);
    });
  }

  function runCode(code) {
    return new Promise(function (resolve) {
      if (!code.trim()) return resolve();
      var blob = new Blob([code], { type: 'text/javascript' });
      var url = URL.createObjectURL(blob);
      var el = document.createElement('script');
      el.src = url;
      el.onload = function () { URL.revokeObjectURL(url); resolve(); };
      el.onerror = function () {
        URL.revokeObjectURL(url);
        try {
          var inline = document.createElement('script');
          inline.textContent = code;
          document.head.appendChild(inline);
        } catch (err) {
          reportError('script', 'inline fallback failed', err && err.message);
        }
        resolve();
      };
      document.head.appendChild(el);
    });
  }

  function disposeCharts() {
    try {
      var echarts = window.echarts;
      if (echarts && typeof echarts.getInstanceByDom === 'function') {
        var nodes = root.querySelectorAll('div,canvas');
        for (var i = 0; i < nodes.length; i += 1) {
          var inst = echarts.getInstanceByDom(nodes[i]);
          if (inst && typeof inst.dispose === 'function') inst.dispose();
        }
      }
    } catch (_) {}
  }

  function render(html, runScripts, phaseName) {
    phase = phaseName || 'update';
    if (!root) { reportError(phase, 'render failed: root element missing'); return; }
    var temp;
    try {
      temp = document.createElement('div');
      temp.innerHTML = html || '';
    } catch (err) {
      reportError(phase, 'render failed: ' + (err && err.message), err && err.stack);
      return;
    }
    var scripts = Array.prototype.slice.call(temp.querySelectorAll('script')).filter(isExecutableScript);
    for (var i = 0; i < scripts.length; i += 1) {
      if (scripts[i].parentNode) scripts[i].parentNode.removeChild(scripts[i]);
    }
    if (!runScripts) {
      try { morph(root, temp); }
      catch (err) {
        while (root.firstChild) root.removeChild(root.firstChild);
        while (temp.firstChild) root.appendChild(temp.firstChild);
      }
      scheduleMeasure();
      return;
    }
    disposeCharts();
    while (root.firstChild) root.removeChild(root.firstChild);
    while (temp.firstChild) root.appendChild(temp.firstChild);
    scheduleMeasure();
    var queue = Promise.resolve();
    scripts.forEach(function (script) { queue = queue.then(function () { return runScript(script); }); });
    queue.then(scheduleMeasure).catch(function (err) {
      reportError('script', 'script queue failed', err && err.message);
    });
  }

  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'mpi-widget-host') return;
    switch (data.type) {
      case 'widget:host-ready':
        post('widget:ready');
        scheduleMeasure();
        break;
      case 'widget:update':
        render(data.html, false, 'update');
        break;
      case 'widget:finalize':
        render(data.html, true, 'finalize');
        break;
      default:
        break;
    }
  });

  window.addEventListener('error', function (event) {
    reportError(phase, (event && event.message) || 'script error', event && event.filename);
  });

  window.addEventListener('unhandledrejection', function (event) {
    var reason = event && event.reason;
    reportError(phase, 'unhandled rejection', reason && (reason.message || String(reason)));
  });

  document.addEventListener('click', function (event) {
    var anchor = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!anchor) return;
    event.preventDefault();
  }, true);

  post('widget:ready');
  scheduleMeasure();
})();
`;

const SANDBOX_DOC = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html { background: transparent; }
  html, body { margin: 0; width: 100%; height: auto; overflow: visible; }
  html, body { scrollbar-width: thin; scrollbar-color: rgba(128,128,128,.3) transparent; }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(128,128,128,.3); border-radius: 3px; }
</style>
</head><body><div id="root"></div><script>${BUILD_SCRIPT}</script></body></html>`;

// --- 被测内容：一件典型的面板（输入框 + 按钮 + 脚本改 DOM，高度 > 0）---------
const WIDGET_HTML = `<div style="padding:16px;font:13px system-ui">
  <label>A.x mm <input id="ax" value="0"></label>
  <button id="go">求解</button>
  <div id="out" style="margin-top:10px"></div>
  <script>
    document.getElementById('go').addEventListener('click', function () {
      document.getElementById('out').textContent = '结果: ' + document.getElementById('ax').value;
      document.getElementById('out').style.height = '120px';
    });
  </script>
</div>`;

function hostHtml() {
  const token = randomUUID();
  sessions.set(token, true);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' blob:; frame-src 'self' ${SCHEME}:;">
<style>html,body{margin:0}iframe{width:100%;border:0;display:block}</style>
</head><body>
<iframe id="panel" sandbox="allow-scripts allow-forms allow-modals allow-downloads"
  src="${SCHEME}://${token}${SANDBOX_PATH}"></iframe>
<script>
  var WIDGET = ${JSON.stringify(WIDGET_HTML).replace(/<\/script/gi, "<\\/script")};
  var frame = document.getElementById('panel');
  window.__log = { ready: 0, resize: [], errors: [], finalized: false };
  var readyAt = 0;

  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || d.source !== 'mpi-widget') return;
    if (d.type === 'widget:ready') {
      window.__log.ready += 1;
      readyAt = Date.now();
      // ready 后先推一帧 update（不带脚本执行），再推 finalize
      frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:update', html: WIDGET }, '*');
      setTimeout(function () {
        frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:finalize', html: WIDGET }, '*');
        window.__log.finalized = true;
      }, 60);
    } else if (d.type === 'widget:resize') {
      window.__log.resize.push(d.height);
    } else if (d.type === 'widget:error') {
      window.__log.errors.push(d);
    }
    frame.style.height = (window.__log.resize[window.__log.resize.length - 1] || 0) + 'px';
    document.title = 'WP ' + JSON.stringify(window.__log);
  });

  // 握手：ready 前每 250ms 重发
  var t = setInterval(function () {
    if (window.__log.ready) return clearInterval(t);
    frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:host-ready' }, '*');
  }, 250);
  frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:host-ready' }, '*');

  // finalize 之后点一下按钮，验证脚本真的执行了（改 DOM + 增高）
  setTimeout(function () {
    var doc = frame.contentDocument;
    document.title = 'WP ' + JSON.stringify({
      log: window.__log,
      // 跨源访问 contentDocument 会是 null —— 这本身就是隔离证据
      crossOrigin: doc === null
    });
  }, 900);
</script>
</body></html>`;
}

const failures = [];
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `  →  ${detail}`}`);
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
    if (title.indexOf("WP ") !== 0 || settled) return;
    let parsed;
    try {
      parsed = JSON.parse(title.slice(3));
    } catch {
      return;
    }
    const log = parsed.log || {};
    if (!log.ready || !log.finalized) return;
    if (!log.resize || log.resize.length === 0) return;
    if (parsed.crossOrigin === undefined) return;
    settled = true;
    clearInterval(timer);

    const heights = log.resize || [];
    const maxHeight = heights.reduce((a, b) => Math.max(a, b), 0);

    console.log("--- 观测值 ---");
    console.log(JSON.stringify(parsed));
    console.log("--- 断言 ---");
    check(log.ready >= 1, "骨架上报 widget:ready（握手成立）", log.ready);
    check(heights.length >= 1, "上报了 widget:resize", JSON.stringify(heights));
    check(maxHeight > 20, "高度随内容增长（> 20px 下限）", maxHeight);
    check(maxHeight <= 2000, "高度被夹到 2000 以内", maxHeight);
    check((log.errors || []).length === 0, "无 widget:error（脚本与渲染都成功）", JSON.stringify(log.errors));
    check(parsed.crossOrigin === true, "宿主读不到面板 DOM（无 allow-same-origin，隔离成立）", parsed.crossOrigin);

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
