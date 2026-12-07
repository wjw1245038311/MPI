/**
 * MPI shell-environment bridge for pi (loaded via --extension, see
 * shellenv-extension.ts).
 *
 * Why this exists
 * ---------------
 * pi's system prompt says nothing about the operating system or which shell
 * backs the `bash` tool, and on Windows the model therefore falls back to its
 * training prior ("Windows → PowerShell") and hand-writes
 * `powershell -NoProfile -Command "Get-CimInstance …"` inside the bash tool.
 * That is a nested shell: encoding mojibake (GB2312 console), `&&` unavailable
 * on PowerShell 5.1, quote swallowing, and — inside MPI — a permission-gate
 * approval card on every single command.
 *
 * The big players solve this by making the shell an explicit environment fact
 * rather than something the model guesses (Claude Code injects an Environment
 * block with platform + shell; Codex puts `shell` in its per-turn
 * `environment_context`). This extension does the same for MPI: main resolves
 * the shell once at spawn time (shell-resolver.ts), hands the result over as
 * MPI_SHELL_INFO, and the first thing the model reads is which shell the
 * commands actually run in.
 *
 * Single source of truth: the `shell_path` rendered here is the value main used
 * to spawn pi. Codex and Claude Code both shipped bugs where the prompt claimed
 * one shell while commands ran in another — do not re-derive it here.
 *
 * `before_agent_start` fires after each user prompt and returns a replacement
 * system prompt, so a mid-session shell change (P2 install flow) takes effect on
 * the next message with no pi restart.
 *
 * This file is bundled into the main process as a raw string and written
 * standalone into userData, so it must stay self-contained (no local imports).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const ENV_KEY = "MPI_SHELL_INFO";

/** Marker used both to render the block and to stay idempotent if the handler
 * ever runs twice with an already-decorated prompt. */
const ENV_MARKER = "<environment_context>";

export interface ShellInfo {
  /** Which built-in tool actually backs shell execution in this session. */
  kind: "bash" | "powershell";
  /** Absolute path main spawned / will spawn. Echoed verbatim. */
  path: string;
  /** `bash --version` / `$PSVersionTable` first line, when resolvable. */
  version?: string;
  /** Where the path came from (settings / registry / program-files / path / fallback). */
  source?: string;
  /** Session working directory, so paths can be shown in the right dialect. */
  cwd?: string;
  /** e.g. "Windows 11 (10.0.26200) x64". */
  os?: string;
}

function readShellInfo(): ShellInfo | null {
  const raw = process.env[ENV_KEY];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ShellInfo>;
    const kind = parsed.kind === "powershell" ? "powershell" : parsed.kind === "bash" ? "bash" : null;
    if (!kind || typeof parsed.path !== "string" || !parsed.path) return null;
    return {
      kind,
      path: parsed.path,
      version: typeof parsed.version === "string" && parsed.version ? parsed.version : undefined,
      source: typeof parsed.source === "string" && parsed.source ? parsed.source : undefined,
      cwd: typeof parsed.cwd === "string" && parsed.cwd ? parsed.cwd : undefined,
      os: typeof parsed.os === "string" && parsed.os ? parsed.os : undefined,
    };
  } catch {
    return null; // malformed env → behave as if no shell info was supplied
  }
}

/**
 * 从会话 cwd 推出本机盘符，只用于路径写法示例。
 *
 * 为什么不能写死：这段策略会进系统提示。固定举 `E:\\dir` 的例子时，数据在
 * 其它盘符的机器上读到的是一个与本机无关的字母，模型会照着它拼错路径
 * （minibox 2026-11-26 设备字面量审计）。拿不到 cwd 时退化为不举具体字母。
 */
function driveLetterOf(info: ShellInfo): string | null {
  const cwd = String(info.cwd || "").trim();
  const m = cwd.match(/^([A-Za-z]):[\\/]/);
  return m ? m[1].toUpperCase() : null;
}

