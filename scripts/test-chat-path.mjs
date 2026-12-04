import assert from "node:assert/strict";
import { detectChatPath, isChatPathLike } from "../src/renderer/src/lib/chat-path.ts";

// 前提：这套判据**只服务于反引号里的内容**。正文裸路径不再扫描 —— 对齐 WorkBuddy
// （解包 app.asar 核实：`detectPath` 只在 MarkdownInlineCodeComponent 里被调用，
// rehype 管道里没有任何正文文本扫描插件）。所以这里可以放宽到「裸文件名也算」：
// 反引号本身就是作者显式标的意图，误判代价只是预览栏报一次不存在。

// --- 反引号里该认的 ---------------------------------------------------------
assert.equal(isChatPathLike("package.json"), true, "反引号里的裸文件名仍然可点");
assert.equal(isChatPathLike("src/main.ts"), true);
assert.equal(isChatPathLike("E:\\out\\a.pptx"), true);
assert.equal(isChatPathLike("/e/out/a.png"), true);
assert.equal(isChatPathLike("main.ts#L12"), true);

// --- 不该认的 ---------------------------------------------------------------
assert.equal(isChatPathLike("buildTail"), false, "单段标识符不是路径（symbol 走行内代码样式）");
assert.equal(isChatPathLike("npm run typecheck"), false, "含空格，不是单个路径");
assert.equal(isChatPathLike("1.5"), false, "版本号/小数不是文件名");
assert.equal(isChatPathLike("./"), false);
assert.equal(isChatPathLike(".."), false);
assert.equal(isChatPathLike(""), false);

// --- detectChatPath：行号范围 -------------------------------------------------
assert.deepEqual(detectChatPath("src/a.ts#L12").range, { start: 12 });
assert.deepEqual(detectChatPath("src/a.ts#L12-L20").range, { start: 12, end: 20 });
assert.deepEqual(detectChatPath("E:\\a\\b.ts#L12-L3").range, { start: 12 }, "end < start 时只保留起点");
assert.equal(detectChatPath("E:\\a\\b.ts#L3-2").range, undefined, "`#L3-2` 不是约定写法");
assert.equal(detectChatPath("src/a.ts").range, undefined);
// 纯路径要去掉行号后缀
assert.equal(detectChatPath("src/a.ts#L12").purePath, "src/a.ts");

console.log("chat-path: ok");
