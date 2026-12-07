import { create } from "zustand";
import type {
  AppConfig,
  AppRuntime,
  AppStoreEntry,
  ArchivedThread,
  AutomationTask,
  ComposerDraft,
  ContentBlock,
  ExtUiRequest,
  FileNode,
  McpServerInfo,
  MessagingState,
  WeChatMessagingState,
  ModelInfo,
  PendingFollowUp,
  PendingQuote,
  PermissionLevel,
  PromptAttachment,
  PluginPackage,
  PreviewTab,
  ProjectSummary,
  SkillInfo,
  SkillHubSkill,
  TaskModeDef,
  ThreadState,
  Toast,
  TodoItem,
  ToolRun,
  TrashEntry,
  ViewAttachment,
  ViewMessage,
} from "./lib/types";
import { normalizeTaskModes, resolveDefaultTaskMode, taskModeName } from "./lib/task-modes";
import { cleanOutput, extensionsAlreadyLatest, hasLibuvAssertion, lastLine, stripAnsi } from "./lib/update";
import { playCompletionChime } from "./lib/sound";
import { speakMessage } from "./lib/tts";
import { parseSkillBlock } from "./lib/skill-block";
import { reasoningLevelLabel } from "./lib/reasoning";
import { stripImageDimensionNotes, stripImageHints } from "../../shared/image-notes";
import type { ChoiceAnswer } from "./lib/choice-block";
export type { ParsedSkillBlock } from "./lib/skill-block";

/* ------------------------------------------------------------------ *
 * Pure helpers
 * ------------------------------------------------------------------ */

