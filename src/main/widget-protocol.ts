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
import { WIDGET_CSP } from "../shared/widget-csp";
import { buildWidgetSandboxDoc } from "../shared/widget-sandbox";

const SCHEME = "mpiwidget";
/** 同时存在的面板上限。历史消息回放要重新挂载，所以用完不立即删。 */
const MAX_SESSIONS = 64;
const SANDBOX_PATH = "/sandbox.html";

type Session = { createdAt: number };
const sessions = new Map<string, Session>();

/**
 * 骨架脚本与骨架文档现在在 src/shared/widget-sandbox.ts —— 手机端 PWA 要用
 * **逐字相同**的那一份（它没有自定义协议，走 iframe srcdoc），所以不能再留在这里。
 * CSP 同理在 src/shared/widget-csp.ts。
 *
 * 静态守卫没变：scripts/test-widget-sandbox-escape.mjs 仍读共享文件，
 * 断言脚本体里没有字面 `</script`（那会让骨架提前闭合、所有面板空白且无报错，
 * 见 docs/MESSAGE-WIDGET-PLAN.md §9.9）。
 */
const SANDBOX_DOC = buildWidgetSandboxDoc(WIDGET_CSP);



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
