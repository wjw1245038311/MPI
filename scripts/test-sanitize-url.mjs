/**
 * URL 消毒的守卫：默认实现会把 Windows 绝对路径清成空串（图片显示异常的一半原因），
 * 这里只在 md-pipeline 里补上本地路径放行。本测试直接跑 sanitizeUrl。
 */
import assert from "node:assert/strict";
import { sanitizeUrl } from "../src/renderer/src/lib/md-pipeline.ts";

// --- 必须放行（图片/链接指向本机文件）--------------------------------------
assert.equal(sanitizeUrl("E:\\out\\a.png"), "E:\\out\\a.png");
assert.equal(sanitizeUrl("D:/proj/shot.jpg"), "D:/proj/shot.jpg");
assert.equal(sanitizeUrl("\\\\srv\\share\\a.png"), "\\\\srv\\share\\a.png");
assert.equal(sanitizeUrl("/e/out/a.png"), "/e/out/a.png");
assert.equal(sanitizeUrl("/abs/a.png"), "/abs/a.png");

// --- 必须保持原有行为 -------------------------------------------------------
assert.equal(sanitizeUrl("https://example.com/a.png"), "https://example.com/a.png");
assert.equal(sanitizeUrl("mailto:a@b.com"), "mailto:a@b.com");
assert.equal(sanitizeUrl("./rel/a.png"), "./rel/a.png");
assert.equal(sanitizeUrl("images/a.png"), "images/a.png");
assert.equal(sanitizeUrl("#anchor"), "#anchor");

// --- 必须仍然被拦 ----------------------------------------------------------
assert.equal(sanitizeUrl("javascript:alert(1)"), "");
assert.equal(sanitizeUrl("vbscript:msgbox"), "");
assert.equal(sanitizeUrl("data:text/html,<b>x</b>"), "");

console.log("sanitize-url: ok");
