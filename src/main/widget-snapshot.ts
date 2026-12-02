/**
 * 对话内 HTML 面板（Widget）的「在预览栏打开」落盘层。
 *
 * 为什么需要落盘：面板内容活在沙箱 iframe 里，只存在于那条消息的气泡中。
 * 消息一多就被滚走，而面板本身往往是要反复操作的计算器 / 数据表 ——
 * 用户需要的是一个能长期停留的位置。右侧预览栏（`pi-preview:` 协议 + 标签页）
 * 正好是那个位置，但它只认磁盘文件，所以这里把面板 HTML 写一份进去。
 *
 * 目录独立于 `chat-attachments`：那些是用户上传的内容，这些是模型产出的可丢弃副本，
 * 两者清理策略不同（这里按总量从旧到新删，删了只是「预览栏里那个标签打不开」）。
 *
 * 安全：文件名由本模块生成（uuid + 固定后缀），不接受调用方拼路径；
 * 内容上限 1MB，超出返回 null 让调用方提示「面板过大」。
 */
import { app } from "electron";
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const WIDGET_SNAPSHOT_DIR = "widget-snapshots";
/** 目录总量上限：面板 HTML 都是几十 KB，16MB 足够放几百个。 */
export const WIDGET_SNAPSHOT_MAX_BYTES = 16 * 1024 * 1024;
/** 单个面板 HTML 上限（与渲染侧「过大就不落盘」保持一致）。 */
export const WIDGET_SNAPSHOT_MAX_HTML = 1024 * 1024;

function dir(create = true): string {
  const target = join(app.getPath("userData"), WIDGET_SNAPSHOT_DIR);
  if (create) mkdirSync(target, { recursive: true });
  return target;
}

/** 标题 → 安全文件名片段（保留可读性，去掉路径与保留字符）。 */
function slug(title: string): string {
  const base = String(title || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return base || "widget";
}

/** 超过总量上限时按 mtime 从旧到新删到限额内。 */
function prune(keepBytes: number): void {
  let entries: { path: string; size: number; mtime: number }[];
  try {
    entries = readdirSync(dir(false))
      .filter((name) => name.toLowerCase().endsWith(".html"))
      .map((name) => {
        const path = join(dir(false), name);
        const st = statSync(path);
        return { path, size: st.size, mtime: st.mtimeMs };
      });
  } catch {
    return;
  }
  let total = entries.reduce((sum, e) => sum + e.size, 0);
  if (total <= WIDGET_SNAPSHOT_MAX_BYTES) return;
  entries.sort((a, b) => a.mtime - b.mtime);
  for (const entry of entries) {
    if (total + keepBytes <= WIDGET_SNAPSHOT_MAX_BYTES) break;
    try {
      unlinkSync(entry.path);
      total -= entry.size;
    } catch {
      /* 删不掉就跳过，不阻塞写入 */
    }
  }
}

/**
 * 把一份自包含 HTML 写到快照目录，返回绝对路径（可直接喂给 openPreview）。
 * 超过上限或写入失败返回 null —— 调用方据此提示，而不是抛错打断用户操作。
 */
export function saveWidgetSnapshot(html: string, title = "widget"): string | null {
  const body = String(html || "");
  if (!body.trim()) return null;
  if (Buffer.byteLength(body, "utf8") > WIDGET_SNAPSHOT_MAX_HTML) return null;
  try {
    prune(Buffer.byteLength(body, "utf8"));
    const name = `${randomUUID()}-${slug(title)}.html`;
    const target = join(dir(), name);
    writeFileSync(target, body, "utf8");
    return target;
  } catch {
    return null;
  }
}
