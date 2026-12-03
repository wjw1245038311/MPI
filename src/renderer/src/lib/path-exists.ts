/**
 * 「这个路径在磁盘上真的存在吗」的查询层（渲染层用）。
 *
 * 为什么要单独一层：
 *  1. **批量**：一段回复里可能有十几个候选路径。逐个 `ipcRenderer.invoke` 会让流式
 *     渲染抖动，所以同一 tick 内的请求合批成一次 `app:statPaths`（主进程只 stat，不读）。
 *  2. **缓存**：切会话/重挂载会重新问同一批路径；按绝对路径缓存结果，上限内 LRU 淘汰。
 *  3. **失败即静默**：非 Electron 环境（node 单测）或旧 preload 没有这个 API 时一律
 *     当作「不存在」，路径保持原文 —— 与「没校验就不变链接」的原则一致。
 */

export type PathTargetKind = "file" | "dir";

const MAX_ENTRIES = 600;

/** 归一化后的绝对路径 → 命中类型；`null` = 查过但不存在。 */
const cache = new Map<string, PathTargetKind | null>();
/** 待查询路径 → 兑现句柄（同一 tick 内同一个路径只查一次）。 */
const pending = new Map<string, (kind: PathTargetKind | null) => void>();
let flushHandle: ReturnType<typeof setTimeout> | null = null;

function key(absPath: string): string {
  return absPath.replace(/\\/g, "/").toLowerCase();
}

function remember(absPath: string, kind: PathTargetKind | null): void {
  const k = key(absPath);
  cache.delete(k);
  cache.set(k, kind);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/** 同步窥视：`undefined` = 还不知道，`null` = 查过不存在。 */
export function peekPathKind(absPath: string | null | undefined): PathTargetKind | null | undefined {
  if (!absPath) return null;
  return cache.get(key(absPath));
}

async function flush(): Promise<void> {
  flushHandle = null;
  const batch = [...pending.keys()];
  if (!batch.length) return;
  const resolvers = new Map(pending);
  pending.clear();
  let result: Record<string, PathTargetKind> = {};
  try {
    const stat = window.pi?.app?.statPaths;
    if (typeof stat === "function") result = (await stat(batch)) || {};
  } catch {
    result = {}; // 主进程异常 → 全部视为不存在（宁可不变链接）
  }
  for (const [path, resolve] of resolvers) {
    const hit = result[path];
    const kind: PathTargetKind | null = hit === "file" || hit === "dir" ? hit : null;
    remember(path, kind);
    resolve(kind);
  }
}

/**
 * 查询一个绝对路径；同一 tick 内的重复调用共享结果。**永不 reject**。
 */
export function lookupPathKind(absPath: string): Promise<PathTargetKind | null> {
  if (!absPath) return Promise.resolve(null);
  const cached = cache.get(key(absPath));
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = pending.get(absPath);
  if (existing) {
    return new Promise((resolve) => {
      // 转一层：同一个路径的多个订阅者各自拿到结果，互不覆盖。
      pending.set(absPath, (kind) => {
        existing(kind);
        resolve(kind);
      });
    });
  }
  const promise = new Promise<PathTargetKind | null>((resolve) => {
    pending.set(absPath, resolve);
  });
  if (!flushHandle) flushHandle = setTimeout(() => void flush(), 0);
  return promise;
}

/** 测试/诊断用：清空缓存。 */
export function clearPathKindCache(): void {
  cache.clear();
}
