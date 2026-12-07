import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { ensureRuntimePackage, getActiveRuntimeRoot, getRuntimePackageManifest, runtimePathsForRoot } from "./runtime-package";
import type { ShellInfoPayload } from "./shell-bootstrap";
import { memoryModelEnv } from "./memory-model-runtime";
import type { SecretBlocked, SecretEnvMeta } from "../shared/credentials";

/**
 * PiBridge
 * --------
 * Owns a single `pi --mode rpc` subprocess and translates between pi's JSONL
 * protocol (see pi docs/rpc.md) and the Electron IPC layer.
 *
 * Why we spawn `node <cli.js>` instead of the `pi` shim with shell:true:
 *   On Windows the npm `pi` shim is a `.cmd` batch file. child_process.spawn
 *   cannot run `.cmd` without shell:true, and shell:true forces cmd.exe
 *   argument splitting that breaks any argument containing spaces (session
 *   paths, project names). Resolving the real node binary + cli.js and using
 *   shell:false passes the argv array verbatim, which is correct on every OS.
 *
 * The bridge implements the full protocol surface the UI needs, including the
 * extension-UI sub-protocol (select/confirm/input/editor/notify/...) so that
 * pi extensions keep working inside the desktop app exactly as in the terminal.
 */

export interface ResolvedRuntime {
  node: string;
  cli: string;
}

/** Where the resolved runtime came from, in resolution-priority order. */
export type RuntimeKind = "override" | "userData" | "bundled" | "system";

let resolvedRuntime: ResolvedRuntime | null = null;
let resolvedKind: RuntimeKind | null = null;
let resolvingRuntime: Promise<ResolvedRuntime> | null = null;

/**
 * Locate the legacy bundled Node.js + pi-coding-agent layout. New releases
 * ship this pair as an embedded standalone runtime archive and extract it
 * under userData instead; the legacy lookup remains for older developer
 * builds and installed versions.
 *
 * Search order:
 *  1. PI_BUNDLED_DIR env var (set by the app at startup for dev convenience)
 *  2. process.resourcesPath/bundled (Electron packaged app)
 */
export function getBundledRuntime(): ResolvedRuntime | null {
  const candidates: string[] = [];
  if (process.env.PI_BUNDLED_DIR) candidates.push(process.env.PI_BUNDLED_DIR);
  // Electron sets process.resourcesPath in both dev and packaged mode.
  // In dev it points to electron's own resources; in packaged it's <app>/resources/.
  try {
    const rp = (process as any).resourcesPath as string | undefined;
    if (rp) candidates.push(join(rp, "bundled"));
  } catch { /* ignore */ }

  const nodeExe = process.platform === "win32" ? "node.exe" : "node";
  for (const dir of candidates) {
    const node = join(dir, "node", nodeExe);
    const cli = join(dir, "pi", "dist", "cli.js");
    if (existsSync(node) && existsSync(cli)) return { node, cli };
  }
  return null;
}

