/**
 * 手机端 widget 面板的解析层测试（P-5）。
 *
 * 覆盖两件事：
 *   1. `withChoiceSegments`（mobile/pwa/src/lib/choice-block.ts）能识别 panel 围栏，
 *      且 **流式中也要渲染**（面板走 update 帧，不像 choices 那样要等定稿）；
 *      解析不出内容时退回代码块，不吞内容。
 *   2. 用户消息里的围栏不会被升级成面板（由 ThreadView 的 choiceCtx 控制，
 *      这里断言解析层至少能区分：面板段的 html 是原文，调用方据此决定渲染）。
 *
 * 运行：node --experimental-transform-types scripts/test-pwa-widget.mjs
 */
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("./electron-stub-loader.mjs", import.meta.url));

const { withChoiceSegments } = await import("../mobile/pwa/src/lib/choice-block.ts");
const { parseSegments } = await import("../mobile/pwa/src/lib/markdown-lite.ts");
const { parseWidgetFence, isWidgetFenceLang, hasWidgetFence } = await import("../mobile/shared/widget-fence.ts");

let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

/** 把一段 markdown 走完整条手机端渲染链，返回段列表。 */
function segmentsOf(text, finalized) {
  return withChoiceSegments(parseSegments(text), finalized);
}

const BARE = "```widget\n<div id=\"a\">hi</div>\n<script>1</script>\n```";
const JSON_FENCE = '```show-widget\n{"title":"计算器","widget_code":"<div>1+1</div>"}\n```';

// --- 1. 语言标记与快速判定（与桌面端同一份实现，这里只确认手机端能 import 到） ----
ok("四种面板标记都识别，普通语言不误判", () => {
  for (const lang of ["widget", "show-widget", "show_widget", "visualizer_widget", "Widget"]) {
    assert.equal(isWidgetFenceLang(lang), true, lang);
  }
  for (const lang of ["html", "choices", "json", "", null]) {
    assert.equal(isWidgetFenceLang(lang), false, String(lang));
  }
});

ok("hasWidgetFence 只在行首围栏时命中（正文里讨论语法不误判）", () => {
  assert.equal(hasWidgetFence(BARE), true);
  assert.equal(hasWidgetFence("这里说一下 ```widget 的写法"), false);
});

// --- 2. 定稿：裸 HTML 围栏升级为面板段 ---------------------------------------
ok("定稿后裸 HTML 围栏 → widget 段，html 原样", () => {
  const segs = segmentsOf(`说明文字\n\n${BARE}`, true);
  const widgets = segs.filter((s) => s.kind === "widget");
  assert.equal(widgets.length, 1);
  assert.ok(widgets[0].data.html.includes('<div id="a">hi</div>'));
  assert.equal(widgets[0].closed, true);
  assert.ok(segs.some((s) => s.kind === "text" && s.text.includes("说明文字")));
});

ok("show-widget JSON 围栏取出 title 与 widget_code", () => {
  const segs = segmentsOf(JSON_FENCE, true);
  const w = segs.find((s) => s.kind === "widget");
  assert.ok(w, "应解析出面板段");
  assert.equal(w.data.title, "计算器");
  assert.equal(w.data.html, "<div>1+1</div>");
});

// --- 3. 流式：面板仍要渲染（与 choices 的规则不同） ---------------------------
ok("流式中（未定稿）面板也渲染成 widget 段 —— 面板走 update 帧", () => {
  const streaming = "```widget\n<div id=\"a\">hi";
  const segs = segmentsOf(streaming, false);
  const w = segs.find((s) => s.kind === "widget");
  assert.ok(w, "流式中的面板必须已经出现，否则用户看不到它边写边长");
  assert.equal(w.closed, false, "closed=false 表示要走 update 帧");
  assert.ok(w.data.html.includes("hi"));
});

ok("流式中未闭合的 <script> 被截掉（避免沙箱里语法错）", () => {
  const segs = segmentsOf('```widget\n<div>x</div>\n<script>const a = ', false);
  const w = segs.find((s) => s.kind === "widget");
  assert.ok(w);
  assert.ok(!w.data.html.includes("<script"), "未闭合的脚本块应被裁掉");
});

// --- 4. 退回代码块：解析不出内容 / 空白围栏 ----------------------------------
ok("show_widget 还没写到 widget_code（定稿）→ 保持代码块，不吞内容", () => {
  const segs = segmentsOf('```show-widget\n{"title":"加载中"}\n```', true);
  assert.equal(segs.filter((s) => s.kind === "widget").length, 0);
  assert.equal(segs.filter((s) => s.kind === "code").length, 1);
});

ok("choices 围栏不受面板逻辑影响（仍是 choice 段）", () => {
  const segs = segmentsOf('```choices\n[{"title":"Q","options":["A","B"]}]\n```', true);
  assert.equal(segs.filter((s) => s.kind === "choice").length, 1);
  assert.equal(segs.filter((s) => s.kind === "widget").length, 0);
});

ok("普通 html 围栏保持代码块（面板只认那四个语言标记）", () => {
  const segs = segmentsOf('```html\n<div>x</div>\n```', true);
  assert.equal(segs.filter((s) => s.kind === "widget").length, 0);
  assert.equal(segs.filter((s) => s.kind === "code").length, 1);
});

// --- 5. 与桌面端解析结果一致（同一份 src/shared，这里是回归保险） -------------
ok("parseWidgetFence 与桌面端共享实现同源（手机端 import 得到同样的结果）", () => {
  const a = parseWidgetFence("widget", "<p>hi</p>");
  assert.equal(a.html, "<p>hi</p>");
  const b = parseWidgetFence("show_widget", '{"widget_code":"<p>x</p>","title":"T"}');
  assert.equal(b.html, "<p>x</p>");
  assert.equal(b.title, "T");
});

console.log(`\n${passed} assertions passed.`);
