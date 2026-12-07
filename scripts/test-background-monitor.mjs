import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register } from "node:module";

register(new URL("./ts-ext-loader.mjs", import.meta.url));
const mod = await import("../src/main/background-monitor.ts");
const {
  beginBackground,
  configureBackgroundTasks,
  getBackgroundTasks,
  setBackgroundBroadcaster,
  stopAllBackground,
  stopBackground,
  stopBackgroundForThread,
} = mod;

let passed = 0;
const ok = (label) => {
  passed++;
  console.log(`  ✓ ${label}`);
};
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 可推送的异步流，模拟进程输出。 */
function makeStream() {
  const queue = [];
  const waiters = [];
  let done = false;
  return {
    push(text) {
      queue.push(text);
      if (waiters.length) waiters.shift()();
    },
    close() {
      done = true;
      while (waiters.length) waiters.shift()();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length) {
          const v = queue.shift();
          if (v === undefined) return;
          yield v;
          continue;
        }
        if (done) return;
        await new Promise((resolve) => waiters.push(resolve));
      }
    },
  };
}

/** 假 spawn：输出可脚本化，wait 由测试手动 resolve。 */
function makeSpawn() {
  const spawned = [];
  const spawn = (command, cwd, outputFile) => {
    const stdout = makeStream();
    const stderr = makeStream();
    const p = {
      command,
      cwd,
      outputFile,
      pid: 1000 + spawned.length,
      stdout,
      stderr,
      killed: false,
      resolveWait: null,
      wait() {
        return new Promise((resolve) => {
          p.resolveWait = resolve;
        });
      },
      kill() {
        p.killed = true;
        stderr.close();
        stdout.close();
        p.resolveWait?.(null);
      },
    };
    spawned.push(p);
    return p;
  };
  return { spawn, spawned };
}

const dir = mkdtempSync(join(tmpdir(), "mpi-bg-test-"));
const broadcasts = [];
setBackgroundBroadcaster((list) => broadcasts.push(list.map((t) => ({ id: t.id, status: t.status }))));
const finishes = [];
const fake = makeSpawn();
configureBackgroundTasks({
  spawn: fake.spawn,
  outputDir: dir,
  onFinish: (info) => finishes.push({ id: info.id, status: info.status, exit: info.exitCode }),
});

// --- 注册 + 快照 + 字段完整性 ------------------------------------------------
const id1 = beginBackground({
  threadId: "t-A",
  cwd: "/proj",
  sessionLabel: "会话A",
  command: "echo hello",
  description: "测试任务",
  expectedSeconds: 60,
});
await tick();
let tasks = getBackgroundTasks();
assert.equal(tasks.length, 1);
const t1 = tasks.find((t) => t.id === id1);
assert.equal(t1.status, "running");
assert.equal(t1.threadId, "t-A");
assert.equal(t1.description, "测试任务");
assert.equal(t1.expectedSeconds, 60);
assert.ok(t1.outputFile.endsWith(`${id1}.log`), "output file path set");
assert.equal(fake.spawned.length, 1);
assert.equal(fake.spawned[0].command, "echo hello");
ok("beginBackground registers a task with full info and spawns a process");

// --- 输出收集：文件 + 最近行 + 字节 ------------------------------------------
fake.spawned[0].stdout.push("first\n");
fake.spawned[0].stdout.push("second\n");
await tick();
await tick();
await tick();
const t1b = getBackgroundTasks().find((t) => t.id === id1);
assert.deepEqual(t1b.recentLines.slice(-2), ["first", "second"]);
assert.ok(t1b.bytes >= 11, `bytes counted (${t1b.bytes})`);
const onDisk = readFileSync(t1b.outputFile, "utf8");
assert.ok(onDisk.startsWith("# started "), "log 以 # started 开头");
assert.ok(!onDisk.includes("echo hello"), "日志不写命令源码（只存标记 + 输出）");
assert.ok(onDisk.includes("first\nsecond"), "output written to file");
ok("stdout/stderr collected into file + recentLines + bytes");

