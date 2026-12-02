/**
 * 面板围栏解析断言（L1）。方案见 docs/MESSAGE-WIDGET-PLAN.md §4.1。
 *
 *   node --experimental-strip-types scripts/test-widget-fence.mjs
 *
 * 覆盖：裸 HTML / JSON / 别名 / 未闭合截断 / 无围栏原样返回 / 正文误判防护。
 */
import assert from "node:assert/strict";
import {
  hasWidgetFence,
  isWidgetFenceLang,
  parseWidgetFence,
  splitWidgetSegments,
  trimUnclosedScriptBlock,
} from "../src/renderer/src/lib/widget-fence.ts";

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

// --- 1. 语言标记判定 ---------------------------------------------------------
ok("isWidgetFenceLang 认识四种标记，拒绝普通语言", () => {
  for (const lang of ["widget", "show-widget", "show_widget", "visualizer_widget", "Widget", "SHOW-WIDGET"]) {
    assert.equal(isWidgetFenceLang(lang), true, `应识别 ${lang}`);
  }
  for (const lang of ["html", "javascript", "mermaid", "", null, undefined, "widgets"]) {
    assert.equal(isWidgetFenceLang(lang), false, `不应识别 ${lang}`);
  }
});

// --- 2. hasWidgetFence 快速判定 ---------------------------------------------
ok("hasWidgetFence 只认行首围栏，正文里提到围栏语法不误判", () => {
  assert.equal(hasWidgetFence("前言\n```widget\n<div>x</div>\n```"), true);
  assert.equal(hasWidgetFence("```show-widget\n{}\n```"), true);
  assert.equal(hasWidgetFence("  ```widget\n<div>x</div>\n```"), true, "允许缩进");
  assert.equal(hasWidgetFence("用 ```widget 围栏可以渲染面板"), false, "行内提及不算");
  assert.equal(hasWidgetFence("```html\n<div>x</div>\n```"), false);
  assert.equal(hasWidgetFence(""), false);
  assert.equal(hasWidgetFence(null), false);
});

// --- 3. 裸 HTML 围栏 --------------------------------------------------------
ok("裸 widget 围栏原样返回，无标题", () => {
  const data = parseWidgetFence("widget", "<div class=\"x\">hi</div>");
  assert.equal(data.html, '<div class="x">hi</div>');
  assert.equal(data.title, undefined);
});

// --- 4. JSON 围栏（完整）---------------------------------------------------
ok("show_widget 完整 JSON 取出 widget_code / title / loading_messages", () => {
  const raw = JSON.stringify({
    title: "下料计算器",
    widget_code: "<div id=\"root\"><input id=\"a\"></div>",
    loading_messages: ["正在求解…", "马上好"],
  });
  const data = parseWidgetFence("show_widget", raw);
  assert.equal(data.html, '<div id="root"><input id="a"></div>');
  assert.equal(data.title, "下料计算器");
  assert.deepEqual(data.loadingMessages, ["正在求解…", "马上好"]);
});

// --- 5. 别名等价 ------------------------------------------------------------
ok("show-widget / visualizer_widget 与 show_widget 等价", () => {
  const raw = JSON.stringify({ title: "T", widget_code: "<p>x</p>" });
  for (const lang of ["show-widget", "visualizer_widget"]) {
    const data = parseWidgetFence(lang, raw);
    assert.equal(data.html, "<p>x</p>", lang);
    assert.equal(data.title, "T", lang);
  }
});

// --- 6. 流式残片：JSON 未闭合 ------------------------------------------------
ok("show_widget 流式残片能取出部分 widget_code", () => {
  // 模型还在写，JSON 没有收尾（缺 "widget_code" 的闭合引号和右括号）
  const raw = '{\n  "title": "计算器",\n  "widget_code": "<div id=\\"root\\">\\n  <input>\\n</div>';
  const data = parseWidgetFence("show_widget", raw);
  assert.ok(data, "应返回残片数据");
  assert.equal(data.title, "计算器");
  assert.ok(data.html.includes("<input>"), `残片应含已写出的 HTML，实际：${data.html}`);
  assert.ok(!data.html.includes('\\"'), "转义引号应被还原");
  assert.ok(data.html.includes("\n"), "转义换行应被还原");
});

// --- 7. 未闭合 <script> 截断 -------------------------------------------------
ok("trimUnclosedScriptBlock 截掉写了一半的脚本块", () => {
  assert.equal(trimUnclosedScriptBlock("<div>a</div><script>const x = "), "<div>a</div>");
  assert.equal(
    trimUnclosedScriptBlock("<script>ok()</script><div>b</div>"),
    "<script>ok()</script><div>b</div>",
    "已闭合的脚本不动",
  );
  assert.equal(trimUnclosedScriptBlock("<div>无脚本</div>"), "<div>无脚本</div>");
  assert.equal(trimUnclosedScriptBlock(""), "");
});

// --- 8. 无围栏原样返回 ------------------------------------------------------
ok("splitWidgetSegments 对无围栏文本返回单个 text 段", () => {
  const segs = splitWidgetSegments("就是一段普通消息，没有面板。");
  assert.equal(segs.length, 1);
  assert.equal(segs[0].type, "text");
  assert.equal(segs[0].content, "就是一段普通消息，没有面板。");
});

// --- 9. 混排：前后文本 + 中间面板 --------------------------------------------
ok("splitWidgetSegments 正确切出 文本/面板/文本", () => {
  const src = [
    "先看这个：",
    "```show_widget",
    JSON.stringify({ title: "T", widget_code: "<b>x</b>" }),
    "```",
    "改数字即可。",
  ].join("\n");
  const segs = splitWidgetSegments(src);
  const types = segs.map((s) => s.type);
  assert.deepEqual(types, ["text", "widget", "text"], `实际：${types.join(",")}`);
  assert.equal(segs[1].data.html, "<b>x</b>");
  assert.equal(segs[1].data.title, "T");
});

// --- 10. 未闭合的整段围栏 ---------------------------------------------------
ok("splitWidgetSegments 对未闭合围栏给出面板残片而非丢弃", () => {
  const src = "开头\n```widget\n<div>写到一半";
  const segs = splitWidgetSegments(src);
  const widget = segs.find((s) => s.type === "widget");
  assert.ok(widget, "应产出 widget 段");
  assert.ok(widget.data.html.includes("写到一半"));
});

// --- 11. JSON 缺 widget_code ------------------------------------------------
ok("show_widget 缺 widget_code 时给出空 html（渲染侧走 loading）", () => {
  const data = parseWidgetFence("show_widget", '{"title": "只有标题"}');
  assert.equal(data.html, "");
  assert.equal(data.title, "只有标题");
});

// --- 12. 空内容不崩 --------------------------------------------------------
ok("空内容与空白内容不抛错", () => {
  assert.equal(parseWidgetFence("widget", "").html, "");
  assert.equal(parseWidgetFence("widget", null).html, "");
  assert.deepEqual(splitWidgetSegments(""), []);
  assert.deepEqual(splitWidgetSegments(null), []);
});

console.log(`\n${passed} assertions passed.`);
