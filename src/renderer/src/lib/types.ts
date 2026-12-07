/** Shared renderer-side types. Pi message shapes are kept loose (`any`) because
 *  the renderer intentionally has no dependency on the pi packages. */

// ---------------------------------------------------------------------------
// 凭据库（docs/CREDENTIALS-VAULT.md）。主进程 src/main/credentials-store.ts
// 直接复用这些类型，避免两端各写一份而漂移。
// ---------------------------------------------------------------------------

export type CredentialKind = "password" | "token" | "passphrase" | "ssh-key";
/** 远程会话的使用策略：silent = 直接可用；confirm = 需一次意图确认；local-only = 远程一律拒绝。 */
export type CredentialLevel = "silent" | "confirm" | "local-only";
export type CredentialScope = { type: "global" } | { type: "project"; root: string };

/** 列表里给渲染层的视图：**永远不含值**。 */
export interface CredentialSummary {
  id: string;
  name: string;
  kind: CredentialKind;
  level: CredentialLevel;
  scope: CredentialScope;
  hint?: string;
  createdAt: number;
  lastUsedAt?: number;
  useCount: number;
}

export interface CredentialInput {
  name: string;
  kind: CredentialKind;
  level: CredentialLevel;
  scope?: CredentialScope;
  hint?: string;
  value: string;
}

export interface CredentialPatch {
  name?: string;
  kind?: CredentialKind;
  level?: CredentialLevel;
  scope?: CredentialScope;
  hint?: string | null;
  value?: string;
}

/** IPC 结果包封：失败携带稳定错误码，避免渲染层去解析错误文案。 */
export type CredentialResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string };

export interface ThreadSummary {
  file: string;
  id: string;
  title: string;
  preview: string;
  updatedAt: number;
  messageCount: number;
  pinned?: boolean;
}

export interface ProjectSummary {
  cwd: string;
  name: string;
  threads: ThreadSummary[];
  pinned?: boolean;
  /** Set only for projects opened during the current desktop session. */
  openedAt?: number;
}

export interface ArchivedThread {
  file: string;
  cwd: string;
  title: string;
  /** Epoch ms when the thread was archived; absent on older entries. */
  archivedAt?: number;
}

/** A full-text search hit across session transcripts. */
export interface ThreadSearchHit {
  file: string;
  cwd: string;
  title: string;
  projectName: string;
  updatedAt: number;
  messageCount: number;
  snippet: string;
  matchCount: number;
  /** Set only when searching with archived/trashed sessions included:
   * "project-archived" = whole project folder is archived,
   * "thread-archived" = single session archived, "trashed" = in the trash bin.
   * Absent for live sessions. */
  state?: "project-archived" | "thread-archived" | "trashed";
}

/** Thread permission level.
 * - readonly: read-only operations run; every mutating operation is blocked outright.
 * - strict: only read-only operations auto-run; everything else requires confirmation.
 * - sandbox: low-risk explicit operations also auto-run (the historical default).
 * - full: unrestricted. */
export type PermissionLevel = "readonly" | "strict" | "sandbox" | "full";

/** An installed pi package (from settings.json `packages`). */
export interface PluginPackage {
  /** Raw source spec, e.g. "npm:foo", "git:host/repo@ref", or a local path. */
  source: string;
  /** Display name derived from the source. */
  name: string;
  kind: "npm" | "git" | "local";
  /** True when the package loads its resources; false when disabled via autoload=false. */
  enabled: boolean;
}

/** Installed-manifest details for one package, for the detail pane. */
export interface PackageInfo {
  source: string;
  name: string;
  kind: "npm" | "git" | "local";
  enabled: boolean;
  /** Resolved install directory, when it could be located. */
  dir?: string;
  version?: string;
  description?: string;
}

/** A standalone skill discovered in a skills directory. */
export interface SkillInfo {
  name: string;
  path: string;
  /** The root directory it was discovered under. */
  root: string;
  enabled: boolean;
  /** The description exposed by Pi for `/skill:<name>`. */
  description?: string;
}

/** Raw content of a managed skill's entry file, for the detail pane. */
export interface SkillContent {
  name: string;
  path: string;
  markdown: string;
}

/** An MCP server entry from <agentDir>/mcp.json (read/written by pi's built-in MCP since pi ≥ 0.99). */
export interface McpServerInfo {
  name: string;
  /** "stdio" when launched via command, "remote" when using a url. */
  transport: "stdio" | "remote";
  /** Full stdio command line for display (command + args). */
  command?: string;
  url?: string;
  /**
   * 启用状态。pi ≥ 0.99 的内建 MCP 只认 `enabled`（主进程读取时兼容旧版 MPI 写的
   * `disabled: true`，并在首次列出时归一化掉）。
   */
  enabled: boolean;
  /** pi 1.x 的工具暴露方式：direct / deferred / codemode / hidden；不给 = 用 pi 默认值。 */
  exposure?: string;
}

/** One entry from the mcpmarket.cn directory (list view). */
export interface McpMarketItem {
  id: string;
  name: string;
  by?: string;
  description?: string;
  stars?: number;
  /** Source link (usually GitHub). */
  url?: string;
  /** Absolute URL or site-relative path. */
  logo?: string;
  featured?: boolean;
}

/** Localized overview sections returned by the mcpmarket.cn detail API. */
export interface McpMarketOverview {
  what_is?: string;
  key_features?: string;
  how_to_use?: string;
  use_cases?: string;
  where_to_use?: string;
}

/** Full detail for one mcpmarket.cn entry. */
export interface McpMarketDetail extends McpMarketItem {
  categories?: string[];
  mcpType?: string[];
  descriptionEn?: string;
  descriptionZh?: string;
  overviewEn?: McpMarketOverview;
  overviewZh?: McpMarketOverview;
}

