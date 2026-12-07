import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

type RiskLevel = "allow" | "approval" | "always";
type ShellDecision = {
  risk: RiskLevel;
  reason: string;
  reasonZh?: string;
  /** True when an auto-allowed decision still mutates state (single project-local
   * deletion, safe package task, in-project file write). Strict mode gates these.
   * Read-only allows never set it. */
  writes?: boolean;
  exactKey?: string;
  prefixKey?: string;
};

type HardRiskRule = {
  pattern: RegExp;
  reason: string;
  reasonZh: string;
};

/**
 * 「处在被调用的位置上」的片段（行首，或紧跟在 `;` `&` `|` 后面）。
 *
 * 为什么不能直接 `\b(name)\b`：PowerShell 的动词-名词 cmdlet 用连字符分隔，而 `-` 在正则里
 * 就是单词边界——`Format-Table` 会被 `\bformat\b` 命中（实测：`Get-ScheduledTask | Format-Table`
 * 被判成「磁盘格式化」）。模型改用 powershell 工具后这类误判会成批出现，所以上下文必须钉在
 * 命令位上。新增规则时同样适用。
 */
const CMD_POS = String.raw`(?:^|[;&|]\s*)`;

const HARD_RISK_RULES: HardRiskRule[] = [
  {
    pattern: new RegExp(`${CMD_POS}(?:format(?:\.com)?|format-volume|mkfs(?:\.\w+)?|diskpart|dd|wipefs)(?:\s|$)`, "i"),
    reason: "A disk formatting or raw disk-write command was detected. It can destroy an entire volume.",
    reasonZh: "检测到磁盘格式化或原始磁盘写入命令，可能破坏整个磁盘卷。",
  },
  {
    pattern: new RegExp(`${CMD_POS}(?:shutdown|reboot|halt|poweroff|restart-computer|stop-computer)(?:\s|$)`, "i"),
    reason: "A system shutdown or restart command was detected.",
    reasonZh: "检测到关机或重启系统的命令。",
  },
  {
    pattern: /\b(stop-process|taskkill|kill)\b/i,
    reason: "A process termination command was detected. It may interrupt running work or services.",
    reasonZh: "检测到终止进程的命令，可能中断正在运行的任务或服务。",
  },
  {
    pattern: /\b(sudo|runas)\b/i,
    reason: "A privilege-elevation command was detected. It may run with administrator permissions.",
    reasonZh: "检测到提权命令，操作可能以管理员权限运行。",
  },
  {
    pattern: /\b(chmod|chown|takeown|icacls)\b/i,
    reason: "A file ownership or permission change was detected.",
    reasonZh: "检测到文件所有权或访问权限修改命令。",
  },
  {
    pattern: /\b(reg(?:\.exe)?\s+(add|delete)|sc(?:\.exe)?\s+(create|delete|config)|schtasks(?:\.exe)?\s+\/(create|delete)|net\s+(user|localgroup))\b/i,
    reason: "A Windows registry, service, scheduled-task, or user-account change was detected.",
    reasonZh: "检测到 Windows 注册表、服务、计划任务或用户账户修改。",
  },
  {
    pattern: /\bgit\s+(push|reset|clean|checkout|restore|rebase|merge|cherry-pick|commit|tag\s+-d|branch\s+-[dD])\b/i,
    reason: "A Git operation that can publish, rewrite, or discard repository state was detected.",
    reasonZh: "检测到可能发布、重写或丢弃仓库状态的 Git 操作。",
  },
  {
    pattern: /\b(npm|pnpm|yarn)\s+(publish|unpublish)\b/i,
    reason: "A package publishing operation was detected. It changes a public or remote registry.",
    reasonZh: "检测到包发布操作，它会修改公共或远程软件包仓库。",
  },
  {
    pattern: /-(encodedcommand|enc)\b/i,
    reason: "An encoded command was detected. Its actual operation is intentionally obscured.",
    reasonZh: "检测到编码命令，其真实操作内容被隐藏，无法可靠审查。",
  },
  {
    pattern: /\b(invoke-expression|iex)\b/i,
    reason: "Dynamic PowerShell expression execution was detected. The executed code cannot be classified reliably.",
    reasonZh: "检测到动态 PowerShell 表达式执行，无法可靠判断实际运行的代码。",
  },
  {
    pattern: /\b(cmd(?:\.exe)?\s+\/c|powershell(?:\.exe)?|pwsh(?:\.exe)?)\b/i,
    reason: "A nested command-shell invocation was detected. The child command may bypass normal inspection.",
    reasonZh: "检测到嵌套命令行解释器，子命令可能绕过常规风险检查。",
  },
  {
    pattern: /\b(?:bash|sh|zsh)\s+-c\b/i,
    reason: "An inline Unix shell script was detected. It can execute arbitrary shell operations.",
    reasonZh: "检测到内联 Unix Shell 脚本，它可以执行任意 Shell 操作。",
  },
  {
    pattern: /\bnode\s+(?:-e|--eval|-p|--print|-r|--require|--loader|--import|--experimental-loader)\b/i,
    reason: "Inline Node.js code (`node -e`) was detected. It can execute arbitrary code and cannot be verified as read-only.",
    reasonZh: "检测到内联 Node.js（node -e），它可以执行任意代码，无法可靠确认仅执行只读操作。",
  },
  {
    pattern: /\bpython3?\s+-c\b/i,
    reason: "Inline Python code (`python -c`) was detected. It can execute arbitrary code and cannot be verified as read-only.",
    reasonZh: "检测到内联 Python（python -c），它可以执行任意代码，无法可靠确认仅执行只读操作。",
  },
  {
    pattern: /--(pre|ext-diff|textconv)\b/i,
    reason: "A Git external-command hook was detected. It can run code outside the apparent Git operation.",
    reasonZh: "检测到 Git 外部命令钩子，它可能执行表面 Git 操作之外的代码。",
  },
];

const FILE_MUTATION =
  /\b(set-content|out-file|add-content|clear-content|new-item|copy-item|move-item|rename-item|mkdir|md|cp|mv|touch|tee)\b/i;
const NETWORK_COMMAND = /\b(curl|curl\.exe|wget|invoke-webrequest|irm|iwr)\b/i;
const NETWORK_WRITE = /(?:^|\s)(?:-x|--request)\s+(?:post|put|patch|delete)\b|(?:^|\s)(?:-d|--data(?:-\w+)?|-t|--upload-file)(?:\s|$)/i;

