import assert from "node:assert/strict";
import { splitPathCandidates, rehypeMpiBarePaths } from "../src/renderer/src/lib/rehype-bare-paths.ts";

// 注意：源码里要写双反斜杠，否则 "\a" / "\b" 会被当成转义序列。
const W = String.raw;

// --- 切分 ------------------------------------------------------------------
assert.equal(splitPathCandidates("没有路径的一句话"), null);
assert.equal(splitPathCandidates("版本 1.5 与 13.3"), null, "小数不当路径候选");

assert.deepEqual(splitPathCandidates("已生成到 E:\out\a.pptx，请查看"), [
  { kind: "text", value: "已生成到 " },
  { kind: "path", value: "E:\out\a.pptx" },
  { kind: "text", value: "，请查看" },
]);

const multi = splitPathCandidates("见 main.ts 与 a.md。");
assert.deepEqual(multi, [
  { kind: "text", value: "见 " },
  { kind: "path", value: "main.ts" },
  { kind: "text", value: " 与 " },
  { kind: "path", value: "a.md" },
  { kind: "text", value: "。" },
]);

// 尾标点必须还给文本
const trailing = splitPathCandidates("结果在 src/a.ts.");
assert.equal(trailing.at(-1).kind, "text");
assert.equal(trailing.at(-1).value, ".");

// --- hast 阶段 -------------------------------------------------------------
const hast = {
  type: "root",
  children: [
    {
      type: "element",
      tagName: "p",
      properties: {},
      children: [
        { type: "text", value: "产物 " },
        { type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "E:\a\b.png" }] },
        { type: "text", value: " 与 E:\out\c.mp4 两者。" },
        { type: "element", tagName: "a", properties: { href: "x.md" }, children: [{ type: "text", value: "x.md" }] },
      ],
    },
  ],
};
rehypeMpiBarePaths()(hast);
const p = hast.children[0];
const tags = p.children.map((c) => (c.type === "text" ? "text" : c.tagName));
assert.deepEqual(tags, ["text", "code", "text", "span", "text", "a"], `实际 ${JSON.stringify(tags)}`);
const span = p.children[3];
assert.equal(span.properties.dataMpiPath, "E:\out\c.mp4");
assert.equal(span.children[0].value, "E:\out\c.mp4");
// 行内代码与链接内部不再加工
assert.equal(p.children[1].children[0].value, "E:\a\b.png");
// 原文一个字都没丢
const rebuilt = p.children
  .map((c) => (c.type === "text" ? c.value : c.children.map((k) => k.value ?? "").join("")))
  .join("");
assert.equal(rebuilt, "产物 E:\a\b.png 与 E:\out\c.mp4 两者。x.md");

// 标题不加工
const h = { type: "root", children: [{ type: "element", tagName: "h2", properties: {}, children: [{ type: "text", value: "看 src/a.ts" }] }] };
rehypeMpiBarePaths()(h);
assert.equal(h.children[0].children.length, 1, "标题里的路径不切");

console.log("bare-paths: ok");