/** One page of mcpmarket.cn search results. */
export interface McpMarketPage {
  items: McpMarketItem[];
  total: number;
  pages: number;
  page: number;
}

/** A public skill returned by the skills.sh directory. */
export interface SkillHubSkill {
  /** Stable directory id, e.g. `vercel-labs/skills/find-skills`. */
  id: string;
  skillId: string;
  name: string;
  /** Repository or well-known source understood by the skills CLI. */
  source: string;
  installs: number;
  url: string;
}

/** Detail payload for one public skill. */
export interface SkillHubDetail extends SkillHubSkill {
  description: string;
  files: { path: string; contents?: string }[];
  hash: string | null;
  installCommand: string;
  markdown?: string;
}

/** A package returned by the npm registry search (extension package market). */
export interface NpmPackage {
  /** Full name including scope, e.g. `@plannotator/pi-extension`. */
  name: string;
  version: string;
  description: string;
  keywords: string[];
  license?: string;
  /** Last publish date (ISO). */
  date: string;
  downloadsWeekly: number;
  npmUrl: string;
  repository?: string;
}

export type ScheduleFrequency = "hourly" | "daily" | "weekly" | "interval" | "once";

export interface TaskSchedule {
  frequency: ScheduleFrequency;
  /** hourly: minute of the hour (0-59). */
  minute?: number;
  /** daily/weekly: "HH:MM" (24h). */
  time?: string;
  /** weekly: days of week, 0=Sun .. 6=Sat. */
  days?: number[];
  /** interval: 间隔分钟数（≥ 15）。 */
  intervalMinutes?: number;
  /** once: 一次性触发的本地时刻，`YYYY-MM-DDTHH:MM`；跑完自动停用。 */
  onceAt?: string;
}

/** 产物校验规则（与主进程 automation-verify.ts 的 VerifyRule 一致）。 */
export type VerifyRule =
  | { kind: "exitCode"; expected: number }
  | { kind: "fileExists"; path: string }
  | { kind: "fileNewerThan"; path: string }
  | { kind: "fileContains"; path: string; text: string }
  | { kind: "minBytes"; path: string; bytes: number }
  | { kind: "command"; command: string; args?: string[]; timeoutMs?: number };

/** 前置门控（与主进程 automation-gate.ts 的 TaskGate 一致）。 */
export type TaskGate = {
  /** 退出 0 才执行；非 0 记为跳过。 */
  precondition?: { command: string; args?: string[]; timeoutMs?: number };
  /** 跳过日期来源（`YYYY-MM-DD`）。 */
  skipDates?: { kind: "inline"; dates: string[] } | { kind: "file"; path: string };
};
export interface AutomationTask {
  id: string;
  name: string;
  cwd: string;
  prompt: string;
  schedule: TaskSchedule;
  enabled: boolean;
  permission: PermissionLevel;
  /** Optional explicit model for unattended runs; omitted = pi's default.
   * Both halves are required together (see resolveTaskModel in main/config.ts). */
  provider?: string;
  modelId?: string;
  /** 补跑窗口（分钟）；0 = 不补跑，缺省按 120 分钟。 */
  catchUpMinutes?: number;
  /** 单次运行超时（分钟，默认 30、上限 180）。 */
  timeoutMinutes?: number;
  /** 失败重试：attempts = 总尝试次数（1 = 不重试）。 */
  retry?: { attempts: number; backoffMinutes: number };
  /** 工作树隔离（仅 git 仓库）。 */
  isolation?: "none" | "worktree";
  /** agent 起草但用户尚未确认（enabled 恒为 false）。 */
  draft?: boolean;
  /** 产物校验规则（全部 AND）；空/缺省 = 不校验。 */
  verify?: VerifyRule[];
  /** 前置门控：不满足时记 skipped。缺省 = 不门控。 */
  gate?: TaskGate;
  /** 可写路径白名单（相对 cwd 的 glob 或绝对路径）。空 = 不放宽。 */
  writeAllow?: string[];
  /** 上次处理到的槽位（本地时刻，`2026-11-26T09:00`）。 */
  lastSlot?: string;
  /** 旧版按日历天的去重键，仅读取、新代码不再写入。 */
  lastRunSlot?: string;
  /** 调度器首次看到该任务的时刻。 */
  firstSeenAt?: number;
  lastRunAt?: number;
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  /** 上次因超出补跑窗口而未执行的计划时刻。 */
  lastMissedAt?: number;
  lastStatus?: "ok" | "error" | "missed" | "skipped";
  lastError?: string;
  /** 以下两个字段仅存在于 `automation:getTasksSnapshot` 的返回里（主进程实时计算，不落盘）。 */
  nextRunAt?: number | null;
  isRunning?: boolean;
  /** 最新一条运行记录（快照携带，用于行内显示上次结果）。 */
  lastRun?: AutomationRunSummary | null;
}

/** 运行历史的一条记录（与主进程 automation-runs-store.ts 的 AutomationRun 对应）。 */
export interface AutomationRunSummary {
  id: string;
  taskId: string;
  trigger: "schedule" | "catchup" | "manual";
  status: "ok" | "error" | "missed" | "aborted" | "skipped";
  startedAt: number;
  /** 拿到并发名额后真正开始的时刻（缺省 = 无排队）。 */
  startedRunAt?: number;
  /** 排队等待毫秒数。 */
  queuedMs?: number;
  finishedAt?: number;
  error?: string;
  sessionFile?: string;
  model?: string;
  /** 本次运行使用的工作树路径（仅 isolation=worktree 时存在）。 */
  worktreePath?: string;
  reviewed?: boolean;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
  input?: string[];
  /** Maps the UI effort level to the provider-specific effort value. */
  thinkingLevelMap?: Record<string, string | null>;
}

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "toolCall"; id: string; name: string; arguments: any; contentIndex?: number };