let _c = 0;
const uid = () => `${Date.now().toString(36)}-${(_c++).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export interface ParsedUserMessage {
  text: string;
  attachments: ViewAttachment[];
}

/**
 * 应用内确认框的一问（由 {@link ConfirmDialog} 统一渲染）。
 *
 * 为什么不用原生 `window.confirm`：在 Electron/Windows 上弹原生模态后，
 * 关掉对话框会出现输入框夺不回鼠标焦点的问题（用户反馈「批准后无法输入」，
 * 见 MemoryPoolTab 的原注释）。删除 / 卸载 / 放弃未保存改动等破坏性操作以
 * 前散落地用了 8 处原生 confirm，现在统一走这里。
 */
export interface ConfirmAsk {
  title: string;
  /** 正文，支持 `\n` 换行。 */
  body?: string;
  /** 确认按钮文案；不给则按 danger 取默认值。 */
  confirmLabel?: string;
  cancelLabel?: string;
  /** true = 不可逆操作（删除 / 卸载），确认按钮用危险色。 */
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

/**
 * File attachments and conversation quotes are supplied to Pi as internal
 * text envelopes because the runtime accepts images but not local file paths.
 * Keep those envelopes out of the user bubble and turn them into the
 * attachment metadata the renderer can display beside the user's text.
 */
export function parseUserMessage(text: string): ParsedUserMessage {
  // pi 的图片缩放注解（[Image: original …]）是给模型算坐标用的机器文本：留在可见
  // 文本里既污染气泡，又会让「乐观回显 vs 主机回显」的文本对账失配 → 消息上屏两次。
  const normalized = stripImageDimensionNotes((text || "").replace(/\r\n/g, "\n"));
  const attachments: ViewAttachment[] = [];
  // <file …/> | <file …>…</file> | <quote …>…</quote> — the quote block is
  // emitted by buildQuoteEnvelope() (src/main/quote-envelope.ts).
  const envelopeBlock = /<file\b([^>]*?)\/>|<file\b([^>]*)>([\s\S]*?)<\/file>|<quote\b([^>]*)>([\s\S]*?)<\/quote>/gi;
  const readAttribute = (attrs: string, name: string): string | undefined => {
    const match = attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "i"));
    return match?.[1];
  };

  let visible = "";
  let cursor = 0;
  // 是否消费过信封（无论有没有生成附件条目）。
  // 图片走「本体已内联、不生成卡片」分支：不设这个标记的话，attachments 为空会让函数
  // 把原文整体返回 → 气泡里冒出原始 <file …/> 标签（2026-10-19 真机）。
  let consumed = false;
  let match: RegExpExecArray | null;
  while ((match = envelopeBlock.exec(normalized))) {
    if (match[3] !== undefined || match[4] === undefined) {
      // A <file> block (self-closing or with body).
      const attrs = match[1] || match[2] || "";
      const name = readAttribute(attrs, "name");
      // Do not consume arbitrary user-authored <file> markup without the
      // attribute emitted by processAttachments().
      if (!name) continue;

      visible += normalized.slice(cursor, match.index);
      cursor = envelopeBlock.lastIndex;
      consumed = true;
      const attachment: ViewAttachment = { name };
      const path = readAttribute(attrs, "path");
      // 可读名：内容寻址后 name 是 64 位哈希，界面上显示它没有意义（手机/桌面都一样）。
      const label = readAttribute(attrs, "label");
      if (label) attachment.label = label;
      const note = readAttribute(attrs, "note");
      const error = readAttribute(attrs, "error");
      if (path) attachment.path = path;
      if (note) attachment.note = note;
      if (error) attachment.error = error;
      // 媒体引用的 kind（见 main/remote/video-refs.ts 的 mediaRefEnvelope）：
      //   attach="video"（旧式）或 attach="media" kind="image|video|audio|file"。
      // 图片/视频/音频的**本体**已经由快照里的 image/video/audio 块内联渲染，
      // 再叠一张「文件附件」卡片既重复又难看（2026-10-19 真机）——所以它们不进出卡片；
      // 只有真正的文件（kind="file" / 老信封）才保留卡片。
      const mediaKind = readAttribute(attrs, "kind");
      const attach = readAttribute(attrs, "attach");
      if (attach === "video" || mediaKind === "video") {
        attachment.kind = "video";
        attachments.push(attachment);
      } else if (mediaKind === "audio") {
        attachment.kind = "audio";
        attachments.push(attachment);
      } else if (mediaKind === "image") {
        // 图片已经有内联预览，不显示附件卡片
      } else {
        attachments.push(attachment);
      }
    } else {
      // A <quote> block: the body is the quoted passage itself.
      const attrs = match[4] || "";
      const body = String(match[5] || "").trim();
      if (!body) continue;

      visible += normalized.slice(cursor, match.index);
      cursor = envelopeBlock.lastIndex;
      consumed = true;
      const attachment: ViewAttachment = { name: "引用", kind: "quote", note: body };
      const transcript = readAttribute(attrs, "transcript");
      if (transcript) attachment.path = transcript;
      attachments.push(attachment);
    }
  }

  if (!consumed) return { text: normalized, attachments };
  visible += normalized.slice(cursor);
  return { text: visible.trim(), attachments };
}

/** Match the command typed by the user to Pi's expanded skill message. Pi
 * persists/emits the latter, while the renderer shows the former optimistically
 * before the first RPC event arrives. */
function matchesOptimisticUserMessage(optimisticText: string, serverText: string): boolean {
  const normalize = (value: string) => value.replace(/\r\n/g, "\n").trim();
  // 对账前把所有图片注解剥干净（含「图片没能内联」那几条）：主机回显带着注解、
  // 乐观回显不带，只要差一行就永远匹配不上 → 同一条消息上屏两次。
  const visibleServerText = parseUserMessage(stripImageHints(serverText)).text;
  if (normalize(optimisticText) === normalize(visibleServerText)) return true;

  const skill = parseSkillBlock(visibleServerText);
  if (!skill) return false;
  const invocation = normalize(optimisticText).match(/^\/skill:([^\s]+)(?:[ \t]+([\s\S]*))?$/i);
  if (!invocation) return false;

  return (
    invocation[1].toLowerCase() === skill.name.toLowerCase() &&
    normalize(invocation[2] || "") === normalize(skill.userMessage || "")
  );
}

/** Replace Pi's expanded skill envelope with the actual user request for
 * titles and previews. A skill without extra text falls back to its name. */
export function getDisplayUserPrompt(text: string): string {
  const visibleText = parseUserMessage(text).text;
  const skill = parseSkillBlock(visibleText);
  return skill ? skill.userMessage || `skill: ${skill.name}` : visibleText;
}

function mergeServerAttachments(server: ViewAttachment[], optimistic: ViewAttachment[] | undefined): ViewAttachment[] {
  if (!server.length) return optimistic || [];
  if (!optimistic?.length) return server;
  return server.map((attachment, index) => {
    if (attachment.path) return attachment;
    const sameName = optimistic.find((candidate) => candidate.name.toLowerCase() === attachment.name.toLowerCase());
    const fallback = sameName || optimistic[index];
    return fallback ? { ...attachment, path: fallback.path } : attachment;
  });
}

/** Keep automation session titles aligned with the selected UI language,
 * including sessions created before the title was localized. */
export function localizeAutomationThreadTitle(
  sessionName: string | null | undefined,
  language: AppConfig["language"],
): string {
  const name = (sessionName || "").trim();
  // Matches the current prefix (定时任务/Automation) plus the legacy 自动化
  // prefix so sessions created before the rename still localize.
  const match = name.match(/^(?:定时任务|自动化|Automation)\s*[:：]\s*(.+)$/i);
  if (!match) return name;
  return `${language === "zh" ? "定时任务" : "Automation"}: ${match[1].trim()}`;
}

export function getDisplayThreadTitle(
  sessionName: string | null | undefined,
  promptText: string,
  language: AppConfig["language"],
): string {
  const name = localizeAutomationThreadTitle(sessionName, language);
  const prompt = getDisplayUserPrompt(promptText).trim();
  const placeholder = /^(?:new thread|new task|新线程|新建任务)$/i.test(name);
  return name && !placeholder && !/^<skill(?:\s|>)/i.test(name) ? name : prompt;
}

/**
 * Session files come from both the renderer's project scan and the main
 * process. On Windows those sources can disagree on slash direction or leave
 * a trailing separator, which must not make two references to one thread look
 * like different threads.
 */
export function normalizeThreadFile(value: string | null | undefined): string {
  return (value || "")
    .trim()
    .replace(/[\\/]+/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Pi intentionally delays creating a new session's JSONL file until the first
 * assistant message exists. The sidebar is disk-backed, so without this merge
 * a successfully accepted user prompt remains invisible while the agent works.
 *
 * Add live sessions that already contain a user prompt as transient summaries.
 * Once Pi flushes the JSONL, the matching disk summary wins automatically.
 */
function mergeLiveThreadsIntoProjects(
  projects: ProjectSummary[],
  live: Record<string, ThreadState>,
  archivedProjects: string[] = [],
  archivedThreads: ArchivedThread[] = [],
  pinnedProjects: string[] = [],
  pinnedThreads: string[] = [],
  language: AppConfig["language"] = "en",
): ProjectSummary[] {
  const archived = new Set(archivedProjects.map((cwd) => cwd.toLowerCase()));
  const archivedThreadFiles = new Set(archivedThreads.map((thread) => thread.file.toLowerCase()));
  const pinnedProjectSet = new Set(pinnedProjects.map((cwd) => cwd.toLowerCase()));
  const pinnedThreadSet = new Set(pinnedThreads.map((file) => file.toLowerCase()));
  const pinnedProjectRank = new Map(pinnedProjects.map((cwd, index) => [cwd.toLowerCase(), index]));
  const pinnedThreadRank = new Map(pinnedThreads.map((file, index) => [file.toLowerCase(), index]));
  const next = projects.map((project) => ({
    ...project,
    pinned: project.pinned || pinnedProjectSet.has(project.cwd.toLowerCase()),
    threads: project.threads
      .filter((thread) => !archivedThreadFiles.has(thread.file.toLowerCase()))
      .map((thread) => ({
        ...thread,
        title: localizeAutomationThreadTitle(thread.title, language),
        pinned: thread.pinned || pinnedThreadSet.has(thread.file.toLowerCase()),
      })),
  }));
  const byCwd = new Map(next.map((project) => [project.cwd.toLowerCase(), project]));

  for (const [threadId, thread] of Object.entries(live)) {
    if (archived.has(thread.cwd.toLowerCase())) continue;
    const file = thread.sessionFile || threadId;
    if (!file || file.startsWith("opening-") || file.startsWith("boot:")) continue;
    if (archivedThreadFiles.has(file.toLowerCase())) continue;
    const firstUser = thread.messages.find((message) => message.role === "user");
    if (!firstUser) continue;

    let project = byCwd.get(thread.cwd.toLowerCase());
    if (!project) {
      const name = thread.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || thread.cwd;
      project = {
        cwd: thread.cwd,
        name,
        pinned: pinnedProjectSet.has(thread.cwd.toLowerCase()),
        threads: [],
      };
      next.unshift(project);
      byCwd.set(thread.cwd.toLowerCase(), project);
    }
    if (project.threads.some((summary) => summary.file.toLowerCase() === file.toLowerCase())) continue;

    const userMessages = thread.messages.filter((message) => message.role === "user");
    const lastUser = userMessages[userMessages.length - 1] || firstUser;
    const firstText = getDisplayUserPrompt(firstUser.text || "").trim();
    project.threads.unshift({
      file,
      id: file,
      title: getDisplayThreadTitle(thread.sessionName, firstText, language).slice(0, 80) || (language === "zh" ? "新会话" : "New Session"),
      preview: firstText.slice(0, 120) || (firstUser.images?.length ? "图片消息" : ""),
      updatedAt: lastUser.timestamp || Date.now(),
      messageCount: thread.messages.filter((message) => message.role === "user" || message.role === "assistant").length,
      pinned: pinnedThreadSet.has(file.toLowerCase()),
    });
  }

  for (const project of next) {
    project.threads.sort((a, b) => {
      const aPinned = a.pinned ? 0 : 1;
      const bPinned = b.pinned ? 0 : 1;
      if (aPinned !== bPinned) return aPinned - bPinned;
      if (a.pinned && b.pinned) {
        return (
          (pinnedThreadRank.get(a.file.toLowerCase()) ?? Number.MAX_SAFE_INTEGER) -
          (pinnedThreadRank.get(b.file.toLowerCase()) ?? Number.MAX_SAFE_INTEGER)
        );
      }
      return b.updatedAt - a.updatedAt;
    });
  }
  next.sort((a, b) => {
    const aPinned = a.pinned ? 0 : 1;
    const bPinned = b.pinned ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    if (a.pinned && b.pinned) {
      return (
        (pinnedProjectRank.get(a.cwd.toLowerCase()) ?? Number.MAX_SAFE_INTEGER) -
        (pinnedProjectRank.get(b.cwd.toLowerCase()) ?? Number.MAX_SAFE_INTEGER)
      );
    }
    if (a.openedAt !== undefined || b.openedAt !== undefined) {
      if (a.openedAt === undefined) return 1;
      if (b.openedAt === undefined) return -1;
      return b.openedAt - a.openedAt;
    }
    return (b.threads[0]?.updatedAt ?? 0) - (a.threads[0]?.updatedAt ?? 0);
  });
  return next;
}

/** Keep the open chat title in lockstep with the authoritative sidebar summary.
 * The sidebar is refreshed from session JSONL, while an already-open chat can
 * still hold the old session_info value (or null for a newly named session). */
function syncOpenThreadTitles(
  threads: Record<string, ThreadState>,
  projects: ProjectSummary[],
): Record<string, ThreadState> {
  const titleByFile = new Map<string, string>();
  for (const project of projects) {
    for (const summary of project.threads) {
      const file = normalizeThreadFile(summary.file || summary.id);
      const title = (summary.title || "").trim();
      if (file && title) titleByFile.set(file, title);
    }
  }

  let next = threads;
  for (const [id, thread] of Object.entries(threads)) {
    // A stale fresh-session flag must not block title reconciliation once the
    // thread already contains a real transcript.
    if (thread.isNewSession && thread.messages.length === 0) continue;
    const file = normalizeThreadFile(thread.sessionFile || id);
    const title = titleByFile.get(file);
    if (!title || thread.sessionName === title) continue;
    if (next === threads) next = { ...threads };
    next[id] = { ...thread, sessionName: title };
  }
  return next;
}

function findProjectThreadTitle(projects: ProjectSummary[], file: string | null | undefined): string | null {
  const target = normalizeThreadFile(file);
  if (!target) return null;
  for (const project of projects) {
    const summary = project.threads.find((thread) => normalizeThreadFile(thread.file || thread.id) === target);
    if (summary?.title?.trim()) return summary.title.trim();
  }
  return null;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b: any) => (b && b.type === "text" ? b.text : "")).filter(Boolean).join("\n");
  return "";
}

function imagesOfContent(content: unknown): { dataUrl: string; mimeType: string }[] {
  if (!Array.isArray(content)) return [];
  const out: { dataUrl: string; mimeType: string }[] = [];
  for (const b of content as any[]) {
    if (b && b.type === "image" && b.data) out.push({ dataUrl: `data:${b.mimeType || "image/png"};base64,${b.data}`, mimeType: b.mimeType || "image/png" });
  }
  return out;
}

function blocksOfContent(content: unknown): ContentBlock[] {
  if (!Array.isArray(content)) return [];
  const out: ContentBlock[] = [];
  for (const [contentIndex, b] of (content as any[]).entries()) {
    if (!b) continue;
    if (b.type === "text") out.push({ type: "text", text: b.text || "" });
    else if (b.type === "thinking") out.push({ type: "thinking", thinking: b.thinking || "" });
    else if (b.type === "toolCall") {
      out.push({
        type: "toolCall",
        id: typeof b.id === "string" && b.id ? b.id : `tc-${contentIndex}`,
        name: typeof b.name === "string" && b.name ? b.name : "tool",
        arguments: b.arguments || {},
        contentIndex,
      });
    }
  }
  return out;
}

function addText(blocks: ContentBlock[], delta: string): ContentBlock[] {
  const b = [...blocks];
  const last = b[b.length - 1];
  if (last && last.type === "text") b[b.length - 1] = { ...last, text: last.text + delta };
  else b.push({ type: "text", text: delta });
  return b;
}
function addThinking(blocks: ContentBlock[], delta: string): ContentBlock[] {
  const b = [...blocks];
  const last = b[b.length - 1];
  if (last && last.type === "thinking") b[b.length - 1] = { ...last, thinking: last.thinking + delta };
  else b.push({ type: "thinking", thinking: delta });
  return b;
}

function usableToolName(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.toLowerCase() !== "tool" ? name : undefined;
}

function isToolContentIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPlaceholderToolCallId(value: unknown): boolean {
  return typeof value === "string" && /^tc-\d+$/.test(value);
}

function hasToolArguments(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0;
}

function sameToolArguments(left: unknown, right: unknown): boolean {
  if (!hasToolArguments(left) || !hasToolArguments(right)) return false;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

function toolBlockById(
  blocks: ContentBlock[],
  id?: string,
  contentIndex?: number,
): Extract<ContentBlock, { type: "toolCall" }> | undefined {
  if (id) {
    const byId = blocks.find((block): block is Extract<ContentBlock, { type: "toolCall" }> => block.type === "toolCall" && block.id === id);
    if (byId) return byId;
  }
  if (isToolContentIndex(contentIndex)) {
    return blocks.find(
      (block): block is Extract<ContentBlock, { type: "toolCall" }> =>
        block.type === "toolCall" && block.contentIndex === contentIndex,
    );
  }
  return undefined;
}

function findToolRun(
  runs: Record<string, ToolRun>,
  id?: string,
  name?: unknown,
  args?: unknown,
  contentIndex?: number,
): { key: string; run: ToolRun } | undefined {
  if (id && runs[id]) return { key: id, run: runs[id] };
  const pending = Object.entries(runs).filter(([, run]) => run.completed !== true);
  if (isToolContentIndex(contentIndex)) {
    const byContentIndex = pending.find(([, run]) => run.contentIndex === contentIndex);
    if (byContentIndex) return { key: byContentIndex[0], run: byContentIndex[1] };
  }
  if (hasToolArguments(args)) {
    const byArgs = pending.find(([, run]) => sameToolArguments(run.args, args));
    if (byArgs) return { key: byArgs[0], run: byArgs[1] };
  }
  const usableName = usableToolName(name);
  if (usableName) {
    const byName = pending.find(([, run]) => usableToolName(run.name)?.toLowerCase() === usableName.toLowerCase());
    if (byName) return { key: byName[0], run: byName[1] };
  }
  const placeholder = isToolContentIndex(contentIndex) ? undefined : pending.find(([key]) => isPlaceholderToolCallId(key));
  return placeholder ? { key: placeholder[0], run: placeholder[1] } : undefined;
}

function renameToolRun(
  runs: Record<string, ToolRun>,
  fromId: string | undefined,
  toId: string,
  contentIndex?: number,
): Record<string, ToolRun> {
  if (!fromId || fromId === toId || !runs[fromId]) return runs;
  const from = runs[fromId];
  const to = runs[toId];
  const merged: ToolRun = {
    ...from,
    ...(to || {}),
    id: toId,
    name: usableToolName(to?.name) || usableToolName(from.name) || to?.name || from.name || "tool",
    args: hasToolArguments(to?.args) ? to.args : from.args || to?.args || {},
    contentIndex: to?.contentIndex ?? from.contentIndex ?? contentIndex,
    argsStr: to?.argsStr || from.argsStr,
  };
  const next = { ...runs };
  delete next[fromId];
  next[toId] = merged;
  return next;
}

function upsertToolBlock(blocks: ContentBlock[], id: string, name: string, args?: unknown, contentIndex?: number): ContentBlock[] {
  const previous = toolBlockById(blocks, id, contentIndex);
  const nextId = id || previous?.id || (isToolContentIndex(contentIndex) ? `tc-${contentIndex}` : `tc-${uid()}`);
  const nextName = usableToolName(name) || usableToolName(previous?.name) || previous?.name || "tool";
  const previousArgs = previous?.arguments;
  const nextArgs = hasToolArguments(args) ? args : hasToolArguments(previousArgs) ? previousArgs : args ?? previousArgs ?? {};
  if (previous) {
    const nextBlock = { ...previous, id: nextId, name: nextName, arguments: nextArgs };
    if (isToolContentIndex(contentIndex)) nextBlock.contentIndex = contentIndex;
    return blocks.map((block) => (block === previous ? nextBlock : block));
  }
  return [
    ...blocks,
    {
      type: "toolCall",
      id: nextId,
      name: nextName,
      arguments: nextArgs,
      ...(isToolContentIndex(contentIndex) ? { contentIndex } : {}),
    },
  ];
}

function updateToolBlockName(
  blocks: ContentBlock[] | undefined,
  id: string,
  name: string,
  args?: unknown,
  contentIndex?: number,
): ContentBlock[] | undefined {
  if (!blocks) return blocks;
  return upsertToolBlock(blocks, id, name, args, contentIndex);
}

function updateLatestMessageToolBlock(
  messages: ViewMessage[],
  fromId: string | undefined,
  toId: string,
  name: string,
  args?: unknown,
  contentIndex?: number,
): ViewMessage[] {
  const next = [...messages];
  for (let i = next.length - 1; i >= 0; i--) {
    const blocks = next[i].blocks;
    if (!blocks) continue;
    const hasMatch = blocks.some(
      (block) =>
        block.type === "toolCall" &&
        ((!!fromId && block.id === fromId) || block.id === toId || (isToolContentIndex(contentIndex) && block.contentIndex === contentIndex)),
    );
    if (!hasMatch) continue;
    next[i] = { ...next[i], blocks: upsertToolBlock(blocks, toId, name, args, contentIndex) };
    break;
  }
  return next;
}

function reconcileAssistantBlocks(
  previousBlocks: ContentBlock[],
  finalContent: unknown,
  runs: Record<string, ToolRun>,
): { blocks: ContentBlock[]; toolRuns: Record<string, ToolRun> } {
  const finalBlocks = blocksOfContent(finalContent);
  if (!finalBlocks.length) return { blocks: previousBlocks, toolRuns: runs };
  let nextRuns = runs;
  const blocks = finalBlocks.map((block) => {
    if (block.type !== "toolCall") return block;
    const previous = toolBlockById(previousBlocks, block.id, block.contentIndex);
    const match =
      findToolRun(nextRuns, block.id, block.name, block.arguments, block.contentIndex) ||
      findToolRun(nextRuns, previous?.id, previous?.name, previous?.arguments, previous?.contentIndex);
    const matchedId = match?.key;
    const realMatchedId = matchedId && !isPlaceholderToolCallId(matchedId) ? matchedId : undefined;
    const realPreviousId = previous?.id && !isPlaceholderToolCallId(previous.id) ? previous.id : undefined;
    const id = realMatchedId || realPreviousId || block.id;
    if (matchedId && matchedId !== id) nextRuns = renameToolRun(nextRuns, matchedId, id, block.contentIndex);
    const run = nextRuns[id];
    const name = usableToolName(block.name) || usableToolName(run?.name) || usableToolName(previous?.name) || "tool";
    const args = hasToolArguments(block.arguments)
      ? block.arguments
      : hasToolArguments(run?.args)
        ? run?.args
        : previous?.arguments || {};
    nextRuns = {
      ...nextRuns,
      [id]: {
        ...(run || { id, args: {}, running: false }),
        id,
        name,
        args,
        contentIndex: block.contentIndex,
      },
    };
    return { ...block, id, name, arguments: args };
  });
  return { blocks, toolRuns: nextRuns };
}

const newAssistant = (key?: string): ViewMessage => ({ key: key || `a-${uid()}`, role: "assistant", blocks: [], timestamp: Date.now() });

/** Match visible user/assistant messages to Pi's stable session-entry ids.
 * Text plus branch order handles repeated content without leaking ids from an
 * inactive branch. */
function attachBranchEntryIds(
  messages: ViewMessage[],
  branchMessages: { entryId: string; role: "user" | "assistant"; text: string }[] | undefined,
): ViewMessage[] {
  if (!branchMessages?.length) return messages;
  let cursor = 0;
  return messages.map((message) => {
    if (message.role !== "user" && message.role !== "assistant") return message;
    const text =
      message.role === "user"
        ? message.text || ""
        : (message.blocks || []).map((block) => (block.type === "text" ? block.text : "")).filter(Boolean).join("\n");
    let match = -1;
    for (let i = cursor; i < branchMessages.length; i++) {
      if (branchMessages[i]?.role === message.role && branchMessages[i]?.text === text) {
        match = i;
        break;
      }
    }
    if (match < 0) {
      for (let i = cursor; i < branchMessages.length; i++) {
        if (branchMessages[i]?.role === message.role) {
          match = i;
          break;
        }
      }
    }
    if (match < 0) return message;
    cursor = match + 1;
    return { ...message, branchEntryId: branchMessages[match].entryId };
  });
}

/** Convert a flat list of pi AgentMessages into renderable views + initial tool runs. */
function historyToView(
  messages: any[],
  branchMessages?: { entryId: string; role: "user" | "assistant"; text: string }[],
): { views: ViewMessage[]; toolRuns: Record<string, ToolRun> } {
  const toolResultById: Record<string, { text: string; isError: boolean }> = {};
  for (const m of messages || []) {
    if (m?.role === "toolResult" && m.toolCallId) {
      toolResultById[m.toolCallId] = { text: textOfContent(m.content), isError: !!m.isError };
    }
  }
  const views: ViewMessage[] = [];
  const toolRuns: Record<string, ToolRun> = {};
  (messages || []).forEach((m, i) => {
    if (!m) return;
    if (m.role === "user") {
      const parsed = parseUserMessage(textOfContent(m.content));
      views.push({
        key: `hu-${i}`,
        role: "user",
        text: parsed.text,
        images: imagesOfContent(m.content),
        attachments: parsed.attachments,
        timestamp: m.timestamp,
      });
    } else if (m.role === "assistant") {
      const blocks = blocksOfContent(m.content);
      for (const b of blocks) {
        if (b.type === "toolCall") {
          const tr = toolResultById[b.id];
          toolRuns[b.id] = {
            id: b.id,
            name: b.name,
            args: b.arguments,
            running: false,
            contentIndex: b.contentIndex,
            completed: !!tr,
            isError: tr?.isError,
            resultText: tr?.text,
          };
        }
      }
      views.push({
        key: `ha-${i}`,
        role: "assistant",
        blocks,
        timestamp: m.timestamp,
        provider: m.provider,
        model: m.model,
        stopReason: m.stopReason,
        errorMessage: m.errorMessage,
      });
    } else if (m.role === "custom") {
      // display:false 的扩展消息（如 choices 格式修正指令）只进模型上下文，
      // 不在界面留痕——重载历史时同样要过滤，否则刷新后又冒出来。
      if (m.display === false) return;
      const text = textOfContent(m.content);
      if (!text) return;
      views.push({
        key: `hc-${i}`,
        role: "custom",
        customType: typeof m.customType === "string" ? m.customType : undefined,
        text,
        timestamp: m.timestamp,
      });
    } else if (m.role === "compactionSummary") {
      // 压缩后 pi 返回的摘要伪消息：渲染成分隔条 + 可折叠摘要正文
      // （此前被静默丢弃，UI 里看不到任何压缩痕迹）。
      views.push({
        key: `hcompact-${i}`,
        role: "compaction",
        text: typeof m.summary === "string" ? m.summary : "",
        timestamp: m.timestamp,
      });
    } else if (m.role === "branchSummary") {
      // fork 分支摘要——同样以分隔条呈现，避免静默丢失。
      views.push({
        key: `hcompact-${i}`,
        role: "compaction",
        customType: "branchSummary",
        text: typeof m.summary === "string" ? m.summary : "",
        timestamp: m.timestamp,
      });
    }
  });
  return { views: attachBranchEntryIds(views, branchMessages), toolRuns };
}

/** Convert pending quotes into the attachment form pi receives. */
export function quoteToAttachment(q: PendingQuote): PromptAttachment {
  const { id: _id, ...meta } = q;
  return { abs: "", name: "引用", quote: meta };
}

function pendingToArgs(p: PendingFollowUp): {
  imgs?: { data: string; mimeType: string }[];
  atts?: PromptAttachment[];
} {
  const imgs = p.images.map((im) => ({ data: im.base64, mimeType: im.mimeType }));
  const atts: PromptAttachment[] = [
    ...p.files.map((f): PromptAttachment => ({ abs: f.abs, name: f.name })),
    ...(p.quotes || []).map(quoteToAttachment),
  ];
  return { imgs: imgs.length ? imgs : undefined, atts: atts.length ? atts : undefined };
}

function pendingPromptText(p: PendingFollowUp): string {
  const text = p.text.trim();
  const references = (p.htmlReferences || [])
    .map((reference) => reference.reference.trim())
    .filter(Boolean)
    .join("\n\n");
  return text ? (references ? `${text}\n\n${references}` : text) : references;
}

function emptyThread(cwd: string): ThreadState {
  return {
    cwd,
    sessionFile: null,
    sessionName: null,
    model: null,
    models: [],
    thinking: "off",
    levels: ["off"],
    commands: [],
    isStreaming: false,
    messages: [],
    streaming: null,
    toolRuns: {},
    permission: "sandbox",
  };
}

/** Permission level for brand-new conversations, from General Settings. */
function defaultPermission(): PermissionLevel {
  const configured = useStore.getState().config?.defaultPermission;
  return configured === "readonly" || configured === "strict" || configured === "sandbox" || configured === "full"
    ? configured
    : "sandbox";
}

function threadFromResponse(res: any, fallback: ThreadState, pendingEditorText?: string): ThreadState {
  const { views, toolRuns } = historyToView(res.messages || [], res.branchMessages || []);
  return {
    ...emptyThread(res.cwd || fallback.cwd),
    sessionFile: res.sessionFile,
    // 压缩后估算值：优先取响应里的（main 从条目重算），否则保留旧值，避免显示回退成 0。
    contextEstimate: typeof res.contextEstimate === "number" ? res.contextEstimate : fallback.contextEstimate,
    sessionName: res.sessionName,
    model: res.model,
    models: res.models || fallback.models || [],
    thinking: res.thinkingLevel || fallback.thinking || "off",
    levels: fallback.levels || ["off"],
    commands: res.commands || [],
    connected: true,
    reclaimed: false,
    isStreaming: !!res.isStreaming,
    messages: views,
    toolRuns,
    permission: res.permission || fallback.permission || defaultPermission(),
    pendingEditorText,
  };
}

/* ------------------------------------------------------------------ *
 * Event reducer (one thread)
 * ------------------------------------------------------------------ */

/** Provider 400s that mean the session HISTORY itself is invalid — every
 * subsequent turn fails identically until the session file is repaired
 * (upstream #8720 whitespace-only tool result, #8667 stale compaction mid-pair). */
function detectBricked(errMsg?: unknown): { kind: "whitespace" | "stale-compaction"; message: string } | null {
  if (!errMsg) return null;
  const s = String(errMsg);
  if (/empty or only whitespace/i.test(s)) return { kind: "whitespace", message: s };
  if (/unexpected tool_use_id|tool_result.*without (a )?matching|orphaned tool/i.test(s)) {
    return { kind: "stale-compaction", message: s };
  }
  return null;
}

/**
 * 单条 pi 事件如何改写线程状态（纯函数）。
 *
 * 对外导出只为可测：`lastOutputAt` 这类「只在真有新输出时推进」的判定必须在
 * 这里测（scripts/test-tool-progress.mjs），靠端到端手测本本就抓不到
 * “重发同一份 partialResult 也算动了”这种错。
 */
export function reduceThread(t: ThreadState, event: any): ThreadState {
  if (!event || typeof event !== "object") return t;
  switch (event.type) {
    case "thread_reclaimed": {
      // 主进程因空闲把会话进程回收了（释放内存）：会话文件还在，点回来自动重启。
      return { ...t, connected: false, reclaimed: true, isStreaming: false, streaming: null };
    }
    case "choice_retry_start": {
      // 自动重试开始：记下「被重试的那条失败回答」的 key。渲染层据此收起那条
      // 「未渲染成面板」提示——重试成功后会出面板，留着会让用户以为还没修好。
      const last = [...t.messages].reverse().find((m) => m.role === "assistant");
      if (!last) return t;
      return { ...t, choiceRetryFromKey: last.key };
    }
    case "agent_start":
      // turnStartedAt 只在「本轮还没在等」时才取当前时刻：正常发送路径已在用户按下
      // 发送时就写过它，这里覆盖会让秒数从 agent_start 重新起算。自动续跑等未经
      // 发送路径的回合靠这个分支补上起点。
      return { ...t, isStreaming: true, lastAgentStart: Date.now(), turnStartedAt: t.isStreaming ? t.turnStartedAt : Date.now(), error: undefined };
    case "agent_settled": {
      // If a streaming assistant message never got message_end, finalize it.
      const streaming = t.streaming;
      if (!streaming) return { ...t, isStreaming: false };
      return { ...t, isStreaming: false, streaming: null, messages: [...t.messages, streaming] };
    }
    case "compaction_start":
      return { ...t, compacting: true };
    case "compaction_end": {
      // pi reports context tokens as null after compaction until the next LLM
      // response; keep the post-compaction estimate for display in between.
      const estimated = typeof event?.result?.estimatedTokensAfter === "number" ? event.result.estimatedTokensAfter : t.contextEstimate;
      // Record failures (errorMessage/aborted) so compactContext can tell a
      // user-initiated cancel apart from a real error; clear on success.
      const failure = event?.errorMessage
        ? { message: String(event.errorMessage), aborted: !!event.aborted }
        : null;
      return { ...t, compacting: false, contextEstimate: estimated, compactionFailure: failure };
    }
    case "context_estimate": {
      // main 从会话条目重算的 CJK 感知压缩后估算（pi 的 chars/4 对中文低估约 3–4 倍）。
      const est = typeof event?.estimatedTokensAfter === "number" ? event.estimatedTokensAfter : undefined;
      return est !== undefined ? { ...t, contextEstimate: est } : t;
    }
    case "message_start": {
      const m = event.message;
      if (!m) return t;
      if (m.role === "user") {
        const serverText = textOfContent(m.content);
        const parsedServer = parseUserMessage(serverText);
        const serverImages = imagesOfContent(m.content);
        let optimisticIndex = -1;
        for (let i = t.messages.length - 1; i >= 0; i--) {
          const candidate = t.messages[i];
          if (!candidate?.key.startsWith("opt-")) continue;
          if (!serverText || matchesOptimisticUserMessage(candidate.text || "", serverText)) {
            optimisticIndex = i;
            break;
          }
        }
        if (optimisticIndex >= 0) {
          // Connection remaps and concurrent events may append another message
          // after this bubble. Promote the matching optimistic item in place,
          // retaining local image data if the live Pi event omits its payload.
          const optimistic = t.messages[optimisticIndex];
          const promoted: ViewMessage = {
            ...optimistic,
            key: `u-${uid()}`,
            text: parsedServer.text || optimistic.text,
            images: serverImages.length ? serverImages : optimistic.images,
            attachments: mergeServerAttachments(parsedServer.attachments, optimistic.attachments),
            timestamp: m.timestamp,
          };
          const messages = [...t.messages];
          messages[optimisticIndex] = promoted;
          return { ...t, messages };
        }
        const view: ViewMessage = {
          key: `u-${uid()}`,
          role: "user",
          text: parsedServer.text,
          images: serverImages,
          attachments: parsedServer.attachments,
          timestamp: m.timestamp,
        };
        return { ...t, messages: [...t.messages, view] };
      }
      if (m.role === "assistant") {
        return { ...t, streaming: newAssistant() };
      }
      if (m.role === "custom") {
        // Extension command output (e.g. /mem0-status via pi.sendMessage).
        // display:false 的是隐藏指令（choices 格式修正），用户不该看到。
        if (m.display === false) return t;
        const text = textOfContent(m.content);
        if (!text) return t;
        const view: ViewMessage = {
          key: `c-${uid()}`,
          role: "custom",
          customType: typeof m.customType === "string" ? m.customType : undefined,
          text,
          timestamp: m.timestamp,
        };
        return { ...t, messages: [...t.messages, view] };
      }
      return t;
    }
    case "message_end": {
      const m = event.message;
      if (m?.role === "assistant" && t.streaming) {
        const reconciled = reconcileAssistantBlocks(t.streaming.blocks || [], m.content, t.toolRuns);
        const final: ViewMessage = {
          ...t.streaming,
          blocks: reconciled.blocks,
          provider: m.provider || t.streaming.provider,
          model: m.model || t.streaming.model,
          stopReason: m.stopReason,
          errorMessage: m.errorMessage,
          timestamp: m.timestamp || t.streaming.timestamp,
        };
        // Flag permanently bricked sessions so the composer offers one-click repair.
        const brick = detectBricked(m.errorMessage);
        // 本段等待（本次 LLM 响应）到此结束。多步会话里模型马上会再请求一次，
        // 所以把计时起点刷到此刻：否则占位行会把整轮的时间累加（用户 2026-10-13 实测：
        // 多段思考 + 工具调用的会话里显示了 1m53s，而实际每段只等了十几秒）。
        return { ...t, streaming: null, messages: [...t.messages, final], toolRuns: reconciled.toolRuns, bricked: brick ?? t.bricked, turnStartedAt: Date.now() };
      }
      return t;
    }
    case "message_update": {
      const ame = event.assistantMessageEvent;
      if (!ame) return t;
      const s = t.streaming || newAssistant();
      let blocks = s.blocks || [];
      // Copy-on-write: text/thinking deltas (the overwhelmingly common case)
      // must NOT create a new toolRuns object, or every memoized consumer of
      // toolRuns re-renders on every token.
      let runs = t.toolRuns;
      switch (ame.type) {
        case "text_delta":
          blocks = addText(blocks, ame.delta || "");
          break;
        case "thinking_delta":
          blocks = addThinking(blocks, ame.delta || "");
          break;
        case "toolcall_start": {
          const ci = isToolContentIndex(ame.contentIndex) ? ame.contentIndex : undefined;
          const partial = isToolContentIndex(ci) ? ame.partial?.content?.[ci] : undefined;
          const providedId = typeof ame.toolCall?.id === "string" && ame.toolCall.id ? ame.toolCall.id : typeof partial?.id === "string" && partial.id ? partial.id : undefined;
          const existingBlock = toolBlockById(blocks, providedId, ci);
          const existingMatch = findToolRun(runs, providedId, ame.toolCall?.name || partial?.name, ame.toolCall?.arguments || partial?.arguments, ci);
          const id = providedId || (isToolContentIndex(ci) ? existingMatch?.key || `tc-${ci}` : existingMatch?.key || `tc-${uid()}`);
          runs = renameToolRun(runs, existingMatch?.key, id, ci);
          const existingRun = runs[id];
          const name = usableToolName(ame.toolCall?.name) || usableToolName(partial?.name) || usableToolName(existingRun?.name) || usableToolName(existingBlock?.name) || "tool";
          const candidateArgs = ame.toolCall?.arguments || partial?.arguments;
          const args = hasToolArguments(candidateArgs) ? candidateArgs : existingRun?.args || existingBlock?.arguments || {};
          blocks = upsertToolBlock(blocks, id, name, args, ci);
          runs = {
            ...runs,
            [id]: {
              ...(existingRun || { id, args: {}, running: false, argsStr: "" }),
              id,
              name,
              args,
              contentIndex: ci,
            },
          };
          break;
        }
        case "toolcall_delta": {
          const ci = isToolContentIndex(ame.contentIndex) ? ame.contentIndex : undefined;
          const partial = isToolContentIndex(ci) ? ame.partial?.content?.[ci] : undefined;
          const providedId = typeof ame.toolCall?.id === "string" && ame.toolCall.id ? ame.toolCall.id : typeof partial?.id === "string" && partial.id ? partial.id : undefined;
          const match = findToolRun(runs, providedId, partial?.name, partial?.arguments, ci);
          const block = toolBlockById(blocks, providedId, ci);
          const id = providedId || match?.key || block?.id || (isToolContentIndex(ci) ? `tc-${ci}` : undefined);
          if (id) {
            runs = renameToolRun(runs, match?.key, id, ci);
            const r = runs[id] || { id, name: block?.name || partial?.name || "tool", args: block?.arguments || partial?.arguments || {}, running: false, argsStr: "" };
            const name = usableToolName(partial?.name) || usableToolName(r.name) || "tool";
            const args = hasToolArguments(partial?.arguments) ? partial.arguments : r.args;
            blocks = upsertToolBlock(blocks, id, name, args, ci);
            runs = { ...runs, [id]: { ...r, id, name, args, contentIndex: ci, argsStr: (r.argsStr || "") + (ame.delta || "") } };
          }
          break;
        }
        case "toolcall_end": {
          const ci = isToolContentIndex(ame.contentIndex) ? ame.contentIndex : undefined;
          const partial = isToolContentIndex(ci) ? ame.partial?.content?.[ci] : undefined;
          const providedId = typeof ame.toolCall?.id === "string" && ame.toolCall.id ? ame.toolCall.id : typeof partial?.id === "string" && partial.id ? partial.id : undefined;
          const match = findToolRun(runs, providedId, ame.toolCall?.name || partial?.name, ame.toolCall?.arguments || partial?.arguments, ci);
          const initialId = providedId || match?.key || (isToolContentIndex(ci) ? `tc-${ci}` : undefined);
          if (initialId) {
            runs = renameToolRun(runs, match?.key, initialId, ci);
            const r = runs[initialId];
            let parsed: unknown = ame.toolCall?.arguments || partial?.arguments;
            if (!hasToolArguments(parsed) && r?.argsStr) {
              try {
                parsed = JSON.parse(r.argsStr);
              } catch {
                /* Keep the last parsed arguments when the delta is incomplete. */
              }
            }
            const args = hasToolArguments(parsed) ? parsed : r?.args || {};
            const name = usableToolName(ame.toolCall?.name) || usableToolName(partial?.name) || usableToolName(r?.name) || "tool";
            blocks = upsertToolBlock(blocks, initialId, name, args, ci);
            runs = {
              ...runs,
              [initialId]: {
                ...(r || { id: initialId, running: false }),
                id: initialId,
                name,
                args,
                contentIndex: ci,
              },
            };
          }
          break;
        }
        default:
          break;
      }
      if (blocks === s.blocks && runs === t.toolRuns && s === t.streaming) return t;
      return { ...t, streaming: { ...s, blocks }, toolRuns: runs };
    }
    case "tool_execution_start": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      if (!id) return t;
      const match = findToolRun(t.toolRuns, id, event.toolName, event.args);
      let toolRuns = renameToolRun(t.toolRuns, match?.key, id, match?.run?.contentIndex);
      const prev = toolRuns[id] || { id, name: event.toolName || "tool", args: {}, running: false };
      const name = usableToolName(event.toolName) || usableToolName(prev.name) || "tool";
      const args = hasToolArguments(event.args) ? event.args : prev.args;
      const contentIndex = prev.contentIndex ?? match?.run?.contentIndex;
      const updated = {
        ...prev,
        id,
        name,
        args,
        contentIndex,
        running: true,
        completed: false,
        isError: false,
        startedAt: prev.startedAt || Date.now(),
        endedAt: undefined,
      };
      return {
        ...t,
        messages: updateLatestMessageToolBlock(t.messages, match?.key, id, name, args, contentIndex),
        streaming: t.streaming ? { ...t.streaming, blocks: updateToolBlockName(t.streaming.blocks, id, name, args, contentIndex) } : t.streaming,
        toolRuns: { ...toolRuns, [id]: updated },
      };
    }
    case "tool_execution_update": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      if (!id) return t;
      const match = findToolRun(t.toolRuns, id, event.toolName, event.args);
      let toolRuns = renameToolRun(t.toolRuns, match?.key, id, match?.run?.contentIndex);
      const prev = toolRuns[id] || { id, name: event.toolName || "tool", args: {}, running: true };
      const name = usableToolName(event.toolName) || usableToolName(prev.name) || "tool";
      const args = hasToolArguments(event.args) ? event.args : prev.args;
      const contentIndex = prev.contentIndex ?? match?.run?.contentIndex;
      const partialText = textOfContent(event.partialResult?.content);
      // 只在**真的有新输出**时刷新 lastOutputAt：pi 会周期性重发同一份 partialResult，
      // 无条件写会把「一条也没吐」冒充成「刚刚还在动」，卡住的判断就永远不成立。
      const hasNewOutput = partialText.length > (prev.partialText?.length ?? 0);
      const nextRun: ToolRun = {
        ...prev,
        id,
        name,
        args,
        contentIndex,
        partialText,
        startedAt: prev.startedAt || Date.now(),
        ...(hasNewOutput ? { lastOutputAt: Date.now() } : {}),
      };
      return {
        ...t,
        messages: updateLatestMessageToolBlock(t.messages, match?.key, id, name, args, contentIndex),
        streaming: t.streaming ? { ...t.streaming, blocks: updateToolBlockName(t.streaming.blocks, id, name, args, contentIndex) } : t.streaming,
        toolRuns: { ...toolRuns, [id]: nextRun },
      };
    }
    case "tool_execution_end": {
      const id = typeof event.toolCallId === "string" ? event.toolCallId : "";
      if (!id) return t;
      const match = findToolRun(t.toolRuns, id, event.toolName, event.args);
      let toolRuns = renameToolRun(t.toolRuns, match?.key, id, match?.run?.contentIndex);
      const prev = toolRuns[id] || { id, name: event.toolName || "tool", args: {}, running: false };
      const name = usableToolName(event.toolName) || usableToolName(prev.name) || "tool";
      const args = hasToolArguments(event.args) ? event.args : prev.args;
      const contentIndex = prev.contentIndex ?? match?.run?.contentIndex;
      const endedAt = Date.now();
      return {
        ...t,
        messages: updateLatestMessageToolBlock(t.messages, match?.key, id, name, args, contentIndex),
        streaming: t.streaming ? { ...t.streaming, blocks: updateToolBlockName(t.streaming.blocks, id, name, args, contentIndex) } : t.streaming,
        toolRuns: {
          ...toolRuns,
          [id]: {
            ...prev,
            id,
            name,
            args,
            contentIndex,
            running: false,
            completed: true,
            isError: !!event.isError,
            resultText: textOfContent(event.result?.content),
            partialText: undefined,
            startedAt: prev.startedAt || endedAt,
            endedAt,
          },
        },
        // 工具跑完 ≠ 回答完：模型马上要拿工具结果再请求一次，下一段等待从此刻算起。
        turnStartedAt: endedAt,
      };
    }
    default:
      return t;
  }
}

/* ------------------------------------------------------------------ *
 * Store
 * ------------------------------------------------------------------ */

interface FileTreeEntry {
  nodes: FileNode[];
  loaded: boolean;
  expanded: boolean;
}

interface PiStore {
  // app
  config: AppConfig | null;
  runtime: AppRuntime | null;
  projects: ProjectSummary[];
  projectsLoading: boolean;

  // layout
  sidebarOpen: boolean;
  previewOpen: boolean;
  /** Preview occupies the chat workspace while preserving the mounted chat state. */
  previewExpanded: boolean;
  sidebarTab: "threads" | "projects" | "files";

  // projects / threads
  activeProjectCwd: string | null;
  expandedProjects: Record<string, boolean>;
  openThreadIds: string[];
  activeThreadId: string | null;
  threads: Record<string, ThreadState>;
  /** threadId -> 「更早的对话」已加载的消息条数（0 = 已加载但为空）。未出现 = 尚未加载。 */
  earlierLoaded: Record<string, number>;
  /** threadId -> 「更早的对话」展开段是否展开（导航跳转折叠段内的消息前会先置 true）。 */
  earlierExpanded: Record<string, boolean>;
  /** threadId -> true while that thread shows the interactive pi TUI terminal. */
  tuiThreads: Record<string, boolean>;
  /** threadId -> true when a TUI session wrote to the session file and the RPC
   * bridge must be reopened from disk before the next GUI interaction. */
  tuiDirty: Record<string, boolean>;
  /** Unsent composer content per draft key (see draftKeyFor), persisted by
   * the main process with LRU eviction so restarts do not lose input. */
  drafts: Record<string, ComposerDraft>;
  /** 👍/👎 feedback for assistant replies, keyed by stable pi session entry id
   * (ULID). Sidecar data — never enters the model context or any prompt. */
  feedback: Record<string, { rating: 1 | -1; note?: string; at: number }>;
  /** 「交接新对话」在途（点击时刻；null = 空闲）。交接一次只允许跑一个：
   * 途中再点必须被忽略——实测（2026-10-26）第二下点击会落到「会话还没落盘 →
   * 原地新建」那一支，而原地新建会让主进程先 abort 掉正在跑的那一轮，
   * 于是刚交接出来的新会话首轮被掐断。 */
  handoffPending: number | null;

  // files / preview (browser-style tabs)
  fileTree: Record<string, FileTreeEntry>;
  /** Open preview tabs; array order is the display order. */
  previewTabs: PreviewTab[];
  activePreviewId: string | null;

  // overlay
  toasts: Toast[];
  /** 全局确认框（应用内，代替原生 window.confirm）。null = 未弹出。 */
  confirmAsk: ConfirmAsk | null;
  extuiQueue: { threadId: string; request: ExtUiRequest }[];
  /** Inline choice-panel drafts (对话内多题选择): panelKey → qIndex → answer.
   * Session-only; the frozen/answered state is derived from the transcript. */
  choiceDrafts: Record<string, Partial<Record<number, ChoiceAnswer>>>;

  // actions
  bootstrap: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  openProjectFolder: () => Promise<void>;
  setProjectPinned: (cwd: string, pinned: boolean) => Promise<void>;
  unpinProject: (cwd: string) => Promise<void>;
  setThreadPinned: (file: string, pinned: boolean) => Promise<void>;
  movePinned: (kind: "project" | "thread", id: string, target: number) => Promise<void>;
  archiveProject: (cwd: string) => Promise<void>;
  restoreProject: (cwd: string) => Promise<void>;
  archiveThread: (cwd: string, file: string, title?: string) => Promise<void>;
  deleteThread: (cwd: string, file: string, title?: string) => Promise<void>;
  restoreThread: (file: string) => Promise<void>;

  // Session trash (recycle bin): deleted sessions land here until purged.
  trashEntries: TrashEntry[];
  loadTrash: () => Promise<void>;
  restoreFromTrash: (id: string) => Promise<void>;
  purgeFromTrash: (id: string) => Promise<void>;
  emptyTrash: () => Promise<void>;
  toggleProject: (cwd: string) => void;
  setActiveProject: (cwd: string) => void;

  /** Open a thread. `name` (new tasks only) pins the display title before the
   * first prompt — used by release-review sessions titled with the version. */
  openThread: (cwd: string, sessionFile?: string, permission?: PermissionLevel, name?: string, opts?: { keepFolderDraft?: boolean }) => Promise<string | null>;
  /** Ensure a live pi process backs the thread (adopting the warm spare).
   *  Resolves with the thread id, or null if the connection failed. Safe to
   *  call repeatedly: concurrent calls share one in-flight connect. */
  ensureConnected: (threadId: string) => Promise<string | null>;
  /** Create a new thread in the active project, prompting for a folder if none is open. */
  newTask: () => Promise<void>;
  closeThread: (id: string) => Promise<void>;
  /** Toggle the active thread between GUI rendering and the interactive pi TUI terminal. */
  toggleTui: (threadId: string) => Promise<void>;
  /** Leave TUI mode for a thread (kills its PTY via TuiView unmount; defers the RPC reopen). */
  exitTui: (threadId: string) => Promise<void>;
  /** Reopen a tuiDirty thread's RPC bridge so it reloads history from disk. Call only when the thread is active. */
  reopenTuiThread: (threadId: string) => Promise<void>;
  setActiveThread: (id: string) => void;
  /** Send a user prompt. Resolves with the thread's final id (a brand-new
   * task starts under a temp id that is remapped on connect), or null when
   * nothing was sent / the connection failed. */
  sendPrompt: (threadId: string, text: string, images?: { data: string; mimeType: string }[], attachments?: PromptAttachment[], mode?: "steer" | "followUp") => Promise<string | null>;
  /** Open a release-review conversation titled with the next version number
   * and send the review prompt into it (the agent waits for explicit user
   * confirmation before running scripts/dev-release.mjs). */
  startReleaseReview: (review: { cwd: string; nextVersion: string; message: string }) => Promise<boolean>;
  setPendingFollowUp: (threadId: string, pending: PendingFollowUp | null) => void;
  sendPendingSteering: (threadId: string) => Promise<void>;
  abortThread: (id: string) => Promise<void>;
  /** Manually compact the thread's context (pi /compact). */
  compactContext: (threadId: string, instructions?: string) => Promise<void>;
  /** 懒加载「更早的对话」（压缩点之前的历史消息，磁盘全量）。幂等：已加载直接返回。 */
  loadEarlierMessages: (threadId: string) => Promise<void>;
  setEarlierExpanded: (threadId: string, open: boolean) => void;
  repairSession: (threadId: string) => Promise<void>;
  setSoundOnComplete: (on: boolean) => Promise<void>;
  /**
   * 服务器来源与授权码（设置 →「服务器」）：内置服务器（我的 ECS）或自定义。
   * 授权码只在这一步带上去（渲染层拿不到旧值），留空 = 保持现有；要清除传空串。
   */
  setServerConfig: (patch: {
    customRelayUrl?: string;
    customRelayToken?: string;
    serverAuthCode?: string;
    /** 本机中继静态目录（转发设置的高级折叠区）。 */
    localRelayStaticDir?: string;
    /** 局域网 TLS（证书 / 私钥 / 端口）：填了才有 wss 内网入口。 */
    localRelayCertFile?: string;
    localRelayKeyFile?: string;
    localRelayTlsPort?: number;
  }) => Promise<void>;
  /** Voice system (语音系统): merge a partial voice config and persist it. */
  setVoiceConfig: (patch: Partial<NonNullable<AppConfig["voice"]>>) => Promise<void>;
  refreshOpenThreadModels: () => Promise<void>;
  setModel: (id: string, provider: string, modelId: string) => Promise<void>;
  /** P1-12: toggle auto mode for a thread. Exiting stops monitoring entirely. */
  setAutoModel: (id: string, enabled: boolean) => Promise<void>;
  setThinking: (id: string, level: string, options?: { silent?: boolean }) => Promise<boolean>;
  newSessionInThread: (id: string) => Promise<void>;
  forkThread: (id: string, entryId: string) => Promise<void>;
  cloneThread: (id: string) => Promise<void>;
  /**
   * 「交接到新会话」：同目录新建一个**空**会话，并继承来源会话的
   * provider/model/thinkingLevel/permission（能拿到时还有 taskMode）。
   *
   * 为什么需要（2026-10-13 用户需求）：新建会话原本只读全局默认
   * （settings.json 的 defaultProvider / defaultModel / defaultThinkingLevel），
   * 于是在某个会话里临时切换的模型不会跟到新会话；而长会话继续往下堆代价很高
   * （实测 38 万 token 的会话，缓存未命中时冷读一轮要 75 s）。
   * 交接 = 配置不变、上下文清零，并把选中的那段文字**作为新会话的第一条提示词直接发出**。
   *
   * 来源可以是**未打开的**会话：那时从磁盘会话文件读 model / thinkingLevel
   * （与 readThreadHistory 同源），但**权限与任务模式只在会话已打开时继承**
   * （它们不落在会话文件里）。
   */
  handoffToNewSession: (cwd: string, sessionFile: string | null, prompt?: string, name?: string) => Promise<void>;
  /** 按规则交接：先生成交接文档（当前会话的模型写），再把新会话指向它。 */
  handoffWithDoc: (cwd: string, sessionFile: string | null) => Promise<void>;
  renameThread: (id: string, name: string) => Promise<void>;

  setSidebarTab: (t: "threads" | "projects" | "files") => void;
  toggleSidebar: () => void;
  togglePreview: () => void;
  togglePreviewExpanded: () => void;
  loadFileTree: (cwd: string, rel?: string) => Promise<void>;
  /** Manual refresh from the file-tree context menus. With `rel`: reload just
   * that folder; without: root + every loaded subfolder of the project. */
  refreshFileTree: (cwd: string, rel?: string) => Promise<void>;
  toggleFolder: (cwd: string, rel: string) => void;
  /** Open a file in the preview panel: activates an existing tab or creates one. */
  openPreview: (abs: string, projectRoot?: string) => Promise<void>;
  loadPreviewTab: (id: string) => Promise<void>;
  closePreviewTab: (id: string) => void;
  /** Keep only the given tab and make it active. */
  closeOtherPreviewTabs: (id: string) => void;
  closeAllPreviewTabs: () => void;
  setActivePreview: (id: string) => void;
  reorderPreviews: (dragId: string, overId: string, pos: "before" | "after") => void;
  /** Hide the panel again; open tabs are kept for next time. */
  closePreview: () => void;

  pushToast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: string) => void;
  /** 弹一个应用内确认框；用户点确认才执行 `ask.onConfirm`。 */
  askConfirm: (ask: ConfirmAsk) => void;
  closeConfirm: () => void;

  handleEvent: (threadId: string, event: any) => void;
  handleExtUi: (threadId: string, req: ExtUiRequest) => void;
  respondExtUi: (threadId: string, id: string, payload: Record<string, unknown>) => void;
  /** 请求已在桌面之外被应答（手机端 ui.respond / 渠道线程自动取消）→ 收起本地卡片。 */
  resolveExtUiExternally: (id: string, source?: string) => void;

  // Inline choice-panel drafts (对话内多题选择). panelKey = `${messageKey}:${segIndex}`.
  setChoiceDraft: (panelKey: string, qIndex: number, answer: ChoiceAnswer | null) => void;
  clearChoiceDraft: (panelKey: string) => void;
  handleExit: (threadId: string, info: { code: number | null; stderr: string }) => void;
  handleError: (threadId: string, message: string) => void;

  // settings overlay
  settingsOpen: boolean;
  /** 一次性「请求打开的设置栏」（见 openSettings / takeSettingsTab）。 */
  settingsRequestedTab: string | null;
  /** 打开设置弹层；可选指定要落到哪一栏（如 "server"）——「手机远程控制」面板用它跳「服务器」。 */
  openSettings: (tab?: string) => void;
  /** 消费一次性「要打开的栏」请求（Settings 挂载/打开时读取，读完清空）。 */
  takeSettingsTab: () => string | null;
  closeSettings: () => void;

  // search overlay
  searchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
  /** Open a thread by session file, or focus it if already open. */
  goToThread: (cwd: string, file: string) => Promise<void>;

  // plugins overlay
  pluginsOpen: boolean;
  packages: PluginPackage[];
  skills: SkillInfo[];
  mcpServers: McpServerInfo[];
  pluginsLoading: boolean;
  openPlugins: () => void;
  closePlugins: () => void;
  loadPlugins: () => Promise<void>;
  togglePackage: (source: string, enabled: boolean) => Promise<void>;
  installPackage: (source: string) => Promise<boolean>;
  removePackage: (source: string) => Promise<void>;
  updatePackages: (source?: string) => Promise<void>;
  toggleMcpServer: (name: string, enabled: boolean) => Promise<void>;
  removeMcpServer: (name: string) => Promise<void>;
  toggleSkill: (path: string, enabled: boolean) => Promise<void>;
  installSkill: (skill: SkillHubSkill) => Promise<boolean>;

  // app store overlay（应用商店：声明式功能包）
  appsOpen: boolean;
  appStoreEntries: AppStoreEntry[];
  appsLoading: boolean;
  openAppStore: () => void;
  closeAppStore: () => void;
  loadAppStore: () => Promise<void>;
  installAppFromZip: () => Promise<boolean>;
  installAppFromDir: () => Promise<boolean>;
  uninstallApp: (id: string) => Promise<void>;
  setAppEnabled: (id: string, enabled: boolean) => Promise<void>;
  restartAppService: (id: string) => Promise<void>;

  // automation overlay
  automationOpen: boolean;
  tasks: AutomationTask[];
  openAutomation: () => void;
  closeAutomation: () => void;
  loadTasks: () => Promise<void>;
  saveTask: (task: AutomationTask) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  runTaskNow: (id: string) => Promise<void>;

  // todo panel (待办任务)
  todoPanelOpen: boolean;
  todos: TodoItem[];
  openTodoPanel: () => void;
  closeTodoPanel: () => void;
  /** 右侧槽的集成终端（跟当前会话 cwd；与预览/待办等互斥）。 */
  terminalOpen: boolean;
  openTerminal: () => void;
  closeTerminal: () => void;
  toggleTerminal: () => void;
  loadTodos: () => Promise<void>;
  addTodo: (args: { cwd?: string; title?: string; note?: string; dueDate?: string | null; dueTime?: string | null }) => Promise<TodoItem | null>;
  updateTodo: (
    id: string,
    patch: { title?: string; note?: string; dueDate?: string | null; dueTime?: string | null }
  ) => Promise<boolean>;
  toggleTodo: (id: string) => Promise<void>;
  deleteTodo: (id: string) => Promise<void>;
  clearCompletedTodos: (cwd?: string | null) => Promise<number>;
  /** Native file dialog; main reads the files itself. */
  addTodoFiles: (id: string) => Promise<void>;
  /** Paste / drag-drop from the renderer (ArrayBuffers cross IPC). */
  addTodoPasted: (id: string, files: File[]) => Promise<void>;
  removeTodoAttachment: (id: string, attId: string) => Promise<void>;

  // messaging overlay (Feishu + WeChat channels)
  messagingOpen: boolean;
  messagingState: MessagingState | null;
  wechatState: WeChatMessagingState | null;
  openMessaging: () => void;
  closeMessaging: () => void;
  /** 右侧侧板：是否展开占满主区（同预览的展开态）。 */
  sidePanelExpanded: boolean;
  toggleSidePanelExpanded: () => void;
  loadMessaging: () => Promise<void>;
  saveMessagingConfig: (patch: Partial<NonNullable<AppConfig["feishuChannel"]>>) => Promise<boolean>;
  loadWeChatMessaging: () => Promise<void>;
  saveWeChatConfig: (patch: Partial<NonNullable<AppConfig["wechatChannel"]>>) => Promise<boolean>;

  /** True when running from source (npm run dev); false in packaged builds. */
  isDev: boolean;

  // zhiya（知芽）：二级菜单 + 模块内容（md→预览，任务/记忆池/设置→右侧侧板）
  zhiyaOpen: boolean;
  openZhiya: () => void;
  closeZhiya: () => void;
  /** 当前选中的知芽模块。 */
  zhiyaModule: ZhiyaModule;
  /** 知芽的右侧侧板是否打开（任务/记忆池/设置）。 */
  zhiyaPanelOpen: boolean;
  /** 选择模块：md 类打开预览，任务/记忆池/设置打开侧板。 */
  selectZhiyaModule: (module: ZhiyaModule) => Promise<void>;
  /** 打开知芽设置侧板。 */
  openZhiyaSettings: () => void;
  closeZhiyaPanel: () => void;

  // thread permission / folder
  setPermission: (threadId: string, level: PermissionLevel) => Promise<void>;
  /** Apply a task-mode preset to the thread (permission + thinking level). */
  applyTaskMode: (threadId: string, modeId: string) => Promise<void>;
  /** Persist the user-managed task-mode list (management modal). */
  saveTaskModes: (modes: TaskModeDef[], defaultId?: string) => Promise<boolean>;
  /** Re-push a saved mode's behaviour to open threads still on it, or clear
   * the injection when the mode was deleted. */
  resyncTaskMode: (modeId: string, removed?: boolean) => Promise<void>;
  switchThreadFolder: (threadId: string) => Promise<void>;
  /** Move a not-yet-sent task to another working folder without losing the composer draft. */
  changeDraftThreadFolder: (threadId: string, cwd: string) => Promise<void>;
  setDraft: (key: string, draft: ComposerDraft) => void;
  clearDraft: (key: string) => void;
  /** Rate an assistant reply. rating null retracts; note undefined keeps the
   * existing note, a string replaces it (empty clears). */
  rateMessage: (entryId: string, rating: 1 | -1 | null, note?: string) => Promise<void>;

  // edit menu
  editAction: (action: "copy" | "cut" | "paste" | "delete" | "selectAll") => Promise<void>;
}

const treeKey = (cwd: string, rel?: string) => `${cwd}::${rel || ""}`;

/** Stable persistence key for a thread's unsent composer content. Resumed
 * sessions are keyed by their session file; not-yet-sent tasks by working
 * folder, so drafts survive restarts and follow "new task" per project. */
export function draftKeyFor(
  thread: { sessionFile?: string | null; cwd?: string } | undefined | null,
  fallbackId?: string,
): string | null {
  if (!thread) return null;
  if (thread.sessionFile) return `s:${thread.sessionFile}`;
  if (thread.cwd) return `n:${thread.cwd}`;
  return fallbackId ? `t:${fallbackId}` : null;
}

export function isDraftEmpty(draft: ComposerDraft | undefined | null): boolean {
  if (!draft) return true;
  return (
    !draft.text.trim() &&
    draft.images.length === 0 &&
    draft.files.length === 0 &&
    !(draft.htmlReferences || []).length &&
    !(draft.quotes || []).length
  );
}

/** Debounced per-key persistence timers for composer drafts. */
const draftPersistTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** In-flight background connects keyed by thread id, so a click and a
 *  same-tick prompt share one process boot instead of spawning two. */
const connectPromises = new Map<string, Promise<string | null>>();

/** 「更早的对话」（压缩点之前的消息）懒加载缓存：threadId → 渲染好的 views。
 *  纯展示缓存，不进 ThreadState——重连/新压缩后丢弃重取即可。 */
const earlierCache = new Map<string, { views: ViewMessage[]; toolRuns: Record<string, ToolRun> }>();

export function getEarlierViews(threadId: string): { views: ViewMessage[]; toolRuns: Record<string, ToolRun> } | null {
  return earlierCache.get(threadId) ?? null;
}

// ---- last-active session restore ------------------------------------------
// The on-screen session is persisted (per renderer profile) so restarting the
// app lands back in it. Captured at module load — before any store update —
// because bootstrap's own writes would otherwise race the read.
const LAST_ACTIVE_KEY = "mpi.last-active-thread";

function readLastActive(): { cwd: string; file: string } | null {
  try {
    const raw = localStorage.getItem(LAST_ACTIVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.cwd === "string" && typeof parsed.file === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastActive(value: { cwd: string; file: string } | null): void {
  try {
    if (value) localStorage.setItem(LAST_ACTIVE_KEY, JSON.stringify(value));
    else localStorage.removeItem(LAST_ACTIVE_KEY);
  } catch {
    // Storage unavailable — restore is a nice-to-have, never fatal.
  }
}

/** Re-point the startup-restore pointer after a project path remap so the
 * next launch doesn't try to open a thread whose folder moved. */
export function remapLastActiveThread(oldCwd: string, newCwd: string, fromDir?: string, toDir?: string): void {
  const la = readLastActive();
  if (!la || la.cwd !== oldCwd) return;
  let file = la.file;
  if (fromDir && toDir) file = file.split(fromDir).join(toDir);
  writeLastActive({ cwd: newCwd, file });
}

let pendingRestore = readLastActive();

/* ------------------------------------------------------------------ *
 * Event batching
 * ------------------------------------------------------------------ *
 * During streaming, pi emits many small events per second (one per text
 * delta). Applying each in its own React update keeps the main thread
 * saturated and makes unrelated UI (clicks, typing) lag. Coalesce: queue
 * incoming events and fold them into ONE store update per animation frame.
 * Render cost becomes per-frame instead of per-token, and a fast stream
 * never renders more than ~60 times a second no matter the event rate.
 */
const eventQueue: { threadId: string; event: any }[] = [];
let flushScheduled = false;
// Set once the data-migration launch notice has been shown (or determined
// unnecessary) so a re-bootstrap never toasts twice.
let migrationToastShown = false;

function scheduleEventFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  requestAnimationFrame(() => {
    flushScheduled = false;
    const batch = eventQueue.splice(0, eventQueue.length);
    if (batch.length === 0) return;

    // Group per thread and remember which threads settled this frame.
    const byThread = new Map<string, any[]>();
    const settledIds: string[] = [];
    const autoCompactionFailures: { message: string }[] = [];
    for (const { threadId, event } of batch) {
      let arr = byThread.get(threadId);
      if (!arr) {
        arr = [];
        byThread.set(threadId, arr);
      }
      arr.push(event);
      if (event?.type === "agent_settled") settledIds.push(threadId);
      // Auto-compaction failures are otherwise silent; manual ones toast via compactContext.
      if (event?.type === "compaction_end" && event.errorMessage && event.reason !== "manual") {
        autoCompactionFailures.push({ message: String(event.errorMessage) });
      }
    }

    // 新压缩改变了「活跃上下文」边界 → 「更早的对话」缓存作废，下次展开重取。
    for (const [threadId, events] of byThread) {
      if (events.some((ev) => ev?.type === "compaction_end")) earlierCache.delete(threadId);
    }

    useStore.setState((s) => {
      let changed = false;
      const threads = { ...s.threads };
      let earlierLoaded: Record<string, number> | null = null;
      let earlierExpandedNext: Record<string, boolean> | null = null;
      for (const [threadId, events] of byThread) {
        if (events.some((ev) => ev?.type === "compaction_end") && s.earlierLoaded[threadId] !== undefined) {
          // 删 key = 「尚未加载」，下次展开会重新拉取（新压缩后「更早」内容已变）。
          const next: Record<string, number> = earlierLoaded ? { ...earlierLoaded } : { ...s.earlierLoaded };
          delete next[threadId];
          earlierLoaded = next;
        }
        if (events.some((ev) => ev?.type === "compaction_end") && s.earlierExpanded[threadId]) {
          const next: Record<string, boolean> = earlierExpandedNext ? { ...earlierExpandedNext } : { ...s.earlierExpanded };
          delete next[threadId];
          earlierExpandedNext = next;
        }
        const t0 = threads[threadId];
        if (!t0) continue;
        let t = t0;
        for (const ev of events) t = reduceThread(t, ev);
        if (t !== t0) {
          threads[threadId] = t;
          changed = true;
        }
      }
      return changed || earlierLoaded || earlierExpandedNext
        ? { ...s, threads, ...(earlierLoaded ? { earlierLoaded } : {}), ...(earlierExpandedNext ? { earlierExpanded: earlierExpandedNext } : {}) }
        : s;
    });

    // Completion chime: one ding per flush even if several threads settle together.
    if (settledIds.length > 0 && useStore.getState().config?.soundOnComplete !== false) {
      playCompletionChime();
    }

    // Surface auto-compaction failures (manual ones are reported by compactContext).
    if (autoCompactionFailures.length > 0) {
      const zh = useStore.getState().config?.language === "zh";
      for (const f of autoCompactionFailures.slice(0, 3)) {
        const detail = f.message.replace(/^Compaction failed: /, "");
        useStore.getState().pushToast("warning", zh ? `自动压缩失败：${detail}` : `Auto-compaction failed: ${detail}`);
      }
    }

    // Deliver queued follow-ups after the settled state is applied.
    for (const threadId of settledIds) {
      const st = useStore.getState();
      const p = st.threads[threadId]?.pendingFollowUp;
      if (p) {
        st.setPendingFollowUp(threadId, null);
        const { imgs, atts } = pendingToArgs(p);
        st.sendPrompt(threadId, pendingPromptText(p), imgs, atts);
      }
      // Voice system (TTS): auto-read the reply of the VISIBLE thread once its
      // turn settles. Background threads stay silent; error-only turns skip.
      if (st.config?.voice?.ttsAutoRead && st.activeThreadId === threadId) {
        const msgs = st.threads[threadId]?.messages || [];
        const lastMsg = msgs[msgs.length - 1];
        if (lastMsg?.role === "assistant" && !lastMsg.errorMessage) {
          const text = (lastMsg.blocks || [])
            .map((b: ContentBlock) => (b.type === "text" ? b.text : ""))
            .filter(Boolean)
            .join("\n\n");
          if (text.trim()) {
            const voiceCfg = st.config.voice;
            void speakMessage(lastMsg.key, text, {
              voiceUri: voiceCfg?.ttsVoiceUri,
              rate: voiceCfg?.ttsRate,
              lang: st.config?.language === "zh" ? "zh" : "en",
              backend: voiceCfg?.ttsBackend === "edge" ? "edge" : "system",
              edgeVoice: voiceCfg?.ttsEdgeVoice,
            });
          }
        }
      }
      // Message events do not include their persisted session entry ids.
      // Refresh once the turn settles so the Agent reply's Fork/Clone actions
      // are available without reopening the thread.
      window.pi.thread
        .getBranchMessages(threadId)
        .then((res: any) =>
          useStore.setState((s) =>
            s.threads[threadId]
              ? {
                  threads: {
                    ...s.threads,
                    [threadId]: {
                      ...s.threads[threadId],
                      messages: attachBranchEntryIds(s.threads[threadId].messages, res?.messages || []),
                    },
                  },
                }
              : s,
          ),
        )
        .catch(() => {});
      // The first session entry may only be visible on disk once the turn has
      // settled. Keep the project/thread index in lockstep with that lifecycle.
      const latest = useStore.getState();
      latest.refreshProjects();

      // Agent tools may have created or updated preview files. Refresh the
      // visible project's root tree, and reload an open preview so edits to the
      // HTML itself or any linked CSS/JS become visible without reopening it.
      const cwd = latest.threads[threadId]?.cwd;
      if (cwd && latest.fileTree[treeKey(cwd, "")]?.loaded) latest.loadFileTree(cwd, "");
      // Reload every open preview tab of this project (without stealing the
      // active tab) so edits to HTML/CSS/JS show up without reopening.
      if (cwd && latest.previewOpen) {
        for (const tab of latest.previewTabs) {
          if (tab.root?.toLowerCase() === cwd.toLowerCase()) void latest.loadPreviewTab(tab.id);
        }
      }
    }
  });
}

/** Friendly message for a failed pi CLI run caused by npm/git being absent
 * from PATH (legacy runtimes without the bundled npm, or git-based sources). */
function missingToolMessage(missing: "npm" | "git", zh: boolean): string {
  return missing === "npm"
    ? zh
      ? "此电脑未安装 Node.js/npm，无法安装扩展包。请先安装 Node.js LTS（https://nodejs.org）后重试。"
      : "Node.js/npm is not installed on this machine, so extension packages can't be installed. Install Node.js LTS from https://nodejs.org first, then try again."
    : zh
      ? "此电脑未安装 git，无法从 git 源安装扩展包。请先安装 Git（https://git-scm.com）后重试。"
      : "Git is not installed on this machine, which is required for git-based extension packages. Install it from https://git-scm.com first, then try again.";
}

/** Same as above but for removal: the settings entry is gone, local files remain. */
function missingToolRemoveMessage(missing: "npm" | "git", zh: boolean): string {
  return missing === "npm"
    ? zh
      ? "未找到 npm：扩展包已从列表移除，但本地文件未能清理。请安装 Node.js LTS（https://nodejs.org）后再次移除以清理。"
      : "npm was not found: the package was removed from the list, but its local files were left behind. Install Node.js LTS (https://nodejs.org) and remove it again to clean up."
    : zh
      ? "未找到 git：扩展包已从列表移除，但本地文件未能清理。请安装 Git（https://git-scm.com）后再次移除以清理。"
      : "Git was not found: the package was removed from the list, but its local files were left behind. Install Git (https://git-scm.com) and remove it again to clean up.";
}

/** 知芽的模块（二级菜单项）。md 类走右侧预览，任务/记忆池/设置走右侧侧板。 */
export type ZhiyaModule = "persona" | "agreement" | "workspace" | "kb" | "tasks" | "pool" | "projectMemory" | "settings";

/** 右侧槽的所有侧板 flag。 */
type RightPanelFlag = "todoPanelOpen" | "automationOpen" | "pluginsOpen" | "appsOpen" | "messagingOpen" | "zhiyaPanelOpen" | "terminalOpen";

/** 右侧槽互斥：保留 keep，其余关闭；并复位展开态。 */
function onlyRightPanel(keep: RightPanelFlag | null) {
  return {
    todoPanelOpen: keep === "todoPanelOpen",
    automationOpen: keep === "automationOpen",
    pluginsOpen: keep === "pluginsOpen",
    appsOpen: keep === "appsOpen",
    messagingOpen: keep === "messagingOpen",
    zhiyaPanelOpen: keep === "zhiyaPanelOpen",
    terminalOpen: keep === "terminalOpen",
    sidePanelExpanded: false,
  };
}

/**
 * preload 同步取到的启动配置（首帧即用对语言/主题）。
 *
 * 必须用 `typeof window` 判断，不能用可选链：**没声明 `window` 时 `window.pi?.x`
 * 同样抛 ReferenceError**。L1 测试（scripts/test-quote.mjs 等）直接在 node 里
 * import 本文件，没有 window 全局，忘了这层判断会让整套测试在建 store 时就炸。
 */
const bootConfig = typeof window === "undefined" ? null : ((window as any).pi?.bootConfig as AppConfig | null) ?? null;

export const useStore = create<PiStore>()((set, get) => {
  /** Move an unsent draft to `newKey` when the destination holds nothing;
   * keep both otherwise so no in-progress text is ever lost. Used by the
   * folder-switch flows (composer project pill + chat header button). */
  const carryDraftTo = (oldKey: string | null, newKey: string): void => {
    if (!oldKey || oldKey === newKey) return;
    const moving = get().drafts[oldKey];
    if (!isDraftEmpty(moving) && isDraftEmpty(get().drafts[newKey])) {
      get().setDraft(newKey, moving);
      get().clearDraft(oldKey);
    }
  };

  return ({
  // preload 同步取的启动配置：首帧就能用对语言/主题，不再先闪一下英文再切回中文。
  // bootstrap() 随后会再异步拉一次（服务端脱敏后的最新值）覆盖它。
  config: bootConfig,
  runtime: null,
  projects: [],
  projectsLoading: false,
  sidebarOpen: true,
  previewOpen: false,
  previewExpanded: false,
  sidebarTab: "threads",
  activeProjectCwd: null,
  expandedProjects: {},
  openThreadIds: [],
  activeThreadId: null,
  threads: {},
  earlierLoaded: {},
  earlierExpanded: {},
  // threadId -> true while that thread shows the interactive pi terminal.
  tuiThreads: {},
  // threadId -> true when a TUI session wrote to the session file and the RPC
  // bridge must be reopened from disk before the next GUI interaction.
  tuiDirty: {},
  drafts: {},
  feedback: {},
  handoffPending: null,
  fileTree: {},
  previewTabs: [],
  activePreviewId: null,
  toasts: [],
  confirmAsk: null,
  extuiQueue: [],
  choiceDrafts: {},
  settingsOpen: false,
  settingsRequestedTab: null,
  trashEntries: [],

  bootstrap: async () => {
    // These calls are deliberately independent. Project discovery can be slow
    // and a failed config/project request must not leave runtime=null forever,
    // which the title bar previously rendered as a permanent "starting…".
    const runtimeTask = withTimeout(
      window.pi.app.resolveRuntime(),
      12_000,
      "Timed out while locating the Pi runtime",
    )
      .then((runtime) => {
        set({ runtime });
        if (!runtime.ok) get().pushToast("warning", runtime.error || "Could not locate Pi runtime");
      })
      .catch((e: any) => {
        const error = e?.message || String(e);
        set({ runtime: { ok: false, error } });
        get().pushToast("warning", error);
      });

    // One-time notice when a data-location migration ran at this launch
    // (Settings → 数据管理). main keeps the summary in memory only, so it is
    // null on launches without pending work.
    // Dev-only feature gating (e.g. the Zhiya panel nav entry).
    window.pi.app
      .isDev()
      .then((ok) => set({ isDev: ok }))
      .catch(() => {});

    if (!migrationToastShown) {
      window.pi.dataMigration
        .status()
        .then((st) => {
          const s = st.lastSummary;
          if (!s) return;
          migrationToastShown = true;
          const moved = (s.sessionsMoved || 0) + (s.todoFilesMoved || 0);
          const zh = get().config?.language === "zh";
          if (moved > 0 && s.errors.length === 0) {
            get().pushToast(
              "info",
              zh ? `已迁移 ${moved} 个数据文件到新的存储位置` : `Moved ${moved} data file(s) to the new storage location`,
            );
          } else if (s.errors.length > 0) {
            get().pushToast(
              "warning",
              zh
                ? `部分数据文件迁移失败（${s.errors.length}），详见设置 → 数据管理`
                : `Some data files failed to migrate (${s.errors.length}) — see Settings → Data management`,
            );
          }
        })
        .catch(() => {});
    }

    const [configResult, projectsResult, draftsResult] = await Promise.allSettled([
      window.pi.app.getConfig(),
      window.pi.app.getProjects(),
      window.pi.drafts.getAll(),
    ]);

    if (draftsResult.status === "fulfilled") {
      // Merge (state wins) so a draft typed before this load resolved is never
      // clobbered by the disk snapshot.
      set((s) => ({ drafts: { ...(draftsResult.value || {}), ...s.drafts } }));
    }

    // Message feedback sidecar. A dev instance started before the module has
    // an old preload without this API — skip silently, buttons guard too.
    if (typeof window.pi.app.getFeedback === "function") {
      try {
        set({ feedback: (await window.pi.app.getFeedback()) || {} });
      } catch {
        /* non-fatal */
      }
    }

    // Todos (待办任务). A dev instance started before the module has an old
    // preload without this API — skip silently, the panel guards too.
    if (typeof window.pi.todo?.list === "function") {
      try {
        set({ todos: await window.pi.todo.list() });
      } catch {
        /* non-fatal; opening the panel retries */
      }
    }

    if (configResult.status === "fulfilled") {
      set({ config: configResult.value });
    } else {
      get().pushToast("error", "Failed to load settings: " + (configResult.reason?.message || configResult.reason));
    }

    if (projectsResult.status === "fulfilled") {
      const appConfig = configResult.status === "fulfilled" ? configResult.value : null;
      const projects = mergeLiveThreadsIntoProjects(
        projectsResult.value,
        {},
        appConfig?.archivedProjects || [],
        appConfig?.archivedThreads || [],
        appConfig?.pinnedProjects || [],
        appConfig?.pinnedThreads || [],
        appConfig?.language || "en",
      );
      set((state) => ({
        projects,
        threads: syncOpenThreadTitles(state.threads, projects),
        activeProjectCwd: state.activeProjectCwd || projects[0]?.cwd || null,
        expandedProjects:
          state.activeProjectCwd || !projects[0]
            ? state.expandedProjects
            : { ...state.expandedProjects, [projects[0].cwd]: true },
      }));
      if (projects[0]) {
        // Pre-warm the standby pi process for the active project so the first
        // "new task" adopts a booted process instead of cold-starting.
        window.pi.app.prewarm(projects[0].cwd).catch(() => {});
      }
      // Land back in the session that was on screen at last exit, if it still
      // exists (project not archived, thread file present). Consumed once so a
      // StrictMode double-bootstrap cannot re-open it.
      const restore = pendingRestore;
      pendingRestore = null;
      if (restore) {
        const project = projects.find((p) => p.cwd.toLowerCase() === restore.cwd.toLowerCase());
        const thread = project?.threads.find((t) => t.file.toLowerCase() === restore.file.toLowerCase());
        if (project && thread) void get().openThread(project.cwd, thread.file);
      }
    } else {
      get().pushToast("error", "Failed to load projects: " + (projectsResult.reason?.message || projectsResult.reason));
    }

    await runtimeTask;
  },

  refreshProjects: async () => {
    try {
      const diskProjects = await window.pi.app.getProjects();
      // Include prompts accepted by Pi even before its delayed JSONL flush.
      set((s) => {
        const projects = mergeLiveThreadsIntoProjects(
          diskProjects,
          s.threads,
          s.config?.archivedProjects || [],
          s.config?.archivedThreads || [],
          s.config?.pinnedProjects || [],
          s.config?.pinnedThreads || [],
          s.config?.language || "en",
        );
        return {
          projects,
          threads: syncOpenThreadTitles(s.threads, projects),
        };
      });
    } catch (e: any) {
      get().pushToast("error", "Failed to load projects: " + (e?.message || e));
    }
  },

  openProjectFolder: async () => {
    try {
      const path = await window.pi.app.showOpenDialog("folder");
      if (!path) return;
      await window.pi.app.openProject(path);
      await get().refreshProjects();
      set({ activeProjectCwd: path, activeThreadId: null, expandedProjects: { ...get().expandedProjects, [path]: true } });
    } catch (e: any) {
      get().pushToast("error", "Open folder failed: " + (e?.message || e));
    }
  },

  setProjectPinned: async (cwd, pinned) => {
    try {
      const config = await window.pi.app.setProjectPinned({ cwd, pinned });
      set({ config });
      await get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || (pinned ? "Pin project failed" : "Unpin project failed"));
    }
  },
  unpinProject: async (cwd) => get().setProjectPinned(cwd, false),
  setThreadPinned: async (file, pinned) => {
    try {
      const config = await window.pi.app.setThreadPinned({ file, pinned });
      set({ config });
      await get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || (pinned ? "Pin session failed" : "Unpin session failed"));
    }
  },
  movePinned: async (kind, id, target) => {
    try {
      if (typeof window.pi.app.reorderPinned !== "function") {
        // Stale dev instance: preload/main predate this feature and are not
        // hot-reloaded. Say so instead of failing cryptically.
        const zh = get().config?.language === "zh";
        get().pushToast(
          "warning",
          zh
            ? "置顶排序功能未加载——请完整重启应用（dev 热更新不含主进程/preload）"
            : "Pin reordering not loaded — fully restart the app (dev hot-reload skips main/preload)"
        );
        return;
      }
      const config = await window.pi.app.reorderPinned({ kind, id, target });
      set({ config });
      await get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || "Reorder failed");
    }
  },
  archiveProject: async (cwd) => {
    try {
      const current = get().config;
      if (!current) return;
      const archived = current.archivedProjects || [];
      if (!archived.some((path) => path.toLowerCase() === cwd.toLowerCase())) {
        const config = await window.pi.app.setConfig({ archivedProjects: [...archived, cwd] });
        set({ config });
      }
      // Close live views from this folder. Session files remain untouched and
      // reappear exactly as before when the project is restored.
      const ids = Object.entries(get().threads)
        .filter(([, thread]) => thread.cwd.toLowerCase() === cwd.toLowerCase())
        .map(([id]) => id);
      for (const id of ids) await get().closeThread(id);
      await get().refreshProjects();
      set((s) => ({
        activeProjectCwd:
          s.activeProjectCwd?.toLowerCase() === cwd.toLowerCase()
            ? s.projects[0]?.cwd || null
            : s.activeProjectCwd,
      }));
      get().pushToast("info", "项目已归档，可在设置的“归档项目”中恢复。");
    } catch (e: any) {
      get().pushToast("error", "归档项目失败：" + (e?.message || e));
    }
  },
  restoreProject: async (cwd) => {
    try {
      const current = get().config;
      if (!current) return;
      const config = await window.pi.app.setConfig({
        archivedProjects: (current.archivedProjects || []).filter(
          (path) => path.toLowerCase() !== cwd.toLowerCase(),
        ),
      });
      set({ config });
      await get().refreshProjects();
      get().pushToast("success", "项目已恢复到导航栏。");
    } catch (e: any) {
      get().pushToast("error", "恢复项目失败：" + (e?.message || e));
    }
  },
  archiveThread: async (cwd, file, title) => {
    try {
      const current = get().config;
      if (!current || !file || file.startsWith("opening-") || file.startsWith("boot:")) return;
      const archived = current.archivedThreads || [];
      const alreadyArchived = archived.some((thread) => thread.file.toLowerCase() === file.toLowerCase());
      if (!alreadyArchived) {
        const config = await window.pi.app.setConfig({
          archivedThreads: [
            ...archived,
            {
              file,
              cwd,
              title: title?.trim() || file.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || file,
              archivedAt: Date.now(),
            },
          ],
        });
        set({ config });
      }

      // Close an open view without touching its JSONL session file. The
      // session remains available and can be restored from Settings.
      const ids = Object.entries(get().threads)
        .filter(([id, thread]) => (thread.sessionFile || id).toLowerCase() === file.toLowerCase())
        .map(([id]) => id);
      for (const id of ids) await get().closeThread(id);
      await get().refreshProjects();
      get().pushToast("info", "会话已归档，可在设置的“已归档会话”中恢复。");
    } catch (e: any) {
      get().pushToast("error", "归档失败：" + (e?.message || e));
    }
  },
  deleteThread: async (cwd, file, title) => {
    try {
      if (!file || file.startsWith("opening-") || file.startsWith("boot:")) return;
      const result = await window.pi.thread.delete({ file, title, cwd });
      if (result?.config) set({ config: result.config });

      // The main process stops the bridge before removing the JSONL. Remove
      // every renderer view that points at the same persisted session too.
      const target = normalizeThreadFile(file);
      const ids = Object.entries(get().threads)
        .filter(([id, thread]) => normalizeThreadFile(thread.sessionFile || id) === target)
        .map(([id]) => id);
      for (const id of ids) {
        // The session file is gone from the store; drop its persisted draft too.
        const key = draftKeyFor(get().threads[id], id);
        if (key?.startsWith("s:")) get().clearDraft(key);
        await get().closeThread(id);
      }
      await get().refreshProjects();
      // The main process decides based on the same config; trust its answer.
      get().pushToast(
        "success",
        result?.trashed
          ? "会话已移入回收站，可在设置「数据管理」中恢复或永久删除。"
          : "会话已永久删除，无法恢复。",
      );
    } catch (e: any) {
      get().pushToast("error", "删除会话失败：" + (e?.message || e));
    }
  },

  loadTrash: async () => {
    try {
      // Dev instances booted before this feature ship an old preload without
      // pi.trash; fail loudly instead of a cryptic TypeError toast.
      if (typeof window.pi.trash?.list !== "function") {
        get().pushToast("warning", "当前 dev 实例启动早于回收站功能，请完整重启 MPI 后再试。");
        return;
      }
      const entries = await window.pi.trash.list();
      set({ trashEntries: Array.isArray(entries) ? entries : [] });
    } catch (e: any) {
      get().pushToast("error", "读取回收站失败：" + (e?.message || e));
    }
  },

  restoreFromTrash: async (id) => {
    try {
      await window.pi.trash.restore(id);
      await Promise.all([get().loadTrash(), get().refreshProjects()]);
      get().pushToast("success", "会话已恢复到导航栏。");
    } catch (e: any) {
      get().pushToast("error", "从回收站恢复会话失败：" + (e?.message || e));
    }
  },

  purgeFromTrash: async (id) => {
    try {
      await window.pi.trash.purge(id);
      await get().loadTrash();
      get().pushToast("success", "已从回收站永久删除，无法恢复。");
    } catch (e: any) {
      get().pushToast("error", "从回收站删除失败：" + (e?.message || e));
    }
  },

  emptyTrash: async () => {
    try {
      const result = await window.pi.trash.empty();
      await get().loadTrash();
      get().pushToast("success", `回收站已清空，${result?.count ?? 0} 个会话被永久删除。`);
    } catch (e: any) {
      get().pushToast("error", "清空回收站失败：" + (e?.message || e));
    }
  },
  restoreThread: async (file) => {
    try {
      const current = get().config;
      if (!current || !file) return;
      const archived = current.archivedThreads || [];
      const next = archived.filter((thread) => thread.file.toLowerCase() !== file.toLowerCase());
      if (next.length === archived.length) return;
      const config = await window.pi.app.setConfig({ archivedThreads: next });
      set({ config });
      await get().refreshProjects();
      get().pushToast("success", "会话已恢复到导航栏。");
    } catch (e: any) {
      get().pushToast("error", "恢复会话失败：" + (e?.message || e));
    }
  },

  toggleProject: (cwd) => set((s) => ({ expandedProjects: { ...s.expandedProjects, [cwd]: !s.expandedProjects[cwd] } })),
  setActiveProject: (cwd) => set({ activeProjectCwd: cwd, activeThreadId: null }),

  openThread: async (cwd, sessionFile, permission, name, opts) => {
    // Already on screen: just activate. If it was only disk-rendered so far
    // (no live process yet), kick off / reuse the background connect so it
    // becomes interactive.
    if (sessionFile && get().threads[sessionFile]) {
      set((s) => ({
        activeThreadId: sessionFile,
        activeProjectCwd: cwd,
        threads: {
          ...s.threads,
          [sessionFile]: {
            ...s.threads[sessionFile],
            sessionName:
              getDisplayThreadTitle(
                findProjectThreadTitle(s.projects, sessionFile) || s.threads[sessionFile].sessionName,
                s.threads[sessionFile].messages.find((message) => message.role === "user")?.text || "",
                s.config?.language || "en",
              ) || s.threads[sessionFile].sessionName,
            isNewSession: false,
            creatingSession: false,
          },
        },
        expandedProjects: { ...s.expandedProjects, [cwd]: true },
      }));
      if (!get().threads[sessionFile].connected) get().ensureConnected(sessionFile);
      return sessionFile;
    }

    if (sessionFile) {
      // RESUMING an existing session. Its full transcript lives in the .jsonl
      // on disk, so render it instantly (milliseconds) and connect the pi
      // process in the background — no blocking "starting pi" spinner.
      try {
        const hist: any = await window.pi.thread.loadHistory({ cwd, sessionFile });
        const { views, toolRuns } = historyToView(hist.messages || [], hist.branchMessages || []);
        const sidebarTitle = findProjectThreadTitle(get().projects, hist.sessionFile || sessionFile);
        const firstUserText = views.find((message) => message.role === "user")?.text || "";
        const thread: ThreadState = {
          ...emptyThread(hist.cwd || cwd),
          sessionFile: hist.sessionFile || sessionFile,
          sessionName: getDisplayThreadTitle(sidebarTitle || hist.sessionName, firstUserText, get().config?.language || "en") || null,
          isNewSession: false,
          creatingSession: false,
          model: hist.model,
          models: hist.models || [],
          thinking: hist.thinkingLevel || "off",
          commands: hist.commands || [],
          loading: false,
          connected: !!hist.connected,
          isStreaming: !!hist.isStreaming,
          messages: views,
          toolRuns,
          permission: hist.permission || permission || defaultPermission(),
        };
        set((s) => ({
          threads: { ...s.threads, [sessionFile]: thread },
          openThreadIds: s.openThreadIds.includes(sessionFile) ? s.openThreadIds : [...s.openThreadIds, sessionFile],
          activeThreadId: sessionFile,
          activeProjectCwd: hist.cwd || cwd,
          expandedProjects: { ...s.expandedProjects, [hist.cwd || cwd]: true },
        }));
        if (hist.connected) {
          window.pi.thread
            .getThinkingLevels(sessionFile)
            .then((r: any) => set((s) => (s.threads[sessionFile] ? { threads: { ...s.threads, [sessionFile]: { ...s.threads[sessionFile], levels: r?.levels || ["off"] } } } : s)))
            .catch(() => {});
        } else {
          get().ensureConnected(sessionFile);
        }
        return sessionFile;
      } catch (e: any) {
        get().pushToast("error", "Open session failed: " + (e?.message || e));
        return null;
      }
    }

    // NEW TASK (no session file): nothing on disk to show, but the empty chat
    // + composer appear instantly and the pi process connects in the
    // background (adopting the warm spare). No blocking "starting pi" spinner.
    // The temp id is remapped to the real session file once connected.
    const tempId = `opening-${uid()}`;
    // 新对话 = 干净输入框：不带出上次未发送的文件夹级草稿（n:cwd）。例外是
    // keepFolderDraft——换文件夹流程刚把在途草稿搬过来，不能抹掉。
    const folderDraftKey = draftKeyFor({ cwd }, tempId);
    if (!opts?.keepFolderDraft && folderDraftKey) get().clearDraft(folderDraftKey);
    // 新会话从默认任务模式起步（balanced，除非用户配置了其它存在的模式）。
    // 权限直接用模式的值：占位权限就是 thread:open 启动 pi + 写 gate mode 用的
    // 值——若先用应用默认（可能是 full）、连接后再改回 sandbox，中间有数秒窗口
    // 新会话实际以高权限运行。
    const defaultMode = resolveDefaultTaskMode(
      normalizeTaskModes(get().config?.taskModes, get().config?.language === "zh" ? "zh" : "en"),
      get().config?.defaultTaskModeId,
    );
    const placeholder: ThreadState = { ...emptyThread(cwd), loading: false, connected: false, permission: permission || defaultMode?.permission || defaultPermission() };
    placeholder.isNewSession = true;
    if (name) placeholder.sessionName = name;
    set((s) => ({
      threads: { ...s.threads, [tempId]: placeholder },
      openThreadIds: s.openThreadIds.includes(tempId) ? s.openThreadIds : [...s.openThreadIds, tempId],
      activeThreadId: tempId,
      activeProjectCwd: cwd,
      expandedProjects: { ...s.expandedProjects, [cwd]: true },
    }));
    get().ensureConnected(tempId);
    // 连接落地后应用模式的其余参数（thinking + 注入内容）；权限已在占位时就位。
    if (defaultMode) void get().applyTaskMode(tempId, defaultMode.id);
    return tempId;
  },

  ensureConnected: (threadId) => {
    const t = get().threads[threadId];
    if (!t) return Promise.resolve(null);
    if (t.connected) return Promise.resolve(threadId);
    const inflight = connectPromises.get(threadId);
    if (inflight) return inflight;
    const p = (async () => {
      try {
        // For a resumed session thread:open returns the same session file as
        // the id, so the thread keeps its key; the remap guard is defensive.
        const res: any = await window.pi.thread.open({ cwd: t.cwd, sessionFile: t.sessionFile || undefined, permission: t.permission });
        const id = res.threadId || threadId;
        const { views, toolRuns } = historyToView(res.messages || [], res.branchMessages || []);
        set((s) => {
          const prev = s.threads[threadId] || s.threads[id];
          // Preserve optimistic user bubbles added before the connect finished
          // (e.g. a fast first send on a brand-new thread); live history never
          // contains them, so without this they would be dropped on merge/remap.
          const optimistic = (prev?.messages || []).filter((m) => m.key.startsWith("opt-"));
          const hasOptimisticUser = optimistic.some((message) => message.role === "user");
          // A no-session open is a fresh task even when the adopted warm bridge
          // reports the previous session's metadata. Keep that boundary until
          // the first prompt creates the new task title. If a prompt raced the
          // connection, preserve its optimistic title instead.
          const freshSession = !hasOptimisticUser && (
            res.isNewSession === true ||
            prev?.isNewSession === true ||
            (!t.sessionFile && !prev?.sessionFile && !(prev?.messages || []).some((message) => message.role === "user"))
          );
          const currentFile = res.sessionFile || t.sessionFile || id;
          const sidebarTitle = findProjectThreadTitle(s.projects, currentFile);
          const firstUserText = (prev?.messages || views).find((message) => message.role === "user")?.text || "";
          const merged: ThreadState = {
            ...emptyThread(res.cwd || t.cwd),
            sessionFile: res.sessionFile || t.sessionFile,
            sessionName: freshSession
              ? null
              : (getDisplayThreadTitle(
                  sidebarTitle || res.sessionName || prev?.sessionName,
                  firstUserText,
                  s.config?.language || "en",
                ) || null),
            isNewSession: freshSession ? true : prev?.isNewSession,
            creatingSession: prev?.creatingSession,
            model: res.model ?? prev?.model ?? null,
            models: res.models || [],
            // P1-12: main is the source of truth for auto mode (config + live state).
            autoEnabled: res.autoEnabled ?? s.config?.autoModelThreads?.[currentFile] ?? prev?.autoEnabled,
            thinking: res.thinkingLevel || prev?.thinking || "off",
            commands: res.commands || [],
            loading: false,
            connected: true,
            reclaimed: false,
            isStreaming: !!res.isStreaming || optimistic.length > 0,
            messages: optimistic.length ? [...views, ...optimistic] : views,
            toolRuns,
            permission: res.permission || t.permission,
            // main reports the last applied task mode (config.threadTaskModes);
            // fall back to the pre-merge value when it has no entry yet.
            taskMode: res.taskMode ?? prev?.taskMode,
            // 压缩后估算值：重连/重启后 pi 仍报 tokens=null，必须保留（响应里的新值优先）。
            contextEstimate: typeof res.contextEstimate === "number" ? res.contextEstimate : prev?.contextEstimate,
            pendingEditorText: prev?.pendingEditorText,
          };
          const threads: Record<string, ThreadState> = { ...s.threads, [id]: merged };
          let openThreadIds = s.openThreadIds;
          let activeThreadId = s.activeThreadId;
          if (id !== threadId) {
            delete threads[threadId];
            openThreadIds = openThreadIds.map((x) => (x === threadId ? id : x));
            if (activeThreadId === threadId) activeThreadId = id;
          }
          return { threads, openThreadIds, activeThreadId };
        });
        // 占位阶段的输入存在文件夹键 n:cwd；重映射后 composer 改读 s:sessionFile，
        // 把在途文本搬过去（目标为空才搬），否则刚打的字会凭空消失。
        if (id !== threadId && !t.sessionFile && t.cwd && res.sessionFile) carryDraftTo(`n:${t.cwd}`, `s:${res.sessionFile}`);
        // A brand-new session just appeared on disk (temp id remapped to the
        // real session file); refresh the sidebar so it shows under its project.
        if (id !== threadId) get().refreshProjects();
        window.pi.thread
          .getThinkingLevels(id)
          .then((r: any) => set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], levels: r?.levels || ["off"] } } } : s)))
          .catch(() => {});
        return id;
      } catch (e: any) {
        // Keep the disk-rendered transcript visible; only mark the failure.
        set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], connected: false, error: e?.message || "connect failed" } } } : s));
        get().pushToast("error", "连接 pi 进程失败：" + (e?.message || e));
        return null;
      } finally {
        connectPromises.delete(threadId);
      }
    })();
    connectPromises.set(threadId, p);
    return p;
  },

  closeThread: async (id) => {
    try {
      await window.pi.thread.close(id);
    } catch {
      /* ignore */
    }
    earlierCache.delete(id);
    set((s) => {
      const openThreadIds = s.openThreadIds.filter((x) => x !== id);
      const threads = { ...s.threads };
      delete threads[id];
      let earlierLoaded: Record<string, number> | null = null;
      if (s.earlierLoaded[id] !== undefined) {
        earlierLoaded = { ...s.earlierLoaded };
        delete earlierLoaded![id];
      }
      let earlierExpandedNext: Record<string, boolean> | null = null;
      if (s.earlierExpanded[id]) {
        earlierExpandedNext = { ...s.earlierExpanded };
        delete earlierExpandedNext![id];
      }
      let activeThreadId = s.activeThreadId;
      if (activeThreadId === id) activeThreadId = openThreadIds[openThreadIds.length - 1] || null;
      const activeProjectCwd = activeThreadId ? threads[activeThreadId]?.cwd || null : null;
      return {
        openThreadIds,
        threads,
        activeThreadId,
        activeProjectCwd,
        // The thread is gone — its pending dialogs can never be answered; drop
        // them so a full-screen ExtUiModal backdrop doesn't stay up.
        extuiQueue: s.extuiQueue.filter((q) => q.threadId !== id),
        ...(earlierLoaded ? { earlierLoaded } : {}),
        ...(earlierExpandedNext ? { earlierExpanded: earlierExpandedNext } : {}),
      };
    });
  },

  toggleTui: async (threadId) => {
    const t = get().threads[threadId];
    // Drafts without a session file on disk can't be resumed by an interactive pi.
    if (!t?.sessionFile) return;
    if (get().tuiThreads[threadId]) {
      await get().exitTui(threadId);
      return;
    }
    // Entering: stop any in-flight RPC turn first, so the TUI process can take
    // over the session file without two writers.
    if (t.isStreaming) {
      try {
        await get().abortThread(threadId);
      } catch {
        /* abort is best-effort; the TUI still starts */
      }
    }
    set((s) => ({ tuiThreads: { ...s.tuiThreads, [threadId]: true } }));
  },

  exitTui: async (threadId) => {
    const was = !!get().tuiThreads[threadId];
    set((s) => {
      const next = { ...s.tuiThreads };
      delete next[threadId];
      return { tuiThreads: next, tuiDirty: was ? { ...s.tuiDirty, [threadId]: true } : s.tuiDirty };
    });
    if (!was) return;
    // The PTY itself is killed by TuiView's unmount. If this thread is still on
    // screen, reopen its RPC bridge now so it reloads whatever the TUI wrote.
    if (threadId === get().activeThreadId) await get().reopenTuiThread(threadId);
  },

  reopenTuiThread: async (threadId) => {
    const t = get().threads[threadId];
    set((s) => {
      const next = { ...s.tuiDirty };
      delete next[threadId];
      return { tuiDirty: next };
    });
    if (!t?.sessionFile || threadId !== get().activeThreadId) return;
    // Same pattern as repairSession: the running pi process still holds the
    // pre-TUI context — close and reopen so it reloads from the session file.
    try {
      await get().closeThread(threadId);
      await get().goToThread(t.cwd, t.sessionFile);
    } catch {
      /* best-effort; the thread stays browsable either way */
    }
  },

  setActiveThread: (id) =>
    set((s) => {
      const cwd = s.threads[id]?.cwd;
      return cwd
        ? { activeThreadId: id, activeProjectCwd: cwd, expandedProjects: { ...s.expandedProjects, [cwd]: true } }
        : { activeThreadId: id };
    }),

  newTask: async () => {
    let cwd: string | null = get().activeProjectCwd;
    if (!cwd) {
      const p = await window.pi.app.showOpenDialog("folder");
      if (!p || Array.isArray(p)) return;
      await window.pi.app.openProject(p);
      await get().refreshProjects();
      set({ activeProjectCwd: p, activeThreadId: null, expandedProjects: { ...get().expandedProjects, [p]: true } });
      cwd = p;
    }
    if (cwd) {
      // Flush any just-persisted current session into the sidebar before
      // switching to a fresh empty task.
      await get().refreshProjects();
      await get().openThread(cwd);
    }
  },

  sendPrompt: async (threadId, text, images, attachments, mode) => {
    const trimmed = (text || "").trim();
    const hasImg = !!images && images.length > 0;
    const hasAtt = !!attachments && attachments.length > 0;
    if (!trimmed && !hasImg && !hasAtt) return null;

    // Built-in TUI slash commands cannot be executed through the RPC prompt
    // path (pi would hand them to the model as literal text). Route the ones
    // MPI supports to their dedicated calls instead.
    // If a send fails after the composer has already cleared its input, put
    // the content back into this thread's draft so nothing is lost (p-a-d #15).
    const restoreDraft = (id: string) => {
      const key = draftKeyFor(get().threads[id], id);
      if (!key) return;
      get().setDraft(key, {
        text: trimmed,
        images: (images || []).map((im) => ({
          id: uid(),
          dataUrl: `data:${im.mimeType};base64,${im.data}`,
          base64: im.data,
          mimeType: im.mimeType,
        })),
        files: (attachments || [])
          .filter((a) => !a.quote)
          .map((f) => ({ abs: f.abs, name: f.name, ...(f.poster ? { poster: f.poster } : {}) })),
        quotes: (attachments || [])
          .filter((a): a is PromptAttachment & { quote: NonNullable<PromptAttachment["quote"]> } => !!a.quote)
          .map((a) => ({ id: uid(), ...a.quote! })),
      });
    };

    if (!hasImg && !hasAtt) {
      const compactMatch = trimmed.match(/^\/compact(?:\s+([\s\S]*))?$/i);
      if (compactMatch) {
        const t = get().threads[threadId];
        if (t?.isStreaming || t?.compacting) {
          const zh = get().config?.language === "zh";
          get().pushToast("info", zh ? "当前会话仍在执行中，结束后再压缩" : "The session is still running — compact after it finishes");
          return null;
        }
        const tid = await get().ensureConnected(threadId);
        if (!tid) {
          restoreDraft(threadId); // ensureConnected already toasted the failure
          return null;
        }
        await get().compactContext(tid, compactMatch[1]?.trim() || undefined);
        return null;
      }
    }
    const wasStreaming = !!get().threads[threadId]?.isStreaming;
    // Marks the moment this prompt was issued; a real LLM turn's agent_start
    // (emitted within milliseconds of the RPC response) will be >= sentAt.
    const sentAt = Date.now();
    const optimisticTitle = getDisplayThreadTitle(null, trimmed, get().config?.language || "en").trim().slice(0, 80);
    const optimistic: ViewMessage = {
      key: `opt-${uid()}`,
      role: "user",
      text: trimmed,
      images: (images || []).map((im) => ({ dataUrl: `data:${im.mimeType};base64,${im.data}`, mimeType: im.mimeType })),
      // Quote attachments render as 💬 chips beside the bubble; their note
      // carries the quoted passage itself.
      attachments: (attachments || []).map((file) =>
        file.quote
          ? { name: "引用", kind: "quote" as const, note: file.quote.text.slice(0, 4000), path: file.quote.sessionFile }
          : { name: file.name, path: file.abs },
      ),
      timestamp: Date.now(),
      sendKind: wasStreaming ? (mode === "followUp" ? "followUp" : "steer") : undefined,
    };
    // Show the user's bubble immediately, even if the process is still
    // connecting in the background — the chat must never look frozen.
    set((s) => {
      const t = s.threads[threadId];
      if (!t) return s;
      const hasUserMessage = t.messages.some((message) => message.role === "user");
      return {
        threads: {
          ...s.threads,
          [threadId]: {
            ...t,
            // Preserve an explicit name given at creation time (release-review
            // sessions are titled with the version number); otherwise derive.
            sessionName: t.isNewSession
              ? ((t.sessionName && !/^(?:new thread|new task|新线程|新建任务)$/i.test(t.sessionName) ? t.sessionName : null) || optimisticTitle || null)
              : (t.sessionName || (!hasUserMessage && optimisticTitle ? optimisticTitle : null)),
            isNewSession: false,
            creatingSession: false,
            messages: [...t.messages, optimistic],
            isStreaming: true,
            // 「思考中 · Ns」的计时起点：按下发送这一刻（sentAt），不是占位行挂载时刻。
            turnStartedAt: sentAt,
            error: undefined,
          },
        },
      };
    });
    // A disk-rendered or brand-new thread may not have a live process yet.
    // ensureConnected keeps the optimistic bubble across the connect/remap and
    // resolves with the thread's final id (a new task starts under a temp id).
    const tid = await get().ensureConnected(threadId);
    if (!tid) {
      // Connection failed: roll back the bubble and restore the input. The
      // thread is still under its original id (remap only happens on success).
      set((s) => {
        const t = s.threads[threadId];
        if (!t) return s;
        return { threads: { ...s.threads, [threadId]: { ...t, isStreaming: false, messages: t.messages.filter((m) => m.key !== optimistic.key) } } };
      });
      restoreDraft(threadId);
      return null;
    }
    const piImages = (images || []).map((im) => ({ type: "image", data: im.data, mimeType: im.mimeType }));
    let delivered = false;
    try {
      if (wasStreaming) {
        // mode: "steer" interrupts current work; "followUp" waits until agent finishes
        if (mode === "followUp") {
          await window.pi.thread.followUp({ threadId: tid, text: trimmed, images: piImages, attachments });
        } else {
          await window.pi.thread.steer({ threadId: tid, text: trimmed, images: piImages, attachments });
        }
      } else {
        await window.pi.thread.prompt({ threadId: tid, text: trimmed, images: piImages, attachments });
      }
      delivered = true;
    } catch (e: any) {
      // The message never reached pi: drop the optimistic bubble and put the
      // content back into the composer so it can be resent. A failed steer /
      // followUp leaves the in-flight turn untouched — only toast about it.
      set((s) => {
        const t = s.threads[tid];
        if (!t) return s;
        return {
          threads: {
            ...s.threads,
            [tid]: {
              ...t,
              isStreaming: wasStreaming ? t.isStreaming : false,
              error: wasStreaming ? t.error : e?.message || "prompt failed",
              messages: t.messages.filter((m) => m.key !== optimistic.key),
            },
          },
        };
      });
      restoreDraft(tid);
      get().pushToast("error", e?.message || "prompt failed");
    }
    if (delivered) {
      // Pi creates/persists a new session lazily on its first prompt. A sidebar
      // refresh failure must not be reported as a send failure.
      try {
        await get().refreshProjects();
      } catch {
        /* best effort */
      }
      if (!wasStreaming) {
        // Extension commands (/mem0-status, …) complete without starting an LLM
        // turn, so no agent_start/agent_settled will ever arrive to release the
        // optimistic streaming lock set above. Reconcile after a short grace
        // period: if a real turn had started, its agent_start already recorded
        // lastAgentStart >= sentAt and we must not touch it.
        setTimeout(() => {
          const t2 = get().threads[tid];
          if (!t2 || !t2.isStreaming || t2.streaming) return;
          if (t2.lastAgentStart && t2.lastAgentStart >= sentAt) return; // real turn started
          set((s) => {
            const th = s.threads[tid];
            if (!th) return s;
            let messages = th.messages;
            for (let i = messages.length - 1; i >= 0; i--) {
              if (messages[i].key.startsWith("opt-")) {
                // Promote the un-promoted command bubble so it renders as a
                // normal user message instead of staying in pending state.
                messages = [...messages];
                messages[i] = { ...messages[i], key: `u-${uid()}` };
                break;
              }
            }
            return { threads: { ...s.threads, [tid]: { ...th, isStreaming: false, messages } } };
          });
        }, 800);
      }
    }
    return tid;
  },

  startReleaseReview: async ({ cwd, nextVersion, message }) => {
    const name = `v${nextVersion}`;
    const id = await get().openThread(cwd, undefined, undefined, name);
    if (!id) return false;
    // sendPrompt resolves with the thread's final id (a new task starts under
    // a temp id that is remapped once pi connects).
    const tid = await get().sendPrompt(id, message);
    const finalId = tid || id;
    // Pin the title to the version number: pi session name + local state + sidebar.
    await get().renameThread(finalId, name);
    return true;
  },

  setPendingFollowUp: (threadId, pending) => {
    set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], pendingFollowUp: pending } } } : s));
  },

  sendPendingSteering: async (threadId) => {
    const p = get().threads[threadId]?.pendingFollowUp;
    if (!p) return;
    get().setPendingFollowUp(threadId, null);
    const { imgs, atts } = pendingToArgs(p);
    await get().sendPrompt(threadId, pendingPromptText(p), imgs, atts, "steer");
  },

  abortThread: async (id) => {
    try {
      await window.pi.thread.abort(id);
    } catch (e: any) {
      get().pushToast("error", e?.message || "abort failed");
    }
  },

  compactContext: async (threadId, instructions) => {
    const t = get().threads[threadId];
    if (!t || !t.connected || t.isStreaming || t.compacting) return;
    set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], compacting: true, compactionFailure: null } } } : s));
    try {
      const res: any = await window.pi.thread.compact({ threadId, instructions });
      set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], compacting: false } } } : s));
      const zh = get().config?.language === "zh";
      const before = typeof res?.tokensBefore === "number" ? res.tokensBefore.toLocaleString() : null;
      const after = typeof res?.estimatedTokensAfter === "number" ? res.estimatedTokensAfter.toLocaleString() : null;
      if (before && after) {
        get().pushToast("success", zh ? `上下文已压缩：${before} → 约 ${after} tokens` : `Context compacted: ${before} → ~${after} tokens`);
      } else {
        get().pushToast("success", zh ? "上下文已压缩" : "Context compacted");
      }
    } catch (e: any) {
      set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], compacting: false } } } : s));
      const zh = get().config?.language === "zh";
      // The compaction_end event (emitted before the RPC response) carries
      // pi's authoritative aborted flag; give its flush a frame to land.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const rec = get().threads[threadId]?.compactionFailure;
      if (rec?.aborted) {
        get().pushToast("info", zh ? "压缩已取消" : "Compaction cancelled");
      } else {
        get().pushToast("error", e?.message || (zh ? "压缩失败" : "compaction failed"));
      }
    }
  },

  setEarlierExpanded: (threadId, open) => {
    set((s) => (s.earlierExpanded[threadId] === open ? s : { earlierExpanded: { ...s.earlierExpanded, [threadId]: open } }));
  },

  loadEarlierMessages: async (threadId) => {
    const t = get().threads[threadId];
    // 幂等：已加载（含「加载过但为空」）不重取；无会话文件（未连接占位）不可取。
    if (!t?.sessionFile || earlierCache.has(threadId)) return;
    try {
      const res: any = await window.pi.thread.earlierMessages({ sessionFile: t.sessionFile });
      const msgs: any[] = Array.isArray(res?.messages) ? res.messages : [];
      if (msgs.length === 0) {
        set((s) => ({ earlierLoaded: { ...s.earlierLoaded, [threadId]: 0 } }));
        return;
      }
      const { views, toolRuns } = historyToView(msgs);
      // 历史消息里的工具调用都已完成——补齐缺失结果，避免渲染成「运行中」。
      for (const tr of Object.values(toolRuns)) {
        if (!tr.completed) tr.running = false;
      }
      // key 加前缀：与活跃视图的 hu-N/ha-N 键空间隔离（导航跳转/DOM 属性依赖唯一性）。
      for (const v of views) v.key = `e-${v.key}`;
      earlierCache.set(threadId, { views, toolRuns });
      set((s) => ({ earlierLoaded: { ...s.earlierLoaded, [threadId]: views.length } }));
    } catch {
      // 展示性懒加载失败不影响主流程；不写缓存，下次点击可重试。
    }
  },

  repairSession: async (threadId) => {
    const t = get().threads[threadId];
    if (!t?.sessionFile || t.repairing) return;
    set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], repairing: true } } } : s));
    const zh = get().config?.language === "zh";
    try {
      const res: any = await window.pi.thread.repairSession({ threadId, sessionFile: t.sessionFile });
      if (res?.ok && res.changed > 0) {
        get().pushToast("success", zh ? `会话已修复（${res.changed} 处），正在重新加载…` : `Session repaired (${res.changed} change(s)), reloading…`);
        // The running pi process still holds the old context — reopen so it
        // reloads from the repaired file.
        const cwd = t.cwd;
        const file = t.sessionFile;
        await get().closeThread(threadId);
        await get().goToThread(cwd, file);
      } else if (res?.ok) {
        get().pushToast("info", zh ? "未发现可自动修复的问题，错误可能来自其他原因" : "No auto-repairable issues found — the error may have another cause");
      } else {
        get().pushToast("error", res?.error || (zh ? "会话修复失败" : "Session repair failed"));
      }
    } catch (e: any) {
      get().pushToast("error", e?.message || (zh ? "会话修复失败" : "Session repair failed"));
    } finally {
      set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], repairing: false } } } : s));
    }
  },

  setSoundOnComplete: async (on) => {
    try {
      const config = await window.pi.app.setConfig({ soundOnComplete: on });
      set({ config });
    } catch (e: any) {
      get().pushToast("error", e?.message || "Failed to update settings");
    }
  },

  setServerConfig: async (patch) => {
    try {
      const config = await window.pi.app.setConfig(patch);
      set({ config });
    } catch (e: any) {
      const zh = useStore.getState().config?.language === "zh";
      get().pushToast("error", e?.message || (zh ? "保存服务器设置失败" : "Failed to save server settings"));
      throw e;
    }
  },
  setVoiceConfig: async (patch) => {
    try {
      const current = useStore.getState().config?.voice;
      const next = { ...(current || {}), ...patch };
      // Drop keys explicitly cleared to undefined so the persisted object stays lean.
      for (const key of Object.keys(next) as (keyof typeof next)[]) {
        if (next[key] === undefined) delete next[key];
      }
      const config = await window.pi.app.setConfig({ voice: next });
      set({ config });
    } catch (e: any) {
      get().pushToast("error", e?.message || "Failed to update settings");
    }
  },

  refreshOpenThreadModels: async () => {
    const connected = Object.entries(get().threads).filter(([, thread]) => thread.connected);
    const results = await Promise.allSettled(
      connected.map(async ([id]) => ({ id, response: await window.pi.thread.refreshModels(id) })),
    );
    set((state) => {
      const threads = { ...state.threads };
      for (const result of results) {
        if (result.status !== "fulfilled") continue;
        const { id, response } = result.value as { id: string; response: { models?: ModelInfo[] } };
        const thread = threads[id];
        if (thread) threads[id] = { ...thread, models: response?.models || [] };
      }
      return { threads };
    });
  },

  setModel: async (id, provider, modelId) => {
    if (!(await get().ensureConnected(id))) return;
    try {
      const res: any = await window.pi.thread.setModel({ threadId: id, provider, modelId });
      const nextModel = res?.model || res || { provider, id: modelId };
      set((s) =>
        s.threads[id]
          ? {
              threads: {
                ...s.threads,
                [id]: {
                  ...s.threads[id],
                  model: nextModel,
                  // Manual selection exits auto mode for this thread (user-confirmed).
                  autoEnabled: false,
                  autoStatus: null,
                  ...(typeof res?.thinkingLevel === "string" ? { thinking: res.thinkingLevel } : {}),
                },
              },
            }
          : s,
      );
      window.pi.thread
        .getThinkingLevels(id)
        .then((r: any) => set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], levels: r?.levels || ["off"] } } } : s)))
        .catch(() => {});
      // 新模型不支持用户本意档位时提示一次（本意已保留，切回支持的模型会自动恢复）。
      const down = res?.downgraded as { from?: string; to?: string } | undefined;
      if (down?.from && down?.to) {
        const zh = get().config?.language === "zh";
        get().pushToast(
          "info",
          zh
            ? `该模型不支持思考等级「${reasoningLevelLabel(down.from, "zh")}」，已降到「${reasoningLevelLabel(down.to, "zh")}」；切回支持的模型会自动恢复。`
            : `This model has no thinking level “${down.from}” — using “${down.to}”. It restores automatically when a supporting model is selected again.`,
        );
      }
    } catch (e: any) {
      get().pushToast("error", e?.message || "set model failed");
    }
  },

  // P1-12: toggle auto mode. Main resolves the initial model for empty sessions
  // (res.initial); later switches arrive via the pi:autoModel notify.
  setAutoModel: async (id, enabled) => {
    if (!(await get().ensureConnected(id))) return;
    try {
      const res: any = await window.pi.thread.setAutoModel({ threadId: id, enabled });
      set((s) =>
        s.threads[id]
          ? {
              threads: {
                ...s.threads,
                [id]: {
                  ...s.threads[id],
                  autoEnabled: enabled,
                  autoStatus: null,
                  ...(res?.initial ? { model: res.initial } : {}),
                },
              },
            }
          : s,
      );
    } catch (e: any) {
      get().pushToast("error", e?.message || "auto mode toggle failed");
    }
  },

  setThinking: async (id, level, options) => {
    // ensureConnected may remap a draft's temp id to the live bridge id — use
    // the returned id for the RPC or main answers "Thread not open".
    const live = await get().ensureConnected(id);
    if (!live) return false;
    try {
      const res: any = await window.pi.thread.setThinking({ threadId: live, level });
      const effectiveLevel = typeof res?.thinkingLevel === "string" ? res.thinkingLevel : level;
      set((s) => (s.threads[live] ? { threads: { ...s.threads, [live]: { ...s.threads[live], thinking: effectiveLevel } } } : s));
      return true;
    } catch (e: any) {
      // silent：调用方自己解释失败原因。任务模式预设遇到模型不支持的档位是**预期内**
      // 分支（2026-10-15 实测：切「审查」时把英文原始报错弹成红色 error toast，与下面
      // 那句中文提示重复），不能再走通用错误通道。
      if (!options?.silent) get().pushToast("error", e?.message || "set thinking failed");
      return false;
    }
  },

  newSessionInThread: async (id) => {
    const current = get().threads[id];
    if (!current) return;
    // Reset the title before the RPC starts so the old session name cannot
    // remain in the header while the new session is being created.
    set((s) => (s.threads[id]
      ? { threads: { ...s.threads, [id]: { ...s.threads[id], sessionName: null, isNewSession: true, creatingSession: true } } }
      : s));
    if (!(await get().ensureConnected(id))) {
      set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], isNewSession: false, creatingSession: false } } } : s));
      return;
    }
    try {
      const res: any = await window.pi.thread.newSession(id);
      if (res?.cancelled) {
        set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], isNewSession: false, creatingSession: false } } } : s));
        return;
      }
      const newId = res.threadId || id;
      const { views, toolRuns } = historyToView(res.messages || [], res.branchMessages || []);
      const thread: ThreadState = {
        ...emptyThread(res.cwd || get().threads[id]?.cwd || ""),
        sessionFile: res.sessionFile,
        // A newly created session starts unnamed; its first prompt supplies
        // the display title. Do not carry the previous session name across.
        sessionName: null,
        isNewSession: true,
        creatingSession: false,
        model: res.model,
        models: res.models || get().threads[id]?.models || [],
        thinking: res.thinkingLevel || "off",
        commands: res.commands || [],
        messages: views,
        toolRuns,
        permission: res.permission || get().threads[id]?.permission || defaultPermission(),
      };
      set((s) => {
        const threads: Record<string, ThreadState> = { ...s.threads, [newId]: thread };
        if (newId !== id) delete threads[id];
        const openThreadIds = s.openThreadIds.map((x) => (x === id ? newId : x));
        return { threads, openThreadIds, activeThreadId: newId };
      });
      if (newId !== id) get().refreshProjects();
    } catch (e: any) {
      set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], isNewSession: false, creatingSession: false } } } : s));
      get().pushToast("error", e?.message || "new session failed");
    }
  },

  // Native pi fork semantics: branch BEFORE the selected user message; its text
  // comes back as selectedText and is prefilled in the editor for re-sending.
  forkThread: async (id, entryId) => {
    const liveId = await get().ensureConnected(id);
    if (!liveId) return;
    const source = get().threads[liveId];
    const zh = get().config?.language === "zh";
    if (!source || source.isStreaming) {
      get().pushToast("warning", zh ? "请等待当前回复结束后再创建分支。" : "Wait for the current reply to finish before forking.");
      return;
    }
    try {
      const res: any = await window.pi.thread.fork({ threadId: liveId, entryId });
      if (res?.cancelled) return;
      const newId = res.threadId || liveId;
      const next = threadFromResponse(res, source, res.selectedText || undefined);
      set((s) => {
        const threads: Record<string, ThreadState> = { ...s.threads };
        if (newId !== liveId) {
          threads[liveId] = { ...source, connected: false, isStreaming: false, streaming: null };
        }
        threads[newId] = next;
        const openThreadIds =
          newId === liveId || s.openThreadIds.includes(newId) ? s.openThreadIds : [...s.openThreadIds, newId];
        return { threads, openThreadIds, activeThreadId: newId, activeProjectCwd: next.cwd };
      });
      get().pushToast("info", zh ? "已从所选消息创建分支，原提示词已放入输入框。" : "Forked from the selected message; its prompt is in the editor.");
      get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || "fork failed");
    }
  },

  // Native pi clone semantics: duplicate the whole current active branch into a new session.
  // 交接语义（用户 2026-10-13 定稿）：选中的文字就是新会话的提示词，且**直接开跑**，
  // 不需要用户在新会话里再按一次发送。
  handoffToNewSession: async (cwd, sessionFile, prompt, name) => {
    const zh = get().config?.language === "zh";
    const live = sessionFile ? get().threads[sessionFile] : null;
    // 继承源：优先活会话状态（字段最全），否则从磁盘会话文件读（只有 model / thinking）。
    let inherit: { model?: { provider: string; id: string } | null; thinking?: string; permission?: PermissionLevel; taskMode?: string | null } = {};
    if (live) {
      inherit = { model: live.model, thinking: live.thinking, permission: live.permission, taskMode: live.taskMode };
    } else if (sessionFile) {
      try {
        const hist: any = await window.pi.thread.loadHistory({ cwd, sessionFile });
        inherit = { model: hist?.model || null, thinking: typeof hist?.thinkingLevel === "string" ? hist.thinkingLevel : undefined };
      } catch {
        // 读不到就只建空会话：交接不该因为读历史失败而失败
      }
    }
    const newId = await get().openThread(cwd, undefined);
    if (!newId) return;
    const liveId = await get().ensureConnected(newId);
    if (!liveId) return;
    // 顺序有讲究：任务模式会连带写 thinking + 权限，所以先应用它，再逐项覆盖。
    const inherited: string[] = [];
    // 会话名：用交接文档的一级标题（见 handoffWithDoc）。不设的话 pi 会拿首条消息推导标题，
    // 而交接的首条消息每次都一样 → 所有交接会话重名（用户 2026-10-26 反馈）。
    if (name) {
      await get().renameThread(liveId, name).catch(() => undefined);
      inherited.push(zh ? "标题" : "title");
    }
    if (inherit.taskMode) {
      await get().applyTaskMode(liveId, inherit.taskMode).catch(() => {});
      inherited.push(zh ? "任务模式" : "task mode");
    }
    if (inherit.model?.provider && inherit.model?.id) {
      await get().setModel(liveId, inherit.model.provider, inherit.model.id);
      inherited.push(zh ? "模型" : "model");
    }
    if (inherit.thinking) {
      // 源会话的档位不一定被新会话的模型支持（实测：切「审查」时弹过英文原始报错）。
      // 失败只说明一句，并别把它当成「已继承」。
      const applied = await get().setThinking(liveId, inherit.thinking, { silent: true });
      if (applied) {
        inherited.push(zh ? "思考等级" : "thinking level");
      } else {
        get().pushToast(
          "info",
          zh
            ? `源会话的思考等级「${reasoningLevelLabel(inherit.thinking, "zh")}」当前模型不支持，未继承。`
            : `The source session's thinking level “${inherit.thinking}” isn't supported by this model — not inherited.`,
        );
      }
    }
    if (inherit.permission) {
      await get().setPermission(liveId, inherit.permission);
      inherited.push(zh ? "权限" : "permission");
    }
    // 配置就位后（必须在继承之后：换模型/权限要发生在第一轮之前）把选中文字作为
    // 新会话的首条提示词发出去——「交接」到这里才算真的开始。
    const firstPrompt = (prompt || "").trim();
    if (firstPrompt) await get().sendPrompt(liveId, firstPrompt);
    const scope = inherited.join(zh ? "、" : ", ") || (zh ? "默认配置" : "defaults");
    get().pushToast(
      "info",
      zh ? `已交接到新会话（继承 ${scope}）${firstPrompt ? "，提示词已发出" : ""}` : `Handed off to a new session (inherited ${scope})${firstPrompt ? "; prompt sent" : ""}`,
    );
  },

  /** 交接（带文档）：用当前会话的模型写一份交接文档，新会话首条提示词只指向它。
   *  模型不可用时主进程会退化为最近几轮原文；文档落在 <cwd>/.mpi/handoff/。 */
  handoffWithDoc: async (cwd, sessionFile) => {
    const zh = get().config?.language === "zh";
    if (!sessionFile) {
      get().pushToast("warning", zh ? "当前会话还没有落盘，先用「原地新建会话」" : "This session has no file yet — use new-session-in-place");
      return;
    }
    // 串行化：交接里那轮写文档本身就是「在源会话里跑一轮」，连点两下会排队第二个
    // 写文档回合；更糟的是新会话建好之后那一下会走「空会话 → 原地新建」，
    // 而原地新建会 abort 正在跑的首轮（2026-10-26 实测）。这里直接忽略重复点击。
    if (get().handoffPending) {
      get().pushToast("info", zh ? "交接正在进行中，这次点击已忽略。" : "A handoff is already running — this click was ignored.");
      return;
    }
    set({ handoffPending: Date.now() });
    try {
      let res: any = null;
      try {
        res = await window.pi.thread.handoffDoc({ cwd, sessionFile });
      } catch (e: any) {
        get().pushToast("error", e?.message || (zh ? "生成交接文档失败" : "Handoff document failed"));
        return;
      }
      if (!res?.ok || !res.path) {
        get().pushToast("error", res?.error || (zh ? "生成交接文档失败" : "Handoff document failed"));
        return;
      }
      const kickoff = zh
        ? `本会话从上一个会话交接而来。
