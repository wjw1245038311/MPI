/**
 * 媒体类型与 Range 解析（纯函数，不 import electron —— node 测试可直接跑）。
 * 供 media-protocol.ts（注册协议）与 preview-service.ts（分类）共用。
 */

/** 播放器能直接吃的视频容器（与 WorkBuddy 的白名单同一取舍：不列 mkv/avi/flv）。 */
export const BROWSER_VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".ogv", ".mov"]);
export const BROWSER_AUDIO_EXTS = new Set([".mp3", ".m4a", ".aac", ".wav", ".ogg", ".opus", ".flac", ".weba"]);

/** 所有视频后缀（含需要转码的容器）。 */
export const ALL_VIDEO_EXTS = new Set([
  ...BROWSER_VIDEO_EXTS,
  ".mkv", ".avi", ".wmv", ".flv", ".mpeg", ".mpg", ".ts", ".m2ts", ".3gp", ".rmvb",
]);
/** 所有音频后缀。 */
export const ALL_AUDIO_EXTS = new Set([...BROWSER_AUDIO_EXTS, ".wma", ".aiff", ".amr"]);

const MIME_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
};

function extOf(absPath: string): string {
  const name = String(absPath || "");
  const slash = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
}

export function mediaMimeFor(absPath: string): string {
  return MIME_TYPES[extOf(absPath)] || "application/octet-stream";
}

/** `bytes=start-end` / `bytes=start-` / `bytes=-N`；不合法或越界返回 null。 */
export function parseRangeHeader(header: string | null, size: number): { start: number; end: number } | null {
  if (!header || size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;
  let start: number;
  let end: number;
  if (!rawStart) {
    // 后缀形式 bytes=-N：最后 N 字节
    const tail = Number(rawEnd);
    if (!Number.isFinite(tail) || tail <= 0) return null;
    start = Math.max(0, size - tail);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}