/** A local file carried by a user message. The path is retained for matching
 * and future actions, but the chat bubble only needs to show the file name. */
export interface ViewAttachment {
  /** 取字节用的名字（内容寻址后就是 64 位哈希）；界面上不要直接显示它。 */
  name: string;
  /** 可读的原文件名（P3 媒体引用才带）。有它就用它当标题，哈希名只用于取字节。 */
  label?: string;
  path?: string;
  note?: string;
  error?: string;
  /** "quote" marks a conversation quote (right-click → 引用); rendered as a
   * non-clickable chip, never opened in the preview panel.
   *
   * "video" marks a phone-side video attachment (`attach="video"` 信封): 渲染成
   * 内联播放器而不是文件卡片——见 Chat.tsx 的 UserVideo。 */
  kind?: "file" | "quote" | "video" | "audio";
}

/** Quote metadata carried by a prompt attachment: the selected text plus its
 * location inside this conversation (session entry id + transcript path), so
 * the model can point back at where it was said — not just see pasted text. */
export interface QuoteMeta {
  /** The selected text itself (already trimmed). */
  text: string;
  /** Stable pi session entry id of the source message, when known. */
  entryId?: string;
  role?: "user" | "assistant";
  /** Absolute path to the .jsonl transcript holding the quoted passage. */
  sessionFile?: string;
}

/** A pending quote in the composer (right-click → 引用到输入框). */
export interface PendingQuote extends QuoteMeta {
  id: string;
}

/** An attachment handed to pi via prompt/steer/followUp. File attachments
 * carry abs+name; conversation quotes carry `quote` instead of a real path. */
export interface PromptAttachment {
  abs: string;
  name: string;
  quote?: QuoteMeta;
  /** 视频附件的首帧封面（渲染层抽好传给主进程落盘）——快照里下发的就是它。 */
  poster?: { data: string; mimeType?: string };
}

export interface ViewMessage {
  /** stable key */
  key: string;
  /** Stable Pi session entry id used by message-level branching. */
  branchEntryId?: string;
  role: "user" | "assistant" | "system" | "custom" | "compaction";
  /** Extension command output (pi.sendMessage with display:true), e.g. /mem0-status. */
  customType?: string;
  timestamp?: number;
  /** user/system plain text (may include image blocks for user) */
  text?: string;
  images?: { dataUrl: string; mimeType: string }[];
  attachments?: ViewAttachment[];
  /** assistant structured blocks */
  blocks?: ContentBlock[];
  /** how a user message was submitted while the agent was working */
  sendKind?: "steer" | "followUp";
  /** provider/model for assistant footer */
  provider?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
}

/** In-flight transfer reported by the main process for the long-task monitor
 * (bottom-right floating card). Labels are Chinese; translated in renderer. */
export interface TransferInfo {
  id: string;
  kind: "download" | "upload";
  label: string;
  startedAt: number;
  totalBytes?: number;
  doneBytes?: number;
  speedBps?: number;
  /** Last meaningful output line, for diagnostics. */
  detail?: string;
  cancellable: boolean;
}

/** 后台 shell 任务（主进程全局注册表广播，长任务面板显示）。 */
export interface BackgroundTaskInfo {
  id: string;
  threadId: string;
  cwd: string;
  label: string;
  sessionLabel: string;
  command: string;
  description?: string;
  startedAt: number;
  endedAt?: number;
  /** 预期时长（秒），仅用于面板的「预计」进度条；到点不终止任务。 */
  expectedSeconds?: number;
  /** 硬超时（秒）：到点终止进程。不设则不限时。 */
  timeoutSeconds?: number;
  status: "running" | "completed" | "failed" | "stopped";
  outputFile: string;
  /** 最近若干行输出，供面板直接显示。 */
  recentLines: string[];
  /** 累计输出字节数。 */
  bytes: number;
  exitCode?: number;
  error?: string;
}

/**
 * 子 agent（`mpi_subagent` 派出的独立 pi 进程）。
 *
 * 与 `BackgroundTaskInfo` 的区别：子 agent 绑父会话的**一轮**，跑完即退，
 * 所以没有快照接口、不跟会话存活；结果会作为工具调用的返回值回到对话。
 * 主进程侧同一形状的定义在 `src/main/subagent-runner.ts`，改字段时两边一起改。
 */
export interface SubagentInfo {
  id: string;
  threadId: string;
  /** 父会话里的工具调用 id，用于把进度对回卡片。 */
  toolCallId: string;
  /** agent 名（如 scout / reviewer）或 default。 */
  agent: string;
  /** 分派的任务描述。 */
  task: string;
  status: "running" | "completed" | "failed" | "aborted";
  startedAt: number;
  endedAt?: number;
  /** 已运行的轮数。 */
  turns: number;
  /** 累计 token（输入 + 输出）。 */
  tokens: number;
  /** 最近一行输出（卡片上显示「正在做什么」）。 */
  lastLine: string;
  /** 最终结论（completed 时）。 */
  result?: string;
  error?: string;
  exitCode?: number | null;
}

export interface ToolRun {
  id: string;
  name: string;
  args: any;
  running: boolean;
  /** Assistant content index used to reconcile provider calls before an ID exists. */
  contentIndex?: number;
  /** True after Pi emits a tool result, including an empty successful result. */
  completed?: boolean;
  isError?: boolean;
  resultText?: string;
  partialText?: string;
  argsStr?: string;
  startedAt?: number;
  endedAt?: number;
  /**
   * 最近一次「确实有新输出」的时刻（只在 partialText 真的变长时写）。
   * 它和 startedAt 的差就是「卡了多久」——见 lib/tool-progress.ts：
   * 判「挂住」靠的是没新输出，不是跑得久（长任务本身不是问题，没反馈才是）。
   */
  lastOutputAt?: number;
}

