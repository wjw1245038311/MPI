/**
 * 对话里的路径识别（纯函数，无 store/window 依赖 —— node 测试可直接 import）。
 *
 * 为什么需要它：模型会把本机路径包在反引号里写，MPI 之前把它们当纯文本，用户只能手动复制
 * 再粘到资源管理器。对标 WorkBuddy 的做法（解包 app.asar 的
 * `renderer/assets/markdown-renderer-*.js`：`detectPath` / `truncatePathDisplay`），
 * 这里只保留「识别 + 截断 + 拼绝对路径」三件事，**是否真存在由调用方用 IPC 校验**——
 * 本模块永远不假设文件存在（对话里也会出现目标机才有的路径）。
 *
 * **只作用于行内代码**：WorkBuddy 的 `detectPath` 只在 `MarkdownInlineCodeComponent` 里被调用，
 * 它的 rehype 管道没有任何正文文本扫描插件。MPI 早期版本额外扫过正文裸路径，已按同一做法移除
 * （理由见 markdown.tsx 的「路径可点的唯一入口」节）。
 *
 * 与 `lib/artifacts.ts` 的分工：那边从工具调用里「猜」产物（写文件 / 命令输出），
 * 这边处理模型**主动写出来**的路径。两边的归一化规则必须一致，所以 Windows 盘符、
 * Git Bash 的 `/e/...` 挂载点都走同一套 `normalizeSegments` 语义。
 */

/** 路径类型：文件 / 目录 / 无后缀的裸名（可能是目录，也可能是符号或命令）。 */
export type ChatPathKind = "file" | "directory" | "symbol";

export interface DetectedChatPath {
  isPath: true;
  kind: ChatPathKind;
  /** 去掉 `#L12-L20` 之后的纯路径。 */
  purePath: string;
  /** 1-based 行范围（只对 `path#L12` / `path#L12-L20` 生效）。 */
  range?: { start: number; end?: number };
}

export interface NotAPath {
  isPath: false;
}

/**
 * 单段标识符（`buildTail`、`openedProjectOrder`）。命中它只用于「值得去探测一下」，
 * 是否渲染成链接完全取决于文件是否存在 —— 否则每个行内代码都会变蓝。
 */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** 绝对路径：Windows 盘符（`E:\` / `E:/`）、UNC（`\\srv\`）、POSIX 根、Git Bash 挂载点。 */
const ABSOLUTE = /^(?:[a-zA-Z]:[\\/]|\\\\|\/(?:[a-zA-Z]\/|\S))/;
/** 多段相对路径：必须含分隔符，或至少是「名字.后缀」。排除 `./` `.` `..` 这类空壳。 */
const RELATIVE = /^(?![.\\/]$)(?!^$)(?:[^\\/]+(?:[\\/][^\\/]+)+|(?:[^\\/]+)\.(?:[a-zA-Z0-9]+))$/;
/**
 * 裸文件名（`main.ts`、`报告.docx`）。
 *
 * `(?!\d+\.\d+$)` 排除版本号与小数字面量（`1.5`、`13.3`）：它们同样是「名字.后缀」
 * 的形状，但去问主进程「这个文件在不在」纯属浪费，而且出现在正文里的概率很高。
 */
const FILENAME = /^(?!\d+\.\d+$)(?:[^\\/]+)\.(?:[a-zA-Z0-9]{1,8})$/;
/** `path#L12` / `path#L12-L20`（VS Code 的跳转习惯）。 */
const LINE_RANGE = /^(.+?)#L(\d+)(?:-L(\d+))?$/;

