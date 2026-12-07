import { writeFileSync } from "node:fs";
import { join } from "node:path";
import subagentSource from "./mpi-subagent-ext.ts?raw";

/**
 * subagent bridge（mpi-subagent-ext.ts）以 raw 字符串打进主进程，
 * 运行时写到 userData，再随 `pi --extension <path>` 加载到每个线程 ——
 * 与权限门、后台任务、todo 等 bridge 同一模式。
 */

let cachedPath: string | null = null;

/** 把 subagent 扩展写入 userData（一次）并返回绝对路径。 */
export function ensureSubagentExtension(userDataDir: string): string {
  if (cachedPath) return cachedPath;
  const file = join(userDataDir, "mpi-subagent.ts");
  writeFileSync(file, subagentSource, "utf8");
  cachedPath = file;
  return file;
}