/** A follow-up the user queued (Enter) while the agent is streaming. Held in
 * the renderer so it can be re-edited or promoted to steering before delivery. */
export interface PendingFollowUp {
  text: string;
  images: PendingImage[];
  files: PendingFile[];
  htmlReferences?: HtmlElementReference[];
  quotes?: PendingQuote[];
}

/** Unsent composer content, persisted per thread so a restart/crash does not
 * lose in-progress input. Persisted by the main process with LRU eviction. */
export interface ComposerDraft {
  text: string;
  images: PendingImage[];
  files: PendingFile[];
  htmlReferences?: HtmlElementReference[];
  quotes?: PendingQuote[];
}

/** A session moved to the app trash (restorable until purged). */
export interface TrashEntry {
  id: string;
  originalFile: string;
  title: string;
  cwd: string;
  deletedAt: number;
  sizeBytes: number;
}

/** A tool name observed in this profile's sessions (trusted-tools picker data). */
export interface ObservedToolInfo {
  name: string;
  /** Epoch ms of the first live observation (null when only backfilled). */
  firstSeen: number | null;
  lastSeen: number | null;
  count: number;
}

/** A file attached to a todo (screenshot, document, ...). The binary lives in
 * <userData>/todo-attachments/<file>; only this metadata is stored in todos.json.
 * Images render as thumbnails; other files open with the system app. */
export interface TodoAttachment {
  id: string;
  name: string; // original file name (display)
  mime: string; // e.g. "image/png" — images preview inline
  size: number; // bytes on disk
  file: string; // file name inside todo-attachments/ (uuid + sanitized ext)
}

/** A personal todo item in the Feishu-style 待办任务 panel.
 * Scoped per project (cwd); dueDate is a local "YYYY-MM-DD" (null = undated),
 * dueTime an optional local "HH:mm" (24h) refining it to the minute — absent
 * means all-day. source="agent" marks items added by the pi extension during a
 * conversation (sessionFile points at the originating session for the AI badge). */
export interface TodoItem {
  id: string;
  title: string;
  note?: string;
  cwd: string;
  dueDate: string | null;
  dueTime?: string | null; // "HH:mm" or null (all-day)
  attachments?: TodoAttachment[];
  done: boolean;
  createdAt: number;
  completedAt: number | null;
  source?: "user" | "agent";
  sessionFile?: string;
}

export interface ThreadState {
  cwd: string;
  sessionFile: string | null;
  sessionName: string | null;
  /** True while this view represents a fresh unnamed session. */
  isNewSession?: boolean;
  /** True while the new-session RPC is replacing the previous conversation. */
  creatingSession?: boolean;
  model: ModelInfo | null;
  models: ModelInfo[];
  /** P1-12: this thread is in auto mode (model pill shows the Auto item active). */
  autoEnabled?: boolean;
  /** P1-12: last autopilot notification state for the health dot. */
  autoStatus?: "ok" | "warn" | null;
  thinking: string;
  levels: string[];
  commands: any[];
  /** True while the backing pi process is still booting (optimistic open). */
  loading?: boolean;
  /** True once a live pi process backs this thread. A thread can show its full
   *  transcript (read from disk) while still disconnected; interaction connects. */
  connected?: boolean;
  isStreaming: boolean;
  /** Wall-clock time of the most recent agent_start; used to tell real LLM turns apart from extension commands that never start one. */
  lastAgentStart?: number;
  /** Wall-clock time the **current waiting period** began — refreshed at every boundary
   *  where the UI starts waiting for a fresh LLM response: the moment the user's prompt
   *  is issued, and again when each tool finishes or each assistant reply ends (a
   *  multi-step turn therefore never accumulates its whole duration here). The
   *  「思考中 · Ns」 placeholder counts from this, so switching threads / remounting the
   *  view no longer resets the counter to 0 (maxbox 2026-10-13: the counter restarted on
   *  every thread switch because the component took its start from its own mount effect;
   *  the opposite bug — counting the whole turn — was reported by the user the same day
   *  from a session showing 1m53s while each segment waited only seconds). */
  turnStartedAt?: number;
  /** True while a manual compaction run (pi /compact) is in flight. */
  compacting?: boolean;
  /** Post-compaction token estimate from the last successful compaction_end; pi reports context tokens as null until the next LLM response, so this keeps the usage popover meaningful in between. */
  contextEstimate?: number | null;
  /** Last failed compaction (compaction_end with errorMessage); cleared on success or when a new attempt starts. */
  compactionFailure?: { message: string; aborted: boolean } | null;
  /** Permanently bricked session detected from a provider 400 (upstream #8720/#8667):
   * every further turn fails identically until the session file is repaired. */
  bricked?: { kind: "whitespace" | "stale-compaction"; message: string } | null;
  /** True while repairSession() runs for this thread. */
  repairing?: boolean;
  messages: ViewMessage[];
  streaming: ViewMessage | null;
  toolRuns: Record<string, ToolRun>;
  error?: string;
  /** Permission level the thread's pi process runs under. */
  permission: PermissionLevel;
  /** Last task-mode preset applied to this thread (display only; the
   * individual pills remain the source of truth). Absent = default mode. */
  taskMode?: string;
  /** text injected by an extension via set_editor_text */
  pendingEditorText?: string;
  /** Follow-up queued via Enter while streaming; delivered when the agent settles. */
  pendingFollowUp?: PendingFollowUp | null;
  /** 会话进程已被空闲回收（内存释放）；会话文件未动，下次打开会重新 spawn。 */
  reclaimed?: boolean;
  /** 自动重试（choices 格式修正）正在代替哪条 assistant 消息：那条原消息的
   *  「未渲染成面板」降级提示要隐藏——重试成功后会出面板，留着提示会让用户
   *  以为还没修好（用户要求：重试对用户无感）。 */
  choiceRetryFromKey?: string | null;
}

