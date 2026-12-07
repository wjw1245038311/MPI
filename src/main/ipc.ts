import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, watch, writeFileSync, rmSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { homedir, hostname, networkInterfaces } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, safeStorage, shell } from "electron";
import WebSocket from "ws";
import { checkForAppUpdate, clearAppUpdateSkip, downloadAppUpdate, installAppUpdate, skipAppUpdateVersion, startAppUpdateAutoCheck } from "./app-updater";
import { cachedPostCompactionEstimate, postCompactionEstimateFromEntries } from "./context-estimate";
import { checkForCoreUpdate, installCoreUpdate } from "./core-updater";
import { appendDiagLog } from "./diag-log";
import {
  accountBasesOf,
  accountGetBlob,
  accountPutBlob,
  accountSendCode,
  accountSignIn,
  buildDesktopPayload,
  decodePayload,
  deriveAccountKey,
  encodePayload,
  fetchRelayCa,
  identifierFingerprint,
  mergeDesktopPayload,
  openAccountPayload,
  sealAccountPayload,
  type StoredAccount,
  type SyncIdentity,
} from "./account-sync";
import { remoteMessageId } from "./remote/message-id";
import { MAX_REMOTE_RAW_MESSAGES, applyIncrementalSnapshot, prepareRemoteHistory, remoteMessageSize, settleToolsOutsideRunningTurn } from "./remote/history-limit";
import { cancelDevRelease, getDevReleaseLogBuffer, getDevReleaseStatus, getReleaseReview, startDevRelease } from "./dev-release";
import { listTests, readScenarioHistory, readScenarioResult, runLogicTest, runScenarioCase } from "./test-runner";
import { getDevReleaseLogWindow, openChangelogWindow, openDevReleaseLogWindow } from "./standalone-windows";
import {
  BUILT_IN_REMOTE_STUN_URLS,
  DEFAULT_REMOTE_SIGNALING_URL,
  PERMISSION_LEVELS,
  getConfig,
  getConfigDir,
  reloadConfig,
  sanitizeImportedConfig,
  updateConfig,
  type AppConfig,
  type AutomationTask,
  type PermissionLevel,
} from "./config";
import {
  buildConfigBackup,
  exportSessionsZip,
  importSessionZip,
  inspectSessionBackup,
  listBackupProjects,
  parseConfigBackup,
} from "./backup";
import { deleteDraft, getAllDrafts, setDraft as persistDraft } from "./draft-store";
import {
  addAttachments,
  addTodo,
  clearCompletedTodos,
  deleteTodo,
  ensureInboxDir,
  ingestInbox,
  listTodos,
  removeAttachment,
  resolveAttachmentFile,
  toggleTodo,
  todosFilePath,
  updateTodo,
  type TodoPatch,
} from "./todo-store";
import {
  getDataMigrationStatus,
  previewMigration,
  remapProjectPath,
  setSessionsDir,
  setTodosDir,
} from "./data-migration";
import { cancelTransfer as cancelActiveTransfer, getTransfers, setTransferBroadcaster } from "./transfer-monitor";
import {
  beginBackground,
  configureBackgroundTasks,
  getBackgroundTasks,
  setBackgroundBroadcaster,
  spawnWithShell,
  stopAllBackground,
  stopBackground,
  type BackgroundTimeout,
  type BackgroundTaskInfo,
} from "./background-monitor";
import { mimeForName } from "./todo-attachment-protocol";
import type { ComposerDraft } from "../renderer/src/lib/types";
import { listDir } from "./fs-service";
import { getFeedback, setFeedback, deleteFeedback } from "./feedback-store";
import {
  configureCredentialCipher,
  createCredential,
  credentialsAuditPath,
  credentialsFilePath,
  deleteCredential,
  listCredentials,
  revealCredential,
  secretEnvForScope,
  auditCredentialInjection,
  auditCredentialUse,
  credentialForUse,
  updateCredential,
  type CredentialInput,
  type CredentialPatch,
} from "./credentials-store";
import { ensureSecretBrokerDirs, ingestSecretRequests, sweepSecretReceipts } from "./secret-broker";
import { listObservedTools, recordToolCall } from "./observed-tools";
import { createHtmlPreviewUrl } from "./html-preview-protocol";
import { createWidgetUrl } from "./widget-protocol";
import { saveWidgetSnapshot } from "./widget-snapshot";
import { localImageAsDataUrl, resolveWidgetProjectRoot, saveWidgetHtml, saveWidgetImage } from "./widget-files";
import {
  getAuthPath,
  getDiagnostics,
  getModelsPath,
  getSettingsPath,
  readModelsFile,
  readThinking,
  testModelAvailability,
  writeModelsProviders,
  writeThinking,
} from "./models-service";
import { autoResolveContextWindows, resolveModelContext } from "./model-context";
import { testStt, transcribeAudio } from "./voice";
import { transcribeWav } from "./stt-relay";
import {
  getAppConfig,
  getAppExtensionPaths,
  getAppLogs,
  installAppFromDir,
  installAppFromZip,
  listApps,
  restartAppService,
  saveAppConfigAndRestart,
  setAppEnabled,
  testAppVoice,
  uninstallApp,
} from "./app-store";
import { synthesizeEdge } from "./edge-tts";
import { DEFAULT_POLICY, ModelAutopilot } from "./model-autopilot";
import {
  autoAnswerModelSelect,
  createWebSearchFlow,
  isLikelyModelSelect,
  type WebSearchFlow,
} from "./web-search-config";
import { classifyMissingTool } from "./npm-command";
import { PiBridge, isAppManagedRuntime, resetPiRuntime, resolvePiRuntime, runtimeKind } from "./pi-bridge";
import { reorderPinned } from "./pinned-order";
import { createGateModeFile, ensureGateExtension, removeGateModeFile, writeGateMode } from "./permission-gate";
import { ensureChoiceExtension } from "./choice-extension";
import { ensureChoiceRetryExtension } from "./choice-retry-extension";
import { ensureSmartCompactExtension } from "./compaction-extension";
import {
  isModeSwitchTitle,
  MODE_SWITCH_APPROVE_LABELS,
  MODE_SWITCH_DENY_LABELS,
} from "./choice-logic.ts";
import { ensureTaskModeExtension } from "./taskmode-extension";
import { ensureShellEnvExtension } from "./shellenv-extension";
import { ensureBackgroundExtension } from "./background-extension";
import { ensureSubagentExtension } from "./subagent-extension";
import { runSubagent, stopAllSubagents, stopSubagentsForThread } from "./subagent-runner";
import { ensureEditRecoveryExtension } from "./edit-recovery-extension";
import { ensureContextFactExtension } from "./context-fact-extension";
import { ensureInjectionWatchExtension } from "./injection-watch-extension";
import { ensureCredentialsExtension } from "./credentials-extension";
import { notePromptSource, lastPromptSource } from "./prompt-source";
import { prepareShellForSpawn, recheckShell } from "./shell-bootstrap";
import { ensureTodoExtension } from "./todo-extension";
import { ensureScheduleExtension } from "./schedule-extension";
import { ensureScheduleInboxDir } from "./schedule-inbox";
// 附件下行（agent → 客户端）：扩展桥 + 收件箱 + 引用 mime 推断。
import { ensureAttachFileExtension } from "./attach-file-extension";
import { ensureUpdateExtension } from "./update-extension";
import { ensureUpdateDirs, ingestUpdateRequests, writeUpdateReceipt } from "./update-request";
import { ensureImageRefExtension } from "./image-ref-extension";
import { ensureAttachFileDirs, ingestAttachFileRequests } from "./attach-file-inbox";
import { attachBackfillEvent, guessMimeType } from "./attach-file-core";
import { ensureAttachImageThumb, storeImageVariants } from "./attach-file-thumbs";
import { attachBlockPlan, desktopFilePlainEnvelope, desktopFileRefEnvelope, mediaBlockNames, planDesktopFile, shouldInlineDesktopText } from "./chat-attachment-refs";
import { ensureMemoryExtension, ensureMemoryCandidateInbox } from "./memory-extension";
import { startMemoryInboxWatcher } from "./memory-inbox";
import { getMemoryIndex, memoryPoolDir, scheduleMemoryMaintenance } from "./memory-service";
import {
  HANDOFF_TURN_TIMEOUT_MS,
  buildHandoffDocInstruction,
  findNamedHandoffDocs,
  handoffDocPath,
  handoffDocTitle,
  handoffFallbackTitle,
  inspectHandoffDoc,
  parseHandoffDocPath,
} from "./handoff-doc";
import { appendOpResult, approveProposal, rejectProposal, startDream, type OpRunnerDeps } from "./memory-ops";
import {
  archiveEntryFromPanel,
  archiveManyFromPanel,
  buildProjectSnapshot,
  buildSnapshot,
  decideManyFromPanel,
  decideProposalFromPanel,
  deleteProjectRuleFromPanel,
  runProjectDigest,
  updateProjectRule,
  type SnapshotQuery,
} from "./memory-panel";
import { listEntries, type PoolEntry } from "./zhiya/pool";
import { embedText } from "./zhiya/zvec-index";
import { aggregateTasks } from "./task-aggregate";
import { noteIngest } from "./zhiya/consolidation";
import { archiveDirFor } from "./memory-inbox";
import { startMemoryEndpoint, memoryEndpointPath } from "./memory-endpoint";
import { buildQuoteEnvelope } from "./quote-envelope";
import type { QuoteMeta } from "../renderer/src/lib/types";
import { registerTuiIpc } from "./tui";
import { IMAGE_EXTS, readPreview, readRemotePreview, writePreviewHtml } from "./preview-service";
import {
  closePreviewWindow,
  openPreviewWindow,

  previewWindowMoveEnd,
  previewWindowMoveStart,
} from "./preview-window";
import { getAgentDir, getSessionsDir, getTotalUsage, type ProjectSummary, readEarlierMessages, readSessionCompactions, readThreadHistory, scanProjects, searchThreads, searchTrashThreads, setScanLogger, type ThreadHistory, type ThreadSearchHit } from "./session-store";
import { repairSessionFile } from "./session-repair";
import { batchExportBaseName, defaultExportPath, exportSessionBundle } from "./session-export";
import { emptyTrash, listTrash, moveToTrash, purgeFromTrash, restoreFromTrash } from "./trash-store";
import {
  getAdditionalSkillPaths,
  getPackageInfo,
  getSkillContent,
  getSkillCommands,
  listMcpServers,
  listPackages,
  listManagedSkills,
  listSkills,
  nameOf,
  probePiStartup,
  removeMcpServer,
  removePackageEntry,
  runPiCli,
  TransferCancelledError,
  normalizeMcpDisabledFlags,
  setMcpServerEnabled,
  setPackageEnabled,
  setSkillEnabled,
  upsertFeishuMcp,
} from "./plugins";
import { getSkillDetails, getSkillsHubLeaderboard, installSkillFromHub, searchSkillsHub } from "./skills-hub";
import { getMcpMarketDetail, searchMcpMarket } from "./mcp-market";
import { getNpmReadme, searchNpmPackages } from "./npm-registry";
import {
  hasActiveAutomationBridge,
  nextRunAtOf,
  removeAutomationTask,
  rescheduleScheduler,
  runTaskNow,
  runningTaskIds,
  setAutomationNotifier,
  startScheduler,
} from "./automation";
import { latestRunsByTask, listRuns, markRunsReviewed, unreviewedFailureCount } from "./automation-runs-store";
import { pruneWorktrees } from "./automation-worktree";
import { cancelAppRegistration, startAppRegistration } from "./messaging/app-registration";
import { getMessagingState, initMessaging, messagingSetConfig, sanitizeFeishuConfig } from "./messaging/service";
import type { FeishuChannelConfig, WeChatChannelConfig } from "./messaging/types";
import {
  cancelWeChatQrLogin,
  startWeChatQrLogin,
  submitWeChatVerifyCode,
} from "./messaging/wechat-registration";
import { getWeChatState, initWeChatMessaging, wechatSetConfig } from "./messaging/wechat-service";
import { APPROVAL_GRACE_MS, getChannelThread, isChannelOwnedSession, threadUuidFromSessionFile } from "./messaging/channel-threads";
import { ensureChannelCommandInbox, startChannelCommandInboxWatcher } from "./messaging/channel-command";
import { ensureChannelExtension } from "./messaging/channel-extension";
import { buildApprovalDiff } from "./remote/approval-diff";
import { loadOrCreateIdentity, opaqueId, saveIdentity } from "./remote/identity";
import { RemoteHost } from "./remote/host";
import { RelayUplink } from "./remote/relay-uplink";
import { RelayFanout } from "./remote/relay-fanout";
import { lanChannels, legacyTicketUrl, planUplinks, uplinkChannels, type ChannelContext, type RelayChannel } from "./remote/relay-channels";
import { WEB_ENTRY_TTL_MS, localEntryCandidates, resolveWebEntry, webEntryCandidates, httpOriginOf as httpOriginOfUrl, type WebEntry } from "./remote/web-entry";import { FilePreviewService, ProjectService, RemoteEventHub, ThreadService } from "./remote/services";
import { RemoteService, type RemoteBackend } from "./remote/service";
import {
  createSystemNotificationCenter,
  isSandboxApprovalRequest,
  sandboxOperationFromTitle,
  type SystemNotificationCenter,
} from "./system-notifications";
import {
  VIDEO_POSTER_BASE64_BUDGET,
  VIDEO_REF_ATTR,
  MEDIA_REF_ATTR,
  mediaKindForMime,
  mediaMimeForPath,
  mediaRefEnvelope,
  type MediaRef,
  splitVideoRefs,
  thumbNameFor,
  lqipNameFor,
  derivedAttachmentBase,
  videoMimeForPath,
  videoRefEnvelope,
} from "./remote/video-refs";
import { snapshotImagePayload } from "./remote/image-thumbs";
import { remoteImageMetadataBlock } from "./remote/image-block";
import { ImageIngestQueue } from "./remote/image-ingest";
import { redactRemotePaths } from "./remote/path-redact";
import { fillVideoPosters } from "./remote/video-poster";
import { uploadAttachmentChunk } from "./remote/attachment-relay-upload";
import { storeObject } from "./chat-attachment-store";
import { aliasFor, ATTACHMENT_FETCH_CHUNK_BYTES, SHA256_RE, adoptChatVideo, agentImageFor, findVideoPoster, hasObject, isContentKey, isVideoFile, materializeIntoWorkspace, objectMeta, readAttachmentSlice, reserveVideoName, resolveChatAttachment, setAlias, stageChatVideoBytes, storeThumbnail, storeVideoPoster } from "./chat-attachment-store";
import {
  LAN_RELAY_BIND_HOST,
  LAN_RELAY_PORT,
  LAN_RELAY_TLS_PORT,
  LOCAL_RELAY_HOST,
  lanAddresses,
  resolveLanRelayEntry,
  startLocalRelay,
  tailnetAddress,
  type LanRelayStatus,
} from "./lan-mode";
import { ensureLocalRelayCert } from "./local-relay-cert";
import { createAttachmentServer } from "./remote/attachment-server";
import { AttachmentTokenStore } from "./remote/attachment-tokens";
import type { Server } from "node:http";import {
  RemoteProtocolError,
  type RemoteFileArtifact,
  type RemoteFileInput,
  type RemoteImageInput,
  type RemoteMediaInput,
  type RemoteMessage,
  type RemoteModelOption,
  type RemotePermission,
  type RemoteProject,
  type RemoteSkill,
  type RemoteTaskModeOption,
  type RemoteThreadEventPayload,
  type RemoteContextUsage,
  type RemoteThreadSnapshot,
  type RemoteVideoInput,
  type RemoteAttachmentChunk,
  type RemoteThreadState,
} from "./remote/protocol";
import { buildConfigPatch, planModeApplication, resolveModeById, type ConfigChangeOrigin, type ThreadConfigPatch } from "./thread-config";
import {
  isThinkingLevelAllowed,
  normalizeThinkingLevels,
  planThinkingAfterModelSwitch,
  thinkingLevelsFromMap,
} from "../shared/thinking-levels";
import { normalizeTaskModes, taskModeName, taskModeSummary } from "../shared/task-mode-catalog";
import { stripImageDimensionNotes } from "../shared/image-notes";
import { builtinServer, type BuiltinServer } from "../shared/builtin-server";
import { relayCaPem, resolveRelayCaPath } from "./relay-tls";
import {
  AGREEMENT_FILE,
  PERSONA_FILE,
  WORKSPACE_FILE,
  ZHIYA_FILES,
  ZHIYA_PROMPT_BUDGET,
  ensureZhiyaFiles,
  readZhiyaFile,
  resetZhiyaMasterCache,
  saveZhiyaFile,
  setZhiyaMasterDir,
  syncZhiyaFromMaster,
  zhiyaDir,
  zhiyaLocalPath,
  zhiyaMasterDir,
  zhiyaMasterPath,
  type ZhiyaFileName,
} from "./zhiya";
import { knowledgeRoot } from "./knowledge-dir";
import { appendPromptFingerprint, buildAppendSystemPrompt } from "./append-prompt";



/**
 * Wires the renderer's window.pi.* calls to main-process services and to the
 * per-thread pi RPC bridges. Agent events and extension-UI requests are pushed
 * back to the renderer as `pi:event` / `pi:extui` / `pi:exit` / `pi:error`.
 *
 * The bridge registry stores the *handle* (not just the bridge) so that when a
 * session file path changes (new session / fork) we can re-key the map AND the
 * closure id used for event routing in one step.
 */

interface BridgeHandle {
  bridge: PiBridge;
  getId: () => string;
  setId: (n: string) => void;
  permission: PermissionLevel;
  gateModeFile: string;
  /** 最近一次真正有活动的时间（spawn / 用户输入 / agent 事件 / 工具执行）。空闲回收用它判定。 */
  lastActivityAt: number;
  /** 回合是否正在跑（agent_start → true，agent_settled → false）。 */
  busy: boolean;
  /** 待响应的扩展 UI 对话桁数：有对话桁时不回收（否则用户回来点不到）。 */
  pendingExtUi: number;
}

const bridges = new Map<string, BridgeHandle>();
let systemNotifications: SystemNotificationCenter | null = null;
let activeRemoteHost: RemoteHost | null = null;
/**
 * 通道 id → 上行实例（S2：由通道列表驱动）。
 * 手动模式只启一条（选中那条）；自动模式每条启用的通道各一条。
 */
const channelUplinks = new Map<string, RelayUplink>();
/** 聚合器：`RemoteHost` 只认一个 `RelayOutbound`，由它统一路由到多条上行。 */
let relayFanout: RelayFanout | null = null;

/** 记忆池 inbox 监听的停止函数（退出/重生时释放）。 */
let stopMemoryInbox: (() => void) | null = null;

// "扩展自动选模" (Settings → Conversation): keeps pi-web-access's web-search.json in
// sync with each conversation's current model and auto-answers extension
// model-picker dialogs. Lazy so it never depends on config-dir init order.
let webSearchFlowInstance: WebSearchFlow | null = null;
function webSearchFlow(): WebSearchFlow {
  if (!webSearchFlowInstance) webSearchFlowInstance = createWebSearchFlow(getConfigDir());
  return webSearchFlowInstance;
}

/** Re-read the thread's live model and push it into web-search.json (no-op
 * when the feature is switched off). Fire-and-forget: never blocks a turn. */
function refreshWebSearchFlow(bridge: PiBridge): void {
  if (getConfig().extAutoPickModel === false) return;
  void bridge
    .getState()
    .then((s: any) => webSearchFlow().sync(s?.model ?? null))
    .catch(() => {});
}

// Opening a folder makes it available for the current workspace session, but
// it must not silently become a persisted pinned project. Keep empty folders
// visible until they have a session on disk; explicit pinning still goes
// through app:setProjectPinned and remains persisted in the config.
const openedProjects = new Map<string, ProjectSummary>();
let openedProjectOrder: string[] = [];

const IMG_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
};
const TEXT_ATTACH_EXTS = new Set([
  ".txt", ".md", ".markdown", ".json", ".jsonc", ".yaml", ".yml", ".toml", ".xml",
  ".csv", ".tsv", ".log", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".css",
  ".scss", ".html", ".htm", ".py", ".go", ".rs", ".java", ".sh", ".bash", ".sql",
  ".env", ".ini", ".cfg", ".conf", ".vue", ".svelte",
]);

interface Attachment {
  abs: string;
  name: string;
  /** Conversation quote (right-click → 引用): inlined as a <quote> block that
   * points back at the passage's location in this session. */
  quote?: QuoteMeta;
  /** 视频附件的首帧封面（渲染层抽好传下来）——落盘后当气泡封面，见 video-refs.ts。 */
  poster?: { data: string; mimeType?: string };
}

const CLIPBOARD_FILE_MAX_BYTES = 50_000_000;
const CLIPBOARD_FILE_DIR = "mpi-clipboard";

/**
 * 把对象库里的副本（`<userData>/chat-attachments/objects/<前两位>/<hash>.<ext>`）
 * 以便于识别的原名临时链接到一个展示目录，返回要 showItemInFolder 的路径。
 *
 * 为什么需要：内容寻址后落盘名是 64 位哈希，资源管理器里只看得到一串乱码，
 * 也无法直接双击用对应用打开。建硬链接（同盘、瞬时、不占额外空间），不复制。
 * 任何一步失败都退回原件——右键只为了看一眼，不该因此报错。
 */
function revealUnderReadableName(absPath: string, label: string): string {
  try {
    if (!label || !existsSync(absPath)) return absPath;
    const dir = join(getConfigDir(), "attachment-reveal");
    mkdirSync(dir, { recursive: true });
    const ext = extname(absPath);
    const safe = basename(label).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 80) || "attachment";
    const withExt = ext && !safe.toLowerCase().endsWith(ext.toLowerCase()) ? `${safe}${ext}` : safe;
    const target = join(dir, withExt);
    // 每次先删旧的：同名不同内容的附件不能让人看到上一份。
    try {
      if (existsSync(target)) unlinkSync(target);
    } catch {
      /* 被占用（正在预览）→ 直接用带序号的名字 */
    }
    try {
      linkSync(absPath, target); // 硬链接：同盘、瞬时、不占额外空间
    } catch {
      copyFileSync(absPath, target); // 跨盘或文件系统不支持 → 退回复制
    }
    return target;
  } catch {
    return absPath;
  }
}
const CLIPBOARD_MIME_EXT: Record<string, string> = {
  "text/plain": ".txt",
  "text/csv": ".csv",
  "application/json": ".json",
  "application/pdf": ".pdf",
  "application/zip": ".zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
};

function stageClipboardFile(args: { name?: string; mimeType?: string; data?: string }): { abs: string; name: string; size: number } {
  const encoded = typeof args?.data === "string" ? args.data : "";
  if (!encoded) throw new Error("Clipboard file is empty");
  if (encoded.length > Math.ceil(CLIPBOARD_FILE_MAX_BYTES * 4 / 3) + 16) {
    throw new Error("Clipboard file is too large (maximum 50 MB)");
  }

  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length) throw new Error("Clipboard file is empty");
  if (bytes.length > CLIPBOARD_FILE_MAX_BYTES) throw new Error("Clipboard file is too large (maximum 50 MB)");

  const rawName = basename(String(args?.name || "pasted-file"))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\.+$/g, "")
    .trim();
  let name = (rawName || "pasted-file").slice(0, 180);
  if (!extname(name)) name += CLIPBOARD_MIME_EXT[String(args?.mimeType || "").toLowerCase()] || ".bin";

  const directory = join(app.getPath("temp"), CLIPBOARD_FILE_DIR);
  mkdirSync(directory, { recursive: true });
  const abs = join(directory, `${randomUUID()}-${name}`);
  writeFileSync(abs, bytes, { flag: "wx" });
  return { abs, name, size: bytes.length };
}

function sameSessionFile(left: string, right: string): boolean {
  if (!left || !right) return false;
  try {
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return left === right;
  }
}

/** Only the session store may be permanently modified from the delete action. */
function assertDeletableSessionFile(file: string): string {
  const requested = file.trim();
  if (!requested || !isAbsolute(requested) || extname(requested).toLowerCase() !== ".jsonl") {
    throw new Error("A session JSONL path is required");
  }

  let storeRoot: string;
  let target: string;
  try {
    storeRoot = realpathSync(resolve(getSessionsDir()));
    target = resolve(requested);
  } catch {
    throw new Error("Thread session file not found");
  }

  const assertInsideStore = (candidate: string) => {
    const rel = relative(storeRoot, candidate);
    if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
      throw new Error("Thread session path is outside the session store");
    }
  };

  assertInsideStore(target);
  if (!existsSync(target) || !statSync(target).isFile()) throw new Error("Thread session file not found");

  // Resolve symlinks before deleting so a link inside the session store cannot
  // redirect the destructive operation elsewhere.
  const realTarget = realpathSync(target);
  assertInsideStore(realTarget);
  if (extname(realTarget).toLowerCase() !== ".jsonl") throw new Error("Only JSONL session files can be deleted");
  return realTarget;
}

async function unlinkSessionWithRetry(file: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await unlink(file);
      return;
    } catch (error: any) {
      if (error?.code === "ENOENT") return;
      lastError = error;
      if (!["EPERM", "EBUSY", "EACCES"].includes(error?.code) || attempt === 4) throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Could not delete thread session file");
}

/**
 * 工具参数 → 单行摘要（手机端折叠行用）。
 *
 * 场景：手机端此前只收到 {name, running, result}，折叠行永远只显示「✓ bash」，
 * 用户完全看不出这个工具干了什么。优先取最有信息量的字段（命令/路径/模式…），
 * 否则退化为 JSON，一律压成一行并截断。
 */
function toolArgsSummary(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const record = args as Record<string, unknown>;
  const preferred = ["command", "path", "file_path", "filePath", "pattern", "query", "url", "name"];
  for (const key of preferred) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      const text = value.trim().replace(/\s+/g, " ");
      return text.length > 200 ? `${text.slice(0, 197)}…` : text;
    }
  }
  try {
    const text = JSON.stringify(args);
    return text.length > 200 ? `${text.slice(0, 197)}…` : text;
  } catch {
    return undefined;
  }
}

/** Escape attribute values for the <file> envelope (session titles may contain quotes). */
const attr = (s: string) => s.replace(/"/g, "&quot;");

/** 取路径末段（附件没有 name 时兜底当展示名；不引 basename 以免与本地变量混淆）。 */
const basenameSafe = (file: string): string => String(file || "").split(/[\\/]/).filter(Boolean).pop() || "附件";

// 视频附件的引用格式、上限与预算都在 remote/video-refs.ts（写入与解析必须同源）。

/** @ 小帮手前缀："@<name> 问题"（name = 1–32 位 a-z/0-9/_/-，字母开头；仅消息开头生效）。 */
const HELPER_PROMPT_RE = /^@([a-z][a-z0-9_-]{0,31})[ \t]+\n?([\s\S]+)$/i;

/** 匹配 @ 前缀且该 helper 被某个已启用应用声明 → 返回 {name, question}；否则 null（落回 pi）。 */
function matchHelperPrompt(text: string): { name: string; question: string } | null {
  const m = HELPER_PROMPT_RE.exec(String(text || "").trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  const question = m[2].trim();
  if (!question) return null;
  for (const app of listApps()) {
    if (!app.enabled || !app.helpers) continue;
    if (app.helpers.some((h) => h.name === name)) return { name, question };
  }
  return null;
}

function processAttachments(attachments: Attachment[] | undefined, text: string): { text: string; images: unknown[] } {
  const images: unknown[] = [];
  let extra = "";
  if (attachments && attachments.length) {
    for (const a of attachments) {
      if (a.quote && String(a.quote.text || "").trim()) {
        // Conversation quote: inline the selected text together with its
        // location in this session (entry id + transcript path).
        extra += `\n\n${buildQuoteEnvelope(a.quote)}`;
        continue;
      }
      const ext = extname(a.name || a.abs).toLowerCase();
      try {
        if (ext in IMG_MIME) {
          const buf = readFileSync(a.abs);
          images.push({ type: "image", data: buf.toString("base64"), mimeType: IMG_MIME[ext] });
          continue;
        }
        if (ext === ".jsonl") {
          // Session transcript reference (dragged from the sidebar): never
          // inline — let the agent read it selectively with its file tools.
          extra += `\n\n<file name="${attr(a.name)}" path="${attr(a.abs)}" note="conversation transcript; read selectively with file tools" />`;
          continue;
        }
        // 视频：**复制**进持久附件区，并用 attach="video" 信封——这样桌面端与手机端都能
        // 在对话框里直接播（见 chat-attachment-store.ts / remote/video-refs.ts）。
        // 首帧封面（a.poster，渲染层抽的）一并落盘：快照只下发它，不下发视频字节。
        if (isVideoFile(a.name || a.abs)) {
          const adopted = adoptChatVideo(a.abs, a.poster);
          if (adopted) {
            // 内容寻址（P1）：adopted.name 就是内容的 SHA-256 → 引用里带 key 与可读名。
            extra += videoRefEnvelope(adopted.name, adopted.abs, adopted.posterName ?? undefined, {
              ...(isContentKey(adopted.name) ? { key: `sha256:${adopted.name}` } : {}),
              ...(a.name ? { label: a.name } : {}),
            });
            continue;
          }
          // 复制失败（太大/读不到）→ 退回普通引用，至少 agent 还能读到原文件
        }
        // 纯文本小文件：内联全文（给 agent 读），**不出卡片**——用户 2026-11-04 的决定。
        if (TEXT_ATTACH_EXTS.has(ext) || ext === "") {
          const st = statSync(a.abs);
          if (shouldInlineDesktopText(st.size, true)) {
            const content = readFileSync(a.abs, "utf8");
            extra += `\n\n<file name="${attr(a.name)}" path="${attr(a.abs)}">\n${content}\n</file>`;
            continue;
          }
        }
        // 其余（二进制 / 大文本）：**先入内容寻址对象库，再发媒体引用**。
        // 2026-11-04 修：以前这里发的是一条不带 `attach=` 的裸 `<file path=…/>`，快照不为它
        // 生成块 —— 手机端只看到一行被脱敏成 `[path]` 的 XML，拿不到本体（用户原话「根本没法
        // 用」）。现在与 agent 的 mpi_attach_file 走同一条路：三端都有卡片，字节受 GC 保护。
        const meta = {
          abs: a.abs,
          label: a.name || basenameSafe(a.abs),
          size: statSync(a.abs).size,
          mime: guessMimeType(a.abs, a.name),
        };
        const plan = planDesktopFile(meta, {
          inline: false,
          store: (args) => storeObject({ sourcePath: args.sourcePath, label: args.label, mime: args.mime }),
          mediaKind: mediaKindForMime(meta.mime, meta.label),
        });
        if (plan.kind === "ref") {
          extra += desktopFileRefEnvelope({
            name: plan.name,
            abs: plan.abs,
            size: plan.size,
            label: meta.label,
            mediaKind: plan.mediaKind,
          });
        } else {
          // 入库失败：退回旧行为（裸引用），至少 agent 还能按路径读。
          extra += desktopFilePlainEnvelope(meta, plan.kind === "plain" ? plan.reason : "attached");
        }
      } catch (e: any) {
        extra += `\n\n<file name="${attr(a.name)}" path="${attr(a.abs)}" error="${attr(e?.message || "read failed")}" />`;
      }
    }
  }
  return { text: text + extra, images };
}

function agentContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: any) => (block?.type === "text" ? String(block.text || "") : ""))
    .filter(Boolean)
    .join("\n");
}

function finalAssistantReply(message: any): { text: string } | null {
  if (!message || message.role !== "assistant") return null;
  const stopReason = typeof message.stopReason === "string" ? message.stopReason : "";
  if (stopReason === "error" || stopReason === "aborted") return null;
  if (Array.isArray(message.content) && message.content.some((block: any) => block?.type === "toolCall")) return null;
  return { text: agentContentText(message.content) };
}

function createHandle(
  cwd: string,
  sessionFile: string | undefined,
  name: string | undefined,
  permission: PermissionLevel,
  send: (ch: string, p: unknown) => void,
): BridgeHandle {
  let id = sessionFile || `boot:${randomUUID()}`;
  // Channel session bridge gating — see the extensions list below.
  const isChannelSession = isChannelOwnedSession(sessionFile);
  const gateModeFile = createGateModeFile(getConfigDir(), permission);
  // Resolve which shell backs the bash tool BEFORE spawning, and make pi's own
  // settings agree with it (shell-bootstrap writes shellPath when the shell was
  // found outside pi's search path). The same value feeds the model's
  // environment block via MPI_SHELL_INFO, so prompt and runtime cannot drift.
  const shell = prepareShellForSpawn(join(getAgentDir(), "settings.json"), cwd);
  let turnStarted = false;
  let promptForNotification = name || "";
  let completedReply: { text: string } | null = null;
  const handle: BridgeHandle = {
    bridge: null as unknown as PiBridge,
    getId: () => id,
    setId: (n: string) => {
      if (n && n !== id) {
        bridges.delete(id);
        autopilot.migrateThread(id, n); // keep auto-mode state across boot:uuid → session file
        const cfg = getConfig();
        if (cfg.autoModelThreads?.[id]) {
          const next = { ...cfg.autoModelThreads };
          delete next[id];
          next[n] = true; // persist the flag under the real session file
          updateConfig({ autoModelThreads: next });
        }
        id = n;
        bridges.set(n, handle);
      }
    },
    permission,
    gateModeFile,
    lastActivityAt: Date.now(),
    busy: false,
    pendingExtUi: 0,
  };
  handle.bridge = new PiBridge({
    cwd,
    piCliPath: getConfig().piCliPath,
    sessionFile,
    name,
    // The gate extension is always loaded; its sandbox/full behaviour is decided
    // at runtime by the per-thread mode file, so permission can change live.
    // The todo bridge gives the agent mpi_todo_add / mpi_todo_list (待办任务 panel).
    // The channel session bridge (mpi_channel_* tools) loads only for threads
    // currently owned by a chat channel — desktop/automation sessions never
    // carry it, so they don't pay its ~300 tokens per request. A thread that
    // becomes channel-owned later picks the tools up on its next spawn; until
    // then fast-path commands (/new /list /use + short phrases) still work in
    // the main process.
    extensions: [
      ensureGateExtension(getConfigDir()),
      ensureTodoExtension(getConfigDir()),
      // 定时任务起草 bridge: mpi_schedule_task 只往 inbox 丢草稿，主进程消费后落成
      // **未启用** 的任务；用户必须在面板里点开开关。仅交互会话加载——
      // 无人值守的定时任务不该给自己排活。
      ensureScheduleExtension(getConfigDir()),
      // 附件下行 bridge: mpi_attach_file hands a real file to the conversation (the
      // desktop shows a card, paired phones/PWA can download it). Loaded for every
      // thread — an agent that cannot offer "I'll send it to you" is the whole point.
      ensureAttachFileExtension(getConfigDir()),
      // 自更新 bridge: mpi_update_app 让 agent（含手机端发来的请求）触发「更新这台设备」。
      ensureUpdateExtension(getConfigDir()),
      // 图片引用 bridge：历史图片只在首次发送，之后换成引用（服务端按内容 hash 缓存）；
      // 一条作图会话每轮上行 39 MB，换成引用后只剩几十 KB。服务端没有 /vision/refs 时自动退化为无操作。
      ensureImageRefExtension(getConfigDir()),
      // Shell-environment bridge: tells the model which shell its commands run
      // in (paired with the --exclude-tools powershell passed to this spawn).
      ensureShellEnvExtension(getConfigDir()),
      // 后台 shell 任务 bridge: 长任务（下载 / 构建 / watch）丢后台，面板可看进度与单独停止。
      // 扩展只发起请求，进程由主进程托管，跨会话存活。
      ensureBackgroundExtension(getConfigDir()),
      // 子 agent bridge: 把任务分派给独立 pi 进程（隔离上下文，只回传结论）。
      // 子进程会继承本会话的权限档；嵌套由 MPI_SUBAGENT_DEPTH 禁止。
      ensureSubagentExtension(getConfigDir()),
      // edit 失败恢复指引 bridge: edit 因「找不到 oldText」失败时，在错误信息里附上
      // 文件中最接近的一段（带行号与逐行对照）。内置 edit 的匹配行为不动——
      // pi 上游 issue #8654 至今未修（机器人自动关闭），而模型凭记忆写 oldText 是实测首要成因。
      ensureEditRecoveryExtension(getConfigDir()),
      // 压缩后上下文事实 bridge: 压缩完成时把真实窗口/压缩前占用告诉模型。
      // pi 压缩后 contextUsage 返回 null，模型会在信息真空里自编「180k 预算」「不足 5%」——
      // 两个会话实测（2026-11-10），注入的是 pi 自己算好的 tokensBefore 与模型定义的窗口。
      ensureContextFactExtension(getConfigDir()),
      // 注入监测 bridge: 在最终出口（before_provider_request）检查外来注入标签，
      // 命中即把完整请求体落盘到 <userData>/injection-watch/。
      // 起因：模型自称「系统说 exceeded 180k」、另一台设备收到 <system_context>…168000… 这类注入，
      // 而 pi / MPI / strata 三方都查不到字面量。与其继续猜，不如在出口留证据。
      ensureInjectionWatchExtension(getConfigDir()),
      // 凭据注入 bridge：把「有哪些凭据可用、如何引用、禁止打印」写进系统提示。
      // 值本身由 pi-bridge 注入进程环境（只含 silent 级，见 CREDENTIALS-VAULT.md §4.2）。
      ensureCredentialsExtension(getConfigDir()),
      // Mode-switch bridge: mpi_request_mode_switch lets the agent ask to leave
      // an enforced read-only task mode (research/review) with one approval card.
      // Interactive threads only — automation spawns its own list without it, so
      // unattended runs never block on a dialog nobody can click.
      ensureChoiceExtension(getConfigDir()),
      // choices 格式自动重试 bridge：一轮结束后检查 choices 围栏，写坏了就注入一条
      // display:false 的修正指令并触发一轮重试（用户不可见）。弱模型实测 8/9 救回。
      ensureChoiceRetryExtension(getConfigDir()),
      // Smart-compaction bridge: takes over HOW pi summarizes context when it
      // compacts (CJK-aware estimation, chunked small-model summarization,
      // verbatim user-message carry-over). Falls back to pi's built-in
      // summarizer on any failure — never blocks compaction.
      ensureSmartCompactExtension(getConfigDir()),
      // 任务模式 behaviour bridge: appends the active mode's instructions/spec
      // doc to the system prompt every turn (live switching, no restart).
      ensureTaskModeExtension(getConfigDir()),
      // 记忆池捕获 bridge: 会话收尾/压缩前抽取候选进 inbox，并给 agent memory_note 工具。
      // 只捕获不落池——落池由主进程做（见 memory-inbox.ts）。
      ensureMemoryExtension(getConfigDir()),
      ...(isChannelSession ? [ensureChannelExtension(getConfigDir())] : []),
      // App-shipped pi extensions (manifest v2 `pi.extensions`): enabled apps
      // only, pointed straight at their installed dir (see app-store.ts).
      ...getAppExtensionPaths(),
    ],
    // Live paths so a customized todo data location (Settings → 数据管理) is
    // honored from the next spawned bridge on.
    todoPaths: { file: todosFilePath(), inboxDir: ensureInboxDir() },
    scheduleInboxDir: ensureScheduleInboxDir(getConfigDir()),
    schedulePermission: permission === "full" ? "full" : "sandbox",
    attachFilePaths: { ...ensureAttachFileDirs(getConfigDir()), configFile: join(getConfigDir(), "config.json") },
    updatePaths: ensureUpdateDirs(getConfigDir()),
    memoryInboxDir: ensureMemoryCandidateInbox(getConfigDir()),
    memoryProject: cwd.split(/[\\/]/).filter(Boolean).pop(),
    // 秘密执行中介（P2）：扩展只拿到目录，值永不出主进程。
    secretBroker: { ...ensureSecretBrokerDirs(getConfigDir()), threadId: id },
    // 凭据注入（P1b/P1c）：只含 silent 级且作用域匹配当前项目根；值只进子进程 env。
    // 不可用的凭据只把「名字 + 原因」交给扩展，让模型能说清为什么用不了。
    ...(() => {
      const sec = secretEnvForScope(cwd);
      auditCredentialInjection({
        threadId: id,
        root: cwd,
        injected: sec.meta.map((m) => m.name),
        blocked: sec.blocked,
      });
      const hasInjected = Object.keys(sec.env).length > 0;
      if (!hasInjected && sec.blocked.length === 0) return {};
      return {
        ...(hasInjected ? { secretEnv: sec.env, secretMeta: sec.meta } : {}),
        ...(sec.blocked.length > 0 ? { secretBlocked: sec.blocked } : {}),
      };
    })(),
    memoryPoolDir: memoryPoolDir(),
    memoryEndpointFile: memoryEndpointPath(getConfigDir()),
    choiceConfigFile: join(getConfigDir(), "config.json"),
    smartCompactConfigFile: join(getConfigDir(), "config.json"),
    taskModeStateDir: join(getConfigDir(), "taskmodes"),
    // 注入监测的抓包落盘目录（扩展侧唯一可信来源；不再回退到 cwd）。
    userDataDir: getConfigDir(),
    channelInboxDir: isChannelSession ? ensureChannelCommandInbox() : undefined,
    // 子 agent 工具开关：关闭时扩展不注册工具，零上下文成本（见 config.ts 的注释）。
    subagentEnabled: getConfig().subagentEnabled === true,
    // Keep pi's runtime in sync with the Plugins inventory, including the
    // singular `.pi/agent/skill` compatibility path and other local roots.
    skills: getAdditionalSkillPaths(cwd),
    // System-prompt injection (Zhiya persona/assets + 问答方式 instruction);
    // read at spawn time so changes apply from new sessions on.
    appendSystemPrompt: buildAppendSystemPrompt(),
    shellInfo: shell.info,
    toolFlags: shell.toolFlags,
    gateModeFile,
    onEvent: (e) => {
      const event: any = e;
      // 空闲回收信号：任何事件都算「有活动」；agent_start/settled 维护忙碌标记。
      handle.lastActivityAt = Date.now();
      if (event?.type === "agent_start") handle.busy = true;
      else if (event?.type === "agent_settled") handle.busy = false;
      // 扩展注入的隐藏消息（display:false，如 choices 格式修正指令）只给模型看：
      // 不转发给渲染层/手机端，否则用户会看到一条本该隐藏的指令。
      if (
        (event?.type === "message_start" || event?.type === "message_end") &&
        event.message?.role === "custom" &&
        event.message.display === false
      ) {
        // 自动重试轮（choices 格式修正）不算用户回合：否则宿主会在重试结束时
        // 再发一条系统通知，内容是面板的原始 JSON。这里把「本回合」标记清掉，
        // 重试轮 settled 时 shouldNotify=false；上一轮的通知早已发过，不受影响。
        if (event.message.customType === "mpi-choice-retry") {
          turnStarted = false;
          completedReply = null;
          promptForNotification = "";
          // 只发一个语义事件：渲染层据此把「未渲染成面板」的降级提示收起来
          // （重试成功后会出面板，留着提示会让用户以为还没修好）。
          if (event.type === "message_start") send("pi:event", { threadId: id, event: { type: "choice_retry_start" } });
        }
        return;
      }
      if (event?.type === "agent_start") {
        turnStarted = true;
        completedReply = null;
        // pi-web-access re-reads web-search.json on every search, so syncing at
        // turn start covers initial model, manual switches and auto failover.
        refreshWebSearchFlow(handle.bridge);
      }
      if (event?.type === "message_start" && event.message?.role === "user") {
        turnStarted = true;
        promptForNotification = agentContentText(event.message.content).trim();
      }
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        // Intermediate assistant messages contain tool calls. Only retain the
        // final user-facing assistant message for the native completion card.
        completedReply = finalAssistantReply(event.message);
      }

      // P1-12: passive latency/health signals — no-op for non-auto threads.
      autopilot.onAgentEvent(id, event);

      // 后台任务启动请求：扩展（pi 子进程）用 appendEntry 发出，主进程据此 spawn。
      // 不转发给渲染层——它是会话条目，不是给用户看的事件。
      if (event?.type === "entry_appended" && event.entry?.customType === "mpi_bg_start") {
        const req = event.entry.data || {};
        if (typeof req.command === "string" && req.command.trim()) {
          beginBackground({
            ...(typeof req.id === "string" && req.id ? { id: req.id } : {}),
            threadId: id,
            cwd: handle.bridge.cwd,
            sessionLabel: name || "会话",
            command: req.command,
            ...(typeof req.description === "string" ? { description: req.description } : {}),
            ...(Number.isFinite(req.expectedSeconds) ? { expectedSeconds: req.expectedSeconds as number } : {}),
            ...(Number.isFinite(req.timeoutSeconds) ? { timeoutSeconds: req.timeoutSeconds as number } : {}),
          });
        }
        return;
      }

      // 子 agent 派发请求：同样走 appendEntry，主进程 spawn 独立 pi 进程。
      // 权限门继承靠传 --extension + 继承 MPI_GATE_MODE_FILE（已实测）。
      if (event?.type === "entry_appended" && event.entry?.customType === "mpi_task_dispatch") {
        const req = event.entry.data || {};
        if (typeof req.task === "string" && req.task.trim()) {
          const subId = typeof req.id === "string" && req.id ? req.id : `sa-${randomUUID().slice(0, 8)}`;
          void runSubagent({
            threadId: id,
            toolCallId: typeof req.toolCallId === "string" ? req.toolCallId : "",
            agent: typeof req.agent === "string" ? req.agent : undefined,
            task: req.task,
            cwd: handle.bridge.cwd,
            gateExtension: ensureGateExtension(getConfigDir()),
            gateModeFile: handle.gateModeFile,
            ...(typeof req.model === "string" ? { model: req.model } : {}),
            ...(Array.isArray(req.tools) && req.tools.length ? { tools: req.tools.map(String) } : {}),
            maxConcurrent: getConfig().subagentMaxConcurrent,
            onUpdate: (info) => send("pi:subagent", { threadId: id, info }),
          })
            .then((info) => {
              // 结果回到发起会话：让它接力（子 agent 的结论对模型才有意义）。
              send("pi:subagent", { threadId: id, info });
              const h = bridges.get(id);
              if (!h) return;
              const body =
                info.status === "completed"
                  ? `[子 agent ${subId} 已完成，用了 ${info.turns} 轮 / ${info.tokens} tokens]\n\n${info.result || "（无输出）"}`
                  : info.status === "aborted"
                    ? `[子 agent ${subId} 被中止]`
                    : `[子 agent ${subId} 失败：${info.error || "未知原因"}]`;
              void h.bridge.deliverMessage(body).catch((e) =>
                console.error("[subagent] 结果回传失败:", e),
              );
            })
            .catch((e) => console.error("[subagent] 运行异常:", e));
        }
        return;
      }

      // Trusted-tools picker data source: observe every tool execution (the
      // Settings list is built from names actually used in this profile).
      if (event?.type === "tool_execution_start" && typeof event.toolName === "string") {
        recordToolCall(event.toolName);
      }

      send("pi:event", { threadId: id, event });

      // 上下文用量同步：压缩结束时先记下 pi 的估算值（此后 tokens 会短暂为 null），
      // 再在两个"用量发生变化"的时机把最新用量推给手机。
      if (event?.type === "compaction_end") {
        const estimated = (event as any)?.result?.estimatedTokensAfter;
        if (typeof estimated === "number" && Number.isFinite(estimated)) compactionEstimates.set(id, Math.trunc(estimated));
        publishThreadContextUsageHook?.(id);
        // CJK 修正：pi 的 chars/4 估算对中文低估约 3–4 倍。从会话条目重算真实值，
        // 与 pi 值不同时补发 context_estimate（桌面圆环）并刷新手机端 map。
        if ((event as any)?.result) {
          // refresh:true：刚发生新压缩，旧缓存必然陈旧。
          void cachedPostCompactionEstimate(handle.bridge, id, { refresh: true })
            .then((est) => {
              const corrected = est ? Math.trunc(est.tokens) : null;
              if (corrected === null || corrected === estimated) return;
              compactionEstimates.set(id, corrected);
              send("pi:event", { threadId: id, event: { type: "context_estimate", estimatedTokensAfter: corrected } });
              publishThreadContextUsageHook?.(id);
            })
            .catch(() => {});
        }
      }
      if (event?.type === "agent_settled") {
        publishThreadContextUsageHook?.(id);
        const shouldNotify = turnStarted;
        const reply = completedReply;
        const prompt = promptForNotification;
        turnStarted = false;
        completedReply = null;
        if (shouldNotify && reply) {
          systemNotifications?.notifyTaskComplete(id, {
            language: getConfig().language === "zh" ? "zh" : "en",
            prompt,
            reply: reply.text,
          });
        }
      }
    },
    onExtUi: (r) => {
      handle.pendingExtUi++;
      // "扩展自动选模": a dialog whose options are all provider/model strings is
      // answered with this thread's current model instead of popping up. No
      // match (or feature off) falls through to the normal UI path below.
      if (getConfig().extAutoPickModel !== false && isLikelyModelSelect(r)) {
        void autoAnswerModelSelect(handle.bridge, r as any)
          .then((answered) => {
            if (!answered) send("pi:extui", { threadId: id, request: r });
          })
          .catch(() => send("pi:extui", { threadId: id, request: r }));
        return;
      }
      send("pi:extui", { threadId: id, request: r });
      const lang = getConfig().language === "zh" ? "zh" : "en";
      // The handle id is the session file path once promoted (boot:<uuid>
      // before that); the registry is keyed by the session-file UUID.
      const regKey = id.endsWith(".jsonl") ? threadUuidFromSessionFile(id) : null;
      const entry = regKey ? getChannelThread(regKey) : undefined;
      if (isModeSwitchTitle((r as any)?.title)) {
        // Agent asked to leave an enforced read-only mode and execute its plan.
        // Remember the target; the response interceptor applies it on approval.
        const to = parseModeSwitchTarget((r as any)?.title);
        if (to) pendingModeSwitch.set(String((r as any).id), { threadId: id, to });
        systemNotifications?.notifySandboxApproval(
          id,
          lang,
          lang === "zh" ? "agent 请求切换权限（见 MPI 确认卡片）" : "Agent requested a permission switch (see the MPI card)",
        );
        // Channel-owned threads can't wait for a desktop click — same
        // notify + auto-cancel treatment as sandbox approvals.
        if (entry) {
          void Promise.resolve(
            entry.notifyApproval(
              lang === "zh"
                ? `⚠️ agent 请求切换本会话权限，请在 MPI 中 ${APPROVAL_GRACE_MS / 1000} 秒内确认；无响应将自动拒绝。`
                : `⚠️ The agent requested a permission switch for this thread. Confirm in MPI within ${APPROVAL_GRACE_MS / 1000}s or it will be auto-denied.`,
            ),
          ).catch((err) => console.error("[messaging] mode-switch notify failed:", err));
          setTimeout(() => {
            try {
              handle.bridge.respondExtUi((r as any).id, { cancelled: true });
              send("pi:extuiResolved", { threadId: id, id: String((r as any).id ?? ""), source: "auto" });
            } catch (err) {
              console.error("[messaging] mode-switch auto-cancel failed:", err);
            }
          }, APPROVAL_GRACE_MS);
        }
      } else if (isSandboxApprovalRequest(r)) {
        systemNotifications?.notifySandboxApproval(
          id,
          lang,
          sandboxOperationFromTitle((r as any)?.title, lang),
        );
        // Remember extension-tool approvals so a “始终允许该工具” click can be
        // persisted cross-session. Shell/write/edit are never persistable.
        const op = sandboxOperationFromTitle((r as any)?.title, lang);
        if (op && op !== "Shell" && op !== "write" && op !== "edit") {
          pendingTrustTool.set(String((r as any).id), op);
        }
        // Channel-owned threads (Feishu/WeChat) can't wait for a desktop click:
        // tell the user through the channel and auto-deny after the grace
        // period. A late response is harmless — pi ignores responses for ids
        // that are no longer pending, and an exited bridge drops it.
        if (entry) {
          const op = sandboxOperationFromTitle((r as any)?.title, lang);
          void Promise.resolve(
            entry.notifyApproval(
              lang === "zh"
                ? `⚠️ 有操作需要授权：${op}。请在 MPI 中 ${APPROVAL_GRACE_MS / 1000} 秒内批准；无响应将自动拒绝，任务会继续。`
                : `⚠️ Operation needs approval: ${op}. Approve it in MPI within ${APPROVAL_GRACE_MS / 1000}s or it will be auto-denied and the task continues.`,
            ),
          ).catch((err) => console.error("[messaging] approval notify failed:", err));
          setTimeout(() => {
            try {
              handle.bridge.respondExtUi((r as any).id, { cancelled: true });
              send("pi:extuiResolved", { threadId: id, id: String((r as any).id ?? ""), source: "auto" });
            } catch (err) {
              console.error("[messaging] auto-deny failed:", err);
            }
          }, APPROVAL_GRACE_MS);
        }
      }
    },
    onExit: (info) => {
      // Only forget the bridge if it is still the one registered under this id
      // (a delayed exit must not evict a bridge that replaced it).
      if (bridges.get(id) === handle) bridges.delete(id);
      if (warmHandle === handle) {
        warmHandle = null;
        if (!info.expected) warmFailures++;
        // eslint-disable-next-line no-console
        console.log(`[pi] warm spare exited (code=${info.code}, expected=${!!info.expected}, failures=${warmFailures})`);
        // Refill unless the spare keeps dying (avoid a crash loop).
        if (warmFailures < 3) setTimeout(() => ensureWarmBridge(), 500);
      }
      removeGateModeFile(gateModeFile);
      // An intentional stop (thread close / app quit) is expected and must not
      // surface as a "pi process exited" error.
      if (!info.expected) send("pi:exit", { threadId: id, ...info });
    },
    onError: (err) => send("pi:error", { threadId: id, message: err.message }),
  });
  return handle;
}

/* ------------------------------------------------------------------ *
 * Warm spare bridge
 * ------------------------------------------------------------------ *
 * pi's cold start takes ~5s on Windows: its ESM module graph is thousands
 * of small files and Windows Defender's real-time filter scans each open
 * synchronously (measured: 3.5s wall time with <100ms CPU — pure I/O wait).
 * Every thread open used to spawn a fresh process and block on it, so
 * clicks appeared dead for 5 seconds.
 *
 * Fix: keep exactly ONE fully-booted pi process on standby. thread:open
 * adopts it when the cwd matches (switching sessions on a warm process
 * measures ~0.5s vs ~5s cold) and refills the spare in the background.
 * Cost: one idle node process (~190MB); it is stopped on app quit.
 */
let warmHandle: BridgeHandle | null = null;
/** appendPromptFingerprint() at the moment the current spare was booted; a
 * mismatch means the injected text (persona/agreement/workspace or 问答方式) changed
 * and the spare's baked-in system prompt is stale. */
let warmAppendFp = "";
let lastOpenCwd: string | null = null;
let warmFailures = 0;
let warmEnabled = false;
let sendToRenderer: ((ch: string, p: unknown) => void) | null = null;

/** 会话配置广播口（在 registerIpc 里挂上）——给模块级的 applyAgentModeSwitch / autopilot 用。 */
let publishThreadConfigChangeHook:
  | ((
      target: { remoteThreadId?: string | null; sessionFile?: string | null },
      patch: ThreadConfigPatch,
      origin: ConfigChangeOrigin,
    ) => void)
  | null = null;

/** sessionFile → 手机侧 threadId（在 registerIpc 里挂上，带 remoteLocalToId 映射）。 */
let remoteIdForSessionHook: ((sessionFile: string) => string | null) | null = null;

/**
 * 压缩后估算值（local threadId → estimatedTokensAfter），模块级：per-thread 的
 * onEvent 处理器在 registerIpc 之外，与上面的 broadcast hook 同一套路。
 * pi 在压缩后、下次 LLM 回复前会把 contextUsage.tokens 报成 null——桌面端
 * store.contextEstimate 就是同一个回退值，手机端必须同样处理，否则显示 0。
 */
const compactionEstimates = new Map<string, number>();

/** 上下文用量广播口（在 registerIpc 里挂上；手机端 chip/压缩状态源）。 */
let publishThreadContextUsageHook: ((localId: string) => void) | null = null;

/** 本地 threadId → 广播目标；临时 id（opening-* / boot:*）没有稳定会话可通知。 */
/**
 * 渲染层可见的配置副本：**只去凭证，不改事实**。
 *
 * 1. 飞书 appSecret 一直就不出口（主进程独占）；
 * 2. 服务器授权码同理（2026-10-16）：渲染层只需要知道「有没有」，不需要拿到值
 *    —— 设置页保存时只上传用户新填的那个（留空 = 保持现有）。
 */
/** `ws(s)://host:port/ws` → `http(s)://host:port`（自检端点用）。 */
function httpOriginOf(url: string): string | null {
  return httpOriginOfUrl(url);
}

/** 中继错误码 → 用户能行动的中文（`null` 原样返回）。 */
function relayErrorText(code: string | null | undefined): string | null {
  const value = String(code || "").trim();
  if (!value) return null;
  const zh = () => getConfig().language === "zh";
  if (value === "HOST_DEVICE_LIMIT") {
    return zh()
      ? `此授权码已达设备上限（${3} 台）。请在服务器侧解绑一台再试。`
      : `This access code has hit its device limit. Unbind a device on the server and retry.`;
  }
  if (value === "HOST_UNAUTHORIZED") {
    return zh() ? "服务器不接受这个授权码（可能已被撤销）。" : "The server rejected this access code (it may have been revoked).";
  }
  if (value === "HOST_RESTARTED") return zh() ? "主机进程重启，正在重连…" : "Host restarted — reconnecting…";
  if (value === "REPLACED") return zh() ? "同一台机器的另一条连接顶替了它。" : "Another connection from this machine replaced it.";
  return value;
}

function configForRenderer(cfg: AppConfig = getConfig()) {
  const { serverAuthCode, ...rest } = cfg;
  return {
    ...rest,
    serverAuthCodeSet: Boolean((serverAuthCode || "").trim()),
    ...(cfg.feishuChannel?.appSecret ? { feishuChannel: { ...cfg.feishuChannel, appSecret: "" } } : {}),
  };
}

function configTargetFor(localId: string): { remoteThreadId?: string | null; sessionFile?: string | null } {
  const sessionFile = localId.endsWith(".jsonl") ? localId : null;
  return { remoteThreadId: sessionFile ? (remoteIdForSessionHook?.(sessionFile) ?? null) : null, sessionFile };
}

// ---- Agent-initiated permission switch (mpi_request_mode_switch) ----------
// The extension renders the confirmation card; main performs the actual live
// switch when the user approves. Pending requests are keyed by extui request id.
const pendingModeSwitch = new Map<string, { threadId: string; to: PermissionLevel }>();

/** Reverse lookup of the permission display names used in the dialog title
 * (keep in sync with PERMISSION_NAMES in mpi-choice-ext.ts). */
const MODE_SWITCH_NAME_TO_LEVEL: Record<string, PermissionLevel> = {
  只读: "readonly",
  "Read-only": "readonly",
  严格: "strict",
  Strict: "strict",
  沙盒: "sandbox",
  Sandbox: "sandbox",
  完全权限: "full",
  "Full access": "full",
};

/** Parse the target level out of a mode-switch dialog title. */
function parseModeSwitchTarget(title: unknown): PermissionLevel | null {
  if (typeof title !== "string") return null;
  const firstLine = title.split(/\r?\n/, 1)[0] || "";
  const m = /(?:切换到「(.+?)」权限|switch to\s+"([^"]+)")/.exec(firstLine);
  const name = (m?.[1] || m?.[2] || "").trim();
  return MODE_SWITCH_NAME_TO_LEVEL[name] ?? null;
}

/** Apply an approved agent-initiated switch: flip the gate live, persist it,
 * and clear the enforced task mode so its read-only floor lifts. */
function applyAgentModeSwitch(threadId: string, to: PermissionLevel): boolean {
  const h = bridges.get(threadId);
  if (!h) return false;
  h.permission = to;
  writeGateMode(h.gateModeFile, to);
  let cfg = getConfig();
  if (threadId.endsWith(".jsonl")) {
    updateConfig({ threadPermissions: { ...cfg.threadPermissions, [threadId]: to } });
    cfg = getConfig();
  }
  const uuid = threadUuidFromSessionFile(threadId);
  if (uuid) {
    try {
      unlinkSync(join(getConfigDir(), "taskmodes", `${uuid}.json`));
    } catch {
      /* no state file for this session */
    }
    const modes = { ...(cfg.threadTaskModes || {}) };
    delete modes[uuid];
    updateConfig({ threadTaskModes: modes });
  }
  sendToRenderer?.("pi:modeSwitched", { threadId, permission: to, taskMode: null });
  // 手机侧同步：agent 自己申请切换成功，手机的权限/模式 chip 也得跟上。
  publishThreadConfigChangeHook?.(
    configTargetFor(threadId),
    { permission: to, taskMode: null },
    "agent",
  );
  return true;
}

// ---- Persistent tool trust (“始终允许该工具”) ---------------------------------
// Approval requests for extension tools are remembered by extui request id so
// the response interceptor can persist the choice into config.trustedTools.
const pendingTrustTool = new Map<string, string>();
/** Labels offered by the gate (keep in sync with permission-gate-ext.ts). */
const ALWAYS_ALLOW_LABELS: readonly string[] = ["始终允许该工具（跨会话）", "Always allow this tool (persistent)"];

/**
 * P1-12 auto model switching. Passive health signals come from the per-thread
 * onEvent hook (auto threads only); switches go through each thread's bridge.
 */
const autopilot = new ModelAutopilot({
  getProviders: () => readModelsFile().providers,
  setModel: async (threadId, provider, modelId) => {
    const h = bridges.get(threadId);
    if (!h) throw new Error("Thread not open: " + threadId);
    await h.bridge.setModel(provider, modelId);
    // 自动切模型也要同步到手机（否则手机的模型 chip 会停在旧值到下次 resync）。
    publishThreadConfigChangeHook?.(
      configTargetFor(threadId),
      { model: { provider, id: modelId } },
      "agent",
    );
  },
  notify: (p) => sendToRenderer?.("pi:autoModel", p),
});

function warmCwd(): string {
  // Prefer the project actually used most recently (persisted), so the first
  // click after an app restart already hits a matching spare. Stale entries
  // (a folder moved/renamed outside of MPI) must not seed the spare — spawning
  // into a missing directory fails and would burn warm-start retries.
  const candidates = [lastOpenCwd, getConfig().lastThreadCwd, ...(getConfig().pinnedProjects || [])];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return homedir();
}

/**
 * Directory identity across sources. On Windows the same folder arrives in
 * different spellings depending on who produced it — the folder dialog,
 * pinned config, and the cwd pi recorded inside a session file can differ in
 * drive-letter case and slash direction. Compare normalized, or the warm
 * spare would never match and every open would fall back to a cold start.
 */
function sameDir(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (process.platform === "win32") {
    const norm = (p: string) => p.replace(/[\\/]+/g, "\\").replace(/[\\/]+$/, "").toLowerCase();
    return norm(a) === norm(b);
  }
  const norm = (p: string) => p.replace(/\/+$/, "") || "/";
  return norm(a) === norm(b);
}

/**
 * Keep the renderer's command list aligned with the skills on disk. Pi is the
 * command authority, but older RPC responses and disconnected history loads
 * can omit skill entries. The disk-side list uses the same 0.84.1 discovery
 * rules, so it is safe to use as a reconciliation source and to remove stale
 * skill entries after a skill is disabled.
 */
function synchronizedCommands(raw: unknown, cwd: string): any[] {
  const diskSkills = getSkillCommands(cwd);
  const byName = new Map(diskSkills.map((skill) => [skill.name, skill]));
  const result: any[] = [];
  const seen = new Set<string>();
  const commands = Array.isArray(raw) ? raw : [];

  for (const command of commands) {
    if (!command || typeof command !== "object") continue;
    if ((command as any).source === "skill") {
      const name = String((command as any).name || "");
      const canonical = byName.get(name);
      if (!canonical || seen.has(name)) continue;
      seen.add(name);
      result.push({ ...command, description: canonical.description });
      continue;
    }
    result.push(command);
  }

  // This also covers a Pi RPC response captured before the skill scan finished.
  for (const skill of diskSkills) {
    if (seen.has(skill.name)) continue;
    seen.add(skill.name);
    result.push(skill);
  }
  return result;
}

/** Spawn the standby process if there is none. Safe to call anytime. */
export function ensureWarmBridge(): void {
  if (!warmEnabled || warmHandle || !sendToRenderer) return;
  if (warmFailures >= 3) return; // repeated crashes: stop respawning
  const cwd = warmCwd();
  const handle = createHandle(cwd, undefined, undefined, "sandbox", sendToRenderer);
  warmHandle = handle;
  warmAppendFp = appendPromptFingerprint();
  const spawnStartedAt = Date.now();
  // eslint-disable-next-line no-console
  console.log("[pi] warm spare spawning (cwd=" + cwd + ")");
  handle.bridge
    .start()
    .then(() => handle.bridge.getState()) // wait until pi answers: fully booted
    .then(() => {
      if (warmHandle === handle) {
        // 新会话的「冷启动下限」就看这一条（docs: boot/perf 观测）。
        appendDiagLog(`perf warm-spare ready ${Date.now() - spawnStartedAt}ms`);
        // eslint-disable-next-line no-console
        console.log("[pi] warm spare ready — thread opens are now fast");
      }
    })
    .catch((err) => {
      if (warmHandle === handle) warmHandle = null;
      // A spawned-but-dead process is counted by its onExit handler; only
      // count spawn-time failures here to avoid double counting.
      if (!handle.bridge.running) warmFailures++;
      // eslint-disable-next-line no-console
      console.error("[pi] warm bridge failed to start:", (err as Error)?.message || String(err));
    });
}

/** Kill the standby process (runtime changed, quitting, etc.). */
export function dropWarmBridge(): void {
  if (warmHandle) {
    warmHandle.bridge.stop();
    warmHandle = null;
  }
  warmAppendFp = "";
}

/** Restart the standby when the injected prompt text changed since it booted.
 * Cheap: two small file reads + a sha256. Call before adopting the spare. */
function refreshWarmBridgeIfStale(): void {
  if (!warmHandle) return;
  const fp = appendPromptFingerprint();
  if (fp === warmAppendFp) return;
  // eslint-disable-next-line no-console
  console.log("[pi] zhiya files changed -> restarting warm spare with fresh system prompt");
  appendDiagLog("perf warm-spare dropped reason=zhiya-fingerprint-changed（下次打开会话会冷启动）");
  dropWarmBridge();
  ensureWarmBridge();
}

async function gatherThread(bridge: PiBridge, threadId: string, permission: PermissionLevel) {
  const state: any = await bridge.getState();
  const [msgRes, modelsRes, cmdsRes, entriesRes]: any[] = await Promise.all([
    bridge.getMessages(),
    bridge.getAvailableModels(),
    bridge.getCommands().catch(() => ({ commands: [] })),
    bridge.getEntries().catch(() => ({ entries: [], leafId: null })),
  ]);
  // Which task mode this session was last set to (config.threadTaskModes is
  // keyed by the same UUID the mpi-taskmode extension uses for its state file).
  const uuid = threadUuidFromSessionFile(threadId) || /^boot:(.+)$/.exec(threadId)?.[1] || null;
  // 压缩后 pi 报 tokens=null（直到下次回复）；renderer 内存里的 contextEstimate 在
  // 重连/重启后会丢，这里从条目重建 CJK 感知估算随响应下发，避免界面显示 0。
  const postCompact = postCompactionEstimateFromEntries(entriesRes?.entries, entriesRes?.leafId ?? null);
  return {
    threadId,
    cwd: bridge.cwd,
    ...(postCompact ? { contextEstimate: postCompact.tokens } : {}),
    sessionFile: state.sessionFile ?? null,
    sessionName: state.sessionName ?? null,
    model: state.model ?? null,
    thinkingLevel: state.thinkingLevel ?? "off",
    isStreaming: !!state.isStreaming,
    messages: msgRes?.messages ?? [],
    branchMessages: activeBranchMessages(entriesRes),
    models: modelsRes?.models ?? [],
    commands: synchronizedCommands(cmdsRes?.commands, bridge.cwd),
    permission,
    taskMode: uuid ? (getConfig().threadTaskModes || {})[uuid] ?? null : null,
  };
}

/**
 * 当前桥可用的思考档位（pi `get_available_thinking_levels` 返回 `{ levels }`）。
 *
 * 出口一律经 {@link normalizeThinkingLevels}：去重、标准顺序、保证含 `off`。
 * 不能直接把 pi 的原始列表发下去——实测它不一致（LM Studio 那台只有
 * minimal…max 没有 off，strata 那台有），而桌面曾自己补 off、手机端原样使用，
 * 结果就是「那些模型在手机上关不掉思考」。规则本体在 `src/shared/thinking-levels.ts`。
 *
 * 失败或为空时不报字段 —— 手机端会按模型 `reasoning` 自行推断一个保守列表。
 */
async function bridgeThinkingLevels(bridge: any): Promise<string[] | undefined> {
  try {
    const res: any = await bridge.getAvailableThinkingLevels();
    const raw = Array.isArray(res?.levels) ? res.levels : Array.isArray(res) ? res : [];
    const clean = raw.filter((level: unknown): level is string => typeof level === "string" && level.trim().length > 0);
    return clean.length ? normalizeThinkingLevels(clean) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 会话 UUID：思考等级的 intent 与任务模式共用同一把钥匙（session UUID）。
 * 接受会话文件路径或 `boot:<uuid>` 两种写法（与 thread:setTaskMode 一致）。
 */
function threadThinkingKey(id: string | null | undefined): string | null {
  if (!id) return null;
  if (id.endsWith(".jsonl")) return threadUuidFromSessionFile(id);
  return /^boot:(.+)$/.exec(id)?.[1] ?? null;
}

/** 读「用户本意档位」（config.threadThinking）；没有则返回 null（完全跟随 pi）。 */
function readThinkingIntent(key: string | null): string | null {
  if (!key) return null;
  return getConfig().threadThinking?.[key] ?? null;
}

/** 记一次用户选择（手动选、以及任务模式预设都算）。同值不写盘。 */
function writeThinkingIntent(key: string | null, level: string | null | undefined): void {
  if (!key || !level) return;
  const current = getConfig().threadThinking || {};
  if (current[key] === level) return;
  updateConfig({ threadThinking: { ...current, [key]: level } });
}

/** 读「该会话上次选的模型」（config.threadModels）；没有则返回 null（跟随 pi 默认）。 */
function readModelIntent(key: string | null): { provider: string; id: string } | null {
  if (!key) return null;
  const entry = getConfig().threadModels?.[key];
  return entry && entry.provider && entry.id ? { provider: entry.provider, id: entry.id } : null;
}

/** 记一次模型选择（桌面/手机/agent 三个入口都经过 publishThreadConfigChange）。同值不写盘。 */
function writeModelIntent(key: string | null, model: { provider?: string; id?: string } | null | undefined): void {
  if (!key || !model?.provider || !model?.id) return;
  const current = getConfig().threadModels || {};
  const prev = current[key];
  if (prev && prev.provider === model.provider && prev.id === model.id) return;
  updateConfig({ threadModels: { ...current, [key]: { provider: model.provider, id: model.id } } });
}

/**
 * 桥没开时的可选档位：从 models.json 的 `thinkingLevelMap` 推（与设置页同一规则）。
 * 以前这里直接硬编码 `["off"]`，于是未打开的会话在界面上看起来「不支持思考」。
 * 模型不在 models.json（pi 目录里的模型）时返回 undefined，交给客户端兜底。
 */
function configuredThinkingLevels(provider?: string | null, modelId?: string | null): string[] | undefined {
  if (!provider || !modelId) return undefined;
  const model = readModelsFile()
    .providers?.[provider]?.models?.find((m) => m.id === modelId);
  if (!model) return undefined;
  return thinkingLevelsFromMap(model.thinkingLevelMap, model.reasoning);
}

/** Resolve visible user/assistant messages on the active entry branch to their
 * stable session ids. Walking parent links avoids targeting an identically
 * worded reply that belongs to an inactive branch. */
function activeBranchMessages(entriesRes: any): { entryId: string; role: "user" | "assistant"; text: string }[] {
  const entries = Array.isArray(entriesRes?.entries) ? entriesRes.entries : [];
  const byId = new Map(entries.map((entry: any) => [entry?.id, entry]));
  const branch: any[] = [];
  let entry: any = entriesRes?.leafId ? byId.get(entriesRes.leafId) : undefined;
  const seen = new Set<string>();
  while (entry?.id && !seen.has(entry.id)) {
    seen.add(entry.id);
    branch.push(entry);
    entry = entry.parentId ? byId.get(entry.parentId) : undefined;
  }
  branch.reverse();
  const result: { entryId: string; role: "user" | "assistant"; text: string }[] = [];
  for (const item of branch) {
    const role = item?.message?.role;
    if (item?.type !== "message" || (role !== "user" && role !== "assistant")) continue;
    const content = item.message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((block: any) => (block?.type === "text" ? block.text || "" : "")).filter(Boolean).join("\n")
          : "";
    result.push({ entryId: item.id, role, text });
  }
  return result;
}

/** Resolve the effective permission level for a thread open request. */
function resolvePermission(sessionFile: string | undefined, requested: PermissionLevel | undefined): PermissionLevel {
  const valid = (value: unknown): value is PermissionLevel => typeof value === "string" && (PERMISSION_LEVELS as readonly string[]).includes(value);
  if (valid(requested)) return requested;
  if (sessionFile) {
    const stored = getConfig().threadPermissions[sessionFile];
    if (valid(stored)) return stored;
  }
  // Brand-new conversations follow the user's configured default.
  return valid(getConfig().defaultPermission) ? getConfig().defaultPermission : "sandbox";
}

/** 任务状态通知的聚合器：按会话缓冲 300ms，把同一个会话的多条变化合成一条
 * 投递——否则同时停/完多个任务，每个都会让模型多跑一轮。
 * 类型：stopped（用户停止）/ completed（成功结束）/ failed（非零退出）。
 *
 * 通知必须带「这是哪个任务」（description 或命令首行）：模型收到时若只知道
 * 一个 id，就无法判断刚才跑完的是它自己安排的哪一步，后续无法接力。 */
const pendingTaskNotices = new Map<string, { parts: string[]; timer: NodeJS.Timeout }>();

function taskLabel(task: { description?: string; command: string }): string {
  const desc = (task.description || "").trim();
  if (desc) return desc.length > 60 ? `${desc.slice(0, 59)}…` : desc;
  const first = task.command.split(/\r?\n/)[0].trim();
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

function queueTaskNotice(
  task: { id: string; threadId: string; startedAt: number; endedAt?: number; description?: string; command: string },
  kind: "stopped" | "completed" | "failed",
  exitCode?: number,
  error?: string,
): void {
  // 不再查 bridges：反正不往会话里投了。会话已关闭也照样记日志——
  // 以前这里 `if (!h) return;` 会把已关会话的结果静默丢掉，反而不便复盘。
  const end = task.endedAt ?? Date.now();
  const secs = Math.round((end - task.startedAt) / 1000);
  const who = `${task.id}「${taskLabel(task)}」`;
  const part =
    kind === "stopped"
      ? `[后台任务 ${who} 已被用户手动停止，已运行 ${secs}s]`
      : kind === "completed"
        ? `[后台任务 ${who} 已完成，耗时 ${secs}s，退出码 ${exitCode ?? 0}]`
        : `[后台任务 ${who} 失败，耗时 ${secs}s，退出码 ${exitCode ?? "null"}${
            error ? `，原因：${error.slice(0, 120)}` : ""
          }]`;
  const existing = pendingTaskNotices.get(task.threadId);
  if (existing) {
    existing.parts.push(part);
    return;
  }
  const entry = {
    parts: [part],
    timer: setTimeout(() => {
      pendingTaskNotices.delete(task.threadId);
      // 不投递给模型：后台任务的完成/失败/停止全部只走面板 + 系统通知。
      // 理由（本会话实测）：RPC 只有 prompt / follow_up / steer 三种投递通道，
      // 全部会把消息搞进对话（steer 在会话忙时会被 hasQueuedMessages() drain 进下一轮）；
      // pi 真正静默的 sendCustomMessage({triggerTurn:false}) 不在 RPC 协议里。
      // 与其用半静默的方式插队，不如完全不进对话——过程与结果都在面板里。
      console.info(`[background] ${entry.parts.join("；")} 详情见长任务面板与日志。`);
    }, 300),
  };
  pendingTaskNotices.set(task.threadId, entry);
}

/**
 * 超时告知：通知用户，**不进对话**。
 *
 * 这里只发系统通知（窗口不在前台时才弹）。曾经还给模型主动起一轮，把
 * stop notice 送进上下文让模型决定是否重开；现在统一改成「后台任务全程不进对话」，
 * 理由见 queueTaskNotice：RPC 没有真正静默的投递通道。
 */
function queueTaskTimeout(info: BackgroundTaskInfo, details: BackgroundTimeout): void {
  try {
    systemNotifications?.notifyBackgroundTimeout({
      // 跟随「设置 → 语言」，不要把界面语言写死：英文界面弹中文横幅很突兀。
      language: getConfig().language === "zh" ? "zh" : "en",
      label: taskLabel(info),
      limitSec: details.limitSec,
    });
  } catch (e) {
    console.error("[background] 超时系统通知失败:", e);
  }
  console.info(
    `[background] ${info.id}「${taskLabel(info)}」到达声明的时限 ${details.limitSec}s 已被终止（实际运行 ${details.elapsedSec}s）`,
  );
}

/** Stop every local bridge. Bridges with an in-flight turn/compaction are
 * aborted and given a bounded moment to settle first so their session files
 * don't end on a dangling tool call (upstream #9124). Idle bridges stop
 * immediately, so this resolves fast on the common path. */
export function stopAllBridges(): Promise<void> {
  warmEnabled = false; // no respawns while shutting down
  stopAllBackground(); // 退出时杀掉全部后台任务，避免孤儿进程
  stopAllSubagents(); // 子 agent 同理：它们绑父会话，退出后无人接管
  const stops: Promise<void>[] = [];
  for (const h of bridges.values()) {
    try {
      stops.push(h.bridge.stopGraceful());
    } catch {
      /* ignore */
    }
  }
  bridges.clear();
  dropWarmBridge(); // idle standby — immediate kill is fine
  return Promise.all(stops).then(() => undefined);
}

export function stopRemoteHost(): void {
  activeRemoteHost?.stop();
  activeRemoteHost = null;
  relayFanout?.stop();
  relayFanout = null;
  for (const uplink of channelUplinks.values()) uplink.stop();
  channelUplinks.clear();
  stopLanMode();
}

// ---- 本机中继（常驻）与局域网直连模式（见 docs/RELAY-SHARING.md §3.2）------------------
// 桌面端自己起一个中继子进程，它是**两种入口共用的同一个进程**：
//   · 内网入口 ws://<内网IP>:<port>/ws   —— 手机同网段时走它（最快），仅在 LAN 模式开启时广告
//   · 本机入口 ws://127.0.0.1:<port>/ws  —— CF 隧道 / 主机上行 #2 走它（公网保底路），总是可用
// 因此进程**常驻**（应用启动即起）；`lanModeEnabled` 只决定「绑定地址」与「要不要广告内网地址」。
let lanRelay: ReturnType<typeof startLocalRelay> | null = null;
/** 当前本机中继用的准入 token（变了要重起子进程才能生效）。 */
let lanRelayHostToken = "";
/** 本机 CA 证书路径（供设备装根证书；由 local-relay-cert 维护）。 */
let localRelayCaFile = "";

/** 当前本机中继状态（给设置页与诊断用）。 */
function lanModeStatus(): LanRelayStatus {
  const cfg = getConfig();
  const port = cfg.lanModePort && cfg.lanModePort > 0 ? cfg.lanModePort : LAN_RELAY_PORT;
  if (lanRelay) return lanRelay.status;
  return {
    enabled: false,
    url: null,
    attachmentBase: null,
    localUrl: null,
    port,
    address: null,
    urls: [],
    tlsUrls: [],
    bindHost: cfg.lanModeEnabled ? LAN_RELAY_BIND_HOST : LOCAL_RELAY_HOST,
    advertiseLan: !!cfg.lanModeEnabled,
    lastError: null,
  };
}

/**
 * 本机中继的准入 token：**取激活码**（同一把已经在你手里的钥匙）。
 *
 * 为何要：本机中继绑 `0.0.0.0`，同网段任何设备都能对它 `host.register`，用同一个 hostId 把你
 * 的上行顶掉（中继对同 hostId 重注册会 _replaced_）。未激活的机器仍为开放模式（与改造前一致）。
 * token 只作用于 host→relay 注册，**不进配对票**。
 */
function localRelayToken(): string {
  const cfg = getConfig();
  return (cfg.serverAuthCode || "").trim() || (cfg.remoteRelayToken || "").trim();
}

/** 本机证书要覆盖的地址：全部内网 IPv4 + tailnet IPv4（+ 回环由证书里的 localhost 覆盖）。 */
function localRelayCertAddresses(): string[] {
  const lan = lanAddresses(networkInterfaces()).map((entry) => entry.address);
  const tailnet = tailnetAddress();
  return [...new Set([...lan, ...(tailnet ? [tailnet] : [])])];
}

/**
 * 起/重起本机中继（幂等）。异步是因为证书可能现场生成（自签，需 RSA 密钥）。
 *
 * 证书来源优先级：① 现有配置里能用且覆盖当前地址的 → 复用；② 否则自动重签/生成
 * （见 `local-relay-cert.ts`：机器 CA + 叶子，SAN 覆盖全部内网与 tailnet 地址）。
 */
async function applyLanMode(): Promise<LanRelayStatus> {
  const cfg = getConfig();
  const port = cfg.lanModePort && cfg.lanModePort > 0 ? cfg.lanModePort : LAN_RELAY_PORT;
  const advertiseLan = !!cfg.lanModeEnabled;
  const bindHost = advertiseLan ? LAN_RELAY_BIND_HOST : LOCAL_RELAY_HOST;
  const token = localRelayToken();
  const tlsPort = typeof cfg.localRelayTlsPort === "number" && cfg.localRelayTlsPort > 0 ? cfg.localRelayTlsPort : LAN_RELAY_TLS_PORT;
  if (
    lanRelay &&
    lanRelay.status.enabled &&
    lanRelay.status.port === port &&
    lanRelay.status.bindHost === bindHost &&
    lanRelay.status.advertiseLan === advertiseLan &&
    lanRelayHostToken === token
  ) {
    return lanRelay.status;
  }
  stopLanMode();
  const entryPath = resolveLanRelayEntry({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath || "",
    appPath: app.getAppPath(),
  });

  // 证书：能用旧用旧，否则自动生成/重签（失败只意味着“没有 https 入口”，不影响明文监听）。
  const cert = await ensureLocalRelayCert({
    dir: join(getConfigDir(), "relay-tls"),
    certFile: cfg.localRelayCertFile,
    keyFile: cfg.localRelayKeyFile,
    addresses: localRelayCertAddresses(),
    hostname: hostname(),
    log: appendDiagLog,
  });
  // 复用旧证书时目录里可能没有本机 CA（那是随包 CA 签的）→ 回落到随包 CA，
  // 这样界面上的「装根证书」链接指向的始终是**能验证当前证书**的那个文件。
  localRelayCaFile =
    cert?.caFile ||
    resolveRelayCaPath({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath || "", appPath: app.getAppPath() }) ||
    "";

  lanRelay = startLocalRelay({
    entryPath,
    port,
    bindHost,
    advertiseLan,
    // TLS：有证书就在 tlsPort 上开 wss（https 页面只能用它），明文监听继续留在 port。
    ...(cert ? { tlsCertFile: cert.certFile, tlsKeyFile: cert.keyFile, tlsPort } : {}),
    // 准入：同网段设备不能白注册把你的上行顶掉（见 localRelayToken）。
    ...(token ? { hostToken: token } : {}),
    // VAPID 密钥固定落 userData：写在安装目录的话，应用一更新就换密钥 → 推送订阅全失效。
    vapidKeyFile: join(getConfigDir(), "relay-vapid.json"),
    // 静态目录（托管 PWA / 下载页）：空 = 不托管。
    staticDir: cfg.localRelayStaticDir || "",
    log: appendDiagLog,
  });
  lanRelayHostToken = token;
  appendDiagLog(
    `local-relay ${lanRelay.status.enabled ? "on" : "failed"} bind=${bindHost}:${port}` +
      `${lanRelay.status.url ? ` lan=${lanRelay.status.url}` : ""}` +
      `${lanRelay.status.localUrl ? ` local=${lanRelay.status.localUrl}` : ""}` +
      `${cert ? ` tls=${cert.generated ? "new" : "reuse"}` : " tls=none"} token=${token ? "on" : "open"}` +
      `${lanRelay.status.lastError ? ` err=${lanRelay.status.lastError}` : ""}`,
  );
  return lanRelay.status;
}

function stopLanMode(): void {
  lanRelay?.stop();
  lanRelay = null;
}

/** 建一条中继上行（主/备共用；只有地址、准入 token 与持久化键不同）。 */
function makeRelayUplink(
  args: { relayUrl: string; relayToken?: string; instanceKey?: string },
  remoteHost: RemoteHost,
): RelayUplink {
  const cryptoMaterial = remoteHost.getRelayCryptoMaterial();
  const instance = args.instanceKey || "primary";
  return new RelayUplink({
    relayUrl: args.relayUrl,
    // P1 准入（见 docs/RELAY-SHARING.md §3.1）：中继配了允许列表时必须带。
    ...(args.relayToken ? { relayToken: args.relayToken } : {}),
    // 自签中继的 CA（内置服务器就是）；自定义中继一般用受信证书，给空数组不影响。
    tlsCa: relayCaPem({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath || "", appPath: app.getAppPath() }),
    // 多上行共存时持久化文件按实例区分（见 relay-uplink.ts 的 instanceKey 注释）。
    ...(args.instanceKey ? { instanceKey: args.instanceKey } : {}),
    hostId: remoteHost.getStatus().hostId,
    // 机器名：服务端设备表据它显示「哪台」（激活窗口里那个「设备名称」就是它）
    hostName: hostname(),
    userDataDir: getConfigDir(),
    x25519PrivB64u: cryptoMaterial.x25519PrivB64u,
    x25519PubB64u: cryptoMaterial.x25519PubB64u,
    getHost: () => (activeRemoteHost === remoteHost ? remoteHost : null),
    onStateChange: (status) => {
      if (sendToRenderer) sendToRenderer("remote:relay-state", { ...status, instance });
    },
  });
}

/** S2：通道推导上下文（本机中继端口 + 局域网广告地址/内网 IP）。 */
function relayChannelContext(): ChannelContext {
  const cfg = getConfig();
  const port = cfg.lanModePort && cfg.lanModePort > 0 ? cfg.lanModePort : LAN_RELAY_PORT;
  const lan = lanModeStatus();
  // lanPhoneUrls = 全部内网候选（手机可能只在其中一张网卡的网段上），见 relay-channels.lanChannels。
  return { localRelayPort: port, lanPhoneUrl: lan.url, lanPhoneUrls: lan.urls, lanAddress: lan.address };
}

/**
 * 生效的通道列表（2026-10-16 定稿：**一条中继 + 可选的局域网/本机备用**）。
 *
 * 用户口径：「用户自己设置代理就用用户自己的，没设置看激活情况走内置」——所以这里没有来源选择：
 *   · `customRelayUrl` 有值 → 就用它（主机上行 = 手机地址 = 同一个 ws(s) 地址）；
 *   · 否则有激活码 → 内置服务器（我的 ECS）；
 *   · 都没有 → 只剩局域网/本机备用（云中继不挂）。
 * 多通道通道列表已按用户决定删除（那是为「一朋友一条道」设计的）。
 */
function effectiveRelayChannels(): RelayChannel[] {
  const cfg = getConfig();
  const ctx = relayChannelContext();
  const channels: RelayChannel[] = [];
  // ① 局域网通道（运行时合成；手机同网段时最快，放在最前）
  //
  // 主机上行**显式指向回环**（而不是内网 IP）：局域网通道与本机中继通道（③）指向的是**同一个
  // 中继进程**，同一个 hostId 在同一台中继上注册两次会互相顶掉（实测：后注册的那条让先来的收到
  // `replaced` 并被 4006 关闭；两个 uplink 又都会自动重连 → 无限互顶、手机路由跟着抖）。
  // 上行去重只按地址字符串比对，所以这里把两条归一成同一个地址，自然只留一条上行；
  // **手机地址（phoneUrl）照旧用内网 IP** —— 那才是"同网段直连"的意义所在。
  for (const lan of lanChannels(ctx)) {
    channels.push({
      ...lan,
      hostUrl: `ws://127.0.0.1:${ctx.localRelayPort}/ws`,
      // 本机中继现在也启用准入（token = 激活码）：同网段设备不能白注册把上行顶掉。
      ...(localRelayToken() ? { token: localRelayToken() } : {}),
    });
  }
  // ② 云中继：自定义优先，其次内置（有激活码才挂）
  const custom = (cfg.customRelayUrl || "").trim();
  if (custom) {
    channels.push({
      id: "custom",
      label: cfg.customRelayToken ? "自定义中继" : "自定义中继",
      phoneUrl: custom,
      hostUrl: custom,
      ...(cfg.customRelayToken ? { token: cfg.customRelayToken } : {}),
      enabled: true,
      kind: "remote",
    });
  } else {
    const code = (cfg.serverAuthCode || "").trim();
    const builtin = builtinServer();
    if (builtin && code) {
      scheduleBuiltinProbe();
      channels.push(builtinRelayChannel(builtin, code, builtinHostUrl));
    }
  }
  // ③ 本机中继备用（常驻；主中继挂了手机可切它，也不依赖 Tailscale）
  if (cfg.remoteRelayFallbackEnabled !== false) {
    // 本机中继通道：**只作主机上行**（让经 tailscale serve / 局域网入口进来的设备能找到主机），
    // 不写手机地址（那由 lan 通道给；CF 已按用户决定去掉）。
    channels.push({
      id: "local",
      label: "本机中继",
      phoneUrl: "",
      ...(localRelayToken() ? { token: localRelayToken() } : {}),
      enabled: true,
      kind: "local",
    });
  }
  return channels;
}

/**
 * **真实「转发可用」的证据**：对 `<地址>/ws` 做一次 WebSocket 握手（101 即成功）就走。
 *
 * 为什么不只看 HTTP：转发走的是 WS，而 `/healthz`、`/authz/check` 都是我们这套中继**顺带**提供的
 * 端点——只填地址（不开准入）的自建中继照样能用 WS 转发，HTTP 探测却可能因为端点缺失而误报"连不上"。
 * 这里**只握手、不注册**：验证连通性不该消耗设备名额（占用名额是「立即激活」的事）。
 */
const probeRelaySocket = (wsUrl: string, timeoutMs = 8000): Promise<{ ok: boolean; error?: string }> =>
  new Promise((resolve) => {
    let settled = false;
    let socket: WebSocket | null = null;
    const finish = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      try {
        socket?.close();
      } catch {
        /* 已经关了 */
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "TIMEOUT" }), timeoutMs + 500);
    try {
      socket = new WebSocket(wsUrl, {
        handshakeTimeout: timeoutMs,
        ...(relayCa().length ? { ca: relayCa() } : {}),
      });
    } catch {
      clearTimeout(timer);
      finish({ ok: false, error: "BAD_URL" });
      return;
    }
    socket.on("open", () => {
      clearTimeout(timer);
      finish({ ok: true });
    });
    socket.on("error", (error: any) => {
      clearTimeout(timer);
      finish({ ok: false, error: /timeout|ETIMEDOUT/i.test(String(error?.message || "")) ? "TIMEOUT" : "UNREACHABLE" });
    });
  });

  /**
 * 内置服务器的**上行候选挑选**：开机探一次（带固定 CA），挑第一条真能握手的地址。
 *
 * 为什么需要：候选是「tailnet TLS → 公网明文」，而没有 tailnet 的机器解析不了那个域名、
 * 或者证书/网络抖动时，单地址死等会让整条上行永远连不上（2026-10-16 的真实故障：
 * dev 实例 `uplinks=builtin,local` 但 ECS 那条从未注册成功）。探一次只花几秒，
 * 之后 `configure()` 用选中的地址，重连也走它。
 */
let builtinHostUrl: string | null = null;
let builtinProbeStarted = false;
const scheduleBuiltinProbe = () => {
  if (builtinProbeStarted || (getConfig().customRelayUrl || "").trim()) return;
  builtinProbeStarted = true;
  void (async () => {
    const candidates = builtinServer()?.hostUplinks ?? [];
    for (const candidate of candidates) {
      const probe = await probeRelaySocket(candidate, 4000);
      if (probe.ok) {
        builtinHostUrl = candidate;
        appendDiagLog(`builtin-uplink 选定 ${candidate}`);
        break;
      }
      appendDiagLog(`builtin-uplink 候选不可用 ${candidate}（${probe.error}）`);
    }
    if (builtinHostUrl && builtinHostUrl !== candidates[0]) builtinRepickUplinks?.();
  })();
};

/** 固定 CA（自签中继用）；每次读缓存，成本为零。 */
const relayCa = () =>
  relayCaPem({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath || "", appPath: app.getAppPath() });

/** 挑到非默认候选时重新挂上行（由 registerIpcHandlers 注入，因为 remoteHost 在那儿才存在）。 */
let builtinRepickUplinks: (() => void) | null = null;

/** 转发地址候选：自定义中继只有一个；内置服务器按序试（tailnet TLS → 公网明文）。 */
const relayCandidates = (): string[] => {
  const cfg = getConfig();
  const custom = (cfg.customRelayUrl || "").trim();
  if (custom) return [custom];
  return builtinServer()?.hostUplinks ?? [];
};


/**
 * 内置服务器 → 通道（主机上行取内置候选里的第一个，令牌 = 激活码）。
 */
function builtinRelayChannel(builtin: BuiltinServer, authCode: string, hostUrl?: string | null): RelayChannel {
  return {
    id: "builtin",
    label: "内置服务器",
    phoneUrl: builtin.phoneUrls[0],
    hostUrl: hostUrl || builtin.hostUplinks[0],
    token: authCode,
    enabled: true,
    kind: "remote",
  };
}

/**
 * S2：本次配对票里给手机的地址（有序）——**始终带全部候选**，手机按序试连：
 * 局域网（若开）→ 云中继（自定义或内置）→ 备用公网地址。
 * 本机回环地址（`ws://127.0.0.1`）对手机没意义，不进票。
 */
/**
 * **旧客户端**（只有一个 `relayUrl` 字段）该拿哪条地址。
 *
 * 2026-11-05 真机：手机退回 0.5.154 后扫码配对 timeout——旧版不认 `mobileRelayUrls` 数组，
 * 只读这个单值，而它以前取的是地址列表**第一条**（＝局域网地址 `ws://<内网IP>:9001/ws`）。
 * 手机在 tailnet / 移动数据上根本到不了那个内网 IP，于是连不上、也没有别的地址可回落。
 *
 * 规则：跳过局域网地址，给**公网可达**的那条（内置/自定义中继）。新客户端走数组
 * （局域网优先、失败逐个回落），不受这里影响。
 */
function legacyPhoneRelayUrl(): string {
  return legacyTicketUrl(
    phoneTicketAddresses(),
    lanChannels(relayChannelContext()).map((channel) => channel.phoneUrl),
  );
}

function phoneTicketAddresses(): string[] {
  const cfg = getConfig();
  const urls: string[] = [];
  const push = (raw: string) => {
    const url = (raw || "").trim();
    if (!url || /^wss?:\/\/(127\.0\.0\.1|localhost)([:/]|$)/i.test(url)) return;
    if (!urls.includes(url)) urls.push(url);
  };
  for (const lan of lanChannels(relayChannelContext())) push(lan.phoneUrl);
  const custom = (cfg.customRelayUrl || "").trim();
  if (custom) {
    push(custom);
  } else if ((cfg.serverAuthCode || "").trim()) {
    for (const url of builtinServer()?.phoneUrls ?? []) push(url);
  }
  // 注（2026-10-16）：这里原来还会带上「手机侧备用地址」（CF 隧道 `mobileRelayFallbackUrl`）。
  // 用户决定**去掉 CF**（公网绕一圈、延迟太高）：链路只保留「中继服务器（内置/自定义）+ 局域网」。
  // 配置字段保留（老配置读得回来），但不再进票、不再当页面入口。
  return urls;
}

// ---- 网页入口（中继托管的 PWA + 本机快路径）——见 remote/web-entry.ts ----------------------
let webEntryCache: { at: number; value: WebEntries } | null = null;

/** 一次解析出来的两组入口：`any` = 中继（默认，任何网络可开）、`local` = 本机（同网/tailnet 更快）。 */
interface WebEntries {
  any: WebEntry | null;
  local: WebEntry | null;
}

/** 改了中继配置（授权码 / 自定义地址）就作废缓存，否则面板会继续展示旧入口最多 5 分钟。 */
export function clearWebEntryCache(): void {
  webEntryCache = null;
}

/** 本机 CA 的 PEM（探本机 https 入口时用；未生成时为空）。 */
function localRelayCaPem(): string[] {
  if (!localRelayCaFile) return [];
  try {
    return existsSync(localRelayCaFile) ? [readFileSync(localRelayCaFile, "utf8")] : [];
  } catch {
    return [];
  }
}

/**
 * 本次生效的网页入口（带 5 分钟缓存）。
 *
 * · `any`：自定义中继 → 内置服务器候选（tailnet TLS 在前、公网在后）。**二维码默认用它**。
 * · `local`：本机 https 入口（tailnet IP 在前）。只在本机确实托管了 PWA 时才算数（verified）。
 */
async function currentWebEntry(cfg: AppConfig): Promise<WebEntries> {
  if (webEntryCache && Date.now() - webEntryCache.at < WEB_ENTRY_TTL_MS) return webEntryCache.value;
  const anyCandidates = webEntryCandidates({
    customRelayUrl: cfg.customRelayUrl,
    builtinPhoneUrls: builtinServer()?.phoneUrls ?? [],
    authCode: cfg.serverAuthCode,
  });
  const localCandidates = localEntryCandidates({
    addresses: lanAddresses(networkInterfaces()).map((entry) => entry.address),
    tailnet: tailnetAddress(),
    tlsPort: cfg.localRelayTlsPort,
    lanEnabled: Boolean(cfg.lanModeEnabled),
  });
  const [any, local] = await Promise.all([
    resolveWebEntry(anyCandidates, { ca: relayCa() }),
    resolveWebEntry(localCandidates, { ca: [...relayCa(), ...localRelayCaPem()] }),
  ]);
  const value: WebEntries = { any, local };
  webEntryCache = { at: Date.now(), value };
  return value;
}

/**
 * 按配置启/停/重指中继上行（S1/S2）。
 *
 * **手动模式**只挂「选中那条」（行为可预期、开销最小，与改造前等价）；
 * **自动模式**每条启用的通道都挂上，配对票在每条中继上都注册 —— 设备端才有得选（S4）。
 * 所有上行经 `RelayFanout` 交给 `RemoteHost`（它只认一个 `RelayOutbound`）。
 */
function applyRelayUplinkConfig(remoteHost: RemoteHost): void {
  const cfg = getConfig();
  const ctx = relayChannelContext();
  const channels = effectiveRelayChannels();

  // 上行为**总是挂**：这条链路就是产品能力本身（手机/浏览器靠它才连得上）。
  // 2026-10-18 删除了旧的全局开关 `remoteRelayEnabled` —— 它默认 false、界面里又没有任何
  // 写入入口，新装机填了激活码也挂不上上行（用户无从发现）。
  const wanted = uplinkChannels(channels, "auto", cfg.activeChannelId);

  // **同址归并**：同一台中继只允许挂一条上行，否则同 hostId 注册两次 → 双方互顶（4006 REPLACED）
  // → 每秒重连一次，手机侧就是「连上了但 connection not ready」。
  // 关键：归并结果要拿全集去停旧实例（不能只看本轮）—— 开机时 lan 地址可能晚几秒才就绪，
  // 先起的 `local` 必须被后来的 `lan` 顶掉，而不是两者共存（见 planUplinks 注释）。
  const { chosen, skipped } = planUplinks(wanted, ctx);
  for (const item of skipped) {
    appendDiagLog(`relay-channel skip id=${item.channel.id}（主机上行与 ${item.takenBy} 是同一台中继：${item.hostUrl}）`);
  }
  const keep = new Set(chosen.map((item) => item.channel.id));

  // ① 摘掉不再需要的上行（含被同址归并掉的旧实例）
  for (const [id, uplink] of [...channelUplinks]) {
    if (keep.has(id)) continue;
    uplink.stop();
    channelUplinks.delete(id);
  }

  // ② 新建 / 重指（channel.id 作持久化实例键：多通道共存时各自独立的 deviceToken 与推送订阅）
  for (const { channel, hostUrl } of chosen) {
    let uplink = channelUplinks.get(channel.id);
    if (!uplink) {
      uplink = makeRelayUplink({ relayUrl: hostUrl, relayToken: channel.token, instanceKey: channel.id }, remoteHost);
      channelUplinks.set(channel.id, uplink);
    } else if (uplink.getStatus().relayUrl !== hostUrl) {
      uplink.configure(hostUrl);
    }
    if (uplink.getStatus().state === "disabled") uplink.start();
  }

  const uplinks = [...channelUplinks.values()];
  if (!uplinks.length) {
    relayFanout?.stop();
    relayFanout = null;
    remoteHost.setRelay(null);
    return;
  }
  // ③ 聚合器保持**同一实例**：RemoteHost 只在 setRelay 时拿一次引用，换实例会让配对回链断掉。
  if (!relayFanout) {
    relayFanout = new RelayFanout({ uplinks, log: appendDiagLog });
    remoteHost.setRelay(relayFanout);
  } else {
    relayFanout.setUplinks(uplinks);
  }
  appendDiagLog(
    `relay-channels uplinks=${uplinks.map((uplink) => uplink.instanceKey()).join(",") || "-"} ticketAddr=${phoneTicketAddresses().length}`,
  );
}

export function registerIpc(getWin: () => BrowserWindow | null): void {
  // 启动配置：preload 用 sendSync 一次拿到（首帧就是正确语言/主题，不再先闪英文）。
  // 与 app:getConfig 同一份脱敏结果（serverAuthCode / 飞书 secret 不外发）。
  ipcMain.on("app:bootConfig", (event) => {
    try {
      event.returnValue = configForRenderer();
    } catch {
      event.returnValue = null;
    }
  });
  // session-store 不 import electron（测试要能用），扫描耗时日志由这里注入。
  setScanLogger(appendDiagLog);
  // ---- IPC 慢调用观测（2026-10-18）--------------------------------------------
  // 用户反馈「每次打开要 10 来秒、新建会话也卡几秒」，而日志里看不到任何耗时。
  // 这里把所有 ipcMain.handle 套一层计时，**只记 ≥300ms 的**（正常路径零日志噪音）：
  //   grep ipc-slow 就能看出到底卡在哪个调用上（是扫描会话、解析 runtime，还是 spawn pi）。
  const SLOW_IPC_MS = 300;
  const rawHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = ((channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) =>
    rawHandle(channel, async (event: unknown, ...args: unknown[]) => {
      const started = Date.now();
      try {
        return await listener(event, ...args);
      } finally {
        const ms = Date.now() - started;
        if (ms >= SLOW_IPC_MS) appendDiagLog(`ipc-slow ${channel} ${ms}ms`);
      }
    })) as unknown as typeof ipcMain.handle;

  let remotePublish: ((channel: string, payload: unknown) => void) | null = null;
  const send = (channel: string, payload: unknown) => {
    const w = getWin();
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
    remotePublish?.(channel, payload);
  };
  sendToRenderer = send;

  // ---- 空闲会话回收 --------------------------------------------------------
  // 每个打开的会话都对应一个常驻 pi 子进程（约 100–300 MB）。以前只在关标签时才停，
  // 挂机几天就会堆出 GB 级内存（minibox 2026-10-25 实测：10 个闲置 5 天的会话 ≈ 1.4 GB，
  // 再加 MCP 子进程约 3.2 GB）。这里每分钟扫一次：非忙碌、没有等用户点的扩展对话框、
  // 且超过阈值无任何活动 → 先 stopGraceful（会把工具结果落盘）再移除；会话文件不动，
  // 用户下次点回这个会话时 thread:open 会重新 spawn。
  const IDLE_RECLAIM_DEFAULT_MIN = 120;
  const idleReclaimMinutes = (): number => {
    const v = getConfig().idleReclaimMinutes;
    return typeof v === "number" && v >= 0 ? v : IDLE_RECLAIM_DEFAULT_MIN;
  };
  const sweepIdleBridges = (): void => {
    const minutes = idleReclaimMinutes();
    if (minutes <= 0) return;
    const cutoff = Date.now() - minutes * 60_000;
    for (const [id, h] of bridges) {
      if (h.busy || h.pendingExtUi > 0) continue;
      if (h.lastActivityAt > cutoff) continue;
      bridges.delete(id);
      void h.bridge.stopGraceful().catch((e: unknown) => {
        console.warn("[idle-reclaim] stop failed:", (e as Error)?.message || String(e));
      });
      send("pi:event", { threadId: id, event: { type: "thread_reclaimed" } });
    }
  };
  const idleSweepTimer = setInterval(sweepIdleBridges, 60_000);
  // Node 的 unref 让这个定时器不阻止进程退出（Electron 主进程里也保持安静）。
  idleSweepTimer.unref?.();
  app.once("before-quit", () => clearInterval(idleSweepTimer));
  systemNotifications = createSystemNotificationCenter(getWin);
  // 定时任务无人值守：结束/失败走系统通知。窗口在前台时 show() 内部直接抑制
  // （面板里的 toast 已经能看到），所以不需要在这里判前台。
  setAutomationNotifier((details) => systemNotifications?.notifyAutomationResult(details));
  // 回收上次崩溃留下的僵尸工作树登记（目录已丢失但 git worktree list 还记着）。
  try {
    pruneWorktrees();
  } catch (e) {
    console.warn('[automation] pruneWorktrees failed:', e);
  }
  // 后台检查应用更新（启动 30s 后 + 每 6h）——只发通知，不自动下载。
  // dev 实例查不到（not packaged），但启动也毫无意义，所以只在安装版启动。
  if (app.isPackaged) {
    startAppUpdateAutoCheck((status) => {
      const language = getConfig().language === "zh" ? "zh" : "en";
      systemNotifications?.notifyAppUpdate(status.latest || "", language);
    });
  }
  warmEnabled = true;

  // Long-task monitor: broadcast active transfers (extension installs,
  // Pi core / app update downloads) to the renderer's floating card.
  setTransferBroadcaster((list) => send("pi:transfers", list));
  ipcMain.handle("transfers:snapshot", () => getTransfers());
  ipcMain.handle("transfers:cancel", (_e, id: string) => cancelActiveTransfer(typeof id === "string" ? id : ""));

  // 后台 shell 任务：全局注册表归主进程，跨会话存活；shell 与交互会话一致。
  configureBackgroundTasks({
    outputDir: join(getConfigDir(), "background-tasks"),
    spawn: (command, cwd) => {
      const shell = prepareShellForSpawn(join(getAgentDir(), "settings.json"), cwd).shell;
      return spawnWithShell(shell, command, cwd);
    },
    // 自然结束（成功/失败）也告知模型：否则任务跑完对话是「死」的，
    // 用户不主动问就无从知道结果，模型也无法基于结果接力。
    onFinish: (info) => {
      queueTaskNotice(info, info.status === "completed" ? "completed" : "failed", info.exitCode, info.error);
    },
    // 跑中只有一种事件：模型自己声明的时限到了，任务已被终止。
    // 与 Claude Code 对齐（`tools-reference`「background time limit」）：
    // 进去告知后模型可自行用更长 timeout 重开；跑中不播报任何进度。
    onTimeout: (info, details) => queueTaskTimeout(info, details),
  });
  setBackgroundBroadcaster((list) => send("pi:background-tasks", list));
  ipcMain.handle("background:snapshot", () => getBackgroundTasks());
  ipcMain.handle("background:stop", (_e, id: string) => {
    const stopped = stopBackground(typeof id === "string" ? id : "");
    if (stopped) {
      const task = getBackgroundTasks().find((t) => t.id === id);
      if (task) queueTaskNotice(task, "stopped");
    }
    return stopped;
  });

  // Field diagnostics (renderer → file): low-frequency JSON lines for hunting
  // intermittent UI issues (see src/renderer/src/lib/diag-watch.ts).
  ipcMain.handle("diag:log", (_e, line: unknown) => {
    if (typeof line === "string" && line.length > 0 && line.length < 4096) appendDiagLog(line);
  });

  // P1-12: sync the autopilot with persisted pool/policy, then run recovery
  // probes at most once per configured interval while auto threads are open.
  autopilot.setConfig(getConfig().autoModels?.pool ?? [], getConfig().autoModels?.policy);
  let lastAutoRecoveryTick = 0;
  setInterval(() => {
    if (!autopilot.hasActiveThreads()) return;
    const intervalMs = (getConfig().autoModels?.policy?.recoveryIntervalMin ?? DEFAULT_POLICY.recoveryIntervalMin) * 60_000;
    if (Date.now() - lastAutoRecoveryTick < intervalMs) return;
    lastAutoRecoveryTick = Date.now();
    void autopilot.recoveryTick().catch(() => {});
  }, 60_000);
  // Pi TUI terminal sessions (interactive pi in a PTY, xterm.js in renderer).
  registerTuiIpc(ipcMain, send);
  // ---- remote companion backend -----------------------------------------
  // The remote surface is deliberately built beside the existing renderer IPC
  // rather than exposing renderer channels to the network. It receives only
  // opaque project/thread ids and calls the same PiBridge registry used by the
  // desktop UI.
  const remoteIdentity = loadOrCreateIdentity(getConfigDir());
  const remoteDrafts = new Map<string, { cwd: string; projectId: string; name?: string; permission: PermissionLevel; sessionFile?: string; localId?: string }>();
  const remoteLocalToId = new Map<string, string>();
  const remoteEventHub = new RemoteEventHub();

  /**
   * 会话配置变更的统一广播口（permission / model / taskMode / thinkingLevel）。
   *
   * 手机走 remoteEventHub，桌面 renderer 走 IPC —— 两条通道必须绑在一起：
   * 2026-09-15 的「手机改成沙盒、桌面 pill 还显示完整」就是只推了一侧。
   * 新增配置项时只改这一处（以及 pi:thread-config-changed 的消费端）。
   */
  const publishThreadConfigChange = (
    target: { remoteThreadId?: string | null; sessionFile?: string | null },
    patch: ThreadConfigPatch,
    origin: ConfigChangeOrigin,
  ) => {
    const built = buildConfigPatch(patch);
    if (!built) return;
    // 广播里补上模型显示名：客户端 pill 只认 name，缺了就显示裸 id（2026-10-19 复现：
    // 每次回合结束 publishThreadContextUsage 推一次 {provider,id}，pill 就退回 id）。
    if (built.model) built.model = modelWithName(built.model);
    // 模型选择要落盘：pi 进程重生后会回到全局默认模型（settings.json），
    // 不记这一层就会出现「明明选了 4.1，重开/切回来 pill 显示别的」。
    if (built.model !== undefined) {
      writeModelIntent(threadThinkingKey(target.sessionFile ?? target.remoteThreadId ?? null), built.model);
    }
    if (target.remoteThreadId) {
      // 手机协议只懂两档权限（sandbox|full）；桌面渲染器要真实档位（含只读/严格）。
      const wire = { ...built };
      if (wire.permission) wire.permission = toRemotePermission(wire.permission) as ThreadConfigPatch["permission"];
      remoteEventHub.publish(target.remoteThreadId, { kind: "config_changed", data: { ...wire, origin } });
    }
    send("pi:thread-config-changed", {
      remoteThreadId: target.remoteThreadId ?? undefined,
      sessionFile: target.sessionFile ?? undefined,
      patch: built,
      origin,
    });
  };

  /**
   * 切模型 + 思考等级复位的统一入口（桌面与手机都走这里）。
   *
   * pi 在 `set_model` 时会按新模型的 `thinkingLevelMap` **夹紧**当前档位，而且
   * 切回来也不恢复（本机实测 1.2.0：high → 切到另一模型变 low → 切回来仍是 low）。
   * 这里用 config.threadThinking 记下的「用户本意」把它复位回去；本意不被新模型
   * 支持时接受夹紧结果、给出 `downgraded` 让界面提示一次，**本意保留**以便下次
   * 切回支持的模型时自动恢复。规则本体见 `src/shared/thinking-levels.ts`。
   */
  const applyModelSwitchWithThinking = async (
    target: { remoteThreadId?: string | null; sessionFile?: string | null },
    handle: BridgeHandle,
    provider: string,
    modelId: string,
    origin: ConfigChangeOrigin,
  ): Promise<{
    model: unknown;
    thinkingLevel: string | null;
    downgraded: { from: string; to: string } | null;
  }> => {
    const model = await handle.bridge.setModel(provider, modelId);
    const state: any = await handle.bridge.getState().catch(() => null);
    const levels = await bridgeThinkingLevels(handle.bridge);
    const intent = readThinkingIntent(threadThinkingKey(handle.getId() || target.sessionFile || ""));
    const plan = planThinkingAfterModelSwitch({ intent, clamped: state?.thinkingLevel ?? null, levels });
    let effective = plan.effective;
    if (plan.restore) {
      try {
        await handle.bridge.setThinkingLevel(plan.restore);
        const after: any = await handle.bridge.getState().catch(() => null);
        effective = after?.thinkingLevel ?? plan.restore;
      } catch {
        // 复位失败就接受 pi 的夹紧结果——别把切模型整个拖失败。
      }
    }
    publishThreadConfigChange(
      target,
      { model: { provider, id: modelId }, ...(effective ? { thinkingLevel: effective } : {}) },
      origin,
    );
    return {
      model,
      thinkingLevel: effective,
      downgraded:
        intent && effective && effective !== intent && !isThinkingLevelAllowed(intent, levels)
          ? { from: intent, to: effective }
          : null,
    };
  };

  /**
   * 上下文用量广播（手机侧 chip/面板 + 压缩按钮的状态源）。
   *
   * 为什么用事件而不是让手机轮询：桌面端是 15s 轮询（自己读 get_session_stats），
   * 手机走 relay 轮询太贵；用量只在「回合结束」和「压缩结束」两个时刻变化，
   * 由主机在这两处推一次即可，且与 config_changed 共用 remoteEventHub 通道。
   */
  const publishThreadContextUsage = async (localId: string): Promise<void> => {
    try {
      const sessionFile = localId.endsWith(".jsonl") ? localId : null;
      const remoteThreadId = sessionFile ? remoteIdForSessionHook?.(sessionFile) : null;
      if (!remoteThreadId) {
        appendDiagLog(`ctx-usage skip local=${localId.slice(-20)} reason=no-remote-id`);
        return;
      }
      // 模型补推**必须先于 usage 的早退**：冷启动 / 新会话经常还没有 stats，早退会把模型
      // 补推一起吞掉 → 手机 chip 停在磁盘快照里的旧模型，要手动刷新才同步
      // （2026-09-25 真机：「每次完全重启显示的还是要之前配置的模型」的根因）。
      // 桥已就绪，getState 很便宜。
      let model: { provider: string; id: string } | null = null;
      try {
        const st: any = await bridges.get(localId)?.bridge.getState();
        if (st?.model && typeof st.model.id === "string") {
          model = modelWithName({ provider: String(st.model.provider ?? ""), id: st.model.id, ...(typeof st.model.name === "string" ? { name: st.model.name } : {}) });
        }
      } catch {
        /* 取不到保持 null，手机端维持原值 */
      }
      // 模型与用量无关，走 config_changed（与桌面/agent 切模型的广播同一条通道）；
      // 「没有 stats」不该连坐模型，否则就是「重启后要刷一下」的那个洞。
      if (model) publishThreadConfigChange({ remoteThreadId, sessionFile }, { model }, "agent");
      const usage = await threadContextUsage(localId, compactionEstimates.get(localId) ?? null);
      if (!usage) {
        appendDiagLog(`ctx-usage skip local=${localId.slice(-20)} reason=no-stats model=${model?.id ?? "-"}`);
        return;
      }
      appendDiagLog(
        `ctx-usage push remote=${remoteThreadId.slice(0, 12)} tokens=${usage.tokens ?? "null"} window=${usage.contextWindow} pct=${usage.percent ?? "null"} est=${usage.estimatedTokens ?? "-"} model=${model?.id ?? "-"}`,
      );
      remoteEventHub.publish(remoteThreadId, { kind: "context_usage", data: { ...usage, ...(model ? { model } : {}) } });
    } catch (error) {
      // 手机上少一个数字不值得打断回合——静默失败，下次事件再试。
      appendDiagLog(`ctx-usage error local=${localId.slice(-20)} ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // applyAgentModeSwitch / autopilot 是模块级函数，拿不到上面的闭包 —— 与
  // sendToRenderer 同样的做法：注册时把广播口挂到模块变量上。
  publishThreadConfigChangeHook = publishThreadConfigChange;
  publishThreadContextUsageHook = (localId) => {
    void publishThreadContextUsage(localId);
  };
  remoteIdForSessionHook = (sessionFile) => remoteIdForSession(sessionFile);

  /** sessionFile → 手机侧 threadId（与 publishRemotePermissionChanged 同一套映射）。 */
  const remoteIdForSession = (sessionFile?: string | null): string | null => {
    if (!sessionFile) return null;
    const mapped =
      remoteLocalToId.get(sessionFile) ||
      (sessionFile.includes("\\") || sessionFile.includes("/") ? remoteThreadId(sessionFile) : "");
    return mapped || null;
  };

  /**
   * 本地桥 id → 手机侧 threadId（宽容版，供「桌面操作要广播给手机」这类场景用）。
   *
   * `remoteIdForSession` 只处理会话文件路径；但渲染层在很多 IPC 里传的是
   * **临时/草稿 id** 或尚未落盘的会话，直接用它只能拿到 null（2026-11-04：
   * 桌面批准后手机端卡片不消失，就是因为广播根本没发出去）。这里依次试：
   *   ① 作为 sessionFile 走正式映射；
   *   ② 本身已经是远端 id（形如 `thread-…` / `draft-…`）；
   *   ③ 扫 remoteLocalToId 找值等于它的项（反向查）。
   */
  const resolveRemoteIdForLocal = (localId?: string | null): string | null => {
    const id = String(localId || "");
    if (!id) return null;
    const direct = remoteIdForSession(id);
    if (direct) return direct;
    // 已经是远端 id（远端 id 不会是文件路径）。
    if (!id.includes("\\") && !id.includes("/") && /^(?:thread|draft)-/.test(id)) return id;
    // 反向查：某些调用方传的就是 remoteId，但登记在 remoteLocalToId 的**值**里。
    for (const value of remoteLocalToId.values()) {
      if (value === id) return id;
    }
    return null;
  };

  /** 手机端的任务模式列表：与桌面下拉同源（normalizeTaskModes），只带展示元数据。 */
  const remoteModeOptions = (): RemoteTaskModeOption[] => {
    const cfg = getConfig();
    const language: "zh" | "en" = cfg.language === "en" ? "en" : "zh";
    return normalizeTaskModes(cfg.taskModes, language).map((mode) => ({
      id: mode.id,
      name: taskModeName(mode, language),
      summary: taskModeSummary(mode, language),
      ...(mode.permission ? { permission: mode.permission } : {}),
      ...(mode.thinking ? { thinking: mode.thinking } : {}),
      ...(mode.enforce ? { enforce: mode.enforce } : {}),
    }));
  };
  const remoteUiRequests = new Map<string, { threadId: string; localId: string }>();

  /**
   * `mpi_attach_file` 入库的附件（按 sessionFile 小写归口）。
   *
   * 为什么主进程自己要记一份（2026-11-04）：以前引用只存在于**工具结果文本**里，
   * 模型就学会了把它抄进回答（手机端反复露出 `<file …/>` XML）。现在回执不再带
   * 标记语法，附件改由主进程在 ingest 时直接登记到这里，快照生成时优先取它
   * （tool 结果文本那条仍保留作兜底：老会话里的引用还在文本里）。
   */
  const attachFileStored = new Map<string, Array<{ name: string; abs: string; size: number; label: string; at: number }>>();
  /**
   * 台账兜底补卡的「新鲜度」阈值（10 分钟）。
   *
   * 只在「工具调用 → 快照生成」之间发生过重启、内存台账丢了这类**刚刚发生**的场景里补卡；
   * 更早的附件属于历史（历史在会话 JSONL 里），不能再补到最新一轮上——否则老附件会
   * 凭空反复出现在当前对话里（2026-11-06 真机：「附件还是会乱出来，我也没让它发」）。
   */
  const FALLBACK_FRESH_MS = 10 * 60_000;
  let remoteProjectsCache: { expiresAt: number; value: ProjectSummary[] } | null = null;
  let remoteProjectsLoad: Promise<ProjectSummary[]> | null = null;
  const invalidateRemoteProjects = () => {
    remoteProjectsCache = null;
  };

  const remoteProjectId = (cwd: string) => opaqueId(remoteIdentity.hmacSecret, `project:${resolve(cwd).toLowerCase()}`);
  const remoteThreadId = (file: string) => opaqueId(remoteIdentity.hmacSecret, `thread:${resolve(file).toLowerCase()}`);

  function remoteText(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((block: any) => (block?.type === "text" ? String(block.text || "") : "")).filter(Boolean).join("\n");
  }

  const REMOTE_FILE_TOOL = /(?:^|[_-])(write|edit|create|save|export|apply[_-]?patch)(?:[_-]|$)/i;
  const REMOTE_COMMAND_TOOL = /(?:^|[_-])(bash|shell|exec|execute|command|run|python)(?:[_-]|$)/i;
  const REMOTE_OUTPUT_EXTENSIONS = "html?|pdf|csv|xlsx?|docx|pptx|json|md|txt|xml|svg|png|jpe?g|gif|webp|zip|tar|gz|mp4|webm|py|js|jsx|ts|tsx|css";
  const REMOTE_ABSOLUTE_OUTPUT_PATH = new RegExp(
    String.raw`(?:[a-zA-Z]:[\\/]|/[a-zA-Z]/)[^"'<>\r\n|?*]+?\.(?:${REMOTE_OUTPUT_EXTENSIONS})`,
    "gi",
  );
  const REMOTE_QUOTED_OUTPUT_PATH = new RegExp(
    String.raw`["']([^"'<>\r\n|?*]+?\.(?:${REMOTE_OUTPUT_EXTENSIONS}))["']`,
    "gi",
  );
  const REMOTE_SIMPLE_OUTPUT_PATH = new RegExp(
    String.raw`(?:^|[\s(])((?:\.{0,2}[\\/])?[\w\u3400-\u9fff@().+ -]+(?:[\\/][\w\u3400-\u9fff@().+ -]+)*\.(?:${REMOTE_OUTPUT_EXTENSIONS}))(?=$|[\s,.;:!?])`,
    "gi",
  );

  function remoteCleanPath(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const cleaned = value.trim().replace(/^["']|["']$/g, "");
    return cleaned || null;
  }

  function remotePathFromArgs(args: unknown): string | null {
    if (typeof args === "string") {
      try {
        return remotePathFromArgs(JSON.parse(args));
      } catch {
        return null;
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    const record = args as Record<string, unknown>;
    for (const key of ["path", "filePath", "file_path", "filename", "file"]) {
      const path = remoteCleanPath(record[key]);
      if (path) return path;
    }
    return null;
  }

  function remoteToolName(value: unknown): string {
    return String(value || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase();
  }

  function remoteIsFileTool(value: unknown): boolean {
    return REMOTE_FILE_TOOL.test(remoteToolName(value));
  }

  function remoteIsCommandTool(value: unknown): boolean {
    return REMOTE_COMMAND_TOOL.test(remoteToolName(value));
  }

  function remoteRelativeArtifactPath(rawPath: string, cwd: string): string | null {
    const root = resolve(cwd);
    const absolute = /^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith("\\\\") || isAbsolute(rawPath)
      ? resolve(rawPath)
      : resolve(root, rawPath);
    const relativePath = relative(root, absolute);
    if (!relativePath || isAbsolute(relativePath) || relativePath === ".." || relativePath.startsWith(`..${sep}`)) return null;
    const normalized = relativePath.replace(/\\/g, "/");
    if (!normalized || normalized.length > 1_000 || normalized.split("/").includes("..")) return null;
    if (!existsSync(absolute)) return null;
    return normalized;
  }

  function remoteArtifactFromPath(rawPath: string, cwd: string, action: RemoteFileArtifact["action"]): RemoteFileArtifact | null {
    const path = remoteRelativeArtifactPath(rawPath, cwd);
    if (!path) return null;
    const name = basename(path);
    return {
      name: name.slice(0, 260),
      path,
      ext: extname(name).toLowerCase().slice(0, 12),
      action,
    };
  }

  function remoteOutputPathsFromText(text: string): string[] {
    const paths: string[] = [];
    REMOTE_ABSOLUTE_OUTPUT_PATH.lastIndex = 0;
    REMOTE_QUOTED_OUTPUT_PATH.lastIndex = 0;
    REMOTE_SIMPLE_OUTPUT_PATH.lastIndex = 0;
    for (const match of text.matchAll(REMOTE_ABSOLUTE_OUTPUT_PATH)) paths.push(match[0]);
    for (const match of text.matchAll(REMOTE_QUOTED_OUTPUT_PATH)) paths.push(match[1]);
    for (const match of text.matchAll(REMOTE_SIMPLE_OUTPUT_PATH)) paths.push(match[1]);
    return paths;
  }

  function remoteArtifactsByMessage(messages: any[], cwd: string): Map<number, RemoteFileArtifact[]> {
    const toolCalls = new Map<string, { name: string; args: unknown }>();
    const toolResults = new Map<string, { text: string; isError: boolean }>();
    for (const message of messages || []) {
      if (message?.role === "assistant" && Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block?.type !== "toolCall" || typeof block.id !== "string") continue;
          toolCalls.set(block.id, { name: String(block.name || ""), args: block.arguments });
        }
      }
      if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
        toolResults.set(message.toolCallId, {
          text: remoteText(message.content),
          isError: !!message.isError,
        });
      }
    }

    const result = new Map<number, RemoteFileArtifact[]>();
    const round = new Map<string, RemoteFileArtifact>();
    let lastAssistantIndex = -1;
    // A tool round can contain several assistant messages: thinking, one or
    // more tool calls, and finally the user-facing answer. Keep the output on
    // that final visible answer so mobile renders it directly after the text.
    let lastReplyIndex = -1;
    const addToRound = (rawPath: string, action: RemoteFileArtifact["action"]) => {
      const artifact = remoteArtifactFromPath(rawPath, cwd, action);
      if (!artifact) return;
      const key = artifact.path.toLowerCase();
      const previous = round.get(key);
      round.set(key, previous
        ? { ...artifact, action: previous.action === "created" ? "created" : artifact.action }
        : artifact);
    };
    const flushRound = () => {
      const targetIndex = lastReplyIndex >= 0 ? lastReplyIndex : lastAssistantIndex;
      if (targetIndex < 0 || round.size === 0) return;
      result.set(targetIndex, [...round.values()]);
      round.clear();
    };

    for (let index = 0; index < (messages || []).length; index += 1) {
      const message = messages[index];
      if (message?.role === "user") {
        flushRound();
        lastAssistantIndex = -1;
        lastReplyIndex = -1;
        continue;
      }
      if (message?.role !== "assistant") continue;
      lastAssistantIndex = index;
      const hasToolCall = Array.isArray(message.content) && message.content.some((block: any) => block?.type === "toolCall");
      if (remoteText(message.content).trim() && !hasToolCall) lastReplyIndex = index;
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.type !== "toolCall" || typeof block.id !== "string") continue;
        const call = toolCalls.get(block.id);
        const toolResult = toolResults.get(block.id);
        if (!call || toolResult?.isError) continue;
        const toolName = remoteToolName(call.name);
        if (remoteIsFileTool(toolName)) {
          // Some Pi versions expose the arguments on the collected call and
          // others only retain them on the content block. Accept both forms.
          const rawPath = remotePathFromArgs(call.args) || remotePathFromArgs(block.arguments);
          if (rawPath) addToRound(rawPath, /edit|patch|replace|update/i.test(toolName) ? "updated" : "created");
        }
        if (remoteIsCommandTool(toolName) && toolResult?.text) {
          for (const rawPath of remoteOutputPathsFromText(toolResult.text)) addToRound(rawPath, "created");
        }
      }
    }
    flushRound();
    return result;
  }

  function remoteSafeString(value: string, maskPaths = true): string {
    let out = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
    if (maskPaths) out = redactRemotePaths(out);
    return out.slice(0, 100_000);
  }

  function modelArray(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object" && Array.isArray((value as any).models)) {
      return (value as any).models;
    }
    return [];
  }

  function remoteModelOptions(value: unknown): RemoteModelOption[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const options: RemoteModelOption[] = [];
    for (const item of value.slice(0, 200)) {
      if (!item || typeof item !== "object") continue;
      const provider = String((item as any).provider || "").trim().slice(0, 160);
      const id = String((item as any).id || "").trim().slice(0, 240);
      if (!provider || !id) continue;
      const key = `${provider}\u0000${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const option: RemoteModelOption = { provider, id };
      if (typeof (item as any).name === "string" && (item as any).name.trim()) {
        option.name = remoteSafeString((item as any).name.trim()).slice(0, 180);
      }
      if (typeof (item as any).reasoning === "boolean") option.reasoning = (item as any).reasoning;
      options.push(option);
    }
    return options;
  }

  function configuredRemoteModelOptions(): RemoteModelOption[] {
    try {
      const configured = readModelsFile();
      const entries = Object.entries(configured.providers || {}).flatMap(([provider, definition]) =>
        (definition.models || []).map((model: any) => ({ ...model, provider })),
      );
      return remoteModelOptions(entries);
    } catch {
      return [];
    }
  }

  /**
   * 模型显示名解析（2026-10-19）。
   *
   * 会话文件里只存裸 id（`"model":"deepseek-flash"`），而 `name`（如 “DeepSeek V4.1 Flash”）
   * 只在 pi 运行时的模型对象里。冷会话（桥没开）走磁盘快照时只能拿到 `{provider,id}`，
   * 界面就只能显示 id。这里按 provider+id 在「pi 报过的模型 + models.json 配置」里补 name。
   */
  function modelNameFromCatalog(provider?: string | null, id?: string | null): string | null {
    if (!id) return null;
    const candidates = [
      ...(Array.isArray(lastKnownPiModels) ? lastKnownPiModels : []),
      ...configuredRemoteModelOptions(),
    ] as any[];
    const hit = candidates.find(
      (m) => m && String(m.id || "") === String(id) && (!provider || String(m.provider || "") === String(provider)),
    );
    const name = typeof hit?.name === "string" ? hit.name.trim() : "";
    // name 与 id 相同时（如 deepseek-v4-flash）不必多存一个字段。
    return name && name !== id ? name : null;
  }

  /** 给 `{provider,id}` 补上显示名；已有 name 或查不到就原样返回。 */
  function modelWithName<T extends { provider?: string; id?: string; name?: string } | null | undefined>(model: T): T {
    if (!model?.id || model.name) return model;
    const name = modelNameFromCatalog(model.provider, model.id);
    return name ? ({ ...model, name } as T) : model;
  }

  function remoteSkills(value: unknown, cwd: string): RemoteSkill[] {
    const skills: RemoteSkill[] = [];
    const seen = new Set<string>();
    const add = (rawName: unknown, description?: unknown) => {
      const raw = String(rawName || "").trim().replace(/^\/+/, "");
      const withoutPrefix = raw.replace(/^skill:/i, "");
      // Slash invocations are a single safe token. Never forward a path,
      // shell fragment, or arbitrary command text to the phone.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(withoutPrefix)) return;
      const command = `skill:${withoutPrefix}`;
      if (seen.has(command)) return;
      seen.add(command);
      const skill: RemoteSkill = { name: withoutPrefix, command };
      if (typeof description === "string" && description.trim()) {
        skill.description = remoteSafeString(description.trim()).slice(0, 600);
      }
      skills.push(skill);
    };

    if (Array.isArray(value)) {
      for (const item of value.slice(0, 300)) {
        if (!item || typeof item !== "object" || (item as any).source !== "skill") continue;
        add((item as any).name, (item as any).description);
      }
    }
    // Keep the list useful even when an older Pi RPC omits skill commands.
    for (const skill of listSkills(cwd).slice(0, 300)) {
      if (skill.enabled) add(skill.name, skill.description);
    }
    return skills.slice(0, 200);
  }

  // File mtime values on Windows can contain fractional milliseconds. The
  // versioned remote protocol exposes timestamps as integer milliseconds so
  // Kotlin Long decoders and other strict clients receive stable values.
  function remoteTimestamp(value: unknown): number {
    const timestamp = typeof value === "number" ? value : Number(value);
    return Number.isFinite(timestamp) ? Math.trunc(timestamp) : 0;
  }

  /**
 * 实时事件里把视频附件补成占了块。
 *
 * 背景（2026-09-28 真机）：事件通道会把视频引用从文本里剥掉（防大帧/防气泡里露出标签），
 * 但客户端**需要知道“这条消息里有视频”**——手机端就靠这个去补一次快照（它只对 image 块
 * 触发补拉，所以视频拿不到本体会一直不可见，装新包也没用）。
 *
 * 只做浅拷贝，绝不改原事件对象：渲染层广播用的是同一个对象。
 */
function withVideoMarkers<T extends Record<string, any>>(event: T): T {
  const message = event?.message;
  if (!message || (message.role !== "user" && message.role !== "assistant")) return event;
  const raw = message.content;
  const parts: any[] | null = typeof raw === "string" ? [{ type: "text", text: raw }] : Array.isArray(raw) ? raw : null;
  if (!parts) return event;
  const refs: Array<{ name: string; path: string }> = [];
  /** 从 tool 回执里解出来的附件元数据（`mpi_attachment`，2026-11-04）。 */
  const attachMarkers: Array<{ name: string; label: string; size?: number }> = [];
  const next = parts.map((part: any) => {
    if (part?.type !== "text" || typeof part.text !== "string") return part;
    const split = splitVideoRefs(part.text);
    // 回执里的 `{"mpi_attachment":…}` 元数据也在这里转成占位块。
    // 为什么不靠快照：快照只在（重）订阅时生成，而工具调用是**回合中的事件**——
    // 2026-11-04 真机：实时事件流里没有 file 块，客户端就不去补拉，卡片一直不出来；
    // 直到手动切走再切回（触发快照）才出现。给个占位块就能让它立即补拉。
    const meta = parseAttachMetaLine(part.text);
    if (meta) attachMarkers.push(meta);
    if (!split.refs.length) {
      return meta ? { ...part, text: stripAttachMetaText(part.text) } : part;
    }
    refs.push(...split.refs);
    return { ...part, text: stripAttachMetaText(split.text) };
  });
  const assistantMarkers = attachMarkers.map((meta) => ({
    type: "file",
    omitted: true,
    name: meta.name,
    label: meta.label,
    mimeType: guessMimeType(meta.name, meta.label),
    ...(meta.size ? { size: meta.size } : {}),
  }));
  if (!refs.length && !assistantMarkers.length) return event;
  // 占位块只对**用户**消息有意义（客户端据此补拉快照）。
  //
  // 助手消息（2026-11-04 真机）：agent 可能把 `<file … attach="media" … />` **原文**写进
  // 自己的回复（`mpi_attach_file` 的说明就要求它把引用原样贴出来）。事件通道以前只剥
  // 用户消息，于是手机端把整段 XML 当正文画了出来。助手这边只需要**剥掉**；
  // 但 `mpi_attachment` 元数据要转成 file 占位块——客户端靠它去补拉快照拿真块。
  if (message.role === "assistant") {
    return {
      ...event,
      message: { ...message, content: [...next, ...assistantMarkers] },
    } as T;
  }
  return {
    ...event,
    message: {
      ...message,
      content: [
        ...next,
        ...refs.map((ref) => ({ type: "video", omitted: true, mimeType: videoMimeForPath(ref.path), name: ref.name })),
      ],
    },
  } as T;
}

/** 事件通道版：从一段文本里解出 `mpi_attachment` 元数据（与 remoteMessages 里同口径）。 */
function parseAttachMetaLine(text: string): { name: string; label: string; size?: number } | null {
  if (!text.includes("mpi_attachment")) return null;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(trimmed) as any;
      const meta = parsed?.mpi_attachment;
      if (!meta || typeof meta.name !== "string" || !meta.name) continue;
      return {
        name: String(meta.name),
        label: String(meta.label || meta.name),
        ...(typeof meta.size === "number" && meta.size > 0 ? { size: Math.floor(meta.size) } : {}),
      };
    } catch {
      /* 不是我们那一行 */
    }
  }
  return null;
}

/** 把 `mpi_attachment` 那行 JSON 从文本里剔掉（工具行不该显示它）。 */
function stripAttachMetaText(text: string): string {
  if (!text.includes("mpi_attachment")) return text;
  return text
    .split("\n")
    .filter((line) => !(line.trim().startsWith("{") && line.includes("mpi_attachment")))
    .join("\n")
    .trim();
}

function remoteSafeEventValue(value: unknown, depth = 0, maskPaths = true): unknown {
    if (depth > 4 || value === null || typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "string") return remoteSafeString(splitVideoRefs(value).text, maskPaths);
    if (Array.isArray(value)) return value.slice(0, 50).map((item) => remoteSafeEventValue(item, depth + 1, maskPaths));
    if (!value || typeof value !== "object") return undefined;
    // 图片块：事件通道不做大图搬运。base64 会被 remoteSafeString 截成 100k 坏数据，
    // 手机端解析失败会渲染成「图片无法显示」（真机反馈）。事件里只留 mimeType，
    // 图片本体走快照（remoteMessages 有 400k 预算，不截断）。
    if ((value as any).type === "image") {
      return typeof (value as any).mimeType === "string"
        ? { type: "image", mimeType: (value as any).mimeType, omitted: true }
        : { type: "image", omitted: true };
    }
    const blocked = /(?:^|)(?:cwd|path|file|absolute|command|args|arguments|env|secret|token|authorization|credential|input)$/i;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (blocked.test(key)) continue;
      const safe = remoteSafeEventValue(item, depth + 1, maskPaths);
      if (safe !== undefined) output[key] = safe;
    }
    return output;
  }

  function remoteUiRequest(request: any): Record<string, unknown> | null {
    const method = typeof request?.method === "string" ? request.method : "";
    // These are fire-and-forget renderer UI updates, not remote approval
    // prompts. Forwarding setStatus/setWidget as a dialog makes the Android
    // client show an empty modal titled "setStatus" and blocks the thread.
    // The remote client currently supports only actionable responses.
    if (!(method === "confirm" || method === "select" || method === "input")) return null;
    // diff：§4.5 write/edit 审批的 unified diff（approval-diff.ts 附加）。
    const allowed = ["id", "method", "title", "message", "options", "placeholder", "prefill", "notifyType", "timeout", "diff"];
    const result: Record<string, unknown> = {};
    for (const key of allowed) {
      if (request[key] === undefined) continue;
      result[key] = remoteSafeEventValue(request[key]);
    }
    return result;
  }

  /**
   * 内联图的后台落库队列（见 remote/image-ingest.ts 的模块注释）。
   *
   * 快照（同步）只做一次 sha256 查表：命中 → key 当次就能用；没命中 → 入队，
   * 本轮仍走老路径（内联缩略图）。队列逐张落库并生成 thumb/LQIP，下次快照自然切到新路径。
   * 这样 30 张 ComfyUI 产物不会把主进程卡 1–2 秒。
   */
  const imageIngest = new ImageIngestQueue({
    store: ({ bytes, mimeType, label }) => {
      const stored = storeObject({ bytes, mime: mimeType ?? undefined, label: label || "图片" });
      if (!stored?.name) return null;
      const derived = storeImageVariants(stored.name, bytes, mimeType);
      return { key: stored.name, thumbName: derived.thumbName, lqipName: derived.lqipName };
    },
    log: appendDiagLog,
  });

  function remoteMessages(
    messages: any[],
    cwd: string,
    sessionFile?: string,
    options: { imageKeys?: boolean; threadId?: string } = {},
  ): RemoteMessage[] {    // Keep the initial history response well below the SCTP data-channel
    // message budget. `text` remains available for previews and compatibility,
    // while text blocks preserve the actual thinking/tool/reply order in the
    // mobile renderer.
    // 每个快照里图片（缩略图 / 内联小原图）的总预算。
    // 2026-10-10：400KB → 900KB —— 手机端缩略图从 640px/150KB 提到 960px/220KB 后，
    // 旧预算一张图就吃光了，同屏后面的图会直接没有画面。再往上要慎重：
    // 快照是每次刷新都要传的，预算是「刷新速度 ↔ 图片清晰度」的直接互换。
    //
    // 2026-11-06：900KB → 240KB，并且**只给最近的消息**上图片（见 IMAGE_RECENT_MESSAGES）。
    // 真机一次全量快照 encoded=1.18MB，大头是历史图片的 base64：手机要整帧解析 + 逐张解码。
    // 图片是「会滚走的旧内容」——保留最近一段即可，更早的仍可点开按需拉（块里带 key 时不丢链接）。
    let imageBudget = 240_000;
    /** 本次快照的新路径命中/入队统计（诊断用，汇总成一行日志）。 */
    let imageKeysHit = 0;
    let imageKeysEnqueued = 0;
    /** 只有「最近这么多条消息」里的图片才随快照下发（更早的省掉，避免每次刷新都传历史图）。 */
    const IMAGE_RECENT_MESSAGES = 12;
    /**
     * 读缩略图并转 base64（P3）；读不到 → null（调用方回落到「内联小原图」那条老路）。
     *
     * 缩略图是主机自己在收到图片时落盘的（`<key>.thumb.jpg`，见 resolveKeyedImages），
     * 所以这里只是一次本地读盘，不涉及网络。
     */
    /**
     * pi 消息里的图片 base64（可能是裸串，也可能带 `data:image/png;base64,` 前缀）→ 字节。
     * 用于把 agent 产出的图片落进对象库（它没有附件引用，拿不到现成的 key）。
     */
    const decodeInlineImage = (data: string): { bytes: Buffer; mime: string | null } | null => {
      const raw = data.trim();
      if (!raw) return null;
      const comma = raw.startsWith("data:") ? raw.indexOf(",") : -1;
      const meta = comma > 0 ? raw.slice(5, comma) : "";
      const base64 = comma > 0 ? raw.slice(comma + 1) : raw;
      const mime = meta.split(";")[0] || null;
      try {
        const bytes = Buffer.from(base64, "base64");
        return bytes.length > 0 ? { bytes, mime } : null;
      } catch {
        return null;
      }
    };

    const readThumbnailBase64 = (name: string): string | null => {
      try {
        const abs = resolveChatAttachment(name);
        if (!abs) return null;
        return readFileSync(abs).toString("base64");
      } catch {
        return null;
      }
    };
    /**
     * 附件元数据（`mpi_attachment` / 台账）→ 快照块。
     *
     * 图片要**内联缩略图**：手机上图片是直接看到的，而 file 卡得点开下载（2026-11-04 用户要求）。
     * 缩略图由 ensureAttachImageThumb 在入库时生成；这里只读盘取 base64，取不到就退回 file 卡
     * （宁可少一张内联图，也不要一个空白块）。
     */
    const attachBlockForMeta = (meta: { name: string; label?: string; size?: number }): RemoteBlock => {
      const mime = objectMeta(meta.name)?.mime || guessMimeType(meta.name, meta.label);
      const plan = attachBlockPlan(meta, mime);
      const named = { name: meta.name, mimeType: plan.mimeType, ...(meta.label ? { label: meta.label } : {}) };
      if (plan.type === "image") {
        const thumb = readThumbnailBase64(thumbNameFor(meta.name));
        if (thumb) {
          return { type: "image", data: thumb, mimeType: "image/jpeg", key: meta.name, ...(meta.label ? { label: meta.label } : {}) };
        }
        return { type: "file", ...named, ...(meta.size ? { size: meta.size } : {}), omitted: true };
      }
      return { type: plan.type, ...named, ...(meta.size ? { size: meta.size } : {}), omitted: true };
    };

    // 手机端「往上拉不动」的根因就是这里的 -80：更早的消息根本没下发。
    // 注意 source 是**原始 pi 条目**（含 toolResult），与用户看到的会话条目不是
    // 一回事（2026-09-16 取证：400 原始条目 → 17 条会话消息）。这里只控制解析
    // 成本，「能拉多远」由 capRenderedHistory + 字节预算决定。
    const source = (messages || []).slice(-MAX_REMOTE_RAW_MESSAGES);
    const artifactsByMessage = remoteArtifactsByMessage(source, cwd);
    type RemoteBlock = NonNullable<RemoteMessage["blocks"]>[number];
    const toolResults = new Map<string, { text: string; isError: boolean }>();
    const toolCallIds = new Set<string>();
    for (const message of source) {
      if (message?.role === "assistant" && Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block?.type === "toolCall" && typeof block.id === "string") toolCallIds.add(block.id);
        }
      }
      if (message?.role === "toolResult" && typeof message.toolCallId === "string") {
        toolResults.set(message.toolCallId, {
          text: remoteText(message.content).slice(0, 12_000),
          isError: !!message.isError,
        });
      }
    }

    /**
     * 本次快照里从**工具结果**剥出来的媒体引用（`mpi_attach_file` 走的这条）。
     *
     * 为什么单独攒：`blocksFor` 是纯映射，不知道自己要成“本轮”的附件；而引用要
     * 变成 `file` 块必须与消息正文里的那批走**同一套** kind 分发（见 remoteMessages
     * 里 mediaBlocks 的构造）。所以先攒、随消息一块交给调用方处理。
     */
    const toolMediaRefs: MediaRef[] = [];

    /**
     * 从 tool 结果里解出来的附件元数据（`mpi_attach_file` 的新回执格式）。
     *
     * 回执形如：`Sent "x.docx" into this conversation...\n{"mpi_attachment":{"name":"<sha256>","label":"x.docx","size":123}}`。
     * 模型**不会**转述这段 JSON（它没被要求贴任何东西），但主机能可靠地拿到它——
     * 而且与工具调用同行到达，不受异步入库的时序影响。
     */
    const toolAttachMetas: Array<{ name: string; label: string; size?: number }> = [];

    /** 解析回执里的 `mpi_attachment` 行；没有/解不动 → null。 */
    function parseAttachMeta(text: unknown): { name: string; label: string; size?: number } | null {
      if (typeof text !== "string" || !text.includes("mpi_attachment")) return null;
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(trimmed) as any;
          const meta = parsed?.mpi_attachment;
          if (!meta || typeof meta.name !== "string" || !meta.name) continue;
          return {
            name: String(meta.name),
            label: String(meta.label || meta.name),
            ...(typeof meta.size === "number" && meta.size > 0 ? { size: Math.floor(meta.size) } : {}),
          };
        } catch {
          // 不是我们那一行（模型可能在正文里写了别的 JSON）→ 继续找。
        }
      }
      return null;
    }

    /** 把回执里的 JSON 元数据行剔掉（别让它占工具行的位置）。 */
    function stripAttachMetaLine(text: unknown): string {
      if (typeof text !== "string" || !text.includes("mpi_attachment")) return String(text || "");
      return text
        .split("\n")
        .filter((line) => !line.trim().startsWith("{") || !line.includes("mpi_attachment"))
        .join("\n")
        .trim();
    }

    const blocksFor = (message: any, imageRefs: MediaRef[] = [], messageIndex = -1): RemoteBlock[] => {
      if (typeof message?.content === "string") {
        const text = splitVideoRefs(message.content).text.slice(0, 12_000);
        return text ? [{ type: "text", text }] : [];
      }
      if (!Array.isArray(message?.content)) return [];
      // 图片引用（P3）按**顺序**与图片块一一对应：发送端就是按这个顺序 pui 的。
      const refs = [...imageRefs];
      return message.content.slice(0, 24).map((block: any): RemoteBlock | null => {
        if (block?.type === "text") return { type: "text", text: splitVideoRefs(String(block.text || "")).text.slice(0, 12_000) };
        // thinking **不设逐块上限**（2026-09-25）：实测它在一次会话里占下发字节的 62%，
        // 但又是用户明确要保留的内容；旧的 12,000 平均只截掉 5%（thinking 块平均
        // 3756 字符），却害得历史被裁。改由 prepareRemoteHistory 的预算 + 单帧硬保证
        // （shrinkToBudget）统一负责——去掉逐块上限后那个兜底是**必需品**。
        if (block?.type === "thinking") return { type: "thinking", text: String(block.thinking || "") };
        if (block?.type === "toolCall") {
          const result = typeof block.id === "string" ? toolResults.get(block.id) : undefined;
          // 工具结果里也可能带媒体引用——`mpi_attach_file` 就是这么回给 agent 的（一条
          // `<file … attach="media" … />`）。不剥的话手机端会把整段 XML 当正文显示
          // （2026-11-04 真机：气泡里一大段 `name="07027e91…"`）。
          // 剥出来的引用由下面的 toolMediaRefs 统一转成 file 块（与用户/助手正文同语义）。
          // 工具结果可能是**文档/代码片段**（例如把 video-refs.ts 的注释贴出来），里面会
          // 出现 `<file … attach="video">` 这种示例。只收「路径真的存在」的，否则会给手机
          // 生成打不开的假卡片（2026-11-06 真机：凭空冒出两个 video/mp4）。
          const splitResult = result?.text ? splitVideoRefs(result.text) : null;
          if (splitResult?.refs.length) {
            toolMediaRefs.push(...splitResult.refs.filter((ref) => existsSync(ref.path)));
          }
          // `mpi_attach_file` 的新回执：正文是自然语言，附件信息藏在一行
          // `{"mpi_attachment":{name,label,size}}` 里（2026-11-04）。
          // 从这里取比台账可靠：台账是**异步**写入的（watch + 1s 轮询），而快照在工具
          // 返回时就已经生成（实测快照先跑、登记 45s 后才到 → 卡片丢了）。
          const attachMeta = parseAttachMeta(splitResult ? splitResult.text : result?.text);
          if (attachMeta) toolAttachMetas.push(attachMeta);
          return {
            type: "tool",
            name: String(block.name || "tool"),
            running: result == null,
            // JSON 那行也不该占地方：它能被解析时就剔语掉。
            result: stripAttachMetaLine(splitResult ? splitResult.text : result?.text) || undefined,
            args: toolArgsSummary(block.arguments),
          };
        }
        if (block?.type === "image" && typeof block.data === "string") {
          // 引用（用户发的图 / `mpi_attach_file` 递交）按顺序与图片块一一对应。
          // ⚠️ 无论走哪条路径都必须 shift 一次，否则后续图片会错位。
          const ref = refs.shift();

          // ── 新路径（2026-11-06）：客户端声明支持 imageKeys → 只发元数据，字节按需拉 ──
          //
          // 为什么不再内联：`image` 是最后一个还在快照里搬字节的块类型（file/video/audio
          // 早就只发名字）。240KB 图片预算只够 1–3 张，超出的块直接 return null ——
          // 手机上连图带 key 一起消失，点不开也拉不到。详见 docs/MOBILE-IMAGE-KEY.md。
          //
          // key 有两个来源：
          //   ① 引用（用户发的图 / mpi_attach_file 递交）—— ref.name 就是内容地址；
          //   ② 内联图（agent 直接吐在 tool result 里的 base64）—— 查后台落库队列；
          //      㦡没命中就入队，本轮继续走老路径（下次快照就能用上）。
          if (options.imageKeys) {
            let key = ref?.name && isContentKey(ref.name) ? ref.name : "";
            if (!key && typeof block.data === "string") {
              key = imageIngest.lookup(block.data) ?? "";
              if (!key) {
                imageIngest.enqueue(block.data, typeof block.mimeType === "string" ? block.mimeType : undefined, ref?.label);
                imageKeysEnqueued += 1;
              }
            }
            if (key) {
              const thumbName = ref?.thumb || findVideoPoster(key);
              const lqipName = lqipNameFor(key);
              // LQIP 也是可选的：队列刚处理完 key、缩略图可能还没写好。
              const lqip = readThumbnailBase64(lqipName);
              const meta = objectMeta(key);
              // 作用域登记：客户端随后要按 key/缩略图/LQIP 名拉字节，白名单里必须有它们。
              // 快照是**每次**都会重新登记的（主机重启后内存白名单清空，下一次快照就补回来）。
              if (options.threadId) {
                rememberAttachmentNames(options.threadId, [
                  key,
                  ...(thumbName ? [thumbName] : []),
                  ...(lqip ? [lqipName] : []),
                ]);
              }
              imageKeysHit += 1;
              return remoteImageMetadataBlock({
                key,
                mimeType: (typeof block.mimeType === "string" ? block.mimeType : undefined) ?? meta?.mime,
                label: ref?.label,
                thumbName,
                lqip: lqip ?? undefined,
                bytes: meta?.size,
              });
            }
          }

          // ── 老路径（未声明能力 / 无 key 的内联图）：内联缩略图，受窗口与预算约束 ──
          // 只给最近一段消息上图（2026-11-06）：历史图片的 base64 是全量快照里最大的一块，
          // 而旧图早已滚出屏幕，没必要每次刷新都重传一遍。
          if (messageIndex >= 0 && totalSource > 0 && messageIndex < totalSource - IMAGE_RECENT_MESSAGES) {
            return null;
          }
          // P3：有缩略图就下发缩略图（几十 KB），原图由客户端按 key 拉；
          // 没有缩略图（老消息）才照旧内联小原图。决策表在 remote/image-thumbs.ts。
          const thumbnail = ref?.thumb ? readThumbnailBase64(ref.thumb) : null;
          const decision = snapshotImagePayload(block.data, thumbnail, imageBudget);
          if (!decision) return null;
          imageBudget -= decision.data.length;
          const mimeType = decision.kind === "thumb"
            ? "image/jpeg"
            : typeof block.mimeType === "string" && /^image\/(jpeg|png|webp|gif)$/.test(block.mimeType)
              ? block.mimeType
              : "image/jpeg";
          // 没有 media 引用的图片块（**agent 产出的截图 / 报错图**）以前只能看到缩略图：
          // 它没有 ref、自然没有 key，客户端无从按需拉原图。现在把本体也落进对象库并带上
          // key —— 与用户发的图走同一条路（内容寻址 + 按需拉取），客户端不用分两种情况。
          let key = ref?.name;
          if (!key) {
            const inline = decodeInlineImage(block.data);
            const stored = inline
              ? storeObject({ bytes: inline.bytes, mime: inline.mime ?? mimeType, label: "图片" })
              : null;
            key = stored?.name;
          }
          appendDiagLog(
            `snapshot-image refsLeft=${refs.length} hasThumb=${Boolean(ref?.thumb)} key=${key ? key.slice(0, 8) : "无"}${ref ? "" : "(inline)"}`,
          );
          return {
            type: "image",
            data: decision.data,
            mimeType,
            ...(key ? { key } : {}),
            ...(ref?.label ? { label: ref.label } : {}),
          };
        }
        return null;
      }).filter((block: RemoteBlock | null): block is RemoteBlock => block !== null);
    };

    // `message.text` 是兼容字段（预览/纯文本客户端用），安卓端不读它——但它也会带着
    // 引用原文发出去（含 `<file …/>`），所以同样要剥。
    const textFor = (message: any): string | undefined =>
      splitVideoRefs(remoteText(message?.content)).text.slice(0, 12_000) || undefined;
    const mergeArtifacts = (current: RemoteFileArtifact[] | undefined, next: RemoteFileArtifact[] | undefined): RemoteFileArtifact[] | undefined => {
      const merged = [...(current || [])];
      const seen = new Set(merged.map((artifact) => artifact.path.toLowerCase()));
      for (const artifact of next || []) {
        if (seen.has(artifact.path.toLowerCase())) continue;
        seen.add(artifact.path.toLowerCase());
        merged.push(artifact);
      }
      return merged.length ? merged : undefined;
    };

    const output: RemoteMessage[] = [];
    /** 本轮快照里待回填封面的视频块（顺序 = 消息顺序，预算从末尾往前分配）。 */
    const pendingVideos: Array<{ block: RemoteBlock; path: string; posterName?: string }> = [];
    let assistantRound: RemoteMessage | null = null;
    let unmatchedToolOutputs: string[] = [];
    const flushAssistantRound = () => {
      if (!assistantRound) return;
      if (unmatchedToolOutputs.length) {
        assistantRound = {
          ...assistantRound,
          blocks: [...(assistantRound.blocks || []), ...unmatchedToolOutputs.map((result): RemoteBlock => ({
            type: "tool",
            name: "Tool output",
            running: false,
            result: result || undefined,
          }))],
        };
        unmatchedToolOutputs = [];
      }
      // 工具结果里剥出来的媒体引用（`mpi_attach_file`）**必须在这里消费**：
      // 它们属于这一轮 assistant，晚一步就会被错挂到下一条用户消息上（而且本轮
      // 已经 push 进 output，就再也补不回去了）。
      if (toolMediaRefs.length) {
        const toolBlocks = toolMediaRefs
          .splice(0)
          .map((ref) => mediaRefToBlock(ref))
          .filter((block): block is RemoteBlock => block !== null);
        if (toolBlocks.length) {
          assistantRound = {
            ...assistantRound,
            // 不再按块数裁（2026-11-06，见 appendAssistant 的注释）：块数上限会砍掉尾部。
            blocks: [...(assistantRound.blocks || []), ...toolBlocks],
          };
        }
      }
      // `mpi_attach_file` 的元数据（新回执格式）→ 按 mime 出块。
      //
      // 为什么要分发而不是一律 file（2026-11-04）：无差别 file 会让 agent 递的 mp4/mp3
      // 变成「下载卡」，而同一会话里用户自己发的视频却是内联播放器——差异全在块类型。
      // video/audio 块本来就支持「快照只给名字、点开按需拉本体」，所以只要接上分发。
      if (toolAttachMetas.length) {
        const attachBlocks = toolAttachMetas.splice(0).map((meta) => attachBlockForMeta(meta));
        assistantRound = {
          ...assistantRound,
          // 同上：不按块数裁，否则工具多的回合会把后挂的附件卡一起砍掉。
          blocks: [...(assistantRound.blocks || []), ...attachBlocks],
        };
        // 取证（2026-11-04「视频变成文件卡/没卡片」排查）：附件最终以什么类型下发。
        appendDiagLog(`attach-block source=meta kind=${attachBlocks.map((b) => `${b.type}:${String(b.label || b.name).slice(0, 20)}`).join(",")}`);
      }
      output.push(assistantRound);
      assistantRound = null;
    };

    const appendAssistant = (message: any, index: number) => {
      const text = textFor(message);
      const blocks = blocksFor(message, [], index);
      const artifacts = artifactsByMessage.get(index);
      if (!assistantRound) {
        assistantRound = {
          id: remoteMessageId(message, "assistant", index),
          role: "assistant",
          text,
          blocks: blocks.length ? blocks : undefined,
          artifacts: artifacts?.length ? artifacts : undefined,
          timestamp: typeof message?.timestamp === "number" ? message.timestamp : undefined,
          provider: typeof message?.provider === "string" ? message.provider : undefined,
          model: typeof message?.model === "string" ? message.model : undefined,
          stopReason: typeof message?.stopReason === "string" ? message.stopReason : undefined,
        };
        return;
      }
      // 一个回合的块数**不设上限**（2026-11-06 修）。
      //
      // 这里原来是 `.slice(0, 80)`：早期（v0.3.2）防单回合无限大的粗防护，从引入起就
      // 没有任何注释说明 80 的来历，而它**从头保留、砍掉尾部**——而本回合最后的正文块
      // 正是用户要看的结论。真机取证（2026-11-06，会话 01a1af71，775 条原始消息）：
      // 21 个回合里 4 个超 80 块，其中三个回合的最终回答整段被砍（手机端只看到工具行，
      // 刷新无效——快照每次重新生成都再砍一遍）。
      //
      // 现在体积控制只由 [prepareRemoteHistory] 按**字节**负责（从最旧的整条消息开始丢），
      // 那是唯一能防住「单帧超客户端 8MB 硬上限」的层，见 remote/history-limit.ts。
      // 块数本身不构成风险：实测同一条会话 21 个回合最大一轮 211 块、约 380KB，
      // 远低于 420KB 软预算。
      assistantRound = {
        ...assistantRound,
        text: [assistantRound.text, text].filter(Boolean).join("\n\n") || undefined,
        blocks: [...(assistantRound.blocks || []), ...blocks],
        artifacts: mergeArtifacts(assistantRound.artifacts, artifacts),
        timestamp: assistantRound.timestamp ?? (typeof message?.timestamp === "number" ? message.timestamp : undefined),
        provider: assistantRound.provider || (typeof message?.provider === "string" ? message.provider : undefined),
        model: assistantRound.model || (typeof message?.model === "string" ? message.model : undefined),
        stopReason: typeof message?.stopReason === "string" ? message.stopReason : assistantRound.stopReason,
      };
    };

    /**
     * 一条媒体引用 → 快照块（用户正文与工具结果**共用**同一套 kind 分发）。
     *
     * 抽出来是因为 2026-11-04 真机暴露了第二处调用点：`mpi_attach_file` 回给 agent 的
     * 引用藏在 tool 结果里，以前完全不处理，手机端就把整段 `<file …/>` XML 当正文画出来了。
     * 两处各写一份的话，kind 分发规则（file/audio/video 各自的 mime 推定与封面登记）
     * 迟早会漂——这函数就是唯一入口。
     */
    function mediaRefToBlock(ref: MediaRef): RemoteBlock | null {
      if (ref.kind === "image") return null; // 图片由 blocksFor 用缩略图替换，不出独立块
      if (ref.kind === "file") {
        // agent 主动递交的任意文件（mpi_attach_file）。以前 kind="file" 会一路
        // 掉进下面的 video 分支，生成一张点开必失败的「视频卡片」（2026-10-15 修）。
        // 快照只给名字与大小，本体由客户端拿 read 令牌按需拉（同视频语义）。
        const meta = isContentKey(ref.name) ? objectMeta(ref.name) : null;
        return {
          type: "file",
          name: ref.name,
          mimeType: meta?.mime || guessMimeType(ref.path, ref.label),
          ...(ref.label ? { label: ref.label } : {}),
          ...(ref.size ? { size: ref.size } : {}),
          omitted: true,
        };
      }
      if (ref.kind === "audio") {
        return {
          type: "audio",
          name: ref.name,
          mimeType: mediaMimeForPath(ref.path),
          ...(ref.label ? { label: ref.label } : {}),
          ...(ref.size ? { size: ref.size } : {}),
          omitted: true,
        };
      }
      const block: RemoteBlock = {
        type: "video",
        name: ref.name,
        mimeType: videoMimeForPath(ref.path),
        ...(ref.label ? { label: ref.label } : {}),
        omitted: true,
      };
      pendingVideos.push({ block, path: ref.path, ...(ref.thumb ? { posterName: ref.thumb } : {}) });
      return block;
    }

    /** 本轮快照的原始消息条数（用于「最近 N 条才上图」的判定）。 */
    const totalSource = source.length;
    source.forEach((message: any, index) => {
      if (message?.role === "assistant") {
        appendAssistant(message, index);
        return;
      }
      if (message?.role === "toolResult") {
        // Tool results belonging to a known call are rendered inside that
        // assistant round by blocksFor(). Keep an unmatched result visible
        // without creating a second avatar for the same round.
        const id = typeof message.toolCallId === "string" ? message.toolCallId : "";
        if (!id || !toolCallIds.has(id)) {
          const result = remoteText(message.content).slice(0, 12_000);
          if (assistantRound) {
            unmatchedToolOutputs.push(result);
          } else if (result) {
            output.push({ id: remoteMessageId(message, "tool", index), role: "tool", text: result });
          }
        }
        return;
      }

      flushAssistantRound();
      const role = message?.role === "user" || message?.role === "system" ? message.role : "system";
      const artifacts = artifactsByMessage.get(index);
      // 视频附件：把 host 自己写在用户消息里的 `<file … attach="video" poster="…" />` 引用剥出来，
      // 换成 video 块（封面在本函数末尾按预算从盘上回填）；文本同时清干净，
      // 否则气泡里会露出引用原文。从**未截断**的原文里取引用，避免长文把末尾的引用切掉。
      // 图片引用（kind=image）也在这里取——要**先于** blocksFor，因为块要用缩略图替换原图。
      // pi 的图片缩放注解在这里先剥掉：手机气泡里不该出现这行机器文本（见 shared/image-notes.ts）。
      const rawUserText = remoteText(message?.content);
      const { text: mediaText, refs: mediaRefs } = splitVideoRefs(
        role === "user" ? stripImageDimensionNotes(rawUserText) : rawUserText,
      );
      const imageRefs = mediaRefs.filter((ref) => ref.kind === "image" && ref.thumb);
      const blocks = blocksFor(message, imageRefs, index);
      // 按 kind 分发块：video 走 video 块（封面在函数末尾按预算回填），audio 走 audio 块。
      // **图片引用在这里排掉**——它们已经由上面的 blocksFor 用缩略图替换成 image 块；
      // 从前这里会把 image 引用也生成一个 video 块（哈希名 + video/mp4），点开必失败。
      const mediaBlocks = mediaRefs
        .filter((ref) => ref.kind !== "image")
        .map((ref) => mediaRefToBlock(ref))
        .filter((block): block is RemoteBlock => block !== null);
      const allBlocks = [...blocks, ...mediaBlocks];
      output.push({
        id: remoteMessageId(message, role, index),
        role,
        text: mediaText.slice(0, 12_000) || undefined,
        blocks: allBlocks.length ? allBlocks : undefined,
        artifacts: artifacts?.length ? artifacts : undefined,
        timestamp: typeof message?.timestamp === "number" ? message.timestamp : undefined,
        provider: typeof message?.provider === "string" ? message.provider : undefined,
        model: typeof message?.model === "string" ? message.model : undefined,
        stopReason: typeof message?.stopReason === "string" ? message.stopReason : undefined,
      });
    });
    flushAssistantRound();

    // `mpi_attach_file` 的附件——**兜底路径**（2026-11-04）。
    //
    // 常规路径是上面的 `toolAttachMetas`：回执里的 JSON 元数据与工具结果同行到达，
    // 时序可靠。这张台账只在两种情况下救命：
    //   ① 扩展版本较旧（回执仍是 XML，没有 JSON）——那种情况 XML 会被 toolMediaRefs 接住；
    //   ② 工具调用和快照生成之间发生过重启（in-memory 台账会丢，但 JSON 在会话文件里）。
    // 所以这里按 name 去重，绝不重复出卡。
    if (sessionFile) {
      const lookupKey = resolve(sessionFile).toLowerCase();
      const matched = attachFileStored.get(lookupKey) || [];
      appendDiagLog(
        `attach-block fallback keys=${attachFileStored.size} hit=${matched.length ? 1 : 0} file=${lookupKey.slice(-40)}`,
      );
      const storedList = matched;
      if (storedList.length) {
        // 去重集合要**含 image**（2026-11-05 真机：手机端同一张图出现两次——只收
        // file/video/audio 时，回执元数据出过一次图之后台账又补了一块）。
        // 同时收 name 与 label（2026-11-06）：元数据路径出的块用内容哈希当 name，
        // 台账那条若按展示名匹配就会认不出，于是同一张卡被补了第二份。
        const already = new Set<string>();
        for (const msg of output) {
          for (const name of mediaBlockNames(msg.blocks)) already.add(name);
          for (const block of msg.blocks || []) {
            if (typeof block?.label === "string" && block.label) already.add(block.label);
          }
        }
        const lastAssistant = [...output].reverse().find((msg) => msg.role === "assistant");
        const lastAt = typeof lastAssistant?.timestamp === "number" ? lastAssistant.timestamp : 0;
        const now = Date.now();
        const pending = storedList.filter((entry) => {
          if (already.has(entry.name) || (entry.label && already.has(entry.label))) return false;
          // ⚠️ 只救「刚刚发生」的（2026-11-06 真机：「附件还是会乱出来，我也没让它发」）
          // 台账是**整个会话**的附件清单（留最近 50 条），而快照只渲染最近若干条消息。
          // 以前拿「本窗口里没出现过」当「卡片丢了」，于是所有早就翻页过去的旧附件
          // 都会被当成缺失，补到**最新一轮** assistant 下面——看起来就是附件凭空
          // 出现在当前对话里。现在加两道时限：
          //   ① 台账条目必须很新（10 分钟内）；
          //   ② 必须晚于最后一轮 assistant 的开始时间（属于这一轮之后的产出）。
          if (now - entry.at > FALLBACK_FRESH_MS) return false;
          if (lastAt > 0 && entry.at < lastAt) return false;
          return true;
        });
        if (pending.length) {
          const blocks = pending.map((entry) => attachBlockForMeta(entry));
          // 挂到最后一轮 assistant（就是调用了这个工具的那轮）；没有 assistant 轮
          // （极端情形：工具被单独触发）就新开一条，宁可多一条也不静默丢附件。
          // 取证（同上面的 source=meta）：台账兵分多少、都生成了什么块类型。
          appendDiagLog(
            `attach-block source=ledger kind=${blocks.map((b) => `${b.type}:${String(b.label || b.name).slice(0, 20)}`).join(",")}`,
          );
          if (lastAssistant) {
            // 同样不按块数裁：补的卡本来就在尾部，裁了等于白补。
            lastAssistant.blocks = [...(lastAssistant.blocks || []), ...blocks];
          } else {
            output.push({ id: `attach-${Date.now()}`, role: "assistant", blocks });
          }
        }
      }
    }
    // 封面回填：**最新优先**。快照**不下发视频本体**（那是几 MB 级字节，会把快照撑爆、
    // 还会把更早的历史从裁剪里挤掉），只下发一张首帧封面 + 名字 + 大小；原片由客户端
    // 点开时按需拉（attachment.fetch）。没有封面 → 深色卡片，照样可点开。
    // 判定逻辑本身在 remote/video-poster.ts（纯函数，单独单测）。
    const posterResult = fillVideoPosters(
      pendingVideos.map(({ block, path, posterName }) => ({
        videoPath: path,
        ...(posterName ? { posterPath: resolveChatAttachment(posterName) ?? undefined } : {}),
        setSize: (size: number) => {
          block.size = size;
        },
        setPoster: (base64: string, mimeType: string) => {
          block.poster = base64;
          block.posterMimeType = mimeType;
        },
        setNote: (text: string) => {
          block.text = text;
        },
      })),
      {
        budget: VIDEO_POSTER_BASE64_BUDGET,
        sizeOf: (path) => statSync(path).size,
        readBase64: (path) => readFileSync(path).toString("base64"),
      },
    );

    // 裁剪流水线（条数 → 估算 → 真实长度 → 单帧兜底）；客户端对解密后的内层 envelope
    // 有硬上限，超了一律丢帧（2026-09-24 真机：订阅响应被丢 → 10s 超时 → 重握手 →
    // 重连风暴）。顺序与兜底细节见 remote/history-limit.ts 的 prepareRemoteHistory。
    const trimmed = prepareRemoteHistory(output);
    // 取证：手机端「往上拉不动」到底是主机只发了这么多，还是界面没渲染。
    // diag 日志里看 remote-history 行的 sent/total/bytes/encoded 即可判定。
    const estimated = trimmed.reduce((sum, m) => sum + remoteMessageSize(m), 0);
    const encoded = JSON.stringify(trimmed).length;
    appendDiagLog(
      `remote-history total=${source.length} rendered=${output.length} sent=${trimmed.length} bytes=${estimated} encoded=${encoded} vid=${pendingVideos.length} posters=${posterResult.posters} posterBytes=${posterResult.posterBytes} imgKeys=${imageKeysHit} imgQueued=${imageKeysEnqueued}`,
    );
    return trimmed;
  }

  async function remoteVisibleProjects(): Promise<ProjectSummary[]> {
    const now = Date.now();
    if (remoteProjectsCache && remoteProjectsCache.expiresAt > now) return remoteProjectsCache.value;
    if (remoteProjectsLoad) return remoteProjectsLoad;
    remoteProjectsLoad = (async () => {
      const scanned = await scanProjects();
      const pinned = getConfig().pinnedProjects || [];
      const archived = new Set((getConfig().archivedProjects || []).map((cwd) => cwd.toLowerCase()));
      const archivedThreads = new Set((getConfig().archivedThreads || []).map((thread) => thread.file.toLowerCase()));
      const visible = scanned
        .filter((project) => !archived.has(project.cwd.toLowerCase()))
        .map((project) => ({ ...project, threads: project.threads.filter((thread) => !archivedThreads.has(thread.file.toLowerCase())) }));
      const byCwd = new Map(visible.map((project) => [project.cwd, project]));
      for (const cwd of pinned) {
        if (archived.has(cwd.toLowerCase()) || byCwd.has(cwd)) continue;
        visible.push({ cwd, name: basename(cwd) || cwd, threads: [] });
      }
      visible.sort((a, b) => (b.threads[0]?.updatedAt || 0) - (a.threads[0]?.updatedAt || 0));
      // The projects screen already fetched this index. Keep it warm while
      // the user moves between threads; writes explicitly invalidate it.
      remoteProjectsCache = { expiresAt: Date.now() + 30_000, value: visible };
      return visible;
    })();
    try {
      return await remoteProjectsLoad;
    } finally {
      remoteProjectsLoad = null;
    }
  }

  async function remoteProject(projectId: string): Promise<ProjectSummary> {
    const project = (await remoteVisibleProjects()).find((candidate) => remoteProjectId(candidate.cwd) === projectId);
    if (!project) throw new RemoteProtocolError("NOT_FOUND", "Project not found");
    return project;
  }

  async function remoteThread(threadId: string): Promise<{ id: string; projectId: string; cwd: string; sessionFile?: string; name?: string; permission?: PermissionLevel; localId?: string }> {
    const draft = remoteDrafts.get(threadId);
    if (draft) return { id: threadId, projectId: draft.projectId, cwd: draft.cwd, sessionFile: draft.sessionFile, name: draft.name, permission: draft.permission, localId: draft.localId };
    for (const project of await remoteVisibleProjects()) {
      for (const thread of project.threads) {
        if (remoteThreadId(thread.file) === threadId) {
          remoteLocalToId.set(thread.file, threadId);
          return {
            id: threadId,
            projectId: remoteProjectId(project.cwd),
            cwd: project.cwd,
            sessionFile: thread.file,
            permission: resolvePermission(thread.file, undefined),
            localId: thread.file,
          };
        }
      }
    }
    throw new RemoteProtocolError("NOT_FOUND", "Thread not found");
  }

  function remoteDraftIdForSessionFile(file: string): string | undefined {
    const normalized = resolve(file).toLowerCase();
    for (const [id, draft] of remoteDrafts) {
      if (draft.sessionFile && resolve(draft.sessionFile).toLowerCase() === normalized) return id;
    }
    return undefined;
  }

  function remoteState(isStreaming: boolean, hasMessages: boolean, error?: string): RemoteThreadState {
    if (error) return "error";
    if (isStreaming) return "running";
    return hasMessages ? "idle" : "draft";
  }

  // The remote wire protocol only carries the two original levels; map newer
  // local modes down to the safe side so mixed-version pairs stay compatible.
  const toRemotePermission = (level: PermissionLevel): RemotePermission => (level === "full" ? "full" : "sandbox");

  /**
   * pi 的 get_session_stats() → 手机协议形状。桌面端读的是同一个 contextUsage，
   * 所以阈值配色/估算回退在两端一致（≤60 绿 / 60-74 黄 / 75-89 橙 / ≥90 红）。
   */
  function remoteContextUsage(stats: unknown, estimated?: number | null): RemoteContextUsage | null {
    const usage = (stats as { contextUsage?: any } | null | undefined)?.contextUsage;
    if (!usage || typeof usage !== "object") return null;
    const tokens = typeof usage.tokens === "number" && Number.isFinite(usage.tokens) ? Math.trunc(usage.tokens) : null;
    const contextWindow = typeof usage.contextWindow === "number" && Number.isFinite(usage.contextWindow) ? Math.trunc(usage.contextWindow) : 0;
    const percent = typeof usage.percent === "number" && Number.isFinite(usage.percent) ? usage.percent : null;
    return {
      tokens,
      contextWindow,
      percent,
      ...(typeof estimated === "number" ? { estimatedTokens: Math.trunc(estimated) } : {}),
    };
  }

  /** 取某会话的上下文用量（桥不在或 pi 报错时返回 null，手机显示「—」）。 */
  async function threadContextUsage(localId: string, estimated?: number | null): Promise<RemoteContextUsage | null> {
    const h = bridges.get(localId);
    if (!h) return null;
    try {
      let est = typeof estimated === "number" ? estimated : null;
      const stats: any = await h.bridge.getSessionStats();
      // pi 压缩后报 tokens=null（直到下次回复）；map 里没有估算值时（如应用重启后），
      // 从会话条目重算 CJK 感知估算，避免手机端显示 0。
      if (est === null && stats?.contextUsage && typeof stats.contextUsage.tokens !== "number") {
        try {
          est = (await cachedPostCompactionEstimate(h.bridge, localId))?.tokens ?? null;
        } catch {
          /* 估算失败保持 null，手机显示「—」 */
        }
      }
      return remoteContextUsage(stats, est);
    } catch {
      return null;
    }
  }

  /**
   * 最近一次从任一 pi 桥拿到的可用模型列表（进程级记忆）。
   *
   * 为什么需要：thread.subscribe 是 history-first（刻意不冷启桥），磁盘快照的
   * availableModels 只能取 models.json；而 pi 运行时的模型来自另一份来源
   * （内置目录 + models-store.json，例如 “DeepSeek V4.1 Flash”）。缺了那半份，
   * 手机 chip 匹配不到显示名、只能显示裸 id，列表里也找不到当前模型
   * （2026-09-26 真机）。拿到过一次就记住，磁盘快照也用它补齐，不额外冷启桥。
   */
  let lastKnownPiModels: unknown[] = [];

  /**
   * 哪些附件名被哪个会话**引用过**（`attachment.fetch` 的作用域校验）。
   *
   * 为什么不能只校验文件名：附件区是一个平面目录（所有会话的视频都在里面），
   * 若仅凭名字就能取，任何配对设备都能拿着名字把别人的附件全拉走。所以以会话为界：
   * 只有出现在**这个会话**里的附件才允许取。两个登记点（快照生成、视频落盘）都是零成本，
   * 剩下的漏网情况由 attachmentNameAllowed 回源扫描兜底（跨重启）。
   */
  const remoteAttachmentAllow = new Map<string, Set<string>>();

  function rememberAttachmentNames(threadId: string, names: Iterable<string>): void {
    let entry: Set<string> | undefined;
    for (const name of names) {
      if (!name) continue;
      entry ||= remoteAttachmentAllow.get(threadId) ?? new Set<string>();
      entry.add(name);
    }
    if (entry) remoteAttachmentAllow.set(threadId, entry);
  }

  /** 从 pi 原始消息里取出所有媒体引用的名字（`attach="video"` 与 P3 的 `attach="media"`）。 */
  function videoRefNamesInMessages(messages: any[]): string[] {
    const names: string[] = [];
    const collect = (text: unknown): void => {
      // 两种标记都要认：audio/图走 `attach="media"`（P3），只查 video 会让重启后的
      // 音频播放被作用域校验拒掉（fetchAttachment / issueAttachmentUrl 都走这里）。
      if (
        typeof text !== "string" ||
        (!text.includes(VIDEO_REF_ATTR) && !text.includes(MEDIA_REF_ATTR))
      ) {
        return;
      }
      for (const ref of splitVideoRefs(text).refs) {
        names.push(ref.name);
        // 缩略图也登记：P3 起客户端会按名字拉图片缩略图（视频的封面仍由主机内联下发）。
        if (ref.thumb) names.push(ref.thumb);
      }
    };
    for (const message of messages || []) {
      const content = message?.content;
      if (typeof content === "string") {
        collect(content);
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (block?.type === "text") collect(block.text);
      }
    }
    return names;
  }

  /**
   * 附件名作用域校验：先看快照/落盘时登记过的（命中是常态），未命中才回源扫描该会话消息。
   *
   * 回源路径只跑一次（扫到就登记），而它只在「主机重启后、客户端直接拉旧视频」时才走到；
   * 正常流程（收到快照 → 点击播放）总是命中缓存。
   */
  async function attachmentNameAllowed(threadId: string, name: string): Promise<boolean> {
    if (remoteAttachmentAllow.get(threadId)?.has(name)) return true;
    // 派生名（`<key>.thumb.jpg` / `<key>.poster.jpg` / `<key>.lqip.jpg`）只看父名：
    // 父名在本会话作用域里，它的缩略图/占位图也就够格。
    //
    // 为什么必须有这层（2026-11-06）：图片改成「快照只发 key、客户端按 thumb 名拉」后，
    // 客户端请求的是 `<key>.thumb.jpg`，而白名单/回源扇描里只有原图 key —— 按精确名校验
    // 会让**主机重启后的第一次拉缩略图**全部 404。
    const derivedBase = derivedAttachmentBase(name);
    if (derivedBase && remoteAttachmentAllow.get(threadId)?.has(derivedBase)) return true;
    try {
      const ref = await remoteThread(threadId);
      const handle = ref.localId ? bridges.get(ref.localId) : undefined;
      let messages: any[] = [];
      if (handle) {
        const gathered: any = await gatherThread(handle.bridge, handle.getId(), handle.permission);
        messages = gathered?.messages || [];
      } else if (ref.sessionFile) {
        messages = (await readThreadHistory(ref.sessionFile))?.messages || [];
      }
      const names = videoRefNamesInMessages(messages);
      if (names.includes(name)) return true;
      if (derivedBase && names.includes(derivedBase)) {
        // 命中父名：顺带把派生名也登记上，下次直接命中缓存。
        rememberAttachmentNames(threadId, [name]);
        return true;
      }
      return false;
    } catch {
      // 读不到就按「不允许」处理（宁可不给，也不放行没验证过的名字）。
      return false;
    }
  }

  /**
   * 该会话当前还挂着的审批卡 id（快照的 `pendingUiId`）。
   *
   * 手机重连后靠它校对本地那张 `pendingUi` 是否已失效——后台断线会错过
   * `ui.resolved` 广播（见 RemoteThreadSnapshot.pendingUiId 的注释）。
   * 一个会话同时有多条时取最早那条：手机端也只显示一张卡，对齐即可。
   */
  const pendingUiIdFor = (threadId: string): string | null => {
    for (const [id, pending] of remoteUiRequests) {
      if (pending.threadId === threadId) return id;
    }
    return null;
  };

  async function remoteSnapshot(
    threadId: string,
    options: { live?: boolean; haveMessageId?: string; imageKeys?: boolean } = {},
  ): Promise<RemoteThreadSnapshot> {
    const ref = await remoteThread(threadId);
    const configuredModels = configuredRemoteModelOptions();
    const permission = toRemotePermission(ref.sessionFile ? resolvePermission(ref.sessionFile, ref.permission) : (ref.permission || "sandbox"));
    let live = options.live && ref.localId ? bridges.get(ref.localId) : undefined;
    if (options.live && !live) {
      try {
        live = await ensureRemoteBridge(ref);
      } catch {
        live = undefined;
      }
    }
    if (!ref.sessionFile && !live) {
      return {
        id: threadId,
        projectId: ref.projectId,
        title: ref.name || "New thread",
        preview: "",
        updatedAt: Date.now(),
        messageCount: 0,
        state: "draft",
        permission,
        cwdName: basename(ref.cwd) || ref.cwd,
        model: null,
        availableModels: remoteModelOptions([...lastKnownPiModels, ...configuredModels]),
        skills: [],
        thinkingLevel: "off",
        // 草稿会话还没有模型，别再硬报 ["off"]（那等于告诉客户端「不支持思考」）：
        // 缺字段时手机端会按 reasoning 给标准档位列表。
        thinkingLevels: undefined,
        taskMode: null,
        availableModes: remoteModeOptions(),
        contextUsage: null,
        messages: [],
        pendingUiId: pendingUiIdFor(threadId),
        nextSeq: 0,
      };
    }
    if (live) {
      const gathered: any = await gatherThread(live.bridge, live.getId(), live.permission);
      const messages = remoteMessages(gathered.messages, ref.cwd, ref.sessionFile, {
        imageKeys: options.imageKeys,
        threadId,
      });
      // 快照生成即登记本会话引用过的附件（`attachment.fetch` 的作用域校验用）。
      rememberAttachmentNames(threadId, videoRefNamesInMessages(gathered.messages));
      const state = remoteState(!!gathered.isStreaming, messages.length > 0);
      return {
        id: threadId,
        projectId: ref.projectId,
        title: gathered.sessionName || messages.find((message) => message.role === "user")?.text?.slice(0, 80) || "Thread",
        preview: messages.find((message) => message.role === "user")?.text?.slice(0, 160) || "",
        updatedAt: Date.now(),
        messageCount: messages.filter((message) => message.role === "user" || message.role === "assistant").length,
        state,
        permission: toRemotePermission(live.permission),
        cwdName: basename(ref.cwd) || ref.cwd,
        model: gathered.model || null,
        availableModels: remoteModelOptions([...(lastKnownPiModels = modelArray(gathered.models)), ...configuredModels]),
        skills: remoteSkills(gathered.commands, ref.cwd),
        thinkingLevel: gathered.thinkingLevel || "off",
        thinkingLevels: await bridgeThinkingLevels(live.bridge),
        taskMode: gathered.taskMode ?? null,
        availableModes: remoteModeOptions(),
        contextUsage: await threadContextUsage(live.getId(), compactionEstimates.get(live.getId()) ?? null),
        // 回合不在跑 → 不可能还有在飞的工具；把被中断、永远等不到 toolResult 的那行收口
        messages: settleToolsOutsideRunningTurn(messages, state),
        pendingUiId: pendingUiIdFor(threadId),
        nextSeq: 0,
      };
    }
    if (!ref.sessionFile) throw new RemoteProtocolError("NOT_FOUND", "Thread history is not available");
    let history: ThreadHistory;
    try {
      history = await readThreadHistory(ref.sessionFile);
    } catch (error) {
      // pi 的 newSession 是懒创建：文件要等第一条消息才落盘。手机端「新建」刚建出的
      // 会话 sessionFile 已定但文件尚不存在——按空历史处理，而不是报 ENOENT。
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
      appendDiagLog(`remote history not on disk yet → empty (${threadId.slice(0, 12)})`);
      history = { cwd: null, sessionName: null, model: null, thinkingLevel: null, messages: [], branchMessages: [] };
    }
    const messages = remoteMessages(history.messages, ref.cwd, ref.sessionFile, {
      imageKeys: options.imageKeys,
      threadId,
    });
    rememberAttachmentNames(threadId, videoRefNamesInMessages(history.messages));
    // 已打开的桥能直接给出真实用量与实时配置（不额外冷启动）。
    // 这里必须优先用桥的状态：否则手机切完模型后重新 subscribe（只走磁盘快照）
    // 会拿回 session 文件里的旧模型 —— 就是「切走再切回来变回刷新前」的根因。
    const open = ref.localId ? bridges.get(ref.localId) : undefined;
    // 桥已开着 → 顺带取它的实时状态（零成本：不冷启动）。回合在跑必须报 running：
    // 手机退后台断连后重订阅走的就是这条磁盘路径（thread.subscribe 刻意不冷启桥），
    // 若一律报 idle，手机会误判「回合结束」提前语音播报（2026-09-26 真机反馈）。
    const openState: any = open ? await open.bridge.getState().catch(() => null) : null;
    // running → 在飞工具确实还在途，不收口；非 running → 被中断的工具文件里没有
    // toolResult，收口掉免得远程视图永远转圈（原「磁盘快照一律 idle」的语义保留给桥没开的情况）。
    const state = remoteState(!!openState?.isStreaming, messages.length > 0);
    const snapshotModel = modelWithName(openState?.model ?? history.model);
    return {
      id: threadId,
      projectId: ref.projectId,
      title: history.sessionName || messages.find((message) => message.role === "user")?.text?.slice(0, 80) || "Thread",
      preview: messages.find((message) => message.role === "user")?.text?.slice(0, 160) || "",
      updatedAt: Date.now(),
      messageCount: messages.filter((message) => message.role === "user" || message.role === "assistant").length,
      state,
      permission,
      cwdName: basename(ref.cwd) || ref.cwd,
      model: snapshotModel,
      availableModels: remoteModelOptions([...lastKnownPiModels, ...configuredModels]),
      skills: [],
      thinkingLevel: openState?.thinkingLevel || history.thinkingLevel || "off",
      // 桥没开时不再缺字段：从 models.json 推一份，手机才能给出正确的档位列表。
      thinkingLevels: open ? await bridgeThinkingLevels(open.bridge) : configuredThinkingLevels(snapshotModel?.provider, snapshotModel?.id),
      taskMode: ref.sessionFile ? (getConfig().threadTaskModes || {})[threadUuidFromSessionFile(ref.sessionFile) ?? ""] ?? null : null,
      availableModes: remoteModeOptions(),
      contextUsage: open ? await threadContextUsage(open.getId(), compactionEstimates.get(open.getId()) ?? null) : null,
      messages: settleToolsOutsideRunningTurn(messages, state),
      pendingUiId: pendingUiIdFor(threadId),
      nextSeq: 0,
    };
  }

  function assertRemotePath(cwd: string, relativePath: string): string {
    if (!relativePath || relativePath.startsWith("/") || relativePath.startsWith("\\") || relativePath.split(/[\\/]/).includes("..")) {
      throw new RemoteProtocolError("FORBIDDEN", "Only project-relative paths are allowed");
    }
    const root = realpathSync(resolve(cwd));
    const target = resolve(root, relativePath);
    let existingParent = target;
    while (!existsSync(existingParent) && existingParent !== root) existingParent = dirname(existingParent);
    const realParent = realpathSync(existingParent);
    if (realParent !== root && !realParent.startsWith(root + sep)) throw new RemoteProtocolError("FORBIDDEN", "Path escapes project root");
    const realTarget = existsSync(target) ? realpathSync(target) : target;
    if (realTarget !== root && !realTarget.startsWith(root + sep)) throw new RemoteProtocolError("FORBIDDEN", "Path escapes project root");
    return target;
  }

  function assertRemotePreviewName(relativePath: string): void {
    const lower = relativePath.toLowerCase();
    if (/(^|[\\/])(?:\.env|credentials|secrets?|id_rsa|id_ed25519)(?:\.|$)/i.test(lower)) {
      throw new RemoteProtocolError("FORBIDDEN", "Sensitive files are not available remotely");
    }
  }

  async function ensureRemoteBridge(ref: { id: string; cwd: string; sessionFile?: string; name?: string; permission?: PermissionLevel; localId?: string }): Promise<BridgeHandle> {
    const permission = ref.sessionFile ? resolvePermission(ref.sessionFile, ref.permission) : (ref.permission || "sandbox");
    const existingId = ref.localId || ref.sessionFile;
    if (existingId && bridges.has(existingId)) {
      const existing = bridges.get(existingId)!;
      if (existing.permission !== permission) {
        existing.permission = permission;
        writeGateMode(existing.gateModeFile, permission);
        publishThreadConfigChange(
          { remoteThreadId: remoteIdForSession(ref.sessionFile), sessionFile: ref.sessionFile },
          { permission },
          "remote",
        );
      }
      return existing;
    }
    const handle = createHandle(ref.cwd, ref.sessionFile, ref.name, permission, send);
    const localId = handle.getId();
    bridges.set(localId, handle);
    remoteLocalToId.set(localId, ref.id);
    if (ref.sessionFile) remoteLocalToId.set(ref.sessionFile, ref.id);
    try {
      await handle.bridge.start();
    } catch (error) {
      if (bridges.get(localId) === handle) bridges.delete(localId);
      remoteLocalToId.delete(localId);
      if (ref.sessionFile) remoteLocalToId.delete(ref.sessionFile);
      removeGateModeFile(handle.gateModeFile);
      handle.bridge.stop();
      throw error;
    }
    if (ref.sessionFile) {
      ref.localId = handle.getId();
    } else {
      const draft = remoteDrafts.get(ref.id);
      if (draft) draft.localId = handle.getId();
    }
    return handle;
  }

  const projectService = new ProjectService(
    async (): Promise<RemoteProject[]> => {
      const projects = await remoteVisibleProjects();
      return projects.map((project) => ({
        id: remoteProjectId(project.cwd),
        name: project.name,
        threadCount: project.threads.length,
        updatedAt: remoteTimestamp(project.threads[0]?.updatedAt),
      }));
    },
    async (projectId: string) => remoteProject(projectId),
    async (projectId: string) => {
      const project = await remoteProject(projectId);
      // 置顶态：手机端菜单要显示「置顶 / 取消置顶」，列表就得如实上报
      const pinnedSet = new Set((getConfig().pinnedThreads || []).map((path) => path.toLowerCase()));
      return Promise.all(project.threads.map(async (thread) => {
        // Keep the id returned by thread.create stable after its in-memory
        // draft is promoted to a real session file.
        let state: RemoteThreadState = thread.messageCount === 0 ? "draft" : "idle";
        const live = bridges.get(thread.file);
        if (live) {
          try {
            const liveState: any = await live.bridge.getState();
            if (liveState?.isStreaming) state = "running";
          } catch {
            // A thread can finish or close while the list is being read; the
            // persisted summary remains a valid idle/draft fallback.
          }
        }
        return {
          id: remoteDraftIdForSessionFile(thread.file) || remoteThreadId(thread.file),
          projectId,
          title: thread.title,
          preview: thread.preview,
          updatedAt: remoteTimestamp(thread.updatedAt),
          messageCount: thread.messageCount,
          state,
          permission: resolvePermission(thread.file, undefined),
          pinned: pinnedSet.has(thread.file.toLowerCase()),
        };
      }));
    },
  );

  /**
   * 手机端文件附件 → 落盘 → 桌面同款 Attachment[]。
   *
   * 落盘目录与桌面「粘贴文件」一致（<userData>/temp/mpi-clipboard），这样
   * processAttachments 的内联/引用规则、以及 agent 读文件的能力完全复用，
   * 不需要为手机端另开一条通路。
   */
  const stageRemoteFiles = (files?: RemoteFileInput[]): Attachment[] =>
    (files ?? []).map((file) => ({
      ...stageClipboardFile({ name: file.name, mimeType: file.mimeType, data: file.data }),
      // 手机端视频（走 files 通道）也带封面：processAttachments 会把视频扩展名的附件
      // 交给 adoptChatVideo，那里会把这张封面一起落盘。
      ...(file.poster ? { poster: { data: file.poster, mimeType: file.posterMimeType } } : {}),
    }));

  // ---- 附件直连（P1）：令牌 + HTTP 服务 + 直连上传产物 ---------------------------------

  /** 直连令牌（能力 URL）：绑定 会话/设备/方向/时限，见 remote/attachment-tokens.ts。 */
  const attachmentTokens = new AttachmentTokenStore();
  let attachmentServer: Server | null = null;
  let attachmentHttpsServer: Server | null = null;
  let attachmentServerReady: Promise<boolean> | null = null;
  let attachmentBaseUrl: string | null = null;
  let attachmentBaseUrlResolved = false;
  /** 本进程内经写令牌上传完成的附件（名字 → 归属），消息里带 storedName 时据此放行。 */
  const uploadedAttachments = new Map<string, { threadId: string; deviceId: string; at: number }>();
  const ATTACHMENT_HTTP_PORT = Number(process.env.MPI_ATTACHMENT_PORT || 8899);
  /**
   * 带 TLS 的第二个监听（仅在配置了证书时启用）。
   *
   * 用途：经**公网**反向隧道暴露附件服务时（例如 ssh -R 绑到 ECS 的公网端口），
   * 客户端要求受信证书、且不能依赖 tailscale serve/反向代理→ 由我们自己终结 TLS。
   */
  const ATTACHMENT_HTTPS_PORT = Number(process.env.MPI_ATTACHMENT_HTTPS_PORT || 8898);
  /** tailnet 侧的对外端口（由 `scripts/setup-attachment-serve.sh` 的 --https 转发指向内部端口）。 */
  const ATTACHMENT_PUBLIC_PORT = Number(process.env.MPI_ATTACHMENT_PUBLIC_PORT || 8443);

  /**
   * 直连 URL 的基地址（tailnet 主机名 + 对外端口）。拿不到 → null（客户端回落内联/中继分片）。
   *
   * 为什么必须 **https**：PWA 从 https 页面加载，若附件 URL 是 http，浏览器会当成
   * **混合内容**直接拦掉（媒体属于可拦类型）——网页端就永远拉不到字节。Tailscale 会给本机
   * 签发真实的 Let's Encrypt 证书（*.ts.net），三端都信。
   *
   * 为什么检测而不是写死：机器名/域名因机而异，写死就等于把配置钉在一台机器上。
   * 优先级：环境变量覆盖（开发/测试） > tailscale CLI 读取 `Self.DNSName`。
   */
  async function resolveAttachmentBaseUrls(): Promise<string[]> {
    const out: string[] = [];
    const push = (raw?: string | null) => {
      const value = String(raw || "").trim().replace(/\/+$/, "");
      if (value && !out.includes(value)) out.push(value);
    };
    // 1) 局域网（同网段时最快，但不适用于手机走 5G 的情况）
    push(lanModeStatus().attachmentBase);
    // 2) 配置/环境里的公网入口（反向隧道 / 域名）
    push(process.env.MPI_ATTACHMENT_BASE_URL || getConfig().attachmentBaseUrl);
    // 3) tailnet 推导的 https 入口（手机装了 Tailscale 时可用）
    if (attachmentBaseUrlResolved) {
      push(attachmentBaseUrl);
      return out;
    }
    attachmentBaseUrlResolved = true;
    try {
      const { execFileSync } = await import("node:child_process");
      const bin = process.env.MPI_TAILSCALE_BIN || getConfig().tailscaleBin || "tailscale";
      const raw = execFileSync(bin, ["status", "--json"], { timeout: 5_000, encoding: "utf8", windowsHide: true });
      const dnsName = String(JSON.parse(raw)?.Self?.DNSName || "").replace(/\.$/, "");
      if (dnsName) {
        attachmentBaseUrl = `https://${dnsName}:${ATTACHMENT_PUBLIC_PORT}`;
        push(attachmentBaseUrl);
      } else {
        appendDiagLog("attachment-direct unavailable: tailscale reports no DNS name");
      }
    } catch (error) {
      appendDiagLog(`attachment-direct unavailable: ${String((error as Error)?.message).slice(0, 60)}`);
    }
    return out;
  }

  /**
   * 单值版本（保留给「要不要启服务」这类只需判断有无入口的地方）。
   *
   * 多入口的顺序很重要：局域网 → 公网配置 → tailnet。手机在 5G 上时局域网那条必然
   * 连不上，必须继续试后面的（客户端按 issueAttachmentUrl 回的 `bases` 逐个探测）。
   */
  async function resolveAttachmentBaseUrl(): Promise<string | null> {
    return (await resolveAttachmentBaseUrls())[0] ?? null;
  }

  /** 懒启动附件 HTTP 服务（首次需要直连时才开端口；只绑本机，由 tailscale serve 转发）。 */
  async function ensureAttachmentServer(): Promise<string | null> {
    const base = await resolveAttachmentBaseUrl();
    if (!base) return null;
    if (!attachmentServer) {
      const shared = {
        tokens: attachmentTokens,
        log: appendDiagLog,
        // 「降落到工作区」（P3-S2）：会话 → 工作目录。拿不到（草稿会话/已删）→ null，
        // 客户端收到的是「上传成功但没落到工作区」，由它自己决定要不要提示。
        workspaceDirFor: async (threadId: string): Promise<string | null> => {
          try {
            return (await remoteThread(threadId)).cwd || null;
          } catch {
            return null;
          }
        },
        onUploadComplete: ({ name, threadId, deviceId }: { name: string; threadId: string; deviceId: string }) => {
          // 字节到齐才登记：此后 `storedName` 引用与客户端的按需拉取都能过作用域校验。
          uploadedAttachments.set(name, { threadId, deviceId, at: Date.now() });
          rememberAttachmentNames(threadId, [name]);
        },
      };
      // 绑哪个地址：**广告了局域网直连就必须绑 0.0.0.0**（2026-11-05 真机：手机拿到的
      // 直连基地址是 http://<lan-ip>:8899，而服务只监听 127.0.0.1 → 局域网永远连不上，
      // 所有下载都退回中继（同网段也走 ECS，慢）。没广告内网地址时仍只绑回环，
      // 公网那条路径走反向隧道到 127.0.0.1，不需要暴露网卡。
      // 安全边界不变：每个请求仍要带 HMAC 能力令牌（绑定会话/设备/方向/时限），
      // 并在设备有 E2E 密钥时强制载荷加密。
      const attachmentHost = lanModeStatus().attachmentBase ? "0.0.0.0" : "127.0.0.1";
      const server = createAttachmentServer({
        ...shared,
        host: attachmentHost,
        port: ATTACHMENT_HTTP_PORT,
        // 附件载荷的应用层加密（见 attachment-crypto.ts）：ikm 用该设备的 E2E 会话密钥
        // （配对时协商、永不经过网络）；没建好会话的设备拿不到密钥 → 加密请求被拒。
        keyFor: (deviceId) => relayFanout?.e2eSessionKeyFor(deviceId) ?? null,
      });
      attachmentServer = server;
      attachmentServerReady = new Promise<boolean>((resolve) => {
        server.once("listening", () => resolve(true));
        server.once("error", (error) => {
          appendDiagLog(`attachment-http listen failed: ${String((error as Error)?.message).slice(0, 60)}`);
          resolve(false);
        });
      });
      // 配了证书就再起一个 https 监听（同一套 handler / 同一批 token，公网隧道走它）。
      // 证书读不到只是这条路不可用（日志留证），不影响 http 那条。
      const config = getConfig();
      if (config.attachmentCertFile && config.attachmentKeyFile) {
        try {
          attachmentHttpsServer = createAttachmentServer({
            ...shared,
            host: attachmentHost,
            port: ATTACHMENT_HTTPS_PORT,
            tls: { certFile: config.attachmentCertFile, keyFile: config.attachmentKeyFile },
          });
          attachmentHttpsServer.on("error", (error) =>
            appendDiagLog(`attachment-https listen failed: ${String((error as Error)?.message).slice(0, 60)}`),
          );
        } catch (error) {
          appendDiagLog(`attachment-https disabled: ${String((error as Error)?.message).slice(0, 60)}`);
        }
      }
    }
    if (attachmentServerReady && !(await attachmentServerReady)) return null;
    return base;
  }

  /**
   * 告诉客户端「本设备的附件载荷该不该加密」（见 attachment-crypto.ts）。
   *
   * 为什么由主机说：主机知道该设备有没有 E2E 会话密钥。客户端据此决定带 `X-MPI-Enc: v1`，
   * 而不是自己猜（猜错的结果是载荷被拒，或者更糟——客户端以为加密了、实际走了明文）。
   */
  function attachmentEncField(deviceId: string): { enc?: string } {
    return relayFanout?.e2eSessionKeyFor(deviceId) ? { enc: "v1" } : {};
  }

  /**
   * 直连上传完成的附件 → 直接拼信封（字节已经在附件区，**不能再 adopt 一次**，
   * 否则会复制成第二个文件 + 历史里出现两个名字）。
   */
  function storedVideoEnvelope(storedName: string): string | null {
    if (!uploadedAttachments.has(storedName)) return null;
    const abs = resolveChatAttachment(storedName);
    if (!abs) return null;
    // 内容寻址（P1）：外部名字就是 key，引用里显式带上 key 与可读名（界面展示用）。
    const meta = isContentKey(storedName) ? objectMeta(storedName) : null;
    return videoRefEnvelope(storedName, abs, findVideoPoster(storedName) ?? undefined, {
      ...(isContentKey(storedName) ? { key: `sha256:${storedName}` } : {}),
      ...(meta?.label ? { label: meta.label } : {}),
    });
  }

  /**
   * files 通道里的直连产物：抽出来单独成信封，并从内联列表里剔除。
   *
   * 必须在这里分开——`processAttachments` 会把视频扩展名的附件交给 `adoptChatVideo`，
   * 而直连上传的文件已经在附件区里了。
   */
  function splitStoredFiles(files?: RemoteFileInput[]): { inline?: RemoteFileInput[]; envelopes: string } {
    if (!files?.length) return { envelopes: "" };
    const inline: RemoteFileInput[] = [];
    const envelopes: string[] = [];
    for (const file of files) {
      if (!file.storedName) {
        inline.push(file);
        continue;
      }
      const envelope = storedVideoEnvelope(file.storedName);
      if (envelope) envelopes.push(envelope);
    }
    return { inline: inline.length ? inline : undefined, envelopes: envelopes.join("") };
  }

  /**
   * 手机端**视频**附件 → 落盘（与文件同一目录）→ 给 agent 留一条带 `attach="video"` 的引用。
   *
   * 两件事：① agent 只能读文件、看不了视频，所以引用必须留着（否则模型不知道有这个视频）；
   * ② 引用带 `attach="video"` 标记，远程快照据此把它换成可播放的 video 块（见 remoteMessages）。
   *
   * 只处理**内联**字节（直连产物走 stageRemoteMedia 的统一通道，见下）。
   */
  const stageRemoteVideos = (threadId: string, videos?: RemoteVideoInput[]): string =>
    (videos ?? [])
      .filter((video) => !video.storedName)
      .map((video) => {
        // 落在 <userData>/chat-attachments（**持久**区，不是 %TEMP%）：消息里的视频引用
        // 属于会话历史，文件被清理掉就只剩占位卡片。见 chat-attachment-store.ts。
        const staged = stageChatVideoBytes({
          name: undefined,
          mimeType: video.mimeType,
          data: video.data,
          poster: video.poster ? { data: video.poster, mimeType: video.posterMimeType } : undefined,
        });
        // 落盘即登记：发送端（或任何已订阅的设备）收到快照后马上就能按需拉取，
        // 不必等下一次快照生成替它登记。
        rememberAttachmentNames(threadId, [staged.name]);
        return videoRefEnvelope(staged.name, staged.abs, staged.posterName ?? undefined);
      })
      .join("");

  /**
   * 统一**媒体**通道（P3）：`media[]` 的全部 + `videos[]` 里的直连产物 → 一条媒体引用。
   *
   * kind 由 mime 推（`mediaKindForMime`）：video 仍写 `attach="video"`（存量客户端与旧引用格式
   * 原样兼容）；audio / file 写 `attach="media" kind=…`（快照据此生成对应的块）。
   *
   * `videos[]` 是**兼容别名**：旧客户端只发它，主机内部折算进同一条路，所以新通道上线不需要
   * 客户端同步升级。
   */
  const stageRemoteMedia = (media: RemoteMediaInput[] | undefined, videos: RemoteVideoInput[] | undefined): string => {
    const entries: RemoteMediaInput[] = [
      ...(media ?? []),
      ...(videos ?? [])
        .filter((video) => Boolean(video.storedName))
        .map((video) => ({
          storedName: video.storedName as string,
          ...(video.mimeType ? { mimeType: video.mimeType } : {}),
          ...(video.poster ? { poster: video.poster } : {}),
          ...(video.posterMimeType ? { posterMimeType: video.posterMimeType } : {}),
        })),
    ];
    const out: string[] = [];
    for (const entry of entries) {
      if (!entry.storedName) continue;
      const kind = mediaKindForMime(entry.mimeType, entry.label);
      if (kind === "video") {
        // 直连上传时封面走的是 POST /att/<token>；万一那一步失败，消息里还会再带一份
        // （客户端不知道主机到底写没写成）——这里补写一次，写入是幂等的。
        if (entry.poster) {
          storeVideoPoster(entry.storedName, { data: entry.poster, mimeType: entry.posterMimeType });
        }
        const direct = storedVideoEnvelope(entry.storedName);
        if (direct) out.push(direct);
        // 令牌过期/文件被清 → 当作没传过（不静默丢消息：客户端会看到块缺失）
        else appendDiagLog(`attachment stored-ref dropped name=${entry.storedName.slice(0, 36)}`);
        continue;
      }
      // 音/图/文件：统一 media 引用。字节已由直连上传登记过，这里只还原引用。
      if (!uploadedAttachments.has(entry.storedName)) {
        appendDiagLog(`attachment media dropped name=${entry.storedName.slice(0, 36)}`);
        continue;
      }
      const abs = resolveChatAttachment(entry.storedName);
      if (!abs) {
        appendDiagLog(`attachment media missing name=${entry.storedName.slice(0, 36)}`);
        continue;
      }
      const meta = isContentKey(entry.storedName) ? objectMeta(entry.storedName) : null;
      const label = entry.label || meta?.label || "";
      if (kind === "file") {
        // 普通文件（非媒体）：给 agent 一条可读引用就行。**不带** `attach` 标记，
        // 快照因此不会为它生成块（与桌面拖入文件同一形式）。
        const esc = (value: string) => String(value).replace(/"/g, "&quot;");
        out.push(`\n\n<file name="${esc(label || entry.storedName)}" path="${esc(abs)}" note="attached file; read it with file tools" />`);
        continue;
      }
      out.push(
        mediaRefEnvelope({
          name: entry.storedName,
          abs,
          kind,
          ...(isContentKey(entry.storedName) ? { key: `sha256:${entry.storedName}` } : {}),
          ...(label ? { label } : {}),
          ...(meta?.size ? { size: meta.size } : {}),
        }),
      );
    }
    return out.join("");
  };

  /**
   * P3-S3a：把「带内容 key 的图片」解析成喂给模型的图片。
   *
   * 客户端（S3 起）发图的姿势：原图走直连通道上传（内容寻址、去重），prompt 里只带一张小缩略图
   * + key。主机在这里把**原图**从对象库读回来喂给 pi（agent 拿全分辨率），并把 key/缩略图写成
   * media 信封（快照与其它客户端靠它按需拉原图）。
   *
   * 回落：没 key（老客户端）/ 对象已不在 / 大得离谱——统统用客户端带来的内联数据。
   */
  const resolveKeyedImages = (images: RemoteImageInput[] | undefined): { images: RemoteImageInput[]; envelopes: string } => {
    if (!images?.length) return { images: [], envelopes: "" };
    const out: RemoteImageInput[] = [];
    let envelopes = "";
    for (const image of images) {
      const fromObject = image.key ? agentImageFor(image.key) : null;
      if (!fromObject) {
        if (image.data) {
          out.push({ type: "image", data: image.data, mimeType: image.mimeType });
        } else {
          appendDiagLog(`remote image key=${String(image.key || "-").slice(0, 16)} unavailable → skipped`);
        }
        continue;
      }
      const thumbName = image.thumbnail
        ? storeThumbnail(image.key as string, { data: image.thumbnail, mimeType: image.thumbnailMimeType || "image/jpeg" })
        : null;
      out.push({ type: "image", data: fromObject.data, mimeType: image.mimeType || fromObject.mime });
      envelopes += mediaRefEnvelope({
        name: image.key as string,
        abs: fromObject.abs,
        kind: "image",
        key: `sha256:${image.key}`,
        ...(fromObject.label ? { label: fromObject.label } : {}),
        ...(thumbName || fromObject.thumb ? { thumb: thumbName || (fromObject.thumb as string) } : {}),
        size: Math.floor((fromObject.data.length * 3) / 4),
      });
      appendDiagLog(`remote image from object key=${String(image.key).slice(0, 16)} thumb=${thumbName ? 1 : 0}`);
    }
    return { images: out, envelopes };
  };

  const threadService = new ThreadService(
    (threadId) => remoteSnapshot(threadId),
    async (projectId, name, permission = "sandbox") => {
      const project = await remoteProject(projectId);
      const id = `draft-${randomUUID()}`;
      const draft: { cwd: string; projectId: string; name?: string; permission: PermissionLevel; sessionFile?: string; localId?: string } = {
        cwd: project.cwd,
        projectId,
        name,
        permission,
      };
      remoteDrafts.set(id, draft);
      try {
        // A remote-created thread must be a real session immediately. The
        // desktop sidebar is backed by scanProjects(), which only sees Pi's
        // persisted JSONL sessions; leaving this as an in-memory draft made
        // the thread invisible until the first prompt was sent.
        const bridge = await ensureRemoteBridge({ id, ...draft });
        let state: any = await bridge.bridge.getState();
        if (!state?.sessionFile) {
          await bridge.bridge.newSession();
          state = await bridge.bridge.getState();
        }
        if (!state?.sessionFile) throw new Error("Pi did not create a session for the new thread");

        const previousLocalId = bridge.getId();
        draft.sessionFile = state.sessionFile;
        draft.localId = state.sessionFile;
        remoteLocalToId.delete(previousLocalId);
        remoteLocalToId.set(state.sessionFile, id);
        bridge.setId(state.sessionFile);
        // 会话名要显式落到 pi 里：`name` 参数以前只留在 draft 上（等于被忽略），
        // 于是新会话的标题全靠 pi 从首条消息推导——交接场景下那必然重名。
        if (name) {
          await bridge.bridge.setSessionName(name).catch(() => undefined);
        }
        const perms = getConfig().threadPermissions;
        if (perms[state.sessionFile] !== permission) {
          updateConfig({ threadPermissions: { ...perms, [state.sessionFile]: permission } });
        }
        invalidateRemoteProjects();
        // The renderer's project index is disk-backed too. Notify it as soon
        // as the session file exists so an already-open sidebar updates.
        send("pi:projects-changed", { cwd: project.cwd, sessionFile: state.sessionFile });
        return remoteSnapshot(id, { live: true });
      } catch (error) {
        remoteDrafts.delete(id);
        const localId = draft.localId;
        const handle = localId ? bridges.get(localId) : undefined;
        if (localId && handle) {
          bridges.delete(localId);
          remoteLocalToId.delete(localId);
          removeGateModeFile(handle.gateModeFile);
          handle.bridge.stop();
        }
        throw error;
      }
    },
    async (threadId, text, images, files, videos, media, source) => {
      // 来源只用于审计与后续的确认卡片（src/main/prompt-source.ts），不影响投递。
      notePromptSource(threadId, source);
      // 手机端「点发送卡五六秒」的取证点：建桥（冷启动 pi）与真正投递分两段计时。
      const t0 = Date.now();
      const ref = await remoteThread(threadId);
      const bridge = await ensureRemoteBridge(ref);
      const tBridge = Date.now();
      // 文件先落盘，再按桌面同款规则内联/引用（图片仍直传模型）；视频另走一条：
      // 落盘 + 带标记的引用（客户端把它换成可播放的 video 块）。
      const directFiles = splitStoredFiles(files);
      const keyed = resolveKeyedImages(images);
      const staged = processAttachments(
        stageRemoteFiles(directFiles.inline),
        text + directFiles.envelopes + stageRemoteVideos(threadId, videos) + stageRemoteMedia(media, videos) + keyed.envelopes,
      );
      let queuedAs: "followUp" | undefined;
      try {
        await bridge.bridge.prompt(staged.text, [...keyed.images, ...staged.images]);
      } catch (error) {
        // 手机端的 running 状态滞后于主机（冷启动建桥 / agent_start 事件未到达的窗口内连发），
        // 裸 prompt 撞上运行中的回合会被 SDK 拒绝。回退 followUp：排队到当前回合结束再投递——
        // 与手机端「待处理后续」横幅同语义（要立即插入时 PWA 会显式发 steer）。
        // queuedAs 随响应带回，PWA 据此显示排队提示而不是静默吞掉。
        const detail = error instanceof Error ? error.message : String(error);
        if (!/already processing/i.test(detail)) throw error;
        appendDiagLog(`remote prompt busy → queued as followUp (${threadId.slice(0, 12)})`);
        await bridge.bridge.followUp(staged.text, [...keyed.images, ...staged.images]);
        queuedAs = "followUp";
      }
      const tSent = Date.now();
      if (tSent - t0 > 500) {
        appendDiagLog(`prompt slow total=${tSent - t0}ms bridge=${tBridge - t0}ms send=${tSent - tBridge}ms bytes=${(text || "").length}`);
      }
      const state: any = await bridge.bridge.getState();
      if (state?.sessionFile) {
        const draft = remoteDrafts.get(threadId);
        if (draft) {
          draft.sessionFile = state.sessionFile;
          draft.localId = state.sessionFile;
        }
        remoteLocalToId.set(state.sessionFile, threadId);
        bridge.setId(state.sessionFile);
        const perms = getConfig().threadPermissions;
        if (perms[state.sessionFile] !== bridge.permission) {
          updateConfig({ threadPermissions: { ...perms, [state.sessionFile]: bridge.permission } });
        }
        if (!ref.sessionFile) send("pi:projects-changed", { cwd: ref.cwd, sessionFile: state.sessionFile });
      }
      invalidateRemoteProjects();
      return queuedAs ? { ok: true, queuedAs } : { ok: true };
    },
    async (threadId, text, images, files, videos, media) => {
      const bridge = await ensureRemoteBridge(await remoteThread(threadId));
      const directFiles = splitStoredFiles(files);
      const keyed = resolveKeyedImages(images);
      const staged = processAttachments(
        stageRemoteFiles(directFiles.inline),
        text + directFiles.envelopes + stageRemoteVideos(threadId, videos) + stageRemoteMedia(media, videos) + keyed.envelopes,
      );
      await bridge.bridge.steer(staged.text, [...keyed.images, ...staged.images]);
      return { ok: true };
    },
    async (threadId, text, images, files, videos, media) => {
      const bridge = await ensureRemoteBridge(await remoteThread(threadId));
      const directFiles = splitStoredFiles(files);
      const keyed = resolveKeyedImages(images);
      const staged = processAttachments(
        stageRemoteFiles(directFiles.inline),
        text + directFiles.envelopes + stageRemoteVideos(threadId, videos) + stageRemoteMedia(media, videos) + keyed.envelopes,
      );
      await bridge.bridge.followUp(staged.text, [...keyed.images, ...staged.images]);
      return { ok: true };
    },
    async (threadId) => {
      const ref = await remoteThread(threadId);
      const bridge = [ref.localId, ref.sessionFile]
        .filter((id): id is string => Boolean(id))
        .map((id) => bridges.get(id))
        .find(Boolean);
      if (!bridge) return { ok: true, alreadyStopped: true };
      await bridge.bridge.abort();
      return { ok: true };
    },
  );

  const filePreviewService = new FilePreviewService(
    async (projectId, relativePath) => {
      const project = await remoteProject(projectId);
      // Validate before listing so a path escape is rejected even though listDir re-checks.
      if (relativePath) assertRemotePath(project.cwd, relativePath);
      const rel = relativePath || undefined;
      return listDir(project.cwd, rel)
        .filter((node) => !/(^|[\\/])(?:\.env|credentials|secrets?|id_rsa|id_ed25519)(?:\.|$)/i.test(node.rel))
        .map((node) => ({ name: node.name, rel: node.rel, isDir: node.isDir, ext: node.ext, size: node.size }));
    },
    async (projectId, relativePath) => {
      const project = await remoteProject(projectId);
      assertRemotePreviewName(relativePath);
      const target = assertRemotePath(project.cwd, relativePath);
      const preview = readRemotePreview(target);
      if (!["text", "markdown", "html", "image", "xlsx"].includes(preview.kind)) throw new RemoteProtocolError("UNSUPPORTED", "Only text, Markdown, HTML, image and Excel previews are available remotely");
      const maxRemoteTextChars = preview.kind === "xlsx" ? 1_200_000 : 524_288;
      if (preview.text && preview.text.length > maxRemoteTextChars) {
        if (preview.kind === "xlsx") throw new RemoteProtocolError("PAYLOAD_TOO_LARGE", "Spreadsheet preview is too large");
        preview.text = preview.text.slice(0, maxRemoteTextChars);
      }
      if (preview.base64 && preview.base64.length > 2_800_000) throw new RemoteProtocolError("PAYLOAD_TOO_LARGE", "Preview is too large");
      if (preview.message) preview.message = remoteSafeString(preview.message);
      delete preview.previewUrl;
      return preview;
    },
  );

  const remoteBackend: RemoteBackend = {
    // 附件中继分片上传（2026-10-09）：与 HTTP 直连**共用**令牌表与落盘/校验逻辑，
    // 只是把 PUT 分片搬到了加密通道上——任何主机、零配置可用（新装机没有公网入口也能发大附件）。
    uploadAttachment: (input) =>
      uploadAttachmentChunk(
        {
          tokens: attachmentTokens,
          workspaceDirFor: async (threadId) => {
            try {
              return (await remoteThread(threadId)).cwd || null;
            } catch {
              return null;
            }
          },
          onUploadComplete: ({ name, threadId, deviceId }) => {
            uploadedAttachments.set(name, { threadId, deviceId, at: Date.now() });
            rememberAttachmentNames(threadId, [name]);
          },
          log: appendDiagLog,
        },
        input,
      ),
    // S6：手机拉一次就知道主机现在走哪几条中继、首选哪条（顺序 = 列表顺序）
    getRelayInfo: () => ({
      relayUrls: phoneTicketAddresses(),
      relayMode: getConfig().relayMode,
      activeChannelId: getConfig().activeChannelId || "",
    }),
    listProjects: () => projectService.list(),
    listThreads: (projectId) => projectService.listThreads(projectId),
    getThread: async (threadId, options) => {
      const snapshot = await remoteSnapshot(threadId, options);
      const result = applyIncrementalSnapshot(snapshot, options?.haveMessageId);
      // 取证：增量到底命中没。锚点对不上是「每次打开都重下全量」的真凶，而它从
      // bytes 日志看不出来（那一行是裁剪前发的，跟增量无关）。
      if (options?.haveMessageId) {
        appendDiagLog(
          `remote-snapshot incremental=${result.incremental ? "hit" : "miss"} thread=${threadId.slice(0, 12)} ` +
            `anchor=${options.haveMessageId.slice(0, 28)} sent=${result.messages.length}/${snapshot.messages.length}`,
        );
      }
      return result;
    },
    createThread: (projectId, name, permission) => threadService.create(projectId, name, permission),
    setPermission: async (threadId, permission) => {
      const ref = await remoteThread(threadId);
      const draft = remoteDrafts.get(threadId);
      if (draft) draft.permission = permission;
      if (ref.sessionFile) {
        const perms = getConfig().threadPermissions;
        updateConfig({ threadPermissions: { ...perms, [ref.sessionFile]: permission } });
      }
      const existingId = ref.localId || ref.sessionFile;
      const handle = existingId ? bridges.get(existingId) : undefined;
      if (handle) {
        handle.permission = permission;
        writeGateMode(handle.gateModeFile, permission);
      }
      publishThreadConfigChange(
        { remoteThreadId: remoteIdForSession(ref.sessionFile) ?? threadId, sessionFile: ref.sessionFile },
        { permission },
        "remote",
      );
      return remoteSnapshot(threadId, { live: true });
    },
    setModel: async (threadId, provider, modelId) => {
      const ref = await remoteThread(threadId);
      const handle = await ensureRemoteBridge(ref);
      let available: any = await handle.bridge.getAvailableModels();
      let models = remoteModelOptions([...modelArray(available), ...configuredRemoteModelOptions()]);
      if (!models.some((model) => model.provider === provider && model.id === modelId)) {
        try {
          available = await handle.bridge.refreshModels();
          models = remoteModelOptions([...modelArray(available), ...configuredRemoteModelOptions()]);
        } catch {
          // The configured models fallback remains usable when the host's
          // optional refresh command is unavailable on an older Pi runtime.
        }
      }
      const allowed = models.some((model) => model.provider === provider && model.id === modelId);
      if (!allowed) throw new RemoteProtocolError("MODEL_UNAVAILABLE", "That model is not available on the MPI host");
      // 切模型走统一入口：顺带把被 pi 夹紧的思考等级按用户本意复位（广播也在里面发）。
      // 只 return 响应快照的话只有发起端知道，别的端 chip 会停在旧值到下次 resync。
      await applyModelSwitchWithThinking(
        { remoteThreadId: remoteIdForSession(ref.sessionFile) ?? threadId, sessionFile: ref.sessionFile },
        handle,
        provider,
        modelId,
        "remote",
      );
      return remoteSnapshot(threadId, { live: true });
    },
    setThinking: async (threadId, level) => {
      const ref = await remoteThread(threadId);
      const handle = await ensureRemoteBridge(ref);
      const levels = await bridgeThinkingLevels(handle.bridge);
      // 档位未知（旧 runtime / RPC 失败）时不拦，让 pi 自己定；知道就明确报错而不是静默失败。
      if (levels && !isThinkingLevelAllowed(level, levels)) {
        throw new RemoteProtocolError(
          "THINKING_UNAVAILABLE",
          `That thinking level is not available for the current model (available: ${levels.join(", ")})`,
        );
      }
      await handle.bridge.setThinkingLevel(level);
      // 记下用户本意：之后切模型被夹紧时按它复位。
      writeThinkingIntent(threadThinkingKey(handle.getId() || ref.sessionFile || threadId), level);
      // 与桌面/其它手机同步（publishThreadConfigChange 同时走 remoteEventHub 与 IPC）
      publishThreadConfigChange(
        { remoteThreadId: remoteIdForSession(ref.sessionFile) ?? threadId, sessionFile: ref.sessionFile },
        { thinkingLevel: level },
        "remote",
      );
      return remoteSnapshot(threadId, { live: true });
    },
    setMode: async (threadId, modeId) => {
      const ref = await remoteThread(threadId);
      const cfg = getConfig();
      const language: "zh" | "en" = cfg.language === "en" ? "en" : "zh";
      const id = typeof modeId === "string" ? modeId.trim() : "";
      const mode = id ? resolveModeById(cfg.taskModes, id, language) : null;
      if (id && !mode) throw new RemoteProtocolError("MODE_UNAVAILABLE", "That task mode is not available on the MPI host");

      // 模式 id 必须归属一个会话 UUID：状态文件与 config.threadTaskModes 都按
      // UUID 索引（与 mpi-taskmode 扩展的推导保持一致）。
      const key = ref.sessionFile
        ? threadUuidFromSessionFile(ref.sessionFile) || /^boot:(.+)$/.exec(ref.sessionFile)?.[1] || null
        : null;
      const handle = ref.sessionFile || ref.localId ? await ensureRemoteBridge(ref) : null;
      const liveId = handle?.getId() ?? ref.sessionFile ?? ref.localId ?? null;
      const uuid = key ?? (liveId ? threadUuidFromSessionFile(liveId) : null);

      if (!uuid) throw new RemoteProtocolError("NOT_FOUND", "Thread has no session yet — send a message first");

      const plan = mode ? planModeApplication(mode) : null;

      // 1) 权限：模式带权限就应用（enforce=readonly 已在 plan 里钉死）
      const permission = plan?.permission;
      if (permission) {
        if (ref.sessionFile) {
          const perms = getConfig().threadPermissions;
          updateConfig({ threadPermissions: { ...perms, [ref.sessionFile]: permission } });
        }
        const draft = remoteDrafts.get(threadId);
        if (draft) draft.permission = permission;
        if (handle) {
          handle.permission = permission;
          writeGateMode(handle.gateModeFile, permission);
        }
      }

      // 2) 行为状态文件（指令/说明书/强制只读）；空内容 = 删除文件
      const dir = join(getConfigDir(), "taskmodes");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${uuid}.json`);
      const state = plan?.state ?? null;
      if (!state) {
        try {
          unlinkSync(file);
        } catch {
          /* 本来就不存在 */
        }
      } else {
        const rawSpec = state.specFile;
        const specFile = rawSpec.startsWith("@agent/")
          ? join(getAgentDir(), rawSpec.slice("@agent/".length))
          : isAbsolute(rawSpec)
            ? rawSpec
            : "";
        writeFileSync(
          file,
          JSON.stringify({ instructions: state.instructions, specFile, ...(state.enforce ? { enforce: state.enforce } : {}) }),
          "utf8",
        );
      }

      // 3) config.threadTaskModes[uuid]（重启/重开后的恢复依据，也进 snapshot）
      const modes = { ...(getConfig().threadTaskModes || {}) };
      if (id) modes[uuid] = id;
      else delete modes[uuid];
      updateConfig({ threadTaskModes: modes });

      // 4) 思考等级（模型不属模式）
      let thinkingLevel: string | undefined;
      if (plan?.thinking && handle) {
        try {
          await handle.bridge.setThinkingLevel(plan.thinking);
          const st: any = await handle.bridge.getState();
          thinkingLevel = st?.thinkingLevel ?? plan.thinking;
        } catch {
          thinkingLevel = plan.thinking; // 旧 runtime 不支持时仍广播预期值
        }
        // 模式预设也算「用户本意」：不记的话，之后一切模型被夹到低档就再也回不来了。
        writeThinkingIntent(threadThinkingKey(ref.sessionFile || handle.getId() || threadId), plan.thinking);
      }

      publishThreadConfigChange(
        { remoteThreadId: remoteIdForSession(ref.sessionFile) ?? threadId, sessionFile: ref.sessionFile },
        {
          taskMode: id || null,
          ...(permission ? { permission } : {}),
          ...(thinkingLevel ? { thinkingLevel } : {}),
        },
        "remote",
      );
      return remoteSnapshot(threadId, { live: true });
    },
    prompt: (threadId, text, images, files, videos, media, source) => threadService.prompt(threadId, text, images, files, videos, media, source),
    steer: (threadId, text, images, files, videos, media) => threadService.steer(threadId, text, images, files, videos, media),
    followUp: (threadId, text, images, files, videos, media) => threadService.followUp(threadId, text, images, files, videos, media),
    abort: (threadId) => threadService.abort(threadId),
    renameThread: async (threadId, name) => {
      const ref = await remoteThread(threadId);
      const handle = await ensureRemoteBridge(ref);
      await handle.bridge.setSessionName(name);
      return { ok: true };
    },
    setThreadPinned: async (threadId, pinned) => {
      const ref = await remoteThread(threadId);
      if (!ref.sessionFile) throw new RemoteProtocolError("INVALID_REQUEST", "草稿会话不能置顶");
      const cfg = getConfig();
      const target = ref.sessionFile.toLowerCase();
      const next = (cfg.pinnedThreads || []).filter((path) => path.toLowerCase() !== target);
      // 新置顶追加到列表末尾，保留既有手动顺序（与桌面 app:setThreadPinned 一致）
      if (pinned) next.push(ref.sessionFile);
      updateConfig({ pinnedThreads: next });
      invalidateRemoteProjects();
      return { ok: true, pinned };
    },
    deleteThread: async (threadId) => {
      const ref = await remoteThread(threadId);
      if (!ref.sessionFile) throw new RemoteProtocolError("INVALID_REQUEST", "草稿会话不能删除");
      // 复用桌面端同一实现：停桥 → 回收站 → 清理 config 与手机端映射
      return deleteSessionThreadByFile(ref.sessionFile, { cwd: ref.cwd });
    },
    compact: async (threadId, instructions) => {
      const ref = await remoteThread(threadId);
      const handle = await ensureRemoteBridge(ref);
      // 压缩要读整个会话并调用 LLM，给手机端留足时间（与桌面按钮同一实现）。
      return handle.bridge.compact(instructions);
    },
    handoff: async (threadId) => {
      // 手机端「交接新对话」：与桌面右上角按钮同一套语义——生成交接文档 → 新开会话 →
      // 首条提示词指向文档。**配置继承顺序与桌面 store.handoffToNewSession 保持一致**：
      // 任务模式 → 模型 → 思考等级 → 权限（任务模式会连带写 thinking 与权限，所以必须最先应用）。
      //
      // 过程用 `handoff_progress` 事件推给客户端：一次交接实测十几秒到一分钟（生成文档是
      // 整轮 LLM），手机端毫无反馈时用户分不清「在等」和「挂了」（2026-10-26 用户反馈）。
      const ref = await remoteThread(threadId);
      if (!ref.sessionFile) throw new RemoteProtocolError("INVALID_REQUEST", "会话尚未落盘，无法交接");
      const startedAt = Date.now();
      const phase = (name: string, extra: Record<string, unknown> = {}) => {
        remoteEventHub.publish(threadId, {
          kind: "handoff_progress",
          data: { phase: name, startedAt, elapsedMs: Date.now() - startedAt, ...extra },
        });
        appendDiagLog(`handoff-progress thread=${threadId.slice(0, 12)} phase=${name} elapsed=${Date.now() - startedAt}ms`);
      };
      try {
        const source = await threadService.get(threadId).catch(() => null);
        const zh = getConfig().language === "zh";
        phase("doc");
        // 文档由**源会话自己**写（会话内一轮，对话里可见）：它有最完整的上下文，
        // 还能自己读文件/查待办，而不是把截断的纯文本片段丢给一个旁路 HTTP 调用。
        const docBridge = await ensureRemoteBridge(ref);
        const doc = await generateHandoffDocInSession(docBridge, ref.cwd, ref.sessionFile, zh ? "zh" : "en");
        if (!doc.ok) throw new Error(doc.error || "handoff doc failed");
        phase("create", { docPath: doc.path, title: doc.title });
        // 注意：create 的第一个参数是**远程项目 id**（opaque），不是 cwd 路径。
        // 第二个参数是会话名：用交接文档的一级标题——不传的话 pi 会拿首条消息推导标题，
        // 而交接的首条消息每次都是同一句「本会话从上一个会话交接而来」，于是所有交接
        // 会话的标题长得一模一样（用户 2026-10-26 反馈）。
        const created = await threadService.create(ref.projectId, doc.title, (source?.permission as any) || "sandbox");
        const newId = created.id;
        phase("config", { threadId: newId });
        // ① 任务模式最先：setMode 会连带写 thinking 与权限，放后面会把继承值覆盖掉。
        const sourceMode = typeof source?.taskMode === "string" ? source.taskMode : "";
        if (sourceMode) {
          try {
            await remoteBackend.setMode(newId, sourceMode);
          } catch (e) {
            console.warn("[handoff] inherit task mode failed:", (e as Error)?.message || String(e));
          }
        }
        // ② 模型：不继承会落到项目默认模型，可能指向不可达端点（实测：一整页 Connection error）。
        if (source?.model?.provider && source.model.id) {
          try {
            await remoteBackend.setModel(newId, source.model.provider, source.model.id);
          } catch (e) {
            console.warn("[handoff] inherit model failed:", (e as Error)?.message || String(e));
          }
        }
        // ③ 思考等级（切模型的夹紧已由 setModel 内部复位，这里落回源会话本意）
        if (source?.thinkingLevel) {
          try {
            await remoteBackend.setThinking(newId, source.thinkingLevel);
          } catch (e) {
            console.warn("[handoff] inherit thinking failed:", (e as Error)?.message || String(e));
          }
        }
        // ④ 权限：create 已带，但任务模式可能覆盖过，最后再按源会话落一次。
        if (source?.permission) {
          try {
            await remoteBackend.setPermission(newId, source.permission);
          } catch (e) {
            console.warn("[handoff] inherit permission failed:", (e as Error)?.message || String(e));
          }
        }
        phase("prompt", { threadId: newId });
        const kickoff = zh
          ? `本会话从上一个会话交接而来。\n先读交接文档：${doc.path}\n然后从文档里的「未完成 / 下一步」接着做；有不清楚的地方先问我。`
          : `This session continues from a previous one.\nRead the handoff document first: ${doc.path}\nThen pick up from its "Next steps" section; ask me if something is unclear.`;
        // 第 7 个参数是 prompt 来源（src/main/prompt-source.ts）。交接的启动方在
        // 这里没有传到，先显式传 undefined（P2 接确认卡片时改成从调用方带下来）。
        await threadService.prompt(newId, kickoff, undefined, undefined, undefined, undefined, undefined);
        phase("done", { threadId: newId, docPath: doc.path });
        return { threadId: newId, docPath: doc.path };
      } catch (e) {
        // 失败也要让客户端收起「等待中」并看到原因，否则手机端会一直转圈。
        phase("error", { message: (e as Error)?.message || String(e) });
        throw e;
      }
    },
    fileTree: (projectId, relativePath) => filePreviewService.tree(projectId, relativePath),
    filePreview: (projectId, relativePath) => filePreviewService.preview(projectId, relativePath),
    issueAttachmentUrl: async (threadId, deviceId, input) => {
      // 直连不可用时**仍然签发令牌**，只是不给 URL（客户端据此改走中继分片
      // `attachment.upload`）。两条路共用同一套令牌与落盘/校验逻辑，所以没有理由
      // 因为「这台机器没有公网入口」就把整个附件上传拒掉——新装的机器（如 MiniBox）
      // 正是这种情况，旧那套公网隧道又已废弃（2026-10-09）。
      const base = await ensureAttachmentServer();
      const bases = await resolveAttachmentBaseUrls();
      if (input.mode === "read") {
        const name = input.name || "";
        // 作用域沿用按需拉取那一套（只能取本会话引用过的附件）。
        if (!(await attachmentNameAllowed(threadId, name))) {
          throw new RemoteProtocolError("NOT_FOUND", "Attachment is not available for this thread");
        }
        const token = attachmentTokens.mint({ mode: "read", threadId, deviceId, name, ...(input.mimeType ? { mimeType: input.mimeType } : {}) });
        appendDiagLog(`attachment-direct mint read name=${name.slice(0, 36)} dev=${deviceId.slice(0, 12)}`);
        return {
          url: base ? `${base}/att/${token.token}` : "",
          bases,
          token: token.token,
          name,
          expiresAt: token.expiresAt,
          ...attachmentEncField(deviceId),
        };
      }
      // 写入令牌。
      // 内容寻址（P1，见 docs/attachment-content-addressing.md）：客户端**先算好**整文件 SHA-256 再 mint →
      //   ① 主机已有该对象 → 直接回 deduped（客户端一个字节都不用传，重发同一视频秒完成）；
      //   ② 否则令牌里带上哈希，收齐时主机自己再算一遍比对（不符则拒），成品进 objects/，name 就是 key。
      // 老客户端不发 sha256 → 走老路（主机预分配 `<uuid>-原名`，平铺落盘）。
      const contentKey =
        typeof input.sha256 === "string" && SHA256_RE.test(input.sha256.toLowerCase()) ? input.sha256.toLowerCase() : "";
      const label = input.originalName ? basename(String(input.originalName)) : "";
      // 「降落到工作区」（P3-S2）：目标目录由**主机**从会话解析（客户端只能给 threadId，
      // 不能指定往哪个目录写——否则就是个任意写入口子）。
      const wantsWorkspace = input.workspace === true;
      const workspaceDir = wantsWorkspace ? (await remoteThread(threadId)).cwd : "";
      if (contentKey && hasObject(contentKey)) {
        // 同一内容已在库（可能是别的会话/别的设备上传的）：只登记本会话的引用权，不落新文件。
        // 同时登记进 uploadedAttachments —— 客户端随后发消息时会带 `storedName`（就是这把 key），
        // 消息拼装靠它才能把视频引用还原出来。
        uploadedAttachments.set(contentKey, { threadId, deviceId, at: Date.now() });
        rememberAttachmentNames(threadId, [contentKey]);
        // ⚠️ 「降落到工作区」不能被去重短路：去重省的只是**传输**，文件仍然要出现在工作目录里
        // （除非如此，重发同一份大文件时 agent 就看不到它了）。
        const materialized =
          wantsWorkspace && workspaceDir ? materializeIntoWorkspace({ name: contentKey, workspaceDir }) : null;
        appendDiagLog(
          `attachment-direct mint write key=${contentKey.slice(0, 16)} dev=${deviceId.slice(0, 12)} deduped=1${materialized ? " workspace=1" : ""}`,
        );
        return {
          url: "",
          token: "",
          name: contentKey,
          key: `sha256:${contentKey}`,
          ...(label ? { label } : {}),
          deduped: true,
          expiresAt: 0,
          ...(materialized ? { workspacePath: materialized.abs, workspaceName: materialized.name } : {}),
        };
      }
      // 名字由主机预分配（客户端无法自己指定名字，也就无法覆盖别人的附件）；内容寻址时就是 key 本身。
      const name = contentKey || reserveVideoName(input.originalName, input.mimeType);
      const token = attachmentTokens.mint({
        mode: "write",
        threadId,
        deviceId,
        name,
        ...(input.size ? { size: input.size } : {}),
        ...(input.mimeType ? { mimeType: input.mimeType } : {}),
        ...(contentKey ? { sha256: contentKey } : {}),
        ...(label ? { label } : {}),
        ...(wantsWorkspace ? { workspace: true } : {}),
      });
      appendDiagLog(
        `attachment-direct mint write ${contentKey ? `key=${contentKey.slice(0, 16)}` : `name=${name.slice(0, 36)}`} dev=${deviceId.slice(0, 12)} size=${input.size ?? "?"}`,
      );
      return {
        url: base ? `${base}/att/${token.token}` : "",
        bases,
        token: token.token,
        name,
        ...(contentKey ? { key: `sha256:${contentKey}`, deduped: false } : {}),
        ...(wantsWorkspace ? { workspace: true } : {}),
        expiresAt: token.expiresAt,
        ...attachmentEncField(deviceId),
      };
    },
    fetchAttachment: async (threadId, name, offset): Promise<RemoteAttachmentChunk> => {
      // 作用域校验在前：不区分「名字非法」「文件已被清理」「不属于该会话」——
      // 一律 NOT_FOUND，避免这个接口变成探测附件区是否存在某个名字的工具。
      if (!(await attachmentNameAllowed(threadId, name))) {
        throw new RemoteProtocolError("NOT_FOUND", "Attachment is not available for this thread");
      }
      const slice = readAttachmentSlice(name, offset, ATTACHMENT_FETCH_CHUNK_BYTES);
      if (!slice) throw new RemoteProtocolError("NOT_FOUND", "Attachment is no longer available");
      // 取证：一次播放有几十片，只记起始片与末片，否则日志会被刷爆。
      if (slice.offset === 0 || slice.eof) {
        appendDiagLog(
          `remote-attach fetch name=${name.slice(0, 48)} off=${slice.offset} len=${slice.data.length} size=${slice.size} eof=${slice.eof}`,
        );
      }
      return {
        name,
        size: slice.size,
        offset: slice.offset,
        length: slice.data.length,
        eof: slice.eof,
        data: slice.data.toString("base64"),
      };
    },
    respondUi: async (threadId, requestId, payload) => {
      const pending = remoteUiRequests.get(requestId);
      if (!pending || pending.threadId !== threadId) throw new RemoteProtocolError("NOT_FOUND", "UI request is no longer pending");
      const bridge = bridges.get(pending.localId);
      if (!bridge) throw new RemoteProtocolError("DISCONNECTED", "Thread is no longer connected");
      bridge.bridge.respondExtUi(requestId, payload);
      if (bridge.pendingExtUi > 0) bridge.pendingExtUi--;
      remoteUiRequests.delete(requestId);
      // 手机端应答后 pi 会继续跑，但桌面端的卡片/弹窗只认本地点击（store.extuiQueue
      // 只在 respondExtUi / 关闭会话时清理）。这里显式告知 renderer 收起对应 UI，
      // 否则桌面会一直挂着一张已经失效的确认卡。
      send("pi:extuiResolved", { threadId: pending.localId, id: requestId, source: "remote" });
      return { ok: true };
    },
    storePushSubscription: async (deviceId, subscription) => {
      // S7 WebPush：持久化 + 同步给 relay（uplink 未配置时静默 no-op）。
      relayFanout?.storePushSubscription(deviceId, subscription);
      return { ok: true };
    },
    sttTranscribe: async (audioB64: string) => {
      // Phone voice memo → same STT endpoint as the desktop mic (voice config /
      // local-voice app), with the gateway's raw-WAV endpoint as fallback.
      // sampleRate is accepted by the protocol but unused — the WAV header
      // carries the truth for every backend.
      try {
        const result = await transcribeWav(audioB64, { voice: getConfig().voice, sttUrl: getConfig().sttUrl });
        console.log(`[remote] stt.transcribe ok via ${result.via} (${result.text.length} chars)`);
        return { text: result.text };
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new RemoteProtocolError("STT_UNAVAILABLE", `语音识别失败：${detail}`);
      }
    },
    subscribeThread: (threadId, listener, sinceSeq) => {
      return remoteEventHub.subscribe(threadId, listener, sinceSeq);
    },
    warmThread: async (threadId) => {
      const ref = await remoteThread(threadId);
      if (!ref.sessionFile) return; // 草稿会话没有 pi 状态可读
      appendDiagLog(`ctx-usage warm remote=${threadId.slice(0, 12)}`);
      const handle = await ensureRemoteBridge(ref);
      publishThreadContextUsageHook?.(handle.getId());
      // 桥刚就绪：补推一次**完整**的可选模型列表。
      // 磁盘快照是 history-first 的，availableModels 只带 models.json 的配置模型，缺 pi
      // 目录里那份（如 pi.dev 的 deepseek-flash = “DeepSeek V4.1 Flash”）；不补的话手机
      // chip 匹配不到显示名、只能显示裸 id，下拉里也找不到当前模型，得手动刷新才补齐
      // （2026-09-26 真机）。这里的拼法与 live 快照（ipc.ts:1970）保持一致。
      try {
        const models: any = await handle.bridge.getAvailableModels();
        lastKnownPiModels = modelArray(models);
        const availableModels = remoteModelOptions([...lastKnownPiModels, ...configuredRemoteModelOptions()]);
        if (availableModels.length) {
          publishThreadConfigChange(
            { remoteThreadId: threadId, sessionFile: ref.sessionFile },
            { availableModels },
            "agent",
          );
        }
      } catch {
        /* 拿不到就维持磁盘快照那份，不阻断预热 */
      }
    },
  };

  const remoteService = new RemoteService(remoteBackend);

  // ---- messaging channels (Feishu + WeChat) -----------------------------------
  // Reuses the same backend as the Android remote client: chat messages are
  // routed into one dedicated session of the bound project folder.
  // Resolves an opaque/draft thread id to its session-file UUID — the key both
  // the channel registry and the pi-side extension can compute.
  const resolveSessionUuid = async (threadId: string): Promise<string | null> => {
    try {
      const ref = await remoteThread(threadId);
      return ref.sessionFile ? threadUuidFromSessionFile(ref.sessionFile) : null;
    } catch {
      return null; // unknown/deleted thread — leave unregistered
    }
  };
  initMessaging({
    backend: remoteBackend,
    resolveProjectId: (cwd) => remoteProjectId(cwd),
    resolveSessionUuid,
    language: () => getConfig().language,
    onStateChange: (state) => send("pi:messaging", state),
  });
  initWeChatMessaging({
    backend: remoteBackend,
    resolveProjectId: (cwd) => remoteProjectId(cwd),
    resolveSessionUuid,
    language: () => getConfig().language,
    onStateChange: (state) => send("pi:messagingWechat", state),
  });

  const remoteHost = new RemoteHost({
    userDataDir: getConfigDir(),
    signalingUrl: process.env.MPI_REMOTE_SIGNALING_URL || getConfig().remoteSignalingUrl || DEFAULT_REMOTE_SIGNALING_URL,
    stunUrls: [...BUILT_IN_REMOTE_STUN_URLS],
    sendToRenderer: send,
    service: remoteService,
    // 配对票里给手机的地址（S2：由通道列表算出；局域网通道已置顶——同网段直连更快、不占公网）。
    // 旧客户端只认这一个值 → 必须公网可达（见 legacyPhoneRelayUrl 的注释）。
    mobileRelayUrl: () => legacyPhoneRelayUrl(),
    // S3：同一份列表整份给票（旧客户端读 relayUrl 单值，新客户端按序选路）。
    mobileRelayUrls: () => phoneTicketAddresses(),
    // 同名且离线的旧绑定在配对时被替换（设置里可关）——网页端换网址就是新身份，
    // 不收敛会在「已信任设备」里堆一排一模一样的 MPI PWA。
    replaceSameNameOfflineDevice: () => getConfig().remoteReplaceSameNameOffline,
  });
  activeRemoteHost = remoteHost;
  remoteHost.start();
  // 本机中继（常驻）：契约是「应用启动即起」——CF 保底路依赖它的 127.0.0.1 入口。
  // 异步：缺证书时会现场生成（自签），不阻塞启动但也不吞错误。
  // 顺序很重要：本机中继就绪后**再**规划上行。否则 lan 通道还没地址，只能先挂 local；
  // 等 lan 就绪时又会多挂一条指向同一台中继的上行 → 同 hostId 互顶（4006 REPLACED）无限重连。
  void applyLanMode()
    .then(() => applyRelayUplinkConfig(remoteHost))
    .catch((error) => appendDiagLog(`local-relay 启动失败：${(error as Error)?.message || error}`));
  // 附件服务：配了公网入口/证书就**预热**起来。
  // 为什么不靠懒启动：公网入口（反向隧道绑在 ECS 上的端口）在 App 起来后就该可用——
  // 否则隧道指向的本地端口没人监听，第一次访问直接失败（用户看到的是「附件直连坏了」，
  // 而日志里什么都不留）。
  if (getConfig().attachmentBaseUrl || (getConfig().attachmentCertFile && getConfig().attachmentKeyFile)) {
    void ensureAttachmentServer().catch(() => {});
  }
  if (getConfig().remoteSignalingEnabled) remoteHost.enableSignaling(true);
  applyRelayUplinkConfig(remoteHost);

  remotePublish = (channel, payload) => {
    if (!payload || typeof payload !== "object") return;
    const rawThreadId = typeof (payload as any).threadId === "string" ? (payload as any).threadId : "";
    const threadId = remoteLocalToId.get(rawThreadId) || (rawThreadId.includes("\\") || rawThreadId.includes("/") ? remoteThreadId(rawThreadId) : "");
    if (!threadId) return;
    let event: RemoteThreadEventPayload;
    if (channel === "pi:event") {
      const piEvent = (payload as any).event || {};
      // 带视频引用的用户消息 → 额外补一个 video 占位块（客户端据此触发快照补拉）。
      const eventForRemote = withVideoMarkers(piEvent);
      // 用户消息内容不做路径脱敏：快照通道是原样下发的，两通道不一致会让 PWA
      // 乐观回显的文本相等对账失败 → 同一条消息上屏两次（2026-10-10 真机事故）。
      const maskPaths = piEvent.message?.role !== "user";
      event = { kind: String(piEvent.type || "agent.event"), data: { event: remoteSafeEventValue(eventForRemote, 0, maskPaths) as Record<string, unknown> } };
      // 取证：回合关键事件的发布时刻 + 当时的订阅者数。
      // 真机反馈「气泡卡发送中 / 整条消息包括回复一起晚到」——subs=0 即说明
      // 手机此刻不在订阅状态，事件被静默丢弃（只能靠重连后的 resync 快照补齐）。
      if (piEvent.type === "agent_start" || (piEvent.type === "message_start" && piEvent.message?.role === "user")) {
        const role = piEvent.message?.role ? `(${piEvent.message.role})` : "";
        const text = piEvent.message?.role === "user" ? String(piEvent.message?.content?.[0]?.text ?? "") : "";
        appendDiagLog(
          `remote-pub ${piEvent.type}${role} thread=${threadId.slice(0, 12)} subs=${remoteEventHub.subscriberCount(threadId)}${text ? ` len=${text.length}` : ""}`,
        );
      }
    } else if (channel === "pi:extui") {
      const request = (payload as any).request || {};
      // §4.5：write/edit 审批能取到新旧内容时附 unified diff（best-effort，永不阻塞）。
      // 自包含 async IIFE：remotePublish 保持同步签名；审批期间 agent 挂起不会发出
      // 后续事件，故 publish 延迟一个微任务+项目扫描不影响帧序。
      void (async () => {
        if (!request.diff && typeof request.title === "string" && /^(?:Permission required|权限确认)[:：]/.test(request.title)) {
          try {
            const ref = await remoteThread(threadId);
            const diff = await buildApprovalDiff(ref.cwd, request.title);
            if (diff) request.diff = diff;
          } catch { /* best-effort */ }
        }
        const safeRequest = remoteUiRequest(request);
        if (!safeRequest) return;
        remoteUiRequests.set(String(request.id || ""), { threadId, localId: rawThreadId });
        remoteEventHub.publish(threadId, { kind: "ui.request", data: { request: safeRequest } });
        // S7 WebPush：审批通知发给所有已配对设备（relay 无订阅则 no-op）。在线
        // 设备会同时看到实时审批卡 + 系统通知——v1 接受这点冗余，换取后台/锁屏
        // 场景的可靠触达。文案按 §12.2 保持通用，不含会话内容。
        const fanout = relayFanout;
        if (fanout) {
          for (const deviceId of fanout.getKnownDeviceIds()) {
            fanout.sendPush(deviceId, { kind: "approval", title: "MPI 需要批准", body: "有会话等待你的确认。", deepLink: `/thread/${threadId}` });
          }
        }
      })();
      return;
    } else if (channel === "pi:exit") {
      event = { kind: "thread.exit", data: { code: (payload as any).code, stderr: remoteSafeString(String((payload as any).stderr || "").slice(-2000)) } };
    } else if (channel === "pi:error") {
      event = { kind: "thread.error", data: { message: remoteSafeString(String((payload as any).message || "remote Pi error")) } };
    } else {
      return;
    }
    remoteEventHub.publish(threadId, event);
  };

  /** wss://host:port/ws → https://host:port（手机能直接打开的 HTTP 源）。 */
  function relayHttpOrigin(relayUrl: string): string | null {
    const trimmed = (relayUrl || "").trim();
    if (!trimmed) return null;
    try {
      const url = new URL(trimmed);
      const scheme = url.protocol === "wss:" ? "https:" : url.protocol === "ws:" ? "http:" : url.protocol;
      return `${scheme}//${url.host}`;
    } catch {
      return null;
    }
  }

  /**
   * 注册探测：握手后**发一次 `host.register` 看回帧**（`relay.ok` / `relay.error`），随即断开。
   *
   * 只在**中继没有 `/authz/check`**（不是我们这套 / 版本较老）且我们带了令牌时用：
   * 这种情况下前面那条 WS 握手只能证明「地址上有个 WS 服务」，证明不了「它接受我的令牌」——
   * 而后者恰恰决定转发能不能真起来。我们自己的中继不走这条（用 `/authz/check` 就够，
   * 且不会因为「验证」而占掉一个设备名额）。
   */
  const probeRelayRegister = (
    wsUrl: string,
    hostId: string,
    token: string,
    timeoutMs = 8000,
  ): Promise<{ ok: boolean; error?: string }> =>
    new Promise((resolve) => {
      let settled = false;
      let socket: WebSocket | null = null;
      const finish = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        try {
          socket?.close();
        } catch {
          /* 已经关了 */
        }
        resolve(result);
      };
      const timer = setTimeout(() => finish({ ok: false, error: "TIMEOUT" }), timeoutMs + 500);
      try {
        socket = new WebSocket(wsUrl, {
          handshakeTimeout: timeoutMs,
          ...(relayCa().length ? { ca: relayCa() } : {}),
        });
      } catch {
        clearTimeout(timer);
        finish({ ok: false, error: "BAD_URL" });
        return;
      }
      socket.on("open", () => {
        try {
          socket?.send(JSON.stringify({ type: "host.register", hostId, ...(token ? { token } : {}), bootId: "verify-probe" }));
        } catch {
          clearTimeout(timer);
          finish({ ok: false, error: "UNREACHABLE" });
        }
      });
      socket.on("message", (raw: any) => {
        clearTimeout(timer);
        try {
          const frame = JSON.parse(String(raw));
          if (frame?.type === "relay.ok") finish({ ok: true });
          else finish({ ok: false, error: typeof frame?.code === "string" ? frame.code : "RELAY_ERROR" });
        } catch {
          finish({ ok: false, error: "BAD_REPLY" });
        }
      });
      socket.on("error", (error: any) => {
        clearTimeout(timer);
        finish({ ok: false, error: /timeout|ETIMEDOUT/i.test(String(error?.message || "")) ? "TIMEOUT" : "UNREACHABLE" });
      });
    });

  /**
   * 授权/激活用的 HTTP 基地址：自定义中继优先，否则内置服务器（镜像与自检同源）。
   * 返回 null = 没得可打（既没自定义地址也没内置描述）。
   */
  const authzBase = (): string | null => {
    const cfg = getConfig();
    const custom = (cfg.customRelayUrl || "").trim();
    if (custom) return httpOriginOf(custom);
    return httpOriginOf(builtinServer()?.mirrorUrl || "");
  };

  /** 本机设备身份（激活窗口要显示）：hostId 持久化在 userData，名称取系统机器名。 */
  const deviceIdentity = () => ({
    hostId: remoteHost.getStatus().hostId || "",
    name: hostname(),
  });

  /**
   * 激活状态：本机是否已在这台服务器上登记 + 名额用量。
   * 打 `GET /authz/check`（带激活码与 hostId）；服务器没配校验时按开放模式返回。
   */
  ipcMain.handle("remote:activationState", async () => {
    const cfg = getConfig();
    const id = deviceIdentity();
    const code = (cfg.serverAuthCode || "").trim();
    const base = authzBase();
    // 内置服务器的地址**不外传**（它本就以混淆常量内置，不该出现在渲染层/界面）：
    // 只有用户自己的中继才把地址给界面，因为它需要展示与编辑。
    const customRelayUrl = (cfg.customRelayUrl || "").trim();
    const baseState = {
      ...id,
      authorized: Boolean(code),
      server: customRelayUrl ? base : null,
      customRelay: Boolean(customRelayUrl),
    };
    if (!base) return { ...baseState, ok: false, error: "NO_SERVER" };
    try {
      const url = `${base}/authz/check?hostId=${encodeURIComponent(id.hostId)}`;
      const res = await net.fetch(url, {
        headers: code ? { authorization: `Bearer ${code}` } : {},
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return { ...baseState, ok: false, error: res.status === 401 ? "BAD_CODE" : `HTTP_${res.status}` };
      const body: any = await res.json().catch(() => ({}));
      return {
        ...baseState,
        ok: true,
        open: Boolean(body?.open),
        activated: Boolean(body?.activated),
        devices: Number(body?.devices) || 0,
        maxDevices: Number(body?.maxDevices) || 0,
        enforcing: Boolean(body?.enforcing),
      };
    } catch (error: any) {
      return { ...baseState, ok: false, error: /timeout|abort/i.test(String(error?.name || "")) ? "TIMEOUT" : "UNREACHABLE" };
    }
  });

  /** 「立即激活」：先落盘激活码，再让服务器登记这台（满额 409）。 */
  ipcMain.handle("remote:activate", async (_e, code: unknown) => {
    const next = String(code || "").trim();
    if (next) updateConfig({ serverAuthCode: next });
    const cfg = getConfig();
    const effective = next || (cfg.serverAuthCode || "").trim();
    const base = authzBase();
    const id = deviceIdentity();
    if (!base) return { ok: false, error: "NO_SERVER" };
    if (!effective) return { ok: false, error: "NO_CODE" };
    try {
      const res = await net.fetch(`${base}/authz/activate`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${effective}` },
        body: JSON.stringify({ hostId: id.hostId, name: id.name }),
        signal: AbortSignal.timeout(8000),
      });
      const body: any = await res.json().catch(() => ({}));
      if (res.status === 401) return { ok: false, error: "BAD_CODE" };
      if (res.status === 409) {
        return { ok: false, error: "HOST_DEVICE_LIMIT", devices: Number(body?.devices) || 0, maxDevices: Number(body?.maxDevices) || 0 };
      }
      if (!res.ok) return { ok: false, error: `HTTP_${res.status}` };
      // 激活成功后立刻重挂上行：不重启应用就能连上
      applyRelayUplinkConfig(remoteHost);
      clearWebEntryCache();
      return {
        ok: true,
        ...id,
        open: Boolean(body?.open),
        activated: true,
        devices: Number(body?.devices) || 0,
        maxDevices: Number(body?.maxDevices) || 0,
        enforcing: Boolean(body?.enforcing),
      };
    } catch (error: any) {
      return { ok: false, error: /timeout|abort/i.test(String(error?.name || "")) ? "TIMEOUT" : "UNREACHABLE" };
    }
  });

  /** 「解除绑定」：让服务器删掉本机那条记录，腾出名额（换机/重装用）。 */
  ipcMain.handle("remote:deactivate", async () => {
    const cfg = getConfig();
    const code = (cfg.serverAuthCode || "").trim();
    const base = authzBase();
    const id = deviceIdentity();
    if (!base) return { ok: false, error: "NO_SERVER" };
    if (!code) return { ok: false, error: "NO_CODE" };
    try {
      const res = await net.fetch(`${base}/authz/deactivate`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${code}` },
        body: JSON.stringify({ hostId: id.hostId }),
        signal: AbortSignal.timeout(8000),
      });
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: res.status === 401 ? "BAD_CODE" : `HTTP_${res.status}` };
      return { ok: true, removed: Boolean(body?.removed), devices: Number(body?.devices) || 0, maxDevices: Number(body?.maxDevices) || 0 };
    } catch (error: any) {
      return { ok: false, error: /timeout|abort/i.test(String(error?.name || "")) ? "TIMEOUT" : "UNREACHABLE" };
    }
  });

  /**
   * 「验证连通性」（2026-10-16）：一次请求回答「服务器通不通 + 授权码对不对 + 还剩几个设备名额」。
   *
   * 打的是中继的 `GET /authz/check`（带 `Authorization: Bearer <授权码>`）。自定义服务器可能没有
   * 这个端点 → 退回 `GET /healthz`（只证明服务器活着），并在返回里说明这一点。
   * 不发任何主机身份信息：这一步只验凭证，不注册设备（注册由真正的 uplink 在保存后做）。
   */
  ipcMain.handle("remote:testServer", async () => {
    const cfg = getConfig();
    const source = (cfg.customRelayUrl || "").trim() ? "custom" : "builtin";
    const code = (cfg.serverAuthCode || (cfg.customRelayToken || "")).trim();
    const http = authzBase();
    if (!http) return { ok: false, error: "NO_SERVER" };

    // ① 转发通道：按序试候选地址的 WS 握手 —— 这才是「能不能转发」的真凭据
    //    （自定义中继只有一条；内置服务器 tailnet TLS 优先、公网明文兜底）。只握手不注册，不占名额。
    let wsUrl = "";
    let wsError: string | undefined;
    for (const candidate of relayCandidates()) {
      const probe = await probeRelaySocket(candidate);
      if (probe.ok) {
        wsUrl = candidate;
        break;
      }
      wsError = probe.error;
    }
    if (!wsUrl) return { ok: false, error: wsError || "UNREACHABLE" };

    // ② 授权与名额：只有我们这套中继有这些端点。拿不到不算"连不上"——地址能通就能转发，
    //    只是说不清授权状态（自建中继通常不开准入），如实标注 open 即可。
    let authz: any = null;
    let authzError: string | undefined;
    try {
      const hostId = remoteHost.getStatus().hostId || "";
      const res = await net.fetch(`${http}/authz/check?hostId=${encodeURIComponent(hostId)}`, {
        headers: code ? { authorization: `Bearer ${code}` } : {},
        signal: AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) authzError = "BAD_CODE";
      else if (res.ok) authz = await res.json().catch(() => null);
      else if (res.status !== 404) authzError = `HTTP_${res.status}`;
    } catch (error: any) {
      authzError = /timeout|abort/i.test(String(error?.name || "")) ? "TIMEOUT" : "UNREACHABLE";
    }

    // ③ HTTP 判不了授权（中继没这个端点）又有令牌时：用一次注册探测确认「它收不收我这个令牌」。
    //    令牌对 → 真的能用；令牌错 → 地址填了也走不通，必须如实报错。
    if (!authz && code) {
      const probe = await probeRelayRegister(wsUrl, remoteHost.getStatus().hostId || "", code);
      if (!probe.ok) {
        const reason = probe.error === "HOST_UNAUTHORIZED" ? "BAD_CODE" : probe.error === "HOST_DEVICE_LIMIT" ? "HOST_DEVICE_LIMIT" : undefined;
        if (reason) return { ok: false, error: reason, server: http, wsUrl, source };
      }
    }

    return {
      ok: true,
      server: http,
      wsUrl,
      source,
      // open 的语义：中继没配准入（或没实现 /authz/check）→ 能用，但没有授权概念
      open: authz ? Boolean(authz.open) : !code,
      ...(authz
        ? {
            devices: Number(authz.devices) || 0,
            maxDevices: Number(authz.maxDevices) || 0,
            enforcing: Boolean(authz.enforcing),
            activated: Boolean(authz.activated),
          }
        : {}),
      ...(authzError ? { authzError } : {}),
    };
  });

  // 内置上行候选重挑（探到别的候选可用时）→ 重新挂一次上行
  builtinRepickUplinks = () => applyRelayUplinkConfig(remoteHost);

  ipcMain.handle("remote:getStatus", () => remoteHost.getStatus());
  ipcMain.handle("remote:getRelayStatus", async () => {
    const cfg = getConfig();
    const addresses = phoneTicketAddresses();
    // 网页入口：只有一个来源（中继托管的 PWA），探测结果缓存 5 分钟。
    const webEntry = await currentWebEntry(cfg);
    return {
      ...(() => {
        const fanout = relayFanout?.getStatus() ?? { state: "disabled" as const, relayUrl: cfg.remoteRelayUrl, lastError: null };
        // 内置服务器的地址不在界面上出现：主机上行地址遮成标签（手机侧地址在二维码里，界面不主动展示）。
        if ((cfg.customRelayUrl || "").trim()) return { ...fanout, source: "custom" as const };
        return { ...fanout, relayUrl: "", source: "builtin" as const };
      })(),
      // 中继只回错误码（HOST_UNAUTHORIZED / HOST_DEVICE_LIMIT / …），这里翻成能行动的中文。
      lastErrorText: relayErrorText((relayFanout?.getStatus() ?? { lastError: null }).lastError),
      // 手机该连的地址（与主机→中继的上行可以不同：手机没有 Tailscale，必须给公网可达地址）。
      mobileRelayUrl: cfg.mobileRelayUrl || "",
      // **本次配对票里实际会告诉手机的地址**（S2：由通道列表算出，局域网优先）。
      phoneRelayUrl: legacyPhoneRelayUrl(),
      /**
       * **配对二维码/链接该指向的网页入口 | 单一来源**（2026-10 收敛）。
       *
       * 产品模型：只有「我的中继托管的 PWA」这一条受支持（页面与 `/ws` 同源 ⇒ 设备的同源
       * 通道必然可达）。所以**二维码的默认入口**只可能是中继的 origin。
       *
       * 但局域网/tailnet 确实更快（用户实测：本机 176ms vs 中继 280ms），所以另外给一条
       * `localPageUrl`（本机 https 入口）——**只在它真的托管着 PWA 时才给**（verified），
       * 且明确标“同网段/tailnet 用”，不当默认（离开那个网络就打不开）。
       *
       * 探测（`/manifest.webmanifest` 200）**不阻塞界面**：中继探不到只标 `webEntryVerified:false`，
       * 仍然把 origin 交给面板（否则中继蹭一下不可达，用户就看不到唯一入口了）。
       */
      pairingPageUrl: webEntry?.any?.origin ?? null,
      webEntrySource: webEntry?.any?.source ?? null,
      webEntryVerified: Boolean(webEntry?.any?.verified),
      /** 本机快路径入口（仅当本机确实托管了 PWA 且探测通过）。 */
      localPageUrl: webEntry?.local?.verified ? webEntry.local.origin : null,
      /** 本机 CA 证书路径（设备装一次根证书，本机入口就不再弹证书警告）。 */
      localCaFile: localRelayCaFile || null,
      // S3 起票里会带整列表，这里先把后续地址暴露给面板。
      phoneTicketAddresses: addresses,
      phoneRelayFallbackUrl: addresses[1] || "",
      channels: relayFanout?.statuses() ?? [],
    };
  });
  ipcMain.handle("remote:createPairing", (_e, args?: { autoApprove?: boolean }) => remoteHost.createPairingTicket({ autoApprove: args?.autoApprove === true }));

  /** 手机 App 安装包信息（relay 静态托管 /download/mpi-android.json）。在主进程取：
   *  relay 是纯静态服务、不发 CORS 头，渲染层的 fetch 会被浏览器挡掉。
   *  另外把清单缓到 userData：中继/tailnet 挂掉时，面板仍能给出 GitHub 备选下载源。 */
  ipcMain.handle("remote:getPhoneApp", async () => {
    const origin = relayHttpOrigin(getConfig().remoteRelayUrl);
    const cacheFile = join(app.getPath("userData"), "mpi-android.json");
    const fromCache = (error: string) => {
      try {
        const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as Record<string, unknown>;
        const version = typeof cached.version === "string" ? cached.version : "";
        const file = typeof cached.file === "string" ? cached.file : "";
        if (!version || !file) throw new Error("cache incomplete");
        return {
          ok: true as const,
          stale: true,
          error,
          version,
          size: typeof cached.size === "number" ? cached.size : 0,
          sha256: typeof cached.sha256 === "string" ? cached.sha256 : "",
          publishedAt: typeof cached.publishedAt === "string" ? cached.publishedAt : "",
          url: origin ? `${origin}/download/${file}` : "",
          github: typeof cached.github === "string" ? cached.github : "",
        };
      } catch {
        return { ok: false as const, error };
      }
    };
    if (!origin) return fromCache("未配置中继地址");
    try {
      const res = await fetch(`${origin}/download/mpi-android.json`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return fromCache(`中继返回 ${res.status}`);
      const data = (await res.json()) as Record<string, unknown>;
      const version = typeof data.version === "string" ? data.version : "";
      const file = typeof data.file === "string" ? data.file : "";
      if (!version || !file) return fromCache("清单格式不正确");
      try {
        writeFileSync(cacheFile, JSON.stringify(data, null, 2));
      } catch { /* 缓存只是锦上添花 */ }
      return {
        ok: true as const,
        stale: false,
        error: null,
        version,
        size: typeof data.size === "number" ? data.size : 0,
        sha256: typeof data.sha256 === "string" ? data.sha256 : "",
        publishedAt: typeof data.publishedAt === "string" ? data.publishedAt : "",
        url: `${origin}/download/${file}`,
        github: typeof data.github === "string" ? data.github : "",
      };
    } catch (error) {
      return fromCache(error instanceof Error ? error.message : String(error));
    }
  });
  ipcMain.handle("remote:enableSignaling", (_e, args?: { manual?: boolean }) => {
    const manual = args?.manual === true;
    const enabled = remoteHost.enableSignaling(manual);
    if (manual) updateConfig({ remoteSignalingEnabled: enabled });
    return enabled;
  });
  ipcMain.handle("remote:disableSignaling", () => {
    remoteHost.disableSignaling();
    updateConfig({ remoteSignalingEnabled: false });
    return { ok: true };
  });
  ipcMain.handle("remote:approvePairing", (_e, connectionId: string) => remoteHost.approvePairing(connectionId));
  ipcMain.handle("remote:rejectPairing", (_e, connectionId: string) => remoteHost.rejectPairing(connectionId));
  ipcMain.handle("remote:revokeDevice", (_e, deviceId: string) => remoteHost.revokeDevice(deviceId));
  ipcMain.handle("remote:transportOpen", (_e, args: { connectionId: string; sessionId?: string }) => remoteHost.transportOpened(args.connectionId, args.sessionId));
  ipcMain.handle("remote:transportClose", (_e, args: { connectionId: string; reason?: string }) => remoteHost.transportClosed(args.connectionId, args.reason));
  ipcMain.handle("remote:transportStatus", (_e, args: { connectionId: string; state?: string; candidateType?: string; localCandidateType?: string; remoteCandidateType?: string }) => {
    remoteHost.transportStatus(args.connectionId, args);
    return { ok: true };
  });
  ipcMain.handle("remote:transportFrame", (_e, args: { connectionId: string; frame: string }) => remoteHost.handleTransportFrame(args.connectionId, args.frame));
  ipcMain.handle("remote:sendSignal", (_e, args: { connectionId: string; payload: Record<string, unknown> }) => remoteHost.sendSignal(args.connectionId, args.payload));
  ipcMain.handle("remote:getTransportConfig", () => ({ stunUrls: [...BUILT_IN_REMOTE_STUN_URLS], directOnly: true }));
  ipcMain.handle("remote:setConfig", (_e, patch: { signalingUrl?: string }) => {
    const signalingUrl = patch.signalingUrl?.trim() || DEFAULT_REMOTE_SIGNALING_URL;
    const next = updateConfig({ remoteSignalingUrl: signalingUrl });
    remoteHost.configure(next.remoteSignalingUrl || DEFAULT_REMOTE_SIGNALING_URL, [...BUILT_IN_REMOTE_STUN_URLS]);
    return { remoteSignalingUrl: next.remoteSignalingUrl };
  });


  // ---- app / config -------------------------------------------------------
  ipcMain.handle("app:getVersion", () => app.getVersion());
  // Auto-launch at system login. On Windows Electron implements this via a
  // shortcut in the Start Menu startup folder; returns the effective state.
  // In dev the shortcut target is the bare Electron binary, so both set and
  // get must carry the app directory (out/main → repo root) as args —
  // otherwise openAtLogin does not match the item that was created.
  const autoLaunchArgs = () => (app.isPackaged ? undefined : [resolve(__dirname, "../..")]);
  ipcMain.handle("app:getAutoLaunch", () => {
    const args = autoLaunchArgs();
    return (args ? app.getLoginItemSettings({ args }) : app.getLoginItemSettings()).openAtLogin;
  });
  ipcMain.handle("app:setAutoLaunch", (_e, enabled: unknown) => {
    const on = !!enabled;
    const args = autoLaunchArgs();
    app.setLoginItemSettings({ openAtLogin: on, ...(args ? { args } : {}) });
    return (args ? app.getLoginItemSettings({ args }) : app.getLoginItemSettings()).openAtLogin;
  });
  // The Feishu app secret never crosses into the renderer: it is masked here
  // and only ever written through messaging:setConfig.
  // ---- 账号与配置同步（桌面端）------------------------------------------------------
  //
  // 与手机端同一套协议（mobile/relay/account.mjs）。价值：换电脑/重装后把**主机身份**
  // （hostId + 私钥 + 已配对设备）恢复回来，手机不用重新扫码。
  //
  // 落盘：account-sync.json，里面的同步密钥用 safeStorage（DPAPI）再包一层——
  // 日常重启免输密码；换机器后那层包不住，用户重新登录（密码）即可重新派生。
  const accountStatePath = join(getConfigDir(), "account-sync.json");
  const readAccountState = (): StoredAccount | null => {
    try {
      if (!existsSync(accountStatePath)) return null;
      const raw = JSON.parse(readFileSync(accountStatePath, "utf8")) as { data?: string };
      if (!raw?.data) return null;
      if (!safeStorage.isEncryptionAvailable()) return null;
      return JSON.parse(safeStorage.decryptString(Buffer.from(raw.data, "base64"))) as StoredAccount;
    } catch {
      return null;
    }
  };
  const writeAccountState = (state: StoredAccount | null) => {
    try {
      if (!state) {
        if (existsSync(accountStatePath)) rmSync(accountStatePath, { force: true });
        return;
      }
      if (!safeStorage.isEncryptionAvailable()) throw new Error("本机加密不可用，拒绝保存账号状态");
      const data = safeStorage.encryptString(JSON.stringify(state)).toString("base64");
      writeFileSync(accountStatePath, JSON.stringify({ v: 1, data }, null, 2), "utf8");
    } catch (error) {
      appendDiagLog(`account-state save failed: ${String((error as Error)?.message).slice(0, 60)}`);
    }
  };

  /** 账号接口候选：中继票地址 + 内置服务器地址 + 信令地址（去重）。 */
  const accountCandidates = (): string[] => {
    const out: string[] = [];
    for (const url of phoneTicketAddresses()) out.push(url);
    for (const url of builtinServer()?.phoneUrls ?? []) out.push(url);
    const signaling = String(getConfig().remoteSignalingUrl || "");
    if (signaling) out.push(signaling);
    return [...new Set(out.filter(Boolean))];
  };

  /** 中继的自签 CA（TOFU：从任一可达的明文候选取；CA 就放在中继静态目录里）。 */
  const relayCaPem = async (): Promise<string | null> => {
    for (const candidate of accountCandidates()) {
      if (!/^ws:\/\//i.test(candidate)) continue; // 只从明文侧取（没有信任起点时只能这样）
      const plain = candidate.replace(/^ws:\/\//i, "http://").replace(/\/ws$/, "");
      const pem = await fetchRelayCa(plain);
      if (pem) return pem;
    }
    const mirror = builtinServer()?.mirrorUrl;
    if (mirror) {
      const origin = (() => {
        try {
          const url = new URL(mirror);
          return `${url.protocol}//${url.host}`;
        } catch {
          return "";
        }
      })();
      if (origin) {
        const pem = await fetchRelayCa(origin);
        if (pem) return pem;
      }
    }
    return null;
  };

  /** 逐条基地址尝试：网络错误换下一条，业务错误直接抛（换地址也没用）。 */
  const withAccountBase = async <T>(fn: (base: string, caPem: string | null) => Promise<T>): Promise<T> => {
    const bases = accountBasesOf(accountCandidates());
    if (!bases.length) throw new Error("没有可用的 TLS 中继地址（先连一台主机/配好中继）");
    const caPem = await relayCaPem();
    let lastError: unknown = null;
    for (const base of bases) {
      try {
        return await fn(base, caPem);
      } catch (error) {
        if ((error as Error)?.name === "AccountApiError") throw error;
        lastError = error;
        appendDiagLog(`account base failed ${base}: ${String((error as Error)?.message).slice(0, 60)}`);
      }
    }
    throw lastError instanceof Error ? lastError : new Error("连不上账号服务器");
  };

  /** 同步一次：拉密文 → 解密 → 本地优先合并 → 写回 → 上传。 */
  const syncAccount = async (state: StoredAccount) => {
    const key = Buffer.from(state.keyB64, "base64");
    return withAccountBase(async (base, caPem) => {
      const remote = await accountGetBlob(base, state.token, { caPem });
      const remotePayload = remote.ciphertext
        ? decodePayload(openAccountPayload(key, remote.ciphertext) ?? Buffer.alloc(0))
        : null;

      const identity = loadOrCreateIdentity(getConfigDir());
      const syncIdentity: SyncIdentity = {
        hostId: identity.hostId,
        publicKeyPem: identity.publicKeyPem,
        privateKeyPem: identity.privateKeyPem,
        hmacSecret: identity.hmacSecret,
        x25519PubB64u: identity.x25519PubB64u,
        x25519PrivB64u: identity.x25519PrivB64u,
        trustedDevices: identity.trustedDevices as unknown[],
      };
      const local = buildDesktopPayload({
        identity: syncIdentity,
        settings: { language: getConfig().language, theme: getConfig().theme },
      });
      const merged = mergeDesktopPayload(local, remotePayload);

      // 恢复主机身份：只有本机**还没配过任何设备**时才接受远端那份（否则等于把手机全踢下线）。
      let restored = false;
      if (merged.identity && identity.trustedDevices.length === 0 && merged.identity.hostId !== identity.hostId) {
        saveIdentity(getConfigDir(), {
          hostId: merged.identity.hostId,
          publicKeyPem: merged.identity.publicKeyPem,
          privateKeyPem: merged.identity.privateKeyPem,
          hmacSecret: merged.identity.hmacSecret,
          x25519PubB64u: merged.identity.x25519PubB64u,
          x25519PrivB64u: merged.identity.x25519PrivB64u,
          trustedDevices: (merged.identity.trustedDevices || []) as never,
        });
        restored = true;
        appendDiagLog(`account-sync restored identity ${merged.identity.hostId.slice(0, 8)} (restart required)`);
      }

      const sealed = sealAccountPayload(key, encodePayload({ ...merged, updatedAt: Date.now() }));
      const written = await accountPutBlob(base, state.token, sealed, remote.revision, { caPem });
      const next: StoredAccount = { ...state, base, lastSyncAt: Date.now(), revision: written.revision };
      writeAccountState(next);
      appendDiagLog(
        `account-sync ok id=${identifierFingerprint(state.identifier)} rev=${written.revision} restored=${restored}`,
      );
      return { state: next, restored };
    });
  };

  const accountStatusOf = (state: StoredAccount | null) => ({
    loggedIn: !!state,
    identifier: state?.identifier ?? null,
    lastSyncAt: state?.lastSyncAt ?? null,
    revision: state?.revision ?? 0,
    base: state?.base ?? null,
  });

  ipcMain.handle("account:status", () => accountStatusOf(readAccountState()));

  ipcMain.handle("account:sendCode", async (_e, args: { identifier?: string }) => {
    const identifier = String(args?.identifier || "").trim();
    if (!identifier) throw new Error("先填手机号");
    return withAccountBase((base, caPem) => accountSendCode(base, identifier, { caPem }));
  });

  ipcMain.handle("account:signIn", async (_e, args: { identifier?: string; password?: string; code?: string; syncPassword?: string; register?: unknown }) => {
    const identifier = String(args?.identifier || "").trim();
    const password = String(args?.password || "");
    const code = String(args?.code || "").trim();
    // 验证码登录：码证明身份，但同步包还需要一把**可携带**的密钥 → 要求同时给「同步密码」。
    const viaCode = !password && code.length > 0;
    const keySecret = viaCode ? String(args?.syncPassword || "") : password;
    if (!identifier) throw new Error("账号必填");
    if (viaCode) {
      if (code.length !== 6) throw new Error("填 6 位验证码");
      if (keySecret.length < 8) throw new Error("验证码登录需要设置「同步密码」（8 位以上，用于加密同步包）");
    } else if (password.length < 8) {
      throw new Error("密码至少 8 位");
    }
    const result = await withAccountBase((base, caPem) =>
      accountSignIn(base, { identifier, ...(viaCode ? { code } : { password }), register: args?.register === true }, { caPem }),
    );
    const key = deriveAccountKey(keySecret, result.kdfSalt);
    let state: StoredAccount = {
      identifier: result.identifier,
      accountId: result.accountId,
      kdfSalt: result.kdfSalt,
      token: result.token,
      exp: result.exp,
      keyB64: key.toString("base64"),
      lastSyncAt: 0,
      revision: 0,
      base: "",
    };
    writeAccountState(state);
    const synced = await syncAccount(state);
    state = synced.state;
    appendDiagLog(`account signIn ok id=${identifierFingerprint(identifier)} register=${args?.register === true}`);
    return { ...accountStatusOf(state), restored: synced.restored };
  });

  ipcMain.handle("account:sync", async () => {
    const state = readAccountState();
    if (!state) throw new Error("尚未登录账号");
    const synced = await syncAccount(state);
    return { ...accountStatusOf(synced.state), restored: synced.restored };
  });

  ipcMain.handle("account:signOut", () => {
    writeAccountState(null);
    return accountStatusOf(null);
  });

  ipcMain.handle("app:getConfig", () => configForRenderer());
  ipcMain.handle("lanmode:status", () => lanModeStatus());
  ipcMain.handle("lanmode:set", async (_e, args: { enabled?: boolean; port?: number }) => {
    // 设置页开关：先落盘配置再应用（与其它配置项一致，失败也不静默）。
    updateConfig({
      ...(typeof args?.enabled === "boolean" ? { lanModeEnabled: args.enabled } : {}),
      ...(typeof args?.port === "number" && args.port > 0 && args.port < 65536 ? { lanModePort: Math.floor(args.port) } : {}),
    });
    return applyLanMode();
  });
  ipcMain.handle("app:setConfig", (_e, patch) => {
    const prevCli = getConfig().piCliPath;
    const prevProfile = (getConfig().userProfile || "").trim();
    const prevQaMode = getConfig().qaMode || "inline";
    const prevExtAutoPick = getConfig().extAutoPickModel !== false;
    // P1-12: keep the live autopilot in sync when pool/policy change.
    if (patch && typeof patch === "object" && "autoModels" in patch) {
      const am = (patch as any).autoModels;
      autopilot.setConfig(am?.pool ?? [], am?.policy);
    }
    // Channel credentials are managed exclusively by messaging:setConfig.
    let cleanPatch = patch;
    if (cleanPatch && typeof cleanPatch === "object" && "feishuChannel" in cleanPatch) {
      cleanPatch = { ...cleanPatch };
      delete (cleanPatch as Record<string, unknown>).feishuChannel;
    }
    const next = updateConfig(cleanPatch || {});
    if (patch && ("remoteSignalingUrl" in patch || "remoteStunUrls" in patch)) {
      remoteHost.configure(next.remoteSignalingUrl || DEFAULT_REMOTE_SIGNALING_URL, [...BUILT_IN_REMOTE_STUN_URLS]);
    }
    if (
      patch &&
      ("remoteRelayUrl" in patch ||
        "remoteRelayToken" in patch ||
        "remoteRelayFallbackEnabled" in patch ||
        "mobileRelayFallbackUrl" in patch ||
        "customRelayUrl" in patch ||
        "customRelayToken" in patch ||
        "serverAuthCode" in patch ||
        "relayMode" in patch ||
        "activeChannelId" in patch ||
        "lanModePort" in patch)
    ) {
      applyRelayUplinkConfig(remoteHost);
      clearWebEntryCache();
    }
    // 本机中继的静态目录/端口/证书变了要重启子进程（VAPID 路径固定指向 userData，不需重启）。
    if (patch && ("localRelayStaticDir" in patch || "lanModePort" in patch || "localRelayCertFile" in patch)) {
      void applyLanMode();
    }
    if ((next.piCliPath || "") !== (prevCli || "")) {
      resetPiRuntime();
      dropWarmBridge(); // standby was booted from the old runtime
      ensureWarmBridge();
    } else if (((next.userProfile || "").trim() || "") !== prevProfile) {
      dropWarmBridge(); // standby was booted with the old profile text
      ensureWarmBridge();
    } else if ((next.qaMode || "inline") !== prevQaMode) {
      dropWarmBridge(); // standby's system prompt carries the old Q&A instruction
      ensureWarmBridge();
    }
    // "扩展自动选模" toggle: off → restore web-search.json to its pre-MPI values;
    // on → re-sync immediately from any live thread.
    if (prevExtAutoPick && next.extAutoPickModel === false) {
      try {
        webSearchFlow().restore();
      } catch (err) {
        console.error("[web-search] restore failed:", err);
      }
    } else if (!prevExtAutoPick && next.extAutoPickModel !== false) {
      for (const h of bridges.values()) refreshWebSearchFlow(h.bridge);
    }
    return configForRenderer(next);
  });

  // ---- 知芽 Zhiya: persona/agreement/workspace files, KB browsing, mem0 -----
  ipcMain.handle("zhiya:get", () => {
    ensureZhiyaFiles();
    syncZhiyaFromMaster();
    return {
      dir: zhiyaDir(),
      masterDir: zhiyaMasterDir(),
      budget: ZHIYA_PROMPT_BUDGET,
      files: ZHIYA_FILES.map((name) => ({
        name,
        text: readZhiyaFile(name),
        path: zhiyaLocalPath(name),
        masterPath: zhiyaMasterPath(name),
      })),
    };
  });
  /** Save one runtime file: master first (truth source), then the local copy. */
  const saveZhiya = (name: ZhiyaFileName, text: unknown) => {
    if (typeof text !== "string") throw new Error("Invalid zhiya text");
    const { master } = saveZhiyaFile(name, text);
    refreshWarmBridgeIfStale(); // in-app edit → restart standby with fresh prompt
    return { ok: true, master };
  };
  ipcMain.handle("zhiya:setPersona", (_e, text: unknown) => saveZhiya(PERSONA_FILE, text));
  ipcMain.handle("zhiya:setAgreement", (_e, text: unknown) => saveZhiya(AGREEMENT_FILE, text));
  ipcMain.handle("zhiya:setWorkspace", (_e, text: unknown) => saveZhiya(WORKSPACE_FILE, text));
  /** Re-run master detection + sync (used after the user fixes the path). */
  ipcMain.handle("zhiya:syncMaster", () => {
    resetZhiyaMasterCache();
    ensureZhiyaFiles();
    syncZhiyaFromMaster();
    refreshWarmBridgeIfStale();
    return { masterDir: zhiyaMasterDir() };
  });
  /** Set/clear the master root explicitly (Settings UI). */
  ipcMain.handle("zhiya:setMasterDir", (_e, dir: unknown) => {
    if (dir !== null && typeof dir !== "string") throw new Error("Invalid master dir");
    const r = setZhiyaMasterDir(dir ?? "");
    ensureZhiyaFiles();
    syncZhiyaFromMaster();
    refreshWarmBridgeIfStale();
    return r;
  });

  // Knowledge base browsing (per-project .alexandria/knowledge/).
  ipcMain.handle("zhiya:listKb", (_e, cwd: unknown) => {
    // 知识库根：显式配置的目录优先（可跨项目共享），否则 <项目根>/.alexandria/knowledge。
    const root = knowledgeRoot(typeof cwd === "string" && cwd ? cwd : null);
    if (!root || !existsSync(root)) return { exists: false, files: [] as { path: string; size: number; mtime: number }[] };
    const files: { path: string; size: number; mtime: number }[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name);
        if (entry.isDirectory()) walk(abs);
        else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
          const st = statSync(abs);
          files.push({ path: relative(root, abs), size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    walk(root);
    files.sort((a, b) => a.path.localeCompare(b.path));
    return { exists: true, root, files };
  });
  ipcMain.handle("zhiya:getKbFile", (_e, cwd: unknown, relPath: unknown) => {
    if (typeof cwd !== "string" || !relPath || typeof relPath !== "string") throw new Error("Invalid args");
    const root = knowledgeRoot(cwd || null);
    if (!root) throw new Error("No knowledge dir");
    const abs = resolve(root, relPath);
    // Path-traversal guard: the resolved path must stay inside the KB root.
    if (abs !== root && !abs.startsWith(root + sep)) throw new Error("Path escapes knowledge dir");
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error("Not a file");
    return { content: readFileSync(abs, "utf8") };
  });

  // Open the KB in Obsidian (obsidian:// URI; fails gracefully when absent).
  /** Open one of the three files in Obsidian. Prefers the MASTER so edits land
   * in the git truth source instead of being overwritten by the next sync. */
  ipcMain.handle("zhiya:openInObsidian", async (_e, name: unknown) => {
    if (typeof name !== "string" || !ZHIYA_FILES.includes(name as ZhiyaFileName)) {
      throw new Error("Invalid zhiya file");
    }
    const key = name as ZhiyaFileName;
    const master = zhiyaMasterPath(key);
    const file = master || zhiyaLocalPath(key);
    try {
      await shell.openExternal(`obsidian://open?path=${encodeURIComponent(file)}`);
      return { ok: true, file, master: !!master };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message || err) };
    }
  });

  ipcMain.handle("zhiya:openObsidian", async (_e, cwd: unknown, relPath?: unknown) => {
    const root = knowledgeRoot(typeof cwd === "string" && cwd ? cwd : null);
    if (!root || !existsSync(root)) return { ok: false, error: "no-kb" };
    // An explicit file (the one selected in the panel) wins over the default.
    let target = "";
    if (typeof relPath === "string" && relPath) {
      const abs = resolve(root, relPath);
      if (abs !== root && !abs.startsWith(root + sep)) throw new Error("Path escapes knowledge dir");
      if (existsSync(abs) && statSync(abs).isFile()) target = abs;
    }
    // Fallback: prefer Architecture.md (the L0 entry), else the first .md found.
    if (!target) {
      target = join(root, "Architecture.md");
      if (!existsSync(target)) {
        const findFirst = (dir: string): string | null => {
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const abs = join(dir, entry.name);
            if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) return abs;
            if (entry.isDirectory()) {
              const sub = findFirst(abs);
              if (sub) return sub;
            }
          }
          return null;
        };
        target = findFirst(root) || root;
      }
    }
    try {
      await shell.openExternal(`obsidian://open?path=${encodeURIComponent(target)}`);
      return { ok: true, file: target };
    } catch (err) {
      return { ok: false, error: String((err as Error)?.message || err) };
    }
  });

  // ---- backup & restore (Settings → 数据管理) ---------------------------
  const backupStamp = () => new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");

  ipcMain.handle("backup:listSessions", () => listBackupProjects());

  ipcMain.handle("backup:exportConfig", async () => {
    const w = getWin();
    const language = getConfig().language;
    const res = await dialog.showSaveDialog(w!, {
      title: language === "zh" ? "导出应用设置" : "Export app settings",
      defaultPath: join(app.getPath("documents"), `mpi-config-backup-${backupStamp()}.json`),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (res.canceled || !res.filePath) return null;
    try {
      writeFileSync(res.filePath, buildConfigBackup(getConfig(), app.getVersion()));
      return { ok: true, path: res.filePath };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle("backup:pickConfigImport", async () => {
    const w = getWin();
    const language = getConfig().language;
    const res = await dialog.showOpenDialog(w!, {
      title: language === "zh" ? "导入应用设置" : "Import app settings",
      properties: ["openFile"],
      filters: [
        { name: language === "zh" ? "MPI 配置备份 / JSON" : "MPI config backup / JSON", extensions: ["json"] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const path = res.filePaths[0];
    try {
      // Read + sanitize only; the renderer confirms, then applies via
      // app:setConfig so warm-bridge / remote-host side effects run once.
      const patch = sanitizeImportedConfig(parseConfigBackup(readFileSync(path, "utf8")));
      const fields = Object.keys(patch);
      if (fields.length === 0) {
        return { ok: false, error: language === "zh" ? "备份文件里没有可识别的设置项。" : "No recognizable settings found in the backup file." };
      }
      return { ok: true, path, fields, patch };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle("backup:exportSessions", async (_e, dirNames: unknown) => {
    const w = getWin();
    const language = getConfig().language;
    const names = Array.isArray(dirNames)
      ? (dirNames.filter((n): n is string => typeof n === "string") as string[])
      : [];
    if (names.length === 0) {
      return { ok: false, error: language === "zh" ? "未选择任何项目。" : "No projects selected." };
    }
    const res = await dialog.showSaveDialog(w!, {
      title: language === "zh" ? "导出会话" : "Export sessions",
      defaultPath: join(app.getPath("documents"), `mpi-sessions-backup-${backupStamp()}.zip`),
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    if (res.canceled || !res.filePath) return null;
    try {
      const count = await exportSessionsZip(res.filePath, names, app.getVersion());
      if (count === 0) {
        return { ok: false, error: language === "zh" ? "所选项目下没有会话文件。" : "No session files found in the selected projects." };
      }
      return { ok: true, path: res.filePath, count };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  /**
   * 会话导出：右键「导出」（单会话）与批量「导出」（多会话）共用一套打包逻辑。
   * 包内 = <项目目录>/<会话>.jsonl（逐字节原样，图片 base64 自带）+ attachments/<引用名>
   * + manifest.json；导入端一次全收，附件按引用名同名落地即可。
   */
  const exportSessionsToZip = async (
    items: { file: string; title?: string; cwd?: string }[],
  ): Promise<null | { ok: boolean; path?: string; sessions?: number; attachments?: number; skipped?: number; error?: string }> => {
    const w = getWin();
    const language = getConfig().language;
    const files = items.filter((it) => it && typeof it.file === "string" && it.file && existsSync(it.file));
    if (!files.length) {
      return { ok: false, error: language === "zh" ? "没有可导出的会话文件。" : "No session files to export." };
    }
    // 单会话沿用会话名做文件名；批量用固定前缀 + 数量。
    let defaultPath: string;
    if (files.length === 1) {
      const only = files[0];
      let guessed = typeof only.title === "string" && only.title.trim() ? only.title.trim() : "";
      if (!guessed) {
        try {
          guessed = (await readThreadHistory(only.file))?.sessionName || "";
        } catch {
          /* 读不到就用文件名 */
        }
      }
      if (!guessed) guessed = basename(only.file).replace(/\.jsonl$/i, "");
      defaultPath = defaultExportPath(app.getPath("documents"), guessed, only.file);
    } else {
      defaultPath = join(app.getPath("documents"), `${batchExportBaseName(files.length)}.zip`);
    }
    const res = await dialog.showSaveDialog(w!, {
      title: language === "zh" ? "导出会话" : "Export session",
      defaultPath,
      filters: [{ name: language === "zh" ? "会话包 / ZIP" : "Session package / ZIP", extensions: ["zip"] }],
    });
    if (res.canceled || !res.filePath) return null;
    const result = await exportSessionBundle(res.filePath, {
      sessions: files.map((it) => ({
        file: it.file,
        title: it.title?.trim() || basename(it.file).replace(/\.jsonl$/i, ""),
        cwd: it.cwd ?? null,
      })),
      appVersion: app.getVersion(),
      attachments: {
        pathFor: (name) => resolveChatAttachment(name),
        metaFor: (name) => {
          const key = isContentKey(name) ? name : aliasFor(name);
          if (!key) return null;
          const meta = objectMeta(key);
          return {
            key,
            ...(meta?.mime ? { mime: meta.mime } : {}),
            ...(meta?.label ? { label: meta.label } : {}),
            ...(meta?.size ? { size: meta.size } : {}),
          };
        },
      },
    });
    if (!result.ok) return { ok: false, error: result.error };
    return {
      ok: true,
      path: res.filePath,
      sessions: result.sessions,
      attachments: result.attachments,
      skipped: result.skipped,
    };
  };

  ipcMain.handle("app:exportThread", async (_e, args: { file?: string; title?: string; cwd?: string }) =>
    exportSessionsToZip(args && typeof args.file === "string" ? [args as { file: string; title?: string; cwd?: string }] : []),
  );

  /** 批量导出：一个 zip 收下所有选中会话（附件合并去重）。 */
  ipcMain.handle(
    "app:exportThreads",
    async (_e, args: { items?: { file?: string; title?: string; cwd?: string }[] }) => {
      const list = Array.isArray(args?.items) ? args.items : [];
      return exportSessionsToZip(
        list
          .filter((it) => it && typeof it.file === "string")
          .map((it) => ({ file: it.file as string, title: it.title, cwd: it.cwd })),
      );
    },
  );

  ipcMain.handle("backup:pickSessionImport", async () => {
    const w = getWin();
    const language = getConfig().language;
    const res = await dialog.showOpenDialog(w!, {
      title: language === "zh" ? "导入会话" : "Import sessions",
      properties: ["openFile"],
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const path = res.filePaths[0];
    try {
      const summary = await inspectSessionBackup(path);
      if (summary.total === 0) {
        return { ok: false, error: language === "zh" ? "压缩包里没有找到会话文件（.jsonl）。" : "No session files (.jsonl) found in the archive." };
      }
      return { ok: true, path, ...summary };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });

  ipcMain.handle("backup:importSessions", async (_e, args: { path?: string; policy?: "skip" | "overwrite" }) => {
    const language = getConfig().language;
    if (!args || typeof args.path !== "string") {
      return { ok: false, error: language === "zh" ? "缺少备份文件路径。" : "Missing backup file path." };
    }
    try {
      const result = await importSessionZip(
        args.path,
        args.policy === "overwrite" ? "overwrite" : "skip",
        undefined,
        {
          // 包内附件 → 本机附件库；引用名与内容 key 不同时补一条别名，保证会话里的
          // <file … name="X" /> 仍能解析到字节（X 可能是老名字，也可能是内容 hash）。
          storeAttachment: ({ name, bytes, label, mime }) => {
            const stored = storeObject({ bytes, ...(label ? { label } : {}), ...(mime ? { mime } : {}) });
            if (!stored) return false;
            if (stored.name !== name) setAlias(name, stored.name);
            return true;
          },
        },
      );
      invalidateRemoteProjects();
      send("pi:projects-changed", {});
      return { ok: true, ...result };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  // ---- composer drafts (persisted unsent input, LRU-capped) --------------
  ipcMain.handle("drafts:getAll", () => getAllDrafts());
  ipcMain.handle("drafts:set", (_e, key: string, draft: ComposerDraft) => {
    if (!key || !draft) return;
    persistDraft(key, draft);
  });
  ipcMain.handle("drafts:delete", (_e, key: string) => deleteDraft(key));

  // ---- observed tools (trusted-tools picker data source) -------------------
  ipcMain.handle("tools:listObserved", () => listObservedTools());

  // ---- todos (待办任务) ----------------------------------------------------
  const notifyTodosChanged = () => {
    try {
      getWin()?.webContents.send("pi:todo-changed");
    } catch {
      /* window gone */
    }
  };
  ipcMain.handle("todo:list", () => listTodos());
  ipcMain.handle(
    "todo:add",
    (_e, args?: { cwd?: string; title?: string; note?: string; dueDate?: string | null; dueTime?: string | null }) => {
      const item = addTodo(args || {});
      if (item) notifyTodosChanged();
      return item;
    }
  );
  ipcMain.handle("todo:update", (_e, id: unknown, patch?: TodoPatch) => {
    const item = updateTodo(id, patch || {});
    if (item) notifyTodosChanged();
    return item;
  });
  ipcMain.handle("todo:toggle", (_e, id: unknown) => {
    const item = toggleTodo(id);
    if (item) notifyTodosChanged();
    return item;
  });
  ipcMain.handle("todo:delete", (_e, id: unknown) => {
    const ok = deleteTodo(id);
    if (ok) notifyTodosChanged();
    return ok;
  });
  ipcMain.handle("todo:clearCompleted", (_e, cwd?: string | null) => {
    const removed = clearCompletedTodos(cwd ?? null);
    if (removed > 0) notifyTodosChanged();
    return removed;
  });

  // Attachments: two intake paths — a native file dialog (main reads the files
  // itself, no bytes cross IPC) and renderer paste/drag-drop (ArrayBuffers).
  ipcMain.handle("todo:addFiles", (_e, todoId: unknown) => {
    const win = getWin();
    if (!win || typeof todoId !== "string") return { item: null, added: 0, skipped: [], errors: ["no window"] };
    const language = getConfig().language;
    const result = dialog.showOpenDialogSync(win, {
      title: language === "zh" ? "添加本地文件" : "Add local file",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"] },
        { name: "文档", extensions: ["pdf", "txt", "md", "doc", "docx", "xls", "xlsx", "csv", "zip"] },
        { name: "所有文件", extensions: ["*"] },
      ],
    });
    if (!result || result.length === 0) return { item: null, added: 0, skipped: [], errors: [] };
    const inputs = [] as Array<{ name?: string; mime?: string; data: Buffer }>;
    const readErrors: string[] = [];
    for (const p of result.slice(0, 20)) {
      try {
        inputs.push({ name: basename(p), mime: mimeForName(p), data: readFileSync(p) });
      } catch (err) {
        readErrors.push(`${basename(p)}: ${String((err as Error)?.message || err)}`);
      }
    }
    const out = addAttachments(todoId, inputs);
    if (out.added > 0) notifyTodosChanged();
    return { ...out, errors: [...readErrors, ...out.errors] };
  });

  ipcMain.handle(
    "todo:addAttachments",
    (_e, todoId: unknown, files?: Array<{ name?: string; mime?: string; size?: number; data?: ArrayBuffer }>) => {
      if (!Array.isArray(files)) return { item: null, added: 0, errors: ["invalid payload"] };
      const inputs = files.slice(0, 20).map((f) => ({
        name: typeof f?.name === "string" ? f.name : undefined,
        mime: typeof f?.mime === "string" && f.mime ? f.mime : undefined,
        data: f?.data instanceof ArrayBuffer ? Buffer.from(f.data) : Buffer.alloc(0),
      }));
      const out = addAttachments(todoId, inputs);
      if (out.added > 0) notifyTodosChanged();
      return out;
    }
  );

  ipcMain.handle("todo:removeAttachment", (_e, todoId: unknown, attId: unknown) => {
    const item = removeAttachment(todoId, attId);
    if (item) notifyTodosChanged(); // file deletion always happens; metadata may be unchanged
    return item;
  });

  ipcMain.handle("todo:openAttachment", async (_e, file: unknown) => {
    const target = resolveAttachmentFile(file); // null for malformed / missing names
    if (!target) return "附件文件不存在";
    try {
      return shell.openPath(target); // empty string on success, error message otherwise
    } catch (err) {
      return String((err as Error)?.message || err);
    }
  });

  // Agent-side additions arrive as one JSON file per todo in the inbox dir
  // (mpi-todo-ext never writes todos.json). Watch + poll; ingest is idempotent.
  const todoInbox = ensureInboxDir();
  try {
    // No handle kept (same pattern as the channel-command inbox): Node keeps an
    // fs.watch watcher alive until close()/process exit; the poll is the fallback.
    watch(todoInbox, () => {
      if (ingestInbox().length > 0) notifyTodosChanged();
    });
  } catch {
    /* the poll below still covers it */
  }
  const todoInboxPoll = setInterval(() => {
    try {
      if (ingestInbox().length > 0) notifyTodosChanged();
    } catch {
      /* ignore transient fs errors */
    }
  }, 2000);
  todoInboxPoll.unref?.();

  // ---- 秘密执行中介（P2） --------------------------------------------------
  // 扩展的 mpi_secret_run 把 { 凭据名, 命令 } 丢进收件箱；主进程判策略、解密、执行、
  // 写回执。值只在这次执行里出现，不进 pi 环境 / 对话 / 快照 / 日志。
  const secretBrokerDirs = ensureSecretBrokerDirs(getConfigDir());
  /** 线程 id 可能是 session 文件路径（提升后），两种键都试一下。 */
  const findBridgeHandle = (threadId: string | undefined) => {
    if (!threadId) return undefined;
    const direct = bridges.get(threadId);
    if (direct) return direct;
    for (const handle of bridges.values()) {
      try {
        if (handle.getId() === threadId) return handle;
      } catch {
        /* ignore */
      }
    }
    return undefined;
  };
  let secretIngestBusy = false;
  const ingestSecrets = () => {
    if (secretIngestBusy) return; // 执行会阻塞，并发摄取会抢同一份队列
    secretIngestBusy = true;
    void ingestSecretRequests({
      ...secretBrokerDirs,
      resolveContext: (req) => {
        const handle = findBridgeHandle(req.threadId);
        const cwd = handle?.bridge?.cwd;
        return {
          cwd: typeof cwd === "string" && cwd ? cwd : process.cwd(),
          source: req.threadId ? lastPromptSource(req.threadId) : undefined,
        };
      },
      lookup: (name) => credentialForUse(name),
      audit: (entry) => auditCredentialUse(entry),
    })
      .catch((e) => appendDiagLog(`secret-broker ingest failed: ${(e as Error)?.message || String(e)}`))
      .finally(() => {
        secretIngestBusy = false;
      });
  };
  try {
    watch(secretBrokerDirs.inboxDir, () => ingestSecrets());
  } catch {
    /* 下面的轮询兼作兜底 */
  }
  const secretInboxPoll = setInterval(ingestSecrets, 1000);
  secretInboxPoll.unref?.();
  const secretReceiptSweep = setInterval(() => {
    try {
      sweepSecretReceipts(secretBrokerDirs.outboxDir);
    } catch {
      /* ignore */
    }
  }, 10 * 60 * 1000);
  secretReceiptSweep.unref?.();

  // 附件下行：agent 的 mpi_attach_file 把请求丢进 inbox，主进程在这里入库（对象库的唯一
  // 写入者）并回写回执。watch + 轮询双保险，与待办收件箱同一套；处理完即删请求文件。
  //
  // onStored（2026-11-04）：入库后**直接挂到会话上**，不依赖模型把引用贴进正文。
  // 回执不再带标记语法（否则模型会抄进回答 → 手机端反复露出 XML），所以附件必须走这条
  // 主机内部通道：记到 sessionFile 名下，快照生成时优先从这里取。
  const attachFileDirs = ensureAttachFileDirs(getConfigDir());
  const ingestAttachFiles = () => {
    try {
      ingestAttachFileRequests({
        ...attachFileDirs,
        storeObject,
        onStored: ({ name, abs, size, label, sessionFile }) => {
          if (!sessionFile) {
            // 拿不到 sessionFile（扩展没传）→ 只登记作用域，快照仍能靠 tool 结果文本拿到。
            appendDiagLog(`attach-file stored without sessionFile name=${name.slice(0, 12)}`);
            return;
          }
          const remoteId = remoteIdForSession(sessionFile);
          const localKey = resolve(sessionFile).toLowerCase();
          const entry = { name, abs, size, label, at: Date.now() };
          const list = attachFileStored.get(localKey) ?? [];
          list.push(entry);
          // 只留最近 50 条：这是快照生成的补充来源，不是历史库（历史在会话 JSONL 里）。
          attachFileStored.set(localKey, list.slice(-50));
          if (remoteId) rememberAttachmentNames(remoteId, [name]);
          // 图片：入库顺手生成缩略图。快照里图片块要内联 base64 才能「直接看到」，
          // 现算会把每次快照都拖慢（历史会重复生成多次）。
          try {
            const mime = objectMeta(name)?.mime || guessMimeType(abs, label);
            if (mediaKindForMime(mime === "application/octet-stream" ? "" : mime, label) === "image") {
              if (!ensureAttachImageThumb(name, abs)) {
                appendDiagLog(`attach-thumb failed name=${name.slice(0, 12)} label=${label}`);
              }
            }
          } catch {
            /* 缩略图失败不影响入库；快照会退回文件卡 */
          }
          appendDiagLog(
            `attach-file stored name=${name.slice(0, 12)} label=${label} key=${localKey.slice(-24)} remoteThread=${remoteId ? remoteId.slice(0, 12) : "-"}`,
          );
          // 主动推一个**补拉信号**，让客户端立即去拉快照把卡片显示出来。
          //
          // 为什么必须推（2026-11-04 真机）：附件是入库到会话文件里的，而快照只在
          // （重）订阅时生成。不推的话卡片要等用户手动切走再切回才出现——用户看到的是
          // 「卡片根本没出现」。信号本身、以及它为什么用 `message_start` + video 占位块，
          // 见 attach-file-core.ts 的 attachBackfillEvent。
          try {
            const ping = attachBackfillEvent(name);
            // 优先推到算出 id 的会话；没人订阅时（或压根没算出 id：`remoteLocalToId`
            // 的值曾与手机实际订阅的 id 不一致，日志里推给了 7GKetH1… 而手机订的是
            // P_P3tek…）就广播到所有活跃会话——补拉信号多推几次无害（客户端有防抖），
            // 少推一次却是「卡片永不出现」。
            if (remoteId && remoteEventHub.subscriberCount(remoteId) > 0) {
              remoteEventHub.publish(remoteId, ping);
              appendDiagLog(
                `attach-file backfill-ping name=${name.slice(0, 12)} thread=${remoteId.slice(0, 12)} subs=${remoteEventHub.subscriberCount(remoteId)}`,
              );
            } else {
              const active = remoteEventHub.activeThreadIds();
              for (const activeId of active) remoteEventHub.publish(activeId, ping);
              appendDiagLog(
                `attach-file backfill-ping name=${name.slice(0, 12)} mapped=${remoteId ? remoteId.slice(0, 12) : "-"} subs=0 → broadcast=${active.length}`,
              );
            }
          } catch {
            /* 推送失败不影响入库 */
          }
        },
      });
    } catch {
      /* never let one bad request kill the channel; the next sweep retries */
    }
  };
  try {
    watch(attachFileDirs.inboxDir, ingestAttachFiles);
  } catch {
    /* the poll below still covers it */
  }
  const attachFilePoll = setInterval(ingestAttachFiles, 1000);
  attachFilePoll.unref?.();

  /**
   * 「更新 / 重启这台设备」的巡检（mpi_update_app 的工具请求落在 inbox）。
   *
   * 为什么由主进程执行：只有这里能碰 electron-updater，也只有这里能 app.relaunch()
   * （扩展跑在 pi 子进程里）。
   * 时序注意：**先写回执再动作**——安装/重启会退出进程、连带杀掉这个 pi 进程，模型就再也
   * 说不出话了；所以回执写完，再延迟 1.5s 执行。
   *
   * 两个动作：
   *   · update  —— 查/下/装新版本（原来唯一的路）。
   *   · restart —— 只重启，不动版本、不联网。需求见 2026-11-20：「有时候需要自重启修改下配置」；
   *     一批设置（models.json 的 provider/maxTokens、应用注册表…）只在启动期读。
   */
  const updateDirs = ensureUpdateDirs(getConfigDir());
  /** 重启请求的冷却：10 秒。防止模型重复调用把自己关在一个重启循环里（回执超时→重试→重启…）。 */
  let lastRestartAt = 0;
  const RESTART_COOLDOWN_MS = 10_000;
  const handleUpdateRequest = async (request: { id: string; action?: "update" | "restart"; install: boolean; reason?: string }) => {
    // ---- restart：只重启，没有版本检查、没有下载 ----
    if (request.action === "restart") {
      const current = app.getVersion();
      // dev 下不能 app.relaunch()：electron-vite 是父进程，ELECTRON_RENDERER_URL 只注入给
      // 它自己拉起的子进程；relaunch 出来的实例退化成 loadFile(out/renderer/index.html)，
      // 而 dev 下那个目录是旧构建或不存在 → 窗口全黑（2026-11-20 实测，进程与日志全部正常）。
      // 这里直接拒绝并给出正确做法，而不是让用户面对一个黑窗不知道干嘛。
      if (!app.isPackaged) {
        writeUpdateReceipt(updateDirs, {
          id: request.id,
          ok: false,
          action: "restart",
          state: "error",
          current,
          message:
            "this is a dev build (electron-vite is the parent process, so a self-relaunch would lose ELECTRON_RENDERER_URL and show a black window); " +
            "run `bash scripts/restart-dev.sh` from a terminal instead",
        });
        appendDiagLog(`app-restart refused id=${request.id.slice(0, 8)} reason=dev-build`);
        return;
      }
      const since = Date.now() - lastRestartAt;
      if (lastRestartAt > 0 && since < RESTART_COOLDOWN_MS) {
        writeUpdateReceipt(updateDirs, {
          id: request.id,
          ok: false,
          action: "restart",
          state: "error",
          current,
          message: `a restart was already requested ${Math.round(since / 1000)}s ago; wait a moment before asking again`,
        });
        appendDiagLog(`app-restart request id=${request.id.slice(0, 8)} refused=cooldown since=${Math.round(since / 1000)}s`);
        return;
      }
      lastRestartAt = Date.now();
      // 先写回执再重启：重启会杀掉本进程与 pi 子进程。
      writeUpdateReceipt(updateDirs, { id: request.id, ok: true, action: "restart", state: "restarting", current });
      appendDiagLog(
        `app-restart request id=${request.id.slice(0, 8)} v${current} reason=${request.reason ? request.reason.slice(0, 80) : "-"}`,
      );
      setTimeout(() => {
        try {
          // app.relaunch() 继承当前 argv；重启用 app.quit() 而**不是** app.exit(0)：
          // exit() 不会触发 before-quit，子进程回收（killAllManagedProcesses）、草稿 flush、
          // 应用服务停掉、记忆池句柄释放全部会被跳过。设置页那个「立即重启」用的是 exit(0)，
          // 那是既有行为，不在本次改动范围内——但新代码别再学它。
          app.relaunch();
          app.quit();
        } catch (error) {
          appendDiagLog(`app-restart failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }, 1500);
      return;
    }

    try {
      const status = await checkForAppUpdate({ silent: false });
      const base = { id: request.id, action: "update" as const, current: status.current, ...(status.latest ? { latest: status.latest } : {}) };
      if (status.error && !status.hasUpdate) {
        writeUpdateReceipt(updateDirs, { ...base, ok: false, state: "error", message: status.error });
        appendDiagLog(`app-update request id=${request.id.slice(0, 8)} check-error=${status.error}`);
        return;
      }
      if (!status.packaged) {
        writeUpdateReceipt(updateDirs, { ...base, ok: false, state: "error", message: "this is a dev build; packaged installs only" });
        return;
      }
      if (!status.hasUpdate) {
        writeUpdateReceipt(updateDirs, { ...base, ok: true, state: "up-to-date" });
        appendDiagLog(`app-update request id=${request.id.slice(0, 8)} state=up-to-date current=${status.current}`);
        return;
      }
      // 先告诉模型「找到了、开始下载」，剩下的在后台跑（140MB 可能要几分钟）。
      writeUpdateReceipt(updateDirs, { ...base, ok: true, state: "downloading" });
      appendDiagLog(`app-update request id=${request.id.slice(0, 8)} state=downloading latest=${status.latest}`);
      const result = await downloadAppUpdate((progress) => {
        if (progress.stage === "downloading" || progress.stage === "ready") {
          appendDiagLog(`app-update progress ${progress.stage} ${progress.pct ?? 0}% ${progress.message || ""}`);
        }
      });
      if (!result.ok) {
        writeUpdateReceipt(updateDirs, { ...base, ok: false, state: "error", message: result.message });
        appendDiagLog(`app-update download failed: ${result.message}`);
        return;
      }
      if (!request.install) {
        writeUpdateReceipt(updateDirs, { ...base, ok: true, state: "downloaded" });
        return;
      }
      writeUpdateReceipt(updateDirs, { ...base, ok: true, state: "installing" });
      appendDiagLog(`app-update installing v${result.version ?? status.latest} (requested from remote)`);
      setTimeout(() => {
        // 让回执与工具结果先送达（安装会立刻退出进程）。
        const installed = installAppUpdate();
        if (!installed.ok) appendDiagLog(`app-update install failed: ${installed.message}`);
      }, 1500);
    } catch (error) {
      // 走到这里说明是 update 分支（restart 在上面已经 return）
      writeUpdateReceipt(updateDirs, {
        id: request.id,
        ok: false,
        action: "update",
        state: "error",
        message: String(error instanceof Error ? error.message : error),
      });
    }
  };
  const ingestUpdates = () => {
    try {
      ingestUpdateRequests({ ...updateDirs, onRequest: (request) => void handleUpdateRequest(request) });
    } catch {
      /* 下一轮巡检再来 */
    }
  };
  try {
    watch(updateDirs.inboxDir, ingestUpdates);
  } catch {
    /* 轮询兜底 */
  }
  const updatePoll = setInterval(ingestUpdates, 1000);
  updatePoll.unref?.();

  // op 执行器的依赖装配（dream/审批共用）。单飞标志放在闭包外：
  // 本地模型一次分诊要 1-2 分钟，叠加跑两个会把机器拖死。
  let memoryDreaming = false;
  const opRunnerDeps = (): OpRunnerDeps => ({
    poolDir: memoryPoolDir(),
    apply: {
      index: { upsert: async (es) => (await getMemoryIndex()).upsert(es), remove: async (ids) => (await getMemoryIndex()).remove(ids) },
      archiveDirFor,
    },
    log: (m) => console.log(m),
    isDreaming: () => memoryDreaming,
    setDreaming: (v) => {
      memoryDreaming = v;
    },
  });

  // 记忆池候选：扩展（mpi-memory-ext）把候选丢进 inbox，主进程统一落池并更新索引。
  // 主进程是唯一写者；索引失败只记日志（池文件才是真相源）。
  stopMemoryInbox?.();
  let lastMemoryMaintenance = Date.now(); // 启动时刚维护过
  stopMemoryInbox = startMemoryInboxWatcher({
    inboxDir: ensureMemoryCandidateInbox(getConfigDir()),
    poolDir: memoryPoolDir(),
    getIndex: () => getMemoryIndex(),
    log: (m) => console.log(m),
    // 巩固累加器：每写入一条扣它的重要性分，减到 0 就该跑一次 dream（MEMORY-MODEL §5）
    onIngested: (e) => {
      try {
        const { triggered, state } = noteIngest(memoryPoolDir(), e.importance);
        if (!triggered) return;
        console.log(`[memory] 累计重要性已到阈值，建议跑一次巩固（dream）`);
        if (getConfig().zhiyaDreamAuto) {
          void startDream(opRunnerDeps(), false, getConfig().zhiyaDreamLlmClassify === true).catch((err) =>
            console.warn("[memory] 自动巩固失败：", (err as Error).message),
          );
        } else {
          appendOpResult(memoryPoolDir(), {
            at: new Date().toISOString(),
            op: "consolidation-due",
            id: null,
            ok: true,
            detail: `累计写入 ${state.writes} 条已到 150 分阈值，可跑 /memory-dream（自动巩固未开启）`,
          });
        }
      } catch (err) {
        console.warn("[memory] 巩固记账失败：", (err as Error).message);
      }
    },
    // 写入后按阈值压一次索引（zvec 段文件不自动合并；批量写入也会累积）。
    // 5 分钟节流 + 内部阈值判断，低于阈值时只是一次目录统计。
    onChanged: (outcomes) => {
      if (!outcomes.some((o) => o.action === "add" || o.action === "bump")) return;
      const now = Date.now();
      if (now - lastMemoryMaintenance < 5 * 60_000) return;
      lastMemoryMaintenance = now;
      scheduleMemoryMaintenance((m) => console.log(m));
    },
    // 扩展发起的重活（dream/审批）：由主进程执行，结果写 ops.jsonl 供扩展读
    ops: {
      // 扩展触发的分诊带上它自己的工作目录——老条目没有 projectRoot 时靠它算 lesson 落点
      dream: (op) =>
        startDream(opRunnerDeps(), op.dryRun === true, getConfig().zhiyaDreamLlmClassify === true, op.cwd),
      approve: (id) => approveProposal(opRunnerDeps(), id),
      reject: (id) => rejectProposal(opRunnerDeps(), id),
      logResult: (r) => appendOpResult(memoryPoolDir(), r),
    },
  });

  // 本地查询端点：给 pi 扩展提供语义召回（扩展自包含、拿不到索引）。
  // 只绑 127.0.0.1 + 随机 token，失败不影响其它功能（扩展会降级为字面检索）。
  void startMemoryEndpoint(getConfigDir());

  // 索引维护：zvec 不会自动合并碎片（实测跑一天 16 条就涨到 124MB），启动后台压一次。
  // 延迟 20 秒再动手——避开启动高峰，也让首次语义查询先拿到句柄。
  setTimeout(() => {
    scheduleMemoryMaintenance((m) => console.log(m));
  }, 20000).unref?.();

  // Channel session commands (mpi_channel_* tools): same watch + poll pattern.
  startChannelCommandInboxWatcher();

  // ---- data storage location (Settings → 数据管理) -------------------------
  // Changing a location only records intent; the actual file moves happen on
  // next launch via runPendingDataMigrations() in index.ts.
  ipcMain.handle("data-migration:status", () => getDataMigrationStatus());
  ipcMain.handle(
    "data-migration:preview",
    (_e, kind: unknown, dir: unknown) => previewMigration(kind === "todos" ? "todos" : "sessions", dir),
  );
  ipcMain.handle("data-migration:set-sessions-dir", (_e, dir: unknown) => setSessionsDir(dir));
  ipcMain.handle("data-migration:set-todos-dir", (_e, dir: unknown) => setTodosDir(dir));

  ipcMain.handle("app:resolveRuntime", async () => {
    try {
      const rt = await resolvePiRuntime(getConfig().piCliPath);
      // eslint-disable-next-line no-console
      console.log("[pi] runtime resolved ->", "node:", rt.node, "| cli:", rt.cli);
      return { ok: true, node: rt.node, cli: rt.cli };
    } catch (e: any) {
      // eslint-disable-next-line no-console
      console.error("[pi] runtime resolve failed:", e?.message || String(e));
      return { ok: false, error: e?.message || String(e) };
    }
  });

  // ---- projects / sessions ------------------------------------------------
  ipcMain.handle("app:getProjects", async (): Promise<ProjectSummary[]> => {
    const scanned = await scanProjects();
    const cfg = getConfig();
    const pinned = cfg.pinnedProjects || [];
    const pinnedThreads = cfg.pinnedThreads || [];
    const pinnedProjectSet = new Set(pinned.map((cwd) => cwd.toLowerCase()));
    const pinnedThreadSet = new Set(pinnedThreads.map((file) => file.toLowerCase()));
    const pinnedThreadRank = new Map(pinnedThreads.map((file, index) => [file.toLowerCase(), index]));
    const archived = new Set((cfg.archivedProjects || []).map((cwd) => cwd.toLowerCase()));
    const archivedThreads = new Set((cfg.archivedThreads || []).map((thread) => thread.file.toLowerCase()));
    const visibleScanned = scanned
      .filter((project) => !archived.has(project.cwd.toLowerCase()))
      .map((project) => {
        const threads = project.threads
          .filter((thread) => !archivedThreads.has(thread.file.toLowerCase()))
          .map((thread) => ({
            ...thread,
            pinned: pinnedThreadSet.has(thread.file.toLowerCase()),
          }))
          .sort((a, b) => {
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
        return {
          ...project,
          pinned: pinnedProjectSet.has(project.cwd.toLowerCase()),
          openedAt: openedProjects.get(project.cwd.toLowerCase())?.openedAt,
          threads,
        };
      });
    const visibleOpened = Array.from(openedProjects.values())
      .filter((project) => !archived.has(project.cwd.toLowerCase()))
      .filter((project) => !visibleScanned.some((scannedProject) => sameDir(scannedProject.cwd, project.cwd)))
      .filter((project) => !pinnedProjectSet.has(project.cwd.toLowerCase()))
      .map((project) => ({ ...project, pinned: false, threads: [] }));
    const visiblePinned = pinned.filter((cwd) => !archived.has(cwd.toLowerCase()));
    const byCwd = new Map(visibleScanned.map((p) => [p.cwd.toLowerCase(), p]));
    const result: ProjectSummary[] = [];
    for (const cwd of visiblePinned) {
      const existing = byCwd.get(cwd.toLowerCase());
      if (existing) result.push(existing);
      else result.push({ cwd, name: cwd.split(/[\\/]/).filter(Boolean).pop() || cwd, threads: [], pinned: true });
    }
    const unpinned = [
      ...visibleScanned.filter((project) => !pinnedProjectSet.has(project.cwd.toLowerCase())),
      ...visibleOpened,
    ];
    const openedRank = new Map(openedProjectOrder.map((cwd, index) => [cwd, index]));
    unpinned.sort((a, b) => {
      const aRank = openedRank.get(a.cwd.toLowerCase());
      const bRank = openedRank.get(b.cwd.toLowerCase());
      if (aRank !== undefined || bRank !== undefined) {
        if (aRank === undefined) return 1;
        if (bRank === undefined) return -1;
        return aRank - bRank;
      }
      return 0;
    });
    result.push(...unpinned);
    return result;
  });

  ipcMain.handle("app:searchThreads", async (_e, query: string, includeArchived?: boolean): Promise<ThreadSearchHit[]> => {
    const cfg = getConfig();
    const archivedProjects = new Set((cfg.archivedProjects || []).map((cwd) => cwd.toLowerCase()));
    const archivedThreads = new Set((cfg.archivedThreads || []).map((thread) => thread.file.toLowerCase()));
    if (!includeArchived) {
      return (await searchThreads(query)).filter(
        (hit) => !archivedProjects.has(hit.cwd.toLowerCase()) && !archivedThreads.has(hit.file.toLowerCase()),
      );
    }
    // Include archived sessions: tag them so the UI can offer one-click restore.
    const hits = await searchThreads(query);
    for (const hit of hits) {
      if (archivedProjects.has(hit.cwd.toLowerCase())) hit.state = "project-archived";
      else if (archivedThreads.has(hit.file.toLowerCase())) hit.state = "thread-archived";
    }
    const trashHits = await searchTrashThreads(query);
    return [...hits, ...trashHits]
      .sort((a, b) => b.matchCount - a.matchCount || b.updatedAt - a.updatedAt)
      .slice(0, 50);
  });

  ipcMain.handle("app:getTotalUsage", () => getTotalUsage());

  ipcMain.handle("app:openProject", async (_e, absPath: string) => {
    if (!absPath || !existsSync(absPath) || !statSync(absPath).isDirectory()) {
      throw new Error("Not a directory: " + absPath);
    }
    const name = absPath.split(/[\\/]/).filter(Boolean).pop() || absPath;
    const key = absPath.toLowerCase();
    lastOpenCwd = absPath;
    openedProjects.set(key, { cwd: absPath, name, threads: [], pinned: false, openedAt: Date.now() });
    openedProjectOrder = [key, ...openedProjectOrder.filter((cwd) => cwd !== key)];
    return { cwd: absPath, name };
  });

  // The user moved a project folder outside of MPI; re-point every store at
  // the new location (session dir rename + header cwds + path-keyed refs).
  ipcMain.handle("app:remapProjectPath", (_e, oldCwd: unknown, newCwd: unknown) => {
    const busy = { ok: false, error: "project-busy", sessionsMoved: 0, headersUpdated: 0, refsUpdated: 0, errors: [] as string[] };
    if (typeof oldCwd !== "string" || typeof newCwd !== "string") {
      return { ...busy, error: "invalid-args" };
    }
    const key = resolve(oldCwd.trim()).toLowerCase();
    // A live thread in this project holds its session file open — refuse.
    for (const h of bridges.values()) {
      if (h.bridge && resolve(h.bridge.cwd).toLowerCase() === key) return busy;
    }
    // An unattended automation run in this folder — refuse as well.
    if (hasActiveAutomationBridge(oldCwd)) return busy;
    // The invisible warm spare is safe to drop; it refills on next need.
    if (warmHandle && warmHandle.bridge && resolve(warmHandle.bridge.cwd).toLowerCase() === key) {
      dropWarmBridge();
    }
    const result = remapProjectPath(oldCwd, newCwd);
    if (!result.ok) return result;
    // Drop the stale cache entry so getProjects doesn't resurrect a ghost.
    openedProjects.delete(key);
    openedProjectOrder = openedProjectOrder.filter((c) => c !== key);
    // The warm spare seeds its cwd from lastOpenCwd — don't let it keep
    // spawning in a folder that no longer exists.
    if (lastOpenCwd && resolve(lastOpenCwd).toLowerCase() === key) lastOpenCwd = resolve(newCwd.trim());
    return result;
  });

  ipcMain.handle("app:openFolderInExplorer", async (_e, absPath: string) => {
    if (!absPath || !existsSync(absPath) || !statSync(absPath).isDirectory()) {
      throw new Error("Project folder not found: " + absPath);
    }
    const error = await shell.openPath(absPath);
    if (error) throw new Error(error);
    return { ok: true };
  });

  /**
   * 对话里的附件卡片右键。
   *
   * 附件有两个来源，路径处理不同：
   *   - 本机原文件（`path`）：直接定位到那一份；
   *   - 只存在于对象库里的副本（手机发来的、或 agent 逆交的）：名字是 64 位
   *     内容哈希，没有可读文件名，也没扩展名——先解析成真实落盘路径（带扩展名），
   *     再用它构造一条「<可读名>」的临时硬链接放进去资源管理器。不直接
   *     showItemInFolder 哈希名，否则用户看到一个看不懂的长串。
   */
  ipcMain.handle("app:showAttachmentContextMenu", (event, args: { path?: string; name?: string; label?: string }) => {
    const { path: rawPath, name, label } = args || {};
    const language = getConfig().language;

    // 真实可定位的地址：优先本机原文件，否则解析对象库里的副本。
    const existing = rawPath && existsSync(rawPath) ? rawPath : null;
    if (!existing && !name) return { ok: false, error: "Attachment not found" };
    const objectPath = existing ? null : resolveChatAttachment(String(name || ""));
    if (!existing && !objectPath) return { ok: false, error: "Attachment file is missing on disk" };
    const absPath = existing || (objectPath as string);

    const items: Electron.MenuItemConstructorOptions[] = [
      {
        label: language === "zh" ? "在资源管理器中显示" : "Show in File Explorer",
        click: () => {
          // 有可读名就临时链接成「原名」；链接失败（跨盘/无权限）退回原件。
          const revealPath = existing
            ? existing
            : revealUnderReadableName(absPath, String(label || "").trim());
          shell.showItemInFolder(revealPath);
        },
      },
    ];
    // 对象副本直接改默认应用打开意义不大（extension 是推出来的），但仍有用；
    // 原文件则是最常用的一条。两者都保留，菜单项按有无原文件排前。
    if (existing) {
      items.push({ label: language === "zh" ? "使用默认应用打开" : "Open with Default App", click: () => void shell.openPath(existing) });
    }
    items.push({ type: "separator" }, { label: language === "zh" ? "复制文件路径" : "Copy File Path", click: () => clipboard.writeText(absPath) });

    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: BrowserWindow.fromWebContents(event.sender) || undefined });
    return { ok: true };
  });

  ipcMain.handle("app:revealFileInExplorer", (_e, absPath: string) => {
    if (!absPath || !existsSync(absPath)) throw new Error("File not found: " + absPath);
    shell.showItemInFolder(absPath);
    return { ok: true };
  });

  ipcMain.handle("app:openPreviewWindow", (_e, absPath: string, opts?: { atCursor?: boolean }) => {
    if (!absPath || !existsSync(absPath)) throw new Error("File not found: " + absPath);
    openPreviewWindow(absPath, !!opts?.atCursor);
    return { ok: true };
  });

  ipcMain.handle("app:closePreviewWindow", (_e, absPath: string) => {
    closePreviewWindow(String(absPath || ""));
    return { ok: true };
  });

  // Absolute path of the bundled user manual (Help → 使用手册 / User manual),
  // picked by UI language, or null when no copy exists.
  ipcMain.handle("app:getUserManualPath", () => {
    const en = getConfig().language === "en";
    const names = en ? ["user-manual-en.md", "user-manual.md"] : ["user-manual.md"];
    for (const name of names) {
      const candidates = [
        join(process.resourcesPath, name), // packaged: extraResources
        join(app.getAppPath(), "resources", name), // dev: repo resources/
      ];
      for (const p of candidates) if (existsSync(p)) return p;
    }
    return null;
  });


  // ---- 当前任务聚合（P4）----------------------------------------------------
  // 三层来源：待办（既有 todo:list）/ HANDOFF / changelog；这里只读，不改文件。
  ipcMain.handle("zhiya:tasks", (_e, cwd?: unknown) => {
    const master = zhiyaMasterDir();
    const project = typeof cwd === "string" && cwd ? cwd : "";
    return aggregateTasks({
      // HANDOFF 的常见位置：母版 zhiya 目录、项目根
      handoffDirs: [master ? join(master, "zhiya") : null, master, project || null],
      changelogPath: project ? join(project, "changelog.md") : null,
    });
  });

  ipcMain.handle("zhiya:readHandoff", (_e, path: unknown) => {
    const p = String(path || "");
    try {
      if (!existsSync(p)) return null;
      return readFileSync(p, "utf8").slice(0, 20000); // 面板只做预览，全文用"打开"
    } catch {
      return null;
    }
  });

  // ---- 记忆池面板（P4）------------------------------------------------------
  // 数据层在 memory-panel.ts（不带 electron，可单测）；这里只做转发与目录解析。
  ipcMain.handle("memory:snapshot", (_e, query?: unknown) => {
    try {
      return buildSnapshot({
        poolDir: memoryPoolDir(),
        archiveDir: archiveDirFor(memoryPoolDir()),
        query: (query as SnapshotQuery) || {},
      });
    } catch (e) {
      console.warn("[memory] 面板快照失败：", (e as Error).message);
      return null;
    }
  });

  ipcMain.handle("memory:entryFull", (_e, id: unknown) => {
    const { entries } = listEntries(memoryPoolDir());
    const e = entries.find((x) => x.id === String(id) || x.id.endsWith(String(id)));
    return e ? { id: e.id, text: e.text, evidence: e.evidence, recurrences: e.recurrences, path: e.path } : null;
  });

  ipcMain.handle("memory:archive", async (_e, id: unknown) => {
    const idx = await getMemoryIndex();
    return archiveEntryFromPanel(memoryPoolDir(), String(id), {
      archiveDir: archiveDirFor(memoryPoolDir()),
      index: { upsert: (es: PoolEntry[]) => idx.upsert(es), remove: (ids: string[]) => idx.remove(ids) },
    });
  });

  ipcMain.handle("memory:archiveMany", async (_e, ids: unknown) => {
    const idx = await getMemoryIndex();
    return archiveManyFromPanel(memoryPoolDir(), (ids as string[]) ?? [], {
      archiveDir: archiveDirFor(memoryPoolDir()),
      index: { upsert: (es: PoolEntry[]) => idx.upsert(es), remove: (ids2: string[]) => idx.remove(ids2) },
    });
  });

  ipcMain.handle("memory:decideMany", async (_e, ids: unknown, decision: unknown) => {
    const idx = await getMemoryIndex();
    return decideManyFromPanel(memoryPoolDir(), (ids as string[]) ?? [], decision === "reject" ? "reject" : "approve", {
      archiveDir: archiveDirFor(memoryPoolDir()),
      index: { upsert: (es: PoolEntry[]) => idx.upsert(es), remove: (ids2: string[]) => idx.remove(ids2) } as never,
    });
  });

  ipcMain.handle("memory:decide", async (_e, id: unknown, decision: unknown) => {
    const idx = await getMemoryIndex();
    return decideProposalFromPanel(memoryPoolDir(), String(id), decision === "reject" ? "reject" : "approve", {
      archiveDir: archiveDirFor(memoryPoolDir()),
      index: { upsert: (es: PoolEntry[]) => idx.upsert(es), remove: (ids: string[]) => idx.remove(ids) } as never,
    });
  });

  // 面板里的"跑一次分诊"：与扩展的 op 走同一条路（单飞 + 结果进 ops.jsonl）
  ipcMain.handle("memory:dream", async (_e, dry?: unknown) => {
    // 面板触发的分诊：用最近活跃会话的 cwd 当兜底项目根（老条目没 root 时靠它算落点）
    const cwd = (getConfig() as { lastThreadCwd?: string }).lastThreadCwd || undefined;
    const r = await startDream(opRunnerDeps(), dry === true, getConfig().zhiyaDreamLlmClassify === true, cwd);
    return r;
  });

  // ---- 项目记忆（L2）：挖簇 + 面板操作 ----------------------------------
  // 数据层同样在 memory-panel.ts；embedding 在这里注入（embedText 会加载 zvec 索引依赖，
  // 不能让数据层被动拖上它，否则单测得装原生模块）。
  ipcMain.handle("memory:projectSnapshot", () => {
    try {
      return buildProjectSnapshot({ poolDir: memoryPoolDir() });
    } catch (e) {
      console.warn("[memory] 项目记忆快照失败：", (e as Error).message);
      return null;
    }
  });

  ipcMain.handle("memory:projectDigest", async () => {
    try {
      return await runProjectDigest(memoryPoolDir(), {
        embed: async (texts) => {
          // 小并发（4 路）：bge 服务是本地 llama-server，串行请求会白白多等一个来回。
          const out = new Array<number[]>(texts.length);
          let next = 0;
          const worker = async () => {
            while (next < texts.length) {
              const i = next++;
              out[i] = await embedText(texts[i]);
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, texts.length) }, worker));
          return out;
        },
      });
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  });

  ipcMain.handle("memory:projectUpdate", (_e, id: unknown, patch: unknown) => {
    try {
      return updateProjectRule(memoryPoolDir(), String(id), (patch as Record<string, never>) ?? {});
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  });

  ipcMain.handle("memory:projectDelete", (_e, id: unknown) => {
    try {
      return deleteProjectRuleFromPanel(memoryPoolDir(), String(id));
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  });

  ipcMain.handle("memory:openArchive", async () => {
    const dir = archiveDirFor(memoryPoolDir());
    try {
      mkdirSync(dir, { recursive: true });
      const err = await shell.openPath(dir);
      return err ? { ok: false, detail: err } : { ok: true, detail: dir };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  });

  // Absolute path of the bundled **memory system** manual (Help → 记忆系统手册).
  // Separate file on purpose: the memory system is documented standalone.
  ipcMain.handle("app:getMemoryManualPath", () => {
    const en = getConfig().language === "en";
    const names = en ? ["memory-manual-en.md", "memory-manual.md"] : ["memory-manual.md"];
    for (const name of names) {
      const candidates = [
        join(process.resourcesPath, name), // packaged: extraResources
        join(app.getAppPath(), "resources", name), // dev: repo resources/
      ];
      for (const p of candidates) if (existsSync(p)) return p;
    }
    return null;
  });

  // Caption drag on the frameless floating window (VS-style move + dock).
  ipcMain.handle("app:previewWindowMoveStart", (_e, absPath: string) => {
    previewWindowMoveStart(String(absPath || ""));
    return { ok: true };
  });

  ipcMain.handle("app:previewWindowMoveEnd", (_e, absPath: string) => {
    previewWindowMoveEnd(String(absPath || ""));
    return { ok: true };
  });

  ipcMain.handle("app:setProjectPinned", (_e, args: { cwd?: string; pinned?: boolean }) => {
    const cwd = typeof args?.cwd === "string" ? args.cwd.trim() : "";
    if (!cwd) throw new Error("Project path is required");
    const cfg = getConfig();
    const target = cwd.toLowerCase();
    const next = (cfg.pinnedProjects || []).filter((path) => path.toLowerCase() !== target);
    // New pins append to the END of the pinned zone so existing manual order is kept.
    if (args?.pinned) next.push(cwd);
    return updateConfig({ pinnedProjects: next });
  });

  ipcMain.handle("app:setThreadPinned", (_e, args: { file?: string; pinned?: boolean }) => {
    const file = typeof args?.file === "string" ? args.file.trim() : "";
    if (!file) throw new Error("Thread file is required");
    const cfg = getConfig();
    const target = file.toLowerCase();
    const next = (cfg.pinnedThreads || []).filter((path) => path.toLowerCase() !== target);
    // New pins append to the END of the pinned zone so existing manual order is kept.
    if (args?.pinned) next.push(file);
    return updateConfig({ pinnedThreads: next });
  });

  // Move an entry within its pinned list, or pin it at a rank when absent.
  // The array order IS the display order of the sidebar's pinned zone.
  ipcMain.handle("app:reorderPinned", (_e, args: { kind?: string; id?: string; target?: number }) => {
    const kind = args?.kind === "thread" ? "thread" : args?.kind === "project" ? "project" : null;
    if (!kind) throw new Error("Invalid pinned list");
    const id = typeof args?.id === "string" ? args.id.trim() : "";
    if (!id) throw new Error("Missing id");
    const cfg = getConfig();
    if (kind === "project") {
      return updateConfig({ pinnedProjects: reorderPinned(cfg.pinnedProjects || [], id, Number(args?.target)) });
    }
    return updateConfig({ pinnedThreads: reorderPinned(cfg.pinnedThreads || [], id, Number(args?.target)) });
  });

  // Pre-warm the standby pi process for the project the user is looking at, so
  // a subsequent "new task" adopts an already-booted process (~0.5s) instead of
  // cold-starting (~5s). Re-targets the spare when the active project changes.
  ipcMain.handle("app:prewarm", (_e, cwd: string) => {
    if (!cwd || typeof cwd !== "string") return { ok: false };
    lastOpenCwd = cwd;
    refreshWarmBridgeIfStale();
    if (warmHandle && !sameDir(warmHandle.bridge.cwd, cwd)) dropWarmBridge();
    ensureWarmBridge();
    return { ok: true };
  });

  ipcMain.handle(
    "app:showOpenDialog",
    async (_e, kind: "folder" | "file" | "files", opts?: { filters?: { name: string; extensions: string[] }[] }) => {
      const w = getWin();
      const properties: any[] =
        kind === "folder"
          ? ["openDirectory", "createDirectory"]
          : kind === "files"
            ? ["openFile", "multiSelections"]
            : ["openFile"];
      const language = getConfig().language;
      // Optional caller-supplied file filters (e.g. the task-mode spec picker
      // restricts to .md so the dialog matches its label).
      const filters = opts?.filters?.length
        ? opts.filters.map((f) => ({ name: f.name, extensions: f.extensions }))
        : undefined;
      const res = await dialog.showOpenDialog(w!, {
        properties,
        ...(filters ? { filters } : {}),
        title: kind === "folder"
          ? language === "zh" ? "打开项目文件夹" : "Open project folder"
          : language === "zh" ? "添加文件" : "Attach files",
      });
      if (res.canceled) return null;
      return kind === "folder" ? res.filePaths[0] : res.filePaths;
    });

  // ---- files / preview ----------------------------------------------------
  ipcMain.handle("app:getFileTree", (_e, cwd: string, rel?: string) => listDir(cwd, rel));

  // ---- message feedback (sidecar; never enters the model context) ---------
  ipcMain.handle("app:getFeedback", () => getFeedback());
  ipcMain.handle(
    "app:setFeedback",
    (_e, args: { entryId: string; rating: 1 | -1; note?: string | null }) => {
      if (!args?.entryId || (args.rating !== 1 && args.rating !== -1)) return null;
      return setFeedback(args.entryId, args.rating, "note" in args ? args.note : undefined);
    },
  );
  ipcMain.handle("app:deleteFeedback", (_e, entryId: string) => {
    if (typeof entryId === "string" && entryId) deleteFeedback(entryId);
    return true;
  });

  // ---- credentials vault ---------------------------------------------------
  // 值只在本进程内解密；渲染层只有在「显示/复制」时才拿到明文（闸门见
  // docs/CREDENTIALS-VAULT.md §5，P1a 尚未接入）。加密不可用时 fail-closed。
  configureCredentialCipher({
    available: () => {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt: (plain: string) => `enc:${safeStorage.encryptString(plain).toString("base64")}`,
    decrypt: (blob: string) =>
      safeStorage.decryptString(Buffer.from(blob.replace(/^enc:/, ""), "base64")),
  });
  /** 把凭据库的 CredentialError 变成可读的失败结果，而不是抛出难看的 IPC 错误。 */
  const credResult = <T,>(fn: () => T) => {
    try {
      return { ok: true as const, data: fn() };
    } catch (e) {
      const code = (e as { code?: string })?.code || "CRED_ERROR";
      return { ok: false as const, code, message: (e as Error)?.message || code };
    }
  };
  ipcMain.handle("credentials:list", () => credResult(() => listCredentials()));
  ipcMain.handle("credentials:create", (_e, input: CredentialInput) =>
    credResult(() => createCredential(input)),
  );
  ipcMain.handle("credentials:update", (_e, id: string, patch: CredentialPatch) =>
    credResult(() => updateCredential(id, patch)),
  );
  ipcMain.handle("credentials:delete", (_e, id: string) => credResult(() => deleteCredential(id)));
  ipcMain.handle("credentials:reveal", (_e, id: string) => credResult(() => revealCredential(id)));
  ipcMain.handle("credentials:paths", () =>
    credResult(() => ({ vault: credentialsFilePath(), audit: credentialsAuditPath() })),
  );
  ipcMain.handle("app:fileExists", (_e, absPath: string) => {
    try {
      return !!absPath && statSync(absPath).isFile();
    } catch {
      return false;
    }
  });
  /**
   * 批量探测对话里出现的路径。
   *
   * 注意：自「正文裸路径不再扫成链接」后，渲染层已不再调用本接口（曾经的
   * 调用方已连模块一起删除）。留着是因为路径链接将来若要恢复存在性校验
   * （比如 `file://` 链接落地），这是现成的合批入口；当前属于无调用方的预留能力。
   */
  ipcMain.handle("app:statPaths", (_e, paths: unknown) => {
    const out: Record<string, "file" | "dir"> = {};
    if (!Array.isArray(paths)) return out;
    for (const raw of paths.slice(0, 200)) {
      if (typeof raw !== "string" || !raw || raw.length > 4096) continue;
      if (Object.hasOwn(out, raw)) continue;
      try {
        const st = statSync(raw);
        out[raw] = st.isDirectory() ? "dir" : "file";
      } catch {
        /* 不存在 / 无权访问 → 不出现，渲染层保持原文 */
      }
    }
    return out;
  });
  // Small images embedded in Markdown previews (relative ![](img/x.png)).
  // Capped so a huge file referenced from some README can't bloat the renderer.
  const MD_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
  /**
   * `readImageForMd` 的前置归一化：Git Bash 挂载点 `/e/...` 与带引号的路径都要能读。
   * 对话里模型给的图片路径两种写法都常见。
   */
  const normalizeImagePath = (raw: string): string => {
    const value = raw.trim().replace(/^["']+|["']+$/g, "");
    const msys = value.match(/^\/([a-zA-Z])\/(.*)$/);
    if (msys) return `${msys[1].toUpperCase()}:/${msys[2]}`;
    return value;
  };
  ipcMain.handle("app:readImageForMd", (_e, rawPath: string) => {
    try {
      if (typeof rawPath !== "string" || !rawPath) return null;
      const absPath = normalizeImagePath(rawPath);
      const st = statSync(absPath);
      if (!st.isFile() || st.size > MD_IMAGE_MAX_BYTES) return null;
      const mime = IMAGE_EXTS[extname(absPath).toLowerCase()];
      if (!mime) return null;
      return { mime, base64: readFileSync(absPath).toString("base64") };
    } catch {
      return null;
    }
  });
  ipcMain.handle("app:readPreview", (_e, absPath: string, projectRoot?: string) => {
    const payload = readPreview(absPath);
    if (payload.kind !== "html") return payload;
    // projectRoot 有两种语义：① 文件就在它下面 → 它就是资源根（原有行为）；
    // ② 文件在别处（如对话内面板的快照）→ 把它当额外资源根，让相对路径仍能解析到项目目录。
    return { ...payload, previewUrl: createHtmlPreviewUrl(absPath, projectRoot, projectRoot ? [projectRoot] : undefined) };
  });
  ipcMain.handle("app:stageClipboardFile", (_e, args: { name?: string; mimeType?: string; data?: string }) => {
    return stageClipboardFile(args || {});
  });
  ipcMain.handle("app:savePreviewHtml", (_e, args: { absPath?: string; projectRoot?: string; html?: string }) => {
    return writePreviewHtml(args?.absPath || "", args?.projectRoot, args?.html || "");
  });
  // 对话内 HTML 面板：只签发骨架 URL，不接收模型产出的任何 HTML（内容走 postMessage）。
  ipcMain.handle("app:createWidgetUrl", () => ({ url: createWidgetUrl() }));
  // 「在预览栏打开」：把面板 HTML 写一份到快照目录，返回路径交给 openPreview。
  ipcMain.handle("app:saveWidgetSnapshot", (_e, args: { html?: string; title?: string }) => {
    const path = saveWidgetSnapshot(args?.html || "", args?.title || "widget");
    return path ? { ok: true, path } : { ok: false };
  });
  // 面板里的图片加载失败 → 宿主读磁盘转 dataURL（限定在项目根内、常见图片类型、8MB 内）
  ipcMain.handle("app:widgetLocalImage", (_e, args: { src?: string; projectRoot?: string; cwd?: string }) => {
    const root = resolveWidgetProjectRoot(args?.projectRoot, args?.cwd);
    const dataUrl = root ? localImageAsDataUrl(args?.src || "", root) : null;
    return dataUrl ? { ok: true, dataUrl } : { ok: false };
  });
  // 面板另存为 .html / .png（走系统对话框，用户取消即不写）
  ipcMain.handle("app:saveWidgetFile", async (_e, args: { html?: string; title?: string }) => {
    const path = await saveWidgetHtml(args?.html || "", args?.title || "widget");
    return path ? { ok: true, path } : { ok: false };
  });
  ipcMain.handle("app:saveWidgetImageFile", async (_e, args: { dataUrl?: string; title?: string }) => {
    const path = await saveWidgetImage(args?.dataUrl || "", args?.title || "widget");
    return path ? { ok: true, path } : { ok: false };
  });
  ipcMain.handle("app:showFileContextMenu", (event, absPath: string, ctx?: { cwd?: string; rel?: string; copyPath?: boolean }) => {
    if (!absPath || !existsSync(absPath)) return { ok: false, error: "File not found" };
    const language = getConfig().language;
    let isDir = false;
    try {
      isDir = statSync(absPath).isDirectory();
    } catch {
      /* existsSync passed; treat as file */
    }
    const items: Electron.MenuItemConstructorOptions[] = [
      {
        label: language === "zh" ? "在资源管理器中显示" : "Show in File Explorer",
        click: () => shell.showItemInFolder(absPath),
      },
      {
        label: language === "zh" ? "使用默认应用打开" : "Open with Default App",
        click: () => void shell.openPath(absPath),
      },
    ];
    // 附件卡片右键（ctx.copyPath）：资源管理器/默认应用之外，最常用的是把路径
    // 贴进输入框——对话里的附件常常是哈希名的对象副本，手拼路径不现实。
    if (ctx?.copyPath) {
      items.push(
        { type: "separator" },
        {
          label: language === "zh" ? "复制文件路径" : "Copy File Path",
          click: () => clipboard.writeText(absPath),
        },
      );
    }
    // The file tree caches listings (lazy, per folder) and only auto-refreshes
    // after an agent turn settles — files copied in manually stay invisible.
    // Directories get a manual refresh; the renderer reloads that key.
    if (isDir && ctx?.cwd) {
      items.push({ type: "separator" });
      items.push({
        label: language === "zh" ? "刷新此文件夹" : "Refresh this folder",
        click: () => getWin()?.webContents.send("fs:tree-refresh", { cwd: ctx.cwd, rel: ctx.rel || "" }),
      });
    }
    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: BrowserWindow.fromWebContents(event.sender) || undefined });
    return { ok: true };
  });

  // Right-click on empty space in the file tree: refresh root + every loaded
  // subfolder of that project (the renderer decides which keys to reload).
  ipcMain.handle("app:showTreeMenu", (event, cwd: string) => {
    const language = getConfig().language;
    const menu = Menu.buildFromTemplate([
      {
        label: language === "zh" ? "刷新文件列表" : "Refresh file list",
        click: () => getWin()?.webContents.send("fs:tree-refresh", { cwd, rel: "" }),
      },
    ]);
    menu.popup({ window: BrowserWindow.fromWebContents(event.sender) || undefined });
    return { ok: true };
  });

  // ---- voice system (STT) --------------------------------------------------
  // Providers are read live so a key rotated in Settings keeps working without
  // re-saving the voice config; the API key itself never crosses IPC.
  ipcMain.handle("voice:transcribe", (_e, args: { dataBase64?: string }) =>
    transcribeAudio(args || {}, { cfg: getConfig().voice, providers: readModelsFile().providers }),
  );
  ipcMain.handle("voice:test", () =>
    testStt({ cfg: getConfig().voice, providers: readModelsFile().providers }),
  );

  // ---- app store (platform: load third-party app packages) --------------
  // Apps are developer-supplied zip packages or unpacked directories; MPI
  // validates the manifest, installs into userData/apps, and hosts the service.
  ipcMain.handle("apps:list", () => listApps());
  ipcMain.handle("apps:installZip", async () => {
    const r = await dialog.showOpenDialog({
      title: "选择应用包 / Choose an app package",
      properties: ["openFile"],
      filters: [{ name: "MPI App", extensions: ["zip"] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return installAppFromZip(r.filePaths[0]);
  });
  ipcMain.handle("apps:installDir", async () => {
    const r = await dialog.showOpenDialog({
      title: "选择应用目录 / Choose an app directory",
      properties: ["openDirectory"],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return installAppFromDir(r.filePaths[0]);
  });
  ipcMain.handle("apps:uninstall", (_e, id: string) => uninstallApp(String(id || "")));
  ipcMain.handle("apps:setEnabled", (_e, args: { id?: string; enabled?: boolean }) =>
    setAppEnabled(String(args?.id || ""), !!args?.enabled),
  );
  ipcMain.handle("apps:getConfig", (_e, id: string) => getAppConfig(String(id || "")));
  // 保存表单值；已启用的应用顺带重启服务，让新值立刻生效
  // （否则要等下次重启 MPI——2026-11-25 thinkbook16p 踩到）。
  ipcMain.handle("apps:saveConfig", (_e, args: { id?: string; values?: Record<string, unknown> }) =>
    saveAppConfigAndRestart(String(args?.id || ""), (args?.values as Record<string, unknown>) || {}),
  );
  // v2: rolling service log of an installed app (used by the detail view).
  ipcMain.handle("apps:logs", (_e, id: string) => getAppLogs(String(id || "")));
  // v2: restart an enabled app's service (deactivate + activate, no config write).
  ipcMain.handle("apps:restart", (_e, id: string) => restartAppService(String(id || "")));
  // Draft probe for the store's Test Connection button — never touches config.
  ipcMain.handle("apps:testVoice", (_e, args: { id?: string; values?: Record<string, unknown> }) =>
    testAppVoice(String(args?.id || ""), (args?.values as Record<string, unknown>) || {}),
  );
  // ---- voice system (TTS, Edge) -------------------------------------------
  // Free online neural voices. Explicit args win (Settings preview uses the
  // unsaved draft); otherwise the saved voice config supplies voice + rate.
  ipcMain.handle("voice:synthesize", async (_e, args: { text?: string; voice?: string; rate?: number }) => {
    const cfg = getConfig().voice;
    const r = await synthesizeEdge({
      text: args?.text,
      voice: args?.voice || cfg?.ttsEdgeVoice,
      rate: typeof args?.rate === "number" ? args.rate : cfg?.ttsRate,
    });
    // Dev diagnostic: the renderer surfaces r.error in a toast; this line lands
    // in the `npm run dev` terminal for anyone watching it.
    console.log(
      `[tts] edge synth ok=${r.ok} voice=${args?.voice || cfg?.ttsEdgeVoice || "(default)"}` +
        ` bytes=${r.audioBase64 ? Math.round((r.audioBase64.length * 3) / 4) : 0} err=${r.error || "-"}`,
    );
    return r;
  });

  // ---- settings: models.json / settings.json / diagnostics ----------------
  ipcMain.handle("settings:getModels", () => readModelsFile());
  ipcMain.handle(
    "settings:testModel",
    (_e, args: { providerId: string; provider: Record<string, unknown>; modelId: string }) =>
      testModelAvailability(args.providerId, args.provider as any, args.modelId),
  );
  // P1-11: resolve contextWindow for models marked auto but still empty before
  // writing; models with an existing value are never re-resolved.
  ipcMain.handle("settings:saveModels", async (_e, providers: Record<string, unknown>) => {
    const resolved = await autoResolveContextWindows(providers as any);
    writeModelsProviders(resolved);
    // The standby process also caches its model registry. Recreate it now so a
    // new task opened after saving does not adopt a stale pre-save process.
    dropWarmBridge();
    ensureWarmBridge();
    // Return the user-facing form so the Settings panel immediately reflects
    // the canonical `/v1` convention after saving (runtime storage may differ
    // for Anthropic).
    return { ok: true, models: readModelsFile() };
  });
  // P1-11: on-demand contextWindow resolution (Settings “重新探测” button).
  ipcMain.handle(
    "settings:resolveModelContext",
    (_e, args: { providerId: string; provider: Record<string, unknown>; model: Record<string, unknown> }) =>
      resolveModelContext(args.providerId, args.provider as any, args.model as any),
  );
  ipcMain.handle("settings:getThinking", () => readThinking());
  ipcMain.handle("settings:saveThinking", (_e, patch: Record<string, unknown>) => writeThinking(patch as any));
  ipcMain.handle("settings:getDiagnostics", () => getDiagnostics());
  /**
   * Re-probe the shell after the user installed (or uninstalled) Git, and adopt
   * it into pi's settings so the next session actually uses it. Re-resolves
   * after the write so the returned state reports the adopted path.
   */
  ipcMain.handle("settings:recheckShell", () => recheckShell(getSettingsPath()));
  /** Git for Windows download page — the only install route MPI offers. */
  ipcMain.handle("settings:openGitDownload", async () => {
    try {
      await shell.openExternal("https://git-scm.com/downloads/win");
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  /**
   * 打开外部网址。只放行 http/https —— 面板（沙箱里的不可信内容）会调这个口子，
   * 不能让它顺带把 file:// / obsidian:// / 自定义协议递进来。
   */
  ipcMain.handle("app:openExternalUrl", async (_e, url: string) => {
    const target = String(url || "").trim();
    if (!/^https?:\/\//i.test(target)) return { ok: false, error: "unsupported scheme" };
    try {
      await shell.openExternal(target);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  ipcMain.handle("settings:openPath", async (_e, abs: string) => {
    try {
      const err = await shell.openPath(abs);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  ipcMain.handle("settings:showItem", (_e, abs: string) => {
    try {
      shell.showItemInFolder(abs);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) };
    }
  });
  ipcMain.handle("settings:openAgentDir", async () => {
    const err = await shell.openPath(getAgentDir());
    return err ? { ok: false, error: err } : { ok: true };
  });
  // expose resolved paths so the renderer can label buttons without guessing
  ipcMain.handle("settings:getPaths", () => ({
    agentDir: getAgentDir(),
    models: getModelsPath(),
    settings: getSettingsPath(),
    auth: getAuthPath(),
  }));

  // ---- threads (pi bridges) ----------------------------------------------
  /**
   * Instant thread load for the UI. Reading the transcript from the .jsonl on
   * disk takes milliseconds, so a clicked thread renders immediately instead of
   * waiting ~5s for a pi process to boot. When a live bridge already backs the
   * session we return its live state instead (connected:true); otherwise we
   * return disk data with connected:false and the renderer connects lazily/in
   * the background via thread:open.
   */
  // ---- 会话交接文档 ----------------------------------------------------------
  // 右上角「交接新对话」：把源会话写成一份交接文档，新会话的首条提示词只指向这份文件。
  //
  // **2026-10-26 定稿：唯一路径 = 在源会话里跑一轮**（用户：模拟手动过程——该会话才有最完整的内容）。
  //   旧做法是旁路 HTTP 摘要：只喂最后 40 条纯文本（30k 字预算）、无工具、读不了文件，
  //   失败还**静默退化**成「最近几轮原文 + 整个项目待办」——实测那三份文档全是这种产物，
  //   看上去像「越界读取」。现在失败就明说，不再有「看着成功」的退化产物。
  const readUsableHandoffDoc = (path: string, language: "zh" | "en") => {
    try {
      const info = inspectHandoffDoc(readFileSync(path, "utf8"), language);
      return info.ok ? info : null;
    } catch {
      return null;
    }
  };

  /**
   * 交接这一轮要在**源会话里**跑，所以即使它已被「空闲回收」也要能把桥拉起来。
   */
  const ensureHandoffBridge = async (cwd: string, sessionFile: string): Promise<BridgeHandle> => {
    const existing = bridges.get(sessionFile);
    if (existing) {
      await existing.bridge.start(); // 已跑着就是 no-op
      return existing;
    }
    const permission = resolvePermission(sessionFile, undefined);
    const handle = createHandle(cwd, sessionFile, undefined, permission, send);
    bridges.set(handle.getId(), handle);
    await handle.bridge.start();
    await Promise.race([handle.bridge.getState().catch(() => undefined), delayMs(8000)]);
    return handle;
  };

  /**
   * 新会话的会话名 = 交接文档自己的一级标题（用户 2026-10-26：文档标题写得好，直接用它，
   * 链式交接时也自带连续性）。文档没 H1 或只写了泛标题时回落到时间戳。
   */
  const docTitleOf = (path: string, language: "zh" | "en"): string => {
    try {
      return handoffDocTitle(readFileSync(path, "utf8"), handoffFallbackTitle(path, language));
    } catch {
      return handoffFallbackTitle(path, language);
    }
  };

  /**
   * 在源会话里跑一轮写交接文档（唯一路径，见 handoff-doc.ts 头注释）。
   * 这一轮在对话里**可见**（用户 2026-10-26 选定）：能看见它读了什么、写了什么。
   */
  const generateHandoffDocInSession = async (
    handle: BridgeHandle,
    cwd: string,
    sessionFile: string,
    language: "zh" | "en",
  ): Promise<{ ok: true; path: string; title: string } | { ok: false; error: string }> => {
    if (!cwd || !sessionFile) return { ok: false, error: "missing cwd/sessionFile" };
    const zh = language === "zh";
    // 只读模式写不了文件：直接说清楚后果，不要让 agent 撞上审批卡然后干等。
    if (handle.permission === "readonly") {
      return {
        ok: false,
        error: zh
          ? "当前会话是只读模式，交接需要写交接文档。切到「沙盒」或更高权限后再试。"
          : "This session is read-only, so the handoff document cannot be written. Switch to sandbox or higher and retry.",
      };
    }
    const docPath = handoffDocPath(cwd);
    const instruction = buildHandoffDocInstruction(docPath, language, getConfig().handoffPrompt);
    const startedAt = Date.now();
    try {
      // 正在跑回合就排队（followUp），不抢断当前轮；否则直接 prompt。
      if (handle.bridge.hasActiveRun) await handle.bridge.followUp(instruction);
      else await handle.bridge.prompt(instruction);
    } catch (e) {
      return { ok: false, error: (zh ? "发送交接指令失败：" : "Failed to send the handoff instruction: ") + ((e as Error)?.message || String(e)) };
    }
    appendDiagLog(`handoff-doc turn started cwd=${cwd.slice(-24)} ms=${startedAt}`);
    // 等 agent_start 到达：不然“还没开始”会被误判成“已经结束”。
    await delayMs(1200);
    const deadline = startedAt + HANDOFF_TURN_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!handle.bridge.hasActiveRun) {
        // 这一轮结束了：给落盘/flush 留一小段时间再判定。
        await delayMs(1200);
        const found = await resolveHandoffDocPath(handle, cwd, language, startedAt, docPath);
        if (found) {
          appendDiagLog(`handoff-doc ok chars=${statSync(found).size} ms=${Date.now() - startedAt}`);
          return { ok: true, path: found, title: docTitleOf(found, language) };
        }
        appendDiagLog(`handoff-doc missing after turn ms=${Date.now() - startedAt}`);
        return {
          ok: false,
          error: zh
            ? "这一轮没写出可用的交接文档：回执里没给出路径，项目里也没找到这一轮新写的 HANDOFF 文档。原因见源会话里这一轮的报错。"
            : "That turn did not produce a usable handoff document: no path in the receipt and no freshly written HANDOFF document in the project. Check the source session for that turn's error.",
        };
      }
      await delayMs(700);
    }
    appendDiagLog(`handoff-doc timeout ms=${Date.now() - startedAt}`);
    return {
      ok: false,
      error: zh
        ? `等交接文档超时（${Math.round(HANDOFF_TURN_TIMEOUT_MS / 1000)}s）。源会话可能还在写，可以稍后再试。`
        : `Timed out waiting for the handoff document (${Math.round(HANDOFF_TURN_TIMEOUT_MS / 1000)}s). The source session may still be writing; try again later.`,
    };
  };

  /** agent 自己选了另一个文件名时的宽容落点：取这次交接之后新出的、通过校验的最新一份。 */
  const findFreshHandoffDoc = (cwd: string, since: number, language: "zh" | "en"): string | null => {
    const dir = join(cwd, ".mpi", "handoff");
    try {
      const fresh = readdirSync(dir)
        .filter((name) => name.endsWith(".md"))
        .map((name) => ({ name, path: join(dir, name), st: statSync(join(dir, name)) }))
        .filter((entry) => entry.st.mtimeMs >= since - 2000)
        .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
      for (const entry of fresh) {
        if (readUsableHandoffDoc(entry.path, language)) return entry.path;
      }
    } catch {
      /* 目录不存在就是没有 */
    }
    return null;
  };

  /** 这一轮最后几条 assistant 回复的正文（用来取「已写入：<路径>」回执）。
   *  取 3 条是宽容：模型常先说一句「我先扫一眼」再写文件再回执，回执不一定在最后一条
   *  单文本消息里（工具调用轮次不产生文本）。 */
  const lastAssistantText = async (handle: BridgeHandle): Promise<string> => {
    try {
      const raw: any = await handle.bridge.getMessages();
      const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.messages) ? raw.messages : [];
      const texts: string[] = [];
      for (let i = list.length - 1; i >= 0 && texts.length < 3; i--) {
        const msg = list[i];
        if (!msg || msg.role !== "assistant") continue;
        const content = msg.content;
        const text =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content.map((b: any) => (b && b.type === "text" ? b.text : "")).filter(Boolean).join("\n")
              : "";
        if (text.trim()) texts.push(text);
      }
      return texts.reverse().join("\n"); // 新的在后：解析时「最后一个匹配」才是最新的回执
    } catch {
      return "";
    }
  };

  /**
   * 找回这一轮写出的交接文档（四级兜底，2026-10-26 用户定稿：指令里不带路径）。
   *   ① 回执里的路径（模型自选位置）② 主进程给的建议路径（自定义模板用了 {{path}}）
   *   ③ `.mpi/handoff/` 里新出的 ④ 项目内名字含 handoff/交接 的新 md。
   * 各级都要过 inspectHandoffDoc 校验，命中即返回。
   */
  const resolveHandoffDocPath = async (
    handle: BridgeHandle,
    cwd: string,
    language: "zh" | "en",
    startedAt: number,
    hintPath: string,
  ): Promise<string | null> => {
    const receipt = parseHandoffDocPath(await lastAssistantText(handle), cwd);
    if (receipt && readUsableHandoffDoc(receipt, language)) {
      appendDiagLog(`handoff-doc ok (receipt) path=${receipt.slice(-40)}`);
      return receipt;
    }
    if (hintPath && readUsableHandoffDoc(hintPath, language)) return hintPath;
    const fresh = findFreshHandoffDoc(cwd, startedAt, language);
    if (fresh) return fresh;
    for (const candidate of findNamedHandoffDocs(cwd, startedAt)) {
      if (readUsableHandoffDoc(candidate, language)) {
        appendDiagLog(`handoff-doc ok (scan) path=${candidate.slice(-40)}`);
        return candidate;
      }
    }
    return null;
  };

  ipcMain.handle("thread:handoffDoc", async (_e, args: { cwd?: unknown; sessionFile?: unknown }) => {
    const cwd = typeof args?.cwd === "string" ? args.cwd : "";
    const sessionFile = typeof args?.sessionFile === "string" ? args.sessionFile : "";
    if (!cwd || !sessionFile) return { ok: false as const, error: "missing cwd/sessionFile" };
    // 交接要在**源会话里跑一轮**（见 handoff-doc.ts 头注释），所以先把它的桥弄起来。
    const handle = await ensureHandoffBridge(cwd, sessionFile);
    const zh = getConfig().language === "zh";
    return generateHandoffDocInSession(handle, cwd, sessionFile, zh ? "zh" : "en");
  });

  ipcMain.handle("thread:loadHistory", async (_e, args: { cwd: string; sessionFile: string }) => {
    const { cwd, sessionFile } = args;
    const permission = resolvePermission(sessionFile, undefined);
    const existing = bridges.get(sessionFile);
    if (existing) return { connected: true, ...(await gatherThread(existing.bridge, sessionFile, existing.permission)) };
    const hist = await readThreadHistory(sessionFile);
    return {
      connected: false,
      threadId: sessionFile,
      cwd: hist.cwd || cwd,
      sessionFile,
      sessionName: hist.sessionName,
      model: modelWithName(hist.model),
      thinkingLevel: hist.thinkingLevel || "off",
      isStreaming: false,
      messages: hist.messages,
      branchMessages: hist.branchMessages,
      models: [],
      commands: getSkillCommands(hist.cwd || cwd),
      permission,
    };
  });

const delayMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  ipcMain.handle("thread:open", async (_e, args: { cwd: string; sessionFile?: string; name?: string; permission?: PermissionLevel }) => {
    const openStartedAt = Date.now();
    const { cwd, sessionFile, name } = args;
    if (sessionFile && bridges.has(sessionFile)) {
      const existing = bridges.get(sessionFile)!;
      return gatherThread(existing.bridge, sessionFile, existing.permission);
    }
    // Validate BEFORE spawning: on Windows a missing working directory makes
    // CreateProcess fail and Node reports it as "spawn <node.exe> ENOENT" —
    // indistinguishable from a broken node install. Say what is actually wrong.
    if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new Error(
        `项目文件夹不存在：${cwd}（如果已移动，请右键该项目 →「更新项目路径…」）`,
      );
    }
    lastOpenCwd = cwd;
    if ((getConfig().lastThreadCwd || "") !== cwd) updateConfig({ lastThreadCwd: cwd }); // 同步全量写 config.json
    const permission = resolvePermission(sessionFile, args.permission);
    let handle: BridgeHandle | null = null;
    let adopted = false;
    refreshWarmBridgeIfStale(); // 同步 fs stat（zhiya 指纹）；过期时会 drop+重生 spare
    const spareAtEntry = !!warmHandle;
    // Try to adopt the warm spare: switching a booted process is ~0.5s vs
    // ~5s for a cold start. A dead spare is dropped, a spare booted for
    // another project is replaced so the standby converges on the project
    // actually in use.
    if (!name && warmHandle) {
      if (!warmHandle.bridge.running) {
        // eslint-disable-next-line no-console
        console.log("[pi] thread:open dropping dead warm spare -> cold start");
        dropWarmBridge();
      } else if (!sameDir(warmHandle.bridge.cwd, cwd)) {
        // eslint-disable-next-line no-console
        console.log(`[pi] thread:open cwd mismatch (warm="${warmHandle.bridge.cwd}" requested="${cwd}") -> cold start, spare respawns for new cwd`);
        dropWarmBridge();
      } else {
        handle = warmHandle;
        warmHandle = null;
        adopted = true;
        warmFailures = 0;
        handle.permission = permission;
        writeGateMode(handle.gateModeFile, permission);
        // eslint-disable-next-line no-console
        console.log("[pi] thread:open adopting warm spare" + (sessionFile ? " (switch_session)" : " (fresh)"));
      }
    }
    if (!handle) {
      if (!spareAtEntry && !name) {
        // eslint-disable-next-line no-console
        console.log("[pi] thread:open cold start (no spare available yet)");
      }
      handle = createHandle(cwd, sessionFile, name, permission, send);
    }
    bridges.set(handle.getId(), handle);
    try {
      await handle.bridge.start(); // no-op for the already-running spare
      // pi 可能还在启动（全新 spawn，或几秒前刚重生的热备）：对未就绪的 pi 发
      // newSession/switchSession 既慢又报 model=null / models=[]。先等第一个 RPC
      // 应答（有界），再切会话——就绪后这些调用都是毫秒级。
      await Promise.race([handle.bridge.getState().catch(() => undefined), delayMs(8000)]);
      if (adopted) {
        if (sessionFile) {
          await handle.bridge.switchSession(sessionFile);
        } else {
          // A warm spare may have opened pi's current session while it was
          // idle. A new task must never inherit that session or its name.
          await handle.bridge.newSession();
        }
      }
      const state: any = await handle.bridge.getState();
      const finalId = state.sessionFile || handle.getId();
      handle.setId(finalId);
      // Persist the chosen level keyed by the real session file so reopening resumes it.
      if (state.sessionFile) {
        const perms = getConfig().threadPermissions;
        if (perms[state.sessionFile] !== permission) updateConfig({ threadPermissions: { ...perms, [state.sessionFile]: permission } });
      }
      // 恢复该会话上次选的模型：pi 重生后一律回到 settings.json 的全局默认，
      // 不恢复就是「pill 显示别的模型」。失败不拦打开（宁可显示默认也不打不开）。
      const modelIntent = readModelIntent(threadThinkingKey(state.sessionFile ?? finalId));
      if (modelIntent) {
        const cur = (state.model || {}) as { provider?: string; id?: string };
        if (cur.provider !== modelIntent.provider || cur.id !== modelIntent.id) {
          try {
            await applyModelSwitchWithThinking(
              { sessionFile: state.sessionFile ?? undefined },
              handle,
              modelIntent.provider,
              modelIntent.id,
              "desktop",
            );
          } catch (e: any) {
            appendDiagLog(`[model-intent] restore failed ${modelIntent.provider}/${modelIntent.id}: ${e?.message || e}`);
          }
        }
      }
      const gathered = await gatherThread(handle.bridge, finalId, permission);
      // 兜底：刚启动完的 pi 可能还在加载 providers——短暂重试，避免 UI 卡在
      // 「model」+ 空模型列表（renderer 侧没有自动重取路径）。
      let modelTries = 0;
      while (((gathered.models || []).length === 0 || !gathered.model) && modelTries < 6) {
        await delayMs(500);
        modelTries++;
        const st: any = await handle.bridge.getState().catch(() => null);
        if (st?.model && !gathered.model) gathered.model = st.model;
        const ms: any = await handle.bridge.getAvailableModels().catch(() => null);
        if ((ms?.models || []).length > 0) {
          gathered.models = ms.models;
          break;
        }
      }
      // 新会话的耗时拆分：冷启动（spawn）vs 复用备用进程 vs 等模型列表（modelWaits）。
      appendDiagLog(
        `perf thread-open adopted=${adopted} cold=${!adopted} modelWaits=${modelTries} total=${Date.now() - openStartedAt}ms` +
          (sessionFile ? " switch" : " new"),
      );
      // P1-12: restore per-thread auto mode. New sessions (no messages yet)
      // explicitly pick their initial model — this also fixes the "new session
      // starts on drifted pi global default" quirk for auto threads.
      if (getConfig().autoModelThreads?.[finalId]) {
        const cur = ((gathered.model as any) || { provider: "", id: "" });
        autopilot.setAuto(finalId, true, cur);
        if (cur.id && (gathered.messages ?? []).length === 0) {
          // Fire-and-forget: probes must not block thread open; the switch
          // reaches the renderer via the pi:autoModel notify (carries `to`).
          void autopilot.resolveInitial(finalId, cur).catch(() => {});
        }
      }
      if (!sessionFile) {
        // Opening without a session file is the explicit "New thread" flow.
        // The process may have been a warm spare whose previous session name
        // is still visible in its state; never let that metadata or transcript
        // cross the new-thread boundary.
        return {
          ...gathered,
          autoEnabled: autopilot.isAuto(finalId),
          sessionName: null,
          messages: [],
          branchMessages: [],
          isStreaming: false,
          isNewSession: true,
        };
      }
      return { ...gathered, autoEnabled: autopilot.isAuto(finalId) };
    } catch (e) {
      bridges.delete(handle.getId());
      removeGateModeFile(handle.gateModeFile);
      handle.bridge.stop();
      throw e;
    } finally {
      ensureWarmBridge(); // keep exactly one spare booted for the next open
    }
  });

  ipcMain.handle("thread:setPermission", async (_e, args: { threadId: string; permission: PermissionLevel }) => {
    if (typeof args?.permission !== "string" || !(PERMISSION_LEVELS as readonly string[]).includes(args.permission)) {
      return { ok: false, error: "Invalid permission level" };
    }
    // Persist only for real session files: draft temp ids (opening-*) and boot
    // ids would leave dead keys in config that nothing ever cleans up. Real
    // files get persisted by thread:open / finishBranch once the name is known.
    if (args.threadId.endsWith(".jsonl")) {
      const perms = getConfig().threadPermissions;
      updateConfig({ threadPermissions: { ...perms, [args.threadId]: args.permission } });
    }
    // Flip the running thread's gate mode live; the pi process keeps running.
    const h = bridges.get(args.threadId);
    if (h) {
      h.permission = args.permission;
      writeGateMode(h.gateModeFile, args.permission);
    }
    publishThreadConfigChange(
      configTargetFor(args.threadId),
      { permission: args.permission },
      "desktop",
    );
    return { ok: true };
  });

  // Task-mode behaviour state for the mpi-taskmode extension. Keyed by session
  // UUID (the extension derives it from its own --session file name); written
  // on every mode apply so switching modes takes effect on the next turn with
  // no pi process restart. Empty content deletes the file (= no injection).
  // The chosen mode id is also persisted per UUID in config.threadTaskModes so
  // the UI can restore which mode a thread was on after restart/reopen.
  ipcMain.handle(
    "thread:setTaskMode",
    (_e, args: { threadId: string; modeId?: string; instructions?: string; specFile?: string; enforce?: string }) => {
      const id = typeof args?.threadId === "string" ? args.threadId : "";
      const key = id.endsWith(".jsonl")
        ? threadUuidFromSessionFile(id)
        : /^boot:(.+)$/.exec(id)?.[1] ?? null;
      if (!key) return { ok: true }; // draft thread without a session yet
      const dir = join(getConfigDir(), "taskmodes");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${key}.json`);
      const instructions = typeof args?.instructions === "string" ? args.instructions.trim() : "";
      // Built-in modes ship a portable `@agent/…` spec token; resolve it
      // against pi's agent dir here so the state file always holds a real path
      // (and the seeded mode works on any machine/user).
      const rawSpec = typeof args?.specFile === "string" ? args.specFile.trim() : "";
      const specFile = rawSpec.startsWith("@agent/")
        ? join(getAgentDir(), rawSpec.slice("@agent/".length))
        : isAbsolute(rawSpec)
          ? rawSpec
          : "";
      // Hard read-only floor (research/review): the gate and the taskmode
      // extension both read it from this file; empty content deletes the file.
      const enforce = args?.enforce === "readonly" ? ("readonly" as const) : null;
      if (!instructions && !specFile && !enforce) {
        try {
          unlinkSync(file);
        } catch {
          /* already absent */
        }
      } else {
        writeFileSync(
          file,
          JSON.stringify({ instructions, specFile, ...(enforce ? { enforce } : {}) }),
          "utf8",
        );
      }
      const modes = { ...(getConfig().threadTaskModes || {}) };
      const modeId = typeof args?.modeId === "string" ? args.modeId.trim() : "";
      if (modeId) modes[key] = modeId;
      else delete modes[key];
      updateConfig({ threadTaskModes: modes });
      // 手机侧同步：模式变更会带动权限/思考，但这里只广播模式 id；权限/思考
      // 的变更由各自的 handler 广播（与桌面 applyTaskMode 的调用顺序一致）。
      publishThreadConfigChange(
        configTargetFor(id),
        { taskMode: modeId || null },
        "desktop",
      );
      return { ok: true };
    },
  );

  // One-click repair for permanently bricked sessions (upstream #8720/#8667):
  // rewrites the session JSONL so the provider stops rejecting every turn.
  ipcMain.handle("thread:repair-session", (_e, args: { threadId?: string; sessionFile?: string }) => {
    const h = typeof args?.threadId === "string" ? bridges.get(args.threadId) : undefined;
    if (h?.bridge.hasActiveRun) {
      return { ok: false, changed: 0, details: [] as string[], error: "Thread is busy — wait for the current turn to finish and retry." };
    }
    let file: string;
    try {
      file = assertDeletableSessionFile(typeof args?.sessionFile === "string" ? args.sessionFile : "");
    } catch (e: any) {
      return { ok: false, changed: 0, details: [] as string[], error: e?.message || "invalid session path" };
    }
    return repairSessionFile(file);
  });

  // Compaction bookkeeping for the context popover: how many times this session
  // has been compacted (persisted in the JSONL, so it survives restarts).
  ipcMain.handle("thread:compaction-stats", async (_e, args: { sessionFile?: string }) => {
    const requested = typeof args?.sessionFile === "string" ? args.sessionFile : "";
    if (!requested) return null;
    try {
      assertDeletableSessionFile(requested);
    } catch {
      return null;
    }
    return readSessionCompactions(requested);
  });

  // 「更早的对话」：压缩点之前的历史消息（磁盘全量，pi getMessages 不含）。
  // UI 懒加载用——不进 thread:open payload，避免大会话切换变慢。
  ipcMain.handle("thread:earlierMessages", async (_e, args: { sessionFile?: string }) => {
    const requested = typeof args?.sessionFile === "string" ? args.sessionFile : "";
    if (!requested) return { messages: [] };
    try {
      assertDeletableSessionFile(requested);
    } catch {
      return { messages: [] };
    }
    return readEarlierMessages(requested);
  });

  /**
   * 删除一个会话（按 session file）：停桥 → 移入回收站/永久删除 → 清理 config
   * 与手机端映射。桌面「删除会话」与手机端 `thread.delete` 共用这一份实现。
   */
  async function deleteSessionThreadByFile(
    target: string,
    meta: { title?: string; cwd?: string },
  ): Promise<{ ok: true; config: unknown; trashed: boolean }> {
    // Stop every local bridge that points at this session before unlinking it;
    // otherwise a live Pi process can recreate or continue writing the file.
    for (const [id, handle] of Array.from(bridges.entries())) {
      if (!sameSessionFile(id, target) && !sameSessionFile(handle.getId(), target)) continue;
      bridges.delete(id);
      // Settle an in-flight turn first so the trashed JSONL doesn't end on a
      // dangling tool call (upstream #9124); idle bridges stop immediately.
      if (handle.bridge.hasActiveRun) await handle.bridge.stopGraceful(2500);
      else handle.bridge.stop();
    }
    if (warmHandle && sameSessionFile(warmHandle.getId(), target)) dropWarmBridge();

    // Drop the task-mode state file + config entry for this session's UUID so
    // deleted threads don't leave orphaned injections behind (and a restore
    // from trash doesn't silently re-apply an old mode).
    const uuid = threadUuidFromSessionFile(target);
    if (uuid) {
      try {
        unlinkSync(join(getConfigDir(), "taskmodes", `${uuid}.json`));
      } catch {
        /* no state file for this session */
      }
    }

    const current = getConfig();
    // Trash enabled (default): the JSONL is moved to <userData>/trash and stays
    // restorable. Disabled: historical behavior, unlink immediately.
    let trashed = false;
    if (current.trashEnabled !== false) {
      await moveToTrash({ originalFile: target, title: meta.title, cwd: meta.cwd });
      trashed = true;
    } else {
      await unlinkSessionWithRetry(target);
    }

    const threadPermissions = Object.fromEntries(
      Object.entries(current.threadPermissions || {}).filter(([path]) => !sameSessionFile(path, target)),
    );
    const config = updateConfig({
      pinnedThreads: (current.pinnedThreads || []).filter((path) => !sameSessionFile(path, target)),
      archivedThreads: (current.archivedThreads || []).filter((thread) => !sameSessionFile(thread.file, target)),
      threadPermissions,
      autoModelThreads: Object.fromEntries(
        Object.entries(current.autoModelThreads ?? {}).filter(([path]) => !sameSessionFile(path, target)),
      ),
      threadTaskModes: uuid
        ? Object.fromEntries(Object.entries(current.threadTaskModes ?? {}).filter(([k]) => k !== uuid))
        : current.threadTaskModes,
      threadThinking: uuid
        ? Object.fromEntries(Object.entries(current.threadThinking ?? {}).filter(([k]) => k !== uuid))
        : current.threadThinking,
    });

    for (const [localId] of Array.from(remoteLocalToId.entries())) {
      if (sameSessionFile(localId, target)) remoteLocalToId.delete(localId);
    }
    for (const [remoteId, draft] of Array.from(remoteDrafts.entries())) {
      if (draft.sessionFile && sameSessionFile(draft.sessionFile, target)) remoteDrafts.delete(remoteId);
    }
    invalidateRemoteProjects();
    send("pi:projects-changed", { sessionFile: target });
    return { ok: true, config, trashed };
  }

  ipcMain.handle(
    "thread:delete",
    async (_e, args: { file?: string; title?: string; cwd?: string } | string) => {
      const meta = typeof args === "string" ? {} : (args || {});
      const target = assertDeletableSessionFile(typeof meta.file === "string" ? meta.file : "");
      return deleteSessionThreadByFile(target, meta);
    },
  );

  ipcMain.handle("trash:list", () => listTrash());

  ipcMain.handle("trash:restore", (_e, id: string) => {
    const entry = restoreFromTrash(typeof id === "string" ? id : "");
    invalidateRemoteProjects();
    send("pi:projects-changed", { sessionFile: entry.originalFile });
    return { ok: true };
  });

  ipcMain.handle("trash:purge", (_e, id: string) => {
    purgeFromTrash(typeof id === "string" ? id : "");
    return { ok: true };
  });

  ipcMain.handle("trash:empty", () => ({ ok: true, count: emptyTrash() }));

  ipcMain.handle("thread:close", (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (h) {
      // Abort + settle in the background so a running tool's result is persisted
      // before the process dies; the UI closes the tab immediately.
      void h.bridge.stopGraceful();
      bridges.delete(threadId);
      autopilot.onThreadClosed(threadId); // auto monitoring stops with the thread
    }
    return true;
  });

  // @ 小帮手直调（v3）："@<name> 问题" → 路由到声明该 helper 的已启用应用的桥服务，
  // 不走 pi / 不烧主模型 token；回复以合成 pi:event 序列显示在会话中（易失，产品决策见记忆池）。
  const runHelperPrompt = async (threadId: string, rawText: string, name: string, question: string, images: unknown[]): Promise<void> => {
    const app = listApps().find((a) => a.enabled && a.helpers?.some((x) => x.name === name));
    if (!app) return; // 防御：matchHelperPrompt 已校验过
    const cfg = getAppConfig(app.id) || {};
    const port = parseInt(String(cfg.bridgePort ?? "19527"), 10);

    send("pi:event", { threadId, event: { type: "agent_start" } });
    // user 气泡用原始文本（含 @ 前缀）——与用户实际输入一致；若渲染层已有乐观气泡会被就地提升。
    send("pi:event", {
      threadId,
      event: { type: "message_start", message: { role: "user", content: [{ type: "text", text: rawText }], timestamp: Date.now() } },
    });

    // 附件 → 桥的图片载荷（processAttachments 产出 {type:"image",data,mimeType}；兼容 dataUrl）。
    const helperImages = (images || [])
      .map((im) => {
        if (!im || typeof im !== "object") return null;
        const o = im as Record<string, unknown>;
        let b64 = "";
        if (typeof o.data === "string" && o.data) b64 = o.data;
        else if (typeof o.dataUrl === "string" && o.dataUrl.startsWith("data:")) b64 = o.dataUrl.slice(o.dataUrl.indexOf(",") + 1);
        return b64 ? { name: typeof o.name === "string" ? o.name : undefined, dataBase64: b64 } : null;
      })
      .filter((x): x is { name: string | undefined; dataBase64: string } => !!x)
      .slice(0, 5);

    const emitAssistant = (answerText: string, failed: boolean) => {
      send("pi:event", {
        threadId,
        event: { type: "message_start", message: { role: "assistant", provider: app.id, model: name, timestamp: Date.now() } },
      });
      if (answerText) {
        send("pi:event", { threadId, event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: answerText } } });
      }
      send("pi:event", {
        threadId,
        event: {
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: answerText }],
            stopReason: failed ? "error" : "stop",
            ...(failed && answerText ? { errorMessage: answerText } : {}),
            timestamp: Date.now(),
            provider: app.id,
            model: name,
          },
        },
      });
    };

    try {
      const res = await fetch(`http://127.0.0.1:${port}/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: question, ...(helperImages.length ? { images: helperImages } : {}) }),
        // 服务默认 300s（长生成实测会超 2 分钟）+ 余量
        signal: AbortSignal.timeout(360_000),
      });
      const out = (await res.json()) as { ok?: boolean; answer?: string; error?: string };
      if (!res.ok || !out.ok || !out.answer) throw new Error(out.error || `bridge HTTP ${res.status}`);
      emitAssistant(out.answer, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const zh = getConfig().language !== "en";
      emitAssistant(
        zh
          ? `【@${name} 不可用】${msg}\n（本条未发给主模型；请检查应用商店里该应用的运行状态，或去掉 @ 前缀重发。）`
          : `[@${name} unavailable] ${msg}`,
        true,
      );
    } finally {
      send("pi:event", { threadId, event: { type: "agent_settled" } });
    }
  };

  ipcMain.handle("thread:prompt", async (_e, args: { threadId: string; text: string; images?: unknown[]; attachments?: Attachment[] }) => {
    notePromptSource(args.threadId, { kind: "desktop" });
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open: " + args.threadId);
    const { text, images } = processAttachments(args.attachments, args.text || "");
    const merged = [...(args.images || []), ...images];

    // @ 小帮手直调（v3）：仅当已启用应用声明了该 helper 才拦截，否则落回 pi。
    const helperHit = matchHelperPrompt(text);
    if (helperHit) {
      await runHelperPrompt(args.threadId, text.trim(), helperHit.name, helperHit.question, merged);
      return { ok: true };
    }

    await h.bridge.prompt(text, merged.length ? merged : undefined);
    return { ok: true };
  });

  ipcMain.handle("thread:steer", async (_e, args: { threadId: string; text: string; images?: unknown[]; attachments?: Attachment[] }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open: " + args.threadId);
    const { text, images } = processAttachments(args.attachments, args.text || "");
    const merged = [...(args.images || []), ...images];
    await h.bridge.steer(text, merged.length ? merged : undefined);
    return { ok: true };
  });

  ipcMain.handle("thread:followUp", async (_e, args: { threadId: string; text: string; images?: unknown[]; attachments?: Attachment[] }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open: " + args.threadId);
    const { text, images } = processAttachments(args.attachments, args.text || "");
    const merged = [...(args.images || []), ...images];
    await h.bridge.followUp(text, merged.length ? merged : undefined);
    return { ok: true };
  });

  ipcMain.handle("thread:abort", async (_e, threadId: string) => {
    // 先杀子 agent：它们与本轮绑定，父回合被中止就该跟着死，否则成为孤儿。
    stopSubagentsForThread(threadId);
    const h = bridges.get(threadId);
    if (h) await h.bridge.abort();
    return true;
  });

  // Manual context compaction (pi /compact). Resolves with the compaction
  // result so the renderer can report token savings; progress itself arrives
  // as compaction_start/compaction_end agent events.
  ipcMain.handle("thread:compact", async (_e, args: { threadId: string; instructions?: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open: " + args.threadId);
    const instructions = typeof args.instructions === "string" ? args.instructions.trim() : "";
    return h.bridge.compact(instructions || undefined);
  });

  // P1-12: enable/disable auto mode for a thread. Exiting stops monitoring
  // entirely (non-auto threads keep the original behaviour).
  ipcMain.handle("thread:setAutoModel", async (_e, args: { threadId: string; enabled: boolean }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    const state: any = await h.bridge.getState();
    const model = (state.model as any) || { provider: "", id: "" };
    autopilot.setAuto(args.threadId, !!args.enabled, model);
    const threads = { ...(getConfig().autoModelThreads ?? {}) };
    if (args.enabled) threads[args.threadId] = true;
    else delete threads[args.threadId];
    updateConfig({ autoModelThreads: threads });
    let initial: { provider: string; id: string } | null = null;
    if (args.enabled && model.id) {
      const msgs: any = await h.bridge.getMessages();
      if ((msgs?.messages ?? []).length === 0) {
        try {
          initial = await autopilot.resolveInitial(args.threadId, model);
        } catch {
          /* probes are best effort */
        }
      }
    }
    return { ok: true, initial };
  });

  ipcMain.handle("thread:setModel", async (_e, args: { threadId: string; provider: string; modelId: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    // Manual selection exits auto mode for this thread (user-confirmed).
    autopilot.setAuto(args.threadId, false, { provider: args.provider, id: args.modelId });
    const threads = getConfig().autoModelThreads ?? {};
    if (threads[args.threadId]) {
      const next = { ...threads };
      delete next[args.threadId];
      updateConfig({ autoModelThreads: next });
    }
    // 切模型 + 思考等级复位（与手机端走同一个入口，见 applyModelSwitchWithThinking）。
    const switched = await applyModelSwitchWithThinking(
      configTargetFor(args.threadId),
      h,
      args.provider,
      args.modelId,
      "desktop",
    );
    return switched;
  });

  ipcMain.handle("thread:refreshModels", async (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (!h) return { models: [] };
    return h.bridge.refreshModels();
  });

  ipcMain.handle("thread:setThinking", async (_e, args: { threadId: string; level: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    // 与远程路径同一套校验（以前只有手机侧校，桌面直接把不支持的档位下发给 pi）。
    // 档位未知（旧 runtime / RPC 失败）时不拦，避免把正常操作误拒。
    const levels = await bridgeThinkingLevels(h.bridge);
    if (levels && !isThinkingLevelAllowed(args.level, levels)) {
      throw new Error(`That thinking level is not available for the current model (available: ${levels.join(", ")})`);
    }
    await h.bridge.setThinkingLevel(args.level);
    const state: any = await h.bridge.getState();
    const effective = state?.thinkingLevel ?? args.level;
    // 记下用户本意（任务模式预设也是走这个 handler 进来的）。
    writeThinkingIntent(threadThinkingKey(h.getId() || args.threadId), effective);
    publishThreadConfigChange(configTargetFor(args.threadId), { thinkingLevel: effective }, "desktop");
    return { thinkingLevel: effective };
  });

  ipcMain.handle("thread:getThinkingLevels", async (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (!h) {
      // 桥没开：从会话文件里的模型 + models.json 推档位，别再一律回 ["off"]。
      const hist = threadId.endsWith(".jsonl") ? await readThreadHistory(threadId).catch(() => null) : null;
      return { levels: configuredThinkingLevels(hist?.model?.provider, hist?.model?.id) ?? ["off"] };
    }
    return { levels: normalizeThinkingLevels(await bridgeThinkingLevels(h.bridge)) };
  });

  ipcMain.handle("thread:newSession", async (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (!h) throw new Error("Thread not open");
    const res: any = await h.bridge.newSession();
    if (res?.cancelled) return { cancelled: true };
    const state: any = await h.bridge.getState();
    const newId = state.sessionFile || threadId;
    h.setId(newId);
    return { cancelled: false, ...(await gatherThread(h.bridge, newId, h.permission)) };
  });

  ipcMain.handle("thread:getBranchMessages", async (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (!h) return { messages: [] };
    const entries = await h.bridge.getEntries();
    return { messages: activeBranchMessages(entries) };
  });

  const finishBranch = async (h: BridgeHandle, oldId: string, selectedText?: string) => {
    const state: any = await h.bridge.getState();
    const newId = state.sessionFile || oldId;
    h.setId(newId);
    const perms = getConfig().threadPermissions;
    if (state.sessionFile && perms[state.sessionFile] !== h.permission) {
      updateConfig({ threadPermissions: { ...perms, [state.sessionFile]: h.permission } });
    }
    return { ...(await gatherThread(h.bridge, newId, h.permission)), selectedText };
  };

  // Native RPC fork (position "before"): the entry must be a USER message; the
  // response carries its text so the renderer can prefill it in the editor.
  ipcMain.handle("thread:fork", async (_e, args: { threadId: string; entryId: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    const previousFile = (await h.bridge.getState() as any)?.sessionFile;
    const res: any = await h.bridge.fork(args.entryId);
    if (res?.cancelled) return { cancelled: true };
    const currentFile = (await h.bridge.getState() as any)?.sessionFile;
    if (!currentFile || currentFile === previousFile) throw new Error("Fork did not create a new session");
    const text = typeof res?.text === "string" && res.text ? res.text : undefined;
    return { cancelled: false, ...(await finishBranch(h, args.threadId, text)) };
  });

  // Native RPC clone: duplicates the current active branch at its leaf — no entry needed.
  ipcMain.handle("thread:clone", async (_e, args: { threadId: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    const previousFile = (await h.bridge.getState() as any)?.sessionFile;
    const res: any = await h.bridge.clone();
    if (res?.cancelled) return { cancelled: true };
    const currentFile = (await h.bridge.getState() as any)?.sessionFile;
    if (!currentFile || currentFile === previousFile) throw new Error("Clone did not create a new session");
    return { cancelled: false, ...(await finishBranch(h, args.threadId)) };
  });

  ipcMain.handle("thread:setName", async (_e, args: { threadId: string; name: string }) => {
    const h = bridges.get(args.threadId);
    if (!h) throw new Error("Thread not open");
    return h.bridge.setSessionName(args.name);
  });

  ipcMain.handle("thread:getStats", async (_e, threadId: string) => {
    const h = bridges.get(threadId);
    if (!h) return null;
    try {
      return await h.bridge.getSessionStats();
    } catch (e) {
      // pi 的 get_session_stats 遇到畸形 entry 会整体抛错（历史数据：smart-compact
      // 早期版本的压缩 entry usage 缺 cost → addUsageToTotals 读 undefined.total）。
      // 回退到最小 stats：contextUsage={tokens:null} 让 renderer 走 ~估算值路径，
      // 而不是整个弹窗显示「暂无上下文数据」。
      try {
        const state: any = await h.bridge.getState();
        const cw = Number(state?.model?.contextWindow) || 0;
        // eslint-disable-next-line no-console
        console.log(`[pi] getStats failed ("${e instanceof Error ? e.message : String(e)}") -> minimal fallback for ${threadId}`);
        return {
          sessionFile: state?.sessionFile ?? threadId,
          sessionId: state?.sessionId ?? null,
          userMessages: 0,
          assistantMessages: 0,
          toolCalls: 0,
          toolResults: 0,
          totalMessages: 0,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          contextUsage: cw > 0 ? { tokens: null, contextWindow: cw, percent: null } : undefined,
        };
      } catch {
        return null;
      }
    }
  });

  ipcMain.handle(
    "thread:extuiResponse",
    (_e, args: { threadId: string; id: string; payload: Record<string, unknown> }) => {
      const h = bridges.get(args.threadId);
      if (h) {
        h.bridge.respondExtUi(args.id, args.payload || {});
        if (h.pendingExtUi > 0) h.pendingExtUi--;
      }
      // Agent-initiated permission switch: on approval perform the live
      // switch NOW — before the extension's next tool call hits the gate.
      const pendingSwitch = pendingModeSwitch.get(args.id);
      pendingModeSwitch.delete(args.id);
      if (pendingSwitch) {
        const value = typeof args.payload?.value === "string" ? args.payload.value : "";
        const approved = MODE_SWITCH_APPROVE_LABELS.includes(value);
        const denied = MODE_SWITCH_DENY_LABELS.includes(value);
        if (approved && applyAgentModeSwitch(pendingSwitch.threadId, pendingSwitch.to)) {
          return { ok: true, modeSwitched: pendingSwitch.to };
        }
        // Denied / closed / thread gone → nothing to do; the extension's own
        // result text already tells the agent not to assume approval.
        if (denied || !approved) return { ok: true };
      }
      // “始终允许该工具” on an extension-tool approval card → persist trust so
      // future sessions/threads skip this dialog. The gate picks it up live via
      // its config.json mtime cache.
      const trustedTool = pendingTrustTool.get(args.id);
      pendingTrustTool.delete(args.id);
      let trustedAdded: string | undefined;
      if (trustedTool && ALWAYS_ALLOW_LABELS.includes(String(args.payload?.value ?? ""))) {
        const cur = getConfig();
        updateConfig({ trustedTools: [...new Set([...(cur.trustedTools || []), trustedTool])] });
        trustedAdded = trustedTool;
      }
      // 反向同步（2026-11-04）：桌面端点了「允许/取消」后，已配对的手机/PWA 得把
      // 那张审批卡收起来——否则手机上会永远挂着一张已经失效的卡（用户点了还会报
      // 「已失效」，体验上像卡死）。
      //
      // 与 `respondUi` 里那条 `pi:extuiResolved` 恰好是一对：那边是手机答→桌面收，
      // 这边是桌面答→手机收。两端都靠「别再展示这条 id」实现，不需要额外状态。
      //
      // ⚠️ 渲染层传的 `args.threadId` 是**本地桥 id**（会话文件路径或临时 id），
      // 不是手机侧 threadId：`remoteIdForSession` 只认 `.jsonl`。临时/新会话拿不到
      // → 再回退到 `remoteLocalToId`（sessionFile → remoteId 的正式映射表）。
      const resolvedRemoteId = resolveRemoteIdForLocal(args.threadId);
      if (resolvedRemoteId) {
        remoteUiRequests.delete(args.id);
        remoteEventHub.publish(resolvedRemoteId, {
          kind: "ui.resolved",
          data: { id: args.id, source: "desktop" },
        });
        appendDiagLog(`ui-resolved broadcast id=${args.id.slice(0, 16)} thread=${resolvedRemoteId.slice(0, 12)}`);
      } else {
        // 取证：广播漏发时能分清是「本地 id 没映射到远端」还是「手机端没处理」。
        appendDiagLog(`ui-resolved skipped (no remote thread for local id) id=${args.id.slice(0, 16)}`);
      }
      return { ok: true, ...(trustedAdded ? { trustedAdded } : {}) };
    },
  );

  // ---- plugins (pi packages + standalone skills) -------------------------
  ipcMain.handle("plugins:getPackages", () => listPackages());
  ipcMain.handle("plugins:setPackageEnabled", (_e, args: { source: string; enabled: boolean }) => {
    setPackageEnabled(args.source, args.enabled);
    dropWarmBridge();
    ensureWarmBridge();
    return { ok: true };
  });
  ipcMain.handle("plugins:installPackage", async (_e, source: string) => {
    let res;
    try {
      res = await runPiCli(["install", source], { transferLabel: "安装扩展包 " + nameOf(source) });
    } catch (e) {
      if (e instanceof TransferCancelledError) return { ok: false, cancelled: true, output: "已取消" };
      throw e;
    }
    const installOutput = (res.stdout + res.stderr).trim();
    if (res.code !== 0) {
      // Never add a failed/partial install to settings: Pi loads configured
      // packages before RPC starts, so one bad entry can brick every thread.
      return {
        ok: false,
        missing: classifyMissingTool(installOutput),
        output: installOutput || `pi install exited with code ${res.code}`,
      };
    }
    const probe = await probePiStartup();
    if (!probe.ok) {
      // Keep the package installed but disable autoload. This is reversible in
      // Settings and immediately restores thread startup.
      setPackageEnabled(source, false);
      dropWarmBridge();
      ensureWarmBridge();
      return {
        ok: false,
        output: [installOutput, "Installed, but Pi could not load the extension. It was disabled automatically.", probe.output]
          .filter(Boolean)
          .join("\n"),
      };
    }
    dropWarmBridge();
    ensureWarmBridge();
    return { ok: true, output: installOutput };
  });
  ipcMain.handle("plugins:removePackage", async (_e, source: string) => {
    let res;
    try {
      res = await runPiCli(["remove", source], { transferLabel: "移除扩展包 " + nameOf(source) });
    } catch (e) {
      if (e instanceof TransferCancelledError) return { ok: false, cancelled: true, output: "已取消" };
      throw e;
    }
    removePackageEntry(source); // ensure it is gone from settings regardless of CLI result
    dropWarmBridge();
    ensureWarmBridge();
    return { ok: true, missing: classifyMissingTool(res.stdout + res.stderr), output: (res.stdout + res.stderr).trim() };
  });
  ipcMain.handle("plugins:getSkills", () => listManagedSkills());
  ipcMain.handle("plugins:getSkillContent", (_e, path: string) => getSkillContent(path));
  ipcMain.handle("plugins:getPackageInfo", (_e, source) => getPackageInfo(typeof source === "string" ? source : ""));
  // Extension package market: search the public npm registry (no auth needed).
  ipcMain.handle("plugins:npmSearch", (_e, query: string) => searchNpmPackages(typeof query === "string" ? query : ""));
  ipcMain.handle("plugins:npmReadme", (_e, name: string) => getNpmReadme(typeof name === "string" ? name : ""));
  // mcpmarket.cn directory search + detail.
  ipcMain.handle("plugins:mcpMarketSearch", (_e, args: { query?: string; page?: number }) =>
    searchMcpMarket(typeof args?.query === "string" ? args.query : "", Number.isFinite(Number(args?.page)) ? Number(args.page) : 1)
  );
  ipcMain.handle("plugins:mcpMarketDetail", (_e, id: string) => getMcpMarketDetail(typeof id === "string" ? id : ""));

  // MCP servers live in <agentDir>/mcp.json — pi ≥ 0.99 的内建 MCP（启用标记是 `enabled`）。
  ipcMain.handle("plugins:getMcpServers", () => {
    // 旧版 MPI 写的 disabled:true 内建实现不认，首次列出时顺手归一化（幂等）。
    normalizeMcpDisabledFlags();
    return listMcpServers();
  });
  ipcMain.handle("plugins:setMcpServerEnabled", (_e, args: { name: string; enabled: boolean }) => {
    setMcpServerEnabled(typeof args?.name === "string" ? args.name : "", args?.enabled !== false);
    return { ok: true };
  });
  ipcMain.handle("plugins:removeMcpServer", (_e, name: string) => {
    removeMcpServer(typeof name === "string" ? name : "");
    return { ok: true };
  });
  ipcMain.handle("plugins:setSkillEnabled", (_e, args: { path: string; enabled: boolean }) => {
    setSkillEnabled(args.path, args.enabled);
    // A skill is loaded during pi startup. Recreate the warm spare so newly
    // opened tasks immediately observe enable/disable changes.
    dropWarmBridge();
    ensureWarmBridge();
    return { ok: true };
  });
  // Update installed extension packages. With no source, updates all of them
  // (`pi update --extensions`); with a source, updates just that package. pi
  // checks installed vs latest internally and only touches outdated packages.
  ipcMain.handle("plugins:updatePackages", async (_e, source?: string) => {
    const args = source ? ["update", source] : ["update", "--extensions"];
    let res;
    try {
      res = await runPiCli(args, { transferLabel: source ? "更新扩展包 " + nameOf(source) : "更新全部扩展包" });
    } catch (e) {
      if (e instanceof TransferCancelledError) return { ok: false, cancelled: true, output: "已取消" };
      throw e;
    }
    if (res.code === 0) {
      dropWarmBridge();
      ensureWarmBridge();
    }
    return { ok: res.code === 0, code: res.code, missing: classifyMissingTool(res.stdout + res.stderr), output: (res.stdout + res.stderr).trim() };
  });
  ipcMain.handle("skillsHub:leaderboard", () => getSkillsHubLeaderboard());
  ipcMain.handle("skillsHub:search", (_e, query: string) => searchSkillsHub(typeof query === "string" ? query : ""));
  ipcMain.handle("skillsHub:detail", (_e, skill: Parameters<typeof getSkillDetails>[0]) => getSkillDetails(skill));
  ipcMain.handle("skillsHub:install", async (_e, args: { source: string; skillId: string }) => {
    const result = await installSkillFromHub(args.source, args.skillId);
    if (result.ok) {
      // The official CLI writes to ~/.pi/agent/skills. Recreate the warm
      // bridge so a newly opened task can discover the skill immediately.
      dropWarmBridge();
      ensureWarmBridge();
    }
    return result;
  });

  // ---- automation (scheduled tasks) --------------------------------------
  ipcMain.handle("automation:getTasks", () => reloadConfig().automationTasks);
  // 面板首屏用的快照：带「下次运行时间」与「正在运行的任务」。两者都是实时
  // 计算/内存值，不写盘（写盘会让每次 tick 都重写整份 config.json）。
  ipcMain.handle("automation:getTasksSnapshot", () => {
    const now = new Date();
    const runningIds = new Set(runningTaskIds());
    const latest = latestRunsByTask();
    return reloadConfig().automationTasks.map((task) => ({
      ...task,
      nextRunAt: nextRunAtOf(task, now),
      isRunning: runningIds.has(task.id),
      // 摘要只用最新一条；完整历史走 automation:getRuns。
      lastRun: latest[task.id] ?? null,
    }));
  });
  // 完整运行历史（最新在前）+ 全局未查看失败数（侧栏红点）。
  ipcMain.handle("automation:getRuns", (_e, taskId: string, limit?: number) => ({
    runs: listRuns(typeof taskId === "string" ? taskId : "", typeof limit === "number" ? limit : undefined),
    unreviewed: unreviewedFailureCount(),
  }));
  ipcMain.handle("automation:markReviewed", (_e, ids?: string[]) => ({
    changed: markRunsReviewed(Array.isArray(ids) ? ids : undefined),
    unreviewed: unreviewedFailureCount(),
  }));
  // 只读计数（侧栏红点与面板顶部提示用）。
  ipcMain.handle("automation:unreviewed", () => unreviewedFailureCount());
  ipcMain.handle("automation:saveTask", (_e, task: AutomationTask) => {
    const tasks = reloadConfig().automationTasks;
    const idx = tasks.findIndex((t) => t.id === task.id);
    const next = idx >= 0 ? tasks.map((t) => (t.id === task.id ? { ...t, ...task } : t)) : [...tasks, task];
    updateConfig({ automationTasks: next });
    // 新建/改动后重排：刚把时刻改成「1 分钟后」的任务要立刻排上，不能等
    // 上一次链式定时器到期（最长 20 秒）才被看到。
    rescheduleScheduler();
    return { ok: true };
  });
  ipcMain.handle("automation:deleteTask", (_e, id: string) => {
    removeAutomationTask(typeof id === "string" ? id : "");
    rescheduleScheduler();
    return { ok: true };
  });
  // 立即运行：不 await 整个执行过程。原来的写法会让 IPC 挂到任务结束（最长 30
  // 分钟）才回渲染层，期间面板无法刷新、按钮也看不出状态；进度改走
  // pi:automation 的 start/done 事件与 runningTaskIds 快照。
  ipcMain.handle("automation:runNow", (_e, id: string) => {
    void runTaskNow(id).catch((e) => {
      // eslint-disable-next-line no-console
      console.error(`[automation] runNow failed: ${e?.message || e}`);
    });
    return { ok: true };
  });

  // ---- messaging channels ----------------------------------------------------
  ipcMain.handle("messaging:getState", () => getMessagingState());
  ipcMain.handle("messaging:setConfig", (_e, patch?: Partial<FeishuChannelConfig>) => messagingSetConfig(patch || {}));

  // One-click app creation via QR scan (registerApp). Credentials are saved
  // in the main process on success; only client_id + user info cross IPC.
  ipcMain.handle("messaging:startAppRegistration", () => {
    startAppRegistration((event) => {
      send("pi:messagingRegistration", event);
      if (event.phase === "success") {
        // Re-apply the just-saved credentials: restarts the channel when it
        // is enabled + bound, and refreshes the renderer's state.
        try {
          send("pi:messaging", messagingSetConfig({}));
        } catch (err) {
          console.error("[messaging] post-registration apply failed:", err);
        }
      }
    });
  });
  ipcMain.handle("messaging:cancelAppRegistration", () => cancelAppRegistration());

  // ---- WeChat (iLink bot) channel --------------------------------------------
  ipcMain.handle("wechat:getState", () => getWeChatState());
  ipcMain.handle("wechat:setConfig", (_e, patch?: Partial<WeChatChannelConfig>) => wechatSetConfig(patch || {}));

  // QR onboarding: credentials are saved in the main process on success; only
  // bot id + user info cross IPC (the token never reaches the renderer).
  ipcMain.handle("wechat:startQrLogin", () => {
    startWeChatQrLogin((event) => {
      send("pi:wechatRegistration", event);
      if (event.phase === "success") {
        // Re-apply the just-saved credentials: restarts the channel when it is
        // enabled + bound, and refreshes the renderer's state.
        try {
          send("pi:messagingWechat", wechatSetConfig({}));
        } catch (err) {
          console.error("[wechat] post-login apply failed:", err);
        }
      }
    });
  });
  ipcMain.handle("wechat:cancelQrLogin", () => cancelWeChatQrLogin());
  ipcMain.handle("wechat:submitVerifyCode", (_e, code?: string) => submitWeChatVerifyCode(code || ""));

  // Enable the official Feishu MCP server with the channel's credentials.
  ipcMain.handle("messaging:enableFeishuMcp", () => {
    const cfg = sanitizeFeishuConfig(getConfig().feishuChannel);
    if (!cfg.appId || !cfg.appSecret) return { ok: false, error: "not_configured" };
    try {
      const res = upsertFeishuMcp(cfg.appId, cfg.appSecret);
      return { ok: true as const, ...res };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ---- update pi core -----------------------------------------------------
  ipcMain.handle("app:checkAppUpdate", () => checkForAppUpdate());
  ipcMain.handle("app:downloadAppUpdate", async () => downloadAppUpdate((p) => send("pi:appUpdate", p)));
  ipcMain.handle("app:installAppUpdate", () => installAppUpdate());
  // 跳过此版本：后台通知与卡片提示不再提它（手动检查仍会显示，不隐藏事实）。
  ipcMain.handle("app:skipAppUpdateVersion", (_e, version: unknown) => {
    if (typeof version === "string" && version.trim()) skipAppUpdateVersion(version);
    return { ok: true };
  });
  ipcMain.handle("app:clearAppUpdateSkip", () => {
    clearAppUpdateSkip();
    return { ok: true };
  });
  // Pass the configured piCliPath so the comparison follows the same runtime
  // resolution as app:updatePi (dev mode / custom installs are not managed).
  ipcMain.handle("app:checkCoreUpdate", () => checkForCoreUpdate(getConfig().piCliPath));
  // Changelog opens in its own native window (not an in-app modal): nested
  // modals get trapped by ancestor containing blocks (.set-card:hover
  // transform / .settings-backdrop backdrop-filter) and can't be dismissed.
  ipcMain.handle("app:openChangelogWindow", () => {
    openChangelogWindow();
    return { ok: true };
  });

  ipcMain.handle("app:updatePi", async () => {
    // Resolve first so the source is known for sure (the old guard consulted
    // a cache that was empty when no thread had been opened yet — a race).
    let managed = false;
    let kind = runtimeKind();
    try {
      await resolvePiRuntime(getConfig().piCliPath);
      managed = isAppManagedRuntime();
      kind = runtimeKind();
    } catch {
      managed = false; // fall through to the CLI path, which surfaces the same error
    }

    if (managed) {
      // App-managed runtime (bundled or a previous in-app update): pi's own
      // `update` refuses these installs, so run our updater instead. It
      // installs the new tree under userData/runtime/versions/<version> and
      // switches current.json; new threads pick it up without replacing files
      // held by the currently running app.
      const result = await installCoreUpdate((p) => send("pi:coreUpdate", p));
      if (result.updated) {
        dropWarmBridge(); // standby runs the old version; respawn from the new tree
        ensureWarmBridge();
      }
      return {
        ok: result.ok,
        managed: true,
        kind,
        updated: result.updated,
        from: result.from ?? null,
        to: result.to ?? null,
        output: result.message,
        // 上游比内置新（或没有内置归档）：应用内装不了，UI 用提示而不是报错。
        ...(result.blocked ? { blocked: true } : {}),
        // Cancelled download surfaces as a neutral toast, not an error.
        ...(!result.ok && /已取消/.test(result.message) ? { cancelled: true } : {}),
      };
    }

    // System-installed pi (npm/pnpm global): it can self-update.
    let res;
    try {
      res = await runPiCli(["update"], { transferLabel: "更新 Pi CLI（系统安装）" });
    } catch (e) {
      if (e instanceof TransferCancelledError) return { ok: false, managed: false, cancelled: true, output: "已取消" };
      throw e;
    }
    resetPiRuntime(); // pick up the new version on next thread open
    return { ok: res.code === 0, managed: false, kind, code: res.code, output: (res.stdout + res.stderr).trim() };
  });

  ipcMain.handle("app:relaunch", () => {
    // dev 下不能 app.relaunch()：electron-vite 是父进程，它把 ELECTRON_RENDERER_URL
    // 注入给**自己拉起的子进程**。relaunch 出来的新实例拿不到这个变量，于是退化成
    // mainWindow.loadFile(out/renderer/index.html)——dev 下那个目录是旧构建或不存在，
    // 表现就是**窗口全黑**（2026-11-20 实测：主进程/renderer/vite 全部健康，日志无可疑行）。
    // 正式包没有这层父进程，relaunch 是正常做法，所以只在 dev 拦下。
    if (!app.isPackaged) {
      appendDiagLog("app:relaunch refused reason=dev-build");
      return { ok: false, reason: "dev-build" };
    }
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  // ---- dev release (one-click publish, dev mode only) --------------------
  // Pipeline lives in dev-release.ts; long-running child output is streamed
  // to the renderer as "pi:devReleaseLog" lines. The GitHub token never
  // crosses into the renderer — status only reports hasToken.
  ipcMain.handle("app:isDev", () => !app.isPackaged);
  // Repository root (only meaningful in a dev build): where the user-manual
  // skill, changelog.md and resources/user-manual*.md live. The renderer uses
  // it to open the manual-sync session with cwd = repo so the project-level
  // .pi/skills/user-manual skill is discovered.
  ipcMain.handle("app:getDevRepoRoot", () => (app.isPackaged ? null : app.getAppPath()));
  ipcMain.handle("app:devReleaseStatus", () => getDevReleaseStatus());
  // Stream each pipeline line to the main window AND the standalone log
  // window when it is open (the panel's inline box only shows a tail).
  ipcMain.handle("app:devReleaseStart", async () =>
    startDevRelease((line) => {
      send("pi:devReleaseLog", line);
      const lw = getDevReleaseLogWindow();
      if (lw && !lw.isDestroyed()) lw.webContents.send("pi:devReleaseLog", line);
    }),
  );
  ipcMain.handle("app:devReleaseCancel", () => cancelDevRelease());
  ipcMain.handle("app:openDevReleaseLogWindow", () => {
    openDevReleaseLogWindow();
    return { ok: true };
  });
  // Buffered history for the standalone log window (pulled on mount; live
  // lines keep streaming via pi:devReleaseLog afterwards).
  ipcMain.handle("app:getDevReleaseLog", () => getDevReleaseLogBuffer());
  // Data for the release-review conversation (dev panel「发起发版评审」).
  ipcMain.handle("app:getReleaseReview", () => getReleaseReview());

  // ---- feature test panel (dev only) -------------------------------------
  // Registry lives in tests/registry/*.json; the runner spawns L1/L2 commands
  // and streams child output as "pi:testLog" lines. Non-dev refuses outright.
  const requireDev = <T>(fn: () => T): T => {
    if (app.isPackaged) throw new Error("自动化测试面板仅在开发模式可用");
    return fn();
  };
  ipcMain.handle("tests:list", () => requireDev(() => listTests()));
  ipcMain.handle("tests:runLogic", (_e, args: { caseId: string; logicTest: string }) =>
    requireDev(() => runLogicTest(args.logicTest, (line) => send("pi:testLog", { caseId: args.caseId, line }))),
  );
  ipcMain.handle("tests:runScenario", (_e, args: { caseId: string; harnessCaseId: string }) =>
    requireDev(() => runScenarioCase(args.harnessCaseId, (line) => send("pi:testLog", { caseId: args.caseId, line }))),
  );
  ipcMain.handle("tests:readResult", (_e, args: { harnessCaseId: string }) => requireDev(() => readScenarioResult(args.harnessCaseId)));
  ipcMain.handle("tests:history", () => requireDev(() => readScenarioHistory()));

  // ---- edit menu (clipboard on the focused field) ------------------------
  ipcMain.handle("app:editAction", (_e, action: "copy" | "cut" | "paste" | "delete" | "selectAll") => {
    const wc = getWin()?.webContents;
    if (!wc) return { ok: false };
    if (action === "copy") wc.copy();
    else if (action === "cut") wc.cut();
    else if (action === "paste") wc.paste();
    else if (action === "delete") wc.delete();
    else if (action === "selectAll") wc.selectAll();
    return { ok: true };
  });

  // ---- window chrome (frameless) -----------------------------------------
  ipcMain.handle("window:setZoom", (_e, percent: unknown) => {
    const p =
      typeof percent === "number" && Number.isFinite(percent)
        ? Math.min(150, Math.max(50, Math.round(percent)))
        : 100;
    getWin()?.webContents.setZoomLevel(Math.log2(p / 100));
    return updateConfig({ zoomPercent: p });
  });
  ipcMain.handle("window:minimize", () => getWin()?.minimize());
  ipcMain.handle("window:maximize", () => {
    const w = getWin();
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  ipcMain.handle("window:close", () => {
    const w = getWin();
    if (!w || w.isDestroyed()) return false;
    // The custom title-bar close button is a hide-to-tray action. The native
    // BrowserWindow close listener below still covers Alt+F4 and other native
    // close paths.
    w.hide();
    return true;
  });

  // ---- background scheduler ----------------------------------------------
  startScheduler((p) => send("pi:automation", p));

  // ---- warm spare ----------------------------------------------------------
  // Boot one standby pi process so the first thread open is fast too.
  ensureWarmBridge();
}
