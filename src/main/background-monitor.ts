/**
 * 全局后台 shell 任务注册表（供渲染层的长任务面板显示）。
 *
 * 与 transfer-monitor.ts 同构：单一 Map + 节流广播 + 快照；不同点在于这里
 * 真正 spawn 子进程、收集输出、支持单独 kill。任务归主进程所有，不随 pi
 * 会话切换而销毁——这就是「同时开两个对话、切走不打断后台下载」的前提。
 *
 * 设计约束：
 * - spawn / kill 通过 deps 注入，单测用假实现，不真起进程。
 * - 输出落 userData 临时区，面板只拿到最近 N 行与文件路径，不把大输出塞进 IPC。
 * - expectedSeconds 只用于面板的「预计」进度条，到点不杀任务（非超时机制）。
 */

import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { BackgroundTaskInfo } from "../renderer/src/lib/types";
import type { ResolvedShell } from "./shell-resolver";

export type { BackgroundTaskInfo };

/** 进程启动结果：由注入的 spawn 实现提供。 */
export interface SpawnedProcess {
  pid?: number;
  stdout?: AsyncIterable<Uint8Array | string>;
  stderr?: AsyncIterable<Uint8Array | string>;
  /** 等待进程结束，返回退出码（被信号终止可为 null）。 */
  wait: () => Promise<number | null>;
  /** 终止进程及其子进程树。 */
  kill: () => void;
}

export interface BackgroundDeps {
  spawn: (command: string, cwd: string, outputFile: string) => SpawnedProcess;
  /** 任务输出文件的目录（userData/background-tasks）。 */
  outputDir: string;
  now?: () => number;
  /** 监控 tick 间隔（毫秒）；默认 15s，测试可调小。 */
  watchTickMs?: number;
  /** 任务自然结束时回调（完成或失败）；用户主动停止不走这里。 */
  onFinish?: (info: BackgroundTaskInfo) => void;
  /**
   * 到 `timeoutSeconds` 时回调（任务**已被终止**，调用发生在终止之后）。
   *
   * 只有这一种跑中事件。设计对齐 Claude Code：跑中不播报任何进度，
   * 只在「模型自己声明的时限」到点时终止并告知，由模型决定是否用更长
   * 时限重开。心跳 / 慢 / 静默三类播报已删除——桌面端用户就在现场，
   * 过程可见性交给任务面板，对话不该被周期消息插队。
   */
  onTimeout?: (info: BackgroundTaskInfo, details: BackgroundTimeout) => void;
}

/** 超时事件的载荷。 */
export interface BackgroundTimeout {
  /** 已运行秒数。 */
  elapsedSec: number;
  /** 模型声明的时限（秒）。 */
  limitSec: number;
  /** 用于给模型看最后几行输出（最多 3 行）。 */
  tail: string[];
}

interface Entry {
  info: BackgroundTaskInfo;
  proc: SpawnedProcess;
  streamDone: Promise<void>;
  lastEmitAt: number;
}
const EMIT_INTERVAL_MS = 500;
const MAX_RECENT_LINES = 50;

const entries = new Map<string, Entry>();
let seq = 0;
let emit: ((list: BackgroundTaskInfo[]) => void) | null = null;
let deps: BackgroundDeps | null = null;
let lastGlobalEmitAt = 0;

/** 由 ipc.ts 在渲染层通道就绪后接入。 */
export function setBackgroundBroadcaster(fn: ((list: BackgroundTaskInfo[]) => void) | null): void {
  emit = fn;
}

/** 注入进程启动依赖（应用启动时一次；单测里替换为假实现）。 */
export function configureBackgroundTasks(next: BackgroundDeps): void {
  deps = next;
  if (next.outputDir) mkdirSync(next.outputDir, { recursive: true });
}

/**
 * 用与模型一致的 shell 启动后台命令，返回符合 SpawnedProcess 的句柄。
 * Git Bash 走 `bash -c`，PowerShell 走 `-NoProfile -NonInteractive -Command`。
 * kill 在 Windows 上用 `taskkill /f /t` 杀整棵进程树，POSIX 用进程组负 pid。
 */