/** Split PATH into directories without spawning anything (cross-platform). */
function pathDirs(): string[] {
  const raw = process.env.PATH || process.env.Path || process.env.path || "";
  const sep = process.platform === "win32" ? ";" : ":";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(sep)) {
    const d = part.trim().replace(/^"+|"+$/g, "");
    if (!d) continue;
    const key = d.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

function firstExistingFile(dirs: string[], names: string[]): string | null {
  for (const dir of dirs) {
    for (const n of names) {
      const p = join(dir, n);
      try {
        if (existsSync(p) && statSync(p).isFile()) return p;
      } catch {
        /* ignore unreadable dir entry */
      }
    }
  }
  return null;
}

/**
 * Locate pi's cli.js by scanning PATH for the `pi` shim and reading its text.
 * npm-generated shims embed the package path, e.g. on Windows the .cmd contains
 *   "%_prog%"  "%dp0%\node_modules\@earendil-works\pi-coding-agent\dist\cli.js" %*
 * and on POSIX the shell script contains
 *   exec "$basedir/node_modules/@earendil-works/pi-coding-agent/dist/cli.js" "$@"
 * Parsing the shim text means we never have to spawn `npm`/`where` (which fail
 * with ENOENT on Windows because they are .cmd/.sh wrappers, not real binaries).
 */
function locatePiCli(): { cli: string; shimDir: string } | null {
  const dirs = pathDirs();
  const shimNames = process.platform === "win32" ? ["pi.cmd", "pi.bat", "pi.exe", "pi"] : ["pi"];
  const fixedRel = join("node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
  for (const dir of dirs) {
    for (const n of shimNames) {
      const shim = join(dir, n);
      let isFile = false;
      try {
        isFile = existsSync(shim) && statSync(shim).isFile();
      } catch {
        continue;
      }
      if (!isFile) continue;

      let cliRel: string | null = null;
      try {
        const txt = readFileSync(shim, "utf8");
        const m = txt.match(/(node_modules[\\\/][^"'\r\n]*?pi-coding-agent[\\\/]dist[\\\/]cli\.js)/i);
        if (m) cliRel = m[1].replace(/^[\\\/]+/, "");
      } catch {
        /* unreadable shim; fall back to the fixed relative path */
      }
      const cli = cliRel ? join(dir, cliRel) : join(dir, fixedRel);
      if (existsSync(cli)) return { cli, shimDir: dir };
    }
  }
  return null;
}

/**
 * Locate a usable node binary without spawning `where`/`which`. Prefer a node
 * sitting next to the pi shim (some setups bundle one), otherwise scan PATH.
 */
function locateNode(shimDir?: string): string | null {
  if (shimDir) {
    const localName = process.platform === "win32" ? "node.exe" : "node";
    const local = join(shimDir, localName);
    try {
      if (existsSync(local) && statSync(local).isFile()) return local;
    } catch {
      /* ignore */
    }
  }
  const names = process.platform === "win32" ? ["node.exe", "node"] : ["node"];
  return firstExistingFile(pathDirs(), names);
}

/**
 * Locate the app-managed runtime under `<userData>/runtime/versions/<version>`
 * (or the legacy `<userData>/runtime/pi` layout). It takes precedence over the
 * legacy bundled copy: an update must win over the version shipped in the app.
 */
function locateUserDataRuntime(): ResolvedRuntime | null {
  const root = getActiveRuntimeRoot();
  if (!root) return null;

  // Standalone runtime packages contain both node and pi.
  const packaged = runtimePathsForRoot(root);
  if (packaged) return packaged;

  // Existing userData/runtime/pi installations contain only pi and relied on
  // the old bundled Node binary. Dev mode and old app builds keep using them;
  // a new packaged build promotes them through the standalone path below.
  const cli = join(root, "dist", "cli.js");
  if (!existsSync(cli)) return null;

  // A packaged release with a runtime manifest owns the runtime lifecycle.
  // Do not let a legacy runtime plus a system Node short-circuit the standalone
  // bootstrap; otherwise the app would keep using the old layout forever and
  // a later in-app Pi update would have no managed node.exe to copy forward.
  if (getRuntimePackageManifest()) return null;

  const node = getBundledRuntime()?.node || locateNode();
  return node ? { node, cli } : null;
}

/**
 * Resolve the node binary and pi cli.js once, caching the result.
 * Uses pure-JS PATH scanning + shim-text parsing so it works on Windows without
 * spawning npm/where (which are .cmd wrappers and would ENOENT under shell:false).
 *
 * Priority: explicit override → app-updated userData runtime → bundled → PATH.
 * @param cliOverride optional explicit cli.js path from app config.
 */
export async function resolvePiRuntime(cliOverride?: string): Promise<ResolvedRuntime> {
  if (resolvedRuntime) return resolvedRuntime;
  if (resolvingRuntime) return resolvingRuntime;
  resolvingRuntime = (async () => {
    // 1. Explicit user override (Settings > pi cli path)
    if (cliOverride && cliOverride.trim()) {
      const cli = cliOverride.trim();
      if (!existsSync(cli)) throw new Error(`Configured pi cli path does not exist: ${cli}`);
      const shimDir = dirname(cli);
      const node = locateNode(shimDir);
      if (!node) throw new Error("A system `node` binary was not found on PATH. Install Node.js, then restart MPI.");
      resolvedRuntime = { node, cli };
      resolvedKind = "override";
      return resolvedRuntime;
    }

    // 2. App-updated runtime under userData (written by the core updater)
    const userData = locateUserDataRuntime();
    if (userData) {
      resolvedRuntime = userData;
      resolvedKind = "userData";
      return resolvedRuntime;
    }

    // 3. First launch of a new packaged app: extract and verify the embedded
    // standalone runtime described by resources/runtime-manifest.json. The
    // promise is shared so the warm bridge and renderer diagnostics never
    // install it twice.
    let runtimeBootstrapError: unknown = null;
    try {
      const installedRoot = await ensureRuntimePackage();
      const installed = installedRoot ? runtimePathsForRoot(installedRoot) : null;
      if (installed) {
        resolvedRuntime = installed;
        resolvedKind = "userData";
        return resolvedRuntime;
      }
    } catch (error) {
      runtimeBootstrapError = error;
      // eslint-disable-next-line no-console
      console.error("[pi] standalone runtime bootstrap failed:", (error as Error)?.message || String(error));
    }

    // 4. Legacy bundled runtime (old packaged app or dev with resources/bundled/)
    const bundled = getBundledRuntime();
    if (bundled) {
      resolvedRuntime = bundled;
      resolvedKind = "bundled";
      return resolvedRuntime;
    }

    // In a packaged release, a failed standalone bootstrap must not silently
    // fall through to a global PATH install. That would make the app-managed
    // update button operate on a different Pi installation than the app uses.
    if (runtimeBootstrapError && getRuntimePackageManifest()) {
      throw new Error(`Pi runtime package could not be installed: ${(runtimeBootstrapError as Error)?.message || String(runtimeBootstrapError)}`);
    }

    // 5. Fall back to PATH scanning (dev mode or user-installed pi).
    const loc = locatePiCli();
    if (!loc) {
      if (runtimeBootstrapError) {
        throw new Error(`Pi runtime package could not be installed: ${(runtimeBootstrapError as Error)?.message || String(runtimeBootstrapError)}`);
      }
      throw new Error(
        "pi was not found. Install it with `npm i -g @earendil-works/pi-coding-agent`, or set a custom cli.js path in Settings.",
      );
    }
    const cli = loc.cli;
    const node = locateNode(loc.shimDir);
    if (!node) {
      throw new Error("A system `node` binary was not found on PATH. Install Node.js, then restart MPI.");
    }
    resolvedRuntime = { node, cli };
    resolvedKind = "system";
    return resolvedRuntime;
  })().finally(() => {
    resolvingRuntime = null;
  });
  return resolvingRuntime;
}

/** Forget cached runtime so the next open re-resolves (e.g. after settings change or core update). */
export function resetPiRuntime(): void {
  resolvedRuntime = null;
  resolvedKind = null;
  resolvingRuntime = null;
}

/** Which source the cached runtime came from (null before first resolution). */
export function runtimeKind(): RuntimeKind | null {
  return resolvedKind;
}

/**
 * True when the resolved runtime is managed by the app itself (bundled copy or
 * an app-updated copy under userData) — i.e. `pi update` cannot update it and
 * the in-app core updater must be used instead. Only valid after resolution.
 */
export function isAppManagedRuntime(): boolean {
  return resolvedKind === "bundled" || resolvedKind === "userData";
}

export interface PiBridgeOptions {
  cwd: string;
  piCliPath?: string;
  /** Resume an existing session file; omit to create a fresh session. */
  sessionFile?: string;
  /** Initial display name for a brand new session. */
  name?: string;
  /** Absolute paths to extension files loaded for this run (e.g. the sandbox permission gate). */
  extensions?: string[];
  /** Skill directories/files to load explicitly for deterministic discovery. */
  skills?: string[];
  /** Free-form user profile text (Settings → User Profile) appended to pi's
   * system prompt for this run via --append-system-prompt. Empty = no flag. */
  appendSystemPrompt?: string;
  /** Resolved shell for this spawn (shell-bootstrap.prepareShellForSpawn) —
   * handed to mpi-shelenv-ext via MPI_SHELL_INFO so the model is told which
   * shell its commands actually run in. */
  shellInfo?: ShellInfoPayload;
  /** Tool visibility flags keeping exactly one shell available: `--exclude-tools
   * powershell` for a bash session. Never `--tools` (that is a strict allowlist
   * covering extension tools too and would disable MPI's own bridges). */
  toolFlags?: { tools?: string[]; excludeTools?: string[] };
  /** Per-thread gate mode file exposed to the gate extension as
   * MPI_GATE_MODE_FILE so sandbox/full can be toggled without a restart. */
  gateModeFile?: string;
  /** Paths for the 待办任务 bridge extension (mpi-todo-ext): todos.json and the
   * inbox dir where agent-side additions land before main ingests them. */
  todoPaths?: { file: string; inboxDir: string };
  /**
   * Dirs for the 附件下行 bridge (mpi-attach-file-ext): where it drops send
   * requests and where it polls for the receipt. Absent = the tool reports
   * “not configured” instead of silently doing nothing.
   */
  attachFilePaths?: { inboxDir: string; outboxDir: string; configFile: string };
  /** Dirs for the 自更新 bridge (mpi-update-ext)：agent 用 `mpi_update_app` 请求「更新这台设备」，
   * 主进程查/下/装后写回执。手机端只能发对话，所以更新必须能被 agent 触发。 */
  updatePaths?: { inboxDir: string; outboxDir: string };
  /** Inbox dir for the 记忆池 capture bridge (mpi-memory-ext): the extension drops
   * one candidate JSON per memory here; the main process ingests them into the
   * pool (it is the single writer). */
  memoryInboxDir?: string;
  /** Project name stamped onto captured memories (usually the session cwd name). */
  memoryProject?: string;
  /** Inbox dir for the 定时任务起草 bridge (mpi-schedule-ext): the extension drops
   * one draft JSON per task here; the main process ingests them as **disabled**
   * drafts (it is the single writer of config.json). */
  scheduleInboxDir?: string;
  /** 当前会话的权限档（sandbox / full）—— 扩展据此禁止 agent 自我升权。 */
  schedulePermission?: "sandbox" | "full";
  /** 定时任务的可写路径白名单文件（门禁扩展按它放行项目外写目标）。
   * 只有 automation 会传；交互会话没有这个值，门禁行为完全不变。 */
  gateWriteAllowFile?: string;
  /** Pool dir (file truth source) — the `/memory` command reads it directly. */
  memoryPoolDir?: string;
  /** 端点信息文件（url + token）——扩展每次现读它来调主进程做语义召回。 */
  memoryEndpointFile?: string;
  /** Inbox dir for the channel session bridge (mpi-channel ext): agent-side
   * mpi_channel_* requests land here before main ingests them. */
  channelInboxDir?: string;
  /** 是否给模型提供 `mpi_subagent` 工具（默认 false）。
   * 关闭时扩展不注册工具 → 不进 tool schema → 零上下文成本。 */
  subagentEnabled?: boolean;
  /** Path to <userData>/config.json, exposed to the choice extension as
   * MPI_CHOICE_CONFIG so it can read the current UI language live (same
   * pattern as the gate's mode file). */
  choiceConfigFile?: string;
  /** Path to <userData>/config.json, exposed to the smart-compaction extension as
   * MPI_SMART_COMPACT_CONFIG so it can read the optional `smartCompact` section live. */
  smartCompactConfigFile?: string;
  /** Dir holding per-thread task-mode state files (<uuid>.json), exposed to the
   * task-mode extension as MPI_TASKMODE_DIR; it reads its own thread's file on
   * every turn and injects instructions/spec into the system prompt. */
  taskModeStateDir?: string;
  /** userData 目录，供注入监测扩展落盘（MPI_INJECTION_WATCH_DIR）。
   * 必须显式传：扩展侧没有可靠来源，早先回退到 process.cwd() 把 462 MB 抓包写进了仓库根。 */
  userDataDir?: string;
  /**
   * 凭据注入（P1b，见 docs/CREDENTIALS-VAULT.md §4.2）：只含 `silent` 级凭据的值。
   * **值只能进 env，不得进日志/事件/快照** —— 主进程侧只记录 meta。
   */
  secretEnv?: Record<string, string>;
  /** 与 secretEnv 配套的元信息（变量名 + 引用名 + 用途，**不含值**），序列化后交给扩展渲染提示词。 */
  secretMeta?: SecretEnvMeta[];
  /** 本会话**没注入**的凭据（名字 + 原因，不含值）：让模型能说清「为什么用不了」。 */
  secretBlocked?: SecretBlocked[];
  /** 秘密执行中介（P2）：收件箱/回执箱 + 本会话 id，供 `mpi_secret_run` 工具使用。 */
  secretBroker?: { inboxDir: string; outboxDir: string; threadId: string };
  onEvent: (event: unknown) => void;
  onExtUi: (request: ExtUiRequest) => void;
  onExit: (info: { code: number | null; signal: NodeJS.Signals | null; stderr: string; expected?: boolean }) => void;
  onError?: (err: Error) => void;
}

export interface ExtUiRequest {
  id: string;
  method: string;
  [key: string]: unknown;
}

interface PendingRequest {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  command: string;
}

export class PiBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readonly opts: PiBridgeOptions;
  private readonly pending = new Map<string, PendingRequest>();
  private reqCounter = 0;
  private stderrBuf = "";
  private started = false;
  private exited = false;
  /** Depth of in-flight work (turns + compactions). >0 means killing now can
   * leave a dangling tool call in the session JSONL (upstream #9124). */
  private runDepth = 0;
  /** True once stop() was called; the resulting exit is intentional, not a crash. */
  private stopRequested = false;

  constructor(opts: PiBridgeOptions) {
    this.opts = opts;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    const rt = await resolvePiRuntime(this.opts.piCliPath);
    const args = ["--mode", "rpc"];
    if (this.opts.name) args.push("--name", this.opts.name);
    if (this.opts.sessionFile) args.push("--session", this.opts.sessionFile);
    for (const ext of this.opts.extensions || []) args.push("--extension", ext);
    for (const skill of this.opts.skills || []) args.push("--skill", skill);
    const appendPrompt = (this.opts.appendSystemPrompt || "").trim();
    if (appendPrompt) args.push("--append-system-prompt", appendPrompt);
    const toolFlags = this.opts.toolFlags;
    if (toolFlags?.tools?.length) args.push("--tools", toolFlags.tools.join(","));
    if (toolFlags?.excludeTools?.length) args.push("--exclude-tools", toolFlags.excludeTools.join(","));

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (this.opts.shellInfo) env.MPI_SHELL_INFO = JSON.stringify(this.opts.shellInfo);
    if (this.opts.gateModeFile) env.MPI_GATE_MODE_FILE = this.opts.gateModeFile;
    if (this.opts.todoPaths) {
      env.MPI_TODO_FILE = this.opts.todoPaths.file;
      env.MPI_TODO_INBOX_DIR = this.opts.todoPaths.inboxDir;
      if (this.opts.sessionFile) env.MPI_TODO_SESSION_FILE = this.opts.sessionFile;
    }
    if (this.opts.attachFilePaths) {
      env.MPI_ATTACH_INBOX_DIR = this.opts.attachFilePaths.inboxDir;
      env.MPI_ATTACH_OUTBOX_DIR = this.opts.attachFilePaths.outboxDir;
      env.MPI_ATTACH_CONFIG_FILE = this.opts.attachFilePaths.configFile;
      if (this.opts.sessionFile) env.MPI_ATTACH_SESSION_FILE = this.opts.sessionFile;
    }
    if (this.opts.updatePaths) {
      env.MPI_UPDATE_INBOX_DIR = this.opts.updatePaths.inboxDir;
      env.MPI_UPDATE_OUTBOX_DIR = this.opts.updatePaths.outboxDir;
      // MPI_WORKSPACE_ROOT (which widens the no-approval area past the session cwd)
      // is inherited straight from the app environment — no per-bridge plumbing.
    }
    if (this.opts.gateWriteAllowFile) {
      env.MPI_GATE_WRITE_ALLOW_FILE = this.opts.gateWriteAllowFile;
    }
    if (this.opts.scheduleInboxDir) {
      env.MPI_SCHEDULE_INBOX_DIR = this.opts.scheduleInboxDir;
      env.MPI_SCHEDULE_PERMISSION = this.opts.schedulePermission === 'full' ? 'full' : 'sandbox';
    }
    if (this.opts.memoryInboxDir) {
      env.MPI_MEMORY_INBOX_DIR = this.opts.memoryInboxDir;
      if (this.opts.sessionFile) env.MPI_MEMORY_SESSION_FILE = this.opts.sessionFile;
      if (this.opts.memoryProject) env.MPI_MEMORY_PROJECT = this.opts.memoryProject;
      if (this.opts.memoryPoolDir) env.MPI_MEMORY_POOL_DIR = this.opts.memoryPoolDir;
      if (this.opts.memoryEndpointFile) env.MPI_MEMORY_ENDPOINT_FILE = this.opts.memoryEndpointFile;
      // 记忆模型：设置里选了就用它，没选就走本机 LM Studio（与 mem0 相同）。
      // 交给 memory-model 解析，避免这里和主进程 dream 两套逻辑各写一遍。
      Object.assign(env, memoryModelEnv());
      if (process.env.MPI_MEMORY_EMBED_URL) env.MPI_MEMORY_EMBED_URL = process.env.MPI_MEMORY_EMBED_URL;
    }
    if (this.opts.channelInboxDir) {
      env.MPI_CHANNEL_INBOX_DIR = this.opts.channelInboxDir;
      // The extension derives its thread id from the session file name.
      if (this.opts.sessionFile) env.MPI_CHANNEL_SESSION_FILE = this.opts.sessionFile;
    }
    if (this.opts.choiceConfigFile) env.MPI_CHOICE_CONFIG = this.opts.choiceConfigFile;
    // 子 agent 工具开关：非 1 时扩展不注册 mpi_subagent（不注册 = 不进 schema）。
    env.MPI_SUBAGENT_ENABLED = this.opts.subagentEnabled ? "1" : "0";
    if (this.opts.smartCompactConfigFile) env.MPI_SMART_COMPACT_CONFIG = this.opts.smartCompactConfigFile;
    if (this.opts.taskModeStateDir) env.MPI_TASKMODE_DIR = this.opts.taskModeStateDir;
    if (this.opts.userDataDir) env.MPI_INJECTION_WATCH_DIR = this.opts.userDataDir;
    if (this.opts.secretEnv && Object.keys(this.opts.secretEnv).length > 0) {
      // 值只进子进程环境；meta 只含名称与用途，扩展据此告诉模型有哪些可用。
      Object.assign(env, this.opts.secretEnv);
      env.MPI_SECRET_META = JSON.stringify(this.opts.secretMeta ?? []);
    }
    if (this.opts.secretBlocked && this.opts.secretBlocked.length > 0) {
      // 不可用的凭据也要告诉模型（只给名字与原因），否则它只会说「没有这个凭据」。
      env.MPI_SECRET_BLOCKED = JSON.stringify(this.opts.secretBlocked);
    }
    if (this.opts.secretBroker) {
      // 中介路径（扩展的 mpi_secret_run 用）；注意这里只有目录，没有值。
      env.MPI_SECRET_INBOX_DIR = this.opts.secretBroker.inboxDir;
      env.MPI_SECRET_OUTBOX_DIR = this.opts.secretBroker.outboxDir;
      env.MPI_SECRET_THREAD_ID = this.opts.secretBroker.threadId;
    }

    this.proc = spawn(rt.node, [rt.cli, ...args], {
      cwd: this.opts.cwd,
      env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutDecoder = new StringDecoder("utf8");
    let buf = "";
    this.proc.stdout.on("data", (chunk: Buffer) => {
      buf += stdoutDecoder.write(chunk);
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl === -1) break;
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.length === 0) continue;
        this.handleLine(line);
      }
    });

    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrBuf += chunk.toString("utf8");
      if (this.stderrBuf.length > 64 * 1024) this.stderrBuf = this.stderrBuf.slice(-32 * 1024);
    });

    this.proc.on("error", (err) => {
      this.opts.onError?.(err);
      this.rejectAllPending(err);
    });

    this.proc.on("exit", (code, signal) => {
      this.exited = true;
      // flush decoder
      buf += stdoutDecoder.end();
      if (buf.trim().length > 0) this.handleLine(buf.endsWith("\r") ? buf.slice(0, -1) : buf);
      const stderr = this.stderrBuf.trim();
      const detail = stderr ? `: ${stderr.slice(-4000)}` : "";
      this.rejectAllPending(new Error(`pi process exited (code=${code}, signal=${signal})${detail}`));
      this.opts.onExit({ code, signal, stderr: this.stderrBuf, expected: this.stopRequested });
    });
  }

  private handleLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      // not JSON; ignore stray output
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "response") {
      const id = typeof msg.id === "string" ? msg.id : null;
      if (id && this.pending.has(id)) {
        const p = this.pending.get(id)!;
        this.pending.delete(id);
        if (msg.success === false) p.reject(new Error(msg.error || `${p.command} failed`));
        else p.resolve(msg.data);
      }
      return;
    }

    if (msg.type === "extension_ui_request") {
      this.opts.onExtUi(msg as ExtUiRequest);
      return;
    }

    // Track in-flight work so stopGraceful() can settle before killing.
    if (msg.type === "agent_start" || msg.type === "compaction_start") this.runDepth++;
    else if (msg.type === "agent_settled" || msg.type === "compaction_end") this.runDepth = Math.max(0, this.runDepth - 1);

    // everything else is an agent event
    this.opts.onEvent(msg);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, p] of this.pending) {
      p.reject(err);
      this.pending.delete(id);
    }
  }

  /** Send a command and resolve with its `data` payload. */
  send(command: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.proc || this.exited) {
        reject(new Error("pi bridge is not running"));
        return;
      }
      const id = `r${++this.reqCounter}`;
      this.pending.set(id, { resolve, reject, command });
      const line = JSON.stringify({ id, type: command, ...payload }) + "\n";
      this.proc.stdin.write(line, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  /** Reply to an extension UI dialog request (select/confirm/input/editor). */
  respondExtUi(id: string, payload: Record<string, unknown>): void {
    if (!this.proc || this.exited) return;
    this.proc.stdin.write(JSON.stringify({ type: "extension_ui_response", id, ...payload }) + "\n");
  }

  // ---- convenience wrappers -------------------------------------------------

  prompt(message: string, images?: unknown[]): Promise<unknown> {
    const payload: Record<string, unknown> = { message };
    if (images && images.length) payload.images = images;
    return this.send("prompt", payload);
  }
  /**
   * 把消息投给会话，空闲时立刻起一轮（繁忙时排到回合间隙）。
   *
   * 使用者只有 subagent：子 agent 的结论必须让模型接住并接力，否则整个机制无意义。
   * **不要**拿它做后台任务通知——后台任务要求“不进对话”，详见
   * docs/BACKGROUND-TASKS-DESIGN.md §9.7 第六处修正（RPC 没有真正静默的投递通道，
   * 所以那边干脆不投递）。
   */
  async deliverMessage(message: string): Promise<unknown> {
    if (this.hasActiveRun) return this.steer(message);
    try {
      return await this.prompt(message);
    } catch (e) {
      // 竞争：判断时还空闲，发送瞬间已开工。退成 steer，至少不丢消息。
      if (String((e as Error)?.message || e).includes("streaming")) return this.steer(message);
      throw e;
    }
  }
  steer(message: string, images?: unknown[]): Promise<unknown> {
    const payload: Record<string, unknown> = { message };
    if (images && images.length) payload.images = images;
    return this.send("steer", payload);
  }
  followUp(message: string, images?: unknown[]): Promise<unknown> {
    const payload: Record<string, unknown> = { message };
    if (images && images.length) payload.images = images;
    return this.send("follow_up", payload);
  }
  abort(): Promise<unknown> {
    return this.send("abort");
  }
  /** Manually compact the conversation context (same as /compact in the TUI).
   * Resolves with { summary, firstKeptEntryId, tokensBefore, estimatedTokensAfter, ... }. */
  compact(customInstructions?: string): Promise<unknown> {
    return this.send("compact", customInstructions ? { customInstructions } : {});
  }
  getState(): Promise<unknown> {
    return this.send("get_state");
  }
  getMessages(): Promise<unknown> {
    return this.send("get_messages");
  }
  getEntries(since?: string): Promise<unknown> {
    return this.send("get_entries", since ? { since } : {});
  }
  /** Native RPC fork: branch BEFORE a previous user message; resolves {text, cancelled}.
   * `text` is the forked-from prompt (prefill it in the editor, like TUI /fork). */
  fork(entryId: string): Promise<unknown> {
    return this.send("fork", { entryId });
  }
  /** Native RPC clone: duplicate the current active branch into a new session file. Resolves {cancelled}. */
  clone(): Promise<unknown> {
    return this.send("clone");
  }
  setModel(provider: string, modelId: string): Promise<unknown> {
    return this.send("set_model", { provider, modelId });
  }
  getAvailableModels(): Promise<unknown> {
    return this.send("get_available_models");
  }
  async refreshModels(): Promise<unknown> {
    await this.prompt("/mpi-refresh-models");
    return this.getAvailableModels();
  }
  setThinkingLevel(level: string): Promise<unknown> {
    return this.send("set_thinking_level", { level });
  }
  getAvailableThinkingLevels(): Promise<unknown> {
    return this.send("get_available_thinking_levels");
  }
  newSession(parentSession?: string): Promise<unknown> {
    return this.send("new_session", parentSession ? { parentSession } : {});
  }
  switchSession(sessionPath: string): Promise<unknown> {
    return this.send("switch_session", { sessionPath });
  }
  setSessionName(name: string): Promise<unknown> {
    return this.send("set_session_name", { name });
  }
  getCommands(): Promise<unknown> {
    return this.send("get_commands");
  }
  getSessionStats(): Promise<unknown> {
    return this.send("get_session_stats");
  }

  stop(): void {
    if (!this.proc || this.exited) return;
    this.stopRequested = true;
    try {
      this.proc.kill();
    } catch {
      /* ignore */
    }
  }

  /** Graceful stop: when a turn or compaction is in flight, ask pi to abort and
   * wait (bounded) for it to settle so the aborted tool result gets persisted
   * before we kill — a hard SIGKILL mid-tool-run leaves a dangling tool call in
   * the session JSONL that corrupts context on resume (upstream #9124). Idle
   * bridges resolve immediately. */
  stopGraceful(timeoutMs = 4000): Promise<void> {
    if (!this.proc || this.exited) return Promise.resolve();
    if (this.runDepth === 0) {
      this.stop();
      return Promise.resolve();
    }
    try {
      void this.send("abort").catch(() => {});
    } catch {
      /* ignore */
    }
    const startedAt = Date.now();
    return new Promise((resolve) => {
      const finish = () => {
        if (this.proc && !this.exited) this.stop();
        resolve();
      };
      const check = () => {
        if (this.runDepth === 0 || this.exited || Date.now() - startedAt >= timeoutMs) return finish();
        setTimeout(check, 150);
      };
      check();
    });
  }

  get hasActiveRun(): boolean {
    return !!this.proc && !this.exited && this.runDepth > 0;
  }

  get running(): boolean {
    return !!this.proc && !this.exited;
  }

  get cwd(): string {
    return this.opts.cwd;
  }
}