export interface PreviewPayload {
  name: string;
  ext: string;
  size: number;
  kind: "text" | "markdown" | "html" | "image" | "docx" | "xlsx" | "pptx" | "unsupported" | "toobig" | "missing";
  mime?: string;
  text?: string;
  base64?: string;
  lang?: string;
  truncated?: boolean;
  message?: string;
  /** Isolated pi-preview:// URL used for HTML plus its local CSS/JS/assets. */
  previewUrl?: string;
}

/** One open tab in the browser-style preview panel; array order = display order. */
export interface PreviewTab {
  id: string;
  path: string;
  root: string | null;
  payload: PreviewPayload | null;
  loading: boolean;
}

export interface ExtUiRequest {
  id: string;
  method: "select" | "confirm" | "input" | "editor" | "notify" | "setStatus" | "setWidget" | "setTitle" | "set_editor_text" | string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  notifyType?: "info" | "warning" | "error";
  text?: string;
  timeout?: number;
  [key: string]: unknown;
}

export interface Toast {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  text: string;
}

/** 任务模式 (task mode): a named preset bundling per-thread behaviour knobs —
 * permission level + thinking level. Model stays independent (own pill).
 * Built-ins are the seeded presets; users can add custom modes.
 * Mirrors src/main/config.ts TaskModeDef (main only persists it verbatim). */
export interface TaskModeDef {
  /** Stable built-in slug (balanced/iterate/research/review) or a uuid for user modes. */
  id: string;
  /** Display name — required for custom modes; ignored for built-ins. */
  name?: string;
  /** Built-in modes cannot be deleted (params stay editable). */
  builtin?: boolean;
  /** Permission applied when the mode is used. Omitted = leave unchanged. */
  permission?: PermissionLevel;
  /** Thinking level applied when the mode is used. Omitted = leave unchanged. */
  thinking?: string;
  /** Short behavioural instructions injected into the system prompt while this
   * mode is active (live, per turn via the mpi-taskmode extension). Absent = none. */
  instructions?: string;
  /** Optional absolute path (or `@agent/…` token resolved against pi's agent dir)
   * to a markdown spec document (“设计说明书”, skill-like)
   * appended after `instructions`. External file → edits apply live without re-saving. */
  specFile?: string;
  /** Hard enforcement floor: while this mode is active the thread is forced
   * read-only in the pi process (gate blocks every mutation, write/edit tools
   * are hidden) — regardless of the permission pill, including full access.
   * Built-in research/review modes carry it. */
  enforce?: "readonly";
}