export function spawnWithShell(shell: ResolvedShell, command: string, cwd: string): SpawnedProcess {
  const isBash = shell.kind === "bash";
  const args = isBash
    ? ["-c", command]
    : ["-NoProfile", "-NonInteractive", "-Command", command];
  const child = spawn(shell.path, args, {
    cwd,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const toIterable = (s: typeof child.stdout): AsyncIterable<Uint8Array | string> =>
    s as unknown as AsyncIterable<Uint8Array | string>;
  return {
    pid: child.pid,
    stdout: toIterable(child.stdout),
    stderr: toIterable(child.stderr),
    wait: () =>
      new Promise<number | null>((resolve) => {
        child.once("close", (code) => resolve(code));
        child.once("error", () => resolve(null));
      }),
    kill: () => {
      if (child.pid == null) return;
      if (process.platform === "win32") {
        try {
          spawn("taskkill", ["/f", "/t", "/pid", String(child.pid)], { windowsHide: true, stdio: "ignore" });
        } catch {
          child.kill();
        }
      } else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      }
    },
  };
}

function snapshot(): BackgroundTaskInfo[] {
  return [...entries.values()].map((e) => ({ ...e.info, recentLines: [...e.info.recentLines] }));
}

/** 往输出日志追一行 # 标记（头尾事件）；失败不影响任务本身。 */
function markLog(entry: Entry, line: string): void {
  try {
    appendFileSync(entry.info.outputFile, `${line}\n`);
  } catch (e) {
    console.error("[background] 写日志标记失败:", e);
  }
}

function broadcast(force = false): void {
  if (!emit) return;
  const now = Date.now();
  if (!force && now - lastGlobalEmitAt < EMIT_INTERVAL_MS) return;
  lastGlobalEmitAt = now;
  try {
    emit(snapshot());
  } catch (e) {
    console.error("[background] broadcast failed:", e);
  }
}

export interface BeginBackgroundOptions {
  /** 可选：由发起方（扩展）生成的 id，保证模型侧 task_id 与主注册表一致。 */
  id?: string;
  threadId: string;
  cwd: string;
  sessionLabel: string;
  command: string;
  description?: string;
  expectedSeconds?: number;
  /** 硬超时（秒）：到点终止进程。不设则不限时。 */
  timeoutSeconds?: number;
}

/** 启动一个后台任务，立即返回任务 id。进程生命周期由本模块持有。 */
export function beginBackground(opts: BeginBackgroundOptions): string {
  if (!deps) throw new Error("[background] 未配置进程启动依赖");
  const now = deps.now?.() ?? Date.now();
  const id = opts.id || `b${++seq}`;
  const outputFile = join(deps.outputDir, `${id}.log`);
  const fd = openSync(outputFile, "w");
  try {
    // 日志只存头尾标记与进程输出。命令源码不写进来：它已经在任务元数据/面板里，
    // 写进来只会让日志看起来像程序自己 print 了脚本内容，读日志时误判。
    writeSync(fd, `# started ${new Date(now).toISOString()}\n`);
  } finally {
    closeSync(fd);
  }

  const info: BackgroundTaskInfo = {
    id,
    threadId: opts.threadId,
    cwd: opts.cwd,
    label: opts.description || opts.command.split(/\r?\n/)[0].slice(0, 80) || "后台任务",
    sessionLabel: opts.sessionLabel,
    command: opts.command,
    ...(opts.description ? { description: opts.description } : {}),
    startedAt: now,
    ...(Number.isFinite(opts.expectedSeconds) ? { expectedSeconds: opts.expectedSeconds } : {}),
    ...(Number.isFinite(opts.timeoutSeconds) ? { timeoutSeconds: opts.timeoutSeconds } : {}),
    status: "running",
    outputFile,
    recentLines: [],
    bytes: 0,
  };

  const proc = deps.spawn(opts.command, opts.cwd, outputFile);
  const entry: Entry = {
    info,
    proc,
    streamDone: Promise.resolve(),
    lastEmitAt: now,
  };
  entries.set(id, entry);

  // 收集 stdout/stderr：追加到文件 + 维护最近 N 行 + 统计字节。
  const consume = async (stream?: AsyncIterable<Uint8Array | string>): Promise<void> => {
    if (!stream) return;
    let pending = "";
    for await (const chunk of stream) {
      const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      try {
        appendFileSync(outputFile, text);
      } catch (e) {
        console.error("[background] 写输出文件失败:", e);
      }
      entry.info.bytes += Buffer.byteLength(text, "utf8");
      pending += text;
      let nl: number;
      while ((nl = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, nl).replace(/\r$/, "");
        pending = pending.slice(nl + 1);
        if (line.trim()) {
          entry.info.recentLines.push(line);
          if (entry.info.recentLines.length > MAX_RECENT_LINES) entry.info.recentLines.shift();
        }
      }
      broadcast();
    }
    if (pending.trim()) {
      entry.info.recentLines.push(pending.replace(/\r$/, ""));
      if (entry.info.recentLines.length > MAX_RECENT_LINES) entry.info.recentLines.shift();
    }
  };
  entry.streamDone = Promise.all([consume(proc.stdout), consume(proc.stderr)]).then(() => undefined);

  // 进程自然结束 → 落终态；被 stop 标记为 stopped 时不覆盖。
  void proc.wait().then(async (code) => {
    await entry.streamDone;
    if (entry.info.status !== "running") return;
    entry.info.endedAt = deps!.now?.() ?? Date.now();
    entry.info.exitCode = code ?? undefined;
    entry.info.status = code === 0 ? "completed" : "failed";
    markLog(entry, `# ${entry.info.status} exit=${code ?? "null"} at ${new Date(entry.info.endedAt).toISOString()}`);
    broadcast(true);
    // 自然结束（完成/失败）通知宿主：面板已更新，但模型也需要知道结果。
    try {
      deps?.onFinish?.({ ...entry.info, recentLines: [...entry.info.recentLines] });
    } catch (e) {
      console.error("[background] onFinish 回调失败:", e);
    }
  });

  startWatch(entry);
  broadcast(true);
  return id;
}

/** 停止单个任务：先标记 status，再 kill 进程树，避免 wait() 把它写成 failed。 */
export function stopBackground(id: string): boolean {
  const entry = entries.get(id);
  if (!entry || entry.info.status !== "running") return false;
  entry.info.status = "stopped";
  entry.info.endedAt = deps?.now?.() ?? Date.now();
  // 日志自身要能分辨「用户停止」与「脚本崩溃」——否则面板一关就无从复盘。
  markLog(
    entry,
    `# stopped by user at ${new Date(entry.info.endedAt).toISOString()} (elapsed ${Math.round(
      (entry.info.endedAt - entry.info.startedAt) / 1000,
    )}s)`,
  );
  try {
    entry.proc.kill();
  } catch (e) {
    console.error("[background] kill failed:", e);
  }
  broadcast(true);
  return true;
}

/** 停止某会话的全部任务（保留给将来的会话清理策略使用）。 */
export function stopBackgroundForThread(threadId: string): string[] {
  const stopped: string[] = [];
  for (const entry of entries.values()) {
    if (entry.info.threadId === threadId && entry.info.status === "running") {
      if (stopBackground(entry.info.id)) stopped.push(entry.info.id);
    }
  }
  return stopped;
}

/** 停止所有任务（应用退出时兜底，避免孤儿进程）。 */export function stopAllBackground(): void {
  for (const id of entries.keys()) stopBackground(id);
}

/** 当前快照（含已完成，供面板显示全部与迟到订阅者补齐）。 */
export function getBackgroundTasks(): BackgroundTaskInfo[] {
  return snapshot();
}

/**
 * 跑中监控：只剩一件事——到 `timeoutSeconds` 时终止并告知。
 *
 * 为什么不报进度（对齐 Claude Code，`tools-reference` 原文）：
 * - 「In a session that runs unattended … background commands have a time limit.
 *   A local session you work in from a terminal, the desktop app, or the VS Code
 *   extension has no time limit on background commands.」——桌面端不设默认时限是
 *   因为用户就在现场，随时能看到面板、随时能点停止；跑中播报反会插队对话。
 * - 时限的语义是「模型自己声明的承诺」（Claude 的 `timeout` 参数），所以只有
 *   `timeoutSeconds` 被显式设过才会触发。
 *
 * 唯一例外也会告知而不是默默杀掉：先 stop 再回调，让模型知道“没跑完”。
 */
function startWatch(entry: Entry): void {
  const limit = entry.info.timeoutSeconds;
  // 没声明时限就不必起定时器：这部分完全不会触发，起一个只会白白消耗 tick。
  if (!limit) return;

  const tick = (): void => {
    if (entry.info.status !== "running") {
      clearInterval(timer);
      return;
    }
    const now = deps?.now?.() ?? Date.now();
    const elapsedSec = Math.round((now - entry.info.startedAt) / 1000);
    if (elapsedSec < limit) return;

    // 先终止再回调：与 Claude 的 stop notice 语义一致（告知的是「已被停」，
    // 不是「快到期了」）。先 stop 还能保证回调方看到的 status 已是终态。
    stopBackground(entry.info.id);
    clearInterval(timer);
    try {
      deps?.onTimeout?.(
        { ...entry.info, recentLines: [...entry.info.recentLines] },
        { elapsedSec, limitSec: limit, tail: entry.info.recentLines.slice(-3) },
      );
    } catch (e) {
      console.error("[background] onTimeout 回调失败:", e);
    }
  };

  const timer = setInterval(tick, deps?.watchTickMs ?? 15_000);
  // 不要让定时器阻止进程退出（应用关闭时不该被它挂着）。
  if (typeof timer === "object" && timer && "unref" in timer) timer.unref();
}
