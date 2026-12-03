import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { app } from "electron";
import { getConfigDir } from "./config";
import { appendDiagLog } from "./diag-log";
import { type GitRuntimeManifest, gitRuntimeRootForVersion, isUsableGitRoot, missingGitRootEntries, parseGitRuntimeManifest } from "./git-runtime-core.ts";

/**
 * 内置 Git（PortableGit）：随安装包带一份可控版本的 bash + git，首次启动解压到 userData。
 *
 * 为什么值得占这个体积（结论来自实测，不是猜测）
 * ------------------------------------------------
 * 没有可用的 Git Bash 时，`shell-resolver` 会退到 PowerShell —— 那意味着这一整条
 * POSIX 工具链（ripgrep/sed/gawk/find/tar…）与「路径写法只有一种方言」的约定同时失效，
 * 而这正是 MPI 之前所有「模型在 bash 里手写 PowerShell」类故障的源头
 * （见 docs/SHELL-ENVIRONMENT.md §1）。内置之后这类环境差异不再存在。
 *
 * 为什么用普通 zip 而不是官方的 `PortableGit-*.7z.exe`
 * --------------------------------------------------
 * 官方只出自解压包（7z SFX）。本机实测：用程序调它 `x -y -o<dir>` 240 秒没有产出任何文件
 * ——不能把它放进应用里等它自己解。所以构建期把解包好的目录压成普通 zip，运行时用
 * Windows 自带的 `System32\tar.exe` 解（libarchive 原生支持 zip，已在打包链路里用它的
 * -xzf 解运行时归档）。构建脚本见 scripts/bundle-git.mjs。
 *
 * 失败一律静默降级（返回 null）：内置运行时是增强项，不该因为它让会话起不来。
 */

let ensurePromise: Promise<string | null> | null = null;

function gitRuntimeBaseDir(): string {
  const dir = getConfigDir();
  if (!dir) throw new Error("config not loaded; cannot resolve git-runtime dir");
  return join(dir, "git-runtime");
}

function manifestLocation(): { manifest: string; archiveDir: string } | null {
  try {
    if (app.isPackaged) {
      const resourcesPath = (process as any).resourcesPath as string | undefined;
      if (!resourcesPath) return null;
      return { manifest: join(resourcesPath, "git-runtime-manifest.json"), archiveDir: join(resourcesPath, "git-package") };
    }
    // 开发态：直接用仓库里的产物，这样内置路径在 `npm run dev` 下也能真跑一遍。
    const appPath = app.getAppPath();
    return { manifest: join(appPath, "resources", "git-runtime-manifest.json"), archiveDir: join(appPath, "git-release") };
  } catch {
    return null;
  }
}

export function readGitRuntimeManifest(): { manifest: GitRuntimeManifest; archiveDir: string } | null {
  const loc = manifestLocation();
  if (!loc || !existsSync(loc.manifest)) return null;
  try {
    const parsed = parseGitRuntimeManifest(JSON.parse(readFileSync(loc.manifest, "utf8")), process.platform, process.arch);
    if (!parsed) return null;
    return { manifest: parsed, archiveDir: loc.archiveDir };
  } catch {
    return null;
  }
}

function targetRoot(version: string): string {
  return gitRuntimeRootForVersion(gitRuntimeBaseDir().replace(/\\/g, "/"), version);
}

function usable(root: string): boolean {
  return isUsableGitRoot(root, join, (path) => {
    try {
      return existsSync(path);
    } catch {
      return false;
    }
  });
}

/** 已解好就直接返回 bash 路径；没解（或残缺）返回 null。**同步、不触发解压**。 */
export function bundledGitBashPath(): string | null {
  const entry = readGitRuntimeManifest();
  if (!entry) return null;
  const root = targetRoot(entry.manifest.gitVersion);
  if (!usable(root)) return null;
  const bash = join(root, "bin", "bash.exe");
  return existsSync(bash) ? bash : null;
}

function tarBinary(): string {
  if (process.platform === "win32") return join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return "tar";
}

