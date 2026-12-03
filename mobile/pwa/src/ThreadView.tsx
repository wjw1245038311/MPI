/**
 * Conversation view (S5/S6, docs/MOBILE-DESIGN.md §6.2).
 * Renders a ThreadSession snapshot: message blocks (text / thinking / tool / image),
 * the in-flight streaming tail, error banner, auto-scroll with "back to bottom".
 * S6 adds the send bar (prompt/steer + abort + sandbox/full toggle) and the
 * full-screen approval card (ui.request → ui.respond, §4.5 diff preview).
 */
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { RemotePermission, RemoteUiRequest } from "../../shared/protocol";
import type { ThreadActions, SendMode } from "./lib/thread-actions";
import type { ThreadView as ThreadViewState, ViewBlock, ViewMessage } from "./lib/thread-session";
import { compressImageFile, type CompressedImage } from "./lib/image-attach";
import { routeDroppedFiles } from "./lib/attach-route";
import { extractVideoPoster, looksLikeVideo } from "./lib/video-attach";
import { requestDirectPlaybackUrl, uploadVideoDirect } from "./lib/attachment-direct";
import { loadImageUrl } from "./lib/image-cache";
import { buildImageGrid, groupImageBlocks } from "./lib/image-grid";
import { arrayBufferToBase64, VoiceRecorder } from "./lib/voice-input";
import { languageLabel, parseSegments } from "./lib/markdown-lite";
import { parseInline } from "./lib/inline";
import { parseBlocks, type MdBlock } from "./lib/block-md";
import { withChoiceSegments } from "./lib/choice-block";
import type { ChoiceFailure } from "./lib/choice-block";
import { ChoicePanel } from "./components/ChoicePanel";
import { WidgetPanel } from "./components/WidgetPanel";
import { createPortal } from "react-dom";
import { Popover } from "./components/Popover";
import { Handoff } from "./components/icons";
import { FileKindIcon } from "./components/FileKindIcon";
import { groupToolBlocks, type ToolGroup } from "./lib/tool-groups";
import { formatTokens, readContextUsage } from "./lib/context-usage";
import { formatElapsed, shouldShowThinkingIndicator } from "./lib/thinking-indicator";

/** 主机侧上限（见 src/main/remote/service.ts MAX_REMOTE_FILES / MAX_REMOTE_FILE_DATA）。 */
const MAX_FILES = 3;
const MAX_FILE_BYTES = 6_000_000;
/**
 * 视频附件上限（原始字节）——**内联上传**的上限。
 *
 * 为什么比文件小得多：PWA 选中的视频是走 `videos` 通道 base64 内联上传的（要“像图片一样在
 * 对话框里直接看”），整帧受 8MB envelope 硬上限制约。这个值必须与主机侧
 * `src/main/remote/video-refs.ts` 的 REMOTE_VIDEO_INLINE_MAX_BYTES 一致——
 * scripts/test-remote-video.mjs 会直接读本文件做漂移守卫。
 *
 * 更大的视频仍然可看：桌面端拖进来的大视频会以 `attach="video"` 引用存进主机附件区，
 * 三端气泡里都显示可点开的卡片，点开时才按需拉字节（host 的 attachment.fetch）。
 */
const MAX_VIDEO_BYTES = 3_000_000;

/** 一个待发送的文件附件（base64）。 */
interface PickedFile {
  name: string;
  mimeType: string;
  data: string;
  size: number;
  /** 视频经 📎「文件」入口上传时也要带封面（主机同样会把它当成视频附件）。 */
  poster?: string;
  posterMimeType?: string;
}

/**
 * 视频附件（最多 1 个——主机的 MAX_REMOTE_VIDEOS）。
 *
 * 与 PickedFile 分开：它走 `videos` 通道（内联下发、客户端渲染成播放器），
 * 而 files 里的视频只是给 agent 读的文件。
 */
interface PickedVideo {
  mimeType: string;
  data: string;
  size: number;
  /** 首帧封面（base64 JPEG）——快照里的画面就是它；抽不出来就没有。 */
  poster?: string;
  posterMimeType?: string;
  /** 直连上传完成的附件名（有它时字节已在主机，`data` 为空串）。 */
  storedName?: string;
}

const formatSize = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

/** 交接阶段文案（主机 `handoff_progress`）。undefined = 还没收到第一个事件。 */
function handoffPhaseLabel(phase?: string): string {
  switch (phase) {
    case "doc":
      return "正在生成交接文档（要跑一整轮模型，最慢的一步）";
    case "create":
      return "正在新建会话";
    case "config":
      return "正在继承模型 / 任务模式 / 权限";
    case "prompt":
      return "正在发出首条提示词";
    case "done":
      return "已完成，正在打开新会话";
    default:
      return "正在通知主机…";
  }
}

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

/**
 * 缓存快照的「多久以前」。只用于一处：本地缓存提示（「本地缓存（3 分钟前）」）。
 *
 * 这里**故意不用** `lib/relative-time.ts` 的 `sessionTimeLabel`：那个函数是为
 * 「哪条会话是前几天的」设计的，超过一小时就给绝对时间；而缓存提示要的是新鲜度
 * （11-21 14:02 回答不了「旧不旧」）。两者目的不同，不是同一口径的两份副本。
 *
 * 注：之前这里的注释写的是「与 App.tsx 里会话列表的写法一致」——App.tsx 那份已经
 * 换成 relative-time.ts 了，那句已不成立，改成说明为何不复用。
 */
function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 45_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} 小时前`;
  return `${Math.round(diff / 86_400_000)} 天前`;
}

/** Minimal inline icons for the composer (no icon dependency in the PWA). */
function IconPlus() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function IconMic() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  );
}

function IconSend() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

function IconStop() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

/** 「待处理后续」横幅：重新编辑（铅笔）。 */
function IconEdit() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

/** 「待处理后续」横幅：立即插入（闪电，steer）。 */
function IconZap() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </svg>
  );
}

/** 附件里的文件图标（无图标库，手写最小 SVG）。 */
function IconFile() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function IconX() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** 配置栏用：权限（锁）与模型（方框）。 */

function IconLock() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <rect x="4" y="10" width="16" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function IconGauge() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M4 17a8 8 0 1 1 16 0" />
      <path d="M12 17l4-5" />
    </svg>
  );
}

function IconModel() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9 15V9l3 3 3-3v6" />
    </svg>
  );
}

/** 配置栏用：任务模式（闪电）。 */
function IconSpark() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13 3 5 14h5l-1 7 8-11h-5l1-7z" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

/** 消息操作 / 代码块用的拷贝图标。 */
function IconCopy() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </svg>
  );
}

/** 回到底部的圆形按钮（Qoder 风格）。 */
function IconDown() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
}

/** 代码块：语言标签 + 复制（Qoder 风格）；流式中未闭合也照常渲染。 */
function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{languageLabel(lang)}</span>
        <button
          type="button"
          className="code-copy"
          onClick={() => {
            const body = code.replace(/\n$/, "");
            const done = () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            };
            if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(body).then(done, done);
            else done();
          }}
          aria-label="复制代码"
        >
          <IconCopy /> {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="code-body">
        <code>{code.replace(/\n$/, "")}</code>
      </pre>
    </div>
  );
}

/** choices 面板的上下文（仅已定稿的 assistant 消息提供；流式中/用户消息为 null）。 */
interface ChoiceContext {
  threadId: string;
  messageId: string;
  /** 该文本块在消息内的序号（草稿键的一部分，跨重挂载稳定）。 */
  blockIndex: number;
  messages: ViewMessage[];
  onSend: (text: string) => Promise<void>;
  /** 面板要把一段话回填进输入框（不代发）；用户消息不提供。 */
  onWidgetPrompt?: (text: string) => void;
  /** 面板需要告知用户的事（导出失败等）。 */
  onWidgetToast?: (message: string) => void;
}

/** choices 解析失败的具体原因（与桌面端同一套文案，手机端不区分语言）。 */
function pwaChoiceWarnText(reason: ChoiceFailure | undefined): string {
  return reason === "shape"
    ? "这个 choices 块格式不合法，已按普通代码块显示（原因：JSON 能解析但结构不符——每题需要 2–6 个选项的 options）。"
    : reason === "syntax"
      ? "这个 choices 块格式不合法，已按普通代码块显示（原因：JSON 语法错误或不完整——常见于字符串里有未转义的英文双引号，或结尾少括号）。"
      : "这个 choices 块没有渲染成面板，已按普通代码块显示（原因：JSON 不合法或围栏写坏）。";
}

/** 面板下方提示：题目/选项超限被截断了多少。 */
function pwaClampedNote(clamped: { questions: number; options: number }): string {
  const parts: string[] = [];
  if (clamped.questions > 0) parts.push(`${clamped.questions} 题`);
  if (clamped.options > 0) parts.push(`${clamped.options} 个选项`);
  return `此面板已截断显示：${parts.join(" 与 ")}超出上限（最多 6 题、每题最多 6 个选项）。`;
}

/** 行内：粗体 / 斜体 / 行内代码（见 lib/inline.ts）。 */
function InlineText({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((token, i) =>
        token.kind === "bold" ? (
          <strong key={i}>{token.text}</strong>
        ) : token.kind === "italic" ? (
          <em key={i}>{token.text}</em>
        ) : token.kind === "code" ? (
          <code key={i} className="inline-code">
            {token.text}
          </code>
        ) : (
          token.text
        ),
      )}
    </>
  );
}

/** 块级：标题 / 列表 / 引用 / 段落（见 lib/block-md.ts）。 */
function MessageBlocks({ text }: { text: string }) {
  const blocks = useMemo<MdBlock[]>(() => parseBlocks(text), [text]);
  return (
    <>
      {blocks.map((block, i) => {
        if (block.kind === "h") {
          return (
            <p key={i} className={`msg-h msg-h${block.level}`}>
              <InlineText text={block.text} />
            </p>
          );
        }
        if (block.kind === "ul" || block.kind === "ol") {
          const items = block.items.map((item, j) => (
            <li key={j} style={item.depth ? { marginLeft: item.depth * 16 } : undefined}>
              <InlineText text={item.text} />
            </li>
          ));
          return block.kind === "ol" ? (
            <ol key={i} className="msg-list" start={block.start}>
              {items}
            </ol>
          ) : (
            <ul key={i} className="msg-list">
              {items}
            </ul>
          );
        }
        if (block.kind === "table") {
          const alignStyle = (index: number): CSSProperties | undefined => {
            const align = block.align[index];
            return align ? { textAlign: align } : undefined;
          };
          return (
            <div key={i} className="msg-table-wrap">
              <table className="msg-table">
                <thead>
                  <tr>
                    {block.header.map((cell, c) => (
                      <th key={c} style={alignStyle(c)}>
                        <InlineText text={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r}>
                      {block.header.map((_, c) => (
                        <td key={c} style={alignStyle(c)}>
                          <InlineText text={row[c] ?? ""} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.kind === "quote") {
          return (
            <blockquote key={i} className="msg-quote">
              <InlineText text={block.text} />
            </blockquote>
          );
        }
        return (
          <p key={i} className="msg-text">
            <InlineText text={block.text} />
          </p>
        );
      })}
    </>
  );
}

/** 正文：按代码围栏切段；已定稿 assistant 消息里的合法 choices 围栏升级为交互面板，其余纯文本。 */
function MessageText({ text, choiceCtx }: { text: string; choiceCtx?: ChoiceContext | null }) {
  // 流式中的 choices 围栏不逐字渲染（重试轮整条都是围栏）：只留围栏前正文 + 一行提示。
  const streamingChoiceAt = choiceCtx ? -1 : text.search(/`{3,}\s*choices/i);
  const displayText = streamingChoiceAt >= 0 ? text.slice(0, streamingChoiceAt) : text;
  const segments = useMemo(() => parseSegments(displayText), [displayText]);
  const items = useMemo(
    () => withChoiceSegments(segments, !!choiceCtx),
    [segments, choiceCtx],
  );
  return (
    <>
      {streamingChoiceAt >= 0 && <div className="choice-streaming-note">正在生成选项…</div>}
      {items.map((item, i) => {
        if (item.kind === "code") {
          return (
            <div key={`c${i}`}>
              <CodeBlock code={item.text} lang={item.lang} />
              {item.choiceWarn && <p className="choice-warn">{pwaChoiceWarnText(item.failReason)}</p>}
            </div>
          );
        }
        if (item.kind === "choice") {
          // 流式尾（无历史 / 无发送回调）不渲染 choices 面板；withChoiceSegments 已保证
          // 这种情形只出现在定稿后（finalized 规则），这里只是兜底。
          const canChoose = choiceCtx && choiceCtx.messages.length > 0;
          return canChoose ? (
            <div key={`c${i}`}>
              <ChoicePanel
                data={item.data}
                threadId={choiceCtx.threadId}
                messageId={choiceCtx.messageId}
                blockIndex={choiceCtx.blockIndex}
                panelIndex={i}
                messages={choiceCtx.messages}
                onSend={choiceCtx.onSend}
              />
              {item.data.clamped && <p className="choice-warn">{pwaClampedNote(item.data.clamped)}</p>}
            </div>
          ) : null;
        }
        if (item.kind === "widget") {
          // 对话内可交互 HTML 面板（docs/MESSAGE-WIDGET-PLAN.md 的 P-5）。
          // 用户消息不渲染（只显原文）——用户贴进来的内容不当程序执行，与桌面端同一决策。
          if (!choiceCtx) return <MessageBlocks key={`w${i}`} text={item.data.html} />;
          return (
            <WidgetPanel
              key={`w${i}`}
              data={item.data}
              streaming={!item.closed}
              onSendPrompt={choiceCtx.onWidgetPrompt}
              onToast={choiceCtx.onWidgetToast}
            />
          );
        }
        return <MessageBlocks key={`t${i}`} text={item.text} />;
      })}
    </>
  );
}

