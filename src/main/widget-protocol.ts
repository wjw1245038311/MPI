/**
 * 对话内 HTML 面板（Widget）的沙箱文档服务。
 *
 * 方案与取舍见 docs/MESSAGE-WIDGET-PLAN.md。核心事实（已在 Electron 33.4.11 实测，
 * 见 scripts/test-widget-sandbox.cjs）：
 *
 *   1. 自定义协议返回的文档**不**继承主窗口 CSP —— 所以骨架可以带 'unsafe-eval'，
 *      而不用给整个 renderer 放权。
 *   2. `srcdoc` / `blob:` 的文档**会**继承主窗口 script-src（无 unsafe-eval）——
 *      因此面板内容不能走这两条路，只能走协议。
 *   3. iframe 加 `sandbox` 但不给 `allow-same-origin`，双向 postMessage 仍可用。
 *
 * 这里只做一件事：给每个面板发一个 token，返回固定的骨架文档。
 * 面板内容一律由渲染层通过 postMessage 推入（update / finalize 两阶段），
 * 主进程不碰模型产出的任何 HTML —— 少一处转义与注入面。
 */
import { randomUUID } from "node:crypto";
import { protocol } from "electron";

const SCHEME = "mpiwidget";
/** 同时存在的面板上限。历史消息回放要重新挂载，所以用完不立即删。 */
const MAX_SESSIONS = 64;
const SANDBOX_PATH = "/sandbox.html";

type Session = { createdAt: number };
const sessions = new Map<string, Session>();

/**
 * 骨架文档。固定字符串，唯一变量是 token 由 URL 携带（文档内不需要它）。
 *
 * CSP 设计：
 *   - default-src 'none'      一切默认拒绝
 *   - script-src  'unsafe-inline' 'unsafe-eval' blob:
 *       内联骨架 + 模型代码里的 new Function（图表库常用）+ .js 走 blob
 *   - img-src data: blob:     本地图片由渲染层转 dataURL 回填（P2）；不放行 http
 *   - connect-src 'none'      面板不能自己发网络请求（P4 决策：默认最严）
 *   - frame-src 'none'        面板内不能再嵌 iframe
 *   - form-action / base-uri  'none'
 */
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

/**
 * 骨架脚本。宿主与面板之间的全部约定都在这里（协议见 docs/MESSAGE-WIDGET-PLAN.md §4.4）。
 *
 * 宿主 → 面板：widget:host-ready / widget:update / widget:finalize
 * 面板 → 宿主：widget:ready / widget:resize / widget:error
 *
 * 三个实现要点：
 *   1. 流式 update 帧只做增量 DOM patch（morph），不执行 <script>，保住 <input> 的值
 *      与图表实例；finalize 帧才清空重建并按序执行脚本。
 *   2. 高度用 ResizeObserver + rAF 节流上报，宿主侧再做抖动抑制（§4.5）。
 *   3. 任何异常都要上报带 phase 的错误，而不是静默失败——面板空白最难排查。
 */
