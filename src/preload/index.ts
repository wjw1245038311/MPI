import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type {
  AppStoreEntry,
  AppVoiceTestResult,
  BackgroundTaskInfo,
  SubagentInfo,
  ComposerDraft,
  CredentialInput,
  CredentialKind,
  CredentialPatch,
  CredentialResult,
  CredentialSummary,
  LogicRunResult,
  McpMarketDetail,
  McpMarketPage,
  McpServerInfo,
  ObservedToolInfo,
  PromptAttachment,
  NpmPackage,
  PermissionLevel,
  RegistryScan,
  ScenarioHistoryEntry,
  ScenarioRunResult,
  SkillHubSkill,
  TestRunLogLine,
  TransferInfo,
  TodoItem,
  TrashEntry,
} from "../renderer/src/lib/types";

/**
 * The renderer talks to the main process exclusively through this surface.
 * Keep it narrow and typed; the matching declaration lives in index.d.ts.
 */

type Unsub = () => void;
function on(channel: string, cb: (payload: any) => void): Unsub {
  const listener = (_e: IpcRendererEvent, payload: any) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}

const api = {
  /**
   * 启动配置（同步取一次）。
   *
   * 以前 store 的 `config` 初始值是 null，首帧用 `config?.language || "en"` —— 启动时
   * 会先闪一下英文界面，等异步 getConfig 回来才切回中文（发布版实测约 2s）。
   * 主进程在 registerIpc 时已注册同步通道，preload 在这里就能拿到真实配置，
   * 首帧直接是正确语言/主题；失败则退回 null（行为同旧版）。
   */
  bootConfig: ((): unknown => {
    try {
      return ipcRenderer.sendSync("app:bootConfig") ?? null;
    } catch {
      return null;
    }
  })(),
    /** 账号与配置同步（桌面端）：与手机端同一套 /acct/* 协议。 */
    account: {
      status: (): Promise<{ loggedIn: boolean; identifier: string | null; lastSyncAt: number | null; revision: number; base: string | null }> =>
        ipcRenderer.invoke("account:status"),
      signIn: (args: { identifier: string; password?: string; code?: string; syncPassword?: string; register?: boolean }): Promise<{
        loggedIn: boolean;
        identifier: string | null;
        lastSyncAt: number | null;
        revision: number;
        restored?: boolean;
      }> => ipcRenderer.invoke("account:signIn", args),
      sendCode: (identifier: string): Promise<string | null> => ipcRenderer.invoke("account:sendCode", { identifier }),
      sync: (): Promise<{ loggedIn: boolean; lastSyncAt: number | null; revision: number; restored?: boolean }> =>
        ipcRenderer.invoke("account:sync"),
      signOut: (): Promise<{ loggedIn: boolean }> => ipcRenderer.invoke("account:signOut"),
    },
  app: {
    getVersion: () => ipcRenderer.invoke("app:getVersion"),
    getConfig: () => ipcRenderer.invoke("app:getConfig"),
    setConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke("app:setConfig", patch),
    getAutoLaunch: () => ipcRenderer.invoke("app:getAutoLaunch"),
    setAutoLaunch: (enabled: boolean) => ipcRenderer.invoke("app:setAutoLaunch", enabled),
    resolveRuntime: () => ipcRenderer.invoke("app:resolveRuntime"),
    getProjects: () => ipcRenderer.invoke("app:getProjects"),
    searchThreads: (query: string, includeArchived?: boolean) => ipcRenderer.invoke("app:searchThreads", query, includeArchived),
    getTotalUsage: () => ipcRenderer.invoke("app:getTotalUsage"),
    openProject: (absPath: string) => ipcRenderer.invoke("app:openProject", absPath),
    remapProjectPath: (oldCwd: string, newCwd: string) =>
      ipcRenderer.invoke("app:remapProjectPath", oldCwd, newCwd),
    openFolderInExplorer: (absPath: string) => ipcRenderer.invoke("app:openFolderInExplorer", absPath),
    /** 单会话导出为 Markdown（主进程弹保存框；取消返回 null）。 */
    exportThread: (args: { file: string; title?: string; cwd?: string }) =>
      ipcRenderer.invoke("app:exportThread", args),
    /** 批量导出：一个 zip 收下多个会话（附件合并去重）。 */
    exportThreads: (args: { items: { file: string; title?: string; cwd?: string }[] }) =>
      ipcRenderer.invoke("app:exportThreads", args),
    revealFileInExplorer: (absPath: string) => ipcRenderer.invoke("app:revealFileInExplorer", absPath),
    openPreviewWindow: (absPath: string, opts?: { atCursor?: boolean }) =>
      ipcRenderer.invoke("app:openPreviewWindow", absPath, opts),
    getUserManualPath: () => ipcRenderer.invoke("app:getUserManualPath"),
    getMemoryManualPath: () => ipcRenderer.invoke("app:getMemoryManualPath"),
    closePreviewWindow: (absPath: string) => ipcRenderer.invoke("app:closePreviewWindow", absPath),
    previewWindowMoveStart: (absPath: string) => ipcRenderer.invoke("app:previewWindowMoveStart", absPath),
    previewWindowMoveEnd: (absPath: string) => ipcRenderer.invoke("app:previewWindowMoveEnd", absPath),
    onPreviewDockCandidate: (cb: (p: { path: string; x: number; y: number }) => void) =>
      on("preview:dock-candidate", cb),
    prewarm: (cwd: string) => ipcRenderer.invoke("app:prewarm", cwd),
    setProjectPinned: (args: { cwd: string; pinned: boolean }) => ipcRenderer.invoke("app:setProjectPinned", args),
    setThreadPinned: (args: { file: string; pinned: boolean }) => ipcRenderer.invoke("app:setThreadPinned", args),
    reorderPinned: (args: { kind: "project" | "thread"; id: string; target: number }) =>
      ipcRenderer.invoke("app:reorderPinned", args),
    showOpenDialog: (
      kind: "folder" | "file" | "files",
      opts?: { filters?: { name: string; extensions: string[] }[] },
    ) => ipcRenderer.invoke("app:showOpenDialog", kind, opts),
    getFileTree: (cwd: string, rel?: string) => ipcRenderer.invoke("app:getFileTree", cwd, rel),
    getFeedback: () => ipcRenderer.invoke("app:getFeedback"),
    setFeedback: (args: { entryId: string; rating: 1 | -1; note?: string | null }) =>
      ipcRenderer.invoke("app:setFeedback", args),
    deleteFeedback: (entryId: string) => ipcRenderer.invoke("app:deleteFeedback", entryId),
    fileExists: (absPath: string) => ipcRenderer.invoke("app:fileExists", absPath),
    /** 批量探测对话里的路径（返回 `{ path: "file" | "dir" }`，查不到的键不出现）。
     *  渲染层当前未使用（正文裸路径已不再扫成链接），保留作预留入口。 */
    statPaths: (paths: string[]) => ipcRenderer.invoke("app:statPaths", paths) as Promise<Record<string, "file" | "dir">>,
    readImageForMd: (absPath: string) => ipcRenderer.invoke("app:readImageForMd", absPath),
    getPathForFile: (file: File) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return "";
      }
    },
    stageClipboardFile: (args: { name?: string; mimeType?: string; data: string }) =>
      ipcRenderer.invoke("app:stageClipboardFile", args),
    readPreview: (absPath: string, projectRoot?: string) => ipcRenderer.invoke("app:readPreview", absPath, projectRoot),
    savePreviewHtml: (args: { absPath: string; projectRoot?: string; html: string }) =>
      ipcRenderer.invoke("app:savePreviewHtml", args),
    /** 对话内 HTML 面板：取一个沙箱 URL（每次挂载现取，超上限时旧的会被淘汰）。 */
    createWidgetUrl: () => ipcRenderer.invoke("app:createWidgetUrl") as Promise<{ url: string }>,
    /** 把面板 HTML 写入快照目录，返回绝对路径；失败时 ok=false（如内容过大）。 */
    saveWidgetSnapshot: (args: { html: string; title?: string }) =>
      ipcRenderer.invoke("app:saveWidgetSnapshot", args) as Promise<{ ok: boolean; path?: string }>,
    /** 打开外部网址（只放行 http/https，主进程侧二次校验）。面板在用。 */
    openExternalUrl: (url: string) => ipcRenderer.invoke("app:openExternalUrl", url) as Promise<{ ok: boolean; error?: string }>,
    /** 面板里的图片加载失败时，让主进程读本地文件转 dataURL（限项目根内）。 */
    widgetLocalImage: (args: { src: string; projectRoot?: string; cwd?: string }) =>
      ipcRenderer.invoke("app:widgetLocalImage", args) as Promise<{ ok: boolean; dataUrl?: string }>,
    /** 面板另存为 .html。 */
    saveWidgetFile: (args: { html: string; title?: string }) =>
      ipcRenderer.invoke("app:saveWidgetFile", args) as Promise<{ ok: boolean; path?: string }>,
    /** 面板导出的 PNG 另存为文件。 */
    saveWidgetImageFile: (args: { dataUrl: string; title?: string }) =>
      ipcRenderer.invoke("app:saveWidgetImageFile", args) as Promise<{ ok: boolean; path?: string }>,
    showFileContextMenu: (absPath: string, ctx?: { cwd?: string; rel?: string; copyPath?: boolean }) =>
      ipcRenderer.invoke("app:showFileContextMenu", absPath, ctx),
    /** 对话里附件卡片的右键菜单（资源管理器 / 默认应用 / 复制路径）。 */
    showAttachmentContextMenu: (args: { path?: string; name?: string; label?: string }) =>
      ipcRenderer.invoke("app:showAttachmentContextMenu", args),
    // Right-click on empty space in the file tree → native menu with 刷新文件列表.
    showTreeMenu: (cwd: string) => ipcRenderer.invoke("app:showTreeMenu", cwd),
    updatePi: () => ipcRenderer.invoke("app:updatePi"),
    checkAppUpdate: () => ipcRenderer.invoke("app:checkAppUpdate"),
    downloadAppUpdate: () => ipcRenderer.invoke("app:downloadAppUpdate"),
    installAppUpdate: () => ipcRenderer.invoke("app:installAppUpdate"),
    /** 「跳过此版本」：只影响后台提醒与卡片提示，不阻止手动更新。 */
    skipAppUpdateVersion: (version: string) => ipcRenderer.invoke("app:skipAppUpdateVersion", version),
    clearAppUpdateSkip: () => ipcRenderer.invoke("app:clearAppUpdateSkip"),
    checkCoreUpdate: () => ipcRenderer.invoke("app:checkCoreUpdate"),
    /** Open (or focus) the standalone changelog window. */
    openChangelogWindow: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("app:openChangelogWindow"),
    relaunch: () => ipcRenderer.invoke("app:relaunch"),
    isDev: (): Promise<boolean> => ipcRenderer.invoke("app:isDev"),
    getDevRepoRoot: (): Promise<string | null> => ipcRenderer.invoke("app:getDevRepoRoot"),
    devReleaseStatus: (): Promise<{
      isDev: boolean;
      running: boolean;
      currentVersion: string | null;
      nextVersion: string | null;
      dirtyFiles: string[];
      hasToken: boolean;
    }> => ipcRenderer.invoke("app:devReleaseStatus"),
    devReleaseStart: (): Promise<{ ok: boolean; version?: string; error?: string; cancelled?: boolean }> =>
      ipcRenderer.invoke("app:devReleaseStart"),
    devReleaseCancel: () => ipcRenderer.invoke("app:devReleaseCancel") as Promise<{ ok: boolean; error?: string }>,
    /** Open (or focus) the standalone pipeline-log window. */
    openDevReleaseLogWindow: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("app:openDevReleaseLogWindow"),
    /** Buffered pipeline history for the standalone log window (oldest first). */
    getDevReleaseLog: (): Promise<string[]> => ipcRenderer.invoke("app:getDevReleaseLog"),
    /** Release-review data: next version + working-tree Unreleased content + workspace state. */
    getReleaseReview: () =>
      ipcRenderer.invoke("app:getReleaseReview") as Promise<{
        ok: boolean;
        error?: string;
        cwd?: string;
        currentVersion?: string;
        nextVersion?: string;
        unreleasedMarkdown?: string;
        hasEntries?: boolean;
        dirtyFiles?: string[];
        hasToken?: boolean;
      }>,
    editAction: (action: "copy" | "cut" | "paste" | "delete" | "selectAll") => ipcRenderer.invoke("app:editAction", action),
  },
  /** 凭据库（P1a）。值只存放在主进程；列表永不含值，reveal 仅用于「显示/复制」。 */
  credentials: {
    list: (): Promise<CredentialResult<CredentialSummary[]>> => ipcRenderer.invoke("credentials:list"),
    create: (input: CredentialInput): Promise<CredentialResult<CredentialSummary>> =>
      ipcRenderer.invoke("credentials:create", input),
    update: (id: string, patch: CredentialPatch): Promise<CredentialResult<CredentialSummary>> =>
      ipcRenderer.invoke("credentials:update", id, patch),
    remove: (id: string): Promise<CredentialResult<boolean>> => ipcRenderer.invoke("credentials:delete", id),
    reveal: (id: string): Promise<CredentialResult<{ name: string; kind: CredentialKind; value: string }>> =>
      ipcRenderer.invoke("credentials:reveal", id),
    paths: (): Promise<CredentialResult<{ vault: string; audit: string }>> =>
      ipcRenderer.invoke("credentials:paths"),
  },
  memory: {
    /** 记忆池面板快照：条目 + 提案 + 统计（过滤在 renderer 侧本地做）。 */
    snapshot: (query?: unknown): Promise<any> => ipcRenderer.invoke("memory:snapshot", query),
    /** 单条全文（列表里只给摘要）。 */
    entryFull: (id: string): Promise<any> => ipcRenderer.invoke("memory:entryFull", id),
    /** 归档一条（归档≠删除，可在归档目录找回）。 */
    archive: (id: string): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("memory:archive", id),
    /** 批准/拒绝一份提案（与命令行同一条执行路径）。 */
    decide: (id: string, decision: "approve" | "reject"): Promise<{ ok: boolean; detail: string }> =>
      ipcRenderer.invoke("memory:decide", id, decision),
    /** 批量归档（逐条独立，返回成功数与失败原因）。 */
    archiveMany: (ids: string[]): Promise<{ ok: number; failed: { id: string; reason: string }[] }> =>
      ipcRenderer.invoke("memory:archiveMany", ids),
    /** 批量批准/拒绝提案（逐条独立）。 */
    decideMany: (ids: string[], decision: "approve" | "reject"): Promise<{ ok: number; failed: { id: string; reason: string }[] }> =>
      ipcRenderer.invoke("memory:decideMany", ids, decision),
    /** 跑一次分诊（单飞；结果进 ops.jsonl）。 */
    dream: (dry?: boolean): Promise<{ detail: string }> => ipcRenderer.invoke("memory:dream", dry === true),
    /** 在文件管理器里打开归档目录。 */
    openArchive: (): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("memory:openArchive"),

    // ---- 项目记忆（L2）------
    /** 项目记忆快照：按项目聚合的规则 + 统计（不触发挖簇）。 */
    projectSnapshot: (): Promise<any> => ipcRenderer.invoke("memory:projectSnapshot"),
    /** 挖簇（要跑 embedding，12~20s）：把流水挖成规则草稿并落盘。 */
    projectDigest: (): Promise<{ ok: boolean; detail: string; rules?: number }> => ipcRenderer.invoke("memory:projectDigest"),
    /** 改标题/正文/状态（批准、停用都走这里）。 */
    projectUpdate: (
      id: string,
      patch: { title?: string; body?: string; status?: "draft" | "approved" | "muted"; targetRel?: string },
    ): Promise<{ ok: boolean; detail: string; rule?: unknown }> => ipcRenderer.invoke("memory:projectUpdate", id, patch),
    /** 丢弃一条草稿。 */
    projectDelete: (id: string): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("memory:projectDelete", id),
  },
  zhiya: {
    /** 当前任务聚合：HANDOFF + changelog（待办走既有 todo.list）。只读，不改文件。 */
    tasks: (cwd?: string): Promise<{
      handoffs: { path: string; name: string; mtime: string; title: string }[];
      changelog: { path: string; hasUnreleased: boolean; recent: { version: string; items: string[] }[] } | null;
      searched: string[];
    }> => ipcRenderer.invoke("zhiya:tasks", cwd),
    /** 读一份 HANDOFF 正文（面板预览用，主进程截断 20k）。 */
    readHandoff: (path: string): Promise<string | null> => ipcRenderer.invoke("zhiya:readHandoff", path),
    /** 知芽运行时三份文件的原文 + 路径 + 母版目录 + 注入预算。 */
    get: (): Promise<{
      dir: string;
      masterDir: string | null;
      budget: number;
      files: { name: string; text: string; path: string; masterPath: string | null }[];
    }> => ipcRenderer.invoke("zhiya:get"),
    setPersona: (text: string): Promise<{ ok: boolean; master: boolean }> => ipcRenderer.invoke("zhiya:setPersona", text),
    setAgreement: (text: string): Promise<{ ok: boolean; master: boolean }> => ipcRenderer.invoke("zhiya:setAgreement", text),
    setWorkspace: (text: string): Promise<{ ok: boolean; master: boolean }> => ipcRenderer.invoke("zhiya:setWorkspace", text),
    /** 重新探测母版目录并同步母版→副本（用于自动探测失败后修正）。 */
    syncMaster: (): Promise<{ masterDir: string | null }> => ipcRenderer.invoke("zhiya:syncMaster"),
    /** 设置/清除母版根目录（空字符串=回到自动探测）。 */
    setMasterDir: (dir: string): Promise<{ ok: boolean; masterDir: string | null }> =>
      ipcRenderer.invoke("zhiya:setMasterDir", dir),
    /** 用 Obsidian 打开三份文件之一（优先母版，避免副本被同步覆盖）。 */
    openFileObsidian: (name: string): Promise<{ ok: boolean; file?: string; master?: boolean; error?: string }> =>
      ipcRenderer.invoke("zhiya:openInObsidian", name),
    /** Per-project .alexandria/knowledge/ markdown file list. */
    listKb: (cwd: string): Promise<{ exists: boolean; root?: string; files: { path: string; size: number; mtime: number }[] }> => ipcRenderer.invoke("zhiya:listKb", cwd),
    getKbFile: (cwd: string, relPath: string): Promise<{ content: string }> => ipcRenderer.invoke("zhiya:getKbFile", cwd, relPath),
    /** 用 Obsidian 打开所选 KB 文档（缺省 Architecture.md）。 */
    openObsidian: (cwd: string, relPath?: string): Promise<{ ok: boolean; file?: string; error?: string }> =>
      ipcRenderer.invoke("zhiya:openObsidian", cwd, relPath),
  },
  transfers: {
    /** Snapshot of in-flight transfers (late-subscriber catch-up). */
    getSnapshot: (): Promise<TransferInfo[]> => ipcRenderer.invoke("transfers:snapshot"),
    on: (cb: (list: TransferInfo[]) => void) => on("pi:transfers", cb),
    cancel: (id: string): Promise<boolean> => ipcRenderer.invoke("transfers:cancel", id),
  },
  backgroundTasks: {
    /** 全局后台 shell 任务快照（跨会话，迟到订阅者补齐）。 */
    getSnapshot: (): Promise<BackgroundTaskInfo[]> => ipcRenderer.invoke("background:snapshot"),
    on: (cb: (list: BackgroundTaskInfo[]) => void) => on("pi:background-tasks", cb),
    stop: (id: string): Promise<boolean> => ipcRenderer.invoke("background:stop", id),
  },
  subagents: {
    /**
     * 子 agent 归父会话的一轮，不落盘、不跨会话存活，所以没有「快照」接口：
     * 迟到订阅者不会错过已结束的（它们已经反映在消息里）。
     */
    on: (cb: (p: { threadId: string; info: SubagentInfo }) => void) => on("pi:subagent", cb),
  },
  drafts: {
    getAll: (): Promise<Record<string, ComposerDraft>> => ipcRenderer.invoke("drafts:getAll"),
    set: (key: string, draft: ComposerDraft) => ipcRenderer.invoke("drafts:set", key, draft),
    delete: (key: string) => ipcRenderer.invoke("drafts:delete", key),
  },
  observedTools: {
    /** Tool names seen in this profile's sessions — feeds the trusted-tools picker. */
    list: (): Promise<ObservedToolInfo[]> => ipcRenderer.invoke("tools:listObserved"),
  },
  dataMigration: {
    status: (): Promise<{
      sessionStorageDir: string | null;
      defaultSessionsDir: string;
      effectiveSessionsDir: string;
      todoDataDir: string | null;
      effectiveTodosDir: string;
      pendingSessions: boolean;
      pendingTodos: boolean;
      lastSummary: {
        sessionsMoved?: number;
        sessionBytes?: number;
        todoFilesMoved?: number;
        todoBytes?: number;
        errors: string[];
      } | null;
      chatAttachments: {
        totalBytes: number;
        maxBytes: number;
        objectCount: number;
        legacyCount: number;
        overCapacity: boolean;
      };
    }> => ipcRenderer.invoke("data-migration:status"),
    preview: (kind: "sessions" | "todos", dir: string | null) =>
      ipcRenderer.invoke("data-migration:preview", kind, dir) as Promise<{
        ok: boolean;
        pending: boolean;
        count: number;
        bytes: number;
      }>,
    setSessionsDir: (dir: string | null) =>
      ipcRenderer.invoke("data-migration:set-sessions-dir", dir) as Promise<{
        ok: boolean;
        error?: string;
        pending: boolean;
        count: number;
        bytes: number;
      }>,
    setTodosDir: (dir: string | null) =>
      ipcRenderer.invoke("data-migration:set-todos-dir", dir) as Promise<{
        ok: boolean;
        error?: string;
        pending: boolean;
        count: number;
        bytes: number;
      }>,
  },
  todo: {
    list: (): Promise<TodoItem[]> => ipcRenderer.invoke("todo:list"),
    add: (args: { cwd?: string; title?: string; note?: string; dueDate?: string | null; dueTime?: string | null }): Promise<TodoItem | null> =>
      ipcRenderer.invoke("todo:add", args),
    update: (
      id: string,
      patch: { title?: string; note?: string; dueDate?: string | null; dueTime?: string | null }
    ): Promise<TodoItem | null> => ipcRenderer.invoke("todo:update", id, patch),
    toggle: (id: string): Promise<TodoItem | null> => ipcRenderer.invoke("todo:toggle", id),
    delete: (id: string): Promise<boolean> => ipcRenderer.invoke("todo:delete", id),
    clearCompleted: (cwd?: string | null): Promise<number> => ipcRenderer.invoke("todo:clearCompleted", cwd ?? null),
    /** Native file dialog; main reads the files itself. */
    addFiles: (id: string): Promise<{ item: TodoItem | null; added: number; skipped: string[]; errors: string[] }> =>
      ipcRenderer.invoke("todo:addFiles", id),
    /** Paste / drag-drop from the renderer (ArrayBuffers cross IPC). */
    addAttachments: (
      id: string,
      files: Array<{ name?: string; mime?: string; size?: number; data: ArrayBuffer }>
    ): Promise<{ item: TodoItem | null; added: number; skipped: string[]; errors: string[] }> => ipcRenderer.invoke("todo:addAttachments", id, files),
    removeAttachment: (id: string, attId: string): Promise<TodoItem | null> =>
      ipcRenderer.invoke("todo:removeAttachment", id, attId),
    /** Open a non-image attachment with the system app; returns "" on success. */
    openAttachment: (file: string): Promise<string> => ipcRenderer.invoke("todo:openAttachment", file),
  },
  plugins: {
    getPackages: () => ipcRenderer.invoke("plugins:getPackages"),
    getPackageInfo: (source: string) => ipcRenderer.invoke("plugins:getPackageInfo", source),
    setPackageEnabled: (source: string, enabled: boolean) => ipcRenderer.invoke("plugins:setPackageEnabled", { source, enabled }),
    installPackage: (source: string) => ipcRenderer.invoke("plugins:installPackage", source),
    removePackage: (source: string) => ipcRenderer.invoke("plugins:removePackage", source),
    getSkills: (cwd?: string) => ipcRenderer.invoke("plugins:getSkills", cwd),
    getSkillContent: (path: string) => ipcRenderer.invoke("plugins:getSkillContent", path),
    setSkillEnabled: (path: string, enabled: boolean) => ipcRenderer.invoke("plugins:setSkillEnabled", { path, enabled }),
    updatePackages: (source?: string) => ipcRenderer.invoke("plugins:updatePackages", source),
    searchNpmPackages: (query: string): Promise<NpmPackage[]> => ipcRenderer.invoke("plugins:npmSearch", query),
    getNpmReadme: (name: string): Promise<string> => ipcRenderer.invoke("plugins:npmReadme", name),
    searchMcpMarket: (query: string, page?: number): Promise<McpMarketPage> =>
      ipcRenderer.invoke("plugins:mcpMarketSearch", { query, page }),
    getMcpMarketDetail: (id: string): Promise<McpMarketDetail> => ipcRenderer.invoke("plugins:mcpMarketDetail", id),
    getMcpServers: (): Promise<McpServerInfo[]> => ipcRenderer.invoke("plugins:getMcpServers"),
    setMcpServerEnabled: (name: string, enabled: boolean) => ipcRenderer.invoke("plugins:setMcpServerEnabled", { name, enabled }),
    removeMcpServer: (name: string) => ipcRenderer.invoke("plugins:removeMcpServer", name),
    getSkillsHubLeaderboard: () => ipcRenderer.invoke("skillsHub:leaderboard"),
    searchSkillsHub: (query: string) => ipcRenderer.invoke("skillsHub:search", query),
    getSkillDetails: (skill: SkillHubSkill) => ipcRenderer.invoke("skillsHub:detail", skill),
    installSkill: (args: { source: string; skillId: string }) => ipcRenderer.invoke("skillsHub:install", args),
  },
  automation: {
    getTasks: () => ipcRenderer.invoke("automation:getTasks"),
    /** 带 nextRunAt（实时计算）与 runningTaskIds 的快照，面板首屏用这个。 */
    getTasksSnapshot: () => ipcRenderer.invoke("automation:getTasksSnapshot"),
    /** 某任务的完整运行历史（最新在前）+ 全局未查看失败数。 */
    getRuns: (taskId: string, limit?: number) => ipcRenderer.invoke("automation:getRuns", taskId, limit),
    /** 标记已查看。不传 ids = 全部未查看的失败。 */
    markReviewed: (ids?: string[]) => ipcRenderer.invoke("automation:markReviewed", ids),
    /** 只读未查看失败数（侧栏红点用）。 */
    unreviewed: () => ipcRenderer.invoke("automation:unreviewed"),
    saveTask: (task: unknown) => ipcRenderer.invoke("automation:saveTask", task),
    deleteTask: (id: string) => ipcRenderer.invoke("automation:deleteTask", id),
    runNow: (id: string) => ipcRenderer.invoke("automation:runNow", id),
  },
  tests: {
    // dev-only「自动化测试」面板：注册表在 tests/registry/*.json，运行输出流式返回。
    list: (): Promise<RegistryScan> => ipcRenderer.invoke("tests:list"),
    runLogic: (args: { caseId: string; logicTest: string }): Promise<LogicRunResult> =>
      ipcRenderer.invoke("tests:runLogic", args),
    runScenario: (args: { caseId: string; harnessCaseId: string }): Promise<ScenarioRunResult> =>
      ipcRenderer.invoke("tests:runScenario", args),
    readResult: (args: { harnessCaseId: string }): Promise<ScenarioRunResult> =>
      ipcRenderer.invoke("tests:readResult", args),
    history: (): Promise<ScenarioHistoryEntry[]> => ipcRenderer.invoke("tests:history"),
  },
  messaging: {
    getState: () => ipcRenderer.invoke("messaging:getState"),
    setConfig: (patch: unknown) => ipcRenderer.invoke("messaging:setConfig", patch),
    startAppRegistration: () => ipcRenderer.invoke("messaging:startAppRegistration"),
    cancelAppRegistration: () => ipcRenderer.invoke("messaging:cancelAppRegistration"),
    enableFeishuMcp: (): Promise<{ ok: boolean; error?: string; name?: string; existed?: boolean }> =>
      ipcRenderer.invoke("messaging:enableFeishuMcp"),
  },
  wechat: {
    getState: () => ipcRenderer.invoke("wechat:getState"),
    setConfig: (patch: unknown) => ipcRenderer.invoke("wechat:setConfig", patch),
    startQrLogin: () => ipcRenderer.invoke("wechat:startQrLogin"),
    cancelQrLogin: () => ipcRenderer.invoke("wechat:cancelQrLogin"),
    submitVerifyCode: (code: string) => ipcRenderer.invoke("wechat:submitVerifyCode", code),
  },
  remote: {
    getStatus: () => ipcRenderer.invoke("remote:getStatus"),
    createPairing: (autoApprove = false) => ipcRenderer.invoke("remote:createPairing", { autoApprove }),
    getPhoneApp: () => ipcRenderer.invoke("remote:getPhoneApp"),
    enableSignaling: (manual = false) => ipcRenderer.invoke("remote:enableSignaling", { manual }),
    disableSignaling: () => ipcRenderer.invoke("remote:disableSignaling"),
    approvePairing: (connectionId: string) => ipcRenderer.invoke("remote:approvePairing", connectionId),
    rejectPairing: (connectionId: string) => ipcRenderer.invoke("remote:rejectPairing", connectionId),
    revokeDevice: (deviceId: string) => ipcRenderer.invoke("remote:revokeDevice", deviceId),
    getTransportConfig: () => ipcRenderer.invoke("remote:getTransportConfig"),
    setConfig: (patch: { signalingUrl?: string }) => ipcRenderer.invoke("remote:setConfig", patch),
    getRelayStatus: () => ipcRenderer.invoke("remote:getRelayStatus"),
    /** 激活状态（激活窗口）：本机 id/名称 + 是否已登记 + 名额用量。 */
    activationState: (): Promise<{
      ok: boolean;
      error?: string;
      hostId: string;
      name: string;
      authorized: boolean;
      server: string | null;
      customRelay: boolean;
      open?: boolean;
      activated?: boolean;
      devices?: number;
      maxDevices?: number;
      enforcing?: boolean;
    }> => ipcRenderer.invoke("remote:activationState"),
    /** 「立即激活」：落盘激活码 + 让服务器登记这台（满额返回 HOST_DEVICE_LIMIT）。 */
    activate: (code: string): Promise<Record<string, unknown>> => ipcRenderer.invoke("remote:activate", code),
    /** 「解除绑定」：让服务器删掉这台，腾出名额。 */
    deactivate: (): Promise<Record<string, unknown>> => ipcRenderer.invoke("remote:deactivate"),
    /** 「验证连通性」：一次回答服务器通不通 / 授权码对不对 / 还剩几个设备名额。 */
    testServer: (): Promise<{
      ok: boolean;
      error?: string;
      server?: string;
      source?: "builtin" | "custom";
      open?: boolean;
      devices?: number;
      maxDevices?: number;
      enforcing?: boolean;
      activated?: boolean;
      /** WS 握手成功的那个地址（转发真正的入口）。 */
      wsUrl?: string;
      /** 授权自检失败原因（BAD_CODE/TIMEOUT/…）；地址能通时它不影响转发。 */
      authzError?: string;
    }> => ipcRenderer.invoke("remote:testServer"),
    /** 本机中继（常驻）+ 局域网直连模式（P2）：进程状态 + 是否广告内网地址。
     *  注意：`enabled` = **中继进程在跑**（常驻，所以基本恒为 true）；
     *  「局域网模式开关」看的是 `advertiseLan`。 */
    getLanMode: (): Promise<{
      enabled: boolean;
      url: string | null;
      attachmentBase: string | null;
      localUrl: string | null;
      port: number;
      address: string | null;
      bindHost: string;
      advertiseLan: boolean;
      lastError: string | null;
    }> => ipcRenderer.invoke("lanmode:status"),
    setLanMode: (args: { enabled?: boolean; port?: number }): Promise<{
      enabled: boolean;
      url: string | null;
      attachmentBase: string | null;
      localUrl: string | null;
      port: number;
      address: string | null;
      bindHost: string;
      advertiseLan: boolean;
      lastError: string | null;
    }> => ipcRenderer.invoke("lanmode:set", args),
    onRelayState: (cb: (p: { state: string; relayUrl: string; lastError: string | null }) => void) => on("remote:relay-state", cb),
    transportOpen: (args: { connectionId: string; sessionId?: string }) => ipcRenderer.invoke("remote:transportOpen", args),
    transportClose: (args: { connectionId: string; reason?: string }) => ipcRenderer.invoke("remote:transportClose", args),
    transportStatus: (args: { connectionId: string; state?: string; candidateType?: string; localCandidateType?: string; remoteCandidateType?: string }) =>
      ipcRenderer.invoke("remote:transportStatus", args),
    transportFrame: (args: { connectionId: string; frame: string }) => ipcRenderer.invoke("remote:transportFrame", args),
    sendSignal: (args: { connectionId: string; payload: Record<string, unknown> }) => ipcRenderer.invoke("remote:sendSignal", args),
    onSignal: (cb: (p: { connectionId: string; message: any }) => void) => on("remote:signal", cb),
    onOutbound: (cb: (p: { connectionId: string; frame: string }) => void) => on("remote:outbound", cb),
    onPairingRequest: (cb: (p: { connectionId: string; deviceId: string; deviceName: string }) => void) => on("remote:pairing-request", cb),
  },
  thread: {
    open: (args: { cwd: string; sessionFile?: string; name?: string; permission?: PermissionLevel }) => ipcRenderer.invoke("thread:open", args),
    loadHistory: (args: { cwd: string; sessionFile: string }) => ipcRenderer.invoke("thread:loadHistory", args),
    /** 生成会话交接文档（用当前会话的模型；失败会退化为最近几轮原文）。 */
    handoffDoc: (args: { cwd: string; sessionFile: string }): Promise<{ ok: boolean; path?: string; usedModel?: boolean; messages?: number; error?: string }> =>
      ipcRenderer.invoke("thread:handoffDoc", args),
    close: (threadId: string) => ipcRenderer.invoke("thread:close", threadId),
    delete: (args: { file: string; title?: string; cwd?: string }) => ipcRenderer.invoke("thread:delete", args),
    prompt: (args: { threadId: string; text: string; images?: unknown[]; attachments?: PromptAttachment[] }) =>
      ipcRenderer.invoke("thread:prompt", args),
    steer: (args: { threadId: string; text: string; images?: unknown[]; attachments?: PromptAttachment[] }) =>
      ipcRenderer.invoke("thread:steer", args),
    followUp: (args: { threadId: string; text: string; images?: unknown[]; attachments?: PromptAttachment[] }) =>
      ipcRenderer.invoke("thread:followUp", args),
    abort: (threadId: string) => ipcRenderer.invoke("thread:abort", threadId),
    compact: (args: { threadId: string; instructions?: string }) => ipcRenderer.invoke("thread:compact", args),
    repairSession: (args: { threadId?: string; sessionFile: string }) => ipcRenderer.invoke("thread:repair-session", args),
    setModel: (args: { threadId: string; provider: string; modelId: string }) => ipcRenderer.invoke("thread:setModel", args),
    // P1-12 auto mode toggle. Exiting stops monitoring for this thread.
    setAutoModel: (args: { threadId: string; enabled: boolean }) =>
      ipcRenderer.invoke("thread:setAutoModel", args) as Promise<{ ok: boolean; initial?: { provider: string; id: string } | null }>,
    refreshModels: (threadId: string) => ipcRenderer.invoke("thread:refreshModels", threadId),
    setThinking: (args: { threadId: string; level: string }) => ipcRenderer.invoke("thread:setThinking", args),
    getThinkingLevels: (threadId: string) => ipcRenderer.invoke("thread:getThinkingLevels", threadId),
    newSession: (threadId: string) => ipcRenderer.invoke("thread:newSession", threadId),
    getBranchMessages: (threadId: string) => ipcRenderer.invoke("thread:getBranchMessages", threadId),
    fork: (args: { threadId: string; entryId: string }) => ipcRenderer.invoke("thread:fork", args),
    clone: (args: { threadId: string }) => ipcRenderer.invoke("thread:clone", args),
    setName: (args: { threadId: string; name: string }) => ipcRenderer.invoke("thread:setName", args),
    getStats: (threadId: string) => ipcRenderer.invoke("thread:getStats", threadId),
    getCompactionStats: (sessionFile: string) => ipcRenderer.invoke("thread:compaction-stats", { sessionFile }),
    // 「更早的对话」：压缩点之前的历史消息（磁盘全量，pi getMessages 不含）。
    earlierMessages: (args: { sessionFile: string }) => ipcRenderer.invoke("thread:earlierMessages", args),
    extuiResponse: (args: { threadId: string; id: string; payload: Record<string, unknown> }) =>
      ipcRenderer.invoke("thread:extuiResponse", args),
    setPermission: (args: { threadId: string; permission: PermissionLevel }) => ipcRenderer.invoke("thread:setPermission", args),
    // Task-mode behaviour state (instructions + spec doc + enforce floor) for
    // the mpi-taskmode extension; empty content clears it. Takes effect on the
    // next turn.
    setTaskMode: (args: { threadId: string; modeId?: string; instructions?: string; specFile?: string; enforce?: string }) =>
      ipcRenderer.invoke("thread:setTaskMode", args),
  },
  trash: {
    list: (): Promise<TrashEntry[]> => ipcRenderer.invoke("trash:list"),
    restore: (id: string) => ipcRenderer.invoke("trash:restore", id),
    purge: (id: string) => ipcRenderer.invoke("trash:purge", id),
    empty: () => ipcRenderer.invoke("trash:empty"),
  },
  backup: {
    listSessions: (): Promise<{ dirName: string; count: number; totalBytes: number }[]> =>
      ipcRenderer.invoke("backup:listSessions"),
    /** Save dialog + write. Returns null when the user cancels. */
    exportConfig: (): Promise<null | { ok: boolean; path?: string; error?: string }> =>
      ipcRenderer.invoke("backup:exportConfig"),
    /** Open dialog + read/sanitize only (no side effects). null = canceled. */
    pickConfigImport: (): Promise<
      | null
      | { ok: false; error: string }
      | { ok: true; path: string; fields: string[]; patch: Record<string, unknown> }
    > => ipcRenderer.invoke("backup:pickConfigImport"),
    /** Save dialog + zip the selected session dirs. null = canceled. */
    exportSessions: (dirNames: string[]): Promise<null | { ok: boolean; path?: string; count?: number; error?: string }> =>
      ipcRenderer.invoke("backup:exportSessions", dirNames),
    /** Open dialog + inspect zip without writing. null = canceled. */
    pickSessionImport: (): Promise<
      | null
      | { ok: false; error: string }
      | { ok: true; path: string; total: number; newCount: number; existingCount: number }
    > => ipcRenderer.invoke("backup:pickSessionImport"),
    importSessions: (args: {
      path: string;
      policy: "skip" | "overwrite";
    }): Promise<{
      ok: boolean;
      imported?: number;
      skipped?: number;
      overwritten?: number;
      /** 「导出会话包」里落地到本机附件库的数量（纯备份包为 0/缺省）。 */
      attachments?: number;
      error?: string;
    }> => ipcRenderer.invoke("backup:importSessions", args),
  },
  voice: {
    /** Transcribe a base64 WAV recording (16 kHz mono) with the configured STT
     * backend. `error` is either an i18n key (voice.stt.*) or an API detail. */
    transcribe: (args: { dataBase64: string }) =>
      ipcRenderer.invoke("voice:transcribe", args) as Promise<{ ok: boolean; text?: string; error?: string }>,
    /** Connectivity probe for the Settings test button (short silent WAV). */
    test: () =>
      ipcRenderer.invoke("voice:test") as Promise<{ ok: boolean; text?: string; error?: string }>,
    /** Synthesize text with an Edge neural voice (base64 MP3). `voice`/`rate`
     * override the saved config (used by the Settings preview of the draft). */
    synthesize: (args: { text: string; voice?: string; rate?: number }) =>
      ipcRenderer.invoke("voice:synthesize", args) as Promise<{
        ok: boolean;
        audioBase64?: string;
        mime?: string;
        error?: string;
      }>,
  },
  apps: {
    /** Installed entries merged with enable/status state. */
    list: (): Promise<AppStoreEntry[]> => ipcRenderer.invoke("apps:list"),
    /** Pick a .zip app package and load it. Returns null when the dialog is cancelled. */
    installZip: (): Promise<AppStoreEntry | null> => ipcRenderer.invoke("apps:installZip"),
    /** Pick an unpacked app directory (developer workflow). Null when cancelled. */
    installDir: (): Promise<AppStoreEntry | null> => ipcRenderer.invoke("apps:installDir"),
    uninstall: (id: string) => ipcRenderer.invoke("apps:uninstall", id),
    setEnabled: (id: string, enabled: boolean): Promise<AppStoreEntry> =>
      ipcRenderer.invoke("apps:setEnabled", { id, enabled }),
    getConfig: (id: string): Promise<Record<string, string>> => ipcRenderer.invoke("apps:getConfig", id),
    /** 保存表单值。已启用的应用会顺带重启服务，返回是否重启成功。 */
    saveConfig: (
      id: string,
      values: Record<string, string>,
    ): Promise<{ values: Record<string, string>; restarted: boolean; error?: string }> =>
      ipcRenderer.invoke("apps:saveConfig", { id, values }),
    /** Draft STT probe with unsaved form values (no config write). */
    testVoice: (id: string, values: Record<string, string>): Promise<AppVoiceTestResult> =>
      ipcRenderer.invoke("apps:testVoice", { id, values }),
    /** v2: rolling service log lines for an installed app. */
    logs: (id: string): Promise<string[]> => ipcRenderer.invoke("apps:logs", id),
    /** v2: restart an enabled app's service (no config rewrite). */
    restart: (id: string): Promise<AppStoreEntry> => ipcRenderer.invoke("apps:restart", id),
  },
  tui: {
    start: (args: { threadId: string; cwd: string; sessionFile?: string | null; kind?: "pi" | "shell" }) =>
      ipcRenderer.invoke("tui:start", args) as Promise<{ ok: boolean; error?: string; gen?: number }>,
    write: (threadId: string, data: string) => ipcRenderer.invoke("tui:write", { threadId, data }),
    resize: (threadId: string, cols: number, rows: number) =>
      ipcRenderer.invoke("tui:resize", { threadId, cols, rows }),
    // `gen` makes the stop conditional: it only kills the PTY owned by that
    // generation, so a stale effect's cleanup can't kill a newer terminal.
    stop: (threadId: string, gen?: number) => ipcRenderer.invoke("tui:stop", { threadId, gen }),
    onData: (cb: (p: { threadId: string; data: string }) => void) => on("tui:data", cb),
    onExit: (cb: (p: { threadId: string; code: number | null }) => void) => on("tui:exit", cb),
  },
  settings: {
    getModels: () => ipcRenderer.invoke("settings:getModels"),
    testModel: (args: { providerId: string; provider: Record<string, unknown>; modelId: string }) =>
      ipcRenderer.invoke("settings:testModel", args),
    saveModels: (providers: Record<string, unknown>) => ipcRenderer.invoke("settings:saveModels", providers),
    resolveModelContext: (args: { providerId: string; provider: Record<string, unknown>; model: Record<string, unknown> }) =>
      ipcRenderer.invoke("settings:resolveModelContext", args),
    getThinking: () => ipcRenderer.invoke("settings:getThinking"),
    saveThinking: (patch: Record<string, unknown>) => ipcRenderer.invoke("settings:saveThinking", patch),
    getDiagnostics: () => ipcRenderer.invoke("settings:getDiagnostics"),
    recheckShell: () => ipcRenderer.invoke("settings:recheckShell"),
    openGitDownload: () => ipcRenderer.invoke("settings:openGitDownload"),
    getPaths: () => ipcRenderer.invoke("settings:getPaths"),
    openPath: (abs: string) => ipcRenderer.invoke("settings:openPath", abs),
    showItem: (abs: string) => ipcRenderer.invoke("settings:showItem", abs),
    openAgentDir: () => ipcRenderer.invoke("settings:openAgentDir"),
  },
  window: {
    setZoom: (percent: number) => ipcRenderer.invoke("window:setZoom", percent),
    minimize: () => ipcRenderer.invoke("window:minimize"),
    maximize: () => ipcRenderer.invoke("window:maximize"),
    close: () => ipcRenderer.invoke("window:close"),
  },
  diag: {
    // Field diagnostics: one JSON line per call, appended to
    // userData/logs/mpi-diag.log by the main process (see src/main/diag-log.ts).
    log: (line: string) => ipcRenderer.invoke("diag:log", line),
  },
  on: {
    event: (cb: (p: { threadId: string; event: any }) => void) => on("pi:event", cb),
    extui: (cb: (p: { threadId: string; request: any }) => void) => on("pi:extui", cb),
    // 某个 extui 请求已在桌面之外被应答（手机端 ui.respond / 渠道线程自动取消）——
    // renderer 据此收起挂着的确认卡片。
    extuiResolved: (cb: (p: { threadId: string; id: string; source?: string }) => void) => on("pi:extuiResolved", cb),
    exit: (cb: (p: { threadId: string; code: number | null; signal: string | null; stderr: string }) => void) => on("pi:exit", cb),
    error: (cb: (p: { threadId: string; message: string }) => void) => on("pi:error", cb),
    focusThread: (cb: (p: { threadId: string }) => void) => on("app:focus-thread", cb),
    // P1-12 auto model switch / warning notifications.
    autoModel: (cb: (p: {
      threadId: string;
      kind: "switch" | "warn";
      from?: { provider: string; id: string };
      to?: { provider: string; id: string };
      reason: string;
      usedPaid?: boolean;
      downgraded?: boolean;
    }) => void) => on("pi:autoModel", cb),
    // Agent-initiated permission switch approved (mpi_request_mode_switch):
    // main already flipped the gate + cleared the enforced task mode.
    modeSwitched: (cb: (p: { threadId: string; permission: PermissionLevel; taskMode: null }) => void) => on("pi:modeSwitched", cb),
    /** Remote (phone) flipped a thread's permission — main already updated the gate. */
    permissionChanged: (cb: (p: { sessionFile?: string; permission: PermissionLevel }) => void) => on("pi:permission-changed", cb),
    /**
     * 会话配置变更（权限/模型/模式/思考等级）—— 任一侧改完，main 都会广播：
     * 手机走 remoteEventHub，桌面走这里。origin=remote 表示手机改的（需要提示）。
     */
    threadConfigChanged: (cb: (p: {
      remoteThreadId?: string;
      sessionFile?: string;
      patch: {
        permission?: PermissionLevel;
        model?: { provider: string; id: string } | null;
        taskMode?: string | null;
        thinkingLevel?: string;
      };
      origin: "desktop" | "remote" | "agent";
    }) => void) => on("pi:thread-config-changed", cb),
    automation: (cb: (p: { type: "start" | "done" | "missed" | "draft" | "skipped"; taskId: string; name: string; ok?: boolean; error?: string }) => void) =>
      on("pi:automation", cb),
    messaging: (cb: (p: {
      status: "off" | "connecting" | "connected" | "reconnecting" | "error";
      lastError: string | null;
      configured: boolean;
      appIdMasked: string | null;
      projectCwd: string;
      permission: PermissionLevel;
    }) => void) => on("pi:messaging", cb),
    messagingRegistration: (cb: (p: {
      phase: "qr_ready" | "status" | "success" | "error";
      url?: string;
      expireIn?: number;
      status?: "polling" | "slow_down" | "domain_switched";
      clientId?: string;
      openId?: string;
      code?: string;
      description?: string;
    }) => void) => on("pi:messagingRegistration", cb),
    messagingWechat: (cb: (p: {
      status: "off" | "connecting" | "connected" | "reconnecting" | "error";
      lastError: string | null;
      configured: boolean;
      botIdMasked: string | null;
      projectCwd: string;
      permission: PermissionLevel;
    }) => void) => on("pi:messagingWechat", cb),
    wechatRegistration: (cb: (p: {
      phase: "qr_ready" | "status" | "need_verifycode" | "success" | "error";
      url?: string;
      status?: "polling" | "scanned";
      botId?: string;
      userId?: string;
      code?: string;
      description?: string;
    }) => void) => on("pi:wechatRegistration", cb),
    todoChanged: (cb: () => void) => on("pi:todo-changed", cb),
    // Manual file-tree refresh (folder row / empty-space context menu).
    treeRefresh: (cb: (p: { cwd: string; rel: string }) => void) => on("fs:tree-refresh", cb),
    projectsChanged: (cb: (p: { cwd?: string; sessionFile?: string }) => void) => on("pi:projects-changed", cb),
    appUpdate: (cb: (p: { stage: string; message: string; pct?: number }) => void) => on("pi:appUpdate", cb),
    coreUpdate: (cb: (p: { stage: string; message: string; pct?: number }) => void) => on("pi:coreUpdate", cb),
    devReleaseLog: (cb: (line: string) => void) => on("pi:devReleaseLog", cb),
    testLog: (cb: (p: TestRunLogLine) => void) => on("pi:testLog", cb),
  },
};

contextBridge.exposeInMainWorld("pi", api);

export type PiApi = typeof api;
