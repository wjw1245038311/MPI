#!/usr/bin/env node
/**
 * 生成「内置 Git」归档与清单（随安装包带一份可控版本的 bash + git）。
 *
 * 为什么要有这一步（而不是直接用官方的 PortableGit-*.7z.exe）：
 *   官方只出 7z 自解压包。本机实测：用程序调它 `x -y -o<dir>` 240 秒没有产出任何文件，
 *   这台机器也没有 7-Zip。所以**构建期**把解包好的目录压成普通 zip，**运行时**用
 *   Windows 自带的 System32\tar.exe 解（同一套代码已经在用 -xzf 解 pi 运行时归档）。
 *
 * 用法：
 *   node scripts/bundle-git.mjs --source "C:\\Program Files\\Git"        # 从本机 Git 目录生成
 *   node scripts/bundle-git.mjs --source <解包目录> --version 2.55.0.windows.3
 *   node scripts/bundle-git.mjs                                          # 校验已有产物（CI / dist 链路）
 *   node scripts/bundle-git.mjs --print-hash                             # 只打印现有归档的 sha512
 *
 * 产物：
 *   git-release/PortableGit-<版本>.zip            （gitignore，跟 runtime-release/ 同一约定）
 *   resources/git-runtime-manifest.json           （gitignore，同上；主进程按它校验+解压）
 *
 * 许可：Git for Windows 是 GPL-2.0，内置即分发 → 归档里必须带 LICENSE.txt（脚本会检查），
 * 并在 THIRD_PARTY_NOTICES.md 里有一条对应说明。
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "git-release");
const MANIFEST_OUT = join(ROOT, "resources", "git-runtime-manifest.json");
const PLATFORM_SLUGS = { win32: "win", darwin: "mac" };
/** 归档里必须存在的相对路径（与 src/main/git-runtime-core.ts 的 requiredGitEntries 一致）。 */
const REQUIRED = ["bin/bash.exe", "usr/bin/bash.exe", "usr/bin/msys-2.0.dll", "cmd/git.exe", "usr/bin/uname.exe"];
/**
 * 可裁项：agent 用不到的编辑器 / 文档 / GUI 依赖。`--prune` 按这份表剪后再打包，
 * 不带 `--prune` 时只警告不动源目录。
 *
 * 每一项都是「删了还能跑 git/bash」的东西；**不**列 bin/bash.exe、usr/bin/*.exe 那些
 * 真会调到的工具（rg 不在这里：它是 pi 自己带的，见 pi/…/vendor 或 ~/.pi/agent/bin）。
 * `ssh.exe` / `gpg.exe` **保留**：本工作区的 GitLab 走 SSH，签名提交用 gpg。
 */
const PRUNE = {
  dirs: [
    "usr/share/vim", "usr/share/vimfiles", "usr/share/doc", "usr/share/man", "usr/share/info",
    "usr/share/perl5", "usr/share/mintty", "usr/share/terminfo", "usr/lib/perl5",
    "mingw64/share/doc", "mingw64/share/man", "mingw64/share/licenses", "mingw64/share/git-gui", "mingw64/share/gitk",
  ],
  files: [
    "usr/bin/vim.exe", "usr/bin/vimtutor", "usr/bin/tig.exe", "usr/bin/mintty.exe", "usr/bin/rebase.exe",
    "mingw64/bin/git-lfs.exe", "mingw64/bin/libSkiaSharp.dll", "mingw64/bin/av_libglesv2.dll",
    "mingw64/bin/msalruntime.dll", "mingw64/bin/Avalonia.Base.dll", "mingw64/bin/tcl86.dll", "mingw64/bin/tk86.dll",
    "mingw64/bin/pdftotext.exe", "mingw64/bin/scalar.exe",
  ],
};

/** 剪枝规则版本：改了 PRUNE 就 +1（写进清单，方便日后查这份包是怎么来的）。 */
const PRUNE_RULES_VERSION = 1;

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flag = (name) => argv.includes(`--${name}`);

function log(message) {
  console.log(`[bundle-git] ${message}`);
}

function fail(message) {
  console.error(`[bundle-git] ${message}`);
  process.exit(1);
}

function tarBinary() {
  if (process.platform === "win32") return join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  return "tar";
}

function sha512Base64(file) {
  const hash = createHash("sha512");
  hash.update(readFileSync(file));
  return hash.digest("base64");
}

function detectGitVersion(source) {
  const exe = join(source, "cmd", "git.exe");
  if (!existsSync(exe)) return null;
  const res = spawnSync(exe, ["--version"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
  const match = /(\d+\.\d+(?:\.\d+)?(?:\.windows\.\d+)?)/.exec(res.stdout || "");
  return match ? match[1] : null;
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += dirBytes(abs);
      else if (entry.isFile()) total += statSync(abs).size;
    } catch {
      /* 读不动的条目不计入（只用于提示体积） */
    }
  }
  return total;
}

