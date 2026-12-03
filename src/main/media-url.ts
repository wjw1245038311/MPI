/**
 * Pure URL helpers for the mpimedia:// scheme (see media-protocol.ts).
 *
 * 为什么要有这个协议（而不是直接 `<video src="file:///…">`）：
 *  - 开发态渲染层跑在 http:// (Vite)，http 页面不能加载 file:// 资源；
 *  - 打包态虽然同源，但本机路径直接暴露给渲染层 DOM 也不利于以后收紧；
 *  - 视频必须支持 HTTP Range，否则拖不动进度条（浏览器会整段下载）。
 *
 * 与 mpipdf:// 同一套形态：payload 放 pathname（hostname 会被 URL 解析器小写化，
 * 而 Windows 路径区分大小写）。文件本身由主进程重新校验，URL 只是「用户刚点开的那份」。
 */
export const MEDIA_SCHEME = "mpimedia";

/** 绝对路径 → 播放地址（payload 走 base64url，pathname 保留大小写）。 */
export function mediaViewerUrl(absPath: string): string {
  return `${MEDIA_SCHEME}://file/${Buffer.from(absPath, "utf8").toString("base64url")}`;
}

/** 播放地址 → 绝对路径（解析失败返回空串）。 */
export function mediaUrlToPath(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${MEDIA_SCHEME}:`) return "";
    const encoded = decodeURIComponent(parsed.pathname).replace(/^\//, "");
    return Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return "";
  }
}
