// 验证沙箱的 repairScriptTags：把转义写法的闭合标签还原。
// 直接从 src/shared/widget-sandbox.ts 抽取函数源码，避免手抄出错。

import fs from "node:fs";

// 源码可能是 CRLF，先归一化换行再定位，否则 "\n  }\n" 匹配不到
const src = fs.readFileSync("src/shared/widget-sandbox.ts", "utf8").replace(/\r\n/g, "\n");
const start = src.indexOf("  function repairScriptTags(input) {");
if (start === -1) throw new Error("repairScriptTags not found");
const end = src.indexOf("\n  }\n", start) + 4;
if (end < start) throw new Error("repairScriptTags end not found");
const fnSrc = src.slice(start, end);

// eslint-disable-next-line no-new-func
const repairScriptTags = new Function("return (" + fnSrc.trim() + ");")();

const BS = String.fromCharCode(92);
const cases = [
  ["<" + BS + "/script>", "</script>", "1 个反斜杠"],
  ["<" + BS + BS + "/script>", "</script>", "2 个反斜杠"],
  ["<" + BS + BS + BS + "/script>", "</script>", "3 个反斜杠"],
  ["</script>", "</script>", "0 个（正确写法，不能被改坏）"],
  ["<" + BS + "/SCRIPT>", "</script>", "大写"],
  ['<script src="a.js"><' + BS + "/script>", '<script src="a.js"></script>', "带属性的完整标签"],
  ["<" + BS + "/scripting>", "<" + BS + "/scripting>", "词边界：/scripting 不该被改"],
  ["<div>普通内容</div>", "<div>普通内容</div>", "普通 HTML 不受影响"],
  ["<" + BS + "/script >", "</script >", "尾部有空格"],
];

let fails = 0;
for (const [input, expect, label] of cases) {
  const out = repairScriptTags(input);
  const ok = out === expect;
  if (!ok) fails += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) {
    console.log(`      in  : ${JSON.stringify(input)}`);
    console.log(`      out : ${JSON.stringify(out)}`);
    console.log(`      want: ${JSON.stringify(expect)}`);
  }
}

// 真实场景：一段带两个 script 的 widget_code（模型常见写法）
const realWorld =
  '<div id="a">x</div><script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js"><' +
  BS +
  "/script><script>new Chart(document.getElementById('a'),{});<" +
  BS +
  "/script>";
const fixed = repairScriptTags(realWorld);
const scriptCount = (fixed.match(/<\/script>/g) || []).length;
const passedReal = scriptCount === 2;
if (!passedReal) fails += 1;
console.log(`${passedReal ? "PASS" : "FAIL"}  真实场景：两个 script 都能正确闭合（得到 ${scriptCount} 个）`);

console.log(fails ? `\nFAILED (${fails})` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