function missingRequired(source) {
  return REQUIRED.filter((rel) => !existsSync(join(source, ...rel.split("/"))));
}

/** SUA/Interix 风格的符号链接占位文件的前 10 字节（后面跟 UTF-16LE 的目标）。 */
const SYMLINK_PREFIX = Buffer.from("!<symlink>", "utf8");

/**
 * 找出源目录里的「Cygwin/MSYS 符号链接」，它们不能进 zip。
 *
 * 为什么必须单独处理（都是实测）：这类链接是 Windows reparse point（CYGCHA 标签），
 * Node 的 isSymbolicLink()/lstat 判不出来（报普通文件），Windows 自带的 tar.exe 也不认；
 * 一进一出就变成「内容是 `/proc/self/fd` 的 40 字节文本文件」。带着这种假文件解压后
 * `diff <(echo a) <(echo b)` 坏掉（进程替换），而完全不附 dev/ 反而正常
 * （对照：WorkBuddy 那份根本没有 dev/）——宁可不带，不能带错，MSYS 启动时会自建。
 *
 * 识别靠文件头 `!<symlink>`（实测字节：`!<symlink>\0/\0p\0r\0o\0c\0/...`），
 * 不写死文件名名单，以后目录变了也不会默默退化。实碰到的：dev/fd、dev/stdin|stdout|stderr、etc/mtab。
 */
function findSymlinkPlaceholders(root, relativeTo) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          walk(abs);
          continue;
        }
        if (!entry.isFile()) continue;
        const st = statSync(abs);
        if (st.size === 0 || st.size > 1024) continue;
        if (st.size > 4096) continue;
        const bytes = readFileSync(abs);
        // 形态固定（实测）：`!<symlink>` + UTF-16LE 的目标路径。直接按前缀判，不用启发式。
        if (!bytes.subarray(0, 10).equals(SYMLINK_PREFIX)) continue;
        out.push(relativeTo(abs).split(sep).join("/"));
      } catch {
        /* 单个条目读不动不影响整体 */
      }
    }
  };
  walk(root);
  return out;
}

/**
 * 用 Windows 自带的 bsdtar 打 zip。`-a` 让扩展名决定格式。
 *
 * 两点必须守住：
 *  - 不带顶层目录（内容直接是 bin/ cmd/ usr/ …），主进程解到一个空目录就能用；
 *  - 排除项写成 `./<相对路径>`，与 tar 存储的路径同形（写成 `usr/...` 不匹配，
 *    实测会静默打进去——体积看不出，只能数条目）。
 */
function packZip(source, archive, excludeRel = []) {
  const args = ["-a", "-cf", archive, "-C", source];
  for (const rel of excludeRel) args.push(`--exclude=./${rel}`);
  args.push(".");
  const res = spawnSync(tarBinary(), args, { encoding: "utf8", windowsHide: true, timeout: 20 * 60_000 });
  if (res.status !== 0) fail(`打包失败：${(res.stderr || res.stdout || "").slice(-500) || `tar 退出码 ${res.status}`}`);
  if (excludeRel.length) {
    // 排除是否真生效，只能回查条目：体积看不出 vim/文档那几十 MB 的差别。
    const listed = spawnSync(tarBinary(), ["-tf", archive], { encoding: "utf8", windowsHide: true, timeout: 10 * 60_000 });
    const leaked = excludeRel.filter((rel) => (listed.stdout || "").includes(`/${rel}`));
    if (leaked.length) fail(`--exclude 未生效（仍含 ${leaked.slice(0, 3).join(", ")}）`);
  }
}

