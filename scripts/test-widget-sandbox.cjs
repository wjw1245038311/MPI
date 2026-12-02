// P-1 / P-2 / P-4 验收：对话内 HTML 面板沙箱的 CSP 与 postMessage 行为。
//
// 背景与用途见 docs/MESSAGE-WIDGET-PLAN.md §7.1。三组被测形态：
//   P-1a  mpiwidgetdemo://<token>/sandbox.html   ← 方案 B 采用的形态（自定义协议）
//   P-1b  iframe srcdoc                           ← 方案 A 的形态（对照组）
//   P-1c  blob: URL                               ← 参照组
//
// 宿主页面复刻 MPI 主窗口 CSP（src/renderer/index.html 第 6 行，**没有 unsafe-eval**）。
// 每个子框架自带一份允许 unsafe-eval 的 <meta CSP>，用来判断「自带策略能否放宽继承来的策略」。
//
// 断言（全部通过才退出 0）：
//   A1  自定义协议的文档不被宿主 CSP 的 script-src 约束（new Function 可跑）
//   A2  srcdoc 的文档被宿主的 script-src 约束（new Function 被拒）—— 方案 A 不可用
//   A3  三个形态都是 opaque origin（document.cookie 抛 SecurityError、parent.document 抛错）
//   A4  自带的 <meta CSP> 在三个形态里都生效（img-src 拦不住时说明骨架 CSP 是空的）
//   A5  无 allow-same-origin 时双向 postMessage 可用
//
// 运行：
//   cd <repo>
//   node_modules/electron/dist/electron.exe scripts/test-widget-sandbox.cjs
// 期望：末行 "ALL CHECKS PASSED"，退出码 0。

const { app, BrowserWindow, protocol } = require("electron");
const { randomUUID } = require("node:crypto");

// 宿主的 CSP 必须与 src/renderer/index.html 保持同源，否则测到的是另一套策略。
const HOST_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "frame-src 'self' mpiwidgetdemo: blob: data:",
  "media-src 'self' blob:",
].join("; ");

const SCHEME = "mpiwidgetdemo";
const sessions = new Set();

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

function sandboxDoc(tag) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'none'">
</head><body><div id="root">${tag}</div><script>
(function () {
  var out = { tag: ${JSON.stringify(tag)}, eval: null, cookie: null, parentDom: null, selfCsp: null };
  var violations = [];
  document.addEventListener("securitypolicyviolation", function (e) {
    violations.push(e.violatedDirective);
  });
  // 用一张 https 图片做探针：自带 CSP 若生效，img-src 会拦掉它并触发违规事件。
  try {
    var probe = document.createElement("img");
    probe.src = "https://example.invalid/csp-probe.png";
    document.body.appendChild(probe);
  } catch (e) { violations.push("append-threw:" + (e && e.name)); }
  try { out.eval = "ok:" + new Function("return 1 + 1")(); }
  catch (e) { out.eval = "blocked:" + (e && e.name); }
  try { out.cookie = "readable:" + String(document.cookie || ""); }
  catch (e) { out.cookie = "threw:" + (e && e.name); }
  try { void window.parent.document.body; out.parentDom = "reachable"; }
  catch (e) { out.parentDom = "blocked:" + (e && e.name); }
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || d.kind !== "p1-ping") return;
    parent.postMessage({ kind: "p1-pong", payload: { tag: ${JSON.stringify(tag)}, nonce: d.nonce } }, "*");
  });
  setTimeout(function () {
    out.selfCsp = violations.length ? "enforced" : "NOT-ENFORCED";
    parent.postMessage({ kind: "p1-selfcheck", payload: out }, "*");
  }, 80);
})();
</script></body></html>`;
}

function hostHtml() {
  const token = randomUUID();
  sessions.add(token);
  const doc = sandboxDoc("P-1b srcdoc");
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${HOST_CSP}">
<style>html,body{margin:0}iframe{width:100%;height:40px;border:0;display:block}</style>
</head><body>
<iframe id="a" sandbox="allow-scripts allow-forms allow-modals allow-downloads"
  src="${SCHEME}://${token}/sandbox.html"></iframe>
<iframe id="b" sandbox="allow-scripts allow-forms allow-modals allow-downloads"></iframe>
<iframe id="c" sandbox="allow-scripts allow-forms allow-modals allow-downloads"></iframe>
<script>
  var DOC = ${JSON.stringify(doc).replace(/<\/script/gi, "<\\/script")};
  document.getElementById("b").srcdoc = DOC;
  document.getElementById("c").src = URL.createObjectURL(
    new Blob([DOC.split("P-1b srcdoc").join("P-1c blob")], { type: "text/html" }));

  window.__p1 = [];
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d) return;
    if (d.kind === "p1-selfcheck") {
      window.__p1.push(d.payload);
      ["a", "b", "c"].forEach(function (id) {
        var el = document.getElementById(id);
        if (el && el.contentWindow) el.contentWindow.postMessage({ kind: "p1-ping", nonce: "ping-" + id }, "*");
      });
    } else if (d.kind === "p1-pong") {
      window.__p1.push({ tag: d.payload.tag, pmHostToFrame: "ok", nonce: d.payload.nonce });
    } else {
      return;
    }
    document.title = "P1 " + JSON.stringify(window.__p1);
  });
</script>
</body></html>`;
}

