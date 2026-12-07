/**
 * subagent（子 agent）运行时：spawn 独立 pi 进程，跑完即退，只回传最终结论。
 *
 * 与 background-monitor 的关系：
 * - 同构：都用「主进程持有全局表 + spawn 子进程」的形态。
 * - 不同：子 agent 绑父会话的**一轮**，不跨会话、不落盘、结果进对话。
 *
 * 权限门继承（已实测，见 scripts/probe-subagent-gate.mjs）：
 *   传 `--extension <权限门>` + 继承 `MPI_GATE_MODE_FILE` 即可。
 *   `--mode json -p` 不传 uiContext，runner 回落到 noOpUIContext，
 *   `select()` 返回 undefined → 权限门判定为拒绝（fail closed）。
 *   所以子 agent 在 sandbox/strict 档下做不了需要确认的写操作，这是设计内行为。
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { SubagentInfo } from "../renderer/src/lib/types";
import { resolvePiRuntime } from "./pi-bridge";

/** 子 agent 的状态。 */
export type SubagentStatus = SubagentInfo["status"];

/** 对外暴露的子 agent 信息（渲染层卡片用）。定义在 renderer lib/types.ts，两边共用。 */
export type { SubagentInfo };

export interface RunSubagentOptions {
  threadId: string;
  toolCallId: string;
  agent?: string;
  task: string;
  /** 工作目录；默认取父会话 cwd。 */
  cwd: string;
  /** 权限门扩展的绝对路径。 */
  gateExtension: string;
  /** 父会话的权限档文件（MPI_GATE_MODE_FILE）。 */
  gateModeFile: string;
  /** 显式模型（`provider/modelId`）；不给则继承父进程环境。 */
  model?: string;
  /** 追加的 system prompt（agent 定义的正文）。 */
  systemPrompt?: string;
  /** 工具白名单（逗号分隔）；不给则继承默认。 */
  tools?: string[];
  /** 并发上限；默认 3，上限 10。 */
  maxConcurrent?: number;
  /** 进度回调：每次有新输出时调用（卡片刷新）。 */
  onUpdate?: (info: SubagentInfo) => void;
  /** 中止信号。 */
  signal?: AbortSignal;
}

/** 并发上限：每个子进程 100–300 MB，不设限会拖垮机器。 */
/** 并发上限默认值；实际值由调用方从配置传入（`subagentMaxConcurrent`）。 */
const MAX_CONCURRENT_DEFAULT = 3;
/** 结果长度上限：避免子 agent 的长报告把父上下文撑爆。 */
const MAX_RESULT_CHARS = 8000;
/** 中止时 SIGTERM 发完等多久再 SIGKILL。 */
const KILL_GRACE_MS = 5000;

type RunningEntry = { info: SubagentInfo; proc: ReturnType<typeof spawn> | null };

const running = new Map<string, RunningEntry>();

/** 当前正在跑的子 agent 数量。 */
export function runningSubagentCount(): number {
  return running.size;
}

/** 停止某会话派生的全部子 agent（父会话被中断/关闭时调用）。 */
export function stopSubagentsForThread(threadId: string): string[] {
  const stopped: string[] = [];
  for (const [id, entry] of running) {
    if (entry.info.threadId !== threadId) continue;
    // 占位阶段（proc 尚未诞生）没有进程可杀，但也要从表里挤掉：
    // 它的 await 还没回来，靠里面的占用检查会直接返回失败，不会真的 spawn。
    if (!entry.proc) {
      entry.info.status = "aborted";
      running.delete(id);
      continue;
    }
    try {
      entry.proc.kill("SIGTERM");
      stopped.push(id);
    } catch {
      /* ignore */
    }
  }
  return stopped;
}