export interface AppConfig {
  piCliPath: string;
  pinnedProjects: string[];
  pinnedThreads: string[];
  archivedProjects: string[];
  archivedThreads: ArchivedThread[];
  /** Deleted sessions go to the app trash (restorable) instead of being unlinked
   * immediately. Absent = enabled (safe default, see main/config.ts). */
  trashEnabled?: boolean;
  /** Custom directory for todo attachment copies (legacy; replaced by
   * todoDataDir). Kept so old configs keep resolving attachments. */
  todoAttachmentDir?: string;
  /** Custom directory for session JSONL files (Settings → Data management);
   * absent = default <agentDir>/sessions. Applies on next launch. */
  sessionStorageDir?: string;
  /** Custom folder holding all todo data (todos.json + attachments + inbox);
   * absent = built-in locations under userData. Applies on next launch. */
  todoDataDir?: string;
  windowBounds?: { x?: number; y?: number; width: number; height: number; maximized?: boolean };
  theme: "dark" | "light" | "system";
  /** Accent color preset applied on top of the theme (see data-accent CSS blocks). */
  accentTheme?: "default" | "white" | "lightgray" | "darkgray" | "green" | "red" | "blue";
  /** Window zoom percentage, 50–150; 100 is default. */
  zoomPercent?: number;
  language: "en" | "zh";
  /** Play a short chime when an agent turn completes. */
  soundOnComplete?: boolean;
  /** Edit-tool result rendering: unified single-column diff or before/after blocks. */
  diffViewMode?: "unified" | "blocks";
  /** Permission level applied to brand-new conversations; existing threads keep their own level. */
  defaultPermission?: PermissionLevel;
  /** 是否给模型提供 mpi_subagent 工具（默认 false = 不注册，零上下文成本）。 */
  subagentEnabled?: boolean;
  /** 同时运行的子 agent 上限（1–10，默认 3）。 */
  subagentMaxConcurrent?: number;
  /** User-managed task-mode presets (composer pill left of the permission one).
   * Absent = built-in short task modes only. */
  taskModes?: TaskModeDef[];
  /** Extension tools the user has persistently trusted (“始终允许该工具” on an
   * approval card, or added in Settings): auto-approved in sandbox/strict,
   * still blocked under readonly/enforced read-only. bash/write/edit can never
   * be trusted — they always go through their own classification. */
  trustedTools?: string[];
  /** Which task mode new conversations start on ("balanced" by default). */
  defaultTaskModeId?: string;
  /** Custom user avatar as a data URL; absent = built-in Nobita avatar. */
  userAvatar?: string;
  /** Custom agent avatar as a data URL; absent = built-in Doraemon avatar. */
  agentAvatar?: string;
  /** Free-form user profile text appended to every session's system prompt
   * (Settings → User Profile); absent/empty = no injection. */
  userProfile?: string;
  /** "扩展自动选模" (Settings → Conversation): extensions that need a model use the
   * current conversation's model without popping up; web searches skip the
   * browser curation window. Absent = enabled. */
  extAutoPickModel?: boolean;
  /** 定时任务同时运行上限（1–8，缺省 2）；超出上限的运行排队等待。 */
  maxConcurrentAutomationRuns?: number;
  /** “问答方式” (Settings → Conversation). "inline" (default): multiple-choice
   * questions render as a clickable inline panel in the chat; "manual": numbered
   * plain-text questions answered by typing. Absent = inline. */
  qaMode?: "inline" | "manual";
  /** 交接文档指令模板（Settings → Conversation）。空/未设 = 内置默认；
   *  `{{path}}` 替成落盘路径，没写占位符时自动补在末尾。 */
  handoffPrompt?: string;
  /** 知芽母版根目录（如 Obsidian vault 里的 Zhiya-assets/）：git 真相源，
   * `~/.pi/agent/zhiya/` 是它的单向同步副本。留空 = 首次启动自动探测并写回；
   * 探测不到时只用本机副本。 */
  zhiyaMasterDir?: string;
  /** 知芽知识库目录（可选）：设置了就用它（目录里放 md 文件，可跨项目共享），
   * 留空 = 每项目的 `<项目根>/.alexandria/knowledge`。 */
  knowledgeDir?: string;
  /** 巩固（dream）是否自动跑。默认 false：只记账并提示。 */
  zhiyaDreamAuto?: boolean;
  /** dream 六题判定是否调模型。默认 false：用确定性启发式。 */
  zhiyaDreamLlmClassify?: boolean;
  remoteSignalingUrl: string;
  remoteSignalingEnabled: boolean;
  remoteStunUrls: string[];
  /** Feishu message channel (导航栏 → 消息接入); absent = off. */
  feishuChannel?: {
    enabled: boolean;
    appId: string;
    appSecret: string;
    projectCwd: string;
    permission: "sandbox" | "full";
  };
  /** Personal-WeChat (iLink bot) channel; absent = off. */
  wechatChannel?: {
    enabled: boolean;
    botId: string;
    userId: string;
    projectCwd: string;
    permission: "sandbox" | "full";
  };
  /** P1-12 auto model switching (Settings → Auto Model); absent = empty pool.
   * Pool order is only a tie-breaker within equal rank; quality comes from the
   * tier inference + per-entry override. `paid` defaults to false (free). */
  autoModels?: {
    pool: Array<{ provider: string; modelId: string; paid?: boolean; tierOverride?: "high" | "mid" | "low" }>;
    policy?: {
      softDegradeFactor?: number;
      softDegradeMinMs?: number;
      softDegradeStreak?: number;
      recoveryIntervalMin?: number;
      cooldownMin?: number;
      strictNoDowngrade?: boolean;
      notify?: boolean;
    };
  };
  /** P1-12 per-thread auto mode (threadId → enabled). */
  autoModelThreads?: Record<string, boolean>;
  /** Smart compaction (mpi-smart-compact extension; Settings → Models & Providers).
   * `model` = "provider/modelId" preferred for summarization; absent = main model. */
  smartCompact?: { enabled?: boolean; model?: string };
  /** 记忆模型（知芽）：未设置 = 本机 LM Studio（与 mem0 相同）。 */
  memoryModel?: { mode?: "none" | "session" | "model"; provider?: string; model?: string };
  /** Voice system (语音系统): STT for the composer mic button + TTS for reading
   * replies aloud. Absent = unconfigured; see main/config.ts for semantics. */
  voice?: {
    sttBackend?: "openai" | "gemini";
    /** Provider id from models.json, or "__manual__" for the fields below. */
    sttProviderId?: string;
    sttBaseUrl?: string;
    sttApiKey?: string;
    sttModel?: string;
    /** speechSynthesis voice URI; absent = auto-pick by UI language. */
    ttsVoiceUri?: string;
    /** TTS engine; absent = "system" (offline speechSynthesis). */
    ttsBackend?: "system" | "edge";
    /** Edge TTS voice short name; absent = auto-pick by UI language. */
    ttsEdgeVoice?: string;
    /** Speech rate 0.5–2; absent = 1. */
    ttsRate?: number;
    /** Auto-read the reply when a turn settles on the visible thread. */
    ttsAutoRead?: boolean;
  };
  /**
   * **自定义中继**（设置 →「转发设置」）：填了就用用户自己的中继（主机上行与手机地址同一个地址）；
   * 留空 = 用内置服务器（我的 ECS，需激活码）。
   */
  customRelayUrl?: string;
  /** 自定义中继的准入令牌（**值不回显**给渲染层，只给 `customRelayTokenSet`）。 */
  customRelayToken?: string;
  /** 渲染层可见：自定义中继令牌是否已设置。 */
  customRelayTokenSet?: boolean;
  /**
   * 授权码（内置服务器的唯一凭证）：**主进程不会把它发到渲染层**（只发 `serverAuthCodeSet`），
   * 与通道准入 token 同一规矩。
   */
  serverAuthCode?: string;
  /** 渲染层可见：上面那个授权码是否已设置（真值不出口）。 */
  serverAuthCodeSet?: boolean;
  /** 本机中继静态目录（托管 PWA / 下载页；空 = 不托管）——服务器面板「高级」里编辑。 */
  localRelayStaticDir?: string;
  /** 局域网 TLS 证书 / 私钥（PEM 路径）与端口：填了才有 wss 内网入口（https 页面要用）。 */
  localRelayCertFile?: string;
  localRelayKeyFile?: string;
  localRelayTlsPort?: number;
}

export type MessagingStatus = "off" | "connecting" | "connected" | "reconnecting" | "error";