const KEYS = ["P-1a mpiwidgetdemo", "P-1b srcdoc", "P-1c blob"];
const failures = [];

function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `  →  ${detail}`}`);
  if (!ok) failures.push(label);
}

app.whenReady().then(() => {
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    if (!sessions.has(url.hostname)) return new Response("expired", { status: 404 });
    return new Response(sandboxDoc("P-1a mpiwidgetdemo"), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  });

  const win = new BrowserWindow({
    width: 900,
    height: 400,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
  });

  let settled = false;
  const timer = setInterval(() => {
    const title = win.webContents.getTitle() || "";
    if (title.indexOf("P1 ") !== 0) return;
    let parsed;
    try {
      parsed = JSON.parse(title.slice(3));
    } catch {
      return;
    }
    const byTag = new Map();
    for (const p of parsed) {
      if (!p || !p.tag) continue;
      byTag.set(p.tag, Object.assign(byTag.get(p.tag) || {}, p));
    }
    const ready = KEYS.every((k) => {
      const r = byTag.get(k);
      return r && "eval" in r && r.pmHostToFrame === "ok";
    });
    if (!ready || settled) return;
    settled = true;
    clearInterval(timer);
    report(byTag);
  }, 150);

  function report(byTag) {
    const a = byTag.get(KEYS[0]);
    const b = byTag.get(KEYS[1]);
    const c = byTag.get(KEYS[2]);

    console.log("--- 观测值 ---");
    for (const k of KEYS) console.log(JSON.stringify(byTag.get(k)));

    console.log("--- 断言 ---");
    check(/^ok:/.test(String(a.eval)), "A1 自定义协议不继承宿主 script-src（new Function 可跑）", a.eval);
    check(/^blocked:/.test(String(b.eval)), "A2 srcdoc 继承宿主 script-src（new Function 被拒）", b.eval);
    check(/^blocked:/.test(String(c.eval)), "A2b blob: 同样继承宿主 script-src", c.eval);
    for (const [k, r] of [[KEYS[0], a], [KEYS[1], b], [KEYS[2], c]]) {
      check(/^(threw|readable:$)/.test(String(r.cookie)), `A3 ${k} 为 opaque origin（拿不到宿主 cookie）`, r.cookie);
      check(/^blocked:/.test(String(r.parentDom)), `A3 ${k} 触不到宿主 DOM`, r.parentDom);
      check(r.selfCsp === "enforced", `A4 ${k} 自带 <meta CSP> 生效`, r.selfCsp);
      check(r.pmHostToFrame === "ok", `A5 ${k} 双向 postMessage 可用`, r.pmHostToFrame);
    }

    console.log("---");
    if (failures.length) {
      console.log(`FAILED (${failures.length}): ${failures.join(" / ")}`);
      app.exit(1);
    } else {
      console.log("ALL CHECKS PASSED");
      app.exit(0);
    }
  }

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
  }, 8000);
});

app.on("window-all-closed", () => app.quit());
