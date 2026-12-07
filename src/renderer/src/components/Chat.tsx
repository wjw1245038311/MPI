import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { getDisplayThreadTitle, getEarlierViews, normalizeThreadFile, useStore } from "../store";
import { getTtsState, speakMessage, stopTts, subscribeTts } from "../lib/tts";
import { parseSkillBlock } from "../lib/skill-block";
import { Markdown } from "../lib/markdown";
import { formatClock, modelLabel } from "../lib/format";
import { collectFileArtifacts } from "../lib/artifacts";
import { SubagentRow } from "./SubagentRow";
import { toolProgress, toolProgressCopy } from "../lib/tool-progress";
import { parseHtmlReferenceText } from "../lib/html-reference";
import { diffLines } from "../lib/diff";
import { extractEditPairs, normalizeTranscriptText } from "../lib/tool-args";
import { findMessageOccurrences } from "../lib/chat-search";
import { MarkedDiv, useSearchMark } from "../lib/search-mark";
import { getExpandState, setExpandState } from "../lib/expand-state";
import { formatElapsed, shouldShowThinkingIndicator, thinkingElapsedSeconds } from "../lib/thinking-indicator";
import type { ContentBlock, HtmlElementReference, ToolRun, ViewMessage } from "../lib/types";
import { Composer } from "./Composer";
import { ExtUiPromptCard } from "./ExtUiPromptCard";
import { choiceOptions, parseChoiceOutcome } from "../lib/choice";
import { splitChoiceSegments } from "../lib/choice-block";
import type { ChoiceClampInfo, ChoiceFailure, ChoiceSplitStats } from "../lib/choice-block";
import { lastScrollWriterInfo, logChoiceFenceDuplicate, logChoiceFenceFailure, logChoiceFenceInTool, logChoiceFenceInfoString, logChoiceFenceRender, logChoiceFenceRepaired, logScrollPin, markScrollWriter } from "../lib/diag-watch";
import type { ScrollPinSample } from "../lib/diag-watch";
import { ChoicePanel } from "./ChoicePanel";
import { FileTypeIcon } from "./FileTypeIcon";
import { fileCategory } from "../../../shared/file-kind";
import { attachmentSizeText, chatAttachmentUrl, parseAgentMediaRefs, parseAttachMetaLine, stripAttachMetaLine } from "../lib/chat-attachments";
import { Sidebar, PanelRight, Copy, ThumbUp, ThumbDown, Edit, Folder, Files, Branch, Check, ChevronRight, ChevronUp, ChevronDown, ChevronsDown, Close, Search, Pin, Terminal, Stop, Volume } from "./icons";
import { TuiView } from "./TuiView";
import doraemonAvatarUrl from "../../../../resources/doraemon.jpeg";
import nobitaAvatarUrl from "../../../../resources/nobita.jpg";

// Minimum user messages before the left dot rail appears. Kept low (2) so it
// shows up in essentially every real conversation — a single message has
// nowhere to jump to, but from two on the rail is useful.
const USER_MESSAGE_NAV_MIN_ITEMS = 2;
// Distance from the transcript bottom that counts as "at the latest": half of
// the visible viewport, so it scales with window size / resolution instead of
// a fixed pixel count. 只用于「是否显示浮动的跳转按钮」——那是导航提示，宽松一点更好用。
const nearBottomPx = (el: HTMLElement): number => Math.floor(el.clientHeight / 2);

/** 视口底边到内容末尾的像素差。 */
const bottomGapPx = (el: HTMLElement): number => el.scrollHeight - el.scrollTop - el.clientHeight;

// 「重新武装跟随」的阈值必须比 nearBottomPx 严得多（2026-12-01 桌面端复盘）：
//
// 用户口径：「我移动到上面，MPI 有新输入不该刷新对话框，除非已经拉到最下方了」。
// 旧实现两者混用同一个半屏阈值，于是向上滚到「距底 300px」仍在带内 → 下一次
// rememberScrollPosition 就把 stick 置回 true → 流的每一段 delta、以及**展开
// 思考块 / 工具卡**引起的高度变化都被 pin() 拽回底部。用户看到的就是
// 「我明明已经滚上去了，随便展开一个块就乱跳」。
//
// 现在只认「真的在底部」：24px 覆盖亚像素与四舍五入残差，但远小于一屏。
// 想回到跟随态，滚到底（或点「跳转到最新」）——那是唯一没有歧义的信号。
// 现在只认「真的在底部」：24px 覆盖亚像素与四舍五入残差，但远小于一屏。
// 想回到跟随态，滚到底（或点「跳转到最新」）——那是唯一没有歧义的信号。
const STICK_RESUME_PX = 24;
const atAbsoluteBottom = (el: HTMLElement): boolean => bottomGapPx(el) < STICK_RESUME_PX;

