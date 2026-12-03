import assert from "node:assert/strict";
import {
  detectChatPath,
  detectChatPathType,
  extractPurePath,
  looksLikeChatPath,
  parseLineRange,
  resolveChatPath,
  lineRangeSuffix,
  trimPathPunctuation,
  truncateChatPath,
} from "../src/renderer/src/lib/chat-path.ts";

// --- Windows 绝对路径 -------------------------------------------------------
assert.equal(detectChatPathType("E:\\MyWorkspace\\a\\b.png"), "file");
assert.equal(detectChatPathType("E:\\MyWorkspace\\a\\"), "directory");
assert.equal(detectChatPathType("E:/MyWorkspace/a"), "directory");
assert.equal(detectChatPathType("E:/MyWorkspace/a.ts"), "file");
assert.equal(detectChatPathType("\\\\srv\\share\\x.md"), "file");

// --- Git Bash 挂载点 --------------------------------------------------------
assert.equal(detectChatPathType("/e/MyWorkspace/a.ts"), "file");
assert.equal(detectChatPathType("/e/MyWorkspace/a"), "directory");

// --- 相对路径 / 裸文件名 ----------------------------------------------------
assert.equal(detectChatPathType("src/renderer/src/lib/chat-path.ts"), "file");
assert.equal(detectChatPathType("main.ts"), "file");
assert.equal(detectChatPathType("报告-2026-12.docx"), "file");
assert.equal(detectChatPathType("dist/"), "directory");

// --- 不该认的 ---------------------------------------------------------------
assert.equal(detectChatPathType("hello world"), undefined);
assert.equal(detectChatPathType("1.5"), undefined, "版本号/小数不是文件名");
assert.equal(detectChatPathType("./"), undefined);
assert.equal(detectChatPathType(".."), undefined);
assert.equal(detectChatPathType(""), undefined);
assert.equal(detectChatPathType("npm run typecheck"), undefined);
// 符号仍能被识别（行内代码专用），但不进「裸路径」候选池
assert.equal(detectChatPathType("buildTail"), "symbol");
assert.equal(looksLikeChatPath("buildTail"), false);
assert.equal(looksLikeChatPath("main.ts"), true);

// --- 行范围 ----------------------------------------------------------------
assert.deepEqual(parseLineRange("src/a.ts#L12"), { start: 12 });
assert.deepEqual(parseLineRange("src/a.ts#L12-L20"), { start: 12, end: 20 });
assert.deepEqual(parseLineRange("E:\\a\\b.ts#L12-L3"), { start: 12 }, "end < start 时只保留起点");
assert.equal(parseLineRange("E:\\a\\b.ts#L3-2"), undefined, "`#L3-2` 不是约定写法，不当行范围");
assert.equal(parseLineRange("src/a.ts"), undefined);
assert.equal(extractPurePath("src/a.ts#L12-L20"), "src/a.ts");
assert.equal(lineRangeSuffix({ start: 12 }), "#L12");
assert.equal(lineRangeSuffix({ start: 12, end: 20 }), "#L12-L20");
assert.equal(lineRangeSuffix(undefined), "");
const withRange = detectChatPath("src/a.ts#L12-L20");
assert.equal(withRange.isPath, true);
assert.equal(withRange.kind, "file");
assert.equal(withRange.purePath, "src/a.ts");
assert.deepEqual(withRange.range, { start: 12, end: 20 });

// --- 尾标点 ----------------------------------------------------------------
assert.equal(trimPathPunctuation("E:\\out\\a.md."), "E:\\out\\a.md");
assert.equal(trimPathPunctuation("a.md,"), "a.md");
assert.equal(trimPathPunctuation("C:\\Program Files (x86)"), "C:\\Program Files (x86)", "配对的括号属于路径");
assert.equal(trimPathPunctuation("见 E:\\out\\a.md)"), "见 E:\\out\\a.md", "多出来的右括号是句法标点");

// --- 绝对路径归一化 ---------------------------------------------------------
assert.equal(resolveChatPath("E:\\a\\b", "E:\\proj"), "E:/a/b");
assert.equal(resolveChatPath("/e/a/b", "E:\\proj"), "E:/a/b");
assert.equal(resolveChatPath("./src/a.ts", "E:\\MyWorkspace\\proj"), "E:/MyWorkspace/proj/src/a.ts");
assert.equal(resolveChatPath("../x/y.ts", "E:\\MyWorkspace\\proj"), "E:/MyWorkspace/x/y.ts");
assert.equal(resolveChatPath("src/a.ts", "E:/MyWorkspace/proj/"), "E:/MyWorkspace/proj/src/a.ts");
assert.equal(resolveChatPath("..\\..\\..\\x", "E:\\a\\b"), "E:/x", "不许穿过盘符根");
assert.equal(resolveChatPath("/abs/x.ts", "E:\\proj"), "/abs/x.ts", "POSIX 根不拼 cwd");
assert.equal(resolveChatPath("main.ts", undefined), "main.ts", "没有 cwd 时保留原样，交给存在性校验挡掉");

// --- 展示 ------------------------------------------------------------------
assert.equal(truncateChatPath("a.ts"), "a.ts");
const long = "E:\\MyWorkspace\\Project\\MPI\\src\\renderer\\src\\lib\\chat-path.ts";
const shown = truncateChatPath(long, 40);
assert.ok(shown.length <= 40, `截断后应 <= 40，实际 ${shown.length}`);
assert.ok(shown.endsWith("chat-path.ts"), "结尾必须保留文件名");
assert.ok(shown.startsWith("…"), "前缀用省略号");
const noDir = truncateChatPath("x".repeat(60), 40);
assert.ok(noDir.includes("..."), "没有目录段时退回中间省略");

console.log("chat-path: ok");
