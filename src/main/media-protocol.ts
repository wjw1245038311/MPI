import { createReadStream, statSync } from "node:fs";
import { protocol } from "electron";
import { MEDIA_SCHEME as SCHEME, mediaUrlToPath } from "./media-url.ts";
import { mediaMimeFor, parseRangeHeader } from "./media-kinds.ts";

/**
 * 预览栏里的视频/音频：把本机文件按 `mpimedia://` 提供服务，**支持 Range**。
 *
 * 为什么不用 `readPreview` 那套 base64：视频动辄几百 MB，base64 会让 IPC + 渲染层
 * 各背一份（且无法拖进度条）。这里只把「流」给 Chromium，拖动进度条时按
 * `Range: bytes=…` 读切片。
 *
 * 安全边界：URL 只能由主进程构造（预览栏打开的那份文件），handler 再校验一次
 * 「绝对路径 + 确实是普通文件」。不做目录白名单是因为预览栏本来就能打开任意路径
 * （用户点的产物可能在任意盘符）；能拿到 URL 等于已经拿到了本机读取权限。
 */

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        // stream 是拖进度条的前提：没有它 Chromium 会退化成整段下载。
        stream: true,
      },
    },
  ]);
}

export function registerMediaProtocol(): void {
  protocol.handle(SCHEME, (request) => {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405 });
      }
      const absPath = mediaUrlToPath(request.url);
      if (!absPath) return new Response("Bad request", { status: 400 });
      let st;
      try {
        st = statSync(absPath);
      } catch {
        return new Response("Not found", { status: 404 });
      }
      if (!st.isFile()) return new Response("Not a file", { status: 415 });

      const size = st.size;
      const headers: Record<string, string> = {
        "Content-Type": mediaMimeFor(absPath),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      };
      const range = parseRangeHeader(request.headers.get("range"), size);
      if (range) {
        const length = range.end - range.start + 1;
        const body = request.method === "HEAD" ? null : (createReadStream(absPath, { start: range.start, end: range.end }) as any);
        return new Response(body, {
          status: 206,
          headers: {
            ...headers,
            "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
            "Content-Length": String(length),
          },
        });
      }
      const body = request.method === "HEAD" ? null : (createReadStream(absPath) as any);
      return new Response(body, { status: 200, headers: { ...headers, "Content-Length": String(size) } });
    } catch (error) {
      return new Response(String((error as Error)?.message || "media request failed"), { status: 400 });
    }
  });
}
