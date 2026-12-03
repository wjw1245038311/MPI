/**
 * 对话内 HTML 面板（Widget）。
 *
 * 方案见 docs/MESSAGE-WIDGET-PLAN.md。这个组件只负责「宿主侧」：
 *   - 取一个 mpiwidget:// 沙箱 URL，挂 iframe（sandbox 无 allow-same-origin）
 *   - 与沙箱做握手，把模型产出的 HTML 推过去（update / finalize 两阶段）
 *   - 按沙箱上报的高度自适应，并抑制动画导致的无限增高
 *   - 错误三要素、查看代码、复制代码、收起（五态见 docs/UI-SPEC.md §2.5）
 *
 * 刻意不做：把 HTML 塞进 srcdoc / 直接在宿主 DOM 里 innerHTML。
 * 前者会继承主窗口 CSP（无 unsafe-eval，脚本跑不了），后者等于把模型产出的
 * 脚本放进主渲染进程。两条都在 scripts/test-widget-sandbox.cjs 与方案里论证过。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { Archive, ChevronDown, ChevronRight, Close, Contract, Copy, Download, Expand, More, PanelRight, Refresh, Terminal } from "./icons";
import type { WidgetFenceData } from "../../../shared/widget-fence";
import { collectThemeVars, isDarkTheme } from "../lib/widget-theme";

/** 收到 widget:resize 前的占位高度。 */
const DEFAULT_HEIGHT = 320;
/** 高度夹取区间：下限防「还没渲染」，上限之外由外层滚动（§4.5）。 */
const MIN_HEIGHT = 20;
const MAX_HEIGHT = 2000;
/**
 * 默认视图高度上限：超过就裁成内部滚动 + 给「展开完整面板」。
 *
 * 为什么需要：面板高度等于内容高度时，一块 1600px 的计算器会占满两屏，
 * 后面的对话被顶出可视区。裁剪阈值取「窗口可视高度的 55%，但不超过 720px」，
 * 保证短面板（< 一屏）完全不受影响，长面板也总能同时看到面板头部与上下文。
 */
const VIEWPORT_RATIO = 0.55;
const CLAMP_MAX = 720;
/** 高于该值才值得给「展开」按钮（小超过几十像素时裁了反而多余）。 */
const CLAMP_MIN_EXCESS = 48;

function collapsedHeightLimit(): number {
  const viewport = typeof window !== "undefined" ? window.innerHeight : 900;
  return Math.max(240, Math.min(Math.round(viewport * VIEWPORT_RATIO), CLAMP_MAX));
}
/** 握手上限：超过这个时间没收到 ready 就当作启动失败。 */
const HANDSHAKE_TIMEOUT_MS = 60_000;
const HANDSHAKE_INTERVAL_MS = 250;
/** 抖动抑制：单次增长不超过该值且间隔短于 TICK 时计一次「小抖」。 */
const JITTER_DELTA = 2;
const JITTER_WINDOW_MS = 300;
const JITTER_STREAK_LIMIT = 6;

type WidgetPhase = "loading" | "streaming" | "ready" | "error" | "code" | "expired";

/** 高度抖动抑制状态（每次挂载一份），与 WorkBuddy 的实测策略一致。 */
type HeightGuard = { lastAcceptedAt: number; tinyStreak: number };

