/**
 * 「工具跑很久 / 卡住」的可见性。两半都要测：
 *  1. lib/tool-progress.ts 的判定与文案（纯函数）；
 *  2. store 只在**真有新输出**时推进 lastOutputAt —— 这一条错了，上面那半永远不会触发。
 */
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("./electron-stub-loader.mjs", import.meta.url));

const { toolProgress, toolProgressCopy, formatToolElapsed, SILENT_HINT_MS, SILENT_SUSPECT_MS } = await import(
  "../src/renderer/src/lib/tool-progress.ts"
);

const T0 = 1_700_000_000_000;
const s = (n) => n * 1000;

// --- 1. 不显示进度的情况 ---------------------------------------------------
assert.equal(toolProgress(undefined, T0).phase, "none");
assert.equal(toolProgress({ running: false, startedAt: T0 }, T0).phase, "none", "未开始/已结束不显示");
assert.equal(toolProgress({ running: true, completed: true, startedAt: T0 }, T0).phase, "none", "已结束优先于 running 残留");
assert.equal(toolProgress({ running: true, isError: true, startedAt: T0 }, T0).phase, "none", "报错走报错样式，不叠暂停提示");
assert.equal(toolProgress({ running: true }, T0).phase, "none", "没有时间戳就不能编造一个");

// --- 2. 静默阈值：按「距最后一次新输出」，不是按跑了多久 -----------------
const running = (elapsedS, silentS) =>
  toolProgress({ running: true, startedAt: T0, lastOutputAt: T0 + s(elapsedS - silentS) }, T0 + s(elapsedS));

assert.equal(running(10, 10).phase, "running", "10s 有输出不算静默");
assert.equal(running(300, 30).phase, "running", "跑了 5 分钟但 30s 前还在输出 → 正常长任务，不打扰");
assert.equal(running(60, SILENT_HINT_MS / 1000).phase, "silent");
assert.equal(running(600, SILENT_SUSPECT_MS / 1000 - 1).phase, "silent", "差一秒不算疑似挂住");
assert.equal(running(600, SILENT_SUSPECT_MS / 1000).phase, "suspect");

// 从未输出过：没有 lastOutputAt 时用 startedAt 兜底（宁可早报，不可漏报）
const never = toolProgress({ running: true, startedAt: T0 }, T0 + s(60));
assert.equal(never.phase, "silent");
assert.equal(never.neverProduced, true, "「一个字节都没吐」要能单独区分出来");
assert.equal(never.silentMs, s(60));

// --- 3. 时长格式 ----------------------------------------------------------
assert.equal(formatToolElapsed(s(0)), "0s");
assert.equal(formatToolElapsed(s(59)), "59s");
assert.equal(formatToolElapsed(s(60)), "1m00s");
assert.equal(formatToolElapsed(s(95)), "1m35s");
assert.equal(formatToolElapsed(s(3600 + 300)), "1h05m", "小时级（构建/下载真的会到）");
assert.equal(formatToolElapsed(-1000), "0s", "时钟回跳不能显示负数");

// --- 4. 文案：running 不占第二行，suspect 要给出下一步 ----------------------
assert.equal(toolProgressCopy(running(30, 30), "zh").hint, "", "正常执行时不多一行");
assert.equal(toolProgressCopy(running(30, 30), "zh").label, "30s");
const silentCopy = toolProgressCopy(running(90, 50), "zh");
assert.match(silentCopy.hint, /没有新输出/);
assert.ok(!/出错|失败/.test(silentCopy.hint), "安静不等于失败，不能说「出错」");
const suspect = toolProgressCopy(running(200, 130), "zh");
assert.match(suspect.hint, /停止本轮/, "疑似挂住必须给出能做什么");
const neverCopy = toolProgressCopy(never, "zh");
assert.match(neverCopy.hint, /还没有任何输出/);
assert.ok(!/停止本轮/.test(neverCopy.hint), "提醒阶段只陈述事实，不推用户去中断");
assert.match(toolProgressCopy(running(200, 130), "en").hint, /stop this turn/i);

// --- 5. store：lastOutputAt 只认真的新输出 --------------------------------
// 直接测 reduceThread 的 tool_execution_update 分支，否则「重发同一份算不算动了」
// 这种错只能靠长时间手测才会碰到。
globalThis.window = { pi: { on: () => () => {}, app: {}, settings: {} } };
const { reduceThread } = await import("../src/renderer/src/store.ts");

const base = { id: "t", messages: [], toolRuns: {}, streaming: null, isStreaming: true, compacting: false };
const started = reduceThread(base, {
  type: "tool_execution_start",
  toolCallId: "call-1",
  toolName: "bash",
  args: { command: "npm run dist" },
});
assert.equal(started.toolRuns["call-1"].running, true);
assert.equal(started.toolRuns["call-1"].lastOutputAt, undefined, "刚开始还没有输出");

const once = reduceThread(started, {
  type: "tool_execution_update",
  toolCallId: "call-1",
  toolName: "bash",
  partialResult: { content: [{ type: "text", text: "vite build" }] },
});
const firstAt = once.toolRuns["call-1"].lastOutputAt;
assert.ok(typeof firstAt === "number", "有新输出就要记下时刻");

// 重发同一份（pi 会周期性重发）→ 时刻不得前进，否则永远判不出卡住
const same = reduceThread(once, {
  type: "tool_execution_update",
  toolCallId: "call-1",
  toolName: "bash",
  partialResult: { content: [{ type: "text", text: "vite build" }] },
});
assert.equal(same.toolRuns["call-1"].lastOutputAt, firstAt, "同样的内容不算「还在动」");

const grew = reduceThread(same, {
  type: "tool_execution_update",
  toolCallId: "call-1",
  toolName: "bash",
  partialResult: { content: [{ type: "text", text: "vite build\nbuilt in 12s" }] },
});
assert.ok(grew.toolRuns["call-1"].lastOutputAt >= firstAt, "真有新输出才推进");

// 用推进后的这份跑一遍判定：应当是 running，不是 suspect
assert.equal(toolProgress({ ...grew.toolRuns["call-1"], startedAt: Date.now() - s(300) }, Date.now()).phase, "running");

console.log("tool-progress: ok");