// Sandbox intentionally has a useful middle ground: operations with an
// explicit, non-sensitive file target can run without interrupting the user,
// but the classifier remains fail-closed for destructive, sensitive, external
// code execution, or opaque operations. The model's selected tool call is the
// operation being judged; this extension never silently broadens full access.
const DELETION_COMMAND = /(?:^|[\s;&|])(?:rm|rmdir|unlink|shred|remove-item|clear-item|del|erase|rd)(?:\.exe)?(?=\s|$)/i;
const RECURSIVE_DELETE = /(?:\s|^)(?:-[^-\s]*r|--recursive|-recurse|\/s)(?:\s|$)|\*|\?|\[[^\]]+\]/i;
const SENSITIVE_FILE_NAME = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials?(?:[-_.].*)?|secrets?(?:[-_.].*)?|.*(?:^|[-_.])(secret|credential|password|passwd|token|api[-_]?key|access[-_]?key|private[-_]?key)(?:[-_.].*)?)$/i;
const SENSITIVE_FILE_EXT = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|asc|gpg)$/i;
const SENSITIVE_DIRECTORY = /^(?:\.aws|\.azure|\.git|\.gnupg|\.hg|\.ssh|\.svn|credentials?|secrets?)$/i;
const SENSITIVE_SYSTEM_LOCATION = /^(?:[a-z]:\/)?(?:windows|program files(?: \(x86\))?|programdata|recovery|system volume information)(?:\/|$)|^\/(?:etc|root|usr|var|system)(?:\/|$)|^\/\//i;
const DANGEROUS_SCRIPT_NAME = /(?:^|[-_./\\])(clean|delete|deploy|destroy|dangerous|erase|format|install|publish|release|remove|reset|uninstall|wipe|prune)(?:[-_.\\/]|$)/i;
const SAFE_PROJECT_NPM_TASK = /^(?:build|check|compile|dev|format|generate|lint|preview|test|typecheck|validate)$/i;
const SAFE_NON_MUTATING_SEGMENT = /^(?:echo|printf|true|false|clear|cls|date|time)(?:\s+[^;&|<>]*)?$/i;

const READ_ONLY_SEGMENTS: RegExp[] = [
  // cd/pushd only move the shell's working directory within this invocation —
  // no persistent state. Without them, the ubiquitous `cd <dir>; <read-only>`
  // pattern (models use it constantly) fails classification and prompts under
  // sandbox even though every real operation is read-only.
  /^(?:cd|pushd)(?:\s+[^;&|<>]*)?$/i,
  /^(?:pwd|get-location|whoami|hostname)(?:\s+[^;&|<>]*)?$/i,
  /^(?:ls|dir|get-childitem|gci)(?:\s+[^;&|<>]*)?$/i,
  /^(?:cat|get-content|gc|type)(?:\s+[^;&|<>]*)?$/i,
  /^(?:rg|grep|findstr|select-string)(?:\s+[^;&|<>]*)?$/i,
  /^(?:where|where\.exe|which|get-command|test-path|resolve-path|get-item|get-process)(?:\s+[^;&|<>]*)?$/i,
  // PowerShell 的查询类动词（Get-* 按约定不改状态）。这批是「Windows 原生能力」
  // 真正会用的：服务、计划任务、注册表、CIM/WMI 硬件与进程信息。少了它们，
  // 模型改用 powershell 工具仍然每条弹卡——那内置 PowerShell 支持就白做了。
  // 写动词（Set-/New-/Remove-/Start-/Stop-/Restart-/Install-）不在列，照旧要确认。
  /^(?:get-service|get-apservice)(?:\s+[^;&|<>]*)?$/i,
  /^(?:get-scheduledtask|get-scheduledtaskinfo)(?:\s+[^;&|<>]*)?$/i,
  /^(?:get-itemproperty|get-itempropertyvalue|gp|gpvalue)(?:\s+[^;&|<>]*)?$/i,
  /^(?:get-ciminstance|get-wmiobject|gwmi|gcim)(?:\s+[^;&|<>]*)?$/i,
  // `secedit` 不列入：它带 `/configure` 时会写安全策略，光看命令名分不出来。
  /^(?:get-computerinfo|get-localsecuritypolicy|systeminfo)(?:\s+[^;&|<>]*)?$/i,
  /^(?:get-member|get-typeinfo|describe-object)(?:\s+[^;&|<>]*)?$/i,
  /^(?:select-object|sort-object|group-object|measure-object|format-table|format-list|format-wide)(?:\s+[^;&|<>]*)?$/i,
  /^(?:head|tail|wc)(?:\s+[^;&|<>]*)?$/i,
  /^git\s+(?:status|diff|log|show|rev-parse|ls-files|grep|ls-tree|cat-file|describe|name-rev)(?:\s+[^;&|<>]*)?$/i,
  /^git\s+branch\s+--show-current(?:\s+[^;&|<>]*)?$/i,
  /^git\s+remote\s+(?:-v|get-url)(?:\s+[^;&|<>]*)?$/i,
  /^git\s+tag(?:\s+--list)?(?:\s+[^;&|<>]*)?$/i,
  /^git\s+config\s+(?:--get|--get-all|--list)(?:\s+[^;&|<>]*)?$/i,
  /^(?:node|npm|pnpm|yarn|python|python3|pi|git|rg)\s+(?:-v|--version|-h|--help)(?:\s+[^;&|<>]*)?$/i,
];

const SAFE_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  // mpi_request_mode_switch only renders a confirmation card; main performs
  // the actual permission switch AFTER explicit user approval. Gating it
  // under enforced read-only would break the research closed loop (plan →
  // request switch → execute): the agent could never ask to leave the mode.
  "mpi_request_mode_switch",
  // mpi_todo_* only touch MPI's own todo panel via main IPC — part of the
  // normal research workflow ("record a follow-up task"), no shell/file risk.
  "mpi_todo_add",
  "mpi_todo_list",
  // mpi_attach_file 把文件交给会话（主进程入库，客户端按需拉）。名字故意避开
  // MUTATING_TOOL_NAME 里的 send/upload：那个正则会把「白名单内的直发」也变成每次
  // 弹卡，而路径级的知情确认已由扩展自己弹（越界才问）。调研/审查的强制只读下同样
  // 放行——把已生成的报告递给用户不是对项目空间的修改。
  "mpi_attach_file",
  // memory_note only drops one candidate JSON into <userData>/zhiya-memory-inbox
  // and asks the LOCAL model for a score — same risk class as mpi_todo_add
  // (never touches the pool index or shell; main decides whether to keep it).
  // Deliberately allowed even under enforced read-only: the automatic capture
  // hooks are not gated at all, so blocking the explicit tool would be
  // inconsistent (and recording a memory is not a project mutation).
  "memory_note",
  // memory_recall 是纯只读（问主进程的本地端点要几条命中），没有理由拦。
  "memory_recall",
  "ask_question",
  "plan_question",
  "plan_complete",
  "plan_step_complete",
  "consult_advisor",
  "ask_llm",
  "web_search",
  "source_check",
  "fetch_content",
  "get_search_content",
]);
const SUBAGENT_TOOLS = new Set(["run_subagent", "resume_subagent", "convene_council"]);
const MUTATING_TOOL_NAME = /(?:^|[_-])(write|edit|create|update|delete|remove|send|upload|publish|execute|deploy)(?:[_-]|$)/i;

function cacheKey(command: string): string {
  return command.trim().replace(/[ \t]+/g, " ");
}

type ParsedShell = {
  segments: string[];
  separators: string[];
  hasRedirection: boolean;
  hasSubstitution: boolean;
  unterminatedQuote: boolean;
};

/**
 * Split shell control operators while preserving quoted text. This is not a
 * shell interpreter; ambiguous constructs remain approval-required. The key
 * safety property is that every segment must be classified in full.
 */