const SANDBOX_SCRIPT = String.raw`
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
    } catch (_) {
      /* 宿主可能正在卸载 */
    }
  }

  function reportError(phaseName, message, detail) {
    post('widget:error', {
      phase: phaseName || phase,
      message: String(message || 'unknown error'),
      detail: detail ? String(detail) : ''
    });
  }

  // ---- 高度 ---------------------------------------------------------------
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

  // ---- DOM 增量 patch ------------------------------------------------------
  // 只处理元素节点；文本节点整体替换即可（流式中文本每次都在变）。
  // 保留同构节点与它们的子节点，才能让 <input> 的值、canvas、图表实例活过每一帧。
  function morph(from, to) {
    var fromKids = Array.prototype.slice.call(from.childNodes);
    var toKids = Array.prototype.slice.call(to.childNodes);
    var len = Math.max(fromKids.length, toKids.length);
    for (var i = 0; i < len; i += 1) {
      var a = fromKids[i];
      var b = toKids[i];
      if (!a && b) {
        from.appendChild(b);
        continue;
      }
      if (a && !b) {
        from.removeChild(a);
        continue;
      }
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
      // 输入控件的活动值与用户输入优先：属性回写会打断正在输入的用户
      if ((name === 'value' || name === 'checked') && target !== document.activeElement) {
        continue;
      }
      if (target.getAttribute(name) !== attrs[i].value) {
        target.setAttribute(name, attrs[i].value);
      }
    }
    var existing = target.attributes || [];
    for (var j = existing.length - 1; j >= 0; j -= 1) {
      if (!source.hasAttribute(existing[j].name)) target.removeAttribute(existing[j].name);
    }
  }

  // ---- 脚本执行 -----------------------------------------------------------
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
        // 外部脚本：CSP 只放行 blob:，其余一律失败上报（不放行 http，见 CSP）
        fetch(src)
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            return res.text();
          })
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
        // blob 被拦时退回内联执行（骨架 CSP 允许 unsafe-inline）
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
    // 模型常用 ECharts：同一容器二次 init 会抛 "already initialized"，
    // finalize 重建前先释放，避免面板在流式结束后变空白。
    try {
      var echarts = window.echarts;
      if (echarts && typeof echarts.getInstanceByDom === 'function') {
        var nodes = root.querySelectorAll('div,canvas');
        for (var i = 0; i < nodes.length; i += 1) {
          var inst = echarts.getInstanceByDom(nodes[i]);
          if (inst && typeof inst.dispose === 'function') inst.dispose();
        }
      }
    } catch (_) { /* 没有 echarts 就算了 */ }
  }

  // ---- 渲染 ---------------------------------------------------------------
  function render(html, runScripts, phaseName) {
    phase = phaseName || 'update';
    if (!root) {
      reportError(phase, 'render failed: root element missing');
      return;
    }
    var temp;
    try {
      temp = document.createElement('div');
      temp.innerHTML = html || '';
    } catch (err) {
      reportError(phase, 'render failed: ' + (err && err.message), err && err.stack);
      return;
    }

    var scripts = Array.prototype.slice
      .call(temp.querySelectorAll('script'))
      .filter(isExecutableScript);
    for (var i = 0; i < scripts.length; i += 1) {
      if (scripts[i].parentNode) scripts[i].parentNode.removeChild(scripts[i]);
    }

    if (!runScripts) {
      try {
        morph(root, temp);
      } catch (err) {
        // morph 出错就整体重建，宁可闪一帧也不要空白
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
    scripts.forEach(function (script) {
      queue = queue.then(function () { return runScript(script); });
    });
    queue.then(scheduleMeasure).catch(function (err) {
      reportError('script', 'script queue failed', err && err.message);
    });
  }

  // ---- 主题 ---------------------------------------------------------------
  // 宿主推来 :root 上的设计变量（见 src/renderer/src/lib/widget-theme.ts）。
  // 先清上一次注入的键再写新的：宿主切换主题后有效变量集合可能变（暗色块只覆盖
  // 一部分），残留的旧值会让面板半亮半暗。
  var injectedVars = [];
  var THEME_ALIASES = {
    // 通用语义名 -> MPI 变量。模型不知道 MPI 的命名，给一组常见写法兜底，
    // 让 var(--color-background-primary) / var(--background) 这类也能落在正确颜色上。
    '--color-background-primary': '--surface',
    '--color-background-secondary': '--surface-muted',
    '--color-background-tertiary': '--code-bg',
    '--color-text-primary': '--text',
    '--color-text-secondary': '--text-dim',
    '--color-text-tertiary': '--text-faint',
    '--color-border-primary': '--border-strong',
    '--color-border-secondary': '--border',
    '--color-border-tertiary': '--hairline',
    '--color-accent': '--accent',
    '--color-danger': '--danger',
    '--color-warning': '--warn',
    '--background': '--surface',
    '--foreground': '--text',
    '--border-color': '--border',
    '--accent-color': '--accent'
  };

  function applyTheme(vars, isDark) {
    var style = document.documentElement.style;
    for (var i = 0; i < injectedVars.length; i += 1) style.removeProperty(injectedVars[i]);
    injectedVars = [];

    for (var name in vars) {
      if (!Object.prototype.hasOwnProperty.call(vars, name)) continue;
      var value = vars[name];
      if (typeof value !== 'string' || !value) continue;
      style.setProperty(name, value);
      injectedVars.push(name);
    }

    // 别名：宿主没直接给这个名字时，用它在宿主侧的对应变量所指的值补上。
    // 取值的来源就是刚写入的 vars（同一份快照），保证两套名字指向同一个颜色。
    for (var alias in THEME_ALIASES) {
      if (!Object.prototype.hasOwnProperty.call(THEME_ALIASES, alias)) continue;
      var sourceName = THEME_ALIASES[alias];
      if (vars[alias] !== undefined) continue;
      if (vars[sourceName] === undefined) continue;
      style.setProperty(alias, vars[sourceName]);
      injectedVars.push(alias);
    }

    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.setAttribute('data-widget-theme', isDark ? 'dark' : 'light');
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';

    // 面板里的图表库通常要显式重绘，派发事件让它们有机会响应。
    try {
      window.dispatchEvent(new CustomEvent('widget:themechange', { detail: { isDark: isDark } }));
    } catch (_) {}
  }

  // 骨架自身的兜底配色：宿主尚未推主题时先用这套中性值，避免面板开局一片黑/白。
  applyTheme({
    '--color-background-primary': '#ffffff',
    '--color-background-secondary': '#f5f5f5',
    '--color-text-primary': '#1a1a1a',
    '--color-text-secondary': '#666666',
    '--color-border-tertiary': 'rgba(0, 0, 0, 0.15)',
    '--font-sans': 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
    '--font-mono': 'SF Mono, Consolas, monospace'
  }, false);

  // ---- 消息入口 -----------------------------------------------------------
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'mpi-widget-host') return;
    switch (data.type) {
      case 'widget:host-ready':
        // 宿主可能在本监听挂载前就发过 ready，重发是幂等的，必须回。
        post('widget:ready');
        scheduleMeasure();
        break;
      case 'widget:update':
        render(data.html, false, 'update');
        break;
      case 'widget:finalize':
        render(data.html, true, 'finalize');
        break;
      case 'widget:theme':
        applyTheme(data.vars || {}, data.isDark === true);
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

  // ---- 面板可调用的宿主能力 ------------------------------------------------
  // 刻意只给两个：把一段文字送回输入框、请求宿主打开外部链接。
  // 参数都截断并做协议白名单，避免面板借这两个口子刷长文本或跑 javascript: URL。
  window.sendPrompt = function (text) {
    if (typeof text !== 'string') text = String(text == null ? '' : text);
    var trimmed = text.slice(0, 500);
    if (!trimmed.trim()) return;
    post('widget:sendPrompt', { text: trimmed });
  };

  window.openLink = function (url) {
    if (typeof url !== 'string') return;
    if (!/^https?:\/\//i.test(url)) return;
    post('widget:openLink', { href: url.slice(0, 2000) });
  };

  // 面板内的链接一律不导航（沙箱里没有历史的上一页，导航即白屏）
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
</head><body><div id="root"></div><script>${SANDBOX_SCRIPT}</script></body></html>`;

