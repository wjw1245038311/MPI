/**
 * 内置 Git（PortableGit）的清单与路径规则 —— 纯逻辑，不 import electron。
 *
 * 拆成两份的原因与 `pdf-viewer-url.ts` 相同：主进程那边要读 `process.resourcesPath`、
 * 要 spawn 解压，无法在 node 里验证；而「什么算一份合法的内置 Git 归档」是安全边界，
 * 必须能被 `scripts/test-git-runtime.mjs` 直接跑。
 *
 * 为什么内置 PortableGit 而不是官方的 MinGit（实测，2026-12-03）：
 *   MinGit-2.56.1.2-64-bit（zip 50.2MB / 解包 123MB）没有 `bin/bash.exe`（只有
 *   `usr/bin/sh.exe`），缺 cygpath/which/sleep/tar/gzip，`<(…)` 进程替换失败
 *   （`/dev/fd/63: No such file or directory`）。它能给应用「调 git」，不能当 agent 的 shell。
 *   完整版 PortableGit（66.4MB 自解压 / 解包 132MB）这些都正常。
 */

export interface GitRuntimeManifest {
  schema: 1;
  /** 只用于清单校验的显式标记，与 runtime-manifest 同形。 */
  embedded: true;
  /** PortableGit 的完整版本号，如 `2.55.0.windows.3`。 */
  gitVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  /** `git-release/` 下的归档文件名（普通 zip，Windows 自带 tar.exe 能解）。 */
  fileName: string;
  size: number;
  /** base64(sha512)，与 runtime-package 一致。 */
  sha512: string;
  /** 打包来源（本机 Git 目录 / 官方发布），只用于诊断与可追溯。 */
  source?: string;
}

/** 归档名必须是 `PortableGit-<版本>-<arch>.zip`：解压后我们要找的就是这个版本的目录。 */
const ARCHIVE_NAME = /^PortableGit-[0-9][0-9A-Za-z._-]*\.zip$/;

export function isValidGitVersion(version: string): boolean {
  return /^[0-9][0-9A-Za-z._-]*$/.test(version);
}

/** 解包完成后要用的入口：`bin/bash.exe`（POSIX 文档指定的那个，它会准备好 MSYS 环境）。 */
export function gitBashRelativeSegments(): string[] {
  return ["bin", "bash.exe"];
}

/**
 * 版本目录。故意**不**把分隔符改成 `/`：这个路径会直接交给 `statSync` /
 * `spawn(tar.exe)`，保持与调用方（node:path 的 join）同一种写法，少一处转换少一类坑。
 */
export function gitRuntimeRootForVersion(baseDir: string, version: string): string {
  if (!isValidGitVersion(version)) throw new Error(`invalid git version: ${version}`);
  return `${baseDir.replace(/[\\/]+$/, "")}/${version}`;
}

/**
 * 校验一份清单。任何一项不符都返回 null（调用方按「没有内置 Git」处理），
 * 不抛异常：内置运行时永远是可选增强，不该因为它把会话启动搞挂。
 */
export function parseGitRuntimeManifest(raw: unknown, platform: string, arch: string): GitRuntimeManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Partial<GitRuntimeManifest>;
  if (parsed.schema !== 1 || parsed.embedded !== true) return null;
  if (parsed.platform !== platform || parsed.arch !== arch) return null;
  if (typeof parsed.gitVersion !== "string" || !isValidGitVersion(parsed.gitVersion)) return null;
  if (typeof parsed.fileName !== "string" || !ARCHIVE_NAME.test(parsed.fileName)) return null;
  if (typeof parsed.size !== "number" || !Number.isFinite(parsed.size) || parsed.size <= 0) return null;
  if (typeof parsed.sha512 !== "string" || parsed.sha512.length < 32) return null;
  return parsed as GitRuntimeManifest;
}

/**
 * 解包后的目录是否「真的能用」。
 *
 * 只判 `bin/bash.exe` 不够：MSYS 需要 `usr/bin` 整套（bash.exe 真身在那里），
 * 一个只拷了 launcher 的残缺目录会「能启动、跑什么都是 command not found」；
 * `git.exe` 也一起判，因为 agent 确实会调 git。
 *
 * 存在性探测由调用方注入（主进程传 existsSync，测试传假目录）：本模块不引 node:fs，
 * 也不用模块级可变量——两个调用方共用一份清单，但互不污染。
 */
export function requiredGitEntries(): string[] {
  return ["bin/bash.exe", "usr/bin/bash.exe", "usr/bin/msys-2.0.dll", "cmd/git.exe", "usr/bin/uname.exe"];
}

/** 缺哪几项（空数组 = 可用）。可用性判断与诊断日志共用这一份清单，不会两边漂移。 */
export function missingGitRootEntries(
  root: string,
  joinPath: (a: string, b: string) => string,
  exists: (path: string) => boolean,
): string[] {
  return requiredGitEntries().filter((rel) => !exists(joinPath(root, rel)));
}

export function isUsableGitRoot(
  root: string,
  joinPath: (a: string, b: string) => string,
  exists: (path: string) => boolean,
): boolean {
  return missingGitRootEntries(root, joinPath, exists).length === 0;
}
