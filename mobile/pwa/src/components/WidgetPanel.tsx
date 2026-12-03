/**
 * 对话内 HTML 面板（Widget）—— 手机端宿主。
 *
 * 方案见 docs/MESSAGE-WIDGET-PLAN.md（桌面端 P0/P1/P2 已实施），本文件是
 * P-5「手机端同版支持」的实现。与桌面端 `WidgetPanel.tsx` 的差异都是环境差异：
 *
 * | | 桌面端 | 手机端（本文件） |
 * |---|---|---|
 * | 承载方式 | `mpiwidget://` 自定义协议文档 | `iframe srcdoc`（PWA 页面本身没有 CSP） |
 * | 沙箱策略 | 骨架自带 `<meta CSP>` | 同一份（src/shared/widget-csp.ts） |
 * | 骨架 | src/shared/widget-sandbox.ts | 同一份（mobile/shared 逐字副本） |
 * | 预览栏 | 有（右侧面板） | 没有：手机没有常驻侧栏，改为「收起」后留在对话里 |
 * | 导出图片 | 系统保存对话框 | 浏览器下载（`<a download>`，落到下载目录/相册） |
 * | 本地图片兜底 | 主进程读盘转 dataURL | 不提供：手机拿不到主机磁盘，且请求会走中继 |
 *
 * 刻意**不**在手机端做的事：把面板 HTML 直接 innerHTML 进主文档（等于把模型
 * 产出的脚本放进 PWA 进程，且会拿到配对令牌）。沙箱隔离规则与桌面端一致：
 * `sandbox="allow-scripts allow-forms allow-modals allow-downloads"`，
 * 不给 `allow-same-origin`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { WidgetFenceData } from "../../../shared/widget-fence";
import { WIDGET_CSP } from "../../../shared/widget-csp";
import { buildWidgetSandboxDoc } from "../../../shared/widget-sandbox";
import { collectThemeVars, isDarkTheme, observeThemeChanges } from "../lib/widget-theme";
import { ChevronDown, ChevronRight, Copy, Refresh } from "./icons";

/** 收到 widget:resize 前的占位高度（与桌面端同值）。 */
const DEFAULT_HEIGHT = 320;
/** 高度夹取区间：下限防「还没渲染」，上限之外由外层滚动。 */
const MIN_HEIGHT = 20;
const MAX_HEIGHT = 2000;
/**
 * 默认视图高度上限：超过就裁成内部滚动 + 给「展开」。
 *
 * 手机上这个阈值比桌面端更重要——一块 1600px 的计算器会把整个对话顶走，
 * 而手机一次只能看一屏。取「可视高度 50%」，上限 520px。
 */
const VIEWPORT_RATIO = 0.5;
const CLAMP_MAX = 520;
/** 高于该值才值得给「展开」按钮（小超过几十像素时裁了反而多余）。 */
const CLAMP_MIN_EXCESS = 48;
/** 握手上限（手机上冷启动 + 首次打开面板，留够）。 */
const HANDSHAKE_TIMEOUT_MS = 60_000;
const HANDSHAKE_INTERVAL_MS = 250;
/** 抖动抑制常量，与桌面端一致（WorkBuddy 实测值）。 */
const JITTER_DELTA = 2;
const JITTER_WINDOW_MS = 300;
const JITTER_STREAK_LIMIT = 6;
/** 导出超时（合成失败可能一条消息都不回）。 */
const EXPORT_TIMEOUT_MS = 15_000;

type WidgetPhase = "loading" | "streaming" | "ready" | "error" | "code";
type HeightGuard = { lastAcceptedAt: number; tinyStreak: number };

function collapsedHeightLimit(): number {
  const viewport = typeof window !== "undefined" ? window.innerHeight : 800;
  return Math.max(220, Math.min(Math.round(viewport * VIEWPORT_RATIO), CLAMP_MAX));
}

/** 骨架文档只算一次：CSP 与骨架都是常量，面板之间没有差异。 */
const SANDBOX_SRCDOC = buildWidgetSandboxDoc(WIDGET_CSP);