export function parseShellCommand(command: string): ParsedShell {
  const segments: string[] = [];
  const separators: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  let hasRedirection = false;
  let hasSubstitution = false;

  const flush = (separator: string) => {
    if (current.trim()) segments.push(current.trim());
    current = "";
    separators.push(separator);
  };

  for (let i = 0; i < command.length; i++) {
    const char = command[i];
    const next = command[i + 1] || "";
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\" || char === "`") {
      if (char === "`" && !quote) hasSubstitution = true;
      current += char;
      escaped = true;
      continue;
    }
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === "$" && next === "(") {
      hasSubstitution = true;
      current += char;
      continue;
    }
    if (char === ">" || char === "<") {
      hasRedirection = true;
      current += char;
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && next === "\n") i++;
      flush("newline");
      continue;
    }
    if (char === ";" || char === "|" || char === "&") {
      const pair = char + next;
      if (pair === "||" || pair === "&&") i++;
      flush(pair === "||" || pair === "&&" ? pair : char);
      continue;
    }
    current += char;
  }
  if (current.trim()) segments.push(current.trim());
  return { segments, separators, hasRedirection, hasSubstitution, unterminatedQuote: quote !== null };
}

function splitShellWords(segment: string): string[] | null {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  const flush = () => {
    if (current) words.push(current);
    current = "";
  };

  for (let i = 0; i < segment.length; i++) {
    const char = segment[i];
    const next = segment[i + 1] || "";
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "`" && quote !== "'") {
      escaped = true;
      continue;
    }
    // Keep backslashes intact: on Windows they are path separators, while a
    // POSIX escaped character is still conservatively treated as an opaque
    // token by the path checks below.
    if (char === "\\" && quote !== "'") {
      current += char;
      if (next) {
        current += next;
        i++;
      }
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    current += char;
  }
  if (quote || escaped) return null;
  flush();
  return words;
}

function commandName(value: string): string {
  return value.trim().split(/[\\/]/).pop()?.replace(/\.exe$/i, "").toLowerCase() || "";
}

/**
 * 如果这一段只是「把另一段 shell 代码交给某个解释器」，返回被交出去的那段；否则 null。
 *
 * 只认三种确定形态（宁少不多）：
 *   `powershell|pwsh [flags] -Command|-c <一个引号包住的串>`
 *   `cmd [flags] /c|/k <引号串>`
 *   `bash|sh|zsh [flags] -c <引号串>`
 *
 * 为什么不做更多（比如把 `Get-Process | …` 里的管道再拆）：跨方言拆控制符会把
 * PowerShell 的 `|`、`$` 误读成 shell 语法，判错比不判更糟。取不到就维持「总是确认」。
 */
function delegatedShellPayload(segment: string): string | null {
  const words = splitShellWords(segment);
  if (!words || words.length < 3) return null;
  const shell = commandName(words[0]);
  const payloadFlag: Record<string, string[]> = {
    powershell: ["-command", "-c", "-encodedcommand", "-enc"],
    pwsh: ["-command", "-c", "-encodedcommand", "-enc"],
    cmd: ["/c", "/k"],
    bash: ["-c"],
    sh: ["-c"],
    zsh: ["-c"],
  };
  const wanted = payloadFlag[shell];
  if (!wanted) return null;
  for (let i = 1; i < words.length - 1; i++) {
    // 引号在 splitShellWords 里已被剥掉，这里区分不出「引号串」与「裸串」；
    // 再要求原串在该位置确带引号，避免把 `pwsh -File script.ps1` 这类当成内联代码。
    const token = words[i];
    const normalized = token.startsWith("-") || token.startsWith("/") ? token.toLowerCase() : token;
    if (!wanted.includes(normalized)) continue;
    const payload = words[i + 1];
    if (!payload || payload.length < 2) return null;
    const rawIndex = segment.toLowerCase().indexOf(normalized, i > 0 ? segment.indexOf(words[i - 1]) : 0);
    if (rawIndex < 0) return null;
    const after = segment.slice(rawIndex + normalized.length).trimStart();
    if (!/^["'`]/.test(after)) return null; // 没引号 → 可能是 -File 参数或变量拼接，不展开
    return payload;
  }
  return null;
}

function cleanPathToken(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "").replace(/[;,]+$/g, "");
}

function isSensitivePath(path: string): boolean {
  const normalized = cleanPathToken(path).replace(/\\/g, "/");
  if (!normalized) return false;
  const pieces = normalized.split("/").filter(Boolean);
  const name = pieces[pieces.length - 1] || "";
  return SENSITIVE_SYSTEM_LOCATION.test(normalized) || pieces.some((piece) => SENSITIVE_DIRECTORY.test(piece)) || SENSITIVE_FILE_NAME.test(name) || SENSITIVE_FILE_EXT.test(name);
}

function hasPathWildcard(path: string): boolean {
  return /[*?]|\[[^\]]*\]/.test(cleanPathToken(path));
}

type PathScope = "inside" | "outside" | "sensitive" | "ambiguous";

function pathScope(path: string, cwd: string): PathScope {
  const clean = cleanPathToken(path);
  if (!clean || hasPathWildcard(clean)) return "ambiguous";
  if (isSensitivePath(clean)) return "sensitive";
  // A leading ~ is resolved by the shell before Pi can run the operation and
  // is never project-relative.
  if (/^~(?:[\\/]|$)/.test(clean)) return "outside";
  if (!isOutsideProject(clean, cwd)) return "inside";
  try {
    return isSensitivePath(realPathWithMissingTail(resolve(cwd, clean))) ? "sensitive" : "outside";
  } catch {
    return "outside";
  }
}

function optionName(value: string): string {
  return value.replace(/^(?:--?|\/)/, "").split("=", 1)[0].toLowerCase();
}

function isOption(value: string): boolean {
  return /^--?[a-z][a-z-]*(?:=.*)?$/i.test(value);
}

function looksLikePathArgument(value: string): boolean {
  const clean = cleanPathToken(value);
  return Boolean(clean) && (/^(?:\.\.?[\\/]|~[\\/]|[a-z]:[\\/]|[\\/])/.test(clean) || /[\\/]/.test(clean) || /\.[a-z0-9]{1,8}$/i.test(clean));
}

function optionValues(words: string[], names: Set<string>): string[] {
  const values: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (!isOption(word)) continue;
    const [rawName, inlineValue] = word.split(/=(.*)/s, 2);
    if (!names.has(optionName(rawName))) continue;
    if (inlineValue !== undefined && inlineValue) values.push(inlineValue);
    else if (words[i + 1] && !isOption(words[i + 1])) values.push(words[++i]);
  }
  return values;
}

function positionalValues(words: string[], skipOptions = true): string[] {
  const values: string[] = [];
  let positionalOnly = false;
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (word === "--") {
      positionalOnly = true;
      continue;
    }
    if (skipOptions && !positionalOnly && isOption(word)) {
      // Common options with a following value must not be mistaken for a
      // destination path (for example -Value text or -ItemType File).
      if (!word.includes("=") && words[i + 1] && !isOption(words[i + 1]) && /^(?:path|literalpath|destination|target|name|itemtype|value|encoding|filter|include|exclude|force|append|recurse|recursive|s|q|f|r|t)$/i.test(optionName(word))) {
        i++;
      }
      continue;
    }
    values.push(word);
  }
  return values;
}

function redirectionTargets(segment: string): string[] {
  const targets: string[] = [];
  const pattern = />{1,2}\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/g;
  for (const match of segment.matchAll(pattern)) targets.push(match[1] || match[2] || match[3] || "");
  return targets;
}