/** Renderer-facing Feishu channel state (main process never sends the secret). */
export interface MessagingState {
  status: MessagingStatus;
  lastError: string | null;
  configured: boolean;
  appIdMasked: string | null;
  projectCwd: string;
  permission: PermissionLevel;
}

/** Renderer-facing WeChat channel state (main process never sends the bot token). */
export interface WeChatMessagingState {
  status: MessagingStatus;
  lastError: string | null;
  configured: boolean;
  botIdMasked: string | null;
  projectCwd: string;
  permission: PermissionLevel;
}

export interface AppRuntime {
  ok: boolean;
  node?: string;
  cli?: string;
  error?: string;
}

/** Read-only snapshot of the pi runtime + config locations, for the Settings panel. */
export interface Diagnostics {
  node: string | null;
  cli: string | null;
  nodeVersion: string | null;
  piVersion: string | null;
  agentDir: string;
  sessionsDir: string;
  settingsPath: string;
  authPath: string;
  modelsPath: string;
  settingsExists: boolean;
  authExists: boolean;
  modelsExists: boolean;
  /** Where the active pi runtime came from. */
  runtimeKind: "override" | "userData" | "bundled" | "system" | "unknown";
  /** True when the runtime is managed by the app (bundled or app-updated). */
  bundled: boolean;
  /** Resolved shell behind the bash tool (see main/shell-resolver.ts). */
  shell: ShellDiagnostics;
  error: string | null;
}

/** Which shell backs pi's command execution, and whether it is usable. */
export interface ShellDiagnostics {
  /** "bash" = Git Bash is usable; "powershell" = fallback in effect. */
  kind: "bash" | "powershell";
  /** Absolute path handed to the model's environment block. */
  path: string;
  version: string | null;
  /** How the path was found: settings / registry-git / program-files / path / fallback-*. */
  source: string;
  /** True when no usable bash exists — the Settings panel offers to install one. */
  needsInstall: boolean;
  /** shellPath from pi's settings.json, when it points at a real file. */
  configuredPath: string | null;
  /** shellPath was set but no longer exists. */
  configuredPathStale: boolean;
  /** e.g. "Windows 10 (10.0.19045) x64". */
  os: string;
}

export type ApiType = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai";

/** A single model entry inside a provider's `models` array (models.json). */
export interface ModelDef {
  id: string;
  name?: string;
  api?: ApiType;
  /** Optional per-model endpoint override. The Settings UI displays it with `/v1`. */
  baseUrl?: string;
  reasoning?: boolean;
  input?: ("text" | "image")[];
  contextWindow?: number;
  /** P1-11: resolve automatically on save when the field is empty. */
  contextWindowAuto?: boolean;
  /** Where a resolved value came from: catalog lookup / API probe / not found. */
  contextWindowSource?: "catalog" | "api" | "none";
  /** Probe origin detail for the badge tooltip (e.g. endpoint host). */
  contextWindowDetail?: string;
  maxTokens?: number;
  cost?: Record<string, unknown>;
  compat?: Record<string, unknown>;
  thinkingLevelMap?: Record<string, string | null>;
  /** preserve any unknown fields verbatim on round-trip */
  [key: string]: unknown;
}

/** A provider entry in models.json. */
export interface ProviderDef {
  baseUrl?: string;
  api?: ApiType;
  apiKey?: string;
  headers?: Record<string, string>;
  authHeader?: boolean;
  compat?: Record<string, unknown>;
  models?: ModelDef[];
  modelOverrides?: Record<string, unknown>;
  oauth?: unknown;
  [key: string]: unknown;
}

/** Top-level shape of ~/.pi/agent/models.json. */
export interface ModelsFile {
  providers: Record<string, ProviderDef>;
  [key: string]: unknown;
}

/** The thinking-related slice of settings.json that the GUI edits. */
export interface ThinkingDefaults {
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: string;
  hideThinkingBlock?: boolean;
}

export interface FileNode {
  name: string;
  rel: string;
  abs: string;
  isDir: boolean;
  ext: string;
  size: number;
}

/** A pasted/dropped image held in the composer before sending (base64). */
export interface PendingImage {
  id: string;
  dataUrl: string;
  base64: string;
  mimeType: string;
}

/** A local file attached in the composer (absolute path resolved by main). */
export interface PendingFile {
  abs: string;
  name: string;
  /** 视频的首帧封面（拖入/选择时抽好的；非视频不抽）。 */
  poster?: { data: string; mimeType?: string };
}

/** A selected HTML element kept as a structured composer reference. */
export interface HtmlElementReference {
  id: string;
  reference: string;
  selector?: string;
  tagName?: string;
  text?: string;
  outerHTML?: string;
  styles?: Record<string, string | number>;
}

/* ------------------------------------------------------------------ *
 * 功能测试注册表（dev-only「自动化测试」面板）
 * 数据源：tests/registry/*.json；主进程侧解析器见 src/main/test-registry.ts
 * ------------------------------------------------------------------ */
export type TestCaseKind = "logic" | "scenario";

export interface TestRegistryCase {
  id: string;
  title: string;
  feature: string;
  kind: TestCaseKind;
  /** 来源（changelog 条目 / 设计文档），用于追溯 */
  source: string;
  description?: string;
  /** kind=logic：run-all-tests 过滤词（npm test -- <logicTest>） */
  logicTest?: string;
  /** kind=scenario：scripts/e2e/harness.mjs 的用例 id */
  harnessCaseId?: string;
  /** kind=scenario：人读的场景提示词 */
  preprompt?: string;
  /** 人读的断言点（来自 changelog「验证方式：」） */
  assertions?: string[];
  passCriteria: string;
  /** 期望重复次数（安全边界类 N-of-M），默认 1 */
  repeat?: number;
}

export interface RegistryParseError {
  file: string;
  errors: string[];
}