/**
 * 注册 scheme 的协议特权。必须在 app ready **之前**调用
 * （与 registerHtmlPreviewScheme 同批，见 src/main/index.ts）。
 */
export function registerWidgetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

function pruneSessions(): void {
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0];
    if (!oldest) break;
    sessions.delete(oldest[0]);
  }
}

/**
 * 为一个面板签发 URL。渲染层挂载 iframe 时现取，用完不回收
 * （历史消息回放要重新挂载同一面板），超上限淘汰最旧。
 */
export function createWidgetUrl(): string {
  pruneSessions();
  const token = randomUUID();
  sessions.set(token, { createdAt: Date.now() });
  return `${SCHEME}://${token}${SANDBOX_PATH}`;
}

/** 会话是否仍有效（渲染层判断要否重新取 URL 用）。 */
export function hasWidgetSession(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === `${SCHEME}:` && sessions.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * 注册协议处理器。必须在 app ready **之后**调用。
 * 只认 `/sandbox.html`：其余路径 404，避免这个 scheme 变成通用资源服务。
 */
export function registerWidgetProtocol(): void {
  protocol.handle(SCHEME, (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    try {
      const url = new URL(request.url);
      if (!sessions.has(url.hostname)) return new Response("Preview session expired", { status: 404 });
      if (url.pathname !== SANDBOX_PATH) return new Response("Not found", { status: 404 });
      return new Response(request.method === "HEAD" ? "" : SANDBOX_DOC, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return new Response("Invalid request", { status: 400 });
    }
  });
}