const TRAILING_PUNCTUATION = /[.,;:!?'"\])}>，。；：！？、）】》]+$/u;
/** 成对包裹的字符：只有当「右括号多于左括号」时，才认为它是句法标点而不是路径内容
 * （`C:\Program Files (x86)` 里的括号是配对的，属于路径本身）。 */
const CLOSERS: Record<string, string> = { ")": "(", "）": "（", "]": "[", "】": "【", "}": "{" };

export function hasLineRange(value: string): boolean {
  return LINE_RANGE.test(value);
}

export function parseLineRange(value: string): { start: number; end?: number } | undefined {
  const match = LINE_RANGE.exec(value);
  if (!match) return undefined;
  const start = Number.parseInt(match[2], 10);
  if (!Number.isFinite(start) || start < 1) return undefined;
  const end = match[3] ? Number.parseInt(match[3], 10) : undefined;
  return Number.isFinite(end as number) && (end as number) >= start ? { start, end } : { start };
}

export function extractPurePath(value: string): string {
  const match = LINE_RANGE.exec(value);
  return match ? match[1] : value;
}

export function isAbsoluteChatPath(value: string): boolean {
  return ABSOLUTE.test(value);
}

export function isFileNameLike(value: string): boolean {
  return FILENAME.test(value);
}

/**
 * 纯数字版本号 / 小数（`1.5`、`13.3`、`2026.12`）。形状和「名字.后缀」一样，
 * 但去主进程问「这个文件在不在」纯属浪费，而且它们在正文里的出现频率极高。
 */
const DECIMAL_LIKE = /^\d+(?:\.\d+)+$/;

/** 去掉尾部标点；不改变路径本体（Windows 允许文件名里有空格和括号）。 */
export function trimPathPunctuation(value: string): string {
  let text = String(value || "").trim();
  for (;;) {
    const tail = text.slice(text.length - 1);
    const opener = CLOSERS[tail];
    // 收尾的右括号/右引号只有在「多出来」时才是句法标点；配对的是路径内容。
    if (opener) {
      if (count(text, tail) > count(text, opener)) {
        text = text.slice(0, -1).trimEnd();
        continue;
      }
      return text; // 配对 → 它是路径的一部分（如 `Program Files (x86)`）
    }
    const next = text.replace(TRAILING_PUNCTUATION, "");
    if (next === text) return text;
    text = next;
  }
}

function count(value: string, token: string): number {
  return value.split(token).length - 1;
}

/**
 * 判定一段纯文本是否「像路径」。判定成功不等于可点 —— 调用方还要校验存在性。
 */
export function detectChatPathType(value: string): ChatPathKind | undefined {
  const text = trimPathPunctuation(String(value || "").trim());
  if (!text) return undefined;
  const pure = extractPurePath(text);
  if (DECIMAL_LIKE.test(pure)) return undefined;
  // `.` / `..` / `./` / `../` 只是 shell 里的相对参照，不是可打开的目标。
  if (/^\.{1,2}[\\/]?$/.test(pure)) return undefined;
  if (IDENTIFIER.test(pure)) return "symbol";
  if (pure.endsWith("/") || pure.endsWith("\\")) return "directory";
  if (isAbsoluteChatPath(pure)) {
    // `E:\out\` 已在上面判成目录；这里按最后一段有无「点后缀」区分文件 / 目录。
    const lastName = pure.split(/[\\/]/).filter(Boolean).pop() || "";
    return lastName.includes(".") ? "file" : "directory";
  }
  if (RELATIVE.test(pure) || FILENAME.test(pure)) {
    const lastName = pure.split(/[\\/]/).filter(Boolean).pop() || "";
    return lastName.includes(".") ? "file" : "directory";
  }
  return undefined;
}

/** `detectChatPathType` 的完整版：命中时连纯路径与行范围一起给出。 */
export function detectChatPath(value: string): DetectedChatPath | NotAPath {
  const text = trimPathPunctuation(String(value || "").trim());
  const kind = detectChatPathType(text);
  if (!kind) return { isPath: false };
  return { isPath: true, kind, purePath: extractPurePath(text), range: parseLineRange(text) };
}

/**
 * 该不该把一段行内代码当路径（打开预览栏 / 资源管理器）。
 *
 * **只服务于反引号里的内容**：对齐 WorkBuddy 的做法（解包 app.asar 核实，`detectPath`
 * 只在 `MarkdownInlineCodeComponent` 里调用）——正文里裸写的路径不处理，所以这里不需要
 * “扫描正文时怎样少误报”那类判据，可以用宽松的 detectChatPathType。
 *
 * 调用方是 `InlineCodePath`，它在调用前已经把 `symbol`（单段标识符）排除了。
 */
export function isChatPathLike(value: string): boolean {
  const kind = detectChatPathType(value);
  return kind === "file" || kind === "directory";
}

// --- 绝对路径归一化（与 lib/artifacts.ts 同一套语义）------------------------

function normalizeSegments(path: string): string {
  const slash = path.replace(/\\/g, "/");
  const drive = slash.match(/^([a-zA-Z]:)(\/|$)/)?.[1] || "";
  const rooted = !!drive || slash.startsWith("/");
  const body = drive ? slash.slice(drive.length) : slash;
  const parts: string[] = [];
  for (const part of body.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!rooted) parts.push(part);
      continue;
    }
    parts.push(part);
  }
  const prefix = drive ? `${drive}/` : rooted ? "/" : "";
  return prefix + parts.join("/");
}

/**
 * 把会话里出现的路径变成主进程能直接 `statSync` 的绝对路径。
 *
 * - Windows 绝对路径 / UNC / POSIX 根：原样归一化；
 * - Git Bash 挂载点 `/e/a/b` → `E:/a/b`（用户在 bash 里看到的就是这个写法）；
 * - 其余按「相对 cwd」处理。没有 cwd 时返回归一化后的原值（多半打不开，交给存在性校验挡掉）。
 */
export function resolveChatPath(rawPath: string, cwd?: string | null): string {
  const raw = trimPathPunctuation(String(rawPath || "").trim());
  if (!raw) return "";
  const msys = raw.match(/^\/([a-zA-Z])\/(.*)$/);
  if (msys) return normalizeSegments(`${msys[1].toUpperCase()}:/${msys[2]}`);
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("/")) {
    return normalizeSegments(raw);
  }
  if (!cwd) return normalizeSegments(raw);
  return normalizeSegments(`${cwd.replace(/\\/g, "/")}/${raw}`);
}

// --- 显示 -------------------------------------------------------------------

/** 行范围后缀（`#L12` / `#L12-L20`）；没有就是空串。 */
export function lineRangeSuffix(range?: { start: number; end?: number }): string {
  if (!range) return "";
  return range.end ? `#L${range.start}-L${range.end}` : `#L${range.start}`;
}
