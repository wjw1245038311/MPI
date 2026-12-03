import assert from "node:assert/strict";
import { mediaViewerUrl, mediaUrlToPath, MEDIA_SCHEME } from "../src/main/media-url.ts";
import { parseRangeHeader, BROWSER_VIDEO_EXTS, BROWSER_AUDIO_EXTS, mediaMimeFor } from "../src/main/media-kinds.ts";

// --- URL 往返 ---------------------------------------------------------------
const path = "E:\\My Workspace\\out\\产物 演示.mp4";
const url = mediaViewerUrl(path);
assert.ok(url.startsWith(`${MEDIA_SCHEME}://file/`), `URL 前缀不对: ${url}`);
assert.equal(mediaUrlToPath(url), path, "base64url 往返必须与原路径完全一致（大小写/空格/中文）");

const mixed = "C:\\Users\\Adam\\Video A.MOV";
assert.equal(mediaUrlToPath(mediaViewerUrl(mixed)), mixed, "hostname 小写化不能影响路径内容");
assert.equal(mediaUrlToPath("https://example.com/x"), "", "不是本协议 → 空串");
assert.equal(mediaUrlToPath("not a url"), "");

// --- Range ----------------------------------------------------------------
assert.deepEqual(parseRangeHeader("bytes=0-99", 1000), { start: 0, end: 99 });
assert.deepEqual(parseRangeHeader("bytes=500-", 1000), { start: 500, end: 999 });
assert.deepEqual(parseRangeHeader("bytes=-200", 1000), { start: 800, end: 999 });
assert.deepEqual(parseRangeHeader("bytes=0-99999", 1000), { start: 0, end: 999 }, "尾端越界要夹到文件末尾");
assert.equal(parseRangeHeader("bytes=1000-", 1000), null, "起点越界");
assert.equal(parseRangeHeader("bytes=99-10", 1000), null, "start > end");
assert.equal(parseRangeHeader(null, 1000), null);
assert.equal(parseRangeHeader("bytes=0-10", 0), null, "空文件不支持 Range");
assert.equal(parseRangeHeader("items=0-10", 1000), null);

// --- mime / 白名单 ---------------------------------------------------------
assert.equal(mediaMimeFor("a.MP4"), "video/mp4");
assert.equal(mediaMimeFor("a.webm"), "video/webm");
assert.equal(mediaMimeFor("a.mp3"), "audio/mpeg");
assert.equal(mediaMimeFor("a.unknown"), "application/octet-stream");
assert.ok(BROWSER_VIDEO_EXTS.has(".mp4"));
assert.ok(!BROWSER_VIDEO_EXTS.has(".mkv"), "mkv 不能在浏览器里直接播");
assert.ok(!BROWSER_VIDEO_EXTS.has(".avi"));
assert.ok(BROWSER_AUDIO_EXTS.has(".flac"));

console.log("media: ok");