/** 录音中的麦克风图标（波形）：图标本身就说明「正在采音」。 */
function IconWave() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M5 10v4M9.5 6v12M14.5 8v8M19 11v2" />
    </svg>
  );
}


/** §4.5 diff field shape (host attaches it to write/edit approval requests). */
interface ApprovalDiffView {
  path: string;
  added: number;
  removed: number;
  hunks: string;
}

/** 工具块明细：参数摘要（若有）与结果（若有），展开后可见。 */
function ToolDetail({ block }: { block: ViewBlock }) {
  return (
    <>
      {block.argsText ? <pre className="msg-tool-full">{block.argsText}</pre> : null}
      {block.text ? <pre>{block.text}</pre> : null}
    </>
  );
}

function ToolRow({ block }: { block: ViewBlock }) {
  return (
    <details className={`msg-tool ${block.running ? "running" : ""} ${block.isError ? "error" : ""}`}>
      <summary className="msg-tool-head">
        <span className="msg-tool-state">
          {block.running ? <span className="spinner" aria-label="运行中" /> : block.isError ? "✗" : <IconCheck />}
        </span>
        <span className="msg-tool-name">{block.name || "tool"}</span>
        {block.argsText && <code className="msg-tool-args">{block.argsText}</code>}
      </summary>
      <ToolDetail block={block} />
    </details>
  );
}

/** 折叠的同类工具行：`✓ bash ×12`，展开后逐条列明细。 */
function ToolGroupRow({ group }: { group: ToolGroup }) {
  const errors = group.blocks.filter((b) => b.isError).length;
  return (
    <details className={`msg-tool ${errors ? "error" : ""}`}>
      <summary className="msg-tool-head">
        <span className="msg-tool-state">{errors ? "✗" : <IconCheck />}</span>
        <span className="msg-tool-name">{group.name}</span>
        <code className="msg-tool-args">×{group.blocks.length}{errors ? ` · ${errors} 个出错` : ""}</code>
      </summary>
      <div className="msg-tool-list">
        {group.blocks.map((block, i) => (
          <ToolRow key={i} block={block} />
        ))}
      </div>
    </details>
  );
}

function Block({ block, choiceCtx, grid = false }: { block: ViewBlock; choiceCtx?: ChoiceContext | null; grid?: boolean }) {
  if (block.type === "thinking") {
    return (
      <details className="msg-thinking">
        <summary>思考过程</summary>
        <pre>{block.text}</pre>
      </details>
    );
  }
  if (block.type === "tool") {
    return <ToolRow block={block} />;
  }
  if (block.type === "image") {
    // 老主机 / 内联图：有 data 就直接画（base64 → data URL）。
    // 主机下发的 data 是裸 base64（无 data: 前缀，与 JSONL 一致）——直接当 src
    // 会被浏览器解析成相对 URL 而加载失败（真机「图片看不了」的根因）。这里补前缀；
    // 已是完整 data URL 的原样使用。
    if (block.data) {
      const src = block.data.startsWith("data:") ? block.data : `data:${block.mimeType || "image/jpeg"};base64,${block.data}`;
      return <img className={`msg-image${grid ? " msg-image--grid" : ""}`} src={src} alt={block.mimeType || "image"} />;
    }
    // 2026-11-06：快照只发元数据（key/thumb/lqip），字节由客户端**可见时**拉。
    // 既无 data 也无 key = 真占位（历史遗留 / 附件已被清理）——不要把空块藏起来，
    // 用户至少要知道“这里本来有张图”。
    if (!block.key && !block.thumb) {
      return (
        <div className="msg-image-placeholder">
          <span aria-hidden="true">🖼</span>
          <em>图片未随本次同步下发</em>
        </div>
      );
    }
    const lqipSrc = block.lqip
      ? block.lqip.startsWith("data:")
        ? block.lqip
        : `data:image/jpeg;base64,${block.lqip}`
      : undefined;
    // 比例先用宽高撑好（没有宽高就只给最小高度），避免加载完成后整列跳动。
    const ratio = block.width && block.height ? block.width / block.height : undefined;
    return (
      <img
        className={`msg-image msg-image--lazy${lqipSrc ? "" : " msg-image--blank"}${grid ? " msg-image--grid" : ""}`}
        // LQIP（长边 ≤40px）立即上屏：模糊但有形，不闪白。真缩略图由容器上的
        // IntersectionObserver 替换 src（data-lazy-image 被读走后就不会再拉）。
        src={lqipSrc}
        alt={block.label || "图片"}
        data-lazy-image={block.thumb || block.key}
        data-lazy-image-mime={block.thumb ? "image/jpeg" : block.mimeType || "image/jpeg"}
        data-lazy-original={block.key}
        data-lazy-original-mime={block.mimeType || "image/jpeg"}
        data-lazy-bytes={block.bytes ? String(block.bytes) : undefined}
        style={ratio ? ({ aspectRatio: String(ratio) } as CSSProperties) : undefined}
      />
    );
  }
  if (block.type === "video") {
    const meta = [block.size ? formatSize(block.size) : "", (block.mimeType || "").replace("video/", "")].filter(Boolean).join(" · ");
    // 本体可能缺：实时事件通道刻意剥掉大帧（照图片的语义），或本次快照只给了占位——
    // 大视频改成**点开才拉**（见 lib/attachment-fetch.ts），不再随快照下发几 MB 字节。
    if (!block.data) {
      // 没有名字（历史遗留消息 / 附件已被清理）→ 真占位卡片，点了也没得拉。
      if (!block.name) {
        return (
          <div className="msg-video-placeholder">
            <span className="mvp-icon" aria-hidden="true">🎬</span>
            <span className="mvp-text">
              <strong>视频</strong>
              {block.size ? ` · ${formatSize(block.size)}` : ""}
              <em>{block.text || "视频未随本次同步下发"}</em>
            </span>
          </div>
        );
      }
      // 可点开的懒加载卡片：有封面就铺封面（一眼看到画面），没封面才退化成深色底 + ▶。
      // data-* 属性供滚动容器上的事件委托读取（与图片点击同一套路，不把回调穿进 Block）。
      const posterSrc = block.poster
        ? block.poster.startsWith("data:")
          ? block.poster
          : `data:${block.posterMimeType || "image/jpeg"};base64,${block.poster}`
        : null;
      return (
        <div
          className={`msg-video-card msg-video-card--lazy${posterSrc ? "" : " msg-video-card--blank"}`}
          data-lazy-video={block.name}
          data-lazy-mime={block.mimeType || "video/mp4"}
          title={block.name}
        >
          {posterSrc ? <img className="msg-video-poster" src={posterSrc} alt="" /> : null}
          <span className="msg-video-play" aria-hidden="true">
            ▶
          </span>
          {meta ? <span className="msg-video-meta">{meta}</span> : null}
          {posterSrc ? null : <span className="msg-video-lazy-hint">点击播放</span>}
        </div>
      );
    }
    const src = block.data.startsWith("data:") ? block.data : `data:${block.mimeType || "video/mp4"};base64,${block.data}`;
    // 飞书式：气泡里**只给一个视频框**（首帧当封面 + 中央 ▶），点一下直接全屏播。
    // 这里的 <video> 只负责出首帧（无 controls、静音、`#t=0.1` 促帧）——不在列表里常驻
    // 一个可控播放器，也就不存在“先点播放再点全屏”的两跳。
    return (
      <div className="msg-video-card">
        <video className="msg-video-poster" src={`${src}#t=0.1`} muted playsInline preload="metadata" tabIndex={-1} />
        <span className="msg-video-play" aria-hidden="true">
          ▶
        </span>
        {meta ? <span className="msg-video-meta">{meta}</span> : null}
      </div>
    );
  }
  if (block.type === "audio") {
    // 手机端可以发音频（P3），PWA 本端暂**不做**播放器（S5）：这里只保证那条消息
    // 不被静默吞掉——显示一条可读的占位（可读名 + 大小），真正播放留给 PWA 接入那一步。
    const meta = [block.label || block.name || "", block.size ? formatSize(block.size) : ""].filter(Boolean).join(" · ");
    return (
      <div className="msg-video-placeholder">
        <span className="mvp-icon" aria-hidden="true">🎵</span>
        <span className="mvp-text">
          <strong>音频附件</strong>
          <em>{meta || "未命名"}</em>
        </span>
      </div>
    );
  }
  if (block.type === "file") {
    // agent 主动递交的普通文件（mpi_attach_file）：浏览器里就一个动作——下载。
    // 卡片本身不带回调，点击由滚动容器上的事件委托接（与懒加载视频同一套路，
    // 不把回调穿过整棵消息树）。
    const label = block.label || block.name || "附件";
    const meta = [block.size ? formatSize(block.size) : "", (block.mimeType || "").split("/").pop() || ""]
      .filter(Boolean)
      .join(" · ");
    // 没名字 = 主机只给了占位（附件已被清理那一类），点了也没得拉 → 退化成说明。
    if (!block.name) {
      return (
        <div className="msg-video-placeholder">
          <FileKindIcon name={label} mimeType={block.mimeType} size={20} />
          <span className="mvp-text">
            <strong>{label}</strong>
            <em>{block.text || "文件未随本次同步下发"}</em>
          </span>
        </div>
      );
    }
    return (
      <div
        className="msg-file-card"
        data-download-file={block.name}
        data-download-name={label}
        data-download-mime={block.mimeType || "application/octet-stream"}
        title={label}
      >
        <span className="mfc-icon">
          <FileKindIcon name={label} mimeType={block.mimeType} size={22} />
        </span>
        <span className="mfc-copy">
          <strong>{label}</strong>
          <em>{meta || "点按下载"}</em>
        </span>
        <span className="mfc-action" aria-hidden="true">⬇</span>
      </div>
    );
  }
  return <MessageText text={block.text ?? ""} choiceCtx={choiceCtx} />;
}

/**
 * Prefill 等待占位行：agent 在跑但还没有可见内容（本地模型 prefill 可达数十秒）。
 * **计时器自包含**：每秒只重渲染这一行，不让 ThreadView 根节点带着整个消息列表重建
 * （长会话下这是实打实的秒级开销）。与桌面端 ThinkingPlaceholder / Android
 * ThinkingPlaceholderRow 同一语义；key 用 threadId——切会话后秒数从头计。
 */
const ThinkingPlaceholder = memo(function ThinkingPlaceholder() {
  const [elapsedSec, setElapsedSec] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const id = window.setInterval(() => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <p className="hint thinking-placeholder" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      思考中 · {formatElapsed(elapsedSec)}
    </p>
  );
});