/** 应用退出兜底：杀光所有子 agent，避免孤儿。 */
export function stopAllSubagents(): void {
  for (const entry of running.values()) {
    if (!entry.proc) continue;
    try {
      entry.proc.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  running.clear();
}

/** 从 pi 的 JSONL 事件里累计信息。 */
function consumeEvent(info: SubagentInfo, ev: any): boolean {
  if (!ev || ev.type !== "message_end" || !ev.message) return false;
  const msg = ev.message;
  if (msg.role === "assistant") {
    info.turns += 1;
    const usage = msg.usage;
    if (usage) {
      info.tokens += (usage.input ?? 0) + (usage.output ?? 0);
    }
    // 只在真的有文本时刷新 lastLine，避免把纯 tool_call 当成"输出"。
    const texts: string[] = [];
    if (typeof msg.content === "string") texts.push(msg.content);
    else if (Array.isArray(msg.content)) {
      for (const c of msg.content) if (c?.type === "text" && c.text) texts.push(c.text);
    }
    const joined = texts.join(" ").trim();
    if (joined) info.lastLine = joined.split("\n")[0].slice(0, 120);
    return true;
  }
  if (msg.role === "toolResult") {
    // 工具结果也刷新一下，让卡片知道"还在动"。
    info.lastLine = `工具 ${msg.toolName || ""} 完成`.trim();
    return true;
  }
  return false;
}

/** 取最后一条 assistant 的文本（官方 `getFinalOutput` 的做法）。 */
function finalOutputOf(messages: any[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== "assistant") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      for (const c of msg.content) if (c?.type === "text" && c.text) return c.text;
    }
  }
  return "";
}

/**
 * 跑一个子 agent，resolve 时的 info 已是终态。
 *
 * 不抛异常：失败也 resolve（带 status/error），让调用方统一组装工具结果。
 */