export function WidgetPanel({
  data,
  streaming,
  onSendPrompt,
  onToast,
}: {
  data: WidgetFenceData;
  /** 流式中：走 update 帧且不执行脚本；定稿后走 finalize。 */
  streaming?: boolean;
  /** 面板里 window.sendPrompt(text) 的出口（回填输入框，不代发）。 */
  onSendPrompt?: (text: string) => void;
  /** 导出图片/复制失败等需要告知用户的场合。 */
  onToast?: (message: string) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [phase, setPhase] = useState<WidgetPhase>("loading");
  const [error, setError] = useState<{ phase: string; message: string; detail: string } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** 长面板默认裁剪；用户点「展开」后置 true。 */
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(() => collapsedHeightLimit());
  /** 重新加载：换一个 key 让 iframe 重挂。 */
  const [reloadSeed, setReloadSeed] = useState(0);

  const readyRef = useRef(false);
  const heightGuard = useRef<HeightGuard>({ lastAcceptedAt: Date.now(), tinyStreak: 0 });
  const mountedRef = useRef(true);
  const exportRequestRef = useRef<string | null>(null);

  // 窗口大小变了要重新算裁剪线（手机横竖屏切换、软键盘弹出都会触发）。
  useEffect(() => {
    const onResize = () => setLimit(collapsedHeightLimit());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // ---- 握手与消息 ---------------------------------------------------------
  const send = useCallback((type: string, payload?: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage({ source: "mpi-widget-host", type, ...(payload || {}) }, "*");
  }, []);

  const pushContent = useCallback(() => {
    if (!readyRef.current) return; // 还没 ready，等握手成功的回调里补发
    const html = data.html || "";
    if (!html.trim()) return;
    if (streaming) send("widget:update", { html });
    else send("widget:finalize", { html });
  }, [data.html, streaming, send]);

  useEffect(() => {
    pushContent();
  }, [pushContent]);

  /**
   * 主题注入：面板是独立文档，宿主的 CSS 变量不会继承进去，必须主动推。
   * 手机端没有「切换主题」按钮，暗色跟随系统，所以订阅 matchMedia 即可。
   */
  const pushTheme = useCallback(() => {
    if (!readyRef.current) return;
    window.requestAnimationFrame(() => {
      send("widget:theme", { vars: collectThemeVars(), isDark: isDarkTheme() });
    });
  }, [send]);

  useEffect(() => observeThemeChanges(() => pushTheme()), [pushTheme]);

  // 握手：ready 之前每 250ms 重发一次 host-ready（宿主可能先于沙箱脚本挂载）。
  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (readyRef.current || Date.now() - startedAt > HANDSHAKE_TIMEOUT_MS) {
        window.clearInterval(timer);
        if (!readyRef.current && mountedRef.current) {
          setPhase("error");
          setError({ phase: "bootstrap", message: "面板初始化超时", detail: "" });
        }
        return;
      }
      send("widget:host-ready");
    }, HANDSHAKE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [send, reloadSeed]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      // 只认本 iframe 的消息：会话里可能有多个面板。
      if (!frame || event.source !== frame.contentWindow) return;
      const msg = event.data as Record<string, unknown> | null;
      if (!msg || msg.source !== "mpi-widget" || typeof msg.type !== "string") return;

      if (msg.type === "widget:ready") {
        readyRef.current = true;
        setPhase((prev) => (prev === "error" || prev === "loading" ? (streaming ? "streaming" : "loading") : prev));
        pushTheme();
        pushContent();
        return;
      }

      if (msg.type === "widget:resize") {
        const next = normalizeHeight(msg.height);
        if (next === null) return;
        setHeight((prev) => (shouldAcceptHeight(next, prev, heightGuard.current) ? next : prev));
        // 首次拿到高度即视为渲染成功
        setPhase((prev) => (prev === "error" ? prev : streaming ? "streaming" : "ready"));
        return;
      }

      if (msg.type === "widget:sendPrompt" && typeof msg.text === "string") {
        // 回填输入框，不代发（与桌面端同一边界）。
        const text = msg.text.slice(0, 500);
        if (text.trim()) onSendPrompt?.(text);
        return;
      }

      if (msg.type === "widget:openLink" && typeof msg.href === "string") {
        // 只放行 http(s)：面板里点链接不该能触发自定义协议。
        if (/^https?:\/\//i.test(msg.href)) window.open(msg.href, "_blank", "noopener,noreferrer");
        return;
      }

      if (msg.type === "widget:export-image" && msg.requestId === exportRequestRef.current) {
        setExporting(false);
        exportRequestRef.current = null;
        if (typeof msg.error === "string") {
          onToast?.(`导出失败：${msg.error}`);
          return;
        }
        if (typeof msg.dataUrl === "string") downloadDataUrl(msg.dataUrl, `${title}.png`);
        return;
      }

      if (msg.type === "widget:image-error") {
        // 手机端**不做**本地图片兜底：面板里的相对路径指向的是主机磁盘，
        // 要救就得把路径发回中继按需取文件（多一条外发通路，收益也有限）。
        // 这里只是不响应——面板保持占位，用户能看出「图没加载」。
        return;
      }

      if (msg.type === "widget:error") {
        // 流式帧里的语法错误是残片造成的，不算错误；定稿后再报。
        if (streaming) return;
        setPhase("error");
        setError({
          phase: String(msg.phase || "render"),
          message: String(msg.message || ""),
          detail: String(msg.detail || ""),
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onSendPrompt, onToast, pushContent, pushTheme, streaming]);

  // 流式结束后把最终内容推一次（finalize 会重跑脚本）
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      wasStreaming.current = false;
      pushContent();
      setPhase((prev) => (prev === "streaming" ? "ready" : prev));
    }
    wasStreaming.current = streaming;
  }, [streaming, pushContent]);

  // ---- 操作 ---------------------------------------------------------------
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(data.html || "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      onToast?.("复制失败");
    }
  };

  /** 让沙箱合成 PNG（DOM 在跨源 iframe 里，宿主拿不到，只能由它自己画）。 */
  const exportImage = () => {
    if (exporting || phase === "error") return;
    const requestId = `exp_${Date.now()}`;
    exportRequestRef.current = requestId;
    setExporting(true);
    send("widget:export-image", { requestId });
    window.setTimeout(() => {
      if (exportRequestRef.current !== requestId) return;
      exportRequestRef.current = null;
      setExporting(false);
      onToast?.("导出超时，面板可能过于复杂");
    }, EXPORT_TIMEOUT_MS);
  };

  const reload = () => {
    setHeight(DEFAULT_HEIGHT);
    setError(null);
    readyRef.current = false;
    heightGuard.current = { lastAcceptedAt: Date.now(), tinyStreak: 0 };
    setPhase("loading");
    setReloadSeed((n) => n + 1);
  };

  const title = useMemo(() => data.title || "交互面板", [data.title]);

  const overLimit = height > limit + CLAMP_MIN_EXCESS;
  const clipped = overLimit && !expanded;
  const viewCode = phase === "code";
  const bodyHeight = collapsed ? 0 : viewCode ? undefined : clipped ? limit : height;

  return (
    <div className={`widget-panel${collapsed ? " collapsed" : ""}${phase === "error" ? " has-error" : ""}`}>
      <div className="widget-panel-head">
        <button
          type="button"
          className="wp-collapse"
          onClick={() => setCollapsed((v) => !v)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "展开面板" : "收起面板"}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </button>
        <span className="wp-title" title={title}>{title}</span>
        {phase === "streaming" && <span className="wp-progress" aria-hidden="true" />}
        <span className="wp-spacer" />
        {clipped && (
          <button type="button" className="wp-btn" onClick={() => setExpanded(true)}>
            展开
          </button>
        )}
        {expanded && overLimit && (
          <button type="button" className="wp-btn" onClick={() => setExpanded(false)}>
            收回
          </button>
        )}
        {phase === "error" && (
          <button type="button" className="wp-btn" onClick={reload} aria-label="重新加载">
            <Refresh size={12} />
          </button>
        )}
      </div>

      {phase === "error" && error && (
        <div className="wp-error" role="status">
          <div className="wp-error-main">
            <strong>面板渲染失败</strong>
            <span className="wp-error-phase">[{error.phase}]</span>
            <span className="wp-error-msg">{error.message}</span>
          </div>
          <div className="wp-error-hint">面板里的代码可能不完整或用了不支持的接口。可以查看代码确认，或要求模型重新生成。</div>
          {error.detail && (
            <details className="wp-error-detail">
              <summary>技术细节</summary>
              <pre>{error.detail}</pre>
            </details>
          )}
        </div>
      )}

      {!collapsed && (
        <div className={`widget-panel-body${clipped ? " clipped" : ""}`} style={viewCode ? undefined : { height: bodyHeight }}>
          {viewCode ? (
            <pre className="wp-code">{data.html || "（无内容）"}</pre>
          ) : (
            <>
              <iframe
                key={reloadSeed}
                ref={frameRef}
                className={`wp-frame${phase === "error" ? " hidden" : ""}`}
                srcDoc={SANDBOX_SRCDOC}
                title={title}
                // 不给 allow-same-origin：面板必须是 opaque origin，否则沙箱形同虚设。
                sandbox="allow-scripts allow-forms allow-modals allow-downloads"
                referrerPolicy="no-referrer"
                // iframe 永远是完整内容高度：由外层容器裁一屏并滚动，
                // 若把 iframe 高度也裁掉会出现面板内外两层滚动条。
                style={{ width: "100%", height, border: 0, display: "block" }}
              />
              {phase === "loading" && (
                <div className="wp-placeholder">
                  <span className="spinner" aria-hidden="true" />
                  <span>正在生成面板…</span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* 底部操作行：手机上头部塞四个按钮会挤掉标题，改放一行图标 + 文字。 */}
      <div className="widget-panel-foot">
        <button
          type="button"
          className="wp-act"
          onClick={() => setPhase((prev) => (prev === "code" ? (streaming ? "streaming" : "ready") : "code"))}
        >
          {viewCode ? "返回面板" : "查看代码"}
        </button>
        <button type="button" className="wp-act" onClick={() => void copyCode()}>
          <Copy size={12} />
          {copied ? "已复制" : "复制代码"}
        </button>
        <button
          type="button"
          className="wp-act"
          disabled={exporting || phase === "error"}
          onClick={exportImage}
        >
          {exporting ? "导出中…" : "导出为图片"}
        </button>
      </div>
    </div>
  );
}

/** 高度合法化：非数字或非正值返回 null（丢弃这条消息）。 */
function normalizeHeight(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.max(Math.round(value), MIN_HEIGHT), MAX_HEIGHT);
}

/**
 * 抖动抑制：缩小立即接受；小幅高频增长连续超过阈值就丢弃。
 * 与桌面端同一套常量与理由（loading 骨架、脉冲动画会让高度在 1–2px 间反复变）。
 */
function shouldAcceptHeight(next: number, current: number, guard: HeightGuard): boolean {
  if (next === current) return false;
  const delta = next - current;
  const now = Date.now();
  if (delta < 0) {
    guard.tinyStreak = 0;
    guard.lastAcceptedAt = now;
    return true;
  }
  const recent = now - guard.lastAcceptedAt < JITTER_WINDOW_MS;
  if (delta <= JITTER_DELTA && recent) {
    guard.tinyStreak += 1;
    if (guard.tinyStreak >= JITTER_STREAK_LIMIT) return false;
  } else {
    guard.tinyStreak = 0;
  }
  guard.lastAcceptedAt = now;
  return true;
}

/** 浏览器下载：把 data URL 变成一次 `<a download>` 点击。 */
function downloadDataUrl(dataUrl: string, filename: string): void {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename.replace(/[/\\:*?"<>|]/g, "_").slice(0, 80) || "panel.png";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
