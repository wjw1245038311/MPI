/**
 * 静态检查：沙箱骨架脚本内部**不能**出现字面 `</script`。
 *
 * 背景（真机事故，2026-12-01）：给骨架加功能时写了一句
 *     out += '</script';
 * 这个字符串出现在 HTML 的 <script> 里，会把标签提前闭合，后面的脚本全被当成
 * 文本 —— 结果是**所有面板一片空白、且没有任何报错**（因为 HTML 解析层面完全合法）。
 * 这条检查就是防这个：骨架是拼进 <script>…</script> 的，里面任何地方都不能有
 * 字面 `</script`，必须写成 `<\/script`（或字符串拼接）。
 *
 *   node scripts/test-widget-sandbox-escape.mjs
 * 期望末行 "ALL CHECKS PASSED"，退出码 0。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "src", "shared", "widget-sandbox.ts");

const raw = fs.readFileSync(SRC, "utf8");
const src = raw.split(String.fromCharCode(13)).join(""); // 去 CR，兼容 CRLF

const START = "export const WIDGET_SANDBOX_SCRIPT = String.raw`";
const s0 = src.indexOf(START);
if (s0 === -1) {
  console.error("FAIL  找不到 SANDBOX_SCRIPT");
  process.exit(1);
}
// 起始反引号就在 "String.raw" 之后，不能按 START.length 偏移（含 ` 会算错）
const bodyStart = src.indexOf("String.raw`", s0) + "String.raw`".length;
const bodyEnd = src.indexOf(String.fromCharCode(10) + "`;", bodyStart);
if (bodyEnd === -1) {
  console.error("FAIL  找不到骨架脚本的结束标记");
  process.exit(1);
}
const skeleton = src.slice(bodyStart, bodyEnd);

let fails = 0;
function check(ok, label, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok || detail === undefined ? "" : `  →  ${detail}`}`);
  if (!ok) fails += 1;
}

// 1) 骨架里不能有字面 </script
const hits = [...skeleton.matchAll(/<\/script/gi)];
const lines = hits.map((h) => {
  const upto = skeleton.slice(0, h.index);
  const lineNo = upto.split("\n").length;
  const text = skeleton.split("\n")[lineNo - 1] || "";
  return `第 ${lineNo} 行: ${text.trim().slice(0, 70)}`;
});
check(hits.length === 0, "骨架脚本内无字面 </script（会提前闭合宿主标签）", lines.join(" | "));

// 2) 骨架必须是合法 JS（语法错同样会让面板全白）
//    用 new Function 做语法检查，不执行（body 里有 return 之外的东西会抛，所以只解析）
let syntaxOk = true;
let syntaxErr = "";
try {
  // eslint-disable-next-line no-new-func
  new Function(skeleton);
} catch (e) {
  syntaxOk = false;
  syntaxErr = e && e.message;
}
check(syntaxOk, "骨架脚本语法合法", syntaxErr);

// 3) 骨架长度下限：防止抽取出空串还"通过"
check(skeleton.length > 5000, "骨架脚本非空且完整", `${skeleton.length} 字符`);

// 4) 关键函数都在（防止误删）
for (const fn of ["repairScriptTags", "render", "applyTheme", "bindImageHandlers", "exportAsImage"]) {
  check(skeleton.includes(`function ${fn}`), `骨架含 ${fn}()`, "");
}

console.log(fails ? `\nFAILED (${fails})` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
