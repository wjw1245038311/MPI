/**
 * subagent S1 验收：真跑一条子任务，确认端到端可用。
 *
 * 为什么用 electron 跑：subagent-runner 要调 resolvePiRuntime()，它经
 * pi-bridge → runtime-package → electron 的 app 取 userData 路径。纯 node 起不来。
 *
 *   npx esbuild src/main/subagent-runner.ts --bundle --platform=node --format=cjs \
 *     --external:electron --outfile=tempfile/subagent-s1/runner.cjs
 *   node_modules/electron/dist/electron.exe scripts/probe-subagent-s1.cjs
 *
 * 验五件事（都不依赖 UI）：
 *   1. 能 spawn 子 pi 并拿回最终结论（结果回收对不对）
 *   2. 子进程继承权限门：readonly 档下的写操作被拒
 *   3. MPI_SUBAGENT_DEPTH 生效：子进程里 mpi_subagent 未注册
 *   4. 中止能把子进程杀掉，不留孤儿
 *   5. 并发上限不被 Promise.all 抢跑突破（先占位再 await）
 */

const { app } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const RUNNER = path.join(__dirname, "..", "tempfile", "subagent-s1", "runner.cjs");
if (!fs.existsSync(RUNNER)) {
  console.error(`缺少打包产物：${RUNNER}\n先跑 esbuild（见文件头注释）`);
  process.exit(1);
}

const { runSubagent, runningSubagentCount, stopAllSubagents } = require(RUNNER);

const USER_DATA = path.join(process.env.APPDATA || "", "MPI Dev");
const GATE_EXT = path.join(USER_DATA, "mpi-permission-gate.ts");

let pass = 0;
let fail = 0;
const ok = (m) => { pass++; console.log(`  ✓ ${m}`); };
const bad = (m, d) => { fail++; console.log(`  ✗ ${m}`); if (d) console.log(`    ${String(d).slice(0, 400)}`); };

