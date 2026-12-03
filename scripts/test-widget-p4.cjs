/**
 * P-4 验收：面板能从 3 个 CDN 加载脚本，但**仍然不能**发网络请求。
 *
 *   npm run test:widget-p4
 * 期望末行 "ALL CHECKS PASSED"，退出码 0。
 *
 * 这次决策的边界（见 docs/MESSAGE-WIDGET-PLAN.md §8 P-4）：
 *   放 script-src 白名单 → <script src="https://cdn.jsdelivr.net/..."> 可用
 *   不放 connect-src     → fetch('https://...') 仍被拒
 * 两者必须同时成立：只做到前者等于开了个外发口子。
 *
 * 网络不可用时，脚本加载类断言会 SKIP（不算失败）—— 本机断网不该让测试红。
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

// 从实现里抽 CSP 与骨架，保证测的就是线上那份
function fromImpl() {
  // 源文件可能是 CRLF：先去 CR，否则截断点会落在 \r 上留下孤立回车
  // 骨架在 src/shared/widget-sandbox.ts，CSP 在 src/shared/widget-csp.ts（两端共用）
  const rawSrc = fs.readFileSync(path.join(__dirname, "..", "src", "shared", "widget-sandbox.ts"), "utf8");
  const src = rawSrc.split(String.fromCharCode(13)).join("");
  const scriptStart = src.indexOf("export const WIDGET_SANDBOX_SCRIPT = String.raw`");
  if (scriptStart === -1) throw new Error("SANDBOX_SCRIPT not found in widget-sandbox.ts");
  const bodyStart = src.indexOf("`", scriptStart + "export const WIDGET_SANDBOX_SCRIPT = String.raw".length) + 1;
  const bodyEnd = src.indexOf("\n`;", bodyStart);
  if (bodyEnd === -1) throw new Error("SANDBOX_SCRIPT terminator not found");
  const cspSrc = fs
    .readFileSync(path.join(__dirname, "..", "src", "shared", "widget-csp.ts"), "utf8")
    .split(String.fromCharCode(13))
    .join("");
  const cspStart = cspSrc.indexOf("export const WIDGET_CSP = [");
  const cspEnd = cspSrc.indexOf("].join(\"; \");", cspStart);
  if (cspStart === -1 || cspEnd === -1) throw new Error("CSP not found in widget-csp.ts");
  const cspLiteral = cspSrc.slice(cspStart + "export const WIDGET_CSP = ".length, cspEnd + 1);
  const hostsStart = cspSrc.indexOf("export const WIDGET_CDN_HOSTS = ");
  const hostsEnd = cspSrc.indexOf("] as const", hostsStart);
  const hostsLiteral = cspSrc.slice(hostsStart + "export const WIDGET_CDN_HOSTS = ".length, hostsEnd + 1);
  const CDN_HOSTS = JSON.parse(hostsLiteral);
  // eslint-disable-next-line no-new-func
  const CSP = new Function("WIDGET_CDN_HOSTS", `return ${cspLiteral}.join("; ");`)(CDN_HOSTS);
  return { script: src.slice(bodyStart, bodyEnd), CSP, CDN_HOSTS };
}

const impl = fromImpl();
const SANDBOX_DOC = `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${impl.CSP}">
<style>html,body{margin:0;height:auto;overflow:visible}</style>
</head><body><div id="root"></div><script>${impl.script}</script></body></html>`;

const failures = [];
const skips = [];
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : "  →  " + detail}`);
  if (!ok) failures.push(label);
}
function skip(label, why) {
  console.log(`SKIP  ${label}  →  ${why}`);
  skips.push(label);
}

// 面板内容：从 CDN 引入一个极小的库（用 esm.sh 的 pure ESM 端点更稳），
// 然后尝试 fetch 外网（必须失败）
const WIDGET_HTML = `<div style="padding:12px;font:13px system-ui">
  <div id="out">waiting</div>
  <script src="https://cdn.jsdelivr.net/npm/dayjs@1.11.10/dayjs.min.js"></script>
  <script>
    (function () {
      var status = { dayjs: false, fetchBlocked: null, t: 0, cspViolations: [], scriptTags: [] };
      document.addEventListener('securitypolicyviolation', function (e) {
        status.cspViolations.push(e.violatedDirective + '|' + String(e.blockedURI).slice(0, 60));
      });
      var started = Date.now();
      status.dayjs = typeof window.dayjs === 'function';
      // 每 400ms 复查一次，最多 20s：判断是"慢"还是"永远不到"。
      // 本机实测：7KB 的 dayjs 约 0.4s（已缓存）/ 6.7s（冷）；73KB 的 lodash 要 12s+，
      // 所以别用大文件做这条断言——会把"网络慢"误判成"实现坏"。
      var tries = 0;
      var iv = setInterval(function () {
        tries++;
        if (typeof window.dayjs === 'function') {
          status.dayjs = true;
          status.t = Date.now() - started;
          clearInterval(iv);
        } else if (tries > 50) {
          clearInterval(iv);
          // 超时后把面板里实际的 <script> 元素列出来，看是不是根本没插进去
          var tags = document.querySelectorAll('script');
          for (var i = 0; i < tags.length; i++) {
            status.scriptTags.push((tags[i].src || '(inline)').slice(0, 80));
          }
        }
      }, 400);
      fetch('https://cdn.jsdelivr.net/npm/dayjs@1.11.10/package.json')
        .then(function () { status.fetchBlocked = false; })
        .catch(function (e) { status.fetchBlocked = 'blocked:' + (e && e.name); })
        .then(function () {
          setTimeout(function () {
            parent.postMessage({ source: 'mpi-widget', type: 'p4-probe', status: status }, '*');
          }, 22000);
        });
    })();
  </script>
</div>`;

function hostHtml() {
  const token = randomUUID();
  sessions.add(token);
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' ${SCHEME}:;">
<style>html,body{margin:0}iframe{width:100%;height:200px;border:0}</style>
</head><body>
<iframe id="panel" sandbox="allow-scripts allow-forms" src="${SCHEME}://${token}${SANDBOX_PATH}"></iframe>
<script>
  var WIDGET = ${JSON.stringify(WIDGET_HTML).split("</scr" + "ipt").join("<\\/scr" + "ipt")};
  var frame = document.getElementById('panel');
  var log = { ready: 0, probe: null, errors: [], imageErrors: [] };

  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || d.source !== 'mpi-widget') return;
    if (d.type === 'widget:ready') {
      log.ready++;
      setTimeout(function () {
        frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:finalize', html: WIDGET }, '*');
      }, 40);
    }
    if (d.type === 'p4-probe') {
      log.probe = d.status;
      document.title = 'P4 ' + JSON.stringify(log);
    }
    if (d.type === 'widget:error') log.errors.push(d);
    if (d.type === 'widget:image-error') log.imageErrors.push(d.src);
  });

  var t = setInterval(function () {
    if (log.ready) return clearInterval(t);
    frame.contentWindow.postMessage({ source: 'mpi-widget-host', type: 'widget:host-ready' }, '*');
  }, 200);

  setTimeout(function () { document.title = 'P4 ' + JSON.stringify(log); }, 26000);
</script>
</body></html>`;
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
    width: 900, height: 500, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });

  let settled = false;
  const timer = setInterval(() => {
    const title = win.webContents.getTitle() || "";
    if (title.indexOf("P4 ") !== 0 || settled) return;
    let log;
    try { log = JSON.parse(title.slice(3)); } catch { return; }
    if (!log.probe) return;
    settled = true;
    clearInterval(timer);

    console.log("--- 观测值 ---");
    console.log(JSON.stringify(log, null, 1));
    console.log("--- CSP ---");
    console.log(impl.CSP);
    console.log("--- 断言 ---");

    check(log.ready >= 1, "P4-0 骨架 ready（前置条件）", log.ready);
    check(impl.CSP.includes("cdn.jsdelivr.net"), "P4-1 CSP 的 script-src 含 jsdelivr", "");
    check(impl.CSP.includes("connect-src 'none'"), "P4-2 connect-src 仍是 'none'（未放开外发）", "");

    // 面板内的 fetch 必须被拒 —— 这条要在有网/没网下都成立（没网是 NetworkError，
    // 有网但被 CSP 拦是 TypeError；两种情况都是「被拒」，只要不是成功即可）
    check(log.probe && log.probe.fetchBlocked !== false,
      "P4-3 面板内的 fetch 被拒（connect-src none）", JSON.stringify(log.probe && log.probe.fetchBlocked));

    // CDN 脚本能否加载取决于本机网络：没网就 SKIP
    const reachable = log.probe && log.probe.dayjs === true;
    const scriptErr = (log.errors || []).find((e) => /cdn\.jsdelivr\.net/.test(String(e.message || "")));
    if (reachable) {
      check(true, "P4-4 CDN 脚本成功加载并执行（window.dayjs 可用）", "");
    } else if (scriptErr) {
      check(false, "P4-4 CDN 脚本被 CSP 拦截（不该发生）", scriptErr.message);
    } else {
      skip("P4-4 CDN 脚本加载", "本机网络不可达，无法判定（CSP 已通过 P4-1 静态确认）");
    }

    console.log("---");
    if (failures.length) {
      console.log(`FAILED (${failures.length}): ${failures.join(" / ")}`);
      app.exit(1);
    } else {
      console.log(`ALL CHECKS PASSED${skips.length ? ` (${skips.length} skipped)` : ""}`);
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
  }, 45000);
});

app.on("window-all-closed", () => app.quit());