function verifyArchive(archive) {
  // 解到临时目录，按同一份 REQUIRED 检查——「能解」与「解出来能用」是两件事。
  const probe = join(OUT_DIR, `.probe-${process.pid}`);
  rmSync(probe, { recursive: true, force: true });
  mkdirSync(probe, { recursive: true });
  try {
    const res = spawnSync(tarBinary(), ["-xf", archive, "-C", probe], { encoding: "utf8", windowsHide: true, timeout: 20 * 60_000 });
    if (res.status !== 0) fail(`归档无法解压：${(res.stderr || "").slice(-300) || `tar 退出码 ${res.status}`}`);
    const root = existsSync(join(probe, "bin", "bash.exe")) ? probe : join(probe, "PortableGit");
    const missing = REQUIRED.filter((rel) => !existsSync(join(root, ...rel.split("/"))));
    if (missing.length) fail(`归档缺关键文件：${missing.join(", ")}`);
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

const arch = process.arch;
if (process.platform !== "win32" || arch !== "x64") {
  // 目前只做过 win-x64 的验证；其它组合需要各自的归档与校验，别悄悄生成一份没验过的。
  fail(`暂只支持 win32-x64 的内置 Git 归档（当前 ${process.platform}-${arch}）`);
}

if (flag("print-hash")) {
  const existing = readdirSync(OUT_DIR).filter((n) => /^PortableGit-.*\.zip$/.test(n))[0];
  if (!existing) fail("git-release/ 下没有归档，先用 --source 生成");
  const file = join(OUT_DIR, existing);
  console.log(JSON.stringify({ fileName: existing, size: statSync(file).size, sha512: sha512Base64(file) }, null, 2));
  process.exit(0);
}

const source = argOf("source") ? resolve(argOf("source")) : null;
if (!source) {
  // 没给 --source：只校验现有产物。缺产物**默认不报错**——内置 Git 是增强项，
  // 不该因为它把 `npm run dist` 卡住（主进程读不到清单就当作没有内置，行为回到从前）。
  // 发版要「必须带」就加 --require（docs/RELEASE.md 里的命令已经带了）。
  if (!existsSync(MANIFEST_OUT) || !existsSync(join(OUT_DIR, safeFileName()))) {
    if (flag("require")) fail("缺内置 Git 产物，而本次要求必须有：node scripts/bundle-git.mjs --source <Git 目录> --prune");
    log("未内置 Git（没有现成产物）。要做内置：node scripts/bundle-git.mjs --source <Git 安装目录> --prune");
    process.exit(0);
  }
  const manifest = JSON.parse(readFileSync(MANIFEST_OUT, "utf8"));
  const archive = join(OUT_DIR, manifest.fileName);
  if (!existsSync(archive)) fail(`清单存在但归档缺失：${archive}`);
  const actual = sha512Base64(archive);
  if (actual !== manifest.sha512) fail("归档与清单不一致（内容被改过？）");
  log(`已校验 ${manifest.fileName} v${manifest.gitVersion}（${(manifest.size / 1048576).toFixed(1)}MB）`);
  process.exit(0);
}

function safeFileName() {
  try {
    return JSON.parse(readFileSync(MANIFEST_OUT, "utf8")).fileName || "__none__";
  } catch {
    return "__none__";
  }
}

if (!existsSync(source)) fail(`源目录不存在：${source}`);
const missing = missingRequired(source);
if (missing.length) {
  fail(`源目录不是一份可用的 Git for Windows（缺 ${missing.join(", ")}）。MinGit 不能用：它没有 bin/bash.exe。`);
}
if (!existsSync(join(source, "LICENSE.txt"))) fail("源目录缺 LICENSE.txt —— GPL-2.0 分发必须带许可证");

const version = argOf("version") || detectGitVersion(source);
if (!version) fail("无法确定 Git 版本，请显式 --version <x.y.z.windows.n>");

// 链接体不能带进 zip（会被写成一堆假文件，把进程替换弄坏），一律排除。
const symlinks = findSymlinkPlaceholders(source, (abs) => relative(source, abs));
if (symlinks.length) log(`不打包 ${symlinks.length} 个符号链接（MSYS 会自建）：${symlinks.join(", ")}`);

const present = (rel) => existsSync(join(source, ...rel.split("/")));
const heavy = [...PRUNE.dirs, ...PRUNE.files].filter(present);
if (!flag("prune") && heavy.length) {
  log(`提示：源目录里有 ${heavy.length} 项与 agent 无关的内容（vim / 文档 / GUI 依赖）。`);
  log("      加 --prune 会在副本里剪掉它们（不动你的源目录）。");
}

// 剪枝在**打包时**用 --exclude 做，不复制也不改源目录：
// 实测两条路体积相当（~111–120MB），而复制要多花 20s 并在盘上多一份 260MB。
const excluded = [...(flag("prune") ? heavy : []), ...symlinks];
const bytes = dirBytes(source);
log(`源 = ${(bytes / 1048576).toFixed(0)}MB，v${version}${flag("prune") ? `，排除 ${excluded.length} 项（规则 v${PRUNE_RULES_VERSION}）` : ""}`);

mkdirSync(OUT_DIR, { recursive: true });
const fileName = `PortableGit-${version}${flag("prune") ? `-pruned${PRUNE_RULES_VERSION}` : ""}.zip`;
const archive = join(OUT_DIR, fileName);
if (existsSync(archive)) rmSync(archive, { force: true });
log("正在打 zip…");
packZip(source, archive, excluded);
verifyArchive(archive);

const size = statSync(archive).size;
const sha512 = sha512Base64(archive);
const manifest = {
  schema: 1,
  embedded: true,
  gitVersion: version,
  platform: process.platform,
  arch,
  fileName,
  size,
  sha512,
  source: argOf("source-note") || source,
  // 0 = 未剪枝。写进清单是为了日后能回答「这份包是怎么来的」。
  pruned: flag("prune") ? PRUNE_RULES_VERSION : 0,
};
writeFileSync(MANIFEST_OUT, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
log(`完成：${fileName} ${(size / 1048576).toFixed(1)}MB（清单 resources/git-runtime-manifest.json）`);
log("下一步：npm run dist 会把它放进 <resources>/git-package/，首次启动由主进程解压到 userData/git-runtime/。");