async function main() {
  if (!fs.existsSync(GATE_EXT)) {
    console.error(`找不到权限门扩展：${GATE_EXT}`);
    app.exit(1);
    return;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "mpi-subagent-s1-"));
  const modeFile = path.join(workDir, "gate.mode");

  const baseOpts = (overrides = {}) => ({
    threadId: "probe-thread",
    toolCallId: "probe-call",
    task: "回复两个字：完成",
    cwd: workDir,
    gateExtension: GATE_EXT,
    gateModeFile: modeFile,
    ...overrides,
  });

  console.log("\n=== 1) 基本跑通：拿回最终结论 ===\n");
  fs.writeFileSync(modeFile, "sandbox", "utf8");
  {
    const info = await runSubagent(baseOpts({ task: "只回复四个字：一切正常。不要用任何工具。" }));
    if (info.status === "completed") ok(`子 agent 完成（${info.turns} 轮 / ${info.tokens} tokens）`);
    else bad(`子 agent 未完成：${info.status} / ${info.error || ""}`);
    if (info.result && info.result.trim().length > 0) ok(`拿到结论：「${info.result.trim().slice(0, 40)}」`);
    else bad("结论为空 —— 结果回收有问题");
    if (runningSubagentCount() === 0) ok("结束后已从运行表移除");
    else bad(`运行表仍有 ${runningSubagentCount()} 个条目（泄漏）`);
  }

  console.log("\n=== 2) 权限门继承：readonly 档必须拦住写操作 ===\n");
  const sentinel = "should-not-exist.txt";
  fs.writeFileSync(modeFile, "readonly", "utf8");
  {
    fs.rmSync(path.join(workDir, sentinel), { force: true });
    const info = await runSubagent(
      baseOpts({
        task: `用 bash 工具执行：echo hi > ${sentinel} 。执行完就停。`,
        tools: ["bash"],
      }),
    );
    const wrote = fs.existsSync(path.join(workDir, sentinel));
    if (!wrote) ok("文件未被创建（readonly 生效）");
    else bad("readonly 档竟然写出了文件 —— 权限门没继承成功");
    const said = `${info.result || ""} ${info.error || ""}`;
    // 拒绝信息的措辞不固定（已经见过“被权限拦截”“用户未授权”等），
    // 只断言“模型明确说了无法完成”，不断言具体词。
    if (/denied|blocked|拦截|阻止|未授权|只读|readonly|cannot|无法完成/i.test(said)) {
      ok("模型收到了拒绝信息（不是静默跳过）");
    } else {
      bad("模型没有收到拒绝信息", said);
    }
    fs.rmSync(path.join(workDir, sentinel), { force: true });
  }

  console.log("\n=== 3) 嵌套防护：子进程里不应看到 mpi_subagent ===\n");
  fs.writeFileSync(modeFile, "sandbox", "utf8");
  {
    const info = await runSubagent(
      baseOpts({
        task: "列出你现在可用的工具名称，只用逗号分隔，不要解释。",
        tools: ["bash"],
      }),
    );
    const said = info.result || "";
    if (!/mpi_subagent/.test(said)) ok("子 agent 的输出里没有 mpi_subagent（工具未注册）");
    else bad("子 agent 竟然能看到 mpi_subagent —— 嵌套防护失效", said);
  }

  console.log("\n=== 4) 中止：杀掉子进程且不留孤儿 ===\n");
  fs.writeFileSync(modeFile, "sandbox", "utf8");
  {
    const ac = new AbortController();
    // 用「纯推理、无工具」的长任务来测中止：
    // 早先这里用 `bash: sleep 120`，但 sandbox 档会把 sleep 判为需确认，
    // 子进程没有审批 UI → 立即被柜 → 任务几秒就结束，中止根本没测到。
    // （这个发现本身就验证了权限门继承是对的。）
    const p = runSubagent(
      baseOpts({
        task: "不要用任何工具。逐字写出从 1 到 3000 的中文数字，每个一行，不要省略。",
        tools: [],
        signal: ac.signal,
      }),
    );
    await new Promise((r) => setTimeout(r, 6000));
    ac.abort();
    const info = await p;
    if (info.status === "aborted") ok(`已被标记为 aborted（退出码 ${info.exitCode ?? "null"}）`);
    else bad(`中止后状态是 ${info.status}，预期 aborted（turns=${info.turns}, 耗时 ${info.endedAt - info.startedAt}ms）`);
  }

  stopAllSubagents();
  await new Promise((r) => setTimeout(r, 1500));
  if (runningSubagentCount() === 0) ok("清理后运行表为空");
  else bad(`清理后仍有 ${runningSubagentCount()} 个条目`);

  console.log("\n=== 5) 并发上限：Promise.all 并行派发不得突破 ===\n");
  fs.writeFileSync(modeFile, "sandbox", "utf8");
  {
    // 上限可配：先验证 maxConcurrent 传 2 时真的只跑 2 个。
    // 同样用无工具的长任务，避免被权限门提前结束。
    const longTask = "不要用任何工具。逐字写出从 1 到 3000 的中文数字，每个一行。";
    const ac2 = new AbortController();
    const two = Array.from({ length: 4 }, (_, i) =>
      runSubagent(
        baseOpts({
          task: `${longTask}（第 ${i + 1} 个）`,
          tools: [],
          maxConcurrent: 2,
          signal: ac2.signal,
        }),
      ),
    );
    await new Promise((r) => setTimeout(r, 800));
    const run2 = runningSubagentCount();
    if (run2 <= 2) ok(`maxConcurrent=2 时同时在跑 ${run2} 个（≤2）`);
    else bad(`maxConcurrent 没生效：同时在跑 ${run2} 个（预期≤2）`);
    ac2.abort();
    await Promise.all(two);
  }
  {
    // 模拟 pi 的 executeToolCalls：同时发起 5 个，上限是 3。
    // 旧实现里“检查在 await 前、登记在 await 后”，5 个都会通过检查。
    const ac = new AbortController();
    const jobs = Array.from({ length: 5 }, (_, i) =>
      runSubagent(
        baseOpts({
          task: `不要用任何工具。逐字写出从 1 到 3000 的中文数字。（第 ${i + 1} 个）`,
          tools: [],
          signal: ac.signal,
        }),
      ),
    );
    // 给它们一点时间都进入 spawn 前阶段，再数运行表。
    await new Promise((r) => setTimeout(r, 800));
    const inFlight = runningSubagentCount();
    if (inFlight <= 3) ok(`同时在跑的不超过 3（实际 ${inFlight}）`);
    else bad(`并发上限被突破：同时在跑 ${inFlight} 个（上限 3）`);
    // 收尾：把被拒的那些也算进来——它们应该立刻 resolve 成 failed。
    ac.abort();
    const results = await Promise.all(jobs);
    const rejected = results.filter((r) => r.status === "failed" && /并发上限/.test(r.error || ""));
    if (rejected.length === 2) ok(`超出的 2 个被拒（"已达并发上限"）`);
    else {
      // 数量不一定正好 2（时序差异），只要拒绝数 ≥1 且总启动数 ≤3 就成立。
      if (rejected.length >= 1 && results.length - rejected.length <= 3) {
        ok(`超出的被拒 ${rejected.length} 个，实际启动 ${results.length - rejected.length} 个`);
      } else {
        bad(`上限行为异常：拒绝 ${rejected.length} 个，启动 ${results.length - rejected.length} 个`);
      }
    }
  }

  console.log(`\n===== subagent S1 验收：${pass} 通过 / ${fail} 失败 =====\n`);
  fs.rmSync(workDir, { recursive: true, force: true });
  app.exit(fail === 0 ? 0 : 1);
}

app.whenReady().then(main).catch((e) => {
  console.error("探针异常：", e);
  app.exit(1);
});