// --- 单独停止：只停目标，不影响其它任务 --------------------------------------
const id2 = beginBackground({ threadId: "t-B", cwd: "/proj", sessionLabel: "会话B", command: "sleep 100" });
const id3 = beginBackground({ threadId: "t-A", cwd: "/proj", sessionLabel: "会话A", command: "sleep 200" });
await tick();
assert.equal(stopBackground(id1), true);
assert.equal(getBackgroundTasks().find((t) => t.id === id1).status, "stopped");
assert.equal(fake.spawned[0].killed, true, "process killed");
assert.equal(getBackgroundTasks().find((t) => t.id === id2).status, "running");
const stoppedLog = readFileSync(getBackgroundTasks().find((t) => t.id === id1).outputFile, "utf8");
assert.match(stoppedLog, /# stopped by user at .+\(elapsed \d+s\)/, "手动停止在日志里留下可分辨的标记");
assert.equal(stopBackground(id1), false, "stopping an already-stopped task is a no-op");
ok("stopBackground stops only the target task and is idempotent");

// --- 自然结束：退出码决定 completed/failed -----------------------------------
fake.spawned[1].stdout.close();
fake.spawned[1].stderr.close();
fake.spawned[1].resolveWait?.(0);
await tick();
await tick();
await tick();
assert.equal(getBackgroundTasks().find((t) => t.id === id2).status, "completed");
assert.match(readFileSync(getBackgroundTasks().find((t) => t.id === id2).outputFile, "utf8"), /# completed exit=0/, "自然结束也写终态标记");
assert.deepEqual(finishes.find((f) => f.id === id2), { id: id2, status: "completed", exit: 0 }, "自然结束回调 onFinish");
fake.spawned[2].stdout.close();
fake.spawned[2].stderr.close();
fake.spawned[2].resolveWait?.(1);
await tick();
await tick();
await tick();
assert.equal(getBackgroundTasks().find((t) => t.id === id3).status, "failed");
assert.deepEqual(finishes.find((f) => f.id === id3), { id: id3, status: "failed", exit: 1 }, "非零退出回调 onFinish");
assert.ok(!finishes.some((f) => f.id === id1), "用户主动停止不走 onFinish");
ok("natural exit maps to completed/failed by exit code");

// --- 会话过滤停止 -------------------------------------------------------------
const id4 = beginBackground({ threadId: "t-A", cwd: "/proj", sessionLabel: "会话A", command: "sleep 1" });
const id5 = beginBackground({ threadId: "t-C", cwd: "/proj", sessionLabel: "会话C", command: "sleep 2" });
await tick();
const stopped = stopBackgroundForThread("t-A");
assert.deepEqual(stopped, [id4]);
assert.equal(getBackgroundTasks().find((t) => t.id === id4).status, "stopped");
assert.equal(getBackgroundTasks().find((t) => t.id === id5).status, "running");
ok("stopBackgroundForThread stops only that session's tasks");

// --- 广播节流 -----------------------------------------------------------------
await new Promise((r) => setTimeout(r, 600)); // 越过 500ms 节流窗口
broadcasts.length = 0;
for (let i = 0; i < 30; i++) fake.spawned[4].stdout.push(`line-${i}\n`);
await tick();
await tick();
assert.ok(broadcasts.length > 0, "broadcast fired");
assert.ok(broadcasts.length < 30, `rapid updates coalesced (${broadcasts.length} broadcasts for 30 lines)`);
ok("broadcasts are throttled");

// --- 全部停止 + 快照 ----------------------------------------------------------
// --- 到声明的时限：终止 + 唤醒宿主（唯一一种跑中事件）--------------------------
const timeouts = [];
setBackgroundBroadcaster((list) => broadcasts.push(list.map((t) => ({ id: t.id, status: t.status }))));
configureBackgroundTasks({
  spawn: fake.spawn,
  outputDir: dir,
  onFinish: (info) => finishes.push({ id: info.id, status: info.status, exit: info.exitCode }),
  onTimeout: (info, details) => timeouts.push({ id: info.id, status: info.status, limitSec: details.limitSec }),
  watchTickMs: 100,
});
const idT = beginBackground({
  threadId: "t-T",
  cwd: "/proj",
  sessionLabel: "会话T",
  command: "sleep 999",
  timeoutSeconds: 1,
});
await new Promise((r) => setTimeout(r, 1500));
assert.equal(getBackgroundTasks().find((t) => t.id === idT)?.status, "stopped", "到时限后终止任务");
assert.equal(timeouts.length, 1, "超时只回调一次");
assert.equal(timeouts[0].limitSec, 1, "回调带上模型声明的时限");
// 关键：回调时任务已是终态——“已被终止”是事实，不是“快到期了”的预告。
assert.equal(timeouts[0].status, "stopped", "回调时 status 已是 stopped（先杀后报）");
ok("到声明的时限：先终止，再带 limitSec 回调一次");

// --- 没声明时限就完全静默：不报任何跑中事件 -------------------------------
{
  timeouts.length = 0;
  const idN = beginBackground({
    threadId: "t-N",
    cwd: "/proj",
    sessionLabel: "会话N",
    command: "长任务无时限",
  });
  // 模拟“又慢又久又不输出”：旧实现会在这里连环报 heartbeat / slow / silent。
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(timeouts.length, 0, "没声明时限就不该有任何跑中事件");
  assert.equal(
    getBackgroundTasks().find((t) => t.id === idN)?.status,
    "running",
    "没声明时限的任务不得被杀死",
  );
  ok("无时限任务全程静默且不被终止（对齐 Claude：桌面端不设默认时限）");
}


stopAllBackground();
assert.ok(getBackgroundTasks().every((t) => t.status !== "running"), "no running tasks remain");
ok("stopAllBackground stops everything");

setBackgroundBroadcaster(null);
rmSync(dir, { recursive: true, force: true });
console.log(`\ntest-background-monitor: ${passed} checks passed`);