export function WidgetPanel({
  data,
  streaming,
  threadId,
}: {
  data: WidgetFenceData;
  /** 流式中：走 update 帧且不执行脚本；定稿后走 finalize。 */
  streaming?: boolean;
  /** 所在会话：面板回填输入框时只写这条会话的草稿。 */
  threadId?: string;
}) {
  const language = useStore((s) => s.config?.language || "en");
  const zh = language === "zh";

  const frameRef = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [height, setHeight] = useState(DEFAULT_HEIGHT);
  const [phase, setPhase] = useState<WidgetPhase>("loading");
  const [error, setError] = useState<{ phase: string; message: string; detail: string } | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  /** 用户点取消 / 保存失败时的静默处理：主动取消不该弹错误。 */
  const pushToastSilently = () => {
    /* 对话框取消是正常路径，不打扰 */
  };
  /** 长面板默认裁剪；用户点「展开完整面板」后置 true。 */
  const [expanded, setExpanded] = useState(false);
  // 窗口大小变了要重新算裁剪线（用户拉窄窗口时过长的面板应更早裁剪）
  const [limit, setLimit] = useState(() => collapsedHeightLimit());

  useEffect(() => {
    const onResize = () => setLimit(collapsedHeightLimit());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const readyRef = useRef(false);
  const heightGuard = useRef<HeightGuard>({ lastAcceptedAt: Date.now(), tinyStreak: 0 });
  const mountedRef = useRef(true);
  const menuRef = useRef<HTMLDivElement | null>(null);
  /** 已经尝试过本地兜底的图片 src（同一张只救一次，防死循环）。 */
  const rescuedRef = useRef<Set<string>>(new Set());
  /** 正在进行中的导出请求 id。 */
  const exportRequestRef = useRef<string | null>(null);

  // 取沙箱 URL。每次挂载现取：token 有上限，旧的会被主进程淘汰。
  const requestUrl = useCallback(async () => {
    try {
      const res = await window.pi.app.createWidgetUrl();
      if (mountedRef.current) {
        setUrl(res?.url || null);
        setPhase("loading");
        setError(null);
        readyRef.current = false;
      }
    } catch (err: any) {
      if (mountedRef.current) {
        setPhase("error");
        setError({ phase: "bootstrap", message: err?.message || String(err), detail: "" });
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void requestUrl();
    return () => {
      mountedRef.current = false;
    };
  }, [requestUrl]);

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
   * 两个触发点：握手成功（拿到 ready）与 `data-theme` 变化（App.tsx 切主题）。
   * 用 rAF 延一帧再读计算样式 —— 刚切完主题时同一帧里读到的还是旧值。
   */
  const pushTheme = useCallback(() => {
    if (!readyRef.current) return;
    window.requestAnimationFrame(() => {
      send("widget:theme", { vars: collectThemeVars(), isDark: isDarkTheme() });
    });
  }, [send]);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => pushTheme());
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-accent"] });
    return () => observer.disconnect();
  }, [pushTheme]);

  // 握手：ready 之前每 250ms 重发一次 host-ready（宿主可能先于沙箱脚本挂载）。
  useEffect(() => {
    if (!url) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (readyRef.current || Date.now() - startedAt > HANDSHAKE_TIMEOUT_MS) {
        window.clearInterval(timer);
        if (!readyRef.current && mountedRef.current) {
          setPhase("error");
          setError({
            phase: "bootstrap",
            message: zh ? "面板初始化超时" : "Widget initialization timed out",
            detail: "",
          });
        }
        return;
      }
      send("widget:host-ready");
    }, HANDSHAKE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [url, send, zh]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      // 只认本 iframe 的消息：宿主里可能有多个面板，也可能有其它窗口。
      if (!frame || event.source !== frame.contentWindow) return;
      const msg = event.data;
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
        // 面板里的按钮把一段话送回输入框。不直接发出去 —— 让用户先看一眼、
        // 补一句话再发送，这是「回填」而不是「代发」的边界。
        const text = msg.text.slice(0, 500);
        if (text.trim()) {
          window.dispatchEvent(new CustomEvent("mpi-widget-to-composer", { detail: { threadId, text } }));
        }
        return;
      }

      if (msg.type === "widget:image-error" && typeof msg.src === "string") {
        // 面板读不到本地文件（opaque origin + CSP img-src 只有 data:/blob:），
        // 让主进程读盘转 dataURL 再回推替换。同一 src 只救一次，避免死循环。
        const src = msg.src;
        if (rescuedRef.current.has(src)) return;
        rescuedRef.current.add(src);
        void (async () => {
          try {
            const res = await window.pi.app.widgetLocalImage({
              src,
              cwd: useStore.getState().activeProjectCwd || undefined,
            });
            if (res?.ok && res.dataUrl) send("widget:image-fix", { src, dataUrl: res.dataUrl });
          } catch {
            /* 救不回来就算了，面板保持占位 */
          }
        })();
        return;
      }

      if (msg.type === "widget:export-image" && msg.requestId === exportRequestRef.current) {
        setExporting(false);
        exportRequestRef.current = null;
        if (typeof msg.error === "string") {
          useStore.getState().pushToast("error", zh ? `导出失败：${msg.error}` : `Export failed: ${msg.error}`);
          return;
        }
        if (typeof msg.dataUrl === "string") {
          void (async () => {
            const res = await window.pi.app.saveWidgetImageFile({ dataUrl: msg.dataUrl, title });
            if (!res?.ok) pushToastSilently();
          })();
        }
        return;
      }

      if (msg.type === "widget:openLink" && typeof msg.href === "string") {
        // 只放行 http(s)；面板里点链接不该能触发自定义协议或本地文件。
        if (/^https?:\/\//i.test(msg.href)) void window.pi.app.openExternalUrl(msg.href);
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
  }, [pushContent, pushTheme, streaming, zh]);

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

  // 点面板外部关掉「更多」菜单（浮层不收会产生“菜单挂在那”的错觉）
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  // ---- 操作 ---------------------------------------------------------------
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(data.html || "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      /* 剪贴板不可用时不打扰用户 */
    }
  };

  /**
   * 在右侧预览栏打开同一份面板。
   *
   * 面板在气泡里会被后续消息滚走，而它本身往往是要反复操作的东西，
   * 所以给一条「搬到固定位置」的路：把 HTML 写一份快照再走既有预览栏。
   * 预览栏用 pi-preview: 协议，能加载同目录资源，脚本照常运行。
   */
  const openInPreview = async () => {
    if (opening) return;
    setOpening(true);
    try {
      const res = await window.pi.app.saveWidgetSnapshot({ html: data.html || "", title });
      if (!res?.ok || !res.path) {
        useStore.getState().pushToast(
          "error",
          zh ? "面板内容过大，无法在预览栏打开" : "Panel is too large to open in the preview pane",
        );
        return;
      }
      // 第二个参数是资源根：快照文件在工作目录，面板里的相对路径（resources/x.png）
      // 要相对**项目目录**解析，所以把项目 cwd 传进去（协议侧把它当额外根）。
      const root = useStore.getState().activeProjectCwd || undefined;
      await useStore.getState().openPreview(res.path, root);
    } catch (err: any) {
      useStore.getState().pushToast("error", err?.message || String(err));
    } finally {
      if (mountedRef.current) setOpening(false);
    }
  };

  /** 让沙箱合成 PNG（DOM 在跨源 iframe 里，宿主拿不到，只能由它自己画）。 */
  const exportImage = () => {
    if (exporting) return;
    const requestId = `exp_${Date.now()}`;
    exportRequestRef.current = requestId;
    setExporting(true);
    send("widget:export-image", { requestId });
    // 超时保护：合成失败可能一个消息都不回
    window.setTimeout(() => {
      if (exportRequestRef.current !== requestId) return;
      exportRequestRef.current = null;
      setExporting(false);
      useStore.getState().pushToast(
        "error",
        zh ? "导出超时，面板可能过于复杂" : "Export timed out — the panel may be too complex",
      );
    }, 15_000);
  };

  /** 另存为 .html（走系统对话框）。 */
  const saveAsFile = async () => {
    try {
      const res = await window.pi.app.saveWidgetFile({ html: data.html || "", title });
      if (!res?.ok) {
        useStore.getState().pushToast("error", zh ? "保存失败" : "Save failed");
      }
    } catch (err: any) {
      useStore.getState().pushToast("error", err?.message || String(err));
    }
  };

  const reload = () => {
    setHeight(DEFAULT_HEIGHT);
    setError(null);
    readyRef.current = false;
    heightGuard.current = { lastAcceptedAt: Date.now(), tinyStreak: 0 };
    void requestUrl();
  };

  const toggleCode = () => setPhase((prev) => (prev === "code" ? (streaming ? "streaming" : "ready") : "code"));
  const toggleCollapse = () => setCollapsed((v) => !v);

  const viewCode = phase === "code";
  /** 内容超过裁剪线（且用户没展开过）就只给一屏，内部滚动。 */
  const overLimit = height > limit + CLAMP_MIN_EXCESS;
  const clipped = overLimit && !expanded;
  const bodyHeight = collapsed ? 0 : viewCode ? undefined : clipped ? limit : height;

  const title = useMemo(() => {
    if (data.title) return data.title;
    return zh ? "交互面板" : "Interactive panel";
  }, [data.title, zh]);

  return (
    <div className={`widget-panel${collapsed ? " collapsed" : ""}${phase === "error" ? " has-error" : ""}`}>
      <div className="widget-panel-head">
        <button
          className="widget-panel-collapse"
          onClick={toggleCollapse}
          aria-expanded={!collapsed}
          title={collapsed ? (zh ? "展开面板" : "Expand panel") : zh ? "收起面板" : "Collapse panel"}
          aria-label={collapsed ? (zh ? "展开面板" : "Expand panel") : zh ? "收起面板" : "Collapse panel"}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </button>
        <span className="widget-panel-title" title={title}>{title}</span>
        {streaming && <span className="widget-panel-progress" aria-hidden="true" />}
        <span className="widget-panel-spacer" />
        {clipped && (
          <button
            className="widget-panel-btn widget-panel-expand"
            onClick={() => setExpanded(true)}
            title={zh ? "展开完整面板" : "Show full panel"}
          >
            <Expand size={12} />
            <span>{zh ? "展开" : "Expand"}</span>
          </button>
        )}
        {expanded && overLimit && (
          <button
            className="widget-panel-btn"
            onClick={() => setExpanded(false)}
            title={zh ? "收回单屏" : "Collapse to one screen"}
          >
            <Contract size={12} />
            <span>{zh ? "收回" : "Collapse"}</span>
          </button>
        )}
        {/* 主操作：把面板搬到预览栏（消息滚走后仍可用），单独露出 */}
        <button
          className="widget-panel-btn"
          onClick={() => void openInPreview()}
          disabled={opening}
          title={zh ? "在预览栏打开，消息滚动后仍可继续操作" : "Open in the preview pane so it stays available after the message scrolls away"}
        >
          <PanelRight size={12} />
          <span>{opening ? (zh ? "打开中" : "Opening") : zh ? "预览栏" : "Pane"}</span>
        </button>
        {phase === "error" && (
          <button className="widget-panel-btn" onClick={reload} title={zh ? "重新加载" : "Reload"}>
            <Refresh size={12} />
          </button>
        )}
        {/* 其余收进「更多」：头部放六个文字按钮会挤成一条看不清的按钮带 */}
        <div className="widget-panel-more-wrap" ref={menuRef}>
          <button
            className="widget-panel-btn"
            onClick={() => setMenuOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={zh ? "更多操作" : "More actions"}
          >
            <More size={12} />
          </button>
          {menuOpen && (
            <div className="widget-panel-menu" role="menu">
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  toggleCode();
                }}
              >
                <Terminal size={12} />
                <span>{viewCode ? (zh ? "返回面板" : "Show panel") : zh ? "查看代码" : "View code"}</span>
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void copyCode();
                }}
              >
                <Copy size={12} />
                <span>{copied ? (zh ? "已复制" : "Copied") : zh ? "复制代码" : "Copy code"}</span>
              </button>
              <button
                role="menuitem"
                disabled={exporting || phase === "error"}
                onClick={() => {
                  setMenuOpen(false);
                  exportImage();
                }}
              >
                <Download size={12} />
                <span>{exporting ? (zh ? "导出中" : "Exporting") : zh ? "导出为图片" : "Export as image"}</span>
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  void saveAsFile();
                }}
              >
                <Archive size={12} />
                <span>{zh ? "保存为 HTML" : "Save as HTML"}</span>
              </button>
            </div>
          )}
        </div>
        <button
          className="widget-panel-btn widget-panel-close"
          onClick={toggleCollapse}
          title={zh ? "收起面板" : "Collapse panel"}
        >
          <Close size={12} />
        </button>
      </div>

      {phase === "error" && error && (
        <div className="widget-panel-error" role="status">
          <div className="widget-panel-error-main">
            <strong>{zh ? "面板渲染失败" : "Panel failed to render"}</strong>
            <span className="widget-panel-error-phase">[{error.phase}]</span>
            <span className="widget-panel-error-msg">{error.message}</span>
          </div>
          <div className="widget-panel-error-hint">
            {zh
              ? "面板里的代码可能不完整或用了不支持的接口。可以查看代码确认，或要求模型重新生成。"
              : "The panel code may be incomplete or use an unsupported API. View the code to check, or ask the model to regenerate."}
          </div>
          {error.detail && (
            <details className="widget-panel-error-detail">
              <summary>{zh ? "技术细节" : "Technical detail"}</summary>
              <pre>{error.detail}</pre>
            </details>
          )}
        </div>
      )}

      {!collapsed && (
        <div className={`widget-panel-body${clipped ? " clipped" : ""}`} style={viewCode ? undefined : { height: bodyHeight }}>
          {viewCode ? (
            <pre className="widget-panel-code">{data.html || (zh ? "（无内容）" : "(empty)")}</pre>
          ) : (
            <>
              {url ? (
                <iframe
                  ref={frameRef}
                  className={`widget-panel-frame${phase === "error" ? " hidden" : ""}`}
                  src={url}
                  title={title}
                  // 不给 allow-same-origin：面板必须是 opaque origin，否则沙箱形同虚设。
                  sandbox="allow-scripts allow-forms allow-modals allow-downloads"
                  referrerPolicy="no-referrer"
                  // iframe 永远是完整内容高度：由外层容器裁一屏并滚动，
                  // 若把 iframe 高度也裁掉会出现面板内外两层滚动条。
                  style={{ width: "100%", height: height, border: 0, display: "block" }}
                />
              ) : (
                <div className="widget-panel-placeholder">
                  <span className="spinner" />
                  <span>{zh ? "正在创建面板…" : "Creating panel…"}</span>
                </div>
              )}
              {phase === "loading" && url && (
                <div className="widget-panel-placeholder overlay">
                  <span className="spinner" />
                  <span>{zh ? "正在生成面板…" : "Building panel…"}</span>
                </div>
              )}
            </>
          )}
        </div>
      )}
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
 *
 * 为什么需要：面板里的 loading 骨架、脉冲动画会让高度在 1–2px 间反复变化，
 * 每帧都跟着改高度会让整个消息列表持续抖动。参照 WorkBuddy 的实测常量。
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