先读交接文档：${res.path}
然后从文档里的「未完成 / 下一步」接着做；有不清楚的地方先问我。`
        : `This session continues from a previous one.
Read the handoff document first: ${res.path}
Then pick up from its "Next steps" section; ask me if something is unclear.`;
      get().pushToast("info", zh ? `交接文档：${res.path}` : `Handoff doc: ${res.path}`);
      // 新会话用交接文档自己的标题当会话名（用户 2026-10-26：文档标题写得好，直接用它，保持连续性）。
      await get().handoffToNewSession(cwd, sessionFile, kickoff, typeof res.title === "string" ? res.title : undefined);
    } finally {
      set({ handoffPending: null });
    }
  },
  cloneThread: async (id) => {
    const liveId = await get().ensureConnected(id);
    if (!liveId) return;
    const source = get().threads[liveId];
    const zh = get().config?.language === "zh";
    if (!source || source.isStreaming) {
      get().pushToast("warning", zh ? "请等待当前回复结束后再克隆。" : "Wait for the current reply to finish before cloning.");
      return;
    }
    try {
      const res: any = await window.pi.thread.clone({ threadId: liveId });
      if (res?.cancelled) return;
      const newId = res.threadId || liveId;
      const next = threadFromResponse(res, source);
      set((s) => {
        const threads: Record<string, ThreadState> = { ...s.threads };
        if (newId !== liveId) {
          threads[liveId] = { ...source, connected: false, isStreaming: false, streaming: null };
        }
        threads[newId] = next;
        const openThreadIds =
          newId === liveId || s.openThreadIds.includes(newId) ? s.openThreadIds : [...s.openThreadIds, newId];
        return { threads, openThreadIds, activeThreadId: newId, activeProjectCwd: next.cwd };
      });
      get().pushToast("info", zh ? "已克隆会话（完整复制当前分支）。" : "Session cloned (full copy of the current branch).");
      get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || "clone failed");
    }
  },

  renameThread: async (id, name) => {
    if (!(await get().ensureConnected(id))) return;
    try {
      await window.pi.thread.setName({ threadId: id, name });
      set((s) => (s.threads[id] ? { threads: { ...s.threads, [id]: { ...s.threads[id], sessionName: name } } } : s));
      get().refreshProjects();
    } catch (e: any) {
      get().pushToast("error", e?.message || "rename failed");
    }
  },

  setSidebarTab: (t) => set({ sidebarTab: t }),
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  togglePreview: () =>
    set((s) => {
      // 右侧槽互斥：任一侧板占着槽时，切换预览 = 把槽让回预览。
      if (s.todoPanelOpen || s.automationOpen || s.pluginsOpen || s.appsOpen || s.messagingOpen || s.zhiyaPanelOpen || s.terminalOpen) {
        return {
          todoPanelOpen: false,
          automationOpen: false,
          pluginsOpen: false,
          appsOpen: false,
          messagingOpen: false,
          zhiyaPanelOpen: false,
          terminalOpen: false,
          sidePanelExpanded: false,
          previewOpen: true,
        };
      }
      return {
        previewOpen: !s.previewOpen,
        previewExpanded: s.previewOpen ? false : s.previewExpanded,
      };
    }),
  togglePreviewExpanded: () =>
    set((s) => ({
      previewExpanded: s.previewOpen ? !s.previewExpanded : false,
    })),

  loadFileTree: async (cwd, rel) => {
    const key = treeKey(cwd, rel);
    try {
      const nodes = await window.pi.app.getFileTree(cwd, rel);
      set((s) => ({ fileTree: { ...s.fileTree, [key]: { nodes, loaded: true, expanded: s.fileTree[key]?.expanded ?? true } } }));
    } catch (e: any) {
      get().pushToast("error", e?.message || "load tree failed");
    }
  },

  toggleFolder: (cwd, rel) => {
    const key = treeKey(cwd, rel);
    const cur = get().fileTree[key];
    if (cur?.expanded) {
      set((s) => ({ fileTree: { ...s.fileTree, [key]: { ...cur, expanded: false } } }));
      return;
    }
    if (cur?.loaded) {
      set((s) => ({ fileTree: { ...s.fileTree, [key]: { ...cur, expanded: true } } }));
      return;
    }
    set((s) => ({ fileTree: { ...s.fileTree, [key]: { nodes: [], loaded: false, expanded: true } } }));
    get().loadFileTree(cwd, rel);
  },

  refreshFileTree: async (cwd, rel) => {
    if (rel) {
      await get().loadFileTree(cwd, rel);
      return;
    }
    // Empty-space menu: reload the root plus every loaded subfolder of this
    // project so a single click picks up all manual file changes.
    const st = get();
    const prefix = `${cwd}::`;
    for (const key of Object.keys(st.fileTree)) {
      if (!key.startsWith(prefix) || !st.fileTree[key]?.loaded) continue;
      void get().loadFileTree(cwd, key.slice(prefix.length));
    }
  },

  loadPreviewTab: async (id) => {
    const tab = get().previewTabs.find((t) => t.id === id);
    if (!tab) return;
    set((s) => ({ previewTabs: s.previewTabs.map((t) => (t.id === id ? { ...t, loading: true, payload: null } : t)) }));
    try {
      const payload = await window.pi.app.readPreview(tab.path, tab.root || undefined);
      set((s) => ({ previewTabs: s.previewTabs.map((t) => (t.id === id ? { ...t, loading: false, payload } : t)) }));
    } catch (e: any) {
      const message = e?.message || "read failed";
      set((s) => ({
        previewTabs: s.previewTabs.map((t) =>
          t.id === id
            ? { ...t, loading: false, payload: { name: t.path.split(/[\\/]/).pop() || t.path, ext: "", size: 0, kind: "missing" as const, message } }
            : t,
        ),
      }));
    }
  },

  openPreview: async (abs, projectRoot) => {
    const existing = get().previewTabs.find((t) => t.path.toLowerCase() === abs.toLowerCase());
    if (!existing) {
      const newId = uid();
      set((s) => ({
        previewOpen: true,
        // 右侧槽互斥：预览抢占槽位，关掉任一侧板（含展开态）。
        todoPanelOpen: false,
        automationOpen: false,
        pluginsOpen: false,
        appsOpen: false,
        messagingOpen: false,
        zhiyaPanelOpen: false,
        sidePanelExpanded: false,
        previewTabs: [...s.previewTabs, { id: newId, path: abs, root: projectRoot || null, payload: null, loading: true }],
        activePreviewId: newId,
      }));
      await get().loadPreviewTab(newId);
      return;
    }
    // Always make the panel visible — e.g. docking back while it is hidden.
    const anySidePanel =
      get().todoPanelOpen || get().automationOpen || get().pluginsOpen || get().appsOpen || get().messagingOpen || get().zhiyaPanelOpen;
    if (!get().previewOpen || anySidePanel || existing.id !== get().activePreviewId) {
      set({
        previewOpen: true,
        todoPanelOpen: false,
        automationOpen: false,
        pluginsOpen: false,
        appsOpen: false,
        messagingOpen: false,
        zhiyaPanelOpen: false,
        sidePanelExpanded: false,
        activePreviewId: existing.id,
      });
    }
    // Re-reading keeps a clicked/refreshed tab current even when it was already open.
    await get().loadPreviewTab(existing.id);
  },

  closePreviewTab: (id) =>
    set((s) => {
      const tabs = s.previewTabs.filter((t) => t.id !== id);
      let active = s.activePreviewId;
      if (active === id) {
        // Fall back to the tab that took its place (next), else the previous one.
        const idx = s.previewTabs.findIndex((t) => t.id === id);
        active = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
      }
      return { previewTabs: tabs, activePreviewId: active };
    }),

  closeOtherPreviewTabs: (id) =>
    set((s) => ({
      previewTabs: s.previewTabs.filter((t) => t.id === id),
      activePreviewId: id,
    })),

  closeAllPreviewTabs: () => set({ previewTabs: [], activePreviewId: null }),

  setActivePreview: (id) => {
    if (get().previewTabs.some((t) => t.id === id)) set({ activePreviewId: id });
  },

  reorderPreviews: (dragId, overId, pos) =>
    set((s) => {
      const from = s.previewTabs.findIndex((t) => t.id === dragId);
      const to = s.previewTabs.findIndex((t) => t.id === overId);
      if (from < 0 || to < 0 || from === to) return s;
      const tabs = [...s.previewTabs];
      const [moved] = tabs.splice(from, 1);
      let insertAt = tabs.findIndex((t) => t.id === overId);
      if (pos === "after") insertAt += 1;
      tabs.splice(insertAt, 0, moved);
      return { previewTabs: tabs };
    }),

  closePreview: () =>
    set({
      previewOpen: false,
      previewExpanded: false,
    }),

  pushToast: (kind, text) => {
    const id = uid();
    set((s) => ({
      // Keep the source copy so a toast created before config bootstrap is
      // re-rendered in the selected language once the config arrives.
      toasts: [...s.toasts, { id, kind, text: String(text) }],
    }));
    setTimeout(() => get().dismissToast(id), 5200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  askConfirm: (ask) => set({ confirmAsk: ask }),
  closeConfirm: () => set({ confirmAsk: null }),

  handleEvent: (threadId, event) => {
    // Queued and folded into one store update per frame (see scheduleEventFlush).
    eventQueue.push({ threadId, event });
    scheduleEventFlush();
  },

  handleExtUi: (threadId, req) => {
    const m = req?.method;
    if (m === "notify") {
      get().pushToast(req.notifyType === "error" ? "error" : req.notifyType === "warning" ? "warning" : "info", (req.message || req.title || "") as string);
      return;
    }
    if (m === "set_editor_text") {
      set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], pendingEditorText: req.text as string } } } : s));
      return;
    }
    if (m === "setTitle") {
      if (req.title) document.title = String(req.title);
      return;
    }
    if (m === "setStatus" || m === "setWidget") return; // not surfaced yet
    // dialog methods -> queue
    if (m === "select" || m === "confirm" || m === "input" || m === "editor") {
      set((s) => ({
        extuiQueue: [...s.extuiQueue, { threadId, request: req }],
        // Confirmation cards belong above the relevant thread's composer.
        activeThreadId: (m === "select" || m === "confirm") && s.threads[threadId] ? threadId : s.activeThreadId,
      }));
      return;
    }
  },

  respondExtUi: (threadId, id, payload) => {
    window.pi.thread
      .extuiResponse({ threadId, id, payload })
      .then((res: any) => {
        // main reports side effects of the click (persistent tool trust).
        if (!res || typeof res !== "object") return;
        const zh = get().config?.language === "zh";
        if (typeof res.trustedAdded === "string" && res.trustedAdded) {
          get().pushToast(
            "success",
            zh
              ? `已始终允许工具 ${res.trustedAdded}（跨会话生效，可在设置中撤销）`
              : `Tool ${res.trustedAdded} is now always allowed across sessions (revoke in Settings)`,
          );
        }
      })
      .catch(() => {});
    set((s) => ({ extuiQueue: s.extuiQueue.filter((q) => q.request.id !== id) }));
  },

  /**
   * 该请求已被**桌面之外**的一方应答（手机端 ui.respond、或渠道线程的自动取消）。
   * 桌面端的卡片/弹窗只认本地点击，主进程必须显式告知，否则会一直挂着。
   */
  resolveExtUiExternally: (id, source) => {
    const queue = get().extuiQueue;
    if (!queue.some((q) => String(q.request.id) === String(id))) return;
    if (source === "remote") {
      const zh = get().config?.language === "zh";
      get().pushToast(
        "info",
        zh ? "该确认已在手机端处理，卡片已收起" : "Answered on your phone — the card was dismissed",
      );
    }
    set((s) => ({ extuiQueue: s.extuiQueue.filter((q) => String(q.request.id) !== String(id)) }));
  },

  setChoiceDraft: (panelKey, qIndex, answer) => {
    set((s) => {
      const drafts = { ...s.choiceDrafts };
      const cur = { ...(drafts[panelKey] || {}) };
      if (answer === null) delete cur[qIndex];
      else cur[qIndex] = answer;
      if (Object.keys(cur).length) drafts[panelKey] = cur;
      else delete drafts[panelKey];
      return { choiceDrafts: drafts };
    });
  },

  clearChoiceDraft: (panelKey) => {
    set((s) => {
      if (!s.choiceDrafts[panelKey]) return s;
      const drafts = { ...s.choiceDrafts };
      delete drafts[panelKey];
      return { choiceDrafts: drafts };
    });
  },

  handleExit: (threadId, info) => {
    // The thread may already be gone (intentional close / permission switch);
    // its exit is then expected and must not raise an error toast.
    if (!get().threads[threadId]) return;
    set((s) => {
      const t = s.threads[threadId];
      if (!t) return s;
      return {
        threads: { ...s.threads, [threadId]: { ...t, isStreaming: false, streaming: null, error: `pi exited (code ${info.code})` } },
        // The pi process is gone — any of its pending dialogs can never be
        // answered; drop them so a full-screen ExtUiModal backdrop doesn't stay up.
        extuiQueue: s.extuiQueue.filter((q) => q.threadId !== threadId),
      };
    });
    const tail = (info.stderr || "").trim().split(/\r?\n/).slice(-3).join(" | ");
    get().pushToast("error", `pi process exited (${info.code})${tail ? ": " + tail : ""}`);
  },

  handleError: (threadId, message) => {
    set((s) => {
      const t = s.threads[threadId];
      if (!t) return s;
      return { threads: { ...s.threads, [threadId]: { ...t, error: message } } };
    });
    get().pushToast("error", message);
  },

  openSettings: (tab) => set({ settingsOpen: true, settingsRequestedTab: tab ?? null }),
  takeSettingsTab: () => {
    const tab = get().settingsRequestedTab;
    if (tab) set({ settingsRequestedTab: null });
    return tab;
  },
  closeSettings: () => set({ settingsOpen: false }),

  searchOpen: false,
  openSearch: () => set({ searchOpen: true }),
  closeSearch: () => set({ searchOpen: false }),
  goToThread: async (cwd, file) => {
    const s = get();
    if (s.openThreadIds.includes(file)) {
      // Re-activating an already rendered transcript must still make it an
      // existing thread. A stale fresh-session marker would otherwise force
      // the chat header to remain "New Thread" after switching back here.
      const current = s.threads[file];
      const sidebarTitle = findProjectThreadTitle(s.projects, file);
      const firstUserText = current?.messages.find((message) => message.role === "user")?.text || "";
      set((state) => ({
        activeThreadId: file,
        activeProjectCwd: cwd,
        threads: state.threads[file]
          ? {
              ...state.threads,
              [file]: {
                ...state.threads[file],
                sessionName: getDisplayThreadTitle(
                  sidebarTitle || state.threads[file].sessionName,
                  firstUserText,
                  state.config?.language || "en",
                ) || state.threads[file].sessionName,
                isNewSession: false,
                creatingSession: false,
              },
            }
          : state.threads,
        expandedProjects: { ...state.expandedProjects, [cwd]: true },
      }));
      return;
    }
    await s.openThread(cwd, file);
  },

  // ---- 右侧侧板（互斥槽）：展开态 ----
  sidePanelExpanded: false,
  toggleSidePanelExpanded: () => set((s) => ({ sidePanelExpanded: !s.sidePanelExpanded })),

  // ---- plugins ----
  pluginsOpen: false,
  packages: [],
  skills: [],
  mcpServers: [],
  pluginsLoading: false,
  openPlugins: () => {
    // 右侧槽互斥：打开一个侧板时关掉其它侧板（预览由 App 渲染逻辑让位）。
    set({ ...onlyRightPanel("pluginsOpen") });
    get().loadPlugins();
  },
  closePlugins: () => set({ pluginsOpen: false, sidePanelExpanded: false }),
  loadPlugins: async () => {
    set({ pluginsLoading: true });
    try {
      const activeProjectCwd = get().activeProjectCwd || undefined;
      // A dev instance started before the MCP module has an old preload without
      // these APIs — degrade to an empty list instead of breaking panel load.
      const mcpReady = typeof window.pi.plugins.getMcpServers === "function";
      const [packages, skills, mcp] = await Promise.all([
        window.pi.plugins.getPackages(),
        window.pi.plugins.getSkills(activeProjectCwd),
        mcpReady ? window.pi.plugins.getMcpServers() : Promise.resolve([] as McpServerInfo[]),
      ]);
      set({ packages, skills, mcpServers: mcp, pluginsLoading: false });
    } catch (e: any) {
      set({ pluginsLoading: false });
      get().pushToast("error", "加载扩展功能失败：" + (e?.message || e));
    }
  },
  togglePackage: async (source, enabled) => {
    set((s) => ({ packages: s.packages.map((p) => (p.source === source ? { ...p, enabled } : p)) }));
    try {
      await window.pi.plugins.setPackageEnabled(source, enabled);
    } catch (e: any) {
      get().pushToast("error", e?.message || "切换失败");
      get().loadPlugins();
    }
  },
  installPackage: async (source) => {
    try {
      const res: any = await window.pi.plugins.installPackage(source);
      if (!res?.ok && res.cancelled) {
        get().pushToast("info", "已取消");
      } else if (!res?.ok && (res.missing === "npm" || res.missing === "git")) {
        get().pushToast("error", missingToolMessage(res.missing, get().config?.language === "zh"));
      } else if (res?.output) {
        get().pushToast(res.ok ? "info" : "warning", String(res.output).slice(0, 300));
      }
      await get().loadPlugins();
      return !!res?.ok;
    } catch (e: any) {
      get().pushToast("error", "安装失败：" + (e?.message || e));
      return false;
    }
  },
  removePackage: async (source) => {
    try {
      const res: any = await window.pi.plugins.removePackage(source);
      if (!res?.ok && res.cancelled) {
        get().pushToast("info", "已取消");
      } else if (res?.missing === "npm" || res?.missing === "git") {
        get().pushToast("warning", missingToolRemoveMessage(res.missing, get().config?.language === "zh"));
      }
      await get().loadPlugins();
    } catch (e: any) {
      get().pushToast("error", "移除失败：" + (e?.message || e));
    }
  },
  toggleMcpServer: async (name, enabled) => {
    set((s) => ({ mcpServers: s.mcpServers.map((m) => (m.name === name ? { ...m, enabled } : m)) }));
    try {
      await window.pi.plugins.setMcpServerEnabled(name, enabled);
    } catch (e: any) {
      get().pushToast("error", e?.message || "切换失败");
      get().loadPlugins();
    }
  },
  removeMcpServer: async (name) => {
    try {
      await window.pi.plugins.removeMcpServer(name);
      set((s) => ({ mcpServers: s.mcpServers.filter((m) => m.name !== name) }));
    } catch (e: any) {
      get().pushToast("error", "删除失败：" + (e?.message || e));
      get().loadPlugins();
    }
  },
  updatePackages: async (source) => {
    const label = source ? "更新扩展" : "更新全部扩展";
    try {
      const res: any = await window.pi.plugins.updatePackages(source);
      const raw = stripAnsi(res?.output || "");
      const text = cleanOutput(raw);
      const assertion = hasLibuvAssertion(raw);

      if (!res?.ok && res.cancelled) {
        get().pushToast("info", "已取消");
      } else if (res?.ok) {
        if (extensionsAlreadyLatest(text)) {
          get().pushToast("info", source ? "该扩展已是最新版本。" : "所有扩展已是最新版本。");
        } else {
          get().pushToast("success", source ? "扩展已更新到最新版本。" : "所有扩展已更新到最新版本。");
        }
      } else if (res.missing === "npm" || res.missing === "git") {
        get().pushToast("error", missingToolMessage(res.missing, get().config?.language === "zh"));
      } else if (assertion) {
        // The libuv assertion fires during process teardown on Windows — the
        // actual update (npm) likely completed before the crash.
        if (/Updated/i.test(text)) {
          get().pushToast("success", source ? "扩展已更新。" : "扩展已更新。");
        } else if (extensionsAlreadyLatest(text)) {
          get().pushToast("info", source ? "该扩展已是最新版本。" : "所有扩展已是最新版本。");
        } else {
          get().pushToast("warning", "更新命令已执行，但进程退出异常。请检查扩展版本。");
        }
      } else {
        get().pushToast("error", `${label}失败：` + (lastLine(text) || "未知错误"));
      }
      await get().loadPlugins();
    } catch (e: any) {
      get().pushToast("error", `${label}失败：` + (e?.message || e));
    }
  },
  toggleSkill: async (path, enabled) => {
    set((s) => ({ skills: s.skills.map((sk) => (sk.path === path ? { ...sk, enabled } : sk)) }));
    try {
      await window.pi.plugins.setSkillEnabled(path, enabled);
    } catch (e: any) {
      get().pushToast("error", e?.message || "切换失败");
      get().loadPlugins();
    }
  },
  installSkill: async (skill) => {
    const zh = get().config?.language === "zh";
    try {
      const result: any = await window.pi.plugins.installSkill({ source: skill.source, skillId: skill.skillId });
      if (!result?.ok) {
        get().pushToast("error", `${zh ? "安装技能失败：" : "Skill installation failed: "}${String(result?.output || (zh ? "未知错误" : "Unknown error")).slice(-500)}`);
        return false;
      }
      get().pushToast("success", `${zh ? "技能已安装：" : "Skill installed: "}${skill.name}`);
      await get().loadPlugins();
      return true;
    } catch (e: any) {
      get().pushToast("error", `${zh ? "安装技能失败：" : "Skill installation failed: "}${e?.message || e}`);
      return false;
    }
  },

  // ---- app store（应用商店）----
  appsOpen: false,
  appStoreEntries: [],
  appsLoading: false,
  openAppStore: () => {
    // 右侧槽互斥（同上）。
    set({ ...onlyRightPanel("appsOpen") });
    get().loadAppStore();
  },
  closeAppStore: () => set({ appsOpen: false, sidePanelExpanded: false }),
  loadAppStore: async () => {
    // A dev instance started before this feature has an old preload without
    // the apps API — degrade to an empty list instead of breaking panel load.
    if (typeof window.pi.apps?.list !== "function") return;
    set({ appsLoading: true });
    try {
      const entries = await window.pi.apps.list();
      set({ appStoreEntries: entries, appsLoading: false });
    } catch (e: any) {
      set({ appsLoading: false });
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "加载应用商店失败：" : "Failed to load App Store: "}${e?.message || e}`);
    }
  },
  installAppFromZip: async () => {
    const zh = get().config?.language === "zh";
    try {
      const entry = await window.pi.apps.installZip();
      if (!entry) return false; // dialog cancelled
      get().pushToast("success", zh ? `已安装「${entry.name?.zh || entry.id}」` : `Installed “${entry.name?.en || entry.id}”`);
      await get().loadAppStore();
      return true;
    } catch (e: any) {
      get().pushToast("error", `${zh ? "安装失败：" : "Installation failed: "}${e?.message || e}`);
      return false;
    }
  },
  installAppFromDir: async () => {
    const zh = get().config?.language === "zh";
    try {
      const entry = await window.pi.apps.installDir();
      if (!entry) return false; // dialog cancelled
      get().pushToast("success", zh ? `已安装「${entry.name?.zh || entry.id}」` : `Installed “${entry.name?.en || entry.id}”`);
      await get().loadAppStore();
      return true;
    } catch (e: any) {
      get().pushToast("error", `${zh ? "安装失败：" : "Installation failed: "}${e?.message || e}`);
      return false;
    }
  },
  uninstallApp: async (id) => {
    const zh = get().config?.language === "zh";
    try {
      await window.pi.apps.uninstall(id);
      // Uninstall restores the voice settings the app had written — refresh the
      // renderer's config copy so Settings drafts can't clobber them (stale-draft wipe).
      const cfg = await window.pi.app.getConfig();
      if (cfg) set({ config: cfg });
      get().pushToast("info", zh ? "应用已卸载" : "App removed");
      await get().loadAppStore();
    } catch (e: any) {
      get().pushToast("error", `${zh ? "卸载失败：" : "Removal failed: "}${e?.message || e}`);
    }
  },
  setAppEnabled: async (id, enabled) => {
    const zh = get().config?.language === "zh";
    try {
      await window.pi.apps.setEnabled(id, enabled);
      // Enabling/disabling rewrites config.voice in the main process — refresh
      // the renderer's copy so a Settings draft seeded from it can't clobber the
      // values the app just wrote (stale-draft wipe, v0.6.13 field report).
      const cfg = await window.pi.app.getConfig();
      if (cfg) set({ config: cfg });
      get().pushToast(
        "success",
        enabled
          ? zh
            ? "应用已启用，相关设置已写入"
            : "App enabled — its settings were applied"
          : zh
            ? "应用已停用，原设置已还原"
            : "App disabled — previous settings restored",
      );
      await get().loadAppStore();
    } catch (e: any) {
      get().pushToast("error", `${zh ? "切换失败：" : "Toggle failed: "}${e?.message || e}`);
    }
  },
  restartAppService: async (id) => {
    const zh = get().config?.language === "zh";
    if (typeof window.pi.apps?.restart !== "function") return;
    try {
      await window.pi.apps.restart(id);
      get().pushToast("success", zh ? "服务已重启" : "Service restarted");
      await get().loadAppStore();
    } catch (e: any) {
      get().pushToast("error", `${zh ? "重启失败：" : "Restart failed: "}${e?.message || e}`);
    }
  },

  // ---- automation ----
  automationOpen: false,
  tasks: [],
  openAutomation: () => {
    // 右侧槽互斥（同上）。
    set({ ...onlyRightPanel("automationOpen") });
    get().loadTasks();
  },
  closeAutomation: () => set({ automationOpen: false, sidePanelExpanded: false }),
  loadTasks: async () => {
    try {
      // 快照带 nextRunAt（下次运行）与 isRunning（正在运行），两者都是主进程
      // 实时算出，不落盘。旧接口 getTasks 仍在，供其它调用方使用。
      const tasks = await window.pi.automation.getTasksSnapshot();
      set({ tasks });
    } catch (e: any) {
      get().pushToast("error", "加载任务失败：" + (e?.message || e));
    }
  },
  saveTask: async (task) => {
    try {
      await window.pi.automation.saveTask(task);
      await get().loadTasks();
    } catch (e: any) {
      get().pushToast("error", "保存任务失败：" + (e?.message || e));
    }
  },
  deleteTask: async (id) => {
    try {
      await window.pi.automation.deleteTask(id);
      await get().loadTasks();
    } catch (e: any) {
      get().pushToast("error", e?.message || "删除失败");
    }
  },
  runTaskNow: async (id) => {
    try {
      // 主进程 fire-and-forget：runNow 立即返回，执行进度靠 start/done 事件
      // 与下次 loadTasks 的 isRunning 快照反映。旧实现要等任务跑完（最长 30
      // 分钟）才返回，面板在此期间无法反映运行中状态。
      await window.pi.automation.runNow(id);
      await get().loadTasks();
    } catch (e: any) {
      get().pushToast("error", "执行失败：" + (e?.message || e));
    }
  },

  // ---- todos (待办任务) ----
  todoPanelOpen: false,
  terminalOpen: false,
  openTerminal: () => {
    // 右侧槽互斥：终端独占右栏，预览也要让位（预览与侧板在布局上互斥）。
    set({ ...onlyRightPanel("terminalOpen"), previewOpen: false, previewExpanded: false });
  },
  closeTerminal: () => set({ terminalOpen: false }),
  toggleTerminal: () => {
    if (get().terminalOpen) get().closeTerminal();
    else get().openTerminal();
  },
  todos: [],
  openTodoPanel: () => {
    // 右侧槽互斥（同上）。
    set({ ...onlyRightPanel("todoPanelOpen") });
    void get().loadTodos();
  },
  closeTodoPanel: () => set({ todoPanelOpen: false, sidePanelExpanded: false }),
  loadTodos: async () => {
    if (typeof window.pi.todo?.list !== "function") return; // old preload in a stale dev instance
    try {
      const todos = await window.pi.todo.list();
      set({ todos });
    } catch (e: any) {
      get().pushToast("error", "加载待办任务失败：" + (e?.message || e));
    }
  },
  addTodo: async (args) => {
    if (typeof window.pi.todo?.add !== "function") return null;
    try {
      const item = await window.pi.todo.add(args);
      if (!item) {
        get().pushToast("warning", "请输入待办标题");
        return null;
      }
      set((s) => ({ todos: [...s.todos, item] }));
      return item;
    } catch (e: any) {
      get().pushToast("error", "添加待办失败：" + (e?.message || e));
      return null;
    }
  },
  updateTodo: async (id, patch) => {
    if (typeof window.pi.todo?.update !== "function") return false;
    try {
      const item = await window.pi.todo.update(id, patch);
      if (!item) return false;
      set((s) => ({ todos: s.todos.map((t) => (t.id === id ? item : t)) }));
      return true;
    } catch (e: any) {
      get().pushToast("error", "保存待办失败：" + (e?.message || e));
      return false;
    }
  },
  toggleTodo: async (id) => {
    if (typeof window.pi.todo?.toggle !== "function") return;
    try {
      const item = await window.pi.todo.toggle(id);
      if (!item) return;
      set((s) => ({ todos: s.todos.map((t) => (t.id === id ? item : t)) }));
    } catch (e: any) {
      get().pushToast("error", "更新待办失败：" + (e?.message || e));
    }
  },
  deleteTodo: async (id) => {
    if (typeof window.pi.todo?.delete !== "function") return;
    try {
      await window.pi.todo.delete(id);
      set((s) => ({ todos: s.todos.filter((t) => t.id !== id) }));
    } catch (e: any) {
      get().pushToast("error", "删除待办失败：" + (e?.message || e));
    }
  },
  clearCompletedTodos: async (cwd) => {
    if (typeof window.pi.todo?.clearCompleted !== "function") return 0;
    try {
      const removed = await window.pi.todo.clearCompleted(cwd ?? null);
      // Drop exactly the completed items in scope; keep everything else.
      set((s) => ({ todos: s.todos.filter((t) => !(t.done && (cwd ? t.cwd === cwd : true))) }));
      return removed;
    } catch (e: any) {
      get().pushToast("error", "清空已完成失败：" + (e?.message || e));
      return 0;
    }
  },
  addTodoFiles: async (id) => {
    if (typeof window.pi.todo?.addFiles !== "function") {
      get().pushToast("warning", "当前版本不支持附件，请重启应用");
      return;
    }
    try {
      const out = await window.pi.todo.addFiles(id);
      if (out.item) set((s) => ({ todos: s.todos.map((t) => (t.id === id ? out.item! : t)) }));
      for (const n of out.skipped || []) get().pushToast("info", "已跳过重复附件：「" + n + "」");
      for (const err of out.errors || []) get().pushToast("error", "附件添加失败：" + err);
    } catch (e: any) {
      get().pushToast("error", "附件添加失败：" + (e?.message || e));
    }
  },
  addTodoPasted: async (id, files) => {
    if (typeof window.pi.todo?.addAttachments !== "function") {
      get().pushToast("warning", "当前版本不支持附件，请重启应用");
      return;
    }
    try {
      const payloads = await Promise.all(
        files.slice(0, 10).map(async (f) => ({ name: f.name, mime: f.type || undefined, size: f.size, data: await f.arrayBuffer() }))
      );
      const out = await window.pi.todo.addAttachments(id, payloads);
      if (out.item) set((s) => ({ todos: s.todos.map((t) => (t.id === id ? out.item! : t)) }));
      for (const n of out.skipped || []) get().pushToast("info", "已跳过重复附件：「" + n + "」");
      for (const err of out.errors || []) get().pushToast("error", "附件添加失败：" + err);
    } catch (e: any) {
      get().pushToast("error", "附件添加失败：" + (e?.message || e));
    }
  },
  removeTodoAttachment: async (id, attId) => {
    if (typeof window.pi.todo?.removeAttachment !== "function") return;
    try {
      const item = await window.pi.todo.removeAttachment(id, attId);
      if (item) set((s) => ({ todos: s.todos.map((t) => (t.id === id ? item : t)) }));
    } catch (e: any) {
      get().pushToast("error", "移除附件失败：" + (e?.message || e));
    }
  },

  // ---- messaging channels (Feishu + WeChat) ----
  messagingOpen: false,
  messagingState: null as MessagingState | null,
  wechatState: null as WeChatMessagingState | null,
  openMessaging: () => {
    // 右侧槽互斥（同上）。
    set({ ...onlyRightPanel("messagingOpen") });
    void get().loadMessaging();
  },
  closeMessaging: () => set({ messagingOpen: false, sidePanelExpanded: false }),
  loadMessaging: async () => {
    try {
      const state = await window.pi.messaging.getState();
      if (state) set({ messagingState: state as MessagingState });
    } catch (e: any) {
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "加载消息接入状态失败：" : "Failed to load channel status: "}${e?.message || e}`);
    }
  },
  saveMessagingConfig: async (patch) => {
    try {
      const state = await window.pi.messaging.setConfig(patch);
      if (state) set({ messagingState: state as MessagingState });
      return true;
    } catch (e: any) {
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "保存消息接入配置失败：" : "Failed to save channel config: "}${e?.message || e}`);
      return false;
    }
  },
  loadWeChatMessaging: async () => {
    try {
      const state = await window.pi.wechat.getState();
      if (state) set({ wechatState: state as WeChatMessagingState });
    } catch (e: any) {
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "加载微信接入状态失败：" : "Failed to load WeChat channel status: "}${e?.message || e}`);
    }
  },
  saveWeChatConfig: async (patch) => {
    try {
      const state = await window.pi.wechat.setConfig(patch);
      if (state) set({ wechatState: state as WeChatMessagingState });
      return true;
    } catch (e: any) {
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "保存微信接入配置失败：" : "Failed to save WeChat channel config: "}${e?.message || e}`);
      return false;
    }
  },

  isDev: false,

  // ---- zhiya（知芽，仅开发版可见）----
  zhiyaOpen: false,
  openZhiya: () => set({ zhiyaOpen: true }),
  closeZhiya: () => set({ zhiyaOpen: false }),
  zhiyaModule: "persona",
  zhiyaPanelOpen: false,
  selectZhiyaModule: async (module) => {
    const zh = (get().config?.language || "en") === "zh";
    // 任务 / 记忆池 / 项目记忆 / 设置：走右侧侧板。
    if (module === "tasks" || module === "pool" || module === "projectMemory" || module === "settings") {
      set({ zhiyaModule: module, ...onlyRightPanel("zhiyaPanelOpen") });
      return;
    }
    set({ zhiyaModule: module });
    try {
      if (module === "kb") {
        const cwd = get().activeProjectCwd || "";
        const configured = (get().config?.knowledgeDir || "").trim();
        if (!cwd && !configured) {
          get().pushToast(
            "warning",
            zh
              ? "先打开一个项目，或在知芽设置里指定一个知识库目录。"
              : "Open a project, or set a knowledge dir in Zhiya settings.",
          );
          return;
        }
        const r = await window.pi.zhiya.listKb(cwd);
        if (!r.exists || !r.files?.length || !r.root) {
          get().pushToast("info", zh ? "当前项目还没有知识库。" : "No knowledge base for this project yet.");
          return;
        }
        const entry = r.files.find((f) => /(^|\/)Architecture\.md$/i.test(f.path)) || r.files[0];
        const sep = r.root.includes("\\") ? "\\" : "/";
        const abs = r.root.replace(/[\\/]+$/, "") + sep + entry.path.replace(/\//g, sep);
        await get().openPreview(abs, cwd);
        return;
      }
      // persona / agreement / workspace：打开母版 md 预览。
      const d = await window.pi.zhiya.get();
      const file = d.files.find((f) => f.name === `${module}.md`);
      const p = file?.masterPath || file?.path;
      if (p) await get().openPreview(p);
      else get().pushToast("error", zh ? "找不到该文件。" : "File not found.");
    } catch (e: any) {
      get().pushToast("error", (zh ? "打开失败：" : "Open failed: ") + (e?.message || e));
    }
  },
  openZhiyaSettings: () => set({ zhiyaModule: "settings", ...onlyRightPanel("zhiyaPanelOpen") }),
  closeZhiyaPanel: () => set({ zhiyaPanelOpen: false, sidePanelExpanded: false }),

  // ---- thread permission / folder ----
  setPermission: async (threadId, level) => {
    const t = get().threads[threadId];
    if (!t || t.permission === level) return;
    set((s) => (s.threads[threadId] ? { threads: { ...s.threads, [threadId]: { ...s.threads[threadId], permission: level } } } : s));
    try {
      // The gate extension is always loaded; switching just flips its live mode
      // file, so the pi process and session keep running uninterrupted.
      await window.pi.thread.setPermission({ threadId, permission: level });
      const zh = get().config?.language === "zh";
      const permToast: Record<PermissionLevel, [string, string]> = {
        sandbox: [
          "已切换到沙盒（低风险明确操作自动执行，危险、敏感、外部脚本及无法确认的操作需确认）。",
          "Switched to sandbox. Low-risk explicit operations run automatically; destructive, sensitive, external-code, and uncertain actions require confirmation.",
        ],
        strict: [
          "已切换到严格模式（仅只读操作自动执行，所有写入/删除及修改类命令均需确认）。",
          "Switched to strict mode. Only read-only operations run automatically; every write, deletion, or mutating command requires confirmation.",
        ],
        readonly: [
          "已切换到只读模式（只读操作可执行，任何修改操作将被直接阻止）。",
          "Switched to read-only mode. Read-only operations run; any mutating operation is blocked outright.",
        ],
        full: ["已切换到完全权限。", "Switched to full access."],
      };
      get().pushToast("info", zh ? permToast[level][0] : permToast[level][1]);
    } catch (e: any) {
      get().pushToast("error", "切换权限失败：" + (e?.message || e));
    }
  },

  // ---- task modes (presets bundling permission + thinking level) ----------
  applyTaskMode: async (threadId, modeId) => {
    const cfg = get().config;
    const language = cfg?.language === "zh" ? "zh" : "en";
    const mode = normalizeTaskModes(cfg?.taskModes, language).find((m) => m.id === modeId);
    if (!mode || !get().threads[threadId]) return;
    // Connect first: a draft's temp id (opening-*) remaps to the live bridge
    // id here. Every sub-call below needs that live id — setThinking would hit
    // "Thread not open" and main cannot derive a session UUID from a temp id,
    // which silently dropped the mode's instructions on brand-new threads.
    const live = (await get().ensureConnected(threadId)) || threadId;
    set((s) =>
      s.threads[live]
        ? { threads: { ...s.threads, [live]: { ...s.threads[live], taskMode: modeId } } }
        : s,
    );
    // Apply each configured parameter through the existing live-switch actions
    // (model stays independent — its own pill on the right).
    if (mode.permission) await get().setPermission(live, mode.permission);
    // 模式预设的思考等级：当前模型不支持时不要报错（以前会被 pi 静默夹紧），
    // 改成一句提示并保留原档位；用户手动选仍然走严格校验的 setThinking。
    if (mode.thinking) {
      const applied = await get().setThinking(live, mode.thinking, { silent: true });
      if (!applied) {
        const zh = get().config?.language === "zh";
        const current = get().threads[live]?.thinking;
        get().pushToast(
          "info",
          zh
            ? `该模型不支持「${taskModeName(mode, zh ? "zh" : "en")}」预设的思考等级，保持为「${reasoningLevelLabel(current, zh ? "zh" : "en")}」。`
            : `This model doesn't support the thinking level preset by mode “${taskModeName(mode, zh ? "zh" : "en")}” — keeping “${reasoningLevelLabel(current, zh ? "zh" : "en")}”.`,
        );
      }
    }
    // Behavioural content: main writes the per-thread state file and the
    // mpi-taskmode extension injects it into the system prompt from the next
    // turn on — live switching without a pi process restart. Empty = clear.
    await window.pi.thread.setTaskMode({
      threadId: live,
      modeId,
      instructions: mode.instructions || "",
      specFile: mode.specFile || "",
      enforce: mode.enforce === "readonly" ? "readonly" : "",
    });
    // Enforced modes override the permission pill (incl. full) — say so.
    if (mode.enforce === "readonly") {
      const zh = get().config?.language === "zh";
      get().pushToast(
        "info",
        zh
          ? `「${taskModeName(mode, zh ? "zh" : "en")}」模式强制只读：文件写入、网络请求与非白名单命令均被系统拦截，仅可读取代码/文件和执行只读查询；如需执行操作请先切换任务模式或权限。`
          : `The ${taskModeName(mode, zh ? "zh" : "en")} mode enforces read-only: file writes, network requests and non-whitelisted commands are blocked by the system — only reading code/files and read-only queries work. Switch task mode or permission first if you need execution.`,
      );
    }
  },

  saveTaskModes: async (modes, defaultId) => {
    try {
      const config = await window.pi.app.setConfig({
        taskModes: modes,
        ...(defaultId ? { defaultTaskModeId: defaultId } : {}),
      });
      set({ config });
      return true;
    } catch (e: any) {
      const zh = get().config?.language === "zh";
      get().pushToast("error", `${zh ? "保存任务模式失败：" : "Failed to save task modes: "}${e?.message || e}`);
      return false;
    }
  },

  // State files are written at apply time, so without this an edit/delete in
  // the management modal would keep injecting stale content into already-open
  // threads until the user re-applies the mode. Permission/thinking are NOT
  // re-applied here — a preset's parameters take effect when it is applied.
  resyncTaskMode: async (modeId, removed = false) => {
    const cfg = get().config;
    const language = cfg?.language === "zh" ? "zh" : "en";
    const mode = removed ? null : normalizeTaskModes(cfg?.taskModes, language).find((m) => m.id === modeId);
    for (const [tid, t] of Object.entries(get().threads)) {
      if (t.taskMode !== modeId) continue;
      try {
        await window.pi.thread.setTaskMode({
          threadId: tid,
          modeId: removed ? "" : modeId,
          instructions: mode?.instructions || "",
          specFile: mode?.specFile || "",
          enforce: mode?.enforce === "readonly" ? "readonly" : "",
        });
      } catch {
        /* the thread may have closed in the meantime */
      }
      if (removed) {
        set((s) =>
          s.threads[tid] ? { threads: { ...s.threads, [tid]: { ...s.threads[tid], taskMode: undefined } } } : s,
        );
      }
    }
  },

  switchThreadFolder: async (threadId) => {
    try {
      const path = await window.pi.app.showOpenDialog("folder");
      if (!path || Array.isArray(path)) return;
      // Same draft-carry rule as changeDraftThreadFolder: an unsent task's
      // in-progress text follows the user into the new folder.
      carryDraftTo(draftKeyFor(get().threads[threadId]), `n:${path}`);
      await window.pi.app.openProject(path);
      await get().refreshProjects();
      // keepFolderDraft：上面刚把在途草稿搬到 n:path，不能被新建流程清掉
      await get().openThread(path, undefined, get().threads[threadId]?.permission, undefined, { keepFolderDraft: true });
    } catch (e: any) {
      get().pushToast("error", "切换文件夹失败：" + (e?.message || e));
    }
  },
  changeDraftThreadFolder: async (threadId, cwd) => {
    const original = get().threads[threadId];
    if (!original || original.cwd === cwd) return;
    if (original.messages.some((message) => message.role === "user" || message.role === "assistant")) {
      get().pushToast("warning", "只能在发送第一条消息前更换项目文件夹。");
      return;
    }
    try {
      // Carry the unsent draft to the replacement thread's key BEFORE opening
      // it, so the composer (a single instance) shows the same text the moment
      // activeThreadId switches — no blank frame, nothing lost.
      carryDraftTo(draftKeyFor(original), `n:${cwd}`);
      // Resolve the old optimistic id first so its process can be closed
      // reliably. Open the replacement before closing it: activeThreadId never
      // becomes null while the switch is in flight.
      const oldId = (await get().ensureConnected(threadId)) || threadId;
      await window.pi.app.openProject(cwd);
      await get().refreshProjects();
      // keepFolderDraft：上面刚把在途草稿搬到 n:cwd，不能被新建流程清掉
      const newId = await get().openThread(cwd, undefined, original.permission, undefined, { keepFolderDraft: true });
      if (!newId) return;
      await get().closeThread(oldId);
    } catch (e: any) {
      get().pushToast("error", "切换文件夹失败：" + (e?.message || e));
    }
  },

  setDraft: (key, draft) => {
    if (!key) return;
    if (isDraftEmpty(draft)) {
      // Deleting the last character is a clear, not an empty entry — keeps
      // the LRU store from filling up with blank drafts.
      get().clearDraft(key);
      return;
    }
    set((s) => ({ drafts: { ...s.drafts, [key]: draft } }));
    const timer = draftPersistTimers.get(key);
    if (timer) clearTimeout(timer);
    draftPersistTimers.set(
      key,
      setTimeout(() => {
        draftPersistTimers.delete(key);
        // Persist whatever is current when the flush fires; skip if the draft
        // was cleared in the meantime.
        const current = useStore.getState().drafts[key];
        if (!current) return;
        // 可选链：L1 测试的 window.pi mock 可能不含 drafts API。
        window.pi?.drafts?.set(key, current)?.catch(() => {});
      }, 500),
    );
  },

  clearDraft: (key) => {
    const timer = draftPersistTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      draftPersistTimers.delete(key);
    }
    set((s) => {
      if (!(key in s.drafts)) return s;
      const drafts = { ...s.drafts };
      delete drafts[key];
      return { drafts };
    });
    // 可选链：L1 测试的 window.pi mock 可能不含 drafts API。
    window.pi?.drafts?.delete(key)?.catch(() => {});
  },

  rateMessage: async (entryId, rating, note) => {
    if (!entryId || typeof window.pi.app.setFeedback !== "function") return;
    const prev = useStore.getState().feedback[entryId];
    // Optimistic update; the sidecar write is fire-and-forget (it never
    // affects the conversation).
    if (rating === null) {
      set((s) => {
        if (!prev) return s;
        const feedback = { ...s.feedback };
        delete feedback[entryId];
        return { feedback };
      });
      window.pi.app.deleteFeedback(entryId).catch(() => {});
    } else {
      set((s) => ({
        feedback: {
          ...s.feedback,
          [entryId]: {
            rating,
            note: note === undefined ? prev?.note : note.trim() || undefined,
            at: Date.now(),
          },
        },
      }));
      window.pi.app.setFeedback({ entryId, rating, ...(note !== undefined ? { note } : {}) }).catch(() => {});
    }
  },

  // ---- edit menu ----
  editAction: async (action) => {
    try {
      await window.pi.app.editAction(action);
    } catch {
      /* ignore */
    }
  },
  });
});

// Persist the on-screen session so a restart lands back in it. Placeholder ids
// (opening-*) and "no thread open" clear the entry — closing everything means
// nothing is restored next launch. The guard skips redundant writes during
// streaming, when every batched update re-fires this listener.
let lastWrittenActive = "";
useStore.subscribe((state) => {
  const id = state.activeThreadId;
  const t = id ? state.threads[id] : undefined;
  const value = t?.cwd && t.sessionFile ? { cwd: t.cwd, file: t.sessionFile } : null;
  const next = value ? `${value.cwd}\u0000${value.file}` : "";
  if (next === lastWrittenActive) return;
  lastWrittenActive = next;
  writeLastActive(value);
});