function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited with code ${code}${stderr ? `: ${stderr.trim().slice(-400)}` : ""}`));
    });
  });
}

async function sha512File(file: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("base64");
}

function rmSafe(target: string): void {
  try {
    rmSync(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  } catch {
    /* 占用中：留给下次 */
  }
}

/**
 * PortableGit 的 zip 把内容放在 `PortableGit/` 这一层里。取真正根：
 * 先看就地，再看唯一子目录；都不满足就报错（宁可不用内置，也不要把半个目录当运行时）。
 */
function archiveRoot(extracted: string): string | null {
  if (usable(extracted)) return extracted;
  return null;
}

async function installBundledGit(): Promise<string | null> {
  const entry = readGitRuntimeManifest();
  if (!entry) return null;
  const { manifest, archiveDir } = entry;
  const archive = join(archiveDir, manifest.fileName);
  if (!existsSync(archive)) {
    appendDiagLog(`[git-runtime] 归档缺失，跳过内置 Git：${archive}`);
    return null;
  }
  const target = targetRoot(manifest.gitVersion);
  if (usable(target)) return join(target, "bin", "bash.exe");

  const actualSize = statSync(archive).size;
  if (actualSize !== manifest.size) {
    appendDiagLog(`[git-runtime] 体积不符，跳过：expected=${manifest.size} got=${actualSize}`);
    return null;
  }
  const actualHash = await sha512File(archive);
  if (actualHash !== manifest.sha512) {
    appendDiagLog("[git-runtime] 校验失败，跳过内置 Git");
    return null;
  }

  const base = gitRuntimeBaseDir();
  const staging = join(base, `.staging-${process.pid}-${Date.now()}`);
  const extracted = join(staging, "extracted");
  const started = Date.now();
  try {
    rmSafe(staging);
    mkdirSync(extracted, { recursive: true });
    appendDiagLog(`[git-runtime] 开始解压 v${manifest.gitVersion}（约 ${Math.round(actualSize / 1048576)}MB 压缩）`);
    await runCommand(tarBinary(), ["-xf", archive, "-C", extracted]);
    const root = archiveRoot(extracted);
    if (!root) {
      const missing = missingGitRootEntries(extracted, join, (p) => existsSync(p));
      appendDiagLog(`[git-runtime] 解包后不完整，缺：${missing.join(", ")}`);
      return null;
    }
    mkdirSync(base, { recursive: true });
    rmSafe(target);
    renameSync(root, target);
    if (!usable(target)) {
      appendDiagLog("[git-runtime] 激活后目录不完整，放弃");
      rmSafe(target);
      return null;
    }
    appendDiagLog(`[git-runtime] 就绪 v${manifest.gitVersion} 用时 ${((Date.now() - started) / 1000).toFixed(1)}s`);
    const bash = join(target, "bin", "bash.exe");
    // 自测一次「解压出来的 bash 还是不是它」，而不是等第一条命令报错。
    // 重点测进程替换：zip 不携带 symlink 位，`dev/fd` 变成普通文件时只有这里能发现
    // （实测：带那种假 dev/fd 时 `diff <(echo a) <(echo b)` 坏，而没有 dev/ 反而正常）。
    // 不致命：仍返回路径让会话能用，但把差异写进日志，下次「命令怎么怪怪的」能查到。
    const smoke = spawnSync(bash, ["-c", "diff <(echo a) <(echo b) >/dev/null 2>&1; test $? -eq 1 && echo procsub-ok || echo procsub-bad"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
    const smokeLine = (smoke.stdout || "").trim();
    appendDiagLog(`[git-runtime] 自检 ${smokeLine || `无输出（退出码 ${smoke.status}）`}`);
    return bash;
  } catch (error) {
    appendDiagLog(`[git-runtime] 解压失败：${(error as Error)?.message || String(error)}`);
    return null;
  } finally {
    rmSafe(staging);
  }
}

/**
 * 确保内置 Git 已解好，返回 bash 路径（不可用返回 null）。同一时刻只跑一次解压。
 * 不抛异常——调用方（会话启动、启动后台预热）都不该因为它失败。
 */
export function ensureBundledGit(): Promise<string | null> {
  const ready = bundledGitBashPath();
  if (ready) return Promise.resolve(ready);
  if (!ensurePromise) {
    ensurePromise = installBundledGit().catch((error) => {
      appendDiagLog(`[git-runtime] 未预期错误：${(error as Error)?.message || String(error)}`);
      ensurePromise = null;
      return null;
    });
  }
  return ensurePromise;
}

/**
 * 供诊断：内置 Git 现在处于什么状态（不触发解压）。
 * 唯一用途是把「为什么这次用的不是内置 bash」写进 diag 日志——排障时这比猜快。
 */
export function bundledGitStatus(): { present: boolean; version: string | null; root: string | null; missing: string[] } {
  const entry = readGitRuntimeManifest();
  if (!entry) return { present: false, version: null, root: null, missing: [] };
  const root = resolve(targetRoot(entry.manifest.gitVersion));
  const missing = usable(root) ? [] : missingGitRootEntries(root, join, (p) => existsSync(p));
  return { present: missing.length === 0, version: entry.manifest.gitVersion, root, missing };
}