export function Chat() {
  const activeThreadId = useStore((s) => s.activeThreadId);
  const thread = useStore((s) => (activeThreadId ? s.threads[activeThreadId] : null));
  const projects = useStore((s) => s.projects);
  const toggleSidebar = useStore((s) => s.toggleSidebar);
  const togglePreview = useStore((s) => s.togglePreview);
  const newSessionInThread = useStore((s) => s.newSessionInThread);
  const handoffWithDoc = useStore((s) => s.handoffWithDoc);
  /** 交接在途（点击时刻）：按钮置灰，避免连点破坏正在跑的交接。 */
  const handoffPending = useStore((s) => s.handoffPending);
  const askConfirm = useStore((s) => s.askConfirm);
  /**
   * 原地新建会话：主进程会先 abort 当前正在跑的那一轮（pi 的 newSession 会 teardown
   * 当前 session）。所以回合在跑时先问一句——2026-10-26 实测：交接刚建出的新会话，
   * 首轮就是这样被下一句「原地新建」掐断的（会话 jsonl 里留下 `This operation was aborted`）。
   */
  const newSessionInPlace = (threadId: string) => {
    const live = useStore.getState().threads[threadId];
    if (!live?.isStreaming) {
      void newSessionInThread(threadId);
      return;
    }
    const zhNow = useStore.getState().config?.language === "zh";
    askConfirm({
      title: zhNow ? "当前回合还在跑，仍要原地新建？" : "A turn is still running — start a new session anyway?",
      body: zhNow
        ? "原地新建会中断正在进行的这一轮（已跑出的内容仍保留在会话文件里）。"
        : "Starting a new session in place interrupts the running turn (whatever it already produced stays in the session file).",
      confirmLabel: zhNow ? "中断并新建" : "Interrupt and start",
      danger: true,
      onConfirm: () => void newSessionInThread(threadId),
    });
  };
  // 「交接新对话」按钮：长按 600ms = 原地新建会话（旧语义保底）；右键同样走原地新建。
  const holdTimerRef = useRef<number | null>(null);
  const holdFiredRef = useRef(false);
  const setThreadPinned = useStore((s) => s.setThreadPinned);
  const renameThread = useStore((s) => s.renameThread);
  const switchThreadFolder = useStore((s) => s.switchThreadFolder);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** transcript 容器（.messages）：贴底收敛用它观察高度变化，见下面的 ResizeObserver。 */
  const messagesRef = useRef<HTMLDivElement>(null);
  const scrollPositionsRef = useRef<
    Map<string, { top: number; max: number; stick: boolean; anchor?: { key: string; index: number; delta: number } }>
  >(new Map());
  // 恢复进行中：会话切回后 transcript 是分阶段渲染的（第一次 layout 时 scrollHeight
  // 往往只有真实的一半），这期间**任何 follow / 记忆写入都会把好位置覆盖成错值**
  // （见 2026-10-18 的 [scroll] 日志：restore 先读到被 follow 写坏的 {top:5814,stick:true}）。
  // 恢复期间：暂停跟随、暂停写记忆；用户一旦主动滚动就立即让位。
  const restoreGuardRef = useRef<{ id: string | null; active: boolean }>({ id: null, active: false });
  /** 当前恢复循环的取消函数。流式输出会让恢复 effect 每帧重跑，**不能**用 effect cleanup 取消它（否则永远收敛不了）。 */
  const restoreCancelRef = useRef<(() => void) | null>(null);
  /** 恢复期间临时关掉 content-visibility：否则视口外消息按 420px 估算，恢复时高度一直在变。 */
  const [restoring, setRestoring] = useState(false);
  const isRestoring = () => restoreGuardRef.current.active && restoreGuardRef.current.id === activeThreadId;
  const lastAutoScrollThreadIdRef = useRef<string | null>(null);
  const lastRestoreThreadIdRef = useRef<string | null>(null);
  const highlightedUserMessageRef = useRef<HTMLElement | null>(null);
  const jumpHighlightTimerRef = useRef<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  // In-conversation search (header button / Ctrl+F): find occurrences across
  // the finalized messages of this thread and step through them.
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  // 真正驱动搜索的查询词：**只在提交时（Enter）更新**，输入过程中不扫全文。
  // 之前是按 200ms 延迟边打边搜：每敲一个字整篇重扫 + 高亮重排，长会话里还会跟着跳位置，
  // 打字过程被搜索打断，等于没法正常输入。现在输入框只是草稿，回车才生效。
  const [submittedChatQuery, setSubmittedChatQuery] = useState("");
  const [chatSearchIdx, setChatSearchIdx] = useState(0);
  const chatSearchInputRef = useRef<HTMLInputElement>(null);
  const searchFlashElRef = useRef<HTMLElement | null>(null);
  const searchFlashTimerRef = useRef<number | null>(null);
  // True while the viewport sits within the near-bottom band (half viewport)
  // of the transcript end. Drives the floating "jump to latest" button.
  const [atBottom, setAtBottom] = useState(true);
  // Sticky-bottom intent: stays true until the user scrolls up — wheel,
  // scrollbar drag, or keys, even a little. Unlike a per-frame distance check
  // this survives large content deltas during fast streaming (a growth larger
  // than the near-bottom band must not silently disable auto-follow — that
  // forced users to scroll down manually after each turn). Re-armed only when
  // the user reaches the real bottom (STICK_RESUME_PX), never merely "close".
  const stickRef = useRef(true);
  // stickRef 的**渲染态镜像**。stickRef 改动不触发渲染，而 `.sticking` 类（它会关闭
  // 浏览器滚动锚定）必须跟着跟随意图走：之前这个类绑在「距底 < 半屏」上，于是
  // 「向上滚一点、仍在带内」时锚定被关、又没有 pin（stick=false），此时展开一个
  // 视口上方的思考块 → 上方内容变高、无人补偿 → 视口被推走，也就是「乱跳」。
  const [following, setFollowing] = useState(true);
  /** 改跟随意图的唯一入口：ref + 渲染态一起更新。 */
  const updateStick = (next: boolean) => {
    stickRef.current = next;
    setFollowing((prev) => (prev === next ? prev : next));
  };
  // Last scrollTop seen by handleUserScroll. Programmatic writes sync this
  // first, so their scroll events read as "no direction change" and never get
  // mistaken for a user scrolling up (or down).
  const lastScrollTopRef = useRef<number | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);
  const language = useStore((s) => s.config?.language || "en");
  // Pi TUI mode: the whole dialog becomes an interactive pi terminal.
  const tuiMode = useStore((s) => !!s.tuiThreads[activeThreadId ?? ""]);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const tuiPrevThreadRef = useRef(activeThreadId);
  useEffect(() => {
    const prev = tuiPrevThreadRef.current;
    tuiPrevThreadRef.current = activeThreadId;
    if (!activeThreadId) return;
    const st = useStore.getState();
    // TUI mode is tied to what's on screen: switching away from a thread in
    // TUI mode auto-exits it (PTY dies; its RPC bridge reloads from disk via
    // tuiDirty when the user comes back).
    if (prev && prev !== activeThreadId && st.tuiThreads[prev]) void st.exitTui(prev);
    if (st.tuiDirty[activeThreadId]) void st.reopenTuiThread(activeThreadId);
  }, [activeThreadId]);

  const streaming = thread?.streaming;
  const count = (thread?.messages.length || 0) + (streaming ? 1 : 0);

  // Prefill 等待指示器：agent run 活跃但 assistant 消息尚未开始（本地模型 prefill
  // 可达数十秒）、且没有工具卡在跑 → 显示「思考中 · Ns」占位行。
  // 秒数的计时器在 ThinkingPlaceholder 内部：每秒钟只重渲染那一行，不惊动整个聊天区。
  // 审批卡（confirm/select）正挂在这个会话上 = agent 在等人，不是在思考：
  // 这时不叠「思考中 · Ns」占位行（三端同一判据，见 lib/thinking-indicator.ts）。
  const waitingForApproval = useStore((s) =>
    s.extuiQueue.some(
      (q) => q.threadId === activeThreadId && (q.request.method === "confirm" || q.request.method === "select"),
    ),
  );
  const thinkingActive = shouldShowThinkingIndicator(thread, streaming, waitingForApproval);

  // 「活跃输入」跟踪：区分真实滚动手势与布局引起的 scrollTop 位移。
  // content-visibility 高度解析 / 浏览器钳制会在无用户输入时产生微小位移，
  // 若按方向检测解除/恢复跟随，发送消息后就会「不自动滚、要手动下滚一下」。
  // 三类证据：滚动条拖拽（pointerdown）、滚动键（上下方向都算，覆盖键重复）、
  // 滚轮——wheel 事件本身不带 pointerdown，其滚动事件滞后一帧才到
  // handleUserScroll，用时间窗归因。
  const pointerDownRef = useRef(false);
  const keyScrollUntilRef = useRef(0);
  const wheelScrollUntilRef = useRef(0);
  useEffect(() => {
    const onPointerDown = () => { pointerDownRef.current = true; };
    const onPointerUp = () => { pointerDownRef.current = false; };
    const onKeyDown = (e: KeyboardEvent) => {
      // 输入框里的按键（打字）不算滚动意图。
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (
        e.key === "PageUp" || e.key === "Home" || e.key === "ArrowUp" ||
        e.key === "PageDown" || e.key === "End" || e.key === "ArrowDown"
      ) {
        keyScrollUntilRef.current = performance.now() + 400; // 覆盖键重复产生的后续滚动事件
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  /** 按 key + 同名节点下标取回锚点元素（同一 key 会出现在 .msg-item 与内部 .msg 上）。 */
  const resolveAnchorNode = (el: HTMLDivElement, a: { key: string; index: number }): HTMLElement | null => {
    const nodes = Array.from(el.querySelectorAll<HTMLElement>(`[data-message-key="${CSS.escape(a.key)}"]`));
    return nodes[a.index] ?? nodes[0] ?? null;
  };

  /** 取「视口顶部那条消息」及其相对视口的偏移。位置记忆用它做锚，
   *  因为像素偏移在 transcript 分阶段渲染（估算高度→真实高度）时一定会漂。 */
  const captureAnchor = (el: HTMLDivElement): { key: string; index: number; delta: number } | null => {
    const host = el.querySelector(".messages");
    if (!host) return null;
    const nodes = host.querySelectorAll<HTMLElement>("[data-message-key]");
    if (!nodes.length) return null;
    const top = el.getBoundingClientRect().top;
    let best: HTMLElement | null = null;
    for (const node of nodes) {
      if (node.getBoundingClientRect().bottom > top + 1) {
        best = node;
        break;
      }
    }
    if (!best) best = nodes[nodes.length - 1];
    const key = best.dataset.messageKey;
    if (!key) return null;
    const sameKey = Array.from(nodes).filter((n) => n.dataset.messageKey === key);
    const index = Math.max(0, sameKey.indexOf(best));
    const delta = best.getBoundingClientRect().top - top;
    return { key, index, delta };
  };

  const rememberScrollPosition = () => {
    const el = scrollRef.current;
    if (!el || !activeThreadId) return;
    if (isRestoring()) return; // 恢复期间不覆盖记忆（见 restoreGuardRef 注释）
    lastScrollTopRef.current = el.scrollTop;
    const near = bottomGapPx(el) < nearBottomPx(el);
    // 记住「位置 + 当时的跟随意图」：只记 top 不够——如果用户本来就在底部跟随，
    // 换回这个会话时应当回到底部；如果本来在上翻阅读，要回到那个 offset。
    scrollPositionsRef.current.set(activeThreadId, {
      top: el.scrollTop,
      max: el.scrollHeight - el.clientHeight,
      stick: stickRef.current,
      // 跟随态不需要锚；阅读态必须带锚，否则后续任意一次滚动都会把锚冲掉。
      anchor: stickRef.current ? undefined : (captureAnchor(el) ?? undefined),
    });
    // 距离只用于「重新武装」跟随（用户滚回真正的底部），绝不用于解除：
    // 任何真实上滚输入（滚轮/滚动条/键盘）都会先被方向检测捕获
    // （handleWheel / handleUserScroll 的上移分支）。而 stick=true 时距离
    // 单独超出跟随带只可能来自布局变化——content-visibility 高度解析 +
    // 浏览器滚动锚定产生的非用户位移，按距离解除会把流式跟随无声杀死。
    // 注意：本函数只在「有活跃输入」或程序化同步（stick 已为 true）时被调用；
    // 无输入的布局位移走 handleUserScroll 的只记录分支，不经过这里重新武装。
    //
    // 重新武装的阈值必须是 atAbsoluteBottom：阅读态下「离底还有半屏」不算到底。
    if (!stickRef.current && atAbsoluteBottom(el)) {
      updateStick(true);
    }
    setAtBottom(near);
  };

  // Wheel up = intent to read history. Captured synchronously on the wheel
  // event because scroll events fire a frame late — during fast streaming
  // that gap let stale bottom positions get re-applied over an in-progress
  // scroll-up. Scrolling down is left to the scroll event, which re-arms
  // follow once we're back inside the near-bottom band (half viewport).
  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    // 滚轮不产生 pointerdown：它引发的滚动事件到达 handleUserScroll 时已查不到
    // 「活跃输入」，必须靠这个时间窗归因（200ms ≈ 覆盖掉帧下的多帧延迟 +
    // 连续滚动的微停顿；比按键窗口短——滚轮没有自动重复）。上下方向都记：
    // 下翻回带内同样要靠它重新武装跟随。
    wheelScrollUntilRef.current = performance.now() + 200;
    if (e.deltaY < 0) updateStick(false);
  };

  const hasScrollGesture = () =>
    pointerDownRef.current ||
    performance.now() < keyScrollUntilRef.current ||
    performance.now() < wheelScrollUntilRef.current;

  // Direction-aware scroll handler. Any upward movement — wheel, scrollbar
  // drag, or keys — is a read-history gesture and pauses follow, even for
  // small moves that stay inside the near-bottom band (the old distance-only
  // check re-armed on the very next event, so slow drags / single wheel ticks
  // within half a viewport got yanked back down by content growth). Downward
  // movement re-arms via rememberScrollPosition once we're back in the band.
  // 无「活跃输入」的位移（任一方向）= 布局位移：只记录位置，绝不改变跟随。
  // 关键场景：滚轮上翻自己的滚动事件就落在这里——wheel 不带 pointerdown，
  // 若按旧逻辑在带内重新武装，底部是思考块时高频 delta 会把每次上翻都拽回
  // 底部（「很难向上拉动」）。
  const handleUserScroll = () => {
    const el = scrollRef.current;
    if (!el || !activeThreadId) return;
    if (isRestoring()) {
      // 恢复中的程序化位移：只同步基准，不当成用户意图。
      if (!hasScrollGesture()) {
        lastScrollTopRef.current = el.scrollTop;
        return;
      }
      // 用户开始滚动 → 恢复让位，位置以用户为准。
      restoreGuardRef.current = { id: activeThreadId, active: false };
    }
    const prev = lastScrollTopRef.current;
    const cur = el.scrollTop;
    lastScrollTopRef.current = cur;
    const near = bottomGapPx(el) < nearBottomPx(el);
    if (prev !== null && cur < prev - 1) {
      // Upward. With gesture evidence: read-history intent, release follow.
      // Without: layout shift — record only, never re-arm or release.
      if (!hasScrollGesture()) {
        scrollPositionsRef.current.set(activeThreadId, {
          top: cur,
          max: el.scrollHeight - el.clientHeight,
          stick: stickRef.current,
          anchor: stickRef.current ? undefined : (captureAnchor(el) ?? undefined),
        });
        setAtBottom(near);
        return;
      }
      updateStick(false);
      scrollPositionsRef.current.set(activeThreadId, {
        top: cur,
        max: el.scrollHeight - el.clientHeight,
        stick: false,
        anchor: captureAnchor(el) ?? undefined,
      });
      setAtBottom(near);
      return;
    }
    // Non-upward（向下位移 / 不变）。
    // 只有**用户驱动**回到**真正的底部**才重新武装跟随（见 STICK_RESUME_PX）：
    // 曾经是「回到半屏带内就武装」，于是上滚 300px 后开一个思考块也会被拽回底部。
    // 无手势的向下位移 = 布局位移，只记位置；阅读历史时还要带上锚点，否则
    // 「上方内容变高 + 浏览器钳制」会让这段阅读位置在原地被冲掉。
    if (!hasScrollGesture()) {
      scrollPositionsRef.current.set(activeThreadId, {
        top: cur,
        max: el.scrollHeight - el.clientHeight,
        stick: stickRef.current,
        anchor: stickRef.current ? undefined : (captureAnchor(el) ?? undefined),
      });
      setAtBottom(near);
      return;
    }
    if (!stickRef.current && !atAbsoluteBottom(el)) {
      // 用户向下滚但还没到底：位置以用户为准，保持阅读态。
      scrollPositionsRef.current.set(activeThreadId, {
        top: cur,
        max: el.scrollHeight - el.clientHeight,
        stick: false,
        anchor: captureAnchor(el) ?? undefined,
      });
      setAtBottom(near);
      return;
    }
    rememberScrollPosition();
  };

  // Length of the last streaming block's content. blocks.length only changes
  // when a NEW block starts; without this, text/thinking deltas inside one
  // block never re-run the effect and long replies stop following the bottom.
  // 贴底收敛（绘制前纠偏）：高度变化多半发生在 React 提交**之后**——
  //   · content-visibility 从 420px 估算解析成真实高度（分段渲染 / 首帧布局）；
  //   · 一段结束时 streaming 消息被 final 消息替换、锁定态解除，该组重排；
  //   · Markdown / 代码高亮 / 图片增量布局。
  // 以前只在提交时写一次 scrollTop，这些后续变化没人补：浏览器把 scrollTop 钳到
  // 收缩后的新底部（视口退回上一条消息），下一段 delta 到达才被拉回底部——
  // 用户看到的就是「每轮先退回上一个节点，再拉到最新」，轮次越多拉扯越多。
  // 贴底意图的唯一事实源 = stickRef。
  //
  // 2026-11-25 取证（mpi-diag.log 的 scroll-pin，167 帧）：`stick=true` 却卡在
  // `skipped:"gesture"` 的帧才是真凶——滚轮归因窗口（wheelScrollUntilRef，200ms）在
  // 流式高频输出时比内容增长慢得多，窗口内每帧贴底全被挡；窗口到期后
  // handleUserScroll 把那段位移当「布局噪声」，不会重新贴底，于是视口留在半路。
  // 日志里那帧是 gap=11342（≈18 屏），而容器 clientHeight 恒定 616——不是
  // 容器变矮，也不是观察对象选错。
  //
  // 结论：手势窗口的职责是「把某个 scrollTop 位移归因为用户意图」（见
  // handleUserScroll / handleWheel），它已经通过 stick 表达了结果。在 stick
  // 已经为 true 时再用手势挡一次，是第二套判定，会产生自相矛盾的中间态。
  // 所以这里只看 stick，外加「切会话恢复期」（那段位置由另一套机制负责）。
  useEffect(() => {
    const host = messagesRef.current;
    const scroller = scrollRef.current;
    if (!host || !scroller) return;

    /** 采样一次几何；只在「本该贴底却不在底」时写诊断（避免刷屏）。 */
    const sample = (source: string, skipped?: ScrollPinSample["skipped"], gapBefore = NaN) => {
      if (!activeThreadId) return;
      const written = lastScrollWriterInfo();
      const max = scroller.scrollHeight - scroller.clientHeight;
      const gapAfter = max - scroller.scrollTop;
      // 已经贴底且没有让位：这次没什么可记的。
      if (!skipped && gapAfter <= 1) return;
      if (skipped === "already-bottom") return;
      logScrollPin({
        source,
        threadId: activeThreadId,
        gapBefore: Number.isFinite(gapBefore) ? Math.round(gapBefore) : Math.round(gapAfter),
        gapAfter: Math.round(gapAfter),
        scrollTop: Math.round(scroller.scrollTop),
        max: Math.round(max),
        clientHeight: Math.round(scroller.clientHeight),
        scrollHeight: Math.round(scroller.scrollHeight),
        stick: stickRef.current,
        restoring: isRestoring(),
        gesture: hasScrollGesture(),
        ...(written ? { lastWriter: written.writer, sinceWriterMs: Date.now() - written.at } : {}),
        ...(skipped ? { skipped } : {}),
      });
    };

    const pin = () => {
      // stick 已包含用户意图（手势会把 stick 置 false，滚回底部附近会重新武装）。
      // 只剩恢复期需要让位：那时位置由 applySavedScroll 负责，插一脚会把它拽到底。
      if (!stickRef.current) return sample("ro-content", "not-stick");
      if (isRestoring()) return sample("ro-content", "restoring");
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (max - scroller.scrollTop <= 1) return;
      const gapBefore = max - scroller.scrollTop;
      scroller.scrollTop = max;
      markScrollWriter("pin-content");
      lastScrollTopRef.current = scroller.scrollTop; // 程序化写入：不算用户意图
      setAtBottom(true);
      sample("ro-content", undefined, gapBefore);
    };
    const ro = new ResizeObserver(pin);
    ro.observe(host);

    // 容器自身变矮（窗口高变化、输入框长高、侧栏兄弟元素出现）时 max 变小，
    // scrollTop 被钳到新底部，内容和容器尺寸都没变 → 上面那个观察器收不到。
    // 这是 v0.15.2 没覆盖的那一侧：容器也要观察。
    const pinScroller = () => {
      if (!stickRef.current) return sample("ro-scroller", "not-stick");
      if (isRestoring()) return sample("ro-scroller", "restoring");
      const max = scroller.scrollHeight - scroller.clientHeight;
      if (max - scroller.scrollTop <= 1) return;
      const gapBefore = max - scroller.scrollTop;
      scroller.scrollTop = max;
      markScrollWriter("pin-scroller");
      lastScrollTopRef.current = scroller.scrollTop;
      setAtBottom(true);
      sample("ro-scroller", undefined, gapBefore);
    };
    const roScroller = new ResizeObserver(pinScroller);
    roScroller.observe(scroller);

    return () => {
      ro.disconnect();
      roScroller.disconnect();
    };
    // tuiMode 会在普通聊天区 / 终端之间整体替换 .messages，必须重挂观察器。
  }, [activeThreadId, tuiMode]);

  const streamTailLen = (() => {
    const blocks = streaming?.blocks;
    if (!blocks || blocks.length === 0) return 0;
    const last = blocks[blocks.length - 1];
    return last.type === "text" ? last.text.length : last.type === "thinking" ? last.thinking.length : 0;
  })();

  // auto-scroll to bottom on new content
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const switchedThread =
      lastAutoScrollThreadIdRef.current !== null &&
      lastAutoScrollThreadIdRef.current !== activeThreadId;
    lastAutoScrollThreadIdRef.current = activeThreadId;
    // A restored position is authoritative during a thread switch. Within the
    // already active thread, follow only while the user's intent is to follow
    // (stick): any upward scroll — wheel or scrollbar drag — pauses it until
    // they scroll back into the near-bottom band (handleUserScroll).
    if (!switchedThread && stickRef.current && !isRestoring()) {
      el.scrollTop = el.scrollHeight;
      markScrollWriter("commit-stick");
      rememberScrollPosition();
    } else if (!switchedThread && activeThreadId && !scrollPositionsRef.current.has(activeThreadId)) {
      // Capture the initial position too, including an intentional scroll at
      // the top, so it can be restored even if no scroll event fires later.
      rememberScrollPosition();
    }
    // thinkingActive：prefill 占位行的出现不改变 count，必须显式驱动跟随。
  }, [activeThreadId, count, streamTailLen, streaming?.blocks?.length, thread?.messages.length, thinkingActive]);

  // When the active thread's turn finishes (streaming → null), jump back to
  // the latest message — users expect the transcript to end at the bottom.
  const prevStreamRef = useRef<{ id: string | null; on: boolean }>({ id: activeThreadId, on: false });
  useEffect(() => {
    const now = !!thread?.streaming;
    const prev = prevStreamRef.current;
    prevStreamRef.current = { id: activeThreadId, on: now };
    if (prev.id === activeThreadId && prev.on && !now) {
      // Only pull back to the latest message when the user was following —
      // scrolling up mid-turn means they're reading history, and yanking them
      // down on turn end is exactly what this guard prevents. The floating
      // "jump to latest" button covers the explicit return.
      if (!stickRef.current) return;
      const el = scrollRef.current;
      if (el) {
        // The restore layout-effect re-applies the saved position on the
        // count change that finalizes the turn; its rAF callback would snap
        // back up over a same-commit scroll. Queue ours after it instead.
        updateStick(true);
        setAtBottom(true);
        const frame = requestAnimationFrame(() => {
          // 直接贴底，不做平滑动画：这段动画与随后每段 delta 的即时写入抢同一个
          // 滚动位置，两股力方向相反时正是「先退回上一节点、再拉到最新」。
          el.scrollTop = el.scrollHeight;
          markScrollWriter("turn-end");
        });
        return () => cancelAnimationFrame(frame);
      }
    }
  }, [thread?.streaming, activeThreadId]);

  // The chat DOM is reused when activeThreadId changes, so switching threads
  // must restore the saved view explicitly.
  //
  // 2026-10-18 修「切走再切回来丢失位置」：
  //   ① 以前只在切换后的 layout effect 里读 DOM 补存上一会话 —— 那时 DOM 已换成
  //      新会话、scrollTop 已被浏览器钳制，存下的是错值（常是 0 或钳制后的值）。
  //      现在只信滚动事件里记录的值（handleUserScroll / rememberScrollPosition），
  //      并同时记住「当时是否在底部跟随」（stick）：底部会话换回来直接回底部。
  //   ② 长会话的消息块用 content-visibility，隐藏区块从估算高度变真实高度会让
  //      scrollTop 漂移；以前只补一帧，现在按「高度稳定就停」纠正若干帧。
  const applySavedScroll = (
    el: HTMLDivElement,
    mem: { top: number; max: number; stick: boolean; anchor?: { key: string; index: number; delta: number } },
  ) => {
    restoreGuardRef.current = { id: activeThreadId, active: true };
    setRestoring(true);
    // 立即生效（别等下一次 React 提交）：首帧就要用真实高度算锚点，
    // 否则老会话（消息多、估算差得远）会先按 420px 估高定位一次。
    const messagesEl = el.querySelector<HTMLElement>(".messages");
    messagesEl?.classList.add("no-cv");
    let expected = -1;
    let lastHeight = -1;
    let frames = 0;
    let raf = 0;
    const apply = () => {
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      // 只信 stick：不要用 top≈max 判断「当时在底部」（流式时 top 恰好等于当时的 max）。
      if (mem.stick) {
        el.scrollTop = max;
        markScrollWriter("restore-stick");
      } else if (mem.anchor) {
        // 关键：按「顶部那条消息」定位，而不是按像素偏移。每一帧重算它相对视口的位置，
        // 上方内容（图片/工具输出/content-visibility）长高多少就补多少。
        const node = resolveAnchorNode(el, mem.anchor);
        if (node) {
          const deltaNow = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
          el.scrollTop = Math.min(Math.max(0, el.scrollTop + deltaNow - mem.anchor.delta), max);
          markScrollWriter("restore-anchor");
        } else {
          el.scrollTop = Math.min(mem.top, max);
          markScrollWriter("restore-pixels");
        }
      } else {
        el.scrollTop = Math.min(mem.top, max);
        markScrollWriter("restore-pixels");
      }
      expected = el.scrollTop;
      lastScrollTopRef.current = el.scrollTop; // programmatic: not user intent
      updateStick(mem.stick);
      setAtBottom(bottomGapPx(el) < nearBottomPx(el));
    };
    apply();
    // 收尾：先撤 no-cv（视口外块高度会重新变回估算值 → 总高度再变一次），
    // 再补几帧按锚点补偿，然后才放手。否则就是我们自己把落点带偏（概率性偏移）。
    let finished = false;
    const settle = (reason: string) => {
      if (finished) return;
      finished = true;
      setRestoring(false);
      messagesEl?.classList.remove("no-cv");
      let verify = 0;
      const verifyStep = () => {
        verify++;
        // 用户在这几帧里滚动 → 立即让位，别再拽回去。
        if (hasScrollGesture()) {
          restoreGuardRef.current = { id: null, active: false };
          return;
        }
        apply();
        if (verify < 8) {
          raf = window.requestAnimationFrame(verifyStep);
          return;
        }
        restoreGuardRef.current = { id: null, active: false };
      };
      raf = window.requestAnimationFrame(verifyStep);
    };
    let stableFrames = 0;
    const step = () => {
      frames++;
      // 切回已知会话时 transcript 会先按估算高度渲染、再逐段变真实高度（隐藏块/图片/
      // 代码高亮），所以不能只补一两帧：高度稳定连续 10 帧（~166ms）才收手，
      // 上限 ~5s；用户一滚动立即让位。
      if (frames > 600) return settle("timeout"); // ~10s 兜底（老会话首次全量布局可能较慢）
      // 用**真实输入事件**判断用户接管；不能拿 scrollTop 与 expected 的差：布局重排/
      // 浏览器滚动锚定也会产生差异，被误判成「用户接管」后恢复就半途而废（偏移的主要来源）。
      if (hasScrollGesture()) return settle("user");
      // 高度稳定 + （有锚点时）锚点已回到目标偏移，二者都满足才算好。
      let anchorOk = true;
      if (mem.anchor && !mem.stick) {
        const node = resolveAnchorNode(el, mem.anchor);
        if (node) {
          const deltaNow = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
          anchorOk = Math.abs(deltaNow - mem.anchor.delta) <= 2;
        }
      }
      if (el.scrollHeight === lastHeight && anchorOk) {
        stableFrames++;
        if (stableFrames >= 10) return settle("stable");
      } else {
        stableFrames = 0;
        lastHeight = el.scrollHeight;
        apply();
      }
      // 锚点模式：即使高度没变，锚点自身位置也可能因上方 DOM 调整而变化。
      if (mem.anchor && !mem.stick && Math.abs(el.scrollTop - expected) <= 1) {
        const node = resolveAnchorNode(el, mem.anchor);
        if (node) {
          const deltaNow = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
          if (Math.abs(deltaNow - mem.anchor.delta) > 1) apply();
        }
      }
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(raf);
      settle("cancel");
    };
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !activeThreadId || thread?.loading) {
      return;
    }
    const switchedThread = lastRestoreThreadIdRef.current !== activeThreadId;
    // First restore after mount (e.g. the session reopened on startup): keep
    // stick as-is so a fresh long transcript still lands at the latest message
    // instead of being treated as "reading history".
    const firstRestore = lastRestoreThreadIdRef.current === null;
    lastRestoreThreadIdRef.current = activeThreadId;
    const saved = scrollPositionsRef.current.get(activeThreadId);
    // 切换会话：上一会话未收敛的恢复循环必须立刻停（否则会把旧位置套到新容器上）。
    if (switchedThread) {
      const cancelPrev = restoreCancelRef.current;
      restoreCancelRef.current = null;
      cancelPrev?.();
    }

    if (switchedThread && saved) {
      restoreCancelRef.current = applySavedScroll(el, saved);
      return; // 故意不返回 cleanup：流式输出时 effect 频繁重跑，交给恢复自身的收敛条件
    }

    if (switchedThread && !firstRestore) {
      // First visit to this thread while the app is running: no saved view to
      // honor, so re-derive follow intent from wherever the reused container
      // currently sits instead of inheriting a stale stick from another thread.
      // 首次进入（本次进程内）：默认跟随底部。此时 transcript 还在分阶段渲染，
      // 用当下的 scrollTop 当记忆会存下被钳制的错值（切回来就落到顶部）。
      updateStick(true);
      setAtBottom(true);
      lastScrollTopRef.current = el.scrollTop;
      scrollPositionsRef.current.set(activeThreadId, { top: el.scrollHeight, max: el.scrollHeight - el.clientHeight, stick: true });
    }

    if (!switchedThread && saved) {
      if (isRestoring()) return;
      // Same-thread content growth: never write scrollTop while the user is
      // reading history — scroll events lag a frame, so a stale saved value
      // would yank an in-progress scroll-up back to the bottom.
      const near = bottomGapPx(el) < nearBottomPx(el);
      if (stickRef.current) {
        // Follow mode: pin straight to the new bottom (see the long comment
        // about content-visibility intermediate positions in git history).
        el.scrollTop = el.scrollHeight;
        markScrollWriter("commit-stick");
        lastScrollTopRef.current = el.scrollTop; // programmatic: not user intent
        setAtBottom(bottomGapPx(el) < nearBottomPx(el));
        scrollPositionsRef.current.set(activeThreadId, { top: el.scrollTop, max: el.scrollHeight - el.clientHeight, stick: true });
      } else {
        // 阅读历史时的内容增长（工具输出/流式）：位置以**用户最后一次滚动**为准，
        // 不在这里写记忆 —— 分阶段渲染的 scrollHeight 会把它覆盖成钳制值。
        setAtBottom(near);
      }
    }
  }, [activeThreadId, count, streaming?.blocks?.length, thread?.loading, thinkingActive]);
  useEffect(() => () => restoreCancelRef.current?.(), []);

  useEffect(() => {
    if (!previewImage) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setPreviewImage(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [previewImage]);

  // Switching conversations resets the in-conversation search entirely.
  useEffect(() => {
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setChatSearchIdx(0);
  }, [activeThreadId]);

  // 搜索面板打开时 Esc 全局生效：焦点常会在点消息/滚动后离开输入框，
  // 原先只有输入框内的 keydown 能关，实际用起来像"Esc 没反应"。
  useEffect(() => {
    if (!chatSearchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setChatSearchOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatSearchOpen]);

  // The terminal view has no message anchors; never keep the bar open there.
  useEffect(() => {
    if (tuiMode) setChatSearchOpen(false);
  }, [tuiMode]);

  // Ctrl/Cmd+F opens (or refocuses) the in-conversation search, unless a
  // global modal/panel is on top or the thread is in TUI mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key.toLowerCase() !== "f") return;
      const st = useStore.getState();
      if (st.settingsOpen || st.searchOpen || st.pluginsOpen || st.automationOpen || st.messagingOpen) return;
      if (st.tuiThreads[st.activeThreadId ?? ""]) return;
      e.preventDefault();
      setChatSearchOpen(true);
      requestAnimationFrame(() => {
        chatSearchInputRef.current?.focus();
        chatSearchInputRef.current?.select();
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    return () => {
      if (jumpHighlightTimerRef.current !== null) window.clearTimeout(jumpHighlightTimerRef.current);
      if (searchFlashTimerRef.current !== null) window.clearTimeout(searchFlashTimerRef.current);
    };
  }, []);

  if (!thread || !activeThreadId) return null;

  // Optimistic open: the pi process is still booting. Show the chrome plus a
  // spinner immediately instead of leaving the previous view frozen.
  if (thread.loading) {
    return (
      <section className="main">
        <div className="chat-head">
          <button className="iconbtn" title={language === "zh" ? "切换导航栏" : "Toggle sidebar"} onClick={toggleSidebar}>
            <Sidebar size={16} />
          </button>
          <div className="chat-head-titlewrap">
            <div className="chat-head-title">{language === "zh" ? "新会话" : "New Session"}</div>
          </div>
          <div className="spacer" />
        </div>
        <div className="chat-loading">
          <span className="spinner" />
          正在启动 pi 进程…
        </div>
      </section>
    );
  }

  const firstUserText = thread.messages.find((m) => m.role === "user")?.text || "";
  const isEmptyDraft = thread.messages.length === 0 && !thread.streaming;
  const titleFile = thread.sessionFile || activeThreadId;
  // Sidebar summary of the active session: source for its display title and
  // pin state (the header star toggles this).
  const activeSummary = activeThreadId
    ? projects
        .flatMap((project) => project.threads)
        .find((summary) => normalizeThreadFile(summary.file || summary.id) === normalizeThreadFile(titleFile))
    : undefined;
  const sidebarTitle = activeSummary?.title || "";
  const isPinned = !!activeSummary?.pinned;
  // A stale fresh-session flag must never hide the title of a real transcript.
  // Once this view has messages, derive the header from this thread itself;
  // only an actually empty draft uses the default label.
  const title = isEmptyDraft
    ? language === "zh" ? "新会话" : "New Session"
    : getDisplayThreadTitle(sidebarTitle || thread.sessionName, firstUserText, language).slice(0, 40) || (language === "zh" ? "新会话" : "New Session");

  // Group consecutive assistant messages into one visual turn: a single agent
  // round emits many assistant messages (think -> tool -> ... -> final reply)
  // separated only by tool results, which are not rendered as bubbles. They
  // share ONE avatar; a user message starts a new group. thread.messages keeps
  // a stable identity during token streaming, so this memo only recomputes when
  // a message finalizes.
  const groups = useMemo(() => groupMessages(thread.messages), [thread.messages]);
  const lastGroup = groups[groups.length - 1];
  const streamingExtends = !!streaming && !!lastGroup && lastGroup.role === "assistant";
  const headGroups = streamingExtends ? groups.slice(0, -1) : groups;
  // 「更早的对话」加载完成后并入导航（earlierLoaded 变化驱动重渲染，缓存本身是模块级 Map）。
  const earlierCount = useStore((s) => (activeThreadId ? s.earlierLoaded[activeThreadId] : undefined));
  const userGroups = useMemo(() => {
    const live = groups.filter((group) => group.items[0]?.role === "user");
    if (!activeThreadId || earlierCount === undefined) return live;
    const earlier = getEarlierViews(activeThreadId);
    if (!earlier) return live;
    const older = groupMessages(earlier.views).filter((group) => group.items[0]?.role === "user");
    return [...older, ...live]; // 时间序：压缩前的在前
  }, [groups, activeThreadId, earlierCount]);

  // 压缩过的会话：后台自动加载「更早的对话」（幂等）——左侧导航要包含压缩前节点。
  const hasCompaction = useMemo(() => groups.some((group) => group.role === "compaction"), [groups]);
  useEffect(() => {
    if (hasCompaction && activeThreadId) void useStore.getState().loadEarlierMessages(activeThreadId);
  }, [activeThreadId, hasCompaction]);

  // 搜索语料 = 「更早的对话」（压缩前的历史，后台已懒加载）+ 活跃消息。
  // 旧版只扫 thread.messages：压缩过的长会话搜旧内容一律「无匹配」——这是最影响可用性的一处。
  const earlierViewsForSearch = useMemo(() => {
    if (!activeThreadId || earlierCount === undefined) return null;
    return getEarlierViews(activeThreadId)?.views ?? null;
  }, [activeThreadId, earlierCount]);
  const searchCorpus = useMemo(
    () => (earlierViewsForSearch ? [...earlierViewsForSearch, ...thread.messages] : thread.messages),
    [earlierViewsForSearch, thread.messages],
  );
  const searchOccurrences = useMemo(
    () => findMessageOccurrences(searchCorpus, submittedChatQuery),
    [searchCorpus, submittedChatQuery],
  );
  // 导航粒度 = 消息（去重保序）。旧版按 unit 计数：同一条长回复里每处命中算一条，
  // 但滚动只能定位到消息，于是「下一个」按下去计数在走、画面不动 —— 用户感知就是搜索坏了。
  const searchHitKeys = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const occurrence of searchOccurrences) {
      if (seen.has(occurrence.messageKey)) continue;
      seen.add(occurrence.messageKey);
      out.push(occurrence.messageKey);
    }
    return out;
  }, [searchOccurrences]);
  const clampedSearchIdx = Math.min(chatSearchIdx, Math.max(0, searchHitKeys.length - 1));
  // Comma-joined signature (stable string) so MessageGroup's memo comparator
  // can compare it cheaply; rebuilt only when the match set actually changes.
  const searchHitSig = useMemo(() => searchHitKeys.join(","), [searchHitKeys]);
  const searchActive = chatSearchOpen && !tuiMode && searchHitKeys.length > 0;
  // Lowercased query passed to every message for inline <mark> highlighting
  // (browser find-in-page style); null when there is nothing to highlight.
  const searchMarkQuery = useMemo(
    () => (searchActive ? submittedChatQuery : null),
    [searchActive, submittedChatQuery],
  );

  const jumpToUserMessage = (key: string) => {
    const scroll = scrollRef.current;
    if (!scroll || !activeThreadId) return;
    // 点导航跳转 = 明确的读历史意图：显式解除跟随。不能依赖滚动事件的方向
    // 检测——平滑滚动期间 pointerup 早已触发，上移事件会被判成布局噪声。
    updateStick(false);
    const findTarget = () =>
      Array.from(scroll.querySelectorAll<HTMLElement>("[data-user-message-key]"))
        .find((node) => node.dataset.userMessageKey === key);
    let target = findTarget();
    if (!target && useStore.getState().earlierLoaded[activeThreadId] !== undefined) {
      // 目标在「更早的对话」段里——折叠时 DOM 不存在：先展开，等两帧再定位。
      const doJump = (node: HTMLElement | undefined) => {
        if (!node) return;
        const scrollRect = scroll.getBoundingClientRect();
        const targetRect = node.getBoundingClientRect();
        const targetOffset = targetRect.top - scrollRect.top - (scroll.clientHeight - targetRect.height) / 2;
        const maxScrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
        scroll.scrollTo({ top: Math.min(maxScrollTop, Math.max(0, scroll.scrollTop + targetOffset)), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      };
      if (!useStore.getState().earlierExpanded[activeThreadId]) {
        useStore.getState().setEarlierExpanded(activeThreadId, true);
        requestAnimationFrame(() => requestAnimationFrame(() => doJump(findTarget())));
        return;
      }
    }
    if (!target) return;

    const scrollRect = scroll.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const targetOffset = targetRect.top - scrollRect.top - (scroll.clientHeight - targetRect.height) / 2;
    const maxScrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const nextScrollTop = Math.min(maxScrollTop, Math.max(0, scroll.scrollTop + targetOffset));
    scroll.scrollTo({
      top: nextScrollTop,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });

    highlightedUserMessageRef.current?.classList.remove("message-jump-target");
    target.classList.remove("message-jump-target");
    void target.offsetWidth;
    target.classList.add("message-jump-target");
    highlightedUserMessageRef.current = target;
    if (jumpHighlightTimerRef.current !== null) window.clearTimeout(jumpHighlightTimerRef.current);
    jumpHighlightTimerRef.current = window.setTimeout(() => {
      target.classList.remove("message-jump-target");
      if (highlightedUserMessageRef.current === target) highlightedUserMessageRef.current = null;
      jumpHighlightTimerRef.current = null;
    }, 900);
  };

  // Scroll a message anchor into the vertical center of the viewport and
  // flash it (same math as jumpToUserMessage, generalized to any message).
  const scrollToMessageKey = (key: string) => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const target = Array.from(scroll.querySelectorAll<HTMLElement>("[data-message-key]"))
      .find((node) => node.dataset.messageKey === key);
    if (!target) return;

    const scrollRect = scroll.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const targetOffset = targetRect.top - scrollRect.top - (scroll.clientHeight - targetRect.height) / 2;
    const maxScrollTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    const nextScrollTop = Math.min(maxScrollTop, Math.max(0, scroll.scrollTop + targetOffset));
    scroll.scrollTo({
      top: nextScrollTop,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });

    searchFlashElRef.current?.classList.remove("chat-search-flash");
    target.classList.remove("chat-search-flash");
    void target.offsetWidth;
    target.classList.add("chat-search-flash");
    searchFlashElRef.current = target;
    if (searchFlashTimerRef.current !== null) window.clearTimeout(searchFlashTimerRef.current);
    searchFlashTimerRef.current = window.setTimeout(() => {
      target.classList.remove("chat-search-flash");
      if (searchFlashElRef.current === target) searchFlashElRef.current = null;
      searchFlashTimerRef.current = null;
    }, 900);
  };

  const stepChatSearch = (dir: 1 | -1) => {
    if (searchHitKeys.length === 0) return;
    setChatSearchIdx((i) => {
      const cur = Math.min(i, searchHitKeys.length - 1);
      return (cur + dir + searchHitKeys.length) % searchHitKeys.length;
    });
  };

  // Keep the current occurrence visible: on open/first keystroke jump to the
  // first match; afterwards follow Enter / arrow navigation.
  useEffect(() => {
    if (!chatSearchOpen || tuiMode || searchHitKeys.length === 0) return;
    const key = searchHitKeys[Math.min(chatSearchIdx, searchHitKeys.length - 1)];
    // 命中在「更早的对话」段里（key 前缀 e-）：折叠时 DOM 不存在，先展开再等两帧定位，
    // 和左侧导航跳转用的是同一套 earlierExpanded 机制。
    if (key.startsWith("e-") && activeThreadId && !useStore.getState().earlierExpanded[activeThreadId]) {
      useStore.getState().setEarlierExpanded(activeThreadId, true);
      requestAnimationFrame(() => requestAnimationFrame(() => scrollToMessageKey(key)));
      return;
    }
    scrollToMessageKey(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatSearchIdx, submittedChatQuery, chatSearchOpen]);

  // 提交新关键词后从第一个命中开始（光标位置随查询一起重置）。
  useEffect(() => {
    setChatSearchIdx(0);
  }, [submittedChatQuery]);

  const onChatSearchInputKey = (e: React.KeyboardEvent) => {
    // 中文/日文输入法组字阶段的 Enter/方向键不归我们管（否则拼音按回车会误跳命中）。
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const next = chatSearchQuery.trim().toLowerCase();
      if (next !== submittedChatQuery) {
        // 提交新查询：立刻按新词搜索一次，并从头开始。
        setSubmittedChatQuery(next);
        setChatSearchIdx(0);
        return;
      }
      stepChatSearch(e.shiftKey ? -1 : 1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      stepChatSearch(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      stepChatSearch(-1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setChatSearchOpen(false);
    }
  };

  const startRename = () => {
    setEditValue(thread.sessionName || "");
    setEditing(true);
    requestAnimationFrame(() => editInputRef.current?.focus());
  };

  const commitRename = () => {
    setEditing(false);
    const v = editValue.trim();
    if (v) renameThread(activeThreadId, v);
  };

  const cancelRename = () => {
    setEditing(false);
  };

  // Shared search props for every MessageGroup (all primitives, so the memo
  // comparator stays cheap).
  const groupSearchProps = {
    searchHitKeys: searchActive ? searchHitSig : null,
    searchCurrentKey: searchActive ? searchHitKeys[clampedSearchIdx] ?? null : null,
    searchMarkQuery,
  };

  return (
    <section className="main">
      <div className="chat-head">
        <button className="iconbtn" title={language === "zh" ? "切换导航栏" : "Toggle sidebar"} onClick={toggleSidebar}>
          <Sidebar size={16} />
        </button>
        <div className="chat-head-titlewrap">
          {editing ? (
            <input
              ref={editInputRef}
              className="chat-head-input"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                if (e.key === "Escape") cancelRename();
              }}
              onBlur={commitRename}
            />
          ) : (
            <>
              <div
                key={`${activeThreadId}:${title}`}
                className="chat-head-title"
                title={language === "zh" ? `${title}
双击重命名` : `${title}
Double-click to rename`}
                onDoubleClick={startRename}
              >
                {title}
              </div>
              {thread.cwd && (
                <button
                  className="chat-head-folder"
                  title={
                    language === "zh"
                      ? `打开文件夹：${thread.cwd}
右键：切换工作文件夹`
                      : `Open folder: ${thread.cwd}
Right-click: switch working folder`
                  }
                  onClick={() => {
                    window.pi.settings.openPath(thread.cwd).catch(() => {});
                  }}
                  onContextMenu={(event) => {
                    // 标题下方这行是文件夹的入口：左键打开目录，右键换会话的工作目录
                    // （原来右排那两个「重命名 / 切换工作文件夹」按钮就是重复入口，已删）。
                    event.preventDefault();
                    if (activeThreadId) void switchThreadFolder(activeThreadId);
                  }}
                >
                  <Folder size={11} />
                  <span className="chat-head-folder-path">{thread.cwd}</span>
                </button>
              )}
            </>
          )}
        </div>
        {!thread.connected && (
          <span className="chat-connecting" title="pi 进程连接中；历史已可浏览，发送消息会自动等待连接完成">
            <span className="spinner" /> 连接中
          </span>
        )}
        {/* All action buttons live on the right; the title keeps the middle. */}
        <div className="spacer" />
        <button
          className={`iconbtn ${chatSearchOpen ? "on" : ""}`}
          title="搜索本会话消息（Ctrl+F）"
          onClick={() => {
            if (chatSearchOpen) {
              setChatSearchOpen(false);
            } else {
              setChatSearchOpen(true);
              requestAnimationFrame(() => {
                chatSearchInputRef.current?.focus();
                chatSearchInputRef.current?.select();
              });
            }
          }}
        >
          <Search size={14} />
        </button>
        {activeThreadId && (
          <button
            className={`iconbtn ${isPinned ? "on" : ""}`}
            title={isPinned ? "取消置顶会话" : "置顶会话"}
            onClick={() => activeSummary && void setThreadPinned(activeSummary.file, !isPinned)}
          >
            <Pin size={14} />
          </button>
        )}
        <button
          className={`iconbtn ${handoffPending ? "busy" : ""}`}
          disabled={!!handoffPending}
          title={
            handoffPending
              ? language === "zh"
                ? "交接进行中…（完成后会自动打开新会话）"
                : "Handoff in progress… (the new session opens automatically)"
              : language === "zh"
                ? "交接新对话（点击；长按或右键＝原地新建会话）"
                : "Hand off to a new session (click; long-press or right-click = new session in place)"
          }
          onClick={() => {
            // 长按已经触发过「原地新建」，这次 click 要吞掉。
            if (holdFiredRef.current) {
              holdFiredRef.current = false;
              return;
            }
            if (!activeThreadId) return;
            if (!thread?.sessionFile) {
              newSessionInPlace(activeThreadId);
              return;
            }
            void handoffWithDoc(thread.cwd, thread.sessionFile);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            if (activeThreadId) newSessionInPlace(activeThreadId);
          }}
          onPointerDown={() => {
            if (handoffPending) return;
            holdFiredRef.current = false;
            if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
            holdTimerRef.current = window.setTimeout(() => {
              holdTimerRef.current = null;
              holdFiredRef.current = true;
              if (activeThreadId) newSessionInPlace(activeThreadId);
            }, 600);
          }}
          onPointerUp={() => {
            if (holdTimerRef.current) {
              clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
          }}
          onPointerLeave={() => {
            if (holdTimerRef.current) {
              clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
          }}
        >
          <Branch size={15} />
        </button>
        {activeThreadId && (
          <button
            className={`iconbtn ${terminalOpen ? "on" : ""}`}
            title={language === "zh" ? "终端（右侧面板；跟当前会话目录）" : "Terminal (right panel, follows the session folder)"}
            onClick={() => useStore.getState().toggleTerminal()}
          >
            <Terminal size={16} />
          </button>
        )}
        <button className="iconbtn" title="切换预览" onClick={togglePreview}>
          <PanelRight size={16} />
        </button>
      </div>

      {chatSearchOpen && !tuiMode && (
        <div className="chat-search">
          <span className="chat-search-ico" aria-hidden="true">
            <Search size={13} />
          </span>
          <input
            ref={chatSearchInputRef}
            className="chat-search-input"
            value={chatSearchQuery}
            onChange={(e) => {
              const value = e.target.value;
              setChatSearchQuery(value);
              // 清空即撤销搜索（不必等回车），回到无高亮的正常阅读态。
              if (!value.trim()) {
                setSubmittedChatQuery("");
                setChatSearchIdx(0);
              }
            }}
            onKeyDown={onChatSearchInputKey}
            placeholder="搜索本会话…"
            aria-label="会话内消息搜索"
            spellCheck={false}
          />
          {chatSearchQuery.trim() && chatSearchQuery.trim().toLowerCase() !== submittedChatQuery ? (
            <span className="chat-search-count none">{language === "zh" ? "回车搜索" : "Enter to search"}</span>
          ) : searchHitKeys.length > 0 ? (
            <span className="chat-search-count">
              {clampedSearchIdx + 1}/{searchHitKeys.length}
            </span>
          ) : chatSearchQuery.trim() ? (
            <span className="chat-search-count none">
              {language === "zh" ? "无匹配（含更早对话）" : "No match (incl. earlier)"}
            </span>
          ) : null}
          <button
            className="iconbtn"
            title={language === "zh" ? "上一个匹配（Shift+Enter）" : "Previous match (Shift+Enter)"}
            disabled={searchHitKeys.length === 0}
            onClick={() => stepChatSearch(-1)}
          >
            <ChevronUp size={14} />
          </button>
          <button
            className="iconbtn"
            title={language === "zh" ? "下一个匹配（Enter）" : "Next match (Enter)"}
            disabled={searchHitKeys.length === 0}
            onClick={() => stepChatSearch(1)}
          >
            <ChevronDown size={14} />
          </button>
          <button className="iconbtn" title="关闭搜索（Esc）" onClick={() => setChatSearchOpen(false)}>
            <Close size={13} />
          </button>
        </div>
      )}

      {tuiMode ? (
        <TuiView threadId={activeThreadId} cwd={thread.cwd} sessionFile={thread.sessionFile} />
      ) : (
        <>
          <div className="chat-stage">
            <div
              className={`chat-scroll${following ? " sticking" : ""}`}
              ref={scrollRef}
              onScroll={handleUserScroll}
              onWheel={handleWheel}
            >
          <div
            className={`messages${restoring ? " no-cv" : ""}`}
            ref={messagesRef}
          >
            {headGroups.map((g) =>
              g.role === "compaction" ? (
                <CompactionDivider
                  key={g.key}
                  group={g}
                  threadId={activeThreadId}
                  language={language}
                  onPreviewImage={setPreviewImage}
                  {...groupSearchProps}
                />
              ) : (
                <MessageGroup
                  key={g.key}
                  threadId={activeThreadId}
                  group={g}
                  toolRuns={thread.toolRuns}
                  locked={thread.isStreaming}
                  onPreviewImage={setPreviewImage}
                  {...groupSearchProps}
                />
              ),
            )}
            {streaming && streamingExtends && lastGroup && (
              <MessageGroup
                key={lastGroup.key}
                threadId={activeThreadId}
                group={{ key: lastGroup.key, role: "assistant", items: [...lastGroup.items, streaming] }}
                toolRuns={thread.toolRuns}
                locked
                streaming
                onPreviewImage={setPreviewImage}
                {...groupSearchProps}
              />
            )}
            {streaming && !streamingExtends && (
              <MessageGroup
                key={streaming.key}
                threadId={activeThreadId}
                group={{ key: streaming.key, role: "assistant", items: [streaming] }}
                toolRuns={thread.toolRuns}
                locked
                streaming
                onPreviewImage={setPreviewImage}
                {...groupSearchProps}
              />
            )}
            {/* 秒数从 thread.turnStartedAt（用户按下发送那一刻）算起：切会话重挂载不再归零 */}
            {thinkingActive && <ThinkingPlaceholder key={activeThreadId} language={language} startedAt={thread.turnStartedAt} />}
            {thread.error && (
              <div className="msg system">
                <div className="msg-body">⚠ {thread.error}</div>
              </div>
            )}
          </div>
        </div>
        {userGroups.length >= USER_MESSAGE_NAV_MIN_ITEMS && (
          <UserMessageNav groups={userGroups} language={language} onJump={jumpToUserMessage} scrollRef={scrollRef} />
        )}
        {!atBottom && count > 0 && (
          <button
            className="jump-latest"
            title={language === "zh" ? "跳转到最新消息" : "Jump to latest"}
            onClick={() => {
              // 显式恢复跟随：平滑滚动期间 pointerup 早已触发，其下移事件查不到
              // 「活跃输入」，不能依赖滚动事件重新武装（同 jumpToUserMessage）。
              updateStick(true);
              const el = scrollRef.current;
              if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }}
          >
            <ChevronsDown size={18} />
          </button>
        )}
      </div>

      <div className="composer-confirmation-region" aria-live="assertive">
        <ExtUiPromptCard threadId={activeThreadId} />
      </div>
      {thread.bricked && (
        <div className="brick-banner" role="alert">
          <div className="brick-text">
            {language === "zh" ? (
              <>会话文件已损坏，后续每条消息都会失败（{thread.bricked.kind === "whitespace" ? "工具输出为空被 provider 拒绝" : "压缩记录位置异常导致 tool call 配对断裂"}）。可一键修复。</>
            ) : (
              <>Session file is bricked — every further message will fail ({thread.bricked.kind === "whitespace" ? "empty tool output rejected by the provider" : "a stale compaction entry breaks a tool-call pair"}). One-click repair available.</>
            )}
          </div>
          <button
            className="brick-fix"
            disabled={!!thread.repairing}
            onClick={() => void useStore.getState().repairSession(activeThreadId)}
          >
            {language === "zh" ? (thread.repairing ? "修复中…" : "一键修复并重新加载") : thread.repairing ? "Repairing…" : "Repair & reload"}
          </button>
        </div>
      )}
          <Composer threadId={activeThreadId} />
        </>
      )}
      {previewImage && (
        <div className="image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onMouseDown={() => setPreviewImage(null)}>
          <button className="image-lightbox-close" title="关闭" onClick={() => setPreviewImage(null)}>×</button>
          <img className="image-lightbox-img" src={previewImage} alt="图片预览" onMouseDown={(e) => e.stopPropagation()} />
        </div>
      )}
    </section>
  );
}

/** Tool-run ids a message actually renders — for targeted re-render checks. */
function referencedRunIds(m: ViewMessage): string[] {
  if (!m.blocks) return [];
  const ids: string[] = [];
  for (const b of m.blocks) if (b.type === "toolCall") ids.push(b.id);
  return ids;
}

/** A visual turn: one user message, or a run of consecutive assistant messages
 *  (a whole agent round) rendered under a single avatar. */
interface MsgGroup {
  key: string;
  role: "user" | "assistant" | "custom" | "compaction";
  items: ViewMessage[];
}

function groupMessages(messages: ViewMessage[]): MsgGroup[] {
  const groups: MsgGroup[] = [];
  for (const m of messages) {
    const last = groups[groups.length - 1];
    if (m.role === "assistant" && last && last.role === "assistant") {
      last.items.push(m);
    } else {
      groups.push({ key: m.key, role: m.role === "custom" ? "custom" : m.role === "compaction" ? "compaction" : m.role === "assistant" ? "assistant" : "user", items: [m] });
    }
  }
  return groups;
}

/** 压缩分隔条：上方可展开「更早的对话」（懒加载磁盘全量），下方摘要正文可折叠。
 *  branchSummary（fork 分支摘要）复用同一组件，仅标签不同。 */
function CompactionDivider({
  group,
  threadId,
  language,
  onPreviewImage,
  searchHitKeys,
  searchCurrentKey,
  searchMarkQuery,
}: {
  group: MsgGroup;
  threadId: string;
  language: "en" | "zh";
  onPreviewImage: (src: string) => void;
  /** 搜索态透传给「更早的对话」段 —— 否则命中在压缩前历史里时既不高亮也不显示为当前项。 */
  searchHitKeys?: string | null;
  searchCurrentKey?: string | null;
  searchMarkQuery?: string | null;
}) {
  const [summaryOpen, setSummaryOpen] = useState(false);
  // undefined = 尚未加载；0 = 已加载但为空。
  const earlierCount = useStore((s) => s.earlierLoaded[threadId]);
  // 展开状态放 store：左侧导航跳转到折叠段内的消息前需要先置 true。
  const earlierOpen = useStore((s) => !!s.earlierExpanded[threadId]);
  const setEarlierOpen = (open: boolean) => useStore.getState().setEarlierExpanded(threadId, open);
  const hasSessionFile = useStore((s) => !!s.threads[threadId]?.sessionFile);
  const zh = language === "zh";
  // 会话 cwd：压缩摘要里的相对路径/图片也要能解析（与正常消息一致）。
  const cwd = useStore((s) => s.threads[threadId]?.cwd || "");
  const first = group.items[0];
  const summaryText = first?.text || "";
  const isBranchSummary = first?.customType === "branchSummary";

  const openEarlier = () => {
    setEarlierOpen(true);
    if (earlierCount === undefined) void useStore.getState().loadEarlierMessages(threadId);
  };

  const earlier = earlierOpen && earlierCount !== undefined ? getEarlierViews(threadId) : null;

  return (
    <div className="compaction-divider" data-message-key={group.key}>
      {earlierOpen && hasSessionFile && (
        <div className="earlier-section">
          {!earlier ? (
            <div className="earlier-loading">{zh ? "正在加载更早的对话…" : "Loading earlier messages…"}</div>
          ) : earlier.views.length === 0 ? (
            <button type="button" className="compaction-earlier-toggle" onClick={() => setEarlierOpen(false)}>
              {zh ? "上方没有更多内容 · 点击收起" : "Nothing older above · click to collapse"}
            </button>
          ) : (
            <>
              <div className="earlier-header">
                <span>{zh ? `更早的对话（${earlier.views.length} 条）` : `Earlier messages (${earlier.views.length})`}</span>
                <button type="button" className="iconbtn" title={zh ? "收起" : "Collapse"} onClick={() => setEarlierOpen(false)}>
                  <ChevronUp size={14} />
                </button>
              </div>
              {groupMessages(earlier.views).map((g) =>
                g.role === "compaction" ? (
                  // 更早段里的旧压缩摘要：简单分隔 + 可折叠正文，不再嵌套展开入口。
                  <OldCompactionSummary key={g.key} group={g} language={language} cwd={cwd} />
                ) : (
                  <MessageGroup
                    key={g.key}
                    threadId={threadId}
                    group={g}
                    toolRuns={earlier.toolRuns}
                    locked
                    onPreviewImage={onPreviewImage}
                    searchHitKeys={searchHitKeys}
                    searchCurrentKey={searchCurrentKey}
                    searchMarkQuery={searchMarkQuery}
                  />
                ),
              )}
            </>
          )}
        </div>
      )}
      {!earlierOpen && hasSessionFile && (
        <button type="button" className="compaction-earlier-toggle" onClick={openEarlier}>
          ↑ {zh ? "查看更早的对话" : "Show earlier messages"}
        </button>
      )}
      <div className="compaction-line">
        <span className="compaction-label">{isBranchSummary ? (zh ? "分支摘要" : "Branch summary") : zh ? "上下文已压缩" : "Context compacted"}</span>
        {summaryText && (
          <button type="button" className="compaction-summary-toggle" onClick={() => setSummaryOpen((v) => !v)}>
            {summaryOpen
              ? zh
                ? "收起摘要"
                : "Hide summary"
              : zh
                ? `查看摘要（${Array.from(summaryText).length} 字）`
                : `Show summary (${Array.from(summaryText).length} chars)`}
          </button>
        )}
      </div>
      {summaryOpen && summaryText && (
        <div className="compaction-summary">
          <Markdown text={summaryText} cwd={cwd} />
        </div>
      )}
    </div>
  );
}

/** 「更早的对话」段内的旧压缩摘要（只读、可折叠，无展开入口）。 */
function OldCompactionSummary({ group, language, cwd }: { group: MsgGroup; language: "en" | "zh"; cwd?: string }) {
  const [open, setOpen] = useState(false);
  const zh = language === "zh";
  const text = group.items[0]?.text || "";
  return (
    <div className="compaction-divider old">
      <div className="compaction-line">
        <span className="compaction-label">{group.items[0]?.customType === "branchSummary" ? (zh ? "分支摘要" : "Branch summary") : zh ? "上下文已压缩（更早）" : "Context compacted (earlier)"}</span>
        {text && (
          <button type="button" className="compaction-summary-toggle" onClick={() => setOpen((v) => !v)}>
            {open ? (zh ? "收起摘要" : "Hide summary") : zh ? `查看摘要（${Array.from(text).length} 字）` : `Show summary (${Array.from(text).length} chars)`}
          </button>
        )}
      </div>
      {open && text && (
        <div className="compaction-summary">
          <Markdown text={text} cwd={cwd} />
        </div>
      )}
    </div>
  );
}

function userMessagePreview(group: MsgGroup, language: string): string {
  const text = (group.items[0]?.text || "").replace(/\s+/g, " ").trim();
  if (!text) return language === "zh" ? "图片消息" : "Image message";
  const chars = Array.from(text);
  return chars.length > 20 ? `${chars.slice(0, 20).join("")}…` : text;
}

/** 悬停 tooltip 用的完整文本（不做 20 字截断，保留原换行）。
 *  面板行本身只有一行预览（Qwen 风格的紧凑列表），长消息内容靠这个 tooltip 看全。 */
function userMessageFullText(group: MsgGroup, language: string): string {
  const first = group.items[0];
  const text = (first?.text || "").replace(/\r\n?/g, "\n").trim();
  if (text) return text;
  const images = first?.images?.length ?? 0;
  const files = first?.attachments?.length ?? 0;
  if (images || files) {
    return language === "zh"
      ? `（图片消息：${images} 张${files ? ` · 附件 ${files} 个` : ""}）`
      : `(image message: ${images}${files ? ` · ${files} attachment(s)` : ""})`;
  }
  return language === "zh" ? "（空消息）" : "(empty message)";
}

/** 左侧用户消息导航（参考 Qwen 网页版）：圆点常驻；悬停展开列出全部节点的面板
 *  （而非单条 tooltip）；视口中心附近的消息为「选中」——其圆点颜色加深、
 *  面板行高亮。点击圆点或面板行跳转。 */
function UserMessageNav({
  groups,
  language,
  onJump,
  scrollRef,
}: {
  groups: MsgGroup[];
  language: string;
  onJump: (key: string) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
}) {
  const navRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const hideTimer = useRef<number | null>(null);
  /** 面板行的悬停详情 tooltip（fixed 坐标，portal 到 body——面板自己有 overflow，
   *  放在里面会被裁掉）。 */
  const [tip, setTip] = useState<{ key: string; top: number; left: number; width: number; maxHeight: number } | null>(null);
  const tipTimer = useRef<number | null>(null);
  // 「选中」节点：视口中心线（偏上）之下最近的用户消息组。
  const [activeKey, setActiveKey] = useState<string | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const rect = el.getBoundingClientRect();
      const line = rect.top + rect.height * 0.45;
      let current: string | null = null;
      // DOM 顺序 = 对话顺序；取中心线之上最后一个用户消息组。
      for (const node of Array.from(el.querySelectorAll<HTMLElement>("[data-user-message-key]"))) {
        if (node.getBoundingClientRect().top <= line) current = node.dataset.userMessageKey ?? null;
        else break;
      }
      setActiveKey((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [groups.length, scrollRef]);

  // 圆点条限高（最多 ~10 个，防长会话误触）：当前节点变化时把它滚进可见区。
  // 手动调 rail.scrollTop 而不是 scrollIntoView——后者可能连带滚动外层 .chat-scroll。
  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !activeKey) return;
    const dot = Array.from(rail.querySelectorAll<HTMLElement>("[data-dot-key]")).find(
      (d) => d.dataset.dotKey === activeKey,
    );
    if (!dot) return;
    const r = dot.getBoundingClientRect();
    const rr = rail.getBoundingClientRect();
    if (r.top < rr.top) rail.scrollTop -= rr.top - r.top;
    else if (r.bottom > rr.bottom) rail.scrollTop += r.bottom - rr.bottom;
  }, [activeKey]);

  const showPanel = () => {
    if (hideTimer.current) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setPanelOpen(true);
  };
  // 160ms 宽限：从圆点条移向面板的途中不闪断。
  const scheduleHide = () => {
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setPanelOpen(false);
    }, 160);
  };

  // ---- 面板行的完整文本 tooltip ------------------------------------------
  // 行内只有 20 字预览；悬停时在旁边弹一张卡片显示完整输入（可滚动）。
  // 用 fixed + portal 是因为面板自己 overflow-y: auto，放在里面会被裁掉。
  const cancelTipClose = () => {
    if (tipTimer.current) {
      window.clearTimeout(tipTimer.current);
      tipTimer.current = null;
    }
  };
  const scheduleTipClose = () => {
    cancelTipClose();
    tipTimer.current = window.setTimeout(() => {
      tipTimer.current = null;
      setTip(null);
    }, 120);
  };
  const openTip = (group: MsgGroup, el: HTMLElement) => {
    cancelTipClose();
    const rect = el.getBoundingClientRect();
    // 宽 440（窄窗口收缩）；优先放行右侧，右边不够就夹到视口内。
    const width = Math.min(440, Math.max(240, window.innerWidth - 24));
    const left = Math.min(rect.right + 12, window.innerWidth - width - 12);
    const top = Math.max(12, Math.min(rect.top, window.innerHeight - 140));
    setTip({ key: group.key, top, left, width, maxHeight: Math.max(120, window.innerHeight - top - 16) });
  };

  if (groups.length < USER_MESSAGE_NAV_MIN_ITEMS) return null;

  const zh = language === "zh";

  return (
    <>
    <nav
      ref={navRef}
      className="user-message-nav"
      aria-label={zh ? "用户消息导航" : "User message navigation"}
      onMouseEnter={showPanel}
      onMouseLeave={scheduleHide}
      // React 的 focus/blur 会冒泡：子圆点获焦即展开，焦点移出整个导航才收起。
      onFocus={showPanel}
      onBlur={(event) => {
        if (!navRef.current?.contains(event.relatedTarget as Node | null)) scheduleHide();
      }}
    >
      <div className="user-message-nav-scroll" ref={railRef}>
        {groups.map((group, index) => {
          const preview = userMessagePreview(group, language);
          return (
            <button
              key={group.key}
              type="button"
              data-dot-key={group.key}
              className={`user-message-nav-dot${group.key === activeKey ? " active" : ""}`}
              aria-label={zh ? `跳转到第 ${index + 1} 条用户消息：${preview}` : `Jump to user message ${index + 1}: ${preview}`}
              title={preview}
              onClick={() => onJump(group.key)}
            >
              <span aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {panelOpen && (
        <div className="user-message-nav-panel" onMouseEnter={showPanel} onMouseLeave={scheduleHide}>
          {groups.map((group) => {
            const preview = userMessagePreview(group, language);
            return (
              <div
                key={group.key}
                className="user-message-nav-row"
                onMouseEnter={(event) => openTip(group, event.currentTarget)}
                onMouseLeave={scheduleTipClose}
                onFocus={(event) => openTip(group, event.currentTarget)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) scheduleTipClose();
                }}
              >
                <button
                  type="button"
                  className={`user-message-nav-item${group.key === activeKey ? " active" : ""}`}
                  onClick={() => onJump(group.key)}
                >
                  <span className="user-message-nav-item-text">{preview}</span>
                  <span className="user-message-nav-item-dash" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </nav>
    {/* 行悬停详情：完整输入文本。portal 到 body，避开面板自己的 overflow。 */}
    {tip && (() => {
      const tipIndex = groups.findIndex((group) => group.key === tip.key);
      const group = tipIndex >= 0 ? groups[tipIndex] : null;
      if (!group) return null;
      const first = group.items[0];
      const images = first?.images?.length ?? 0;
      const files = first?.attachments?.length ?? 0;
      return createPortal(
        <div
          className="user-message-nav-tip"
          role="tooltip"
          style={{ top: tip.top, left: tip.left, width: tip.width, maxHeight: tip.maxHeight }}
          onMouseEnter={() => {
            cancelTipClose();
            showPanel();
          }}
          onMouseLeave={() => {
            scheduleTipClose();
            scheduleHide();
          }}
        >
          <div className="user-message-nav-tip-meta">
            <span>{zh ? `第 ${tipIndex + 1} 条` : `#${tipIndex + 1}`}</span>
            {first?.timestamp ? <span>{formatClock(first.timestamp)}</span> : null}
            {images ? <span>🖼 {images}</span> : null}
            {files ? <span>📎 {files}</span> : null}
          </div>
          <div className="user-message-nav-tip-text">{userMessageFullText(group, language)}</div>
        </div>,
        document.body,
      );
    })()}
    </>
  );
}

/**
 * Memoized on (group identity, streaming flag, and only the tool runs this
 * group references). Past groups are immutable in the store, so during
 * streaming only the live group re-renders — not the whole history.
 */
const MessageGroup = memo(MessageGroupInner, (prev, next) => {
  if (
    prev.group !== next.group ||
    prev.threadId !== next.threadId ||
    prev.locked !== next.locked ||
    !!prev.streaming !== !!next.streaming
    || prev.onPreviewImage !== next.onPreviewImage
    || prev.searchHitKeys !== next.searchHitKeys
    || prev.searchCurrentKey !== next.searchCurrentKey
    || prev.searchMarkQuery !== next.searchMarkQuery
  ) {
    return false;
  }
  for (const m of prev.group.items) {
    for (const id of referencedRunIds(m)) {
      if (prev.toolRuns[id] !== next.toolRuns[id]) return false;
    }
  }
  return true;
});

function MessageGroupInner({
  threadId,
  group,
  toolRuns,
  locked,
  streaming,
  onPreviewImage,
  searchHitKeys,
  searchCurrentKey,
  searchMarkQuery,
}: {
  threadId: string;
  group: MsgGroup;
  toolRuns: Record<string, ToolRun>;
  locked?: boolean;
  streaming?: boolean;
  onPreviewImage: (src: string) => void;
  /** Comma-joined message keys with ≥1 search occurrence; null = inactive. */
  searchHitKeys?: string | null;
  /** Message key of the currently displayed occurrence, if any. */
  searchCurrentKey?: string | null;
  /** Lowercased query for inline <mark> highlighting; null = off/no matches. */
  searchMarkQuery?: string | null;
}) {
  const hitSet = useMemo(() => (searchHitKeys ? new Set(searchHitKeys.split(",")) : null), [searchHitKeys]);
  // Class suffix for a message anchor: dimmed unless it matches, ringed when
  // it is the currently displayed occurrence.
  const searchClass = (key: string): string => {
    if (!hitSet) return "";
    let cls = hitSet.has(key) ? " search-hit" : "";
    if (searchCurrentKey === key) cls += " search-current";
    return cls;
  };
  // Inline <mark> highlighting for the custom-note branch (browser
  // find-in-page style; marks live in the DOM — see lib/search-mark).
  const firstItemText = group.items[0]?.text ?? "";
  const customMarkRef = useSearchMark(group.role === "custom" ? (searchMarkQuery ?? null) : null, firstItemText);
  const forkThread = useStore((s) => s.forkThread);
  const openPreview = useStore((s) => s.openPreview);
  const cwd = useStore((s) => s.threads[threadId]?.cwd || "");
  const language = useStore((s) => s.config?.language || "en");
  // 消息底部只带裸模型 id（会话文件里就存 id）——展示时用会话的模型列表映射成显示名。
  const threadModels = useStore((s) => s.threads[threadId]?.models);
  const userAvatar = useStore((s) => s.config?.userAvatar);
  const agentAvatar = useStore((s) => s.config?.agentAvatar);
  const [forking, setForking] = useState(false);
  const artifacts = useMemo(
    () => (group.role === "assistant" ? collectFileArtifacts(group.items, toolRuns, cwd) : []),
    [cwd, group.items, group.role, toolRuns],
  );
  const artifactCheckKey = useMemo(() => {
    const paths = artifacts.map((artifact) => artifact.path.toLowerCase()).join("|");
    const toolStates = group.items
      .flatMap((message) => (message.blocks || []).filter((block) => block.type === "toolCall"))
      .map((block) => {
        const run = toolRuns[block.id];
        return `${block.id}:${run?.running ? "running" : run?.completed ? "done" : "pending"}:${run?.isError ? "error" : "ok"}`;
      })
      .join("|");
    return `${paths}::${toolStates}`;
  }, [artifacts, group.items, toolRuns]);
  const [artifactExists, setArtifactExists] = useState<Record<string, boolean>>({});

  // 文件产物默认折叠（与工具卡同一交互）：文件多时不挤占对话正文。
  // 展开状态存模块级 Map——HMR 重挂载后按用户上次操作恢复。
  const artifactExpandKey = `${group.key}:artifacts`;
  const [artifactsOpen, setArtifactsOpen] = useState(() => getExpandState(artifactExpandKey) ?? false);

  useEffect(() => {
    let cancelled = false;
    if (!artifacts.length) {
      setArtifactExists({});
      return () => {
        cancelled = true;
      };
    }
    void Promise.all(
      artifacts.map(async (artifact) => {
        const key = artifact.path.toLowerCase();
        try {
          const exists = await window.pi.app.fileExists(artifact.path);
          return [key, !!exists] as const;
        } catch {
          // Keep the historical artifact visible when an existence probe is
          // unavailable; the click handler will perform the same safe check.
          return [key, true] as const;
        }
      }),
    ).then((results) => {
      if (!cancelled) setArtifactExists(Object.fromEntries(results));
    });
    return () => {
      cancelled = true;
    };
  }, [artifactCheckKey]);

  const visibleArtifacts = artifacts.filter((artifact) => artifactExists[artifact.path.toLowerCase()] !== false);

  // Native pi fork: branch before the selected user message; its text is prefilled in the editor.
  const runUserFork = async (entryId?: string) => {
    if (locked || forking || !entryId) return;
    setForking(true);
    try {
      await forkThread(threadId, entryId);
    } finally {
      setForking(false);
    }
  };

  // Extension command output (/mem0-status, …): a quiet centered note.
  if (group.role === "custom") {
    const m = group.items[0];
    return (
      <div className={`msg custom${searchClass(m.key)}`} data-message-key={m.key}>
        <div className="msg-body">
          <Markdown text={m.text || ""} containerRef={customMarkRef} cwd={cwd} />
        </div>
      </div>
    );
  }

  if (group.role === "user") {
    const m = group.items[0];
    const parsedHtml = m.text ? parseHtmlReferenceText(m.text) : { text: "", references: [] };
    const skillBlock = parsedHtml.text ? parseSkillBlock(parsedHtml.text) : null;
    const openAttachment = async (attachment: NonNullable<ViewMessage["attachments"]>[number]) => {
      if (!attachment.path) return;
      try {
        const exists = await window.pi.app.fileExists(attachment.path);
        if (!exists) return;
      } catch {
        // Let the preview panel report the read error if the existence probe
        // is unavailable in the current environment.
      }
      await openPreview(attachment.path, cwd);
    };
    return (
      <div className={`msg user${searchClass(m.key)}`} data-user-message-key={group.key} data-message-key={m.key}>
        <div className="msg-user-stack">
          <div className="msg-body">
            {m.sendKind && (
              <div className={`msg-kind ${m.sendKind}`}>
                {m.sendKind === "steer" ? (language === "zh" ? "立即插入" : "steering") : language === "zh" ? "待处理后续" : "follow-up"}
              </div>
            )}
            {skillBlock ? (
              <>
                <SkillInvocation name={skillBlock.name} language={language} />
                {skillBlock.userMessage && (
                  <MarkedDiv className="msg-user-text msg-user-skill-request" query={searchMarkQuery}>
                    {skillBlock.userMessage}
                  </MarkedDiv>
                )}
              </>
            ) : (
              parsedHtml.text && (
                <MarkedDiv className="msg-user-text" query={searchMarkQuery}>
                  {parsedHtml.text}
                </MarkedDiv>
              )
            )}
            {parsedHtml.references.length > 0 && (
              <div className="msg-html-references" aria-label={language === "zh" ? "HTML 元素引用" : "HTML element references"}>
                {parsedHtml.references.map((reference) => (
                  <HtmlReferenceCard key={reference.id} reference={reference} language={language} />
                ))}
              </div>
            )}
            {m.images && m.images.length > 0 && (
              <div className="msg-user-imgs">
                {m.images.map((im, i) => (
                  <button key={i} className="msg-user-img-button" onClick={() => onPreviewImage(im.dataUrl)} title="图片预览">
                    <img className="msg-user-img" src={im.dataUrl} alt={language === "zh" ? "附件" : "attachment"} />
                  </button>
                ))}
              </div>
            )}
            {m.attachments && m.attachments.length > 0 && (
              <div className="msg-user-files" aria-label={language === "zh" ? "文件附件与引用" : "File attachments and quotes"}>
                {m.attachments.map((attachment, index) =>
                  attachment.kind === "audio" ? (
                    <UserAudio key={`audio-${index}`} name={attachment.name} path={attachment.path} language={language} />
                  ) : attachment.kind === "video" && attachment.path ? (
                    // 视频附件：给内联播放器（否则只是一张文件名卡片，得点开才知道是视频）。
                    // 走 chatatt:// 协议取字节——路径在 %TEMP%/mpi-clipboard，渲染层不直读文件。
                    <UserVideo key={`video-${index}`} name={attachment.name} path={attachment.path} language={language} />
                  ) : attachment.kind === "quote" ? (
                    // Conversation quote (right-click → 引用): a non-clickable
                    // chip; the model-facing envelope carries its location.
                    <div key={`quote-${index}`} className="msg-user-quote" title={attachment.note || attachment.name}>
                      <span className="msg-user-quote-icon" aria-hidden="true">❝</span>
                      <span className="msg-user-quote-text">
                        {language === "zh" ? "引用：" : "quote: "}
                        {attachment.note || "…"}
                      </span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="msg-user-file"
                      key={`${attachment.name}-${index}`}
                      disabled={!attachment.path}
                      title={attachment.path ? language === "zh" ? "在 MPI 中查看附件（右键：在资源管理器中显示）" : "View attachment in MPI (right-click to show in File Explorer)" : `attachment.label || attachment.name}`}
                      aria-label={attachment.path ? `${language === "zh" ? "查看附件" : "View attachment"}: ${attachment.label || attachment.name}` : attachment.label || attachment.name}
                      onClick={() => void openAttachment(attachment)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        void window.pi.app.showAttachmentContextMenu({
                          path: attachment.path,
                          name: attachment.name,
                          label: attachment.label || attachment.name,
                        });
                      }}
                    >
                      <span className="msg-user-file-icon" aria-hidden="true">
                        <FileTypeIcon cat={fileCategory(attachment.label || attachment.name)} size={16} />
                      </span>
                      <span className="msg-user-file-copy">
                        <span className="msg-user-file-name">{attachment.label || attachment.name}</span>
                        <span className={`msg-user-file-meta${attachment.error ? " error" : ""}`}>
                          {attachment.error
                            ? language === "zh" ? "附件读取失败" : "Attachment unavailable"
                            : language === "zh" ? "文件附件" : "File attachment"}
                        </span>
                      </span>
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
          <div className="msg-user-actions">
            <button
              disabled={!m.text}
              title="复制这条用户消息"
              onClick={() => m.text && navigator.clipboard?.writeText(m.text)}
            >
              <Copy size={11} /> 复制
            </button>
            <button
              disabled={locked || forking || !m.branchEntryId}
              title={m.branchEntryId
                ? language === "zh"
                  ? "从这条提问创建新分支（原提示词会填入输入框，可修改后发送）"
                  : "Fork a new session from this prompt (its text is prefilled in the editor)"
                : language === "zh" ? "连接并保存会话后可创建分支" : "Fork is available after the session connects and saves"}
              onClick={() => void runUserFork(m.branchEntryId)}
            >
              <Branch size={11} /> {forking ? (language === "zh" ? "创建中…" : "Forking…") : language === "zh" ? "分支" : "Fork"}
            </button>
          </div>
        </div>
        <div className="msg-avatar" aria-label="用户">
          {userAvatar ? (
            <img className="msg-avatar-img" src={userAvatar} alt="" />
          ) : (
            <img className="msg-avatar-img" src={nobitaAvatarUrl} alt="" />
          )}
        </div>
      </div>
    );
  }

  // Assistant round: ONE avatar shared by every assistant message in the group.
  const last = group.items[group.items.length - 1];
  // agent 递交的附件（mpi_attach_file）：卡片从**工具回执**的机器元数据解出来——
  // 桌面渲染的是事件流/历史条目，没有快照那条路，不解析就一张卡也没有（2026-11-04 反馈）。
  // 流式中也能出：tool_execution_end 一到，toolRuns 里就有 resultText 了。
  const attachRuns = group.items
    .flatMap((message) => message.blocks || [])
    .filter((block): block is Extract<ContentBlock, { type: "toolCall" }> => block.type === "toolCall")
    .map((block) => toolRuns[block.id])
    .filter((run): run is ToolRun => !!run && run.name === "mpi_attach_file");
  const openArtifact = async (artifact: (typeof artifacts)[number]) => {
    try {
      const exists = await window.pi.app.fileExists(artifact.path);
      if (!exists) {
        setArtifactExists((current) => ({ ...current, [artifact.path.toLowerCase()]: false }));
        return;
      }
    } catch {
      // Fall through to the normal preview path if the probe is unavailable.
    }
    openPreview(artifact.path, cwd);
  };
  return (
    <div className="msg assistant">
      <div className="msg-avatar" aria-label={language === "zh" ? "MPI 智能体" : "MPI Agent"}>
        <img className="msg-avatar-img" src={agentAvatar || doraemonAvatarUrl} alt="" />
      </div>
      <div className="msg-body">
        {renderAssistantBlocks(
          group.items,
          toolRuns,
          language,
          threadId,
          searchClass,
          searchMarkQuery ?? null,
          // When this group carries the in-progress message it is always the
          // last item — its text changes every stream tick, so skip inline
          // marks for it (message-level ring/flash still applies).
          streaming ? group.items[group.items.length - 1]?.key ?? null : null,
        )}
        {/* 「还没有任何块」的等待提示已上交给 Chat 的 ThinkingPlaceholder（带秒数），
            这里不再重复输出一句静态「思考中」。 */}
        <AgentToolAttachCards runs={attachRuns} language={language} cwd={cwd} />
        {streaming && <span className="streaming-dot" />}
        {last.errorMessage && <div style={{ color: "#c0392b", marginTop: 6 }}>{last.errorMessage}</div>}
        {visibleArtifacts.length > 0 && (
          <section className={`msg-artifacts${artifactsOpen ? " open" : ""}`} aria-label={language === "zh" ? "文件产物" : "File outputs"}>
            <button
              type="button"
              className="msg-artifacts-head"
              aria-expanded={artifactsOpen}
              title={language === "zh" ? (artifactsOpen ? "收起文件列表" : "展开文件列表") : artifactsOpen ? "Collapse file list" : "Expand file list"}
              onClick={() => {
                const next = !artifactsOpen;
                setArtifactsOpen(next);
                setExpandState(artifactExpandKey, next);
              }}
            >
              <Files size={13} />
              <span>{language === "zh" ? "文件产物" : "File outputs"}</span>
              <span className="msg-artifacts-count">{visibleArtifacts.length}</span>
              <ChevronRight size={12} className={`msg-artifacts-chevron${artifactsOpen ? " up" : ""}`} />
            </button>
            {artifactsOpen && (
            <div className="msg-artifacts-list">
              {visibleArtifacts.map((artifact) => (
                <button
                  key={artifact.path.toLowerCase()}
                  className="msg-artifact"
                  title={`${language === "zh" ? "在 MPI 中查看" : "View in MPI"} · ${artifact.path}`}
                  onClick={() => void openArtifact(artifact)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void window.pi.app.showFileContextMenu(artifact.path);
                  }}
                >
                  <span className="msg-artifact-icon" aria-hidden="true">
                    {artifact.ext ? artifact.ext.slice(1, 5).toUpperCase() : <Files size={14} />}
                  </span>
                  <span className="msg-artifact-copy">
                    <span className="msg-artifact-name">{artifact.name}</span>
                    <span className="msg-artifact-path">{artifact.displayPath}</span>
                  </span>
                  <span className={`msg-artifact-action ${artifact.action}`}>
                    {language === "zh"
                      ? artifact.action === "created"
                        ? "已生成"
                        : "已更新"
                      : artifact.action === "created"
                        ? "Created"
                        : "Updated"}
                  </span>
                  <PanelRight size={14} className="msg-artifact-open" />
                </button>
              ))}
            </div>
            )}
          </section>
        )}
        {!streaming && (
          <div className="msg-footer">
            {last.model && <span>{modelLabel(last.model, threadModels)}</span>}
            {last.timestamp && <span>{formatClock(last.timestamp)}</span>}
            <span className="msg-actions">
              {speechTextOfGroup(group) && (
                <TtsButton messageId={last.key} text={speechTextOfGroup(group)} />
              )}
              <button title={language === "zh" ? "复制" : "Copy"} onClick={() => navigator.clipboard?.writeText(plainOfGroup(group))}>
                <Copy size={12} />
              </button>
            </span>
          </div>
        )}
        {!streaming && last.branchEntryId && <MessageFeedback entryId={last.branchEntryId} />}
      </div>
    </div>
  );
}

/** Prefill 等待占位行：agent 在跑但 assistant 消息还没开始（本地模型 prefill
 * 可达数十秒）。**计时器自包含**：只重渲染这一行，不让 Chat 根节点每秒
 * 带着整个消息列表重建（长会话下这是实打实的秒级开销）。
 *
 * 计时起点来自线程的回合时间戳（props.startedAt），**不是本组件的挂载时刻**：
 * 切会话 / 列表虚拟化 / key 变化都会重挂载，用挂载时刻会把秒数清零。
 */
const ThinkingPlaceholder = memo(function ThinkingPlaceholder({ language, startedAt }: { language: "en" | "zh"; startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now());
  // 兜底起点：没有回合时间戳时（旧会话/异常路径）退化成挂载时刻。
  const mountedAtRef = useRef(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const elapsedSec = thinkingElapsedSeconds(startedAt, now, mountedAtRef.current);
  return (
    <div className="msg thinking-placeholder">
      <div className="msg-avatar" aria-label={language === "zh" ? "MPI 智能体" : "MPI Agent"}>
        <img className="msg-avatar-img" src={doraemonAvatarUrl} alt="" />
      </div>
      <div className="msg-body thinking-placeholder-body">
        <span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span>
        <span className="muted">{language === "zh" ? `思考中 · ${formatElapsed(elapsedSec)}` : `Thinking… ${formatElapsed(elapsedSec)}`}</span>
      </div>
    </div>
  );
});

function plainOfGroup(g: MsgGroup): string {
  return g.items
    .map((m) =>
      (m.blocks || [])
        .map((b) => (b.type === "text" ? b.text : b.type === "thinking" ? b.thinking : ""))
        .filter(Boolean)
        .join("\n\n")
    )
    .filter(Boolean)
    .join("\n\n");
}

/** Text blocks only — thinking is never read aloud. */
function speechTextOfGroup(g: MsgGroup): string {
  return g.items
    .map((m) => (m.blocks || []).map((b) => (b.type === "text" ? b.text : "")).filter(Boolean).join("\n\n"))
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Speaker button for an assistant group. Subscribes to the TTS state itself so
 * only this tiny component re-renders when playback starts/stops — never the
 * whole message (markdown re-rendering would be wasteful).
 */
function TtsButton({ messageId, text }: { messageId: string; text: string }) {
  const speaking = useSyncExternalStore(subscribeTts, () =>
    getTtsState().status === "speaking" && getTtsState().messageId === messageId ? "on" : "off",
  );
  const language = useStore((s) => s.config?.language || "en");
  const zh = language === "zh";

  const onClick = () => {
    if (speaking === "on") {
      stopTts();
      return;
    }
    const st = useStore.getState();
    const voiceCfg = st.config?.voice;
    void speakMessage(messageId, text, {
      voiceUri: voiceCfg?.ttsVoiceUri,
      rate: voiceCfg?.ttsRate,
      lang: zh ? "zh" : "en",
      backend: voiceCfg?.ttsBackend === "edge" ? "edge" : "system",
      edgeVoice: voiceCfg?.ttsEdgeVoice,
    }).then((res) => {
      if (res.fallback) {
        const d = res.detail ? (zh ? `（${res.detail}）` : ` (${res.detail})`) : "";
        st.pushToast("warning", zh ? `Edge 在线语音不可用，已回退系统语音${d}` : `Edge online voice unavailable — fell back to the system voice${d}`);
      }
      if (!res.ok && res.error === "unsupported") {
        st.pushToast("error", zh ? "当前系统不支持语音合成（未找到可用的 TTS 引擎）" : "Speech synthesis is not supported on this system (no TTS engine found)");
      } else if (!res.ok && res.error === "no-voice") {
        st.pushToast("error", zh ? "朗读失败：系统没有可用的语音，请安装 TTS 引擎或更换声音" : "Could not read aloud: no usable voice on this system — install a TTS engine or pick another voice");
      }
    });
  };

  return (
    <button
      className={`tts-btn${speaking === "on" ? " tts-speaking" : ""}`}
      title={speaking === "on" ? (zh ? "停止朗读" : "Stop reading") : zh ? "朗读这条回复" : "Read this reply aloud"}
      aria-label={speaking === "on" ? (zh ? "停止朗读" : "Stop reading") : zh ? "朗读这条回复" : "Read this reply aloud"}
      onClick={onClick}
    >
      {speaking === "on" ? <Stop size={12} /> : <Volume size={12} />}
      <span className="tts-label">{speaking === "on" ? (zh ? "停止" : "Stop") : zh ? "朗读" : "Read"}</span>
    </button>
  );
}

/**
 * 👍/👎 feedback for a finalized assistant reply (+ optional note). Keyed by
 * the stable pi session entry id (ULID) so ratings survive restarts; stored
 * as a sidecar in main and NEVER enters the model context. Re-clicking the
 * active rating retracts it (dsh parity); switching sides keeps the note.
 */
function MessageFeedback({ entryId }: { entryId: string }) {
  const fb = useStore((s) => s.feedback[entryId]);
  const rateMessage = useStore((s) => s.rateMessage);
  const language = useStore((s) => s.config?.language || "en");
  const zh = language === "zh";
  const [editing, setEditing] = useState(false);
  const [noteText, setNoteText] = useState("");

  const openEditor = () => {
    setNoteText(fb?.note ?? "");
    setEditing(true);
  };
  const saveNote = () => {
    // A note without a rating is dropped — the pencil only exists once rated.
    if (fb) void rateMessage(entryId, fb.rating, noteText);
    setEditing(false);
  };

  return (
    <div className={`msg-feedback${fb?.note || editing ? " has-note" : ""}${editing ? " editing" : ""}`}>
      <span className="msg-feedback-actions">
        <button
          className={fb?.rating === 1 ? "on" : ""}
          title={
            fb?.rating === 1
              ? zh ? "取消「有帮助」" : "Retract helpful rating"
              : zh ? "标记为有帮助" : "Mark as helpful"
          }
          onClick={() => void rateMessage(entryId, fb?.rating === 1 ? null : 1)}
        >
          <ThumbUp size={12} />
        </button>
        <button
          className={fb?.rating === -1 ? "on" : ""}
          title={
            fb?.rating === -1
              ? zh ? "取消「没帮助」" : "Retract not-helpful rating"
              : zh ? "标记为没帮助" : "Mark as not helpful"
          }
          onClick={() => void rateMessage(entryId, fb?.rating === -1 ? null : -1)}
        >
          <ThumbDown size={12} />
        </button>
        {fb && (
          <button
            title={editing ? (zh ? "取消备注" : "Cancel note") : zh ? "添加/修改备注" : "Add / edit note"}
            onClick={() => (editing ? setEditing(false) : openEditor())}
          >
            <Edit size={12} />
          </button>
        )}
      </span>
      {fb?.note && !editing && (
        <div className="msg-feedback-note" title={zh ? "点击修改备注" : "Click to edit the note"} onClick={openEditor}>
          {fb.note}
        </div>
      )}
      {editing && fb && (
        <div className="msg-feedback-editor">
          <input
            autoFocus
            value={noteText}
            maxLength={500}
            placeholder={zh ? "备注（可选，Enter 保存，Esc 取消）" : "Note (optional — Enter saves, Esc cancels)"}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={(e) => {
              // IME composition owns the keys (Chinese/Japanese input).
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                saveNote();
              } else if (e.key === "Escape") {
                setEditing(false);
              }
            }}
          />
          <button onClick={saveNote}>{zh ? "保存" : "Save"}</button>
          <button className="fb-cancel" onClick={() => setEditing(false)}>{zh ? "取消" : "Cancel"}</button>
        </div>
      )}
    </div>
  );
}

// Each assistant message is wrapped in a keyed .msg-item so in-conversation
// search can anchor, dim and flash individual messages inside one turn.
function renderAssistantBlocks(
  items: ViewMessage[],
  toolRuns: Record<string, ToolRun>,
  language: "en" | "zh",
  threadId: string,
  searchClass?: (key: string) => string,
  searchMarkQuery?: string | null,
  streamingKey?: string | null,
): ReactNode[] {
  const toolCount = items
    .flatMap((message) => message.blocks || [])
    .filter((block) => block.type === "toolCall")
    .length;
  let activityShown = false;
  return items.map((message) => {
    const blockNodes: ReactNode[] = [];
    (message.blocks || []).forEach((block, index) => {
      const key = `${message.key}:${index}`;
      if (block.type === "toolCall" && !activityShown) {
        activityShown = true;
        blockNodes.push(
          <div className="tool-activity-summary" key={`${key}:activity`}>
            <span className="tool-activity-label">{language === "zh" ? "工具活动" : "Tool activity"}</span>
            <span className="tool-activity-count">{toolCount} {language === "zh" ? "次调用" : toolCount === 1 ? "call" : "calls"}</span>
          </div>,
        );
      }
      const isStreaming = message.key === streamingKey;
      const blockQuery = isStreaming ? null : (searchMarkQuery ?? null);
      blockNodes.push(
        <BlockView
          key={key}
          block={block}
          toolRuns={toolRuns}
          language={language}
          searchQuery={blockQuery}
          threadId={threadId}
          messageKey={message.key}
          streaming={isStreaming}
          expandKey={key}
        />,
      );
    });
    if (blockNodes.length === 0) return null;
    return (
      <div className={`msg-item${searchClass ? searchClass(message.key) : ""}`} data-message-key={message.key} key={message.key}>
        {blockNodes}
      </div>
    );
  });
}

/** 降级提示文案：按解析失败的具体原因说清是模型哪里写坏了（不是 MPI 没渲染）。 */
function choiceFenceWarnText(reason: ChoiceFailure | undefined, language: "en" | "zh"): string {
  if (language === "zh") {
    return reason === "shape"
      ? "这个 choices 块格式不合法，已按普通代码块显示（原因：JSON 能解析但结构不符——每题需要 2–6 个选项的 options）。原文已写入诊断日志。"
      : reason === "syntax"
        ? "这个 choices 块格式不合法，已按普通代码块显示（原因：JSON 语法错误或不完整——常见于字符串里有未转义的英文双引号，或结尾少括号）。原文已写入诊断日志。"
        : "这个 choices 块没有渲染成面板，已按普通代码块显示（原因：JSON 不合法或围栏写坏，例如闭合 ``` 没有独占一行）。原文已写入诊断日志。";
  }
  return reason === "shape"
    ? "This choices block is malformed and is shown as a plain code block (cause: the JSON parses but the shape is wrong — each question needs an options array with 2–6 entries). The raw text was written to the diagnostic log."
    : reason === "syntax"
      ? "This choices block is malformed and is shown as a plain code block (cause: invalid or incomplete JSON — usually an unescaped double quote inside a string, or missing closing brackets). The raw text was written to the diagnostic log."
      : "This choices block was not rendered as a panel and is shown as a plain code block (cause: invalid JSON or a broken fence, e.g. a closing ``` that is not on its own line). The raw text was written to the diagnostic log.";
}

/**
 * agent 递交的附件（`mpi_attach_file`）→ 对话框里的卡片（桌面端）。
 *
 * 为什么单独一个组件：手机端靠**快照**生成卡片（主机把块挂在 assistant 回合上），
 * 而桌面渲染的是事件流/历史条目，一直没接这条线——用户看到的就是「发完了」+ 一行
 * 原始 JSON，对话框里一张卡也没有（2026-11-04 桌面反馈）。
 *
 * 三类的呈现与用户自己发的保持一致：视频/音频做内联播放（字节按块名走 chatatt:// 拉），
 * 其它渲染成文件卡片，点开预览窗口（用工具参数里的原路径；对象库里的副本没扩展名）。
 */
function AgentToolAttachCards({
  runs,
  language,
  cwd,
}: {
  runs: ToolRun[];
  language: "en" | "zh";
  cwd?: string;
}) {
  const openPreview = useStore((s) => s.openPreview);
  if (!runs.length) return null;
  const cards = runs.flatMap((run) => {
    const meta = parseAttachMetaLine(run.resultText || "");
    if (!meta) return [];
    const args = parseToolArgs(run, undefined) as Record<string, unknown> | null;
    const rawPath = typeof args?.path === "string" ? args.path : undefined;
    return [{ ...meta, path: resolveAttachOpenPath(rawPath, cwd) }];
  });
  if (!cards.length) return null;
  return (
    <div className="msg-user-files msg-agent-files" aria-label={language === "zh" ? "本条回复附带的文件" : "Files attached to this reply"}>
      {cards.map((card, index) => {
        const category = fileCategory(card.label || card.name);
        // 图片：直接内联显示（与用户自己发的图一致）。字节走 chatatt:// 按名字取对象，
        // 不需要本地路径——agent 递的是对象库里的副本。
        if (category === "image") {
          return (
            <button
              type="button"
              key={`attach-image-${index}`}
              className="msg-user-img-button"
              title={card.path || card.label}
              onClick={() => {
                if (card.path) void openPreview(card.path, cwd);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void window.pi.app.showAttachmentContextMenu({ path: card.path, name: card.name, label: card.label });
              }}
            >
              <img className="msg-user-img" src={chatAttachmentUrl(card.name)} alt={card.label} />
            </button>
          );
        }
        if (category === "video") {
          return <UserVideo key={`attach-video-${index}`} name={card.name} path={card.path} language={language} />;
        }
        if (category === "audio") {
          return <UserAudio key={`attach-audio-${index}`} name={card.name} path={card.path} language={language} />;
        }
        const sizeText = card.size ? attachmentSizeText(card.size) : "";
        return (
          <button
            type="button"
            key={`attach-file-${index}`}
            className="msg-user-file"
            disabled={!card.path}
            title={card.path || card.label}
            aria-label={`${language === "zh" ? "查看附件" : "View attachment"}: ${card.label}`}
            onClick={() => {
              if (card.path) void openPreview(card.path, cwd);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void window.pi.app.showAttachmentContextMenu({
                path: card.path,
                name: card.name,
                label: card.label,
              });
            }}
          >
            <span className="msg-user-file-icon" aria-hidden="true">
              <FileTypeIcon cat={category} size={16} />
            </span>
            <span className="msg-user-file-copy">
              <span className="msg-user-file-name">{card.label}</span>
              <span className="msg-user-file-meta">
                {sizeText || (language === "zh" ? "已发到本会话，可点开" : "Sent to this conversation")}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 工具参数里的路径 → 本机可打开的绝对路径。
 *
 * 模型给的可能是不带盘符的相对路径、Git Bash 的 `/e/a/b`、带引号的路径。对象库里
 * 的副本名是 64 位哈希（没扩展名），预览识别不了类型；原文件就在本机，用原路径更直观。
 */
function resolveAttachOpenPath(raw: string | undefined, cwd?: string): string | undefined {
  const value = String(raw || "").trim().replace(/^["']+|["']+$/g, "");
  if (!value) return undefined;
  const msys = value.match(/^\/([a-zA-Z])\/(.+)$/);
  if (msys) return `${msys[1].toUpperCase()}:/${msys[2]}`;
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/")) return value;
  if (!cwd) return undefined;
  const sep = cwd.includes("\\") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${sep}${value.replace(/^\.\//, "")}`;
}

/** 面板下方提示：题目/选项超限被截断了多少。 */
function clampedChoiceNote(clamped: ChoiceClampInfo, language: "en" | "zh"): string {
  const parts: string[] = [];
  if (clamped.questions > 0) parts.push(language === "zh" ? `${clamped.questions} 题` : `${clamped.questions} question(s)`);
  if (clamped.options > 0) parts.push(language === "zh" ? `${clamped.options} 个选项` : `${clamped.options} option(s)`);
  return language === "zh"
    ? `此面板已截断显示：${parts.join(" 与 ")}超出上限（最多 6 题、每题最多 6 个选项）。`
    : `This panel is truncated: ${parts.join(" and ")} over the limit (max 6 questions, 6 options each).`;
}

/**
 * agent 主动递交的附件卡片（mpi_attach_file 写进正文的引用信封）。
 *
 * 样式直接复用用户气泡那套 msg-user-file：两端看到的东西长得一样，用户不需要
 * 区分「我发上去的」与「agent 递过来的」。点开走独立预览窗口（路径是对象库里的
 * 绝对路径，不依赖会话 cwd）。
 */
function AgentFileCards({ attachments, language }: { attachments: NonNullable<ViewMessage["attachments"]>; language: "en" | "zh" }) {
  return (
    <div className="msg-user-files msg-agent-files" aria-label={language === "zh" ? "本条回复附带的文件" : "Files attached to this reply"}>
      {attachments.map((attachment, index) => (
        <button
          type="button"
          key={`${attachment.name}-${index}`}
          className="msg-user-file"
          disabled={!attachment.path}
          title={attachment.path || attachment.name}
          onClick={() => {
            if (!attachment.path) return;
            void window.pi.app.openPreviewWindow(attachment.path).catch(() => {});
          }}
        >
          <span className="msg-user-file-icon" aria-hidden="true">
            <FileTypeIcon cat={fileCategory(attachment.label || attachment.name)} size={16} />
          </span>
          <span className="msg-user-file-copy">
            <span className="msg-user-file-name">{attachment.label || attachment.name}</span>
            <span className="msg-user-file-meta">
              {attachment.note || (language === "zh" ? "已发到本会话，可点开" : "Sent to this conversation")}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

function BlockView({
  block,
  toolRuns,
  language,
  searchQuery,
  threadId,
  messageKey,
  streaming,
  expandKey,
}: {
  block: ContentBlock;
  toolRuns: Record<string, ToolRun>;
  language: "en" | "zh";
  /** Lowercased in-conversation search query to highlight inline; null = off. */
  searchQuery?: string | null;
  threadId: string;
  /** Key of the assistant ViewMessage carrying this block (choice-panel state). */
  messageKey: string;
  /** True while this message is still streaming — choice fences stay inert code blocks. */
  streaming: boolean;
  /** Stable "messageKey:index" key for cross-remount expand-state persistence. */
  expandKey?: string;
}) {
  // 会话 cwd：正文里的相对路径/图片、行内代码路径都按它拼绝对路径。
  const cwd = useStore((s) => s.threads[threadId]?.cwd || "");
  // 这条消息是被自动重试（choices 格式修正）代替的那条：它自己的「未渲染成面板」
  // 提示要收起来——重试成功后会出面板，两条提示同时出现等于告诉用户「还没修好」。
  const choiceRetryFromKey = useStore((s) => (s.activeThreadId ? s.threads[s.activeThreadId]?.choiceRetryFromKey : undefined));
  // agent 递交的附件以引用信封的形式写在正文里：渲染前先剥成卡片，否则用户会看到
  // 一整行原始 XML（流式中途只写了一半的标签也会被裁掉）。
  const agentMedia = useMemo(() => (block.type === "text" ? parseAgentMediaRefs(block.text) : null), [block]);
  // Marks are injected into the rendered .md DOM (see lib/search-mark); the
  // content key re-applies them once a streaming block finalizes.
  const blockText = block.type === "text" ? (agentMedia?.text ?? block.text) : "";
  const markRef = useSearchMark(block.type === "text" ? (searchQuery ?? null) : null, blockText);
  // 流式中的 choices 围栏：不要逐字渲染 JSON（重试轮整条回复就是围栏，视觉上是一大段
  // 代码）。只留围栏前的一小段正文 + 一行提示，等 finalized 后再变成可点面板。
  const streamingChoiceAt =
    block.type === "text" && streaming ? blockText.search(/`{3,}s*choices/i) : -1;
  // Inline multi-question choice blocks: split out ```choices fences once the
  // message has finalized (while streaming they render as inert code blocks).
  // Unconditional hook — guarded inside so non-text blocks cost one regex test.
  // 解析结果 + 附带统计（空块丢弃数）一起算，供渲染与诊断共用。
  const choiceRender = useMemo(() => {
    if (block.type !== "text" || streaming) return null;
    const stats: ChoiceSplitStats = {};
    const segments = splitChoiceSegments(blockText, stats);
    return { segments, emptyChoices: stats.emptyChoices ?? 0 };
  }, [block.type, blockText, streaming]);
  const choiceSegments = choiceRender?.segments ?? null;
  // 解析结果入诊断日志（去重；单块级只记异常，另记一条整消息汇总）。
  // 必须在下面的条件 return 之前——hooks 顺序不能变。
  useEffect(() => {
    if (!choiceRender) return;
    const segments = choiceRender.segments;
    const panels = segments.filter((s) => s.kind === "choice").length;
    const codes = segments.filter((s) => s.kind === "code").length;
    const dropped = segments.reduce((n, s) => n + (s.kind === "choice" ? (s.dropped ?? 0) : 0), 0);
    logChoiceFenceRender({
      threadId,
      messageKey,
      blocks: panels + codes + choiceRender.emptyChoices,
      panels,
      codes,
      dropped,
      empty: choiceRender.emptyChoices,
    });
    segments.forEach((seg, index) => {
      if (seg.kind === "code") {
        logChoiceFenceFailure({ threadId, messageKey, index, reason: seg.reason, raw: seg.raw ?? seg.text });
      } else if (seg.kind === "choice") {
        // 修复链救回 / info string 写歪但已升级 / 内容重复被折叠：各自记一行。
        if (seg.repaired) logChoiceFenceRepaired({ threadId, messageKey, index, raw: seg.raw ?? "" });
        if (seg.info) logChoiceFenceInfoString({ threadId, messageKey, index, info: seg.info, raw: seg.raw ?? "" });
        if (seg.dropped) logChoiceFenceDuplicate({ threadId, messageKey, index, dropped: seg.dropped, raw: seg.raw ?? "" });
      }
    });
  }, [choiceRender, threadId, messageKey]);
  if (block.type === "text") {
    const segments = choiceSegments;
    if (streamingChoiceAt >= 0) {
      const before = blockText.slice(0, streamingChoiceAt);
      return (
        <div ref={markRef}>
          {before.trim() ? <Markdown text={before} noCache cwd={cwd} /> : null}
          <div className="choice-streaming-note">{language === "zh" ? "正在生成选项…" : "Building options…"}</div>
        </div>
      );
    }
    const fileCards =
      agentMedia && agentMedia.attachments.length > 0 ? <AgentFileCards attachments={agentMedia.attachments} language={language} /> : null;
    if (!segments || (segments.length === 1 && segments[0].kind === "md")) {
      // 流式中的文本每个 tick 都在变：noCache，避免中间态污染 markdown 解析缓存
      return (
        <>
          <Markdown text={blockText} containerRef={markRef} noCache={streaming} cwd={cwd} />
          {fileCards}
        </>
      );
    }
    // Multiple rendered units: the mark ref wraps them all so search
    // highlighting still covers every segment.
    return (
      <div ref={markRef}>
        {segments.map((seg, index) =>
          seg.kind === "choice" ? (
            <div key={`c${index}`}>
              <ChoicePanel data={seg.data} threadId={threadId} messageKey={messageKey} panelIndex={index} />
              {seg.data.clamped ? <div className="choice-fence-warn">{clampedChoiceNote(seg.data.clamped, language)}</div> : null}
            </div>
          ) : seg.kind === "code" ? (
            // choices 围栏解析失败（JSON 非法 / 围栏写坏 / 结构不符）→ 按普通代码块
            // 显示，并按具体原因给一行提示（原文已入诊断日志）。
            <div key={`m${index}`}>
              <Markdown text={seg.text} cwd={cwd} />
              {choiceRetryFromKey === messageKey ? null : (
                <div className="choice-fence-warn">{choiceFenceWarnText(seg.reason, language)}</div>
              )}
            </div>
          ) : (
            <Markdown key={`m${index}`} text={seg.text} cwd={cwd} />
          ),
        )}
        {fileCards}
      </div>
    );
  }
  if (block.type === "thinking") return <Thinking text={block.thinking} language={language} expandKey={expandKey} noCache={streaming} cwd={cwd} />;
  const run = toolRuns[block.id] || (block.contentIndex === undefined ? undefined : Object.values(toolRuns).find((candidate) => candidate.contentIndex === block.contentIndex));
  const name = effectiveToolName(block.name, run);
  // Plan-choice calls render as a compact option card instead of raw JSON.
  if (name === "mpi_ask_choice") return <ChoiceToolCard id={block.id} blockArgs={block.arguments} run={run} language={language} />;
  return <ToolCard id={block.id} name={name} blockArgs={block.arguments} run={run} language={language} expandKey={expandKey} threadId={threadId} messageKey={messageKey} />;
}

const SkillInvocation = memo(function SkillInvocation({ name, language }: { name: string; language: "en" | "zh" }) {
  return (
    <div className="skill-invocation" role="status" aria-label={`${language === "zh" ? "技能" : "skill"}: ${name}`}>
        <span className="skill-invocation-label">{language === "zh" ? "技能" : "skill"}: {name}</span>
    </div>
  );
});

/**
 * 用户消息里的视频附件（手机端发来的）：内联播放器。
 *
 * 文件由主机 stageClipboardFile 落在 `%TEMP%/mpi-clipboard`，渲染层通过 `chatatt://` 协议取
 * （支持 Range → 能拖进度条）；渲染层不直读本地文件。临时目录被系统清理 / 文件被删时
 * 退化成占位卡片，而不是一块空白（否则用户以为消息丢了）。
 *
 * 调用点在用户消息的附件列表里（`attachment.kind === "video"`，由 store.ts 的
 * parseUserMessage 根据主机写入的 `attach="video"` 信封标记）。
 */
/** 手机端录的语音/音频：气泡里直接给一个紧凑播放条（不再显示「文件附件」卡片）。 */
function UserAudio({ name, path, language }: { name: string; path?: string; language: "en" | "zh" }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="msg-user-audio-missing" title={path || name}>
        <span aria-hidden="true">🎧</span>
        <span>{language === "zh" ? "音频无法播放" : "Audio unavailable"}</span>
        <em>{name}</em>
      </div>
    );
  }
  return (
    <audio
      className="msg-user-audio"
      controls
      preload="metadata"
      src={chatAttachmentUrl(name)}
      onError={() => setFailed(true)}
    />
  );
}

function UserVideo({ name, path, language }: { name: string; path?: string; language: "en" | "zh" }) {
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const url = chatAttachmentUrl(name);

  // 全屏播放中用 Esc 关（覆盖层不是 dialog，浏览器不会自己处理）。
  useEffect(() => {
    if (!playing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPlaying(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playing]);

  if (failed) {
    return (
      <div className="msg-user-video-missing" title={path}>
        <span className="msg-user-video-icon" aria-hidden="true">
          🎬
        </span>
        <span className="msg-user-video-copy">
          <strong>{language === "zh" ? "视频无法播放" : "Video unavailable"}</strong>
          <span>{language === "zh" ? "临时文件已被清理" : "Temporary file was cleaned up"}</span>
          <em>{name}</em>
        </span>
      </div>
    );
  }

  // 飞书式：气泡里只给一个视频框（首帧当封面 + 中央 ▶），点一下直接全屏播。
  // 框里的 <video> 只负责出首帧（无 controls、静音、#t=0.1 促帧）；真正的播放器在全屏层。
  return (
    <>
      <div
        className="msg-user-video-card"
        role="button"
        tabIndex={0}
        title={`${language === "zh" ? "播放" : "Play"}: ${name}`}
        onClick={() => setPlaying(true)}
      >
        <video
          className="msg-user-video-poster"
          src={`${url}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          tabIndex={-1}
          onError={() => setFailed(true)}
        />
        <span className="msg-user-video-play" aria-hidden="true">
          ▶
        </span>
      </div>
      {playing && (
        <div className="video-preview" role="dialog" aria-modal="true" onClick={() => setPlaying(false)}>
          <video
            className="video-preview-player"
            src={url}
            controls
            autoPlay
            playsInline
            onClick={(event) => event.stopPropagation()}
          />
          <button
            type="button"
            className="video-preview-close"
            aria-label={language === "zh" ? "关闭" : "Close"}
            onClick={(event) => {
              event.stopPropagation();
              setPlaying(false);
            }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}

const HtmlReferenceCard = memo(function HtmlReferenceCard({
  reference,
  language,
}: {
  reference: HtmlElementReference;
  language: "en" | "zh";
}) {
  const [expanded, setExpanded] = useState(false);
  const tag = reference.tagName ? `<${reference.tagName}>` : language === "zh" ? "HTML 元素" : "HTML element";
  const selector = reference.selector || (language === "zh" ? "未提供选择器" : "No selector provided");
  const detailLabel = language === "zh" ? "展开 HTML 元素详情" : "Expand HTML element details";

  return (
    <div className={`composer-html-reference msg-html-reference ${expanded ? "expanded" : ""}`}>
      <div className="composer-html-reference-row">
        <button
          type="button"
          className="composer-html-reference-toggle"
          aria-expanded={expanded}
          aria-label={`${detailLabel}: ${selector}`}
          onClick={() => setExpanded((current) => !current)}
        >
          <ChevronRight className={`composer-html-reference-chevron ${expanded ? "open" : ""}`} size={13} />
          <span className="composer-html-reference-badge">HTML</span>
          <span className="composer-html-reference-tag">{tag}</span>
          <code className="composer-html-reference-selector" title={selector}>{selector}</code>
        </button>
      </div>
      {expanded && (
        <pre className="composer-html-reference-code" aria-label={language === "zh" ? "HTML 元素引用详情" : "HTML element reference details"}>
          {reference.reference}
        </pre>
      )}
    </div>
  );
});

// 展开状态经 lib/expand-state 持久化（key = 消息 key:块序号）：dev HMR 替换本
// 模块会重挂整棵聊天树，已展开的块从 Map 恢复、不被折回。
const Thinking = memo(function Thinking({
  text,
  language,
  expandKey,
  noCache,
  cwd,
}: {
  text: string;
  language: "en" | "zh";
  expandKey?: string;
  noCache?: boolean;
  /** 会话 cwd：思考过程里出现的产物路径也要能点开。 */
  cwd?: string;
}) {
  // 展开状态存模块级 Map（lib/expand-state）：HMR/重挂载后恢复，不再被折叠回去。
  const [open, setOpen] = useState(() => (expandKey ? getExpandState(expandKey) : undefined) ?? false);
  const toggle = () => {
    setOpen((v) => {
      const next = !v;
      if (expandKey) setExpandState(expandKey, next);
      return next;
    });
  };
  const displayText = normalizeTranscriptText(text);
  return (
    <div className="thinking">
      <button className="thinking-toggle" onClick={toggle}>
        <span style={{ transform: open ? "rotate(90deg)" : "none", display: "inline-block", transition: "transform .12s" }}>›</span>
        {language === "zh" ? `思考过程 · ${displayText.length} 字` : `Reasoning · ${displayText.length} chars`}
      </button>
      {open && (
        <div className="thinking-body">
          <Markdown text={displayText} noCache={noCache} cwd={cwd} />
        </div>
      )}
    </div>
  );
});

function effectiveToolName(blockName: string, run?: ToolRun): string {
  const runtimeName = typeof run?.name === "string" ? run.name.trim() : "";
  if (runtimeName && runtimeName.toLowerCase() !== "tool") return runtimeName;
  const fallbackName = typeof blockName === "string" ? blockName.trim() : "";
  return fallbackName || runtimeName || "tool";
}

type ToolStatus = "queued" | "running" | "done" | "error";

function toolStatus(run?: ToolRun): ToolStatus {
  if (!run) return "queued";
  if (run.running) return "running";
  if (run.isError) return "error";
  if (run.completed === true) return "done";
  return "queued";
}

function toolStatusLabel(status: ToolStatus): string {
  return status === "queued" ? "排队中" : status === "running" ? "运行中" : status === "done" ? "已完成" : "出错";
}

function firstLine(value: unknown, maxLength = 120): string {
  const text = normalizeTranscriptText(value)
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean) || "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function toolSummary(name: string, run: ToolRun | undefined, fallbackArgs: unknown, language: "en" | "zh"): string {
  const args = parseToolArgs(run, fallbackArgs);
  const command = toolArg(args, ["command", "cmd", "script"]);
  if (typeof command === "string" && command.trim()) return firstLine(command);

  // 子 agent：摘要用任务描述，而不是「N 个参数」（task 对用户有意义）。
  if (name === "mpi_subagent") {
    const task = toolArg(args, ["task"]);
    if (typeof task === "string" && task.trim()) return firstLine(task);
  }

  const path = toolArg(args, ["path", "filePath", "file_path", "filename", "file"]);
  if (typeof path === "string" && path.trim()) return normalizeTranscriptText(path);

  const result = run?.resultText ?? run?.partialText;
  const resultLine = firstLine(result);
  if (resultLine) return resultLine;

  if (args && Object.keys(args).length > 0) {
    const count = Object.keys(args).length;
    return language === "zh" ? `${count} 个参数` : `${count} argument${count === 1 ? "" : "s"}`;
  }
  if (run?.argsStr) return firstLine(run.argsStr);
  return name === "tool" ? (language === "zh" ? "等待工具数据" : "Waiting for tool data") : "";
}

function toolDuration(run?: ToolRun): string {
  if (!run?.startedAt) return "";
  const end = run.endedAt || Date.now();
  const seconds = Math.max(0, (end - run.startedAt) / 1000);
  return seconds < 1 ? "<1s" : `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
}

// 同 Thinking：open 经 lib/expand-state 跨 HMR/重挂载保留；edit 卡自动展开
// 也写入记录，避免热重载后重新折叠。
const ToolCard = memo(function ToolCard({
  id,
  name,
  blockArgs,
  run,
  language,
  expandKey,
  threadId,
  messageKey,
}: {
  id: string;
  name: string;
  blockArgs?: unknown;
  run?: ToolRun;
  language: "en" | "zh";
  expandKey?: string;
  /** 诊断用：choices 围栏放错位置（工具结果）时记一行，见 logChoiceFenceInTool。 */
  threadId?: string;
  messageKey?: string;
}) {
  // ```choices 围栏若出现在**工具输出**里，两端都只会原样显示（有意设计），但用户会当成
  // 「面板坏了」——记一行诊断，见 lib/diag-watch.ts 的 logChoiceFenceInTool。
  const rawResult = run?.resultText ?? run?.partialText ?? "";
  useEffect(() => {
    if (!threadId || !messageKey || !rawResult) return;
    const match = /```\s*choices/i.exec(rawResult);
    if (match) logChoiceFenceInTool({ threadId, messageKey, index: match.index, tool: name, raw: rawResult });
  }, [rawResult, threadId, messageKey, name]);
  // 展开状态存模块级 Map（lib/expand-state）：HMR/重挂载后恢复，不再被折叠回去。
  const [open, setOpen] = useState(() => (expandKey ? getExpandState(expandKey) : undefined) ?? false);
  const running = run?.running;
  const diffViewMode = useStore((s) => s.config?.diffViewMode || "unified");
  const argsView = renderToolArgs(name, run, blockArgs, language, diffViewMode);

  // Edit calls with recognizable before/after content open by default so the
  // unified diff is visible without hunting for it. Arguments may arrive late
  // while streaming, so auto-open once they are complete — but never override
  // a manual toggle. Very large edits stay collapsed to avoid flooding history.
  const editPairs = matchesTool(name, ["edit", "patch", "replace", "update"]) ? extractEditPairs(parseToolArgs(run, blockArgs)) : [];
  let autoExpand = false;
  if (editPairs.length) {
    let lines = 0;
    for (const p of editPairs) lines += p.old.split("\n").length + p.next.split("\n").length;
    autoExpand = lines <= 240;
  }
  const userToggled = useRef(false);
  // 自动展开只发生在「无用户意图记录」时；一旦自动打开过就写入 Map，
  // 重挂载后保持展开（否则每次 HMR 都会把 edit 卡折回去）。
  useEffect(() => {
    const recorded = expandKey ? getExpandState(expandKey) : undefined;
    if (autoExpand && !userToggled.current && recorded === undefined) {
      setOpen(true);
      if (expandKey) setExpandState(expandKey, true);
    }
  }, [autoExpand]);
  const result = stripAttachMetaLine(run?.resultText ?? run?.partialText ?? "");
  const status = toolStatus(run);
  const summary = toolSummary(name, run, blockArgs, language);
  // 运行中的工具自己每秒 tick 一次（只重渲染这一张卡，同 ThinkingPlaceholder 的做法）：
  // 不用全局 ticker 是因为长会话下那会让整列消息每秒重建；不靠状态变化驱动是因为
  // 「挂住」恰恰意味着不会再有状态变化——那时秒数只能靠时钟推。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!run?.running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run?.running]);
  const progress = toolProgress(run, now);
  const progressCopy = toolProgressCopy(progress, language);
  const abortThread = useStore((s) => s.abortThread);
  // 运行中用上面的实时秒数（它会自己走），结束后用实际耗时（那是真值，不再变）。
  const duration = running ? progressCopy.label : toolDuration(run);
  const detailsId = `tool-details-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const emptyMessage = !run
    ? language === "zh" ? "等待执行数据" : "Waiting for execution data"
    : running
      ? language === "zh" ? "工具运行时会显示输出" : "Output will appear here while the tool runs"
      : run.completed !== true && !run.isError
        ? language === "zh" ? "排队中，尚未开始执行" : "Queued — execution has not started"
        : language === "zh" ? "未返回输出" : "No output returned";
  return (
    <div className={`tool-card state-${status} ${open ? "is-open" : ""}`}>
      <button
        className="tool-head"
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => {
          userToggled.current = true;
          setOpen((v) => {
            const next = !v;
            if (expandKey) setExpandState(expandKey, next);
            return next;
          });
        }}
      >
        <span style={{ transform: open ? "rotate(90deg)" : "none", display: "inline-block", transition: "transform .12s" }}>›</span>
        <span className="tool-name">{name}</span>
        {summary && <span className="tool-summary" title={summary}>{summary}</span>}
        {!open && editPairs.length > 1 && (
          <span className="tool-edits-badge">{language === "zh" ? `${editPairs.length} 处替换` : `${editPairs.length} edits`}</span>
        )}
        <span className={`tool-status state-${status}`}>
          {running ? <span className="spinner" /> : language === "zh" ? toolStatusLabel(status) : status}
        </span>
        {duration && <span className="tool-duration">{duration}</span>}
      </button>
      {/* 长时间没有新输出才出现的一行。它不放在标题按钮里（按钮里不能嵌按钮），
          而且挂在下面才能把「为什么可疑 / 现在能做什么」写成一句完整的话。 */}
      {name === "mpi_subagent" ? (
        <SubagentRow threadId={threadId} toolCallId={id} language={language} />
      ) : null}
      {running && progressCopy.hint ? (
        <div className={`tool-stall tool-stall-${progress.phase}`} role="status">
          <span className="tool-stall-text">{progressCopy.hint}</span>
          {/* 没有 threadId（理论上不应发生，类型上是可选）就不渲染这个按钮：
              一个点了什么都不会发生的控件比没有控件更坑。 */}
          {threadId ? (
            <button
              type="button"
              className="tool-stall-stop"
              onClick={() => void abortThread(threadId)}
            >
              {language === "zh" ? "停止本轮" : "Stop this turn"}
            </button>
          ) : null}
        </div>
      ) : null}
      {open && (
        <div className="tool-details" id={detailsId}>
          <section className="tool-section">
            <div className="tool-section-label">{language === "zh" ? "参数" : "Arguments"}</div>
            <div className="tool-args">{argsView || <div className="tool-empty compact">{language === "zh" ? "参数不可用" : "Arguments unavailable"}</div>}</div>
          </section>
          <section className="tool-section">
            <div className="tool-section-label">{language === "zh" ? "输出" : "Output"}</div>
            {result ? (
              <div className={`tool-result ${run?.isError ? "err" : ""}`}>
                {/* 运行中的工具 partialText 逐 tick 增长：noCache */}
                <ToolCode text={normalizeTranscriptText(result)} language={languageForResult(name, run, blockArgs)} noCache={!!run?.running} />
              </div>
            ) : (
              <div className="tool-empty compact">{emptyMessage}</div>
            )}
          </section>
        </div>
      )}
    </div>
  );
});

/**
 * History rendering for mpi_ask_choice (方案选择): a compact card showing the
 * question and every option, with the user's selection highlighted. The live,
 * clickable version is ExtUiPromptCard above the composer; this one is read-
 * only history. Errors or missing arguments fall back to the generic ToolCard.
 */
const ChoiceToolCard = memo(function ChoiceToolCard({ id, blockArgs, run, language }: { id: string; blockArgs?: unknown; run?: ToolRun; language: "en" | "zh" }) {
  const args = parseToolArgs(run, blockArgs);
  const question = typeof args?.question === "string" ? args.question.trim() : "";
  // Options may be plain strings or {label, detail} objects (mpi_ask_choice).
  const options = choiceOptions(args?.options);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  if (run?.isError || (!question && !options.length)) {
    return <ToolCard id={id} name="mpi_ask_choice" blockArgs={blockArgs} run={run} language={language} />;
  }
  const outcome = parseChoiceOutcome(run?.resultText ?? run?.partialText);
  const selectedValue = outcome?.kind === "selected" ? outcome.value : null;
  const cancelled = outcome?.kind === "cancelled";
  const status = toolStatus(run);
  const zh = language === "zh";
  let badge: ReactNode;
  if (run?.running) badge = <span className="spinner" />;
  else if (selectedValue) badge = zh ? `已选：${selectedValue}` : `Selected: ${selectedValue}`;
  else if (cancelled) badge = zh ? "未选择" : "No selection";
  else if (status === "done") badge = zh ? "已完成" : "Done";
  else badge = zh ? "等待选择…" : "Awaiting selection…";

  return (
    <div className={`choice-tool state-${status}`}>
      <div className="choice-head">
        <span className="choice-icon" aria-hidden="true"><Branch size={14} /></span>
        <span className="choice-question" title={question}>{question || (zh ? "方案选择" : "Plan choice")}</span>
        <span className={`tool-status state-${status}`} title={typeof badge === "string" ? badge : undefined}>{badge}</span>
      </div>
      {options.length > 0 && (
        <div className="choice-options">
          {options.map((opt, index) => {
            const selected = selectedValue !== null && opt.label === selectedValue;
            const isOpen = expanded.has(index);
            return (
              <div key={`${index}-${opt.label}`} className={`choice-option ${selected ? "selected" : ""}`}>
                <div className="co-row">
                  {selected && <Check size={13} />}
                  <span>{opt.label}</span>
                  {opt.detail && (
                    <button
                      className={`opt-detail-toggle ${isOpen ? "open" : ""}`}
                      title={isOpen ? (zh ? "收起细节" : "Collapse details") : zh ? "展开细节" : "Expand details"}
                      onClick={() =>
                        setExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(index)) next.delete(index);
                          else next.add(index);
                          return next;
                        })
                      }
                    >
                      {zh ? "细节" : "Detail"} <ChevronRight size={12} />
                    </button>
                  )}
                </div>
                {opt.detail && isOpen && <div className="opt-detail">{opt.detail}</div>}
              </div>
            );
          })}
          {/* A plan typed via the card's “其它/Other” input matches no option label. */}
          {selectedValue !== null && !options.some((o) => o.label === selectedValue) && (
            <div className="choice-option selected">
              <div className="co-row">
                <Check size={13} />
                <span>{selectedValue}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * Tool arguments arrive in two forms: a parsed object after toolcall_end, or
 * an escaped JSON fragment while the call is still streaming. Keep the
 * session data untouched and normalize only the visible representation.
 */
function parseToolArgs(run?: ToolRun, fallbackArgs?: unknown): Record<string, unknown> | null {
  const candidate = run?.args && hasToolArgumentObject(run.args) && Object.keys(run.args).length > 0 ? run.args : fallbackArgs ?? run?.args;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    if (Object.keys(candidate).length > 0 || !run?.argsStr) return candidate as Record<string, unknown>;
  }

  const raw = typeof candidate === "string" ? candidate : run?.argsStr;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasToolArgumentObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function toolArg(args: Record<string, unknown> | null, names: string[]): unknown {
  if (!args) return undefined;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(args, name)) return args[name];
  }
  return undefined;
}

function matchesTool(name: string, names: string[]): boolean {
  const normalized = name.toLowerCase();
  return names.some((candidate) =>
    new RegExp(`(^|[-_:])${candidate}(?:$|[-_:])`, "i").test(normalized),
  );
}

function languageForPath(path: string): string | undefined {
  const ext = path.toLowerCase().split(/[./\\]/).pop() || "";
  const languages: Record<string, string> = {
    js: "javascript",
    jsx: "jsx",
    ts: "typescript",
    tsx: "tsx",
    json: "json",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    less: "less",
    py: "python",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    ps1: "powershell",
    psm1: "powershell",
    psd1: "powershell",
    md: "markdown",
    yml: "yaml",
    yaml: "yaml",
    xml: "xml",
    sql: "sql",
    java: "java",
    go: "go",
    rs: "rust",
  };
  return languages[ext];
}

function languageForTool(name: string): string | undefined {
  if (matchesTool(name, ["python"])) return "python";
  if (matchesTool(name, ["powershell", "pwsh"])) return "powershell";
  if (matchesTool(name, ["bash", "shell", "sh", "zsh"])) return "bash";
  return undefined;
}

function languageForResult(name: string, run?: ToolRun, fallbackArgs?: unknown): string | undefined {
  const toolLanguage = languageForTool(name);
  if (toolLanguage) return toolLanguage;
  const args = parseToolArgs(run, fallbackArgs);
  const path = toolArg(args, ["path", "filePath", "file_path", "filename", "file"]);
  return typeof path === "string" ? languageForPath(normalizeTranscriptText(path)) : undefined;
}

function codeFence(text: string, language?: string): string {
  const normalized = normalizeTranscriptText(text);
  const longest = Math.max(2, ...((normalized.match(/`+/g) || []).map((part) => part.length)));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language || ""}\n${normalized}${normalized.endsWith("\n") ? "" : "\n"}${fence}`;
}

function ToolCode({ text, language, noCache }: { text: string; language?: string; noCache?: boolean }) {
  return <Markdown text={codeFence(text, language)} noCache={noCache} />;
}

/** Unified (single-column) diff for edit-tool results — git-style rows with
 * old/new line numbers. Falls back to plain before/after blocks when the
 * inputs are too large for the LCS table. */
const UnifiedDiffView = memo(function UnifiedDiffView({ oldText, newText, codeLang, uiLang }: { oldText: string; newText: string; codeLang?: string; uiLang: "en" | "zh" }) {
  const rows = useMemo(() => diffLines(oldText, newText), [oldText, newText]);
  if (!rows) {
    return (
      <>
        <div className="tool-code-section">
          <div className="tool-code-label removed">{uiLang === "zh" ? "原内容" : "Before"}</div>
          <ToolCode text={oldText} language={codeLang} />
        </div>
        <div className="tool-code-section">
          <div className="tool-code-label">{uiLang === "zh" ? "新内容" : "After"}</div>
          <ToolCode text={newText} language={codeLang} />
        </div>
      </>
    );
  }
  return (
    <div className="udiff">
      {rows.map((row, index) => (
        <div key={index} className={`udiff-row ${row.kind}`}>
          <span className="udiff-no">{row.kind !== "added" ? row.oldNo : ""}</span>
          <span className="udiff-no">{row.kind !== "removed" ? row.newNo : ""}</span>
          <span className="udiff-marker">{row.kind === "context" ? "\u00a0" : row.kind === "removed" ? "-" : "+"}</span>
          <span className="udiff-text">{row.text || "\u00a0"}</span>
        </div>
      ))}
    </div>
  );
});

function renderToolArgs(name: string, run: ToolRun | undefined, fallbackArgs: unknown, language: "en" | "zh", diffViewMode: "unified" | "blocks"): ReactNode {
  const args = parseToolArgs(run, fallbackArgs);
  const command = toolArg(args, ["command", "cmd", "script"]);
  if (matchesTool(name, ["bash", "shell", "sh", "zsh", "exec", "execute", "command", "run", "python"])) {
    const text = typeof command === "string" ? normalizeTranscriptText(command) : typeof run?.argsStr === "string" ? normalizeTranscriptText(run.argsStr) : "";
    return text ? <ToolCode text={text} language={languageForTool(name)} /> : null;
  }

  const isEdit = matchesTool(name, ["edit", "patch", "replace", "update"]);
  const isWrite = matchesTool(name, ["write", "create", "save", "export"]);
  const isRead = matchesTool(name, ["read", "cat", "file"]);
  if (isRead && args && Object.keys(args).length > 0) {
    const path = normalizeTranscriptText(toolArg(args, ["path", "filePath", "file_path", "filename", "file"]));
    let generic = "";
    try {
      generic = JSON.stringify(args, null, 2);
    } catch {
      generic = String(args);
    }
    return (
      <div className="tool-operation">
        <div className="tool-operation-title">{language === "zh" ? "读取" : "Read"}{path ? ` · ${path}` : ""}</div>
        <ToolCode text={generic} language="json" />
      </div>
    );
  }
  if (isEdit || isWrite) {
    const path = normalizeTranscriptText(toolArg(args, ["path", "filePath", "file_path", "filename", "file"]));
    const codeLang = languageForPath(path);

    // pi's edit tool passes an `edits` array of {oldText,newText} objects
    // (one entry per replacement); other agents may use flat top-level fields.
    const pairs = isEdit ? extractEditPairs(args) : [];

    // Edits with recognizable before/after content render as diffs — unified
    // single-column by default, before/after blocks via the Diff view setting.
    if (isEdit && pairs.length > 0) {
      return (
        <div className="tool-operation">
          <div className="tool-operation-title">{language === "zh" ? "编辑" : "Edit"}{path ? ` · ${path}` : ""}</div>
          {pairs.map((pair, index) => (
            <div className="tool-code-section" key={index}>
              {pairs.length > 1 && (
                <div className="udiff-hunk-label">
                  {language === "zh" ? `编辑 ${index + 1}/${pairs.length}` : `Edit ${index + 1} of ${pairs.length}`}
                </div>
              )}
              {diffViewMode === "unified" && pair.old && pair.next ? (
                <UnifiedDiffView oldText={pair.old} newText={pair.next} codeLang={codeLang} uiLang={language} />
              ) : (
                <>
                  {pair.old && (
                    <div className="tool-code-section">
                      <div className="tool-code-label removed">{language === "zh" ? "原内容" : "Before"}</div>
                      <ToolCode text={pair.old} language={codeLang} />
                    </div>
                  )}
                  {pair.next && (
                    <div className="tool-code-section">
                      <div className="tool-code-label">{language === "zh" ? "新内容" : "After"}</div>
                      <ToolCode text={pair.next} language={codeLang} />
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      );
    }

    // write (or an edit with unrecognized argument shape): plain content view.
    const patch = normalizeTranscriptText(toolArg(args, ["patch", "diff"]));
    const content = isEdit ? patch : normalizeTranscriptText(toolArg(args, ["content", "text", "data", "newText", "new_text"]));
    const sections: ReactNode[] = [];
    if (content) {
      sections.push(
        <div className="tool-code-section" key="new">
          <div className="tool-code-label">{isEdit ? (language === "zh" ? "补丁内容" : "Patch") : language === "zh" ? "写入内容" : "Written content"}</div>
          <ToolCode text={content} language={codeLang} />
        </div>,
      );
    }
    if (!sections.length && run?.argsStr) {
      return <ToolCode text={normalizeTranscriptText(run.argsStr)} language="json" />;
    }
    if (!sections.length && !path) return null;
    return (
      <div className="tool-operation">
        <div className="tool-operation-title">{isEdit ? "编辑" : "写入"}{path ? ` · ${path}` : ""}</div>
        {sections}
      </div>
    );
  }

  if (args && Object.keys(args).length > 0) {
    let generic = "";
    try {
      generic = JSON.stringify(args, null, 2);
    } catch {
      generic = String(args);
    }
    return <ToolCode text={generic} language="json" />;
  }

  return run?.argsStr ? <ToolCode text={normalizeTranscriptText(run.argsStr)} language="json" /> : null;
}