export interface RegistryScan {
  cases: TestRegistryCase[];
  errors: RegistryParseError[];
}

/** 流式测试日志（pi:testLog），按用例 id 关联 */
export interface TestRunLogLine {
  caseId: string;
  line: string;
}

/** logic 用例运行结果 */
export interface LogicRunResult {
  ok: boolean;
  exitCode: number | null;
  output: string;
}

/** harness 产出的 result.json（字段随 harness 演进，故保留索引签名） */
export interface ScenarioResultFile {
  case: string;
  provider?: string;
  modelId?: string;
  startedAt?: string;
  finishedAt?: string;
  status?: string;
  checks?: Record<string, boolean | number | null>;
  errors?: string[];
  filesCreated?: string[];
  blockedEvidence?: unknown[];
  modeSwitchRequests?: unknown[];
  [key: string]: unknown;
}

/** scenario 用例运行结果（含模拟对话转录） */
export interface ScenarioRunResult {
  ok: boolean;
  status: "pass" | "fail" | "timeout" | "error" | "no-result";
  exitCode: number | null;
  result: ScenarioResultFile | null;
  transcript: string | null;
  error?: string;
}

/** harness results-summary.json 的一条汇总记录 */
export interface ScenarioHistoryEntry {
  case: string;
  model?: string;
  status?: string;
  txtFile?: string;
  filesCreated?: number;
  modeSwitchRequests?: number;
  approvalCards?: number;
  blockedEvidence?: number;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ *
 * 应用商店（App Store，类微信小程序的应用加载平台）
 * 数据源：导入的 zip/目录 → <userData>/apps/<id>/mpi-app.json；主进程服务见 src/main/app-store.ts，
 * 纯逻辑（校验/模板渲染/回滚计划）见 src/main/app-store-core.ts
 * ------------------------------------------------------------------ */

/** Manifest 里的本地化文本（zh/en 至少其一非空）。 */
export interface AppLocalizedText {
  zh?: string;
  en?: string;
}

/** 应用配置表单字段类型。 */
export type AppConfigFieldType = "url" | "text" | "password" | "select";

export interface AppConfigFieldOption {
  value: string;
  label: AppLocalizedText;
}

/** 应用清单声明的一个配置表单字段。 */
export interface AppConfigField {
  key: string;
  label: AppLocalizedText;
  type: AppConfigFieldType;
  default?: string;
  placeholder?: AppLocalizedText;
  hint?: AppLocalizedText;
  /** type === "select" 时必填。 */
  options?: AppConfigFieldOption[];
}

/** 把应用配置值映射到 MPI 语音 STT 设置的模板（{{fieldKey}} 占位）。 */
export interface VoiceSttTemplate {
  sttBackend: "openai";
  [field: string]: string;
}

/* --- manifest v2：可编程插件包（Phase 2） ---------------------------- */

/** 应用可声明的能力；安装时展示给用户确认（主进程无沙箱，靠知情同意）。 */
export type AppCapability = "process" | "network" | "fs";

/** 应用服务模块声明（主进程宿主 API + 生命周期 activate/deactivate）。 */
export interface AppServiceSpec {
  /** 相对 app 目录的模块入口，如 "service/index.cjs"；必须位于 app 目录内。 */
  entry: string;
  /** 应用被启用时（及 MPI 启动时）自动激活；默认 true。 */
  autostart?: boolean;
  /** 可选：清单中某个字段作为「启动命令」，服务探测失败时据此拉起本地服务。 */
  startCommandField?: string;
}

/** 应用自带的 pi 扩展。 */
export interface AppPiSpec {
  /** 相对 app 目录的扩展文件路径；启用时释放到用户扩展目录，停用时移除。 */
  extensions?: string[];
}

/** 应用服务的运行状态。 */
export type AppServiceState = "stopped" | "starting" | "ready" | "error";

/** 服务运行状态（持久化在 registry，并在 UI 展示）。 */
export interface AppRuntimeStatus {
  state: AppServiceState;
  /** 面向用户的说明：就绪详情或错误原因。 */
  detail?: string;
  /** ISO 时间戳。 */
  updatedAt?: string;
}

/** 解析并校验后的 mpi-app.json 清单。 */
/** v3：@ 小帮手声明——输入框 @ 菜单条目 + main 进程路由目标。 */
export interface AppHelperSpec {
  /** @ 名称，如 "qoder"（1–32 位 a-z/0-9/_/-，字母开头；输入时大小写不敏感）。 */
  name: string;
  label?: AppLocalizedText;
  description?: AppLocalizedText;
}

export interface AppManifest {
  id: string;
  name: AppLocalizedText;
  version: string;
  category: string;
  description: AppLocalizedText;
  /** 详情视图展示的部署/使用指引（纯文本，可含换行）。 */
  guide?: AppLocalizedText;
  config: { fields: AppConfigField[] };
  integrations?: { voiceStt?: VoiceSttTemplate };
  /** v2：应用自带的主进程服务模块。 */
  service?: AppServiceSpec;
  /** v2：应用自带的 pi 扩展。 */
  pi?: AppPiSpec;
  /** v2：能力声明（安装确认用）。 */
  capabilities?: AppCapability[];
  /** v3：@ 小帮手（composer @ 菜单；仅启用中的应用生效，同名先到先得）。 */
  helpers?: AppHelperSpec[];
}

/** apps:list 返回的一条：清单 + 安装/启用状态。 */
export interface AppStoreEntry extends AppManifest {
  installed: boolean;
  enabled: boolean;
  /** v2：服务运行状态（无 service 的应用为 undefined）。 */
  status?: AppRuntimeStatus;
}

/** 草稿 STT 连接测试结果（不落盘）。 */
export interface AppVoiceTestResult {
  ok: boolean;
  text?: string;
  error?: string;
}