function mutationTargets(segment: string): string[] {
  const words = splitShellWords(segment);
  if (!words?.length) return [];
  const name = commandName(words[0]);
  const paths = redirectionTargets(segment);
  const pathFlags = new Set(["path", "literalpath", "destination", "target", "outfile", "filepath", "file", "literaldestination"]);
  const flagged = optionValues(words, pathFlags);
  const positional = positionalValues(words);

  if (name === "set-content" || name === "add-content" || name === "clear-content" || name === "out-file" || name === "new-item" || name === "mkdir" || name === "md" || name === "touch" || name === "tee") {
    paths.push(...flagged, ...(flagged.length ? [] : positional.slice(0, 1)));
  } else if (name === "copy-item" || name === "move-item" || name === "rename-item") {
    paths.push(...flagged, ...(flagged.length ? [] : positional));
  } else if (name === "cp" || name === "mv") {
    paths.push(...flagged, ...(flagged.length ? [] : positional.slice(-2)));
  }
  return paths.map(cleanPathToken).filter(Boolean);
}

function deletionTargets(segment: string): string[] {
  const words = splitShellWords(segment);
  if (!words?.length) return [];
  const name = commandName(words[0]);
  const flagged = optionValues(words, new Set(["path", "literalpath"]));
  const positional = positionalValues(words);
  if (name === "remove-item" || name === "clear-item" || name === "clear-content") return flagged.length ? flagged : positional.slice(0, 1);
  return positional;
}

function isRecursiveDeletion(segment: string): boolean {
  const masked = maskQuotedLiterals(segment);
  return /(?:^|\s)-[a-z]*r[a-z]*(?:\s|$)/i.test(masked) || RECURSIVE_DELETE.test(masked) || /\b(?:remove-item|clear-item)\b[^;&|<>]*-(?:recurse|recursive)\b/i.test(masked);
}

/* ---------------------------------------------------------------------- *
 * 可写路径白名单（automation 任务级）。
 *
 * 只有定时任务会拿到 MPI_GATE_WRITE_ALLOW_FILE；交互会话没有这个环境变量，
 * 行为与以前完全一致。白名单只回答一个问题：「这个路径可以写吗」，
 * 不回答「这个命令安全吗」——所以它只在写目标越界这一类判定里生效，
 * HARD_RISK / 网络 / 命令替换 / 敏感路径 / 无法解析的引号都排在它前面。
 * ---------------------------------------------------------------------- */