/**
 * 全屏图片预览：点消息里的图片放大（截图/报错图这类小图在气泡里看不清）。
 * 与 Android ImagePreviewOverlay 同语义：缩放 1x–6x、缩进后拖移；Esc / × / 轻点关闭。
 * - 桌面：滚轮或触控板双指捏合缩放（ctrlKey wheel）；
 * - 手机：两指捏合（pointer events，touch-action:none 拦住原生手势）；
 * - 轻点（无拖动）：已放大 → 复位到 1x；未放大 → 关闭。Esc / × 任何时候直接关。
 */
function ImagePreview({
  items,
  index,
  actions,
  onIndex,
  onClose,
}: {
  items: Array<{ src: string; name?: string; key?: string; mime?: string }>;
  index: number;
  actions: ThreadActions | null;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const [t, setT] = useState({ scale: 1, x: 0, y: 0 });
  const imgRef = useRef<HTMLImageElement | null>(null);
  /** 按索引缓存的 objectURL（同一张翻回来不重拉）。 */
  const [resolved, setResolved] = useState<Record<number, string>>({});
  /** 按索引缓存的原图 objectURL（点开/翻页时按 key 拉，缩略图先顶着）。 */
  const [originals, setOriginals] = useState<Record<number, string>>({});
  /** 预览期间创建的原图 URL，卸载时统一 revoke（objectURL 不随 GC 释放）。 */
  const originalUrlsRef = useRef<string[]>([]);
  const item = items[index];
  /** 原图优先 → 缩略图 → 调用方给的 src（单图点开时就是当前那画面）。 */
  const src = originals[index] ?? resolved[index] ?? item?.src ?? "";
  const hasMultiple = items.length > 1;

  // 当前这张有内容 key → 拉原图（九宫格打开时气泡里是缩略图，放大后要看细节/读字）。
  // 翻页会取消上一张的请求：快速左右滑动不该攒一堆几 MB 的传输。
  useEffect(() => {
    const target = items[index];
    if (!target?.key || originals[index] || !actions) return;
    const controller = new AbortController();
    void actions
      .fetchAttachmentBytes(target.key, { signal: controller.signal })
      .then((bytes) => {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: target.mime || "image/jpeg" }));
        originalUrlsRef.current.push(url);
        setOriginals((prev) => ({ ...prev, [index]: url }));
      })
      .catch(() => {
        /* 拉不到就停在缩略图上：已经有画面，不打断看图 */
      });
    return () => controller.abort();
  }, [index, item?.key, item?.mime, actions, originals]);

  // 关闭预览 → 释放这次创建的所有原图 URL。
  useEffect(
    () => () => {
      for (const url of originalUrlsRef.current) URL.revokeObjectURL(url);
      originalUrlsRef.current = [];
    },
    [],
  );

  // 当前这张还没字节（但有名字）→ 按需拉。九宫格打开时 src 是空的，字节靠这里来
  // （图片缓存命中时几乎瞬时，所以翻页不卡）。
  useEffect(() => {
    const target = items[index];
    if (!target || resolved[index] || target.src) return;
    if (!target.name || !actions) return;
    let cancelled = false;
    void loadImageUrl(target.name, target.mime || "image/jpeg", { request: (name) => actions.fetchAttachmentBytes(name) })
      .then((url) => {
        if (!cancelled) setResolved((prev) => ({ ...prev, [index]: url }));
      })
      .catch(() => {
        /* 保持空画面：用户可以左右切走，不弹错误打断看图 */
      });
    return () => {
      cancelled = true;
    };
  }, [index, item?.name, item?.src, actions, resolved]);

  // 换图后回到 1x：否则上一张的缩放/位移会带到下一张。
  useEffect(() => {
    setT({ scale: 1, x: 0, y: 0 });
  }, [index]);

  // Esc 关闭；← → 翻页（已放大时不抢方向键——那是在拖图）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (t.scale > 1) return;
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onIndex, index, items.length, t.scale]);

  // 滚轮缩放（触控板捏合也走 wheel + ctrlKey）。原生监听：React 的 onWheel 是 passive，
  // preventDefault 不生效，页面会跟着滚。
  useEffect(() => {
    const el = imgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002));
      setT((prev) => applyZoomFactor(prev, factor));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // 指针手势：单指拖移（仅放大后）/ 两指捏合缩放。
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ mode: "pan" | "pinch"; startDist: number; startScale: number; lastX: number; lastY: number } | null>(null);
  const movedRef = useRef(false);

  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      gesture.current = { mode: "pan", startDist: 0, startScale: t.scale, lastX: e.clientX, lastY: e.clientY };
      movedRef.current = false;
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { mode: "pinch", startDist: Math.hypot(a.x - b.x, a.y - b.y), startScale: t.scale, lastX: 0, lastY: 0 };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.mode === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      // 绝对映射：从手势起点的 scale 按当前指距比例算目标值（不能逐帧乘因子，会累积漂移）。
      if (g.startDist > 0) setT((prev) => applyZoomAbsolute(prev, g.startScale * (dist / g.startDist)));
    } else if (g.mode === "pan") {
      const dx = e.clientX - g.lastX;
      const dy = e.clientY - g.lastY;
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 0) movedRef.current = true;
      setT((prev) => (prev.scale <= 1 ? prev : { ...prev, x: prev.x + dx, y: prev.y + dy }));
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 1 && gesture.current?.mode === "pinch") {
      // 一指点掉后剩下的那根手指接管为拖移——以当前位置重新起算，避免跳变。
      const [p] = [...pointers.current.values()];
      gesture.current = { mode: "pan", startDist: 0, startScale: t.scale, lastX: p.x, lastY: p.y };
    } else if (pointers.current.size === 0) {
      gesture.current = null;
    }
  };

  /** 轻点（无拖动）：已放大 → 复位；未放大 → 关闭。 */
  const onClick = () => {
    if (movedRef.current) return; // 拖移/捏合后的 click 不算轻点
    setT((prev) => (prev.scale > 1 ? { scale: 1, x: 0, y: 0 } : prev));
    if (t.scale <= 1) onClose();
  };

  return (
    // 手势挂在覆盖层整体（不是 img）：快速拖动滑出图片区域时事件不丢，轻点空白处也能关。
    <div className="image-preview" role="dialog" aria-modal="true" aria-label="图片预览（滚轮/双指缩放，轻点复位或关闭）"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={onClick}
    >
      <img
        ref={imgRef}
        src={src}
        alt="图片预览"
        style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.scale})` }}
      />
      {!src && <div className="image-preview-loading">加载中…</div>}
      {hasMultiple && index > 0 && (
        <button
          type="button"
          className="image-preview-nav prev"
          aria-label="上一张"
          onClick={(e) => {
            e.stopPropagation();
            onIndex(index - 1);
          }}
        >
          ‹
        </button>
      )}
      {hasMultiple && index < items.length - 1 && (
        <button
          type="button"
          className="image-preview-nav next"
          aria-label="下一张"
          onClick={(e) => {
            e.stopPropagation();
            onIndex(index + 1);
          }}
        >
          ›
        </button>
      )}
      {hasMultiple && (
        <div className="image-preview-count">
          {index + 1} / {items.length}
        </div>
      )}
      <button
        type="button"
        className="image-preview-close"
        aria-label="关闭预览"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        ×
      </button>
    </div>
  );
}

/**
 * 全屏视频播放（飞书式交互的落点）：点视频框直接到这里，铺满屏幕并自动开播。
 *
 * 不接管缩放/拖移（视频自带原生控件，再叠一层手势会打架）：只负责“铺满 + 关闭”
 * （Esc / × / 点空白）。
 */
function VideoPreview({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="video-preview" role="dialog" aria-modal="true" aria-label="视频预览" onClick={onClose}>
      <video src={src} controls autoPlay playsInline onClick={(e) => e.stopPropagation()} />
      <button
        type="button"
        className="image-preview-close"
        aria-label="关闭预览"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        ×
      </button>
    </div>
  );
}

/** 缩放因子作用到当前变换（滚轮/触控板捏合）：限幅 1x–6x；缩回 1x 时位移归零
 * （否则图片会滑出屏幕且回不到中间）。 */function applyZoomFactor(t: { scale: number; x: number; y: number }, factor: number): { scale: number; x: number; y: number } {
  return applyZoomAbsolute(t, t.scale * factor);
}

/** 直接设定目标缩放（双指捏合的绝对映射）：限幅 1x–6x；缩回 1x 时位移归零。 */
function applyZoomAbsolute(t: { scale: number; x: number; y: number }, targetScale: number): { scale: number; x: number; y: number } {
  const scale = Math.min(6, Math.max(1, targetScale));
  return scale <= 1 ? { scale: 1, x: 0, y: 0 } : { ...t, scale };
}

/** 草稿按会话存放（切走再回来、下拉刷新都不丢）。 */
function draftKey(threadId: string): string {
  return `mpi-draft-${threadId}`;
}

function readDraft(threadId: string): string {
  try {
    return window.localStorage.getItem(draftKey(threadId)) ?? "";
  } catch {
    return ""; // 隐私模式/配额不可用——草稿退化为内存态
  }
}

/** 可复制的纯文本：消息里所有 text 块（不含思考/工具）。 */
function messageText(message: ViewMessage): string {
  return message.blocks
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/**
 * 多图九宫格：一条消息里**连续**的图片折成网格。
 *
 * 超过 9 张时只显示前 8 张，第 9 格是「+N」——点它从第 9 张开始翻（每组图片都整个
 * 交给预览器，所以能左右滑着看完全部）。
 */
function ImageGrid({ blocks, onOpen }: { blocks: ViewBlock[]; onOpen: (index: number) => void }) {
  const grid = useMemo(() => buildImageGrid(blocks), [blocks]);
  if (!grid) return null;
  return (
    <div className="msg-image-grid" data-cols={grid.cols}>
      {grid.visible.map((block, index) => (
        <div
          key={index}
          className="msg-image-cell"
          role="button"
          tabIndex={0}
          aria-label={`查看第 ${index + 1} 张图片`}
          onClick={(e) => {
            // 别让滚动容器上的单图点击委托再处理一次（会变成只看这一张）
            e.stopPropagation();
            onOpen(index);
          }}
        >
          <Block block={block} grid />
        </div>
      ))}
      {grid.hidden > 0 && (
        <div
          className="msg-image-cell msg-image-cell--more"
          role="button"
          tabIndex={0}
          aria-label={`还有 ${grid.hidden} 张图片`}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(grid.visible.length);
          }}
        >
          +{grid.hidden}
        </div>
      )}
    </div>
  );
}

function Message({
  message,
  onCopied,
  threadId,
  allMessages,
  onSendChoice,
  onOpenImages,
  onWidgetPrompt,
  onWidgetToast,
}: {
  message: ViewMessage;
  onCopied?: (ok: boolean) => void;
  /** 提供时（且为 assistant 消息）choices 围栏渲染成交互面板；流式尾不传。 */
  threadId?: string;
  allMessages?: ViewMessage[];
  onSendChoice?: (text: string) => Promise<void>;
  /** 多图九宫格点开：把**整组**图片交给预览器（所以能横向翻页，而不只是看被点的那张）。 */
  onOpenImages?: (blocks: ViewBlock[], index: number) => void;
  /** 面板要回填一段话进输入框（不代发）。不传则面板隐藏该能力。 */
  onWidgetPrompt?: (text: string) => void;
  /** 面板需要告知用户的事（导出失败等）。 */
  onWidgetToast?: (message: string) => void;
}) {
  const isUser = message.role === "user";
  // 每个文本块在消息内的序号（choices 面板草稿的稳定键）。
  const textOrdinalOf = useMemo(() => {
    const m = new Map<ViewBlock, number>();
    let n = 0;
    for (const b of message.blocks) if (b.type === "text") { m.set(b, n); n += 1; }
    return m;
  }, [message.blocks]);
  // 长按复制（600ms）：手机上选中文本很难，复制整条消息反而常用。
  const pressTimer = useRef<number | null>(null);
  const cancelPress = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };
  const beginPress = () => {
    if (!onCopied) return;
    const text = messageText(message);
    if (!text) return;
    cancelPress();
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = null;
      const done = () => onCopied(true);
      const fail = () => onCopied(false);
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, fail);
      else fail();
    }, 600);
  };
  return (
    <div
      className={`message ${isUser ? "user" : "assistant"}${message.pending ? " pending" : ""}`}
      onTouchStart={beginPress}
      onTouchEnd={cancelPress}
      onTouchMove={cancelPress}
      onContextMenu={(e) => {
        // 桌面/长按菜单：同样走复制，避免弹出没有复制项的菜单。
        if (!onCopied) return;
        const text = messageText(message);
        if (!text) return;
        e.preventDefault();
        void navigator.clipboard?.writeText(text).then(() => onCopied(true), () => onCopied(false));
      }}
    >
      {!isUser && message.blocks.length > 0 && (
        <div className="msg-role">
          MPI{message.stopReason === "error" ? " · 出错" : ""}
        </div>
      )}
      {groupImageBlocks(groupToolBlocks(message.blocks)).map((item, i) =>
        item.kind === "toolGroup" ? (
          <ToolGroupRow key={`g${i}`} group={item.group} />
        ) : item.kind === "imageGrid" ? (
          <ImageGrid key={`ig${i}`} blocks={item.blocks} onOpen={(index) => onOpenImages?.(item.blocks, index)} />
        ) : (
          <Block
            key={`b${i}`}
            block={item.block}
            choiceCtx={
              // 面板需要 threadId（回填草稿要按会话键）；choices 还需要历史与发送回调。
              // 流式尾只传 threadId：面板照常渲染，choices 由 finalized 规则自己降级。
              !isUser && threadId && item.block.type === "text"
                ? {
                    threadId,
                    messageId: message.id,
                    blockIndex: textOrdinalOf.get(item.block) ?? 0,
                    messages: allMessages ?? [],
                    onSend: onSendChoice ?? (async () => {}),
                    onWidgetPrompt,
                    onWidgetToast,
                  }
                : null
            }
          />
        ),
      )}
      {!isUser && message.artifacts && message.artifacts.length > 0 && (
        <div className="msg-artifacts">
          {message.artifacts.map((a) => (
            <span key={a.path} className={`artifact ${a.action}`}>
              {a.action === "created" ? "+" : "~"} {a.name}
            </span>
          ))}
        </div>
      )}
      {/* 操作行：可见的复制入口（长按复制不够好发现） */}
      {!isUser && messageText(message) && (
        <div className="msg-actions">
          <button
            type="button"
            className="msg-action"
            onClick={() => {
              const text = messageText(message);
              const done = () => onCopied?.(true);
              const fail = () => onCopied?.(false);
              if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(done, fail);
              else fail();
            }}
            aria-label="复制本条"
          >
            <IconCopy /> 复制
          </button>
        </div>
      )}
    </div>
  );
}

/** §4.5 diff preview: filename + "+N -M" stats + green/red lines (mono, h-scroll). */
function DiffPreview({ diff }: { diff: ApprovalDiffView }) {
  return (
    <div className="approval-diff">
      <div className="approval-diff-head">
        <code>{diff.path}</code>
        <span className="diff-stats">
          <em className="diff-add">+{diff.added}</em> <em className="diff-del">-{diff.removed}</em>
        </span>
      </div>
      <pre className="approval-diff-body">
        {diff.hunks.split("\n").map((line, i) => (
          <span key={i} className={line.startsWith("+") ? "diff-line-add" : line.startsWith("-") ? "diff-line-del" : undefined}>
            {line}
            {"\n"}
          </span>
        ))}
      </pre>
    </div>
  );
}

/** Full-screen approval card for a pending ui.request (S6.3). */
function ApprovalCard({
  request,
  busy,
  error,
  onRespond,
}: {
  request: RemoteUiRequest;
  busy: boolean;
  error?: string | null;
  onRespond: (requestId: string, response: Record<string, unknown>) => void;
}) {
  const [text, setText] = useState(request.prefill || "");
  const diff = request.diff as ApprovalDiffView | undefined;
  const method = request.method;

  return (
    <div className="approval-backdrop">
      <div className="approval-card" role="dialog" aria-modal="true">
        <div className="approval-title">{request.title || "需要确认"}</div>
        {request.message && <p className="approval-msg">{request.message}</p>}

        {diff && diff.hunks ? <DiffPreview diff={diff} /> : null}

        {error && <p className="hint error-text">{error}</p>}

        {method === "select" && (
          <div className="approval-options">
            {(request.options || []).map((option) => (
              <button key={option} type="button" disabled={busy} onClick={() => onRespond(request.id, { value: option })}>
                {option}
              </button>
            ))}
          </div>
        )}

        {method === "confirm" && (
          <div className="approval-actions">
            <button type="button" disabled={busy} onClick={() => onRespond(request.id, { confirmed: false })}>
              拒绝
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => onRespond(request.id, { confirmed: true })}>
              允许
            </button>
          </div>
        )}

        {(method === "input" || method === "editor") && (
          <>
            <textarea
              className="approval-input"
              value={text}
              placeholder={request.placeholder || ""}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onRespond(request.id, { value: text });
                }
              }}
            />
            <div className="approval-actions">
              <button type="button" disabled={busy} onClick={() => onRespond(request.id, { cancelled: true })}>
                取消
              </button>
              <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => onRespond(request.id, { value: text })}>
                提交
              </button>
            </div>
          </>
        )}

        {/* Unknown methods (notify/setStatus etc. are filtered host-side; anything else degrades to cancel-only). */}
        {method !== "select" && method !== "confirm" && method !== "input" && method !== "editor" && (
          <div className="approval-actions">
            <button type="button" disabled={busy} onClick={() => onRespond(request.id, { cancelled: true })}>
              关闭
            </button>
          </div>
        )}

        {method === "select" || method === "confirm" ? (
          <button type="button" className="approval-cancel" disabled={busy} onClick={() => onRespond(request.id, { cancelled: true })}>
            取消
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface ThreadViewProps {
  view: ThreadViewState;
  actions: ThreadActions | null;
  uiBusy: boolean;
  uiError?: string | null;
  onRespondUi: (requestId: string, response: Record<string, unknown>) => void;
  onBack: () => void;
  /** 乐观回显：本地立刻上屏用户消息，返回本地占位 id（用于失败回滚）。
   *  视频与图片一样先本地可见（自己的视频不用等主机快照就能播）。 */
  onEcho?: (input: {
    text: string;
    images?: { data: string; mimeType: string }[];
    videos?: { data: string; mimeType: string; size?: number }[];
    fileCount?: number;
  }) => string;
  onEchoDrop?: (id: string) => void;
  /** 发送前的兜底：保证会话订阅还在（重连后主机按 connectionId 清过订阅，漏补的话
   * 主机会把本次回合的所有事件静默丢弃）。已订阅时零往返；出错不阻断发送。 */
  onEnsureSubscribed?: () => Promise<void>;
  /** 宽屏对话区宽度预设（工具条「列宽」面板）。 */
  /** 交接后切到主机新开的会话。 */
  onOpenThread?: (threadId: string) => void;
  /** 顶栏右侧动作插槽（由 App 建、交给这里用 portal 填「交接新对话」）。 */
  headerActionsRef?: RefObject<HTMLElement | null>;
}

export default function ThreadView({ view, actions, uiBusy, uiError, onRespondUi, onBack, onEcho, onEchoDrop, onEnsureSubscribed, onOpenThread, headerActionsRef }: ThreadViewProps) {
  const pendingUi = view.pendingUi;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  // 草稿按会话保存（localStorage）：切走再回来、下拉刷新都不丢。
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  /** 「待处理后续」暂存区（与桌面端同语义）：运行中点发送先本地暂存、不进 pi；
   *  settle 时自动以 prompt 投递。⚡=立即插入（steer），✎=取回输入框重编。
   *  注意：组件级状态，切走会话再回来会丢（v1 限制）。 */
  const [pendingFu, setPendingFu] = useState<{ text: string; images: CompressedImage[]; files: PickedFile[]; videos: PickedVideo[] } | null>(null);
  // 顶部配置抽屉（权限/模式/模型）与瞬时提示。
  /**
   * 环境/运行时两个锚定弹层（取代旧的底部抽屉）。
   * anchor 用 state 不用 ref：ref 赋值不触发重渲染，Popover 拿不到刚挂上的元素。
   * 权限/模式合成一个（composer 那颗 [模式·权限] chip 打开），
   * 用量/模型/压缩合成一个（[用量·模型] chip 打开）——412px 放不下四颗独立 chip。
   * 交接不在这里：它是单一动作，做成顶栏右上角的图标按钮（见下面的 portal）。
   */
  // 顶栏动作插槽：等整棵树提交完再取，渲染期 DOM 还不存在。
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHeaderSlot(headerActionsRef?.current ?? null);
  }, [headerActionsRef]);

  const [pop, setPop] = useState<null | "env" | "runtime">(null);
  const [popAnchor, setPopAnchor] = useState<HTMLElement | null>(null);
  const closePop = () => {
    setPop(null);
    setPopAnchor(null);
  };
  /** 再点一次同一颗 chip = 收起（切换语义，与顶栏 ⋮ / 侧栏 ⋮ 一致）。 */
  const togglePop = (id: "env" | "runtime", el: HTMLElement) => {
    if (pop === id) {
      closePop();
      return;
    }
    setPop(id);
    setPopAnchor(el);
  };
  const [toast, setToast] = useState<string | null>(null);
  const [modelBusy, setModelBusy] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  /** 点击交接的本地时刻：主机第一个进度事件到之前（中继往返 1–3s）也要有反馈。 */
  const [handoffStart, setHandoffStart] = useState<number | null>(null);
  /** 交接横幅的秒表心跳（每 500ms 一刷，不必更密）。 */
  const [handoffNow, setHandoffNow] = useState(0);

  // T2 image attachments (max 3 — host's MAX_REMOTE_IMAGES) + T7 file attachments
  // (max 3 — host's MAX_REMOTE_FILES).
  const [attachments, setAttachments] = useState<CompressedImage[]>([]);
  const [files, setFiles] = useState<PickedFile[]>([]);
  // 视频附件（最多 1 个，与主机 MAX_REMOTE_VIDEOS 一致）。
  const [videos, setVideos] = useState<PickedVideo[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const albumInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  // T5 voice input.
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);

  // 图片全屏预览：当前放大的 data URL（null = 未打开）。
  /**
   * 当前预览器打开的东西。
   *
   * 单图与多图共用一套：`items` 里每一项要么已有 `src`（单图点开时的缩略图/原图），
   * 要么只有 `name`（九宫格：把整组图交给预览器，字节由它按需拉）。`index` 指向当前张。
   */
  const [preview, setPreview] = useState<{ items: Array<{ src: string; name?: string; key?: string; mime?: string }>; index: number } | null>(null);
  // 视频全屏预览（气泡里的播放器在竖屏手机上太小）。
  const [videoPreviewSrc, setVideoPreviewSrc] = useState<string | null>(null);
  // 大视频按需拉取（点开才拉）：进度 + 取消。null = 当前没有进行中的拉取。
  const [lazyVideo, setLazyVideo] = useState<{ name: string; loaded: number; total: number; error?: string } | null>(null);
  const lazyAbortRef = useRef<AbortController | null>(null);
  // agent 递交的文件（mpi_attach_file）：点卡片才按需拉字节 → 交给浏览器下载。
  const [fileFetch, setFileFetch] = useState<{ name: string; loaded: number; total: number; error?: string } | null>(null);
  const fileAbortRef = useRef<AbortController | null>(null);
  // 视频**直连上传**进度（P1）：几十 MB 上传必须给反馈，否则像卡死。
  const [videoUpload, setVideoUpload] = useState<{ name: string; loaded: number; total: number } | null>(null);

  // 拖拽 / 粘贴附件（对齐桌面 Composer）：高亮态 + enter/leave 深度计数。
  const [fileDragOver, setFileDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  // 切会话：载入该会话的草稿 + 把顶层配置回收到当前快照值。
  const threadIdRef = useRef(view.threadId);
  useEffect(() => {
    if (threadIdRef.current === view.threadId) return;
    threadIdRef.current = view.threadId;
    setDraft(readDraft(view.threadId));
    setSendError(null);
    setAttachments([]);
    closePop();
  }, [view.threadId]);

  // 首次挂载：读回本会话草稿。
  useEffect(() => {
    setDraft(readDraft(threadIdRef.current));
  }, []);

  // 草稿落盘（按会话键）+ 输入框自动增高（1–6 行，CSS 里也限了 max-height）。
  // 切会话那一帧里 draft 还是上一会话的值，先跳过（否则会把旧草稿写到新会话键上）。
  const persistKeyRef = useRef(view.threadId);
  useEffect(() => {
    if (persistKeyRef.current !== view.threadId) {
      persistKeyRef.current = view.threadId;
    } else {
      try {
        if (draft) window.localStorage.setItem(draftKey(view.threadId), draft);
        else window.localStorage.removeItem(draftKey(view.threadId));
      } catch {
        // 隐私模式/配额满——草稿退化为内存态，不影响发送
      }
    }
    const el = inputRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
    }
  }, [draft, view.threadId]);

  // 瞬时提示自动消失。
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 1600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // prefill 等待指示（与桌面/Android 同谓词，见 lib/thinking-indicator.ts）。
  // 这里的 OR 本身是冗余的（applySnapshotCore 已把 snapshot.state 灌进 view.running），但**依赖
  // summary.state 被实时事件同步**——agent_start/settleTurn 会一起更新它。若只让 summary 停留在
  // 快照那一刻，「回合中途拿到过快照」的会话会永久卡在 running（真机：思考中/运行中徽标不消失，
  // 刷新才正常）。回归守卫见 scripts/test-pwa-thread.mjs。
  const running = view.running || view.summary?.state === "running";
  const thinkingActive = shouldShowThinkingIndicator({
    running,
    compacting: view.compacting,
    messages: view.messages,
    streaming: view.streaming,
    // 审批卡挂着 = 在等人，不是模型在思考
    hasPendingApproval: !!view.pendingUi,
  });

  // Auto-scroll while the user is pinned to the bottom.
  useEffect(() => {
    if (!atBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    // thinkingActive：占位行的出现不改变 messages/streaming，必须显式驱动跟随
    // （否则贴底用户要等第一个 token 才看到指示器）。
  }, [view.messages, view.streaming, atBottom, thinkingActive]);

  // NOTE: no auto-clear of sendError here — an earlier version cleared it while
  // NOT running, which made mic/STT failures invisible (set → instantly wiped).
  // Errors now persist until the next user action (each handler clears on start).

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };

  // ---- 图片按需拉取（2026-11-06）--------------------------------------------
  // 快照只发元数据（key/thumb/lqip），字节在这里「滚到可见」才拉。用
  // IntersectionObserver + 直接改 DOM，与图片/视频点击的事件委托同一取舍：
  // 不把 actions 穿进 Block（那是纯展示组件）。
  const imageObserverRef = useRef<IntersectionObserver | null>(null);

  const loadLazyImage = async (img: HTMLImageElement, name: string, mime: string): Promise<void> => {
    if (!actions || img.dataset.lazyLoaded === "1" || img.dataset.lazyLoading === "1") return;
    img.dataset.lazyLoading = "1";
    try {
      const url = await loadImageUrl(name, mime, { request: (target) => actions.fetchAttachmentBytes(target) });
      img.src = url;
      img.dataset.lazyLoaded = "1";
      delete img.dataset.lazyError;
      img.classList.remove("msg-image--blank", "msg-image--error");
    } catch {
      // 失败保留占位（LQIP/灰块），点一下重试。
      img.dataset.lazyError = "1";
      img.classList.add("msg-image--error");
    } finally {
      delete img.dataset.lazyLoading;
    }
  };

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const img = entry.target as HTMLImageElement;
          observer.unobserve(img);
          const name = img.dataset.lazyImage;
          if (name) void loadLazyImage(img, name, img.dataset.lazyImageMime || "image/jpeg");
        }
      },
      // 提前约一屏开始拉：滚到跟前通常已经就位，不出现「空白追着滚」。
      { root, rootMargin: "400px 0px" },
    );
    imageObserverRef.current = observer;
    return () => {
      observer.disconnect();
      imageObserverRef.current = null;
    };
  }, [actions]);

  // 消息集合变化后把新出现的懒加载图纳入观察（已加载/已观察的跳过）。
  useEffect(() => {
    const root = scrollRef.current;
    const observer = imageObserverRef.current;
    if (!root || !observer) return;
    root.querySelectorAll<HTMLImageElement>("img.msg-image--lazy").forEach((img) => {
      if (img.dataset.lazySeen === "1" || img.dataset.lazyLoaded === "1") return;
      img.dataset.lazySeen = "1";
      observer.observe(img);
    });
  }, [view.messages, view.streaming]);

  /** 图片/视频点击 → 全屏预览。事件委托在滚动容器上：不用把回调穿进 Message/Block，
   *  以后任何地方再渲染 msg-image / msg-video 也自动生效。 */
  /**
   * 多图九宫格点开：把**整组**图交给预览器（所以能左右翻着看完全部）。
   * 这里不带字节：预览器按 `name` 去拉（图片缓存命中时几乎瞬时）。
   */
  const openImageGrid = (blocks: ViewBlock[], startIndex: number) => {
    const items = blocks.map((block) => ({
      src: "",
      name: block.thumb || block.key || "",
      mime: block.thumb ? "image/jpeg" : block.mimeType || "image/jpeg",
    }));
    if (!items.length) return;
    setPreview({ items, index: Math.max(0, Math.min(startIndex, items.length - 1)) });
  };

  const handleImageClick = (e: React.MouseEvent) => {
    const target = e.target;
    if (target instanceof HTMLImageElement && target.classList.contains("msg-image")) {
      // 上次拉取失败 → 这次点击当作重试（不要弹出一个还没有画面的预览）。
      if (target.dataset.lazyError === "1" && target.dataset.lazyImage) {
        void loadLazyImage(target, target.dataset.lazyImage, target.dataset.lazyImageMime || "image/jpeg");
        return;
      }
      // 点开 = 看原图：这里只给当前画面（缩略图/LQIP），原图由预览器按 key 拉回来替换。
      // 原图故意不进 image-cache：一张几 MB，塞进去会把整屏缩略图挤掉。
      setPreview({
        items: [
          {
            src: target.currentSrc || target.src,
            key: target.dataset.lazyOriginal || undefined,
            mime: target.dataset.lazyOriginalMime || "image/jpeg",
          },
        ],
        index: 0,
      });
      return;
    }
    // agent 递交的文件卡片 → 按需拉字节并下载（不缓存 URL，见 downloadLazyFile 的注释）。
    const fileCard = target instanceof HTMLElement ? target.closest<HTMLElement>(".msg-file-card") : null;
    if (fileCard?.dataset.downloadFile) {
      void downloadLazyFile(
        fileCard.dataset.downloadFile,
        fileCard.dataset.downloadName || "附件",
        fileCard.dataset.downloadMime || "application/octet-stream",
      );
      return;
    }
    // 视频框点击 → 直接全屏播（飞书式）。从框里的 <video> 取 src（不把 data URL 再塞一份进
    // DOM 属性——一段 3MB 视频的 base64 复制到属性里是实打实的内存与解析开销）。
    if (target instanceof HTMLElement && target.closest(".msg-video-card")) {
      const lazy = target.closest<HTMLElement>(".msg-video-card--lazy");
      // 懒加载卡片（快照里只有占位，没有字节）：点开才按需拉。
      if (lazy?.dataset.lazyVideo) {
        void openLazyVideo(lazy.dataset.lazyVideo, lazy.dataset.lazyMime || "video/mp4");
        return;
      }
      const poster = target.closest(".msg-video-card")?.querySelector("video");
      // 去掉促帧用的 #t=0.1，全屏播放从 0 开始。
      if (poster?.src) setVideoPreviewSrc(poster.src.split("#")[0]);
    }
  };

  /**
   * 点开大视频：按需把字节拉回来（附件不再随快照下发）→ 拉完直接全屏播。
   *
   * 单片几百 KB、一个几十 MB 的视频要几十片，所以必须有进度与取消：否则弱网下用户
   * 只能盯着一个没有任何反馈的深色框（真机反馈里最容易被当成“卡死”的形态）。
   * 拉失败就退化成卡片上的提示——附件被清理（NOT_FOUND）是预期内的一种结局。
   */
  const openLazyVideo = async (name: string, mimeType: string): Promise<void> => {
    if (!actions || lazyVideo) return;
    lazyAbortRef.current?.abort();
    const controller = new AbortController();
    lazyAbortRef.current = controller;
    setLazyVideo({ name, loaded: 0, total: 0 });
    try {
      // 先试**直连**（P1）：URL 直接喂给 <video>，原生 Range、可 seek、边下边播。
      const directUrl = await requestDirectPlaybackUrl(actions, name, mimeType);
      if (directUrl) {
        setLazyVideo(null);
        setVideoPreviewSrc(directUrl);
        return;
      }
      // 回落：中继分片（拉完才能播，但离线主机也能工作）。
      const url = await actions.fetchAttachmentUrl(name, mimeType, {
        signal: controller.signal,
        onProgress: (loaded, total) => setLazyVideo({ name, loaded, total }),
      });
      setLazyVideo(null);
      setVideoPreviewSrc(url);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setLazyVideo({
        name,
        loaded: 0,
        total: 0,
        error: message.includes("NOT_FOUND") ? "附件已不可用（可能已被清理）" : `获取失败：${message}`,
      });
    } finally {
      lazyAbortRef.current = null;
    }
  };

  /**
   * 点文件卡片：把字节拉回来，再交给浏览器下载。
   *
   * 与懒加载视频共用取字节那一套（中继分片 + 进度 + 取消），但**故意不走直连 URL**：
   * 跨域链接上的 `download` 属性会被浏览器忽略（变成直接导航），文件名也就由不了我们——
   * 而这条链路存在的意义之一就是把 64 位哈希名换成用户看得懂的名字。拉成 Blob 后同源，
   * 两件事都成立，代价是必须先下完整段（文件本来就是要整份拿走的）。
   */
  const downloadLazyFile = async (name: string, filename: string, mimeType: string): Promise<void> => {
    if (!actions || fileFetch) return;
    fileAbortRef.current?.abort();
    const controller = new AbortController();
    fileAbortRef.current = controller;
    setFileFetch({ name, loaded: 0, total: 0 });
    try {
      const url = await actions.fetchAttachmentUrl(name, mimeType, {
        signal: controller.signal,
        onProgress: (loaded, total) => setFileFetch({ name, loaded, total }),
      });
      // objectURL 已在 lib/attachment-fetch.ts 的 LRU 里（上限 2），这里不能 revoke。
      const a = document.createElement("a");
      a.href = url;
      a.download = filename || "附件";
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setFileFetch(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFileFetch({
        name,
        loaded: 0,
        total: 0,
        error: message.includes("NOT_FOUND") ? "附件已不可用（可能已被清理）" : `下载失败：${message}`,
      });
    } finally {
      fileAbortRef.current = null;
    }
  };

  // 卸载（切会话 / 关页面）时放弃在途的拉取：objectURL 与分片循环都不该在后台悬着。
  useEffect(
    () => () => {
      lazyAbortRef.current?.abort();
      fileAbortRef.current?.abort();
    },
    [],
  );

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setAtBottom(true);
  };

  /** 共享发送路径：乐观回显 + actions.send；失败时撤气泡、内容还回输入框。
   *  （真机反馈：等主机 ACK 才清空，点完要卡五六秒才有动静——先上屏再走网络。） */
  const dispatch = async (text: string, images: CompressedImage[], picked: PickedFile[], mode: SendMode, clips: PickedVideo[] = []): Promise<void> => {
    if (!actions) return;
    const echoId = onEcho?.({ text, images: images.length ? images : undefined, fileCount: picked.length, videos: clips.length ? clips : undefined }) || "";
    setDraft("");
    setAttachments([]);
    setFiles([]);
    setVideos([]);
    setSending(true);
    setAtBottom(true); // 回显的消息要立刻可见（自动滚底 effect 会跟着 messages 变化跑）
    try {
      // 兜底：重连后可能漏掉订阅（主机按 connectionId 记订阅，断了就没了），
      // 那样主机会把本次回合的**所有**事件静默丢弃（diag: remote-pub … subs=0）。
      // 已订阅时是纯本地判断、零往返；失败也不阻断发送。
      await onEnsureSubscribed?.().catch(() => { /* 兜底失败不阻断发送 */ });
      await actions.send(
        text,
        mode,
        images.length ? images : undefined,
        picked.length ? picked.map((f) => ({ name: f.name, mimeType: f.mimeType, data: f.data })) : undefined,
        clips.length ? clips : undefined,
      );
      // 状态滞后窗口：主机实际在跑 → 它已把本条回退成 followUp 排队（queuedAs）。
      // 回显气泡保留即可——pi 投递后真实 user entry 到达会按文本对账转正，无需额外提示。
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 发送失败：撤掉占位气泡并把内容还回输入框，别让用户丢字。
      if (echoId) onEchoDrop?.(echoId);
      setDraft(text);
      setAttachments(images);
      setFiles(picked);
      setVideos(clips);
      setSendError(message.startsWith("THREAD_BUSY") ? "该会话正被其他设备操作，请稍后再试。" : `发送失败：${message}`);
    } finally {
      setSending(false);
    }
  };

  const doSend = async () => {
    if (!actions || sending) return;
    const text = draft;
    const images = attachments;
    const picked = files;
    const clips = videos;
    if (!text.trim() && !images.length && !picked.length && !clips.length) return;
    setSendError(null);

    // 运行中：先本地暂存为「待处理后续」（与桌面端同语义——streaming 时回车是排队，
    // 不是立即发送；要插入用横幅上的 ⚡）。已有一条暂存时，本条直接 followUp 进 pi 队列。
    if (running) {
      if (!pendingFu) {
        setPendingFu({ text: text.trim(), images, files: picked, videos: clips });
        setDraft("");
        setAttachments([]);
        setFiles([]);
        setVideos([]);
        return;
      }
      void dispatch(text, images, picked, "followUp", clips);
      return;
    }

    // 空闲：照常 prompt。
    void dispatch(text, images, picked, "prompt", clips);
  };

  /** settle（running true→false）：自动投递暂存内容。 */
  const flushPending = async () => {
    if (!actions || !pendingFu) return;
    const p = pendingFu;
    setPendingFu(null);
    await dispatch(p.text, p.images, p.files, "prompt", p.videos);
  };

  /** ⚡ 立即插入：打断当前回合马上处理（steer）。 */
  const sendPendingSteering = async () => {
    if (!actions || !pendingFu) return;
    const p = pendingFu;
    setPendingFu(null);
    await dispatch(p.text, p.images, p.files, "steer", p.videos);
  };

  /** ✎ 取回输入框重新编辑。 */
  const reEditPending = () => {
    if (!pendingFu) return;
    setDraft(pendingFu.text);
    setAttachments(pendingFu.images);
    setFiles(pendingFu.files);
    setVideos(pendingFu.videos);
    setPendingFu(null);
    inputRef.current?.focus();
  };

  // settle → 自动投递暂存内容（effect 在 running 变化那一帧读最新 pendingFu）。
  const prevRunningRef = useRef(running);
  useEffect(() => {
    if (prevRunningRef.current && !running) void flushPending();
    prevRunningRef.current = running;
  }, [running]); // eslint-disable-line react-hooks/exhaustive-deps

  const doAbort = async () => {
    if (!actions || sending) return;
    setSendError(null);
    try {
      await actions.abort();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(message.startsWith("THREAD_BUSY") ? "该会话正被其他设备操作，无法停止。" : `停止失败：${message}`);
    }
  };

  /** choices 面板发送 + 乐观回显；失败时撤掉占位气泡并抛错，面板保留草稿供重发。
   *  路由与桌面端 sendPrompt 完全一致（store.ts）：agent 在跑 → followUp（排队到回合
   *  结束再投递，不打断当前任务）；空闲 → prompt（立即开回合）。裸 followUp 发到空闲
   *  会话只会进 pi 的队列干等下一个回合——真机实测「点发送没反应」就是这个。 */
  const sendChoice = useMemo(() => {
    if (!actions) return undefined;
    return async (text: string): Promise<void> => {
      const echoId = onEcho?.({ text }) || "";
      try {
        await actions.send(text, running ? "followUp" : "prompt");
      } catch (error) {
        if (echoId) onEchoDrop?.(echoId);
        throw error;
      }
    };
  }, [actions, onEcho, onEchoDrop, running]);

  // ---- T2: image attachments -------------------------------------------------

  const pickImages = (source: "camera" | "album") => {
    setAttachMenuOpen(false);
    if (attachments.length >= 3) return;
    const input = source === "camera" ? cameraInputRef.current : albumInputRef.current;
    if (!input) return;
    // Reset so picking the same file again still fires change.
    input.value = "";
    void input.click();
  };

  /** 任意文件（PDF/日志/压缩包…）：原样 base64 上传，主机落盘后交给 agent 自己读。 */
  const pickFiles = () => {
    setAttachMenuOpen(false);
    if (files.length >= MAX_FILES) return;
    const input = fileInputRef.current;
    if (!input) return;
    input.value = "";
    void input.click();
  };

  /** 视频（最多 1 个，走 videos 通道 → 两端都能直接播放）。 */
  const pickVideo = () => {
    setAttachMenuOpen(false);
    const input = videoInputRef.current;
    if (!input) return;
    input.value = "";
    void input.click();
  };

  /**
   * 准备一个视频附件：**优先直连上传**（P1，可到 128MB，消息里零字节），
   * 不可用才回落内联（≤3MB）。
   *
   * 为什么先直连：内联天花板是 8MB 内层 envelope（单文件 ~6MB，再扣封面额度）；
   * 直连走后只带名字。直连不可用（主机不在 tailnet / 未开通转发 / 浏览器拦混合内容）
   * 时小文件照旧内联，大文件给一句能归因的错（而不是隐形的 PAYLOAD_TOO_LARGE）。
   */
  const prepareVideo = async (file: File, mimeType: string): Promise<void> => {
    setVideoUpload({ name: file.name || "视频", loaded: 0, total: file.size });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // 首帧封面（抽不到就只发视频本体：接收端退化成深色卡片，不影响可播性）。
      const poster = await extractVideoPoster(file).catch(() => null);
      if (actions) {
        const direct = await uploadVideoDirect(
          actions,
          { file, bytes, mimeType, poster },
          (loaded, total) => setVideoUpload({ name: file.name || "视频", loaded, total }),
        );
        if (direct) {
          setVideos([
            {
              mimeType,
              data: "",
              size: bytes.byteLength,
              storedName: direct.storedName,
              // 封面已随上传 POST 给主机（失败也不影响）；仍随消息带一份作兜底——主机侧是幂等写入。
              ...(poster ? { poster: poster.data, posterMimeType: poster.mimeType } : {}),
            },
          ]);
          return;
        }
      }
      if (file.size > MAX_VIDEO_BYTES) {
        setSendError(
          `视频太大：${formatSize(file.size)}。直连上传不可用（需主机在线且已开通附件直连转发），内联上限只有 ${Math.round(MAX_VIDEO_BYTES / 1_000_000)}MB——请检查主机的 Tailscale 后重试。`,
        );
        return;
      }
      // 回落：内联上传（受 8MB 内层 envelope 与单文件上限约束）。
      setVideos([
        {
          mimeType,
          data: arrayBufferToBase64(bytes.buffer as ArrayBuffer),
          size: file.size,
          ...(poster ? { poster: poster.data, posterMimeType: poster.mimeType } : {}),
        },
      ]);
    } finally {
      setVideoUpload(null);
    }
  };

  /** 单个视频文件 → 专用通道（picker / 拖拽 / 粘贴共用）。 */
  const handleVideoFile = async (file: File) => {
    const browserType = file.type || "";
    if (browserType && !/^video\//.test(browserType)) {
      setSendError(`只支持视频文件（实际：${browserType}）`);
      return;
    }
    try {
      // 包成 video/mp4 而不是空 mime：主机会拒掉非 video/* 的请求（INVALID_REQUEST）。
      await prepareVideo(file, browserType || "video/mp4");
    } catch (error) {
      setSendError(`视频读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const onVideoPicked = async (list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    setSendError(null);
    await handleVideoFile(file);
  };

  const onFilesPicked = async (picked: File[]) => {
    if (!picked.length) return;
    for (const file of picked) {
      // 图片走压缩通道（模型直接看图）；其余原样上传。
      if (file.type.startsWith("image/")) {
        if (attachments.length >= 3) continue;
        try {
          const image = await compressImageFile(file);
          setAttachments((prev) => (prev.length >= 3 ? prev : [...prev, image]));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setSendError(`图片处理失败：${message}`);
        }
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        setSendError(`文件过大：${file.name}（上限 ${Math.round(MAX_FILE_BYTES / 1_000_000)}MB）`);
        continue;
      }
      try {
        const data = arrayBufferToBase64(await file.arrayBuffer());
        // 视频走📎「文件」通道时也会被主机当成视频附件（按扩展名识别），所以封面同样要抽：
        // 不抽的话别人看到的就是一块黑框（虽然仍可点开拉）。
        const poster = looksLikeVideo(file) ? await extractVideoPoster(file).catch(() => null) : null;
        setFiles((prev) =>
          prev.length >= MAX_FILES
            ? prev
            : [
                ...prev,
                {
                  name: file.name || "file",
                  mimeType: file.type || "application/octet-stream",
                  data,
                  size: file.size,
                  ...(poster ? { poster: poster.data, posterMimeType: poster.mimeType } : {}),
                },
              ],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setSendError(`文件读取失败：${message}`);
      }
    }
  };

  /** 拖拽 / 粘贴的统一入口：按类型分通道——图片走压缩、视频优先直连上传、其余 base64。 */
  const addDroppedFiles = async (dropped: File[]) => {
    if (!dropped.length) return;
    setSendError(null);
    const routed = routeDroppedFiles(dropped);
    // 视频走专用通道（直连上传优先，可到 128MB）：只取第一个。
    if (routed.videos.length > 1) setSendError("只支持 1 个视频附件，其余视频已忽略");
    // 超出通道上限的部分会被静默丢弃——给一句能归因的提示（而不是文件凭空消失）。
    const overflow = [
      routed.images.length + attachments.length > 3 ? "图片最多 3 张" : null,
      routed.files.length + files.length > MAX_FILES ? `文件最多 ${MAX_FILES} 个` : null,
    ].filter(Boolean);
    if (overflow.length) setSendError(`${overflow.join("，")}，超出部分已忽略`);
    await onFilesPicked([...routed.images, ...routed.files]);
    const video = routed.videos[0];
    if (video) await handleVideoFile(video);
  };

  // ---- 拖拽 / 粘贴附件（落区=整个聊天窗口；深度计数 + Files 类型守卫，对齐桌面 Composer）----

  /** 只拦截真正携带文件的拖拽——不干扰选中文本等页内其它拖拽。 */
  const isFileDragEvent = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

  const onDragEnter = (e: React.DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setFileDragOver(true);
  };

  const onDragOver = (e: React.DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault(); // 必须 preventDefault 才允许 drop
    e.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = (e: React.DragEvent) => {
    if (!isFileDragEvent(e)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (!dragDepthRef.current) setFileDragOver(false);
  };

  const onDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setFileDragOver(false);
    await addDroppedFiles(Array.from(e.dataTransfer?.files ?? []));
  };

  /** Ctrl+V：剪贴板含文件/图片（截图、资源管理器复制的文件）→ 走附件通道；纯文本照旧。 */
  const onPasteFiles = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    const itemFiles = items
      ? Array.from(items)
          .filter((item) => item.kind === "file" || item.type.toLowerCase().startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file): file is File => !!file)
      : [];
    const pasted = itemFiles.length ? itemFiles : Array.from(e.clipboardData?.files ?? []);
    if (!pasted.length) return;
    e.preventDefault();
    await addDroppedFiles(pasted);
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  // ---- T5: voice input -------------------------------------------------------

  // Release the mic if the view unmounts mid-recording.
  useEffect(() => () => recorderRef.current?.cancel(), []);

  const startVoice = async () => {
    if (recording || transcribing) return;
    setSendError(null);
    let rec: VoiceRecorder | null = null;
    try {
      rec = new VoiceRecorder();
      await rec.start();
      recorderRef.current = rec;
      setRecording(true);
    } catch (error) {
      // Release anything partially acquired — a leaked stream keeps the device
      // busy and makes every retry fail with "Could not start audio source".
      rec?.cancel();
      const message = error instanceof Error ? error.message : String(error);
      setSendError(`无法开始录音：${message}`);
    }
  };

  const stopVoice = async () => {
    const rec = recorderRef.current;
    if (!rec || !recording) return;
    setRecording(false);
    setTranscribing(true);
    setSendError(null);
    try {
      const { audioB64, sampleRate } = await rec.stop();
      recorderRef.current = null;
      if (!actions) throw new Error("连接未就绪");
      const result = await actions.transcribe(audioB64, sampleRate);
      const text = (result.text || "").trim();
      if (!text) {
        setSendError("没有识别到语音内容");
        return;
      }
      setDraft((prev) => (prev ? `${prev} ${text}` : text));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(`语音识别失败：${message}`);
    } finally {
      setTranscribing(false);
    }
  };

  const cancelVoice = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(false);
  };

  const togglePermission = async () => {
    if (!actions || !view.summary) return;
    const next: RemotePermission = view.summary.permission === "sandbox" ? "full" : "sandbox";
    setSendError(null);
    closePop();
    try {
      await actions.setPermission(next); // snapshot update flows back via ThreadSession events
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(message.startsWith("THREAD_BUSY") ? "该会话正被其他设备操作，无法切换权限。" : `切换失败：${message}`);
    }
  };

  /** 选模型：host 校验并返回新快照；无 model_changed 事件，所以本地先更新徽标。 */
  const chooseModel = async (provider: string, modelId: string) => {
    if (!actions || modelBusy) return;
    setModelBusy(true);
    setSendError(null);
    try {
      await actions.setModel(provider, modelId);
      closePop();
      setToast("模型已切换");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(message.startsWith("THREAD_BUSY") ? "该会话正被其他设备操作，无法切换模型。" : `模型切换失败：${message}`);
    } finally {
      setModelBusy(false);
    }
  };

  /**
   * 压缩上下文（桌面端 Composer 里的同名按钮）。
   * 界面状态由 compaction_start/end 事件驱动，用量由主机随后推送的 context_usage
   * 刷新——所以这里不等请求返回就先让按钮转圈，失败时再兜底报错。
   */
  // 交接横幅的秒表：只在等待期间跑（500ms 一刷足够——每秒一帧没必要）。
  useEffect(() => {
    if (handoffStart === null) return;
    setHandoffNow(Date.now());
    const timer = setInterval(() => setHandoffNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [handoffStart]);

  const doHandoff = async () => {
    if (!actions || handoffBusy) return;
    setHandoffBusy(true);
    setHandoffStart(Date.now());
    try {
      const res = await actions.handoff();
      setToast("已生成交接文档，正在打开新会话");
      if (res?.threadId && onOpenThread) onOpenThread(res.threadId);
    } catch (error) {
      setToast(`交接失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setHandoffBusy(false);
      setHandoffStart(null);
    }
  };

  const doCompact = async () => {
    if (!actions || view.compacting) return;
    setSendError(null);
    try {
      await actions.compact();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(
        message.startsWith("THREAD_BUSY")
          ? "该会话正被其他设备操作，无法压缩。"
          : message.startsWith("WRITE_CLAIM_REQUIRED")
            ? "另一个设备正在操作该会话，压缩未执行。"
            : `压缩失败：${message}`,
      );
    }
  };

  /** 压缩结束 → 给一次明确反馈（用量数字随后由 context_usage 刷新）。 */
  const wasCompactingRef = useRef(false);
  useEffect(() => {
    if (wasCompactingRef.current && !view.compacting) setToast("上下文已压缩");
    wasCompactingRef.current = view.compacting;
  }, [view.compacting]);

  /** 选模式：host 应用（权限+思考+行为内容）并广播 config_changed，chip 随之更新。 */
  const chooseMode = async (modeId: string) => {
    if (!actions || modelBusy) return;
    setModelBusy(true);
    setSendError(null);
    try {
      await actions.setMode(modeId);
      closePop();
      setToast("模式已切换");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(
        message.startsWith("THREAD_BUSY")
          ? "该会话正被其他设备操作，无法切换模式。"
          : message.startsWith("MODE_UNAVAILABLE")
            ? "主机上已没有这个模式（可能刚被删除）。"
            : `模式切换失败：${message}`,
      );
    } finally {
      setModelBusy(false);
    }
  };

  const modeLabel = (() => {
    const current = view.taskMode;
    if (!current) return "基线";
    const option = view.availableModes.find((m) => m.id === current);
    return option?.name || current;
  })();

  const modelLabel = (() => {
    const current = view.model;
    if (!current) return "默认模型";
    const option = view.availableModels.find((m) => m.provider === current.provider && m.id === current.id);
    const short = (option?.name || option?.id || current.id).split("/").pop() || current.id;
    return short.length > 18 ? `${short.slice(0, 17)}…` : short;
  })();

  // 上下文用量：口径统一在 lib/context-usage.ts（与桌面端 ring 一致，含压缩后估算回退）。
  const ctx = readContextUsage(view.contextUsage);
  const ctxLabel = ctx.hasValue ? `${Math.round(ctx.percent)}%` : "—";

  return (
    <div
      className={`thread-view ${fileDragOver ? "drop-target" : ""}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDropFiles(e)}
    >
      {/* 工具栏：会话级配置（权限/模式/模型）。返回改用顶部头像按钮，状态/权限文字已去重。 */}
{/* 内容来自本地缓存时的提示（对齐原生 ThreadScreen「离线：显示本地缓存…」）：
          切回来不再白屏，但要知道这眼看到的是旧内容。 */}
      {view.cachedAt !== null && (
        <p className="hint cached-hint">本地缓存（{relTime(view.cachedAt)}）· 正在获取最新内容…</p>
      )}

      {/* 交接进度：主机推 handoff_progress（doc→create→config→prompt）。
          一次交接实测十几秒到一分钟，光把按钮改成「交接中…」等于让人干等
          （2026-10-26 用户反馈：不知道等了多久、也不知道是不是挂了）。 */}
      {handoffStart !== null && (
        <div className="handoff-banner" role="status" aria-live="polite">
          <span className="handoff-spin" aria-hidden="true" />
          <span className="handoff-text">
            {handoffPhaseLabel(view.handoff?.phase)}
            {view.handoff?.docPath && view.handoff.phase !== "doc" ? ` · ${baseName(view.handoff.docPath)}` : ""}
          </span>
          <span className="handoff-elapsed">{formatElapsed(((handoffNow || Date.now()) - (view.handoff?.startedAt ?? handoffStart)) / 1000)}</span>
        </div>
      )}

      {!view.ready ? (
        <p className="hint">加载会话…</p>
      ) : (
        <>
          {/* 定位容器：消息区自己负责滚动，「回到底部」按钮悬浮在它之上，不占高度。 */}
          <div className="thread-scroll-wrap">
            <div className="thread-scroll" ref={scrollRef} onScroll={handleScroll} onClick={handleImageClick}>
              {view.messages.map((message) => (
                <Message
                  key={message.id}
                  message={message}
                  threadId={view.threadId}
                  allMessages={view.messages}
                  onSendChoice={sendChoice}
                  onCopied={(ok) => setToast(ok ? "已复制" : "复制失败")}
                  onOpenImages={openImageGrid}
                  // 面板回填：追加到草稿末尾并聚焦（与桌面端同语义——不代发，不覆盖已输入内容）。
                  onWidgetPrompt={(text) => {
                    setDraft((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text));
                    window.requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                  onWidgetToast={(message) => setToast(message)}
                />
              ))}
              {/* 流式尾也传 threadId（但不传 onSendChoice）：面板要在流式中就渲染成面板
                  （update 帧，边写边长）；choices 由 finalized 规则自己降级成代码块。 */}
              {view.streaming && (
                <Message
                  message={view.streaming}
                  threadId={view.threadId}
                  onWidgetPrompt={(text) => {
                    setDraft((prev) => (prev.trim() ? `${prev.trimEnd()}\n${text}` : text));
                    window.requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                  onWidgetToast={(message) => setToast(message)}
                />
              )}
              {/* prefill 等待占位：覆盖「还没流式消息」与「响应头已到但一个块都没有」两个窗口 */}
              {thinkingActive && <ThinkingPlaceholder key={view.threadId} />}
            </div>
            {!atBottom && view.messages.length > 0 && (
              <button type="button" className="to-bottom" onClick={scrollToBottom} aria-label="回到底部">
                <IconDown />
              </button>
            )}
          </div>

          {/* 错误提示贴着输入框——这里才是手指所在的位置。 */}
          {(sendError || view.errorBanner) && (
            <p className="hint error-text composer-error">{sendError || view.errorBanner}</p>
          )}

          {/* Composer：常驻按钮（附件/录音/停止/发送）。录音不改布局，只改按钮态。 */}
          <div className={`composer ${recording ? "recording" : ""}`}>
            {(attachments.length > 0 || files.length > 0 || videos.length > 0) && (
              <div className="attach-row">
                {attachments.map((attachment, i) => (
                  <span key={i} className="attach-chip">
                    <img src={`data:${attachment.mimeType};base64,${attachment.data}`} alt="附件预览" />
                    <button type="button" className="attach-x" onClick={() => removeAttachment(i)} aria-label="移除图片">×</button>
                  </span>
                ))}
                {videos.map((video, i) => (
                  <span key={`v${i}`} className="attach-chip file" title={`视频 · ${formatSize(video.size)}`}>
                    <span aria-hidden="true">🎬</span>
                    <span className="file-name">视频 · {formatSize(video.size)}</span>
                    <button type="button" className="attach-x" onClick={() => setVideos((prev) => prev.filter((_, index) => index !== i))} aria-label="移除视频">×</button>
                  </span>
                ))}
                {files.map((file, i) => (
                  <span key={`f${i}`} className="attach-chip file" title={`${file.name} · ${formatSize(file.size)}`}>
                    <IconFile />
                    <span className="file-name">{file.name}</span>
                    <button type="button" className="attach-x" onClick={() => removeFile(i)} aria-label="移除文件">×</button>
                  </span>
                ))}
              </div>
            )}

            {pendingFu && (
              <div className="pending-fu">
                <div className="pf-main">
                  <div className="pf-label">
                    <span className="pf-dot" />
                    待处理后续
                    <span className="pf-sub">· 当前任务完成后自动发送</span>
                  </div>
                  {pendingFu.text ? (
                    <div className="pf-text">{pendingFu.text}</div>
                  ) : (
                    <div className="pf-text">{`${pendingFu.images.length + pendingFu.files.length + pendingFu.videos.length} 个附件`}</div>
                  )}
                </div>
                <div className="pf-actions">
                  <button type="button" className="pf-btn" title="重新编辑" aria-label="重新编辑" onClick={reEditPending}>
                    <IconEdit />
                  </button>
                  <button
                    type="button"
                    className="pf-btn steer"
                    title="立即插入上下文执行"
                    aria-label="立即插入"
                    onClick={() => void sendPendingSteering()}
                  >
                    <IconZap />
                  </button>
                </div>
              </div>
            )}

            <textarea
              ref={inputRef}
              className="composer-input"
              value={draft}
              placeholder={
                recording ? "正在录音…点麦克风结束并转文字" : running ? "输入插话…发送后排队，任务完成时自动发出" : "描述你的任务…"
              }
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onPaste={(e) => void onPasteFiles(e)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void doSend();
                }
              }}
            />
            <div className="composer-row">
              {recording ? (
                // 录音中：左取消、右结束（微信式：同一位置再点一下即完成）
                <button type="button" className="icon-btn" onClick={cancelVoice} disabled={transcribing} aria-label="取消录音">
                  <IconX />
                </button>
              ) : (
                <button
                  type="button"
                  className={`icon-btn ${attachMenuOpen ? "active" : ""}`}
                  onClick={() => setAttachMenuOpen((open) => !open)}
                  disabled={(attachments.length >= 3 && files.length >= MAX_FILES) || sending}
                  aria-label="添加附件"
                >
                  <IconPlus />
                </button>
              )}
              {attachMenuOpen && !recording && (
                <div className="attach-menu">
                  <button type="button" onClick={() => pickImages("camera")}>📷 拍照</button>
                  <button type="button" onClick={() => pickImages("album")}>🖼️ 相册</button>
                  <button type="button" onClick={() => pickVideo()}>🎬 视频（≤3MB）</button>
                  <button type="button" onClick={() => pickFiles()}>📎 文件</button>
                </div>
              )}
                            <button
                type="button"
                className={`cfg-chip${pop === "env" ? " open" : ""}`}
                onClick={(event) => togglePop("env", event.currentTarget)}
                aria-expanded={pop === "env"}
                aria-haspopup="dialog"
                title="任务模式与权限"
              >
                <IconSpark />
                <span className="cfg-chip-fixed">{modeLabel}</span>
                <span className="cfg-chip-alt">
                  <span className="cfg-chip-sep" aria-hidden="true">·</span>
                  <IconLock />
                  <span className="cfg-chip-fixed">{view.summary?.permission === "sandbox" ? "沙盒" : "完整"}</span>
                </span>
              </button>
                            <button
                type="button"
                className={`cfg-chip ctx ${ctx.hasValue ? ctx.band : ""}${pop === "runtime" ? " open" : ""}`}
                onClick={(event) => togglePop("runtime", event.currentTarget)}
                aria-expanded={pop === "runtime"}
                aria-haspopup="dialog"
                title="上下文用量与模型"
              >
                <IconGauge />
                <span className="cfg-chip-fixed">{ctxLabel}</span>
                <span className="cfg-chip-alt">
                  <span className="cfg-chip-sep" aria-hidden="true">·</span>
                  <IconModel />
                  <span className="cfg-chip-text">{modelBusy ? "切换中…" : modelLabel}</span>
                </span>
              </button>
              <span className="composer-spacer" />
              <button
                type="button"
                className={`icon-btn mic ${recording ? "live" : ""} ${transcribing ? "busy" : ""}`}
                onClick={() => (recording ? void stopVoice() : void startVoice())}
                disabled={transcribing || sending}
                aria-label={recording ? "结束录音并转文字" : "语音输入"}
              >
                {transcribing ? <span className="spinner" /> : recording ? <IconWave /> : <IconMic />}
              </button>
              {running && !recording && (
                <button type="button" className="send-btn stop" onClick={() => void doAbort()} disabled={sending} aria-label="停止">
                  <IconStop />
                </button>
              )}
              {!recording && (
                <button
                  type="button"
                  className={`send-btn primary ${running ? "steer" : ""}`}
                  onClick={() => void doSend()}
                  disabled={sending || (!draft.trim() && !attachments.length && !files.length && !videos.length)}
                  aria-label={running ? (pendingFu ? "再排一条" : "存为待处理后续") : "发送"}
                >
                  <IconSend />
                </button>
              )}
            </div>

            {/* Hidden pickers: album (multi) + camera (single, rear) + 任意文件。 */}
            <input ref={albumInputRef} type="file" accept="image/*" multiple hidden onChange={(e) => void onFilesPicked(Array.from(e.target.files ?? []))} />
            <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFilesPicked(Array.from(e.target.files ?? []))} />
            <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => void onFilesPicked(Array.from(e.target.files ?? []))} />
            <input ref={videoInputRef} type="file" accept="video/*" hidden onChange={(e) => void onVideoPicked(e.target.files)} />
          </div>
        </>
      )}

      {/* 底部抽屉：权限 / 模型（会话级配置只在这里改，不占消息区）。 */}
      {/* 环境弹层：任务模式 + 权限。由 composer 的 [模式·权限] chip 打开。 */}
      {pop === "env" && (
        <Popover anchor={popAnchor} prefer="up" onClose={closePop} labelledBy="pop-env-title">
          <div className="pop-title" id="pop-env-title">任务模式</div>
          <p className="pop-note">模式同时决定权限与思考等级，并可能注入行为指令（如迭代/调研）。</p>
          {view.availableModes.length === 0 ? (
            <p className="pop-note">主机未上报可选模式列表。</p>
          ) : (
            <div className="pop-list">
              <button
                type="button"
                className={`pop-item ${view.taskMode ? "" : "on"}`}
                disabled={modelBusy}
                onClick={() => void chooseMode("")}
              >
                <span className="pop-item-main">
                  基线
                  <em className="pop-tag">不注入</em>
                </span>
                {view.taskMode ? null : <IconCheck />}
              </button>
              {view.availableModes.map((option) => {
                const active = view.taskMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`pop-item ${active ? "on" : ""}`}
                    disabled={modelBusy}
                    onClick={() => void chooseMode(option.id)}
                  >
                    <span className="pop-item-main">
                      {option.name}
                      {option.summary && <em className="pop-tag">{option.summary}</em>}
                    </span>
                    {active && <IconCheck />}
                  </button>
                );
              })}
            </div>
          )}

          <div className="pop-title">权限级别</div>
          <p className="pop-note">沙盒：写文件/执行命令前需要你批准；完整：不再逐条询问。</p>
          <div className="pop-list">
            <button
              type="button"
              className={`pop-item ${view.summary?.permission === "sandbox" ? "on" : ""}`}
              onClick={() => void togglePermission()}
            >
              <span className="pop-item-main">沙盒（逐条批准）</span>
              {view.summary?.permission === "sandbox" && <IconCheck />}
            </button>
            <button
              type="button"
              className={`pop-item ${view.summary?.permission === "full" ? "on" : ""}`}
              onClick={() => void togglePermission()}
            >
              <span className="pop-item-main">完整权限（不询问）</span>
              {view.summary?.permission === "full" && <IconCheck />}
            </button>
          </div>
        </Popover>
      )}

      {/* 运行时弹层：上下文用量 → 压缩 → 模型 → 交接，由 [用量·模型] chip 打开。
         这四件事同一族（这个会话现在用什么、还剩多少），合成一个弹层；
         模型列表可能十几项，Popover 自带 max-height + 内部滚动，不再铺满半屏。
         「交接新对话」原来是一条顶部 chip，低频动作不配占首屏一行，收在这里。 */}
      {pop === "runtime" && (
        <Popover anchor={popAnchor} prefer="up" onClose={closePop} labelledBy="pop-runtime-title">
          <div className="pop-title" id="pop-runtime-title">上下文用量</div>
          {ctx.hasValue ? (
            <>
              <div className={`ctx-bar ${ctx.band}`}>
                <span style={{ width: `${Math.max(2, ctx.percent)}%` }} />
              </div>
              <div className="ctx-numbers">
                <span>
                  {formatTokens(ctx.used)} / {formatTokens(ctx.total)} tokens
                </span>
                <span className={`ctx-pct ${ctx.band}`}>{ctx.percent.toFixed(1)}%</span>
              </div>
              {ctx.isEstimate && <p className="pop-note">压缩后的估算值——下次回复后更新为实际值。</p>}
            </>
          ) : (
            <p className="pop-note">主机还没上报这个会话的上下文用量（模型未知或会话太新）。</p>
          )}
          <p className="pop-note">
            ≥60% 就该压缩：把早期对话总结成摘要，腾出窗口又不丢关键信息。
            {view.compacting ? "（正在压缩…）" : ""}
          </p>
          <div className="pop-list">
            <button
              type="button"
              className="pop-item"
              disabled={!actions || view.compacting || view.running}
              onClick={() => void doCompact()}
            >
              <span className="pop-item-main">
                {view.compacting ? "压缩中…" : "压缩上下文"}
                <em className="pop-tag">
                  {view.running ? "回合进行中" : view.compacting ? "请稍候" : "压缩后自动刷新用量"}
                </em>
              </span>
              {view.compacting ? <span className="spinner" /> : null}
            </button>
          </div>

          <div className="pop-title">选择模型</div>
          {view.availableModels.length === 0 ? (
            <p className="pop-note">主机未上报可选模型列表。</p>
          ) : (
            <div className="pop-list">
              {view.availableModels.map((option) => {
                const active = view.model?.provider === option.provider && view.model?.id === option.id;
                return (
                  <button
                    key={`${option.provider}/${option.id}`}
                    type="button"
                    className={`pop-item ${active ? "on" : ""}`}
                    disabled={modelBusy}
                    onClick={() => void chooseModel(option.provider, option.id)}
                  >
                    <span className="pop-item-main">
                      {option.name || option.id}
                      {option.reasoning && <em className="pop-tag">思考</em>}
                    </span>
                    {active && <IconCheck />}
                  </button>
                );
              })}
            </div>
          )}

        </Popover>
      )}

      {/* 交接新对话：按钮出现在顶栏右上角，但调用、handoffBusy、进度横幅仍然留在本组件。
         用 portal 而不是把逻辑搬到 App：搬过去要复制 actions.handoff() + 成功/失败提示 +
         打开新会话这一整套，两处维护同一个动作迟早分叉。 */}
      {headerSlot &&
        createPortal(
          <button
            type="button"
            className="header-act"
            onClick={() => void doHandoff()}
            disabled={handoffBusy || !actions}
            aria-label={handoffBusy ? "交接中…" : "交接新对话"}
            title={handoffBusy ? "交接中…" : "用当前会话的模型写交接文档，并开一个新会话"}
          >
            {handoffBusy ? <span className="spinner" /> : <Handoff size={16} />}
          </button>,
          headerSlot,
        )}

      {toast && <div className="toast">{toast}</div>}

      {/* 视频直连上传进度（P1）：几十 MB 上传必须有反馈，否则用户以为卡死。 */}
      {videoUpload && (
        <div className="video-fetch" role="status" aria-live="polite">
          <span className="vf-text">
            正在上传视频 {videoUpload.name}
            {videoUpload.total > 0 ? ` ${Math.min(99, Math.floor((videoUpload.loaded / videoUpload.total) * 100))}%` : "…"}
            {videoUpload.total > 0 ? `（${formatSize(videoUpload.loaded)} / ${formatSize(videoUpload.total)}）` : ""}
          </span>
        </div>
      )}

      {/* agent 递交的文件：拉字节的进度与取消（几十 MB 也得有反馈，照视频那一套）。 */}
      {fileFetch && (
        <div className="video-fetch" role="status" aria-live="polite">
          {fileFetch.error ? (
            <>
              <span className="vf-text">{fileFetch.error}</span>
              <button type="button" className="vf-cancel" onClick={() => setFileFetch(null)}>
                知道了
              </button>
            </>
          ) : (
            <>
              <span className="vf-text">
                正在下载文件
                {fileFetch.total > 0 ? ` ${Math.min(99, Math.floor((fileFetch.loaded / fileFetch.total) * 100))}%` : "…"}
                {fileFetch.total > 0 ? `（${formatSize(fileFetch.loaded)} / ${formatSize(fileFetch.total)}）` : ""}
              </span>
              <button
                type="button"
                className="vf-cancel"
                onClick={() => {
                  fileAbortRef.current?.abort();
                  setFileFetch(null);
                }}
              >
                取消
              </button>
            </>
          )}
        </div>
      )}

      {/* 大视频按需拉取：进度 + 取消（拉的是附件字节，几十 MB 也要有反馈）。 */}
      {lazyVideo && (
        <div className="video-fetch" role="status" aria-live="polite">
          {lazyVideo.error ? (
            <>
              <span className="vf-text">{lazyVideo.error}</span>
              <button type="button" className="vf-cancel" onClick={() => setLazyVideo(null)}>
                知道了
              </button>
            </>
          ) : (
            <>
              <span className="vf-text">
                正在获取视频
                {lazyVideo.total > 0 ? ` ${Math.min(99, Math.floor((lazyVideo.loaded / lazyVideo.total) * 100))}%` : "…"}
                {lazyVideo.total > 0 ? `（${formatSize(lazyVideo.loaded)} / ${formatSize(lazyVideo.total)}）` : ""}
              </span>
              <button
                type="button"
                className="vf-cancel"
                onClick={() => {
                  lazyAbortRef.current?.abort();
                  setLazyVideo(null);
                }}
              >
                取消
              </button>
            </>
          )}
        </div>
      )}

      {/* 图片全屏预览（z-index 高于审批卡/抽屉——打开时它就是最上层） */}
      {preview && (
        <ImagePreview
          items={preview.items}
          index={preview.index}
          actions={actions}
          onIndex={(index) => setPreview((prev) => (prev ? { ...prev, index } : prev))}
          onClose={() => setPreview(null)}
        />
      )}
      {videoPreviewSrc && <VideoPreview src={videoPreviewSrc} onClose={() => setVideoPreviewSrc(null)} />}

      {/* S6.3 approval card (full-screen, above everything) */}
      {view.pendingUi && <ApprovalCard request={view.pendingUi} busy={uiBusy} error={uiError} onRespond={onRespondUi} />}
    </div>
  );
}