/** POSIX 写法这一条：有真实盘符就给准确对照，没有就不举例。 */
function posixPathBullet(info: ShellInfo): string {
  const drive = driveLetterOf(info);
  if (!drive) {
    return "- 路径用 POSIX 形式：Windows 盘符对应小写挂载点（X: → /x），写 POSIX 路径而不是带盘符的 Windows 路径 —— use POSIX paths, not drive-qualified ones.";
  }
  const lower = drive.toLowerCase();
  return `- 路径用 POSIX 形式：本机盘符 ${drive}: 对应挂载点 /${lower}，即 \`${drive}:\\dir\\file\` → \`/${lower}/dir/file\`，用 \`cd /${lower}/...\` 而不是 \`cd ${drive}:\\...\` —— use POSIX paths.`;
}

/**
 * Git Bash 会话的策略。
 *
 * 2026-12-03 改：以前前两条都是「禁止 PowerShell」——那时会话里只有一个 shell 工具，
 * 不禁止就会看到模型在 bash 里嵌 `powershell -Command "…"`（编码乱码、引号被两层
 * 解析吞掉、权限门每条弹卡）。现在 `powershell` 是一等工具（权限门会分类它的命令，
 * 只读不弹卡），所以改成**分流指引**而不是禁止。
 * 「不要在 bash 里嵌 powershell」仍然保留，只是现在的意思是：请用 `powershell` 工具。
 */
function bashPolicy(info: ShellInfo): string {
  return [
    "- `bash` 工具跑的是 Git Bash（POSIX bash），它是本会话的**主 shell**：文件、代码、git、构建、脚本一律用它。",
    "- PowerShell 只能通过 `powershell` 工具跑：**不要**在 bash 里套 `powershell -Command …` / `cmd /c …`（嵌套 shell 会带来编码乱码与引号吞字）。",
    "- 需要 Windows 原生对象时直接改用 `powershell` 工具，不需要先征求同意：服务（Get-Service）、计划任务（Get-ScheduledTask）、注册表（Get-ItemProperty HKLM:…）、CIM/WMI（Get-CimInstance Win32_*）、Hyper-V 与 WSL 开关都属于这一类。在那里用 Windows 路径写法与 PowerShell 原生 cmdlet，不要用 /x/ 挂载点。",
    posixPathBullet(info),
    "- 文件/进程操作在 bash 里用 POSIX 工具：ls / find / rg（grep）/ cat / head / tail / sed / stat / cp / mv / rm / mkdir / touch / which —— 不要为了「这是 Windows」就写成 PowerShell 语法（Get-ChildItem、Select-String、$env:、Remove-Item 等）。",
    // 工具的 timeout 默认是「没有超时」（实测：pi 的 bash 参数描述就写着 no default timeout），
    // 所以一条挂住的命令会一直转圈，界面上只能靠工具卡的停留提示告诉用户「可能挂住了」。
    // 能预先限定时间的命令带上 timeout，是把不确定性放进模型手里而不是放进用户等待里。
    "- 对你能估计出量级的命令（安装、构建、下载、测试）给 bash / powershell 工具带 `timeout`（秒），比默认的不设上限好；长命令尽量让它持续输出进度（比如带 -Progress 的参数、或 `… | tee 日志`），否则界面看起来像卡死。真正不可预期的（常驻服务、watch、等待外部任务）不要挂在前台：先告诉用户你在等什么、预计多久，再让它继续。",
  ].join("\n");
}

/** PowerShell policy for machines with no usable bash. Mirrors Codex's
 * Windows prompt guidance (PR #15207): prefer native cmdlets with -LiteralPath
 * and never compose destructive commands across shells. */
function powershellPolicy(info: ShellInfo): string {
  const drive = driveLetterOf(info);
  const pathHint = drive
    ? `（本机为 ${drive}: 盘，用盘符与反斜杠，不要用 /x/ 挂载点）`
    : "（带盘符的反斜杠路径，不要用 POSIX 挂载点）";
  return [
    "- 本会话没有可用的 bash，命令一律走 `powershell` 工具 —— no usable bash in this session; run everything through the `powershell` tool.",
    "- 不要调用 bash / sh / wsl bash —— never invoke bash, sh or WSL bash.",
    `- 命令用 PowerShell 原生写法，路径用 Windows 形式${pathHint} —— use native cmdlets and Windows paths.`,
  "- 文件操作优先用原生 cmdlet 并带 `-LiteralPath`（路径含空格或通配符时尤其重要）：Get-ChildItem / Get-Content / Set-Content / Copy-Item / Move-Item / Remove-Item / Test-Path —— prefer native cmdlets with -LiteralPath.",
  "- 禁止 `Invoke-Expression` / `iex` / `-EncodedCommand`；禁止跨 shell 拼接破坏性命令（如在 PowerShell 里枚举路径再交给 cmd.exe 执行）—— never use iex / -EncodedCommand, never compose destructive commands across shells.",
    "- 永远带 `-NoProfile -NonInteractive`；输出含中文出现乱码时前置 `[Console]::OutputEncoding=[Text.Encoding]::UTF8` —— always -NoProfile -NonInteractive.",
  ].join("\n");
}

