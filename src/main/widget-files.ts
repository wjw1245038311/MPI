/**
 * P2-1 / P2-3：面板用到的本地文件能力。
 *
 * 两件事：
 *   1. `localImageAsDataUrl` —— 面板里 `<img src="相对路径">` 加载失败时，
 *      宿主读磁盘转 dataURL 让面板用。面板是 opaque origin，没有可解析的基准，
 *      也读不到磁盘（CSP img-src 只有 data:/blob:）。
 *   2. `saveWidgetHtml` / `saveWidgetImage` —— 把面板另存为 .html / .png。
 *
 * 安全边界：
 *   - 图片读取限定在「项目根目录之内 + 常见图片扩展名 + 单文件 8MB」。
 *     不限定目录等于让模型代码能读到整块磁盘（面板是不可信内容）。
 *   - 保存走系统对话框，用户点取消就不写。
 */
import { app, BrowserWindow, dialog } from "electron";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { mimeForName } from "./todo-attachment-protocol";

/** 允许内联进面板的图片类型。给得窄一点：只收真正能显示的位图。 */
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg", ".avif"]);
/** 单文件上限：面板里放张 8MB 图已经过分了。 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function inside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * 把面板里的图片 src 解析成绝对路径。
 *
 * `src` 可以是相对路径（相对项目根）、Windows 绝对路径、POSIX 绝对路径、file:// URL。
 * 一律要求最终落点在该 root 之内，否则返回 null —— 这是「不给出目录逃逸」的唯一闸口。
 */
function resolveImagePath(rawSrc: string, projectRoot?: string | null): string | null {
  let src = String(rawSrc || "").trim();
  if (!src) return null;
  if (/^file:\/\//i.test(src)) {
    try {
      src = decodeURIComponent(new URL(src).pathname);
      // Windows 的 file:///C:/x 会带前导斜杠
      if (/^\/[a-zA-Z]:\//.test(src)) src = src.slice(1);
    } catch {
      return null;
    }
  }
  // 去掉查询串 / 锚点（面板里常带 ?v=123 做缓存破坏）
  src = src.split("#")[0].split("?")[0];
  if (!src) return null;
  try {
    src = decodeURIComponent(src);
  } catch {
    /* 保留原样 */
  }

  const root = projectRoot && existsSync(projectRoot) ? realpathSync(projectRoot) : null;
  if (!root) return null;

  const candidate = /^[a-zA-Z]:[\\/]/.test(src) || src.startsWith("/") ? src : resolve(root, src);
  if (!existsSync(candidate)) return null;
  const real = realpathSync(candidate);
  if (!inside(root, real)) return null;
  if (!IMAGE_EXTS.has(extname(real).toLowerCase())) return null;
  if (!statSync(real).isFile()) return null;
  if (statSync(real).size > MAX_IMAGE_BYTES) return null;
  return real;
}

/** 读本地图片转 dataURL；任何不满足条件的情况都返回 null（面板保持原样，不报错）。 */
export function localImageAsDataUrl(rawSrc: string, projectRoot?: string | null): string | null {
  const real = resolveImagePath(rawSrc, projectRoot);
  if (!real) return null;
  try {
    const buf = readFileSync(real);
    return `data:${mimeForName(real)};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

/** 把面板 HTML 另存为文件（系统对话框）。返回保存路径或 null（取消 / 失败）。 */
export async function saveWidgetHtml(html: string, title = "widget"): Promise<string | null> {
  const body = String(html || "");
  if (!body.trim()) return null;
  const safe = String(title || "widget").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 60) || "widget";
  const win = BrowserWindow.getAllWindows()[0];
  const res = await dialog.showSaveDialog(win, {
    title: "保存面板",
    defaultPath: `${app.getPath("documents")}/${safe}.html`,
    filters: [{ name: "HTML", extensions: ["html"] }],
  });
  if (res.canceled || !res.filePath) return null;
  try {
    writeFileSync(res.filePath, body, "utf8");
    return res.filePath;
  } catch {
    return null;
  }
}

/** 把面板导出的 PNG（dataURL）另存为文件。 */
export async function saveWidgetImage(dataUrl: string, title = "widget"): Promise<string | null> {
  const match = /^data:image\/png;base64,(.+)$/i.exec(String(dataUrl || ""));
  if (!match) return null;
  const safe = String(title || "widget").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 60) || "widget";
  const win = BrowserWindow.getAllWindows()[0];
  const res = await dialog.showSaveDialog(win, {
    title: "保存面板截图",
    defaultPath: `${app.getPath("pictures")}/${safe}.png`,
    filters: [{ name: "PNG", extensions: ["png"] }],
  });
  if (res.canceled || !res.filePath) return null;
  try {
    writeFileSync(res.filePath, Buffer.from(match[1], "base64"));
    return res.filePath;
  } catch {
    return null;
  }
}

/** 项目根目录推断：优先显式传入，否则用会话 cwd。两者都没有时不做图片兜底。 */
export function resolveWidgetProjectRoot(explicit?: string | null, fallback?: string | null): string | null {
  for (const candidate of [explicit, fallback]) {
    if (candidate && existsSync(candidate)) {
      try {
        return statSync(realpathSync(candidate)).isDirectory() ? realpathSync(candidate) : dirname(realpathSync(candidate));
      } catch {
        /* 忽略 */
      }
    }
  }
  return null;
}