export async function runSubagent(opts: RunSubagentOptions): Promise<SubagentInfo> {
  const id = `sa-${randomUUID().slice(0, 8)}`;
  const info: SubagentInfo = {
    id,
    threadId: opts.threadId,
    toolCallId: opts.toolCallId,
    agent: opts.agent || "default",
    task: opts.task,
    status: "running",
    startedAt: Date.now(),
    turns: 0,
    tokens: 0,
    lastLine: "",
  };

  // 上限可配（设置页），默认 3。每个子进程 100–300MB，所以上限不给无上限。
  const maxConcurrent = Math.max(1, Math.min(10, opts.maxConcurrent ?? MAX_CONCURRENT_DEFAULT));
  if (running.size >= maxConcurrent) {
    info.status = "failed";
    info.error = `已达并发上限 ${maxConcurrent}，请等已有子 agent 结束后再派`;
    info.endedAt = Date.now();
    return info;
  }

  // 先占位再 await：pi 的 executeToolCalls 用 Promise.all 并行执行同一批工具调用，
  // 若检查在 await 之前、登记在 await 之后，并行进来的 N 个调用会全部通过检查，
  // 上限形同虚设。这里同步占一个位置， spawn 失败或抛错时务必释放。
  running.set(id, { info, proc: null });
  const releaseSlot = () => running.delete(id);

  let rt: Awaited<ReturnType<typeof resolvePiRuntime>>;
  try {
    rt = await resolvePiRuntime();
  } catch (e) {
    releaseSlot();
    info.status = "failed";
    info.error = `找不到 pi 运行时：${e instanceof Error ? e.message : String(e)}`;
    info.endedAt = Date.now();
    return info;
  }
  const args = [
    rt.cli,
    "--mode", "json",
    "-p",
    "--no-session",
    "--extension", opts.gateExtension,
    // 禁止嵌套：子进程里这个环境变量非空，扩展据此不注册 mpi_subagent。
    // 不做防护的话，一个子 agent 可以无限递归 spawn，瞬间吃光内存。
    "--append-system-prompt", opts.systemPrompt || "你是一个专注的子任务执行者。完成即停，只输出结论。",
  ];
  if (opts.model) args.push("--model", opts.model);
  if (opts.tools?.length) args.push("--tools", opts.tools.join(","));
  args.push(`Task: ${opts.task}`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // 权限门继承的关键：指向父会话的 mode 文件。门每次工具调用重读，
    // 所以父会话中途改档，子 agent 立刻跟随。
    MPI_GATE_MODE_FILE: opts.gateModeFile,
    // 嵌套防护：非 0 时扩展不注册 mpi_subagent。
    MPI_SUBAGENT_DEPTH: "1",
    TMPDIR: process.env.TMPDIR || tmpdir(),
  };

  return await new Promise<SubagentInfo>((resolve) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(rt.node, args, {
        cwd: opts.cwd,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      releaseSlot();
      info.status = "failed";
      info.error = `启动失败：${e instanceof Error ? e.message : String(e)}`;
      info.endedAt = Date.now();
      resolve(info);
      return;
    }

    // 占位阶段 proc 是假的，这里补上真句柄；不新增条目（占位已在）。
    running.set(id, { info, proc });

    const messages: any[] = [];
    let buffer = "";
    let stderr = "";
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const finish = (status: SubagentStatus, extra?: { error?: string; exitCode?: number | null }) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener("abort", onAbort);
      running.delete(id);
      // 一旦被中止过，终态就不能再被改回去：中止后子进程可能以 exit 0 退出，
      // 那不代表任务成功（是 SIGTERM 让它停的）。
      const wasAborted = info.status === "aborted";
      info.status = wasAborted ? "aborted" : status;
      info.endedAt = Date.now();
      if (extra?.error && !wasAborted) info.error = extra.error;
      if (extra?.exitCode !== undefined) info.exitCode = extra.exitCode;
      if (info.status === "completed") {
        const out = finalOutputOf(messages);
        if (out.length > MAX_RESULT_CHARS) {
          info.result = `${out.slice(0, MAX_RESULT_CHARS)}\n\n…（输出过长被截断，共 ${out.length} 字）`;
        } else {
          info.result = out;
        }
      }
      resolve(info);
    };

    const onAbort = () => {
      if (settled) return;
      // ★ 先置 aborted 再 kill：Windows 上 SIGTERM 常常让子进程「正常退出」(exit 0)，
      // 若先 kill 再标记，close 事件可能在标记之前就跑完，于是被当成 completed。
      // 这就是「中止后状态是 completed」那个间歇性失败的根因。
      info.status = "aborted";
      try {
        proc.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      killTimer = setTimeout(() => {
        if (settled) return;
        try {
          proc.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, KILL_GRACE_MS);
      // 不在这里 finish：让 close 事件走正常收尾（它看到 aborted 会保持该状态）。
    };

    if (opts.signal?.aborted) {
      finish("aborted", { error: "启动前已被中止" });
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    proc.stdout?.on("data", (data: Buffer) => {
      const lines = data.toString().split("\n");
      lines[0] = buffer + lines[0];
      buffer = lines.pop() || "";
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        try {
          const ev = JSON.parse(t);
          if (ev?.type === "message_end" && ev.message) messages.push(ev.message);
          if (consumeEvent(info, ev)) opts.onUpdate?.({ ...info });
        } catch {
          /* 非 JSON 行忽略 */
        }
      }
    });

    proc.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString();
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });

    proc.on("error", (e) => {
      finish(info.status === "aborted" ? "aborted" : "failed", {
        error: `进程错误：${e.message}`,
      });
    });

    proc.on("close", (code) => {
      if (settled) return;
      if (info.status === "aborted") {
        finish("aborted", { exitCode: code });
        return;
      }
      if (code === 0) {
        finish("completed", { exitCode: code });
      } else {
        // 把 stderr 尾部带上：模型/网络/扩展错误都在这里。
        const tail = stderr.trim().split("\n").slice(-6).join("\n");
        finish("failed", {
          exitCode: code,
          error: tail || `退出码 ${code}`,
        });
      }
    });
  });
}
