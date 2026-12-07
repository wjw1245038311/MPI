import { writeFileSync } from "node:fs";
import { join } from "node:path";
import backgroundSource from "./mpi-background-ext.ts?raw";

/**
 * 后台 shell 任务 bridge（mpi-background-ext.ts）以 raw 字符串打进主进程，
 * 运行时写到 userData，再随 `pi --extension <path>` 加载到每个线程 —— 与权限门、
 * todo、选择等 bridge 同一模式。扩展只负责发起任务，进程由主进程托管。
 */

let cachedPath: string | null = null;

/** 把后台任务扩展写入 userData（一次）并返回绝对路径。 */
export function ensureBackgroundExtension(userDataDir: string): string {
  if (cachedPath) return cachedPath;
  const file = join(userDataDir, "mpi-background.ts");
  writeFileSync(file, backgroundSource, "utf8");
  cachedPath = file;
  return file;
}
