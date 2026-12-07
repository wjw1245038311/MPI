/**
 * 「这个工具是不是卡住了」的判定（纯函数，node 测试可直接 import）。
 *
 * 为什么要单独一层：pi 的 bash 工具**默认没有超时**（`timeout` 参数写着 "no default timeout"），
 * 一条挂住的命令会一直显示「运行中」，界面上没有任何东西区分「在编译一个 9 分钟的大工程」
 * 和「在等一个永远不会退出的进程」。用户只能靠猜，猜错了才知道该点停止。
 *
 * 这里只做一件事：把已有的时间戳变成一个**能解释的**状态。判定标准是「有没有新输出」，
 * 而不是「跑了多久」——长任务本身不是问题，**没有任何反馈**才是问题。
 */

/** 无输出到这个时长就提示（毫秒）。低于此值属于正常：多数命令本来就有静默期。 */
export const SILENT_HINT_MS = 45_000;
/** 静默到这个时长，明确升级为「疑似挂住」并给出停止入口。 */
export const SILENT_SUSPECT_MS = 120_000;

export interface ToolRunTimings {
  running?: boolean;
  completed?: boolean;
  isError?: boolean;
  startedAt?: number;
  endedAt?: number;
  /** 最近一次收到输出增量的时刻（store 在 tool_execution_update 里写）。 */
  lastOutputAt?: number;
}

export type ToolProgressPhase = "none" | "running" | "silent" | "suspect";

export interface ToolProgress {
  /** none = 不该显示进度（没开始或已结束）。 */
  phase: ToolProgressPhase;
  elapsedMs: number;
  /** 距最后一次新增输出的时长；从未收到输出时为 undefined（用 startedAt 兜底）。 */
  silentMs?: number;
  /** 从没输出过一个字节——比「停了」更强的信号，文案要分开。 */
  neverProduced: boolean;
}

/**
 * 判定一次工具调用的进度状态。`now` 由调用方给（组件自己每秒 tick 一次），
 * 本函数不读时钟——否则单测没法跑，界面也没法保持纯渲染。
 */
export function toolProgress(run: ToolRunTimings | undefined, now: number): ToolProgress {
  const none: ToolProgress = { phase: "none", elapsedMs: 0, neverProduced: false };
  if (!run || run.completed === true || run.isError === true || !run.running) return none;
  if (!run.startedAt) return none;

  const elapsedMs = Math.max(0, now - run.startedAt);
  // 没有 lastOutputAt 的旧会话/旧数据：只能用 startedAt 当「最后一次有动静」的时刻，
  // 效果是「跑了多久就算静默多久」——偏保守，不会漏报，只会早报。
  const lastSeen = run.lastOutputAt ?? run.startedAt;
  const silentMs = Math.max(0, now - lastSeen);
  const neverProduced = run.lastOutputAt === undefined;

  if (silentMs >= SILENT_SUSPECT_MS) return { phase: "suspect", elapsedMs, silentMs, neverProduced };
  if (silentMs >= SILENT_HINT_MS) return { phase: "silent", elapsedMs, silentMs, neverProduced };
  return { phase: "running", elapsedMs, silentMs, neverProduced };
}

/**
 * `59s` / `1m03s` / `2h05m`。与 thinking-indicator 的 formatElapsed 同一读法，
 * 但工具可能跑到小时级（构建 + 下载），所以补了小时档。
 */
export function formatToolElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}h${mm}m` : `${minutes}m${ss}s`;
}

export interface ToolProgressCopy {
  label: string;
  /** 空字符串 = 不显示第二行。 */
  hint: string;
}

/** 界面文案。放在纯函数里是为了能单测（这条线以前没有文案，所以没有约定）。 */
export function toolProgressCopy(progress: ToolProgress, language: "en" | "zh"): ToolProgressCopy {
  const zh = language === "zh";
  const elapsed = formatToolElapsed(progress.elapsedMs);
  if (progress.phase === "running" || progress.phase === "none") {
    return { label: elapsed, hint: "" };
  }
  const silent = progress.silentMs !== undefined ? formatToolElapsed(progress.silentMs) : elapsed;
  // 「一个字节都没吐」比「中途停了」信号更强（典型：在等交互输入、连上就挂），
  // 所以它不受 suspect 阀值限制，到提醒阶段就用这句；两者的区别对用户是真的。
  if (progress.neverProduced) {
    return {
      label: elapsed,
      hint:
        progress.phase === "suspect"
          ? zh
            ? `已运行 ${elapsed}，还没有任何输出 —— 可能在等输入或已挂住，可停止本轮`
            : `Running for ${elapsed} with no output yet — it may be waiting for input or hung; you can stop this turn`
          : zh
            ? `已运行 ${elapsed}，还没有任何输出`
            : `Running for ${elapsed} with no output yet`,
    };
  }
  if (progress.phase === "silent") {
    return {
      label: elapsed,
      hint: zh ? `已 ${silent} 没有新输出` : `No new output for ${silent}`,
    };
  }
  // suspect：给出「为什么可疑」和「现在能做什么」，不写「出错了」（我们并不知道）。
  return {
    label: elapsed,
    hint: zh
      ? `已 ${silent} 没有新输出 —— 如果它在等一个不会来的东西，可停止本轮`
      : `No new output for ${silent} — if it is waiting on something that will not arrive, you can stop this turn`,
  };
}
