/**
 * 正文里的「裸路径」候选 + hast 切分（纯函数，node 测试可直接 import）。
 *
 * 背景：模型常把产物路径直接写在正文里（`已生成到 E:\out\a.pptx`），Markdown 不会
 * 自动把它变成链接。这里负责识别候选，并且**在 hast 阶段切成独立元素** —— 之所以不在
 * remark 阶段做，是因为 remark-rehype 会把未知节点按 text 处理，而带 `data.hName`
 * 的自定义节点在 `rehype-raw` 之后会被重整回 text（实测）。hast 阶段切完就是最终形态，
 * 不再经过任何「会吃掉节点」的插件（唯一的 rehype-raw 在它之前）。
 *
 * **切分不等于变链接**：切出来的 `<span data-mpi-path>` 交给渲染层，由它拿会话 cwd
 * 拼绝对路径、问主进程文件在不在，存在才渲染成可点链接（P2-7 的要求）。
 */
import { looksLikeChatPath, trimPathPunctuation } from "./chat-path.ts";

export interface HastLikeNode {
  type?: string;
  tagName?: string;
  value?: string;
  children?: HastLikeNode[];
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * 扫描用的宽松候选：一段连续的非空白、非分隔字符的字符。
 *
 * 排除 CJK 句读（`，。；：！？、`）和成对引号/书名号：不加这条时
 * `已生成到 E:\out\a.pptx，请查看` 会整句粘成一个候选。ASCII 的 `.` / `,` / `)`
 * **不排除** —— 它们常出现在文件名与 `Program Files (x86)` 这类真实路径里，
 * 尾部由 `trimPathPunctuation` 处理。
 */
const CANDIDATE = /[^\s<>"'`|*，。；：！？、""''《》「」『』]+/g;

/** 这些容器里的文本不再加工（语义不同：行内代码/代码块/链接/标题）。 */
const SKIP_TAGS = new Set(["a", "code", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "script", "style"]);

/** 切分产物：普通文本 / 路径候选。 */
export interface PathSplitPart {
  kind: "text" | "path";
  value: string;
}

/**
 * 把一段文本按候选切分；没有命中返回 null（调用方省一次数组分配）。
 */
export function splitPathCandidates(
  value: string,
  isPath: (candidate: string) => boolean = looksLikeChatPath,
): PathSplitPart[] | null {
  if (!value) return null;
  // 快速路径：没有分隔符也没有「名字.后缀」形状，不可能命中。
  if (!value.includes("/") && !value.includes("\\") && !/\.\w{1,8}\b/.test(value)) return null;
  CANDIDATE.lastIndex = 0;
  const out: PathSplitPart[] = [];
  let cursor = 0;
  let hit = false;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE.exec(value))) {
    const raw = match[0];
    const start = match.index;
    const trimmed = trimPathPunctuation(raw);
    if (!trimmed || !isPath(trimmed)) continue;
    hit = true;
    if (start > cursor) out.push({ kind: "text", value: value.slice(cursor, start) });
    out.push({ kind: "path", value: trimmed });
    cursor = start + raw.length; // 尾随标点算进已消费的区间
    if (trimmed.length < raw.length) out.push({ kind: "text", value: raw.slice(trimmed.length) });
  }
  if (!hit) return null;
  if (cursor < value.length) out.push({ kind: "text", value: value.slice(cursor) });
  return out;
}

/**
 * rehype 插件：把文本节点里的路径候选换成 `<span data-mpi-path="…">`。
 *
 * 位置必须在 `rehype-raw` **之后**（见文件头）；本仓库的插件表保证这一点。
 */
export function rehypeMpiBarePaths(options?: { isPath?: (candidate: string) => boolean }) {
  const isPath = options?.isPath ?? looksLikeChatPath;
  return (tree: unknown) => {
    const walk = (node: HastLikeNode | undefined) => {
      if (!node || typeof node !== "object" || !Array.isArray(node.children)) return;
      if (node.tagName && SKIP_TAGS.has(node.tagName)) return;
      const next: HastLikeNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && typeof child.value === "string") {
          const parts = splitPathCandidates(child.value, isPath);
          if (!parts) {
            next.push(child);
            continue;
          }
          for (const part of parts) {
            if (part.kind === "path") {
              next.push({
                type: "element",
                tagName: "span",
                properties: { dataMpiPath: part.value },
                children: [{ type: "text", value: part.value }],
              });
            } else {
              next.push({ type: "text", value: part.value });
            }
          }
          continue;
        }
        walk(child);
        next.push(child);
      }
      node.children = next;
    };
    walk(tree as HastLikeNode);
  };
}
