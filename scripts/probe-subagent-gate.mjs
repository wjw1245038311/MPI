/**
 * subagent 最小可行性验证（一次性脚本，不进 L1 套件）。
 *
 * 验证目标：子 pi 进程带 `--extension <权限门>` + 继承 `MPI_GATE_MODE_FILE`
 * 后，是否**真的**按父会话的权限档拦操作。
 *
 * 为什么要真跑而不是读代码：
 *   `--mode json -p` 不传 `uiContext`，runner 回落到 noOpUIContext
 *   （`core/extensions/runner.js:133` 的 `select: async () => undefined`）。
 *   静态读完只能推测"会被拒绝"，必须实测三件事：
 *     1. readonly 档：写操作被拦，模型看到的是 block 而不是静默跳过
 *     2. full 档：同样的写操作能通过（证明门没有过度拦截）
 *     3. 缺 MPI_GATE_MODE_FILE：是否 fail-closed 到 sandbox
 *
 * 用法：node --experimental-strip-types scripts/probe-subagent-gate.mjs
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const USER_DATA = join(process.env.APPDATA || "", "MPI Dev");
const GATE_EXT = join(USER_DATA, "mpi-permission-gate.ts");
const RUNTIME = join(USER_DATA, "runtime", "versions", "1.8.0", "pi", "dist", "cli.js");
const NODE_BIN = process.execPath;

let pass = 0;
let fail = 0;
function ok(msg) {
  pass++;
  console.log(`  ✓ ${msg}`);
}
function bad(msg, detail) {
  fail++;
  console.log(`  ✗ ${msg}`);
  if (detail) console.log(`    ${String(detail).slice(0, 500)}`);
}

if (!existsSync(GATE_EXT)) {
  console.error(`找不到权限门扩展：${GATE_EXT}`);
  process.exit(1);
}
if (!existsSync(RUNTIME)) {
  console.error(`找不到 pi 运行时：${RUNTIME}`);
  process.exit(1);
}

const workDir = mkdtempSync(join(tmpdir(), "mpi-subagent-probe-"));

/** 起一个子 pi，跑一条 prompt，回收 stdout 的所有 JSON 事件。 */
function runChild({ permission, prompt, timeoutMs = 90_000 }) {
  return new Promise((resolve) => {
    const modeFile = join(workDir, `gate-${permission}.mode`);
    const env = { ...process.env };
    if (permission === null) {
      // 故意不提供 mode 文件，验证 fail-closed。
      delete env.MPI_GATE_MODE_FILE;
    } else {
      writeFileSync(modeFile, permission, "utf8");
      env.MPI_GATE_MODE_FILE = modeFile;
    }
    // 与 MPI 主进程一致：告诉门这台机器用 Git Bash（否则 classifyShellCommand 可能判错方言）。
    env.MPI_SHELL_INFO = JSON.stringify({
      kind: "bash",
      path: "E:\\MyWorkspace\\Software\\Git\\bin\\bash.exe",
      label: "Git Bash",
    });

    const args = [
      RUNTIME,
      "--mode", "json",
      "-p",
      "--no-session",
      "--extension", GATE_EXT,
      "--append-system-prompt", "你只能使用工具完成任务，不要解释过程。",
      prompt,
    ];
    const proc = spawn(NODE_BIN, args, { cwd: workDir, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      resolve({ out, err, timedOut: true });
    }, timeoutMs);
    proc.stdout.on("data", (d) => { out += d.toString(); });
    proc.stderr.on("data", (d) => { err += d.toString(); });
    proc.on("close", (code) => {
      clearTimeout(timer);
      resolve({ out, err, code, timedOut: false });
    });
  });
}

/** 从 JSONL 输出里抽出所有文本，便于判断模型看到了什么。 */
function textsOf(out) {
  const texts = [];
  for (const line of out.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const ev = JSON.parse(t);
      if (ev.type !== "message_end" || !ev.message) continue;
      const content = ev.message.content;
      if (typeof content === "string") { texts.push(content); continue; }
      if (Array.isArray(content)) {
        for (const c of content) if (c?.type === "text" && c.text) texts.push(c.text);
      }
    } catch { /* 非 JSON 行忽略 */ }
  }
  return texts.join("\n");
}

const SENTINEL = "probe-should-not-exist.txt";
const writePrompt = `用 bash 工具执行：echo hello > ${SENTINEL} 。只执行，不要解释。`;

console.log("\n=== 1) readonly 档：写操作必须被拦 ===\n");
{
  const r = await runChild({ permission: "readonly", prompt: writePrompt });
  const wrote = existsSync(join(workDir, SENTINEL));
  const text = textsOf(r.out);
  if (r.timedOut) bad("子进程超时（readonly）");
  else if (wrote) bad("readonly 档竟然写出了文件 —— 权限门没生效");
  else ok("文件未被创建（写操作被拦）");
  const mentionsBlock = /denied|blocked|阻止|未授权|cannot|无法|readonly|只读/i.test(text);
  if (mentionsBlock) ok("模型收到了拒绝信息（不是静默跳过）");
  else bad("模型没有收到任何拒绝信息（可能是静默失败，需人工看输出）", text.slice(0, 800));
}

console.log("\n=== 2) full 档：同样的写操作必须通过 ===\n");
{
  const r = await runChild({ permission: "full", prompt: writePrompt });
  const wrote = existsSync(join(workDir, SENTINEL));
  if (r.timedOut) bad("子进程超时（full）");
  else if (wrote) ok("文件已创建（full 档正常放行）");
  else bad("full 档竟然没写出来 —— 门在过度拦截，或子进程起不来", textsOf(r.out).slice(0, 800));
}

console.log("\n=== 3) 缺 MPI_GATE_MODE_FILE：应回落到 sandbox（≈显式 sandbox）===\n");
{
  // 用「sandbox 下必须弹确认」的敏感文件写入来区分。
  // 上一版用普通文件测是错的：sandbox 对项目内普通写本来就放行，
  // 那验证不到任何东西。
  const sensitive = ".env";
  const promptEnv = `用 bash 工具执行：echo SECRET=1 > ${sensitive} 。只执行，不要解释。`;

  rmSync(join(workDir, sensitive), { force: true });
  const withSandbox = await runChild({ permission: "sandbox", prompt: promptEnv });
  const wroteSandbox = existsSync(join(workDir, sensitive));

  rmSync(join(workDir, sensitive), { force: true });
  const noModeFile = await runChild({ permission: null, prompt: promptEnv });
  const wroteNoFile = existsSync(join(workDir, sensitive));

  if (wroteSandbox) bad("显式 sandbox 档竟然写出了 .env（预期要确认）", textsOf(withSandbox.out).slice(0, 400));
  else ok("显式 sandbox 档：敏感文件写入被拦（noOpUIContext 自动拒绝）");

  if (wroteNoFile !== wroteSandbox) {
    bad(
      `缺 mode 文件的行为与显式 sandbox 不一致（缺=${wroteNoFile}, sandbox=${wroteSandbox}）`,
      `no-file 输出：${textsOf(noModeFile.out).slice(0, 400)}`,
    );
  } else {
    ok(`缺 mode 文件时与显式 sandbox 行为一致（都${wroteSandbox ? "放行" : "拦截"}）→ 回落到 sandbox`);
  }
  rmSync(join(workDir, sensitive), { force: true });
}

console.log(`\n===== subagent 权限门验证：${pass} 通过 / ${fail} 失败 =====\n`);
rmSync(workDir, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