const WRITE_ALLOW_FILE = process.env.MPI_GATE_WRITE_ALLOW_FILE || "";
const ALWAYS_DENY_PATTERNS = [
  /(^|[\\/])\.git([\\/]|$)/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  /(^|[\\/])\.env(\..*)?$/i,
  /(^|[\\/])(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$/i,
  /\.(pem|pfx|p12|key|keystore)$/i,
  /(^|[\\/])(credentials|secrets?)(\.[a-z0-9]+)?$/i,
  /^[a-z]:[\\/](windows|program files|program files \(x86\)|programdata)([\\/]|$)/i,
  /(^|[\\/])system32([\\/]|$)/i,
];

/** 读一次白名单并缓存（按 mtime 失效；任务运行期间不会变）。 */
let writeAllowCache: { mtimeMs: number; patterns: string[] } | null = null;
function writeAllowPatterns(): string[] {
  if (!WRITE_ALLOW_FILE) return [];
  try {
    const st = statSync(WRITE_ALLOW_FILE);
    if (writeAllowCache && writeAllowCache.mtimeMs === st.mtimeMs) return writeAllowCache.patterns;
    const parsed = JSON.parse(readFileSync(WRITE_ALLOW_FILE, "utf8")) as { patterns?: unknown };
    const patterns = Array.isArray(parsed?.patterns)
      ? parsed.patterns.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [];
    writeAllowCache = { mtimeMs: st.mtimeMs, patterns };
    return patterns;
  } catch {
    return [];
  }
}

function globToRegExpLocal(pattern: string): RegExp {
  const p = pattern.replace(/\\/g, "/");
  let out = "^";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        out += ".*";
        i++;
        if (p[i + 1] === "/") i++;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  try {
    return new RegExp(out + "$", "i");
  } catch {
    return /(?!)/;
  }
}

/** 该路径是否被任务白名单明确允许（敏感路径一律不放行）。 */
function writeAllowCovers(path: string, cwd: string): boolean {
  const patterns = writeAllowPatterns();
  if (!patterns.length) return false;
  let absTarget: string;
  try {
    absTarget = resolve(path).replace(/\\/g, "/");
  } catch {
    return false;
  }
  if (ALWAYS_DENY_PATTERNS.some((re) => re.test(absTarget))) return false;
  const absCwd = resolve(cwd).replace(/\\/g, "/");
  for (const pattern of patterns) {
    const normalized = pattern.replace(/\\/g, "/");
    const isAbs = /^[a-z]:\//i.test(normalized) || normalized.startsWith("/");
    const target = isAbs ? resolve(normalized).replace(/\\/g, "/") : join(absCwd, normalized).replace(/\\/g, "/");
    if (globToRegExpLocal(target).test(absTarget)) return true;
  }
  return false;
}

/** 一组写目标是否**全部**被白名单覆盖。部分覆盖不算——那会让「写 A 和 B」里
 *  的 B 悄悄越过白名单。 */
function writeAllowCoversAll(paths: string[], cwd: string): boolean {
  if (!paths.length) return false;
  return paths.every((p) => writeAllowCovers(p, cwd));
}

function projectScriptDecision(segment: string, cwd: string): ShellDecision | null {
  const words = splitShellWords(segment);
  if (!words?.length) return null;
  const name = commandName(words[0]);

  // Scripts and package tasks can write files even when classified low-risk,
  // so they carry the writes flag for strict mode.
  const scriptAllow = (): ShellDecision => ({ risk: "allow", reason: "", writes: true, exactKey: cacheKey(segment) });

  if (name === "npm" || name === "pnpm" || name === "yarn") {
    const taskIndex = words[1]?.toLowerCase() === "run" ? 2 : 1;
    const task = words[taskIndex] || "";
    if (!task || task.startsWith("-")) return null;
    if ((words[1]?.toLowerCase() === "run" || /^(?:build|check|compile|dev|format|generate|lint|preview|test|typecheck|validate)$/i.test(task)) && DANGEROUS_SCRIPT_NAME.test(task)) {
      return {
        risk: "approval",
        reason: "The package task name suggests cleanup, deployment, installation, or another state-changing operation.",
        reasonZh: "该包任务名称疑似清理、部署、安装或其他状态变更操作。",
      };
    }
    if (words[1]?.toLowerCase() === "run" && SAFE_PROJECT_NPM_TASK.test(task)) return scriptAllow();
    if (/^(?:build|check|compile|dev|format|generate|lint|preview|test|typecheck|validate)$/i.test(task)) return scriptAllow();
    return null;
  }

  if (name !== "node" && name !== "python" && name !== "python3") return null;
  const scriptIndex = words[1] === "--" ? 2 : 1;
  const script = words[scriptIndex];
  if (!script || script === "-" || script.startsWith("-")) return null;
  const scope = pathScope(script, cwd);
  if (scope === "sensitive" || scope === "outside" || scope === "ambiguous") {
    return {
      risk: "always",
      reason: "The script path is outside the project or points to a sensitive/ambiguous location.",
      reasonZh: "脚本路径位于项目外，或指向敏感/无法确认的位置。",
    };
  }
  // 先把所有可疑参数收集起来：只要有一个不在白名单里就整条拒绝（部分覆盖不成立）。
  const outsideArguments: string[] = [];
  for (const argument of words.slice(scriptIndex + 1)) {
    const inlinePath = argument.match(/^--?(?:output|out|path|file|dir|destination|dest|input|config)=(.+)$/i)?.[1];
    const candidate = inlinePath || (!isOption(argument) && looksLikePathArgument(argument) ? argument : "");
    if (!candidate) continue;
    const argumentScope = pathScope(candidate, cwd);
    if (argumentScope === "sensitive" || argumentScope === "ambiguous") {
      return {
        risk: "always",
        reason: "A script argument points to a sensitive or ambiguous path.",
        reasonZh: "脚本参数指向敏感位置，或无法可靠确认。",
      };
    }
    if (argumentScope === "outside") outsideArguments.push(candidate);
  }
  // 项目外路径：只有任务白名单**明确允许**时放行（写目标全在名单内）。
  if (outsideArguments.length && !writeAllowCoversAll(outsideArguments, cwd)) {
    return {
      risk: "always",
      reason: "A script argument points to a path outside the project that this task's write allowlist does not cover.",
      reasonZh: "脚本参数指向项目外路径，且不在本任务的可写白名单内。",
    };
  }
  if (DANGEROUS_SCRIPT_NAME.test(script)) {
    return {
      risk: "approval",
      reason: "The script name suggests a destructive or externally state-changing operation.",
      reasonZh: "脚本名称疑似破坏性或会修改外部状态的操作。",
    };
  }
  return scriptAllow();
}

function projectMutationDecision(segment: string, cwd: string): ShellDecision | null {
  const paths = mutationTargets(segment);
  if (!paths.length) return null;
  const scopes = paths.map((path) => pathScope(path, cwd));
  if (scopes.some((scope) => scope === "sensitive")) {
    return {
      risk: "always",
      reason: "The command writes to a sensitive file or directory.",
      reasonZh: "该命令将写入敏感文件或目录。",
    };
  }
  if (scopes.some((scope) => scope === "ambiguous")) {
    return {
      risk: "always",
      reason: "The command writes to an ambiguous path that cannot be verified safely.",
      reasonZh: "该命令将写入无法可靠确认的路径。",
    };
  }
  return { risk: "allow", reason: "", writes: true, exactKey: cacheKey(segment) };
}

function resolvesToProjectRoot(path: string, cwd: string): boolean {
  try {
    return realPathWithMissingTail(cwd) === realPathWithMissingTail(resolve(cwd, cleanPathToken(path)));
  } catch {
    return false;
  }
}

function isExistingDirectory(path: string, cwd: string): boolean {
  try {
    return statSync(resolve(cwd, cleanPathToken(path))).isDirectory();
  } catch {
    return false;
  }
}

function deletionDecision(segment: string, cwd: string): ShellDecision | null {
  if (!DELETION_COMMAND.test(segment)) return null;
  const targets = deletionTargets(segment);
  if (isRecursiveDeletion(segment) || !targets.length) {
    return {
      risk: "always",
      reason: "A recursive, bulk, or otherwise ambiguous deletion command was detected. Deleted data may not be recoverable.",
      reasonZh: "检测到递归、批量或无法确认目标的删除命令，删除的数据可能无法恢复。",
    };
  }
  const name = commandName(splitShellWords(segment)?.[0] || "");
  if (name === "rmdir" || name === "rd" || targets.some((target) => resolvesToProjectRoot(target, cwd) || isExistingDirectory(target, cwd))) {
    return {
      risk: "always",
      reason: "The command may delete a project directory or the project root and requires fallback user confirmation.",
      reasonZh: "该命令可能删除项目目录或项目根目录，必须由用户兜底确认。",
    };
  }
  const scopes = targets.map((target) => pathScope(target, cwd));
  if (scopes.some((scope) => scope !== "inside")) {
    return {
      risk: "always",
      reason: "The deletion targets a sensitive, outside-project, or ambiguous path.",
      reasonZh: "删除目标位于敏感位置、项目外，或无法可靠确认。",
    };
  }
  return { risk: "allow", reason: "A single, project-local deletion was classified as low risk.", writes: true, exactKey: cacheKey(segment) };
}

function lowRiskSegmentDecision(segment: string, cwd: string): ShellDecision | null {
  const deletion = deletionDecision(segment, cwd);
  if (deletion) return deletion;
  const script = projectScriptDecision(segment, cwd);
  const mutation = projectMutationDecision(segment, cwd);
  const decisions = [script, mutation].filter((decision): decision is ShellDecision => Boolean(decision));
  if (decisions.some((decision) => decision.risk === "always")) return decisions.find((decision) => decision.risk === "always")!;
  if (decisions.some((decision) => decision.risk === "approval")) return decisions.find((decision) => decision.risk === "approval")!;
  if (decisions.length) {
    const writes = decisions.some((decision) => decision.writes);
    return { risk: "allow", reason: "", ...(writes ? { writes: true, exactKey: cacheKey(segment) } : {}) };
  }
  if (isReadOnlySegment(segment)) return { risk: "allow", reason: "" };
  if (SAFE_NON_MUTATING_SEGMENT.test(maskQuotedLiterals(segment))) return { risk: "allow", reason: "" };
  return null;
}

function isReadOnlySegment(segment: string): boolean {
  const masked = maskQuotedLiterals(segment);
  if (HARD_RISK_RULES.some((rule) => rule.pattern.test(masked))) return false;
  return READ_ONLY_SEGMENTS.some((pattern) => pattern.test(masked));
}

function maskQuotedLiterals(value: string): string {
  let out = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (const char of value) {
    if (escaped) {
      out += quote ? " " : char;
      escaped = false;
      continue;
    }
    if (char === "\\" || char === "`") {
      escaped = true;
      out += quote ? " " : char;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      out += " ";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out += " ";
      continue;
    }
    out += char;
  }
  return out;
}

function suggestedPrefix(command: string, parsed: ParsedShell): string | undefined {
  if (parsed.segments.length !== 1 || parsed.separators.length || parsed.hasRedirection || parsed.hasSubstitution) return undefined;
  const normalized = cacheKey(command);
  const npmRun = normalized.match(/^(npm|pnpm|yarn)\s+run\s+([^\s]+)/i);
  if (npmRun) return `${npmRun[1]} run ${npmRun[2]}`;
  const packageTask = normalized.match(/^(npm|pnpm|yarn)\s+(test|build|lint|typecheck)(?=\s|$)/i);
  if (packageTask) return `${packageTask[1]} ${packageTask[2]}`;
  const script = normalized.match(/^(python3?|node)\s+("[^"]+"|'[^']+'|[^\s]+\.(?:py|js|mjs|cjs|ts))(?=\s|$)/i);
  if (script) return `${script[1]} ${script[2]}`;
  return undefined;
}

export function classifyShellCommand(command: string, cwd = process.cwd(), depth = 0): ShellDecision {
  const exactKey = cacheKey(command);
  if (!exactKey) return { risk: "allow", reason: "" };
  const parsed = parseShellCommand(command);
  const riskText = maskQuotedLiterals(command);

  if (parsed.unterminatedQuote) {
    return { risk: "always", reason: "The command contains an unterminated quote and cannot be classified safely." };
  }
  // 先看它是不是「单纯把一个 shell 递给另一个 shell」（`powershell -Command "…"`、
  // `cmd /c "…"`、`bash -c "…"`）。以前这类直接归为硬风险「每条都弹卡」，
  // 于是「查个服务状态」也要确认一次——而被包住的那段其实完全可读可判。
  // 现在先展开它、按真实危验定性；展开后仍判不了的（嵌套两层以上、带变量拼接）才回到「总是确认」。
  if (depth === 0 && parsed.segments.length === 1) {
    const inner = delegatedShellPayload(parsed.segments[0]);
    if (inner) {
      const nested = classifyShellCommand(inner, cwd, depth + 1);
      if (nested.risk !== "always") return nested;
    }
  }
  const hardRisk = HARD_RISK_RULES.find((rule) => rule.pattern.test(riskText));
  if (hardRisk) {
    return { risk: "always", reason: hardRisk.reason, reasonZh: hardRisk.reasonZh };
  }
  if (parsed.hasSubstitution) {
    return {
      risk: "always",
      reason: "Dynamic command substitution or backtick execution cannot be safely inspected.",
      reasonZh: "检测到动态命令替换或反引号执行，无法在运行前可靠判断实际命令。",
    };
  }
  if (parsed.segments.length > 0 && parsed.segments.every(isReadOnlySegment) && !parsed.hasRedirection) {
    return { risk: "allow", reason: "" };
  }
  if (NETWORK_COMMAND.test(riskText)) {
    return {
      risk: NETWORK_WRITE.test(riskText) ? "always" : "approval",
      reason: NETWORK_WRITE.test(riskText)
        ? "A network upload or state-changing HTTP request was detected."
        : "A network request will be made from the local machine.",
      reasonZh: NETWORK_WRITE.test(riskText)
        ? "检测到网络上传或会修改远程状态的 HTTP 请求。"
        : "该命令将从本机发起网络请求。",
      exactKey,
    };
  }
  const lowRisk = parsed.segments.map((segment) => lowRiskSegmentDecision(segment, cwd));
  if (lowRisk.length > 0 && lowRisk.every((decision): decision is ShellDecision => Boolean(decision))) {
    const always = lowRisk.find((decision) => decision?.risk === "always");
    if (always) return { ...always, exactKey };
    const approval = lowRisk.find((decision) => decision?.risk === "approval");
    if (approval) return { ...approval, exactKey, prefixKey: suggestedPrefix(command, parsed) };
    const writes = lowRisk.some((decision) => decision.writes);
    return { risk: "allow", reason: "", ...(writes ? { writes: true, exactKey } : {}) };
  }
  if (parsed.hasRedirection || FILE_MUTATION.test(riskText)) {
    return {
      risk: "approval",
      reason: "The shell command may create, overwrite, copy, move, or redirect file content.",
      reasonZh: "该命令可能创建、覆盖、复制、移动文件，或将输出重定向到文件。",
      exactKey,
      prefixKey: suggestedPrefix(command, parsed),
    };
  }
  return {
    risk: "approval",
    reason: "This command is not fully classified as read-only.",
    reasonZh: "该命令无法被完整确认为只读操作。",
    exactKey,
    prefixKey: suggestedPrefix(command, parsed),
  };
}

function realPathWithMissingTail(path: string): string {
  let cursor = resolve(path);
  const tail: string[] = [];
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(cursor.slice(parent.length).replace(/^[\\/]+/, ""));
    cursor = parent;
  }
  let canonical = existsSync(cursor) ? realpathSync.native(cursor) : resolve(cursor);
  for (const part of tail) canonical = resolve(canonical, part);
  return canonical;
}

export function isOutsideProject(path: string, cwd: string): boolean {
  if (!path) return false;
  const root = realPathWithMissingTail(cwd);
  const target = realPathWithMissingTail(resolve(cwd, path));
  const rel = relative(root, target);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function redactInput(value: unknown): string {
  try {
    return JSON.stringify(
      value,
      (key, item) => (/token|secret|password|api[-_]?key|authorization/i.test(key) ? "[redacted]" : item),
      2,
    ).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
}

type GateMode = "full" | "sandbox" | "strict" | "readonly";

export default function permissionGate(pi: any) {
  const modeFile = process.env.MPI_GATE_MODE_FILE || "";
  const approvedExact = new Set<string>();
  const approvedPrefixes = new Set<string>();
  const approvedTools = new Set<string>();
  let previousMode: GateMode = "sandbox";

  /** Read the thread's current gate mode from its per-thread mode file.
   * Unknown/missing values fall back to sandbox (fail closed). */
  const readMode = (): GateMode => {
    if (!modeFile) return "sandbox";
    try {
      const value = readFileSync(modeFile, "utf8").trim();
      if (value === "full" || value === "strict" || value === "readonly") return value;
    } catch {
      /* unreadable -> sandbox */
    }
    return "sandbox";
  };

  // The UI language and the trusted-tools list rarely change; re-parsing the
  // whole config.json on every tool call was pure waste. Cache by mtime+size —
  // a stat is cheap and the read/parse only happens when main rewrote it.
  let configCache: {
    mtimeMs: number;
    size: number;
    lang: "en" | "zh";
    trusted: Set<string>;
    enforcedUuids: Map<string, "readonly">;
  } | null = null;
  const readConfigMeta = (): { lang: "en" | "zh"; trusted: Set<string>; enforcedUuids: Map<string, "readonly"> } => {
    if (!modeFile) return { lang: "en", trusted: new Set(), enforcedUuids: new Map() };
    try {
      const configPath = resolve(dirname(modeFile), "..", "config.json");
      const st = statSync(configPath);
      if (configCache && configCache.mtimeMs === st.mtimeMs && configCache.size === st.size) {
        return { lang: configCache.lang, trusted: configCache.trusted, enforcedUuids: configCache.enforcedUuids };
      }
      const config = JSON.parse(readFileSync(configPath, "utf8"));
      const lang: "en" | "zh" = config?.language === "zh" ? "zh" : "en";
      const rawTrusted = Array.isArray(config?.trustedTools) ? (config!.trustedTools as unknown[]) : [];
      const trusted = new Set(
        rawTrusted.filter((t): t is string => typeof t === "string" && t.trim().length > 0).map((t) => t.trim()),
      );
      // Which threads are on an enforced mode: join config.threadTaskModes
      // (uuid → mode id, kept by main on every apply/clear) with the modes'
      // enforce flags. Research/review count as enforced even when a legacy
      // saved config predates the flag — mirrors normalizeTaskModes in the
      // renderer, which force-seeds them.
      const modeEnforce = new Map<string, "readonly">([
        ["research", "readonly"],
        ["review", "readonly"],
      ]);
      if (Array.isArray(config?.taskModes)) {
        for (const m of config.taskModes as unknown[]) {
          const e = m as Record<string, unknown> | null;
          if (e && typeof e === "object" && e.enforce === "readonly" && typeof e.id === "string") {
            modeEnforce.set(e.id, "readonly");
          }
        }
      }
      const enforcedUuids = new Map<string, "readonly">();
      if (config?.threadTaskModes && typeof config.threadTaskModes === "object") {
        for (const [uuid, modeId] of Object.entries(config.threadTaskModes as Record<string, unknown>)) {
          if (typeof uuid === "string" && typeof modeId === "string" && modeEnforce.has(modeId)) {
            enforcedUuids.set(uuid, "readonly");
          }
        }
      }
      configCache = { mtimeMs: st.mtimeMs, size: st.size, lang, trusted, enforcedUuids };
      return { lang, trusted, enforcedUuids };
    } catch {
      return { lang: "en", trusted: new Set(), enforcedUuids: new Map() };
    }
  };
  const language = (): "en" | "zh" => readConfigMeta().lang;

  // Task-mode enforcement floor (调研/审查 etc.): main writes the active mode's
  // state to <userData>/taskmodes/<sessionUuid>.json on every apply. The gate
  // must honor it BEFORE the full early-return — an enforced-read-only mode
  // stays read-only even when the permission pill says "full".
  const taskModeDir = process.env.MPI_TASKMODE_DIR || "";
  let enforceCache: { file: string; mtimeMs: number; size: number; parsed: Record<string, unknown> | null } | null =
    null;
  const readEnforce = (ctx: any): "readonly" | null => {
    try {
      const sessionFile: string | undefined = ctx?.sessionManager?.getSessionFile?.();
      const m = /_(.+)\.jsonl$/.exec(basename(sessionFile || ""));
      if (!m) return null; // draft thread without a session file yet
      const uuid = m[1];
      // 1) Per-thread state file (main rewrites it on every mode apply).
      if (taskModeDir) {
        try {
          const file = join(taskModeDir, `${uuid}.json`);
          const st = statSync(file);
          let parsed: Record<string, unknown> | null;
          if (
            enforceCache &&
            enforceCache.file === file &&
            enforceCache.mtimeMs === st.mtimeMs &&
            enforceCache.size === st.size
          ) {
            parsed = enforceCache.parsed;
          } else {
            try {
              parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
            } catch {
              parsed = null; // corrupt → treat as absent
            }
            enforceCache = { file, mtimeMs: st.mtimeMs, size: st.size, parsed };
          }
          if (parsed?.enforce === "readonly") return "readonly";
        } catch {
          /* no state file → fall through to the config source */
        }
      }
      // 2) Config fallback: the thread's recorded mode is an enforced one.
      //    Catches legacy threads whose state file predates the enforce field
      //    (written by older builds before a re-apply happens).
      return readConfigMeta().enforcedUuids.get(uuid) ?? null;
    } catch {
      // Never break the agent loop over an enforcement lookup problem.
      return null;
    }
  };

  // Approvals are per-thread memory. When the thread flips into or out of full
  // access, drop them: grants made under gating should not survive an explicit
  // switch to unrestricted (and back).
  const currentMode = (): GateMode => {
    const mode = readMode();
    if ((mode === "full") !== (previousMode === "full")) {
      approvedExact.clear();
      approvedPrefixes.clear();
      approvedTools.clear();
    }
    previousMode = mode;
    return mode;
  };

  const blocked = (reason: string) => ({ block: true, reason });

  const requestApproval = async (
    ctx: any,
    title: string,
    reason: string,
    detail: string,
    options: { exactKey?: string; prefixKey?: string; toolKey?: string; cacheable?: boolean; allowAlways?: boolean } = {},
  ) => {
    const zh = language() === "zh";
    if (!ctx.hasUI) {
      return blocked(zh ? `${title}：无可用确认界面，已阻止` : `${title}: no approval UI is available; blocked`);
    }
    const allowOnce = zh ? "仅允许本次" : "Allow once";
    const allowExact = zh ? "本会话允许完全相同操作" : "Allow this exact operation for this session";
    const allowPrefix = options.prefixKey
      ? zh
        ? `本会话允许前缀：${options.prefixKey}`
        : `Allow prefix for this session: ${options.prefixKey}`
      : "";
    const allowTool = options.toolKey
      ? zh
        ? `本会话允许工具：${options.toolKey}`
        : `Allow tool for this session: ${options.toolKey}`
      : "";
    // Stable cross-process contract with main (ipc.ts intercepts the response
    // and persists the choice into config.trustedTools).
    const allowAlways = options.allowAlways ? (zh ? "始终允许该工具（跨会话）" : "Always allow this tool (persistent)") : "";
    const deny = zh ? "拒绝" : "Deny";
    const choices = [
      allowOnce,
      ...(options.cacheable && options.exactKey ? [allowExact] : []),
      ...(options.cacheable && allowPrefix ? [allowPrefix] : []),
      ...(options.cacheable && allowTool ? [allowTool] : []),
      ...(allowAlways ? [allowAlways] : []),
      deny,
    ];
    // Stable prefix matched by the main process (system notifications) and the
    // renderer's approval card; keep in sync with isSandboxApprovalRequest.
    const heading = zh
      ? `权限确认：${title}\n${reason}\n\n${detail}`
      : `Permission required: ${title}\n${reason}\n\n${detail}`;
    const choice = await ctx.ui.select(heading, choices);
    if (!choice || choice === deny) {
      return blocked(zh ? "用户未授权，沙盒已阻止执行" : "The user denied this operation; Sandbox blocked it");
    }
    if (choice === allowExact && options.exactKey) approvedExact.add(options.exactKey);
    if (allowPrefix && choice === allowPrefix && options.prefixKey) approvedPrefixes.add(options.prefixKey);
    if (allowTool && choice === allowTool && options.toolKey) approvedTools.add(options.toolKey);
    // Session-level grant now; main persists the cross-session trust itself.
    if (allowAlways && choice === allowAlways && options.toolKey) approvedTools.add(options.toolKey);
    return undefined;
  };

  const hasShellApproval = (decision: ShellDecision): boolean => {
    if (decision.exactKey && approvedExact.has(decision.exactKey)) return true;
    if (decision.exactKey) {
      for (const prefix of approvedPrefixes) {
        if (decision.exactKey === prefix || decision.exactKey.startsWith(`${prefix} `)) return true;
      }
    }
    return false;
  };

  pi.on("tool_call", async (event: any, ctx: any) => {
    const mode = currentMode();
    // Task-mode enforcement floor first: an enforced-read-only mode (research/
    // review) wins over the permission pill — even "full". Without this check
    // before the early-return, research+full would gate nothing at all.
    const enforce = readEnforce(ctx);
    if (mode === "full" && !enforce) return undefined;
    const effective: GateMode = enforce ? "readonly" : mode;
    const zh = language() === "zh";
    // Suffix for block messages when the floor — not the pill — is in charge.
    const roSuffix = enforce ? (zh ? "（任务模式强制只读）" : " (task mode enforces read-only)") : "";
    // Read-only blocks must also steer the model, not just refuse: stop retrying
    // variants and surface the mode conflict to the user in its reply. 2026-09
    // review-mode test — the agent tried four blocked commands before telling
    // the user the request was incompatible with the mode.
    const stopAndReport = zh
      ? "请立即停止尝试同类操作，并在回复中第一时间告知用户当前模式无法完成该请求。"
      : "Stop attempting similar operations and tell the user in your reply that the current mode cannot fulfil this request.";

    // shell 工具走同一条判定：pi 的 bash / powershell 与 mpi_background 参数表同形（都是 `command`），
    // 而真实危验只跟「命令本身做什么」有关，跟它跑在哪个方言 / 前台后台无关。
    // 这里以前只判 bash，powershell 会落到下面的「扩展工具」分支 → 每条都弹卡。
    // 后台 shell 任务与 bash/powershell 走同一判定：命令本身做什么与跑在哪个方言无关，
    // mpi_background 的入参同样是 command，不能因为换成后台工具就绕过权限门。
    if (event.toolName === "bash" || event.toolName === "powershell" || event.toolName === "mpi_background") {
      const command = String(event.input?.command || "");
      const decision = classifyShellCommand(command, String(ctx.cwd || process.cwd()));
      // Read-only operations always pass. Low-risk project-local mutations
      // (single-file deletion, safe package tasks, in-project writes) also pass
      // under sandbox; strict mode gates them too unless the user already
      // approved this exact operation for the thread; readonly blocks them.
      if (decision.risk === "allow") {
        if (!decision.writes) return undefined; // read-only always passes
        if (effective === "sandbox" || (effective === "strict" && hasShellApproval(decision))) return undefined;
      } else if (decision.risk === "approval" && hasShellApproval(decision)) {
        return undefined;
      }
      if (effective === "readonly") {
        const reason =
          zh ? decision.reasonZh || decision.reason : decision.reason;
        return blocked(
          zh
            ? `只读模式已阻止：${reason || "该操作可能修改本地状态"}${roSuffix}。如用户需要执行修改操作，请提示其将权限切换到沙盒或更高（强制只读模式下需先切换任务模式）。${stopAndReport}`
            : `Read-only mode blocked this operation: ${reason || "it may mutate local state"}${roSuffix}. If the user needs changes, ask them to switch permission to Sandbox or higher (or leave the enforced task mode first). ${stopAndReport}`,
        );
      }
      return requestApproval(ctx, "Shell", zh ? decision.reasonZh || decision.reason : decision.reason, command, {
        exactKey: decision.exactKey,
        prefixKey: decision.prefixKey,
        cacheable: decision.risk !== "always",
      });
    }

    if (event.toolName === "write" || event.toolName === "edit") {
      const path = String(event.input?.path || "");
      const cwd = String(ctx.cwd || process.cwd());
      // Sensitive/unverifiable writes are gated in every non-full mode; readonly
      // blocks them outright instead of prompting.
      const gateWrite = (reason: string, detail: string) =>
        effective === "readonly"
          ? blocked(
              zh
                ? `只读模式已阻止文件修改：${reason}${roSuffix}。如用户需要修改文件，请提示其将权限切换到沙盒或更高（强制只读模式下需先切换任务模式）。${stopAndReport}`
                : `Read-only mode blocked this file change: ${reason}${roSuffix}. If the user needs changes, ask them to switch permission to Sandbox or higher (or leave the enforced task mode first). ${stopAndReport}`,
            )
          : requestApproval(ctx, event.toolName, reason, detail, { cacheable: false });
      if (!path) {
        return gateWrite(
          zh ? "缺少明确文件路径，无法判断写入范围。" : "No explicit file path was provided, so the write scope cannot be verified.",
          redactInput(event.input),
        );
      }
      if (hasPathWildcard(path)) {
        return gateWrite(
          zh ? "文件路径包含通配符，无法确认实际修改范围。" : "The file path contains a wildcard, so the actual write scope cannot be verified.",
          path,
        );
      }
      let resolvedPath = path;
      try {
        resolvedPath = realPathWithMissingTail(resolve(cwd, path));
      } catch {
        /* fall back to the lexical path check */
      }
      if (isSensitivePath(path) || isSensitivePath(resolvedPath)) {
        return gateWrite(
          zh ? "将修改敏感文件或目录，必须由用户兜底确认。" : "This will modify a sensitive file or directory and requires fallback user confirmation.",
          path,
        );
      }
      // Strict mode gates every non-sensitive write/edit too; the tool-level
      // grant ("allow this tool for this thread") keeps long refactors usable.
      if (effective === "strict") {
        if (approvedTools.has(event.toolName)) return undefined;
        return requestApproval(
          ctx,
          event.toolName,
          zh ? "严格模式：所有文件写入/编辑需确认。" : "Strict mode: every file write or edit requires confirmation.",
          redactInput(event.input),
          { toolKey: event.toolName, cacheable: true },
        );
      }
      // Read-only is a hard floor for ordinary project-local writes too — the
      // gateWrite calls above only cover sensitive/unverifiable paths.
      if (effective === "readonly") {
        return blocked(
          zh
            ? `只读模式已阻止文件修改：${path}${roSuffix}。如用户需要修改文件，请提示其将权限切换到沙盒或更高（强制只读模式下需先切换任务模式）。${stopAndReport}`
            : `Read-only mode blocked this file change: ${path}${roSuffix}. If the user needs changes, ask them to switch permission to Sandbox or higher (or leave the enforced task mode first). ${stopAndReport}`,
        );
      }
      return undefined; // sandbox: non-sensitive writes run without prompting
    }

    const toolName = String(event.toolName || "");
    if (SAFE_TOOLS.has(toolName)) return undefined;
    if (SUBAGENT_TOOLS.has(toolName)) {
      if (effective === "readonly") {
        return blocked(
          zh ? "只读模式已阻止子智能体：其内部操作无法逐项拦截。" : "Read-only mode blocks child agents: their internal operations cannot be intercepted per tool.",
        );
      }
      return requestApproval(
        ctx,
        toolName,
        zh
          ? "子智能体进程目前无法获得逐工具沙盒拦截；允许即代表本次子智能体具有完整本机权限。"
          : "Child agents cannot currently receive per-tool Sandbox interception. Allowing this grants the child full local permissions for this run.",
        redactInput(event.input),
        { cacheable: false },
      );
    }
    const mutating = MUTATING_TOOL_NAME.test(toolName);
    // Read-only is a hard floor: even tools approved earlier in the session
    // must not pass once the thread became read-only (pill or enforced).
    if (effective === "readonly") {
      return blocked(
        zh
          ? `只读模式已阻止扩展工具 ${toolName}${roSuffix}。${stopAndReport}`
          : `Read-only mode blocked extension tool ${toolName}${roSuffix}. ${stopAndReport}`,
      );
    }
    if (approvedTools.has(toolName)) return undefined;
    // Persistently trusted extension tools (“始终允许该工具” / Settings) skip
    // approval in sandbox/strict. Deliberately NOT honored under readonly —
    // trust is a friction reducer, not a bypass of the read-only contract.
    if (readConfigMeta().trusted.has(toolName)) return undefined;
    return requestApproval(
      ctx,
      toolName || "Extension tool",
      mutating
        ? zh
          ? "扩展工具名称表明它可能修改本地或外部状态。"
          : "The extension tool name indicates that it may mutate local or external state."
        : zh
          ? "该扩展工具没有声明可验证的只读风险级别。"
          : "This extension tool has no verifiable read-only risk declaration.",
      redactInput(event.input),
      { toolKey: toolName, cacheable: !mutating, allowAlways: true },
    );
  });

  pi.registerCommand("mpi-refresh-models", {
    description: "Internal MPI model registry refresh",
    handler: async (_args: string, ctx: any) => {
      await ctx.modelRegistry.refresh();
    },
  });
}