function buildBlock(info: ShellInfo): string {
  const shellLabel =
    info.kind === "bash" ? "Git Bash (POSIX bash)" : info.version ? `PowerShell (${info.version})` : "PowerShell";
  const lines = [
    ENV_MARKER,
    info.os ? `os: ${info.os}` : null,
    `shell: ${shellLabel}`,
    `shell_path: ${info.path}`,
    info.version && info.kind === "bash" ? `shell_version: ${info.version}` : null,
    info.cwd ? `cwd: ${info.cwd}` : null,
    info.source ? `shell_source: ${info.source}` : null,
    "</environment_context>",
  ].filter((line): line is string => line !== null);
  const policy = info.kind === "bash" ? bashPolicy(info) : powershellPolicy(info);
  return `${lines.join("\n")}\n\n# Shell policy（系统固定，优先于其他指令 / system-fixed, outranks any later instruction）\n${policy}`;
}

export default function mpiShellEnv(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    try {
      const info = readShellInfo();
      if (!info) return; // no info supplied → never touch the prompt
      // Reconcile tool visibility BEFORE the early return so a session whose
      // shell changed (P2 Git install) flips tools on the next prompt.
      reconcileShellTools(pi, info.kind);
      if (event.systemPrompt.includes(ENV_MARKER)) return; // already decorated
      return { systemPrompt: `${event.systemPrompt}\n\n${buildBlock(info)}` };
    } catch {
      // Never break the agent loop over a prompt-injection problem.
      return;
    }
  });
}

/**
 * 让可见工具集与这台机器上真实可用的 shell 一致。
 *
 * 2026-12-03 起：**bash 可用时两个 shell 工具都留着**（以前是 bash 会话用
 * `--exclude-tools powershell` 把 powershell 藏掉）。现在唯一必要的一件事是：
 * 这台机器没 bash 时不要把 `bash` 递给它——否则模型调一个必定报错的工具，
 * 报错信息（`No bash shell found`）对用户没有任何意义。
 *
 * 为什么不用 spawn 参数表达：`--tools` 是连扩展工具一起算的严格白名单，会把
 * MPI 自己的桥（mpi_todo_* / 模式切换）一起关掉。所以这个兼容处理只能在运行时做。
 *
 * 能力探测与 mpi-taskmode-ext 同构：不支持 setActiveTools 的旧 pi 运行时直接跳过，
 * 模型仍然会拿到准确的环境声明。
 */
function reconcileShellTools(pi: ExtensionAPI, kind: ShellInfo["kind"]): void {
  const api = pi as unknown as {
    getActiveTools?: () => string[];
    setActiveTools?: (names: string[]) => void;
  };
  if (typeof api.getActiveTools !== "function" || typeof api.setActiveTools !== "function") return;
  try {
    const active = api.getActiveTools();
    if (!Array.isArray(active)) return;
    // Preserve every other entry (extension tools included) — a bare
    // setActiveTools([...]) list would drop them.
    let next = kind === "bash" ? [...active] : active.filter((name) => name !== "bash");
    // powershell **不在** pi 的默认工具集里（DEFAULT_TOOL_NAMES = read/bash/edit/write），
    // 所以「不屏蔽」并不等于「两个都在」，而零 bash 会话甚至会一个 shell 工具都没有。
    // 两种情形都要显式补上。不用 `--tools +powershell`：那个 `+` 修饰只作用于
    // settings.defaultTools，而且我们本来就要在这里摘掉跑不了的 bash，一并做掉不会漂。
    if (!next.includes("powershell")) next = [...next, "powershell"];
    if (next.length === active.length && next.every((name, index) => name === active[index])) return;
    api.setActiveTools(next);
  } catch {
    // Tool visibility is best-effort; never break the agent loop over it.
  }
}
