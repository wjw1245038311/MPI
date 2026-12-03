import assert from "node:assert/strict";
import {
  isValidGitVersion,
  gitRuntimeRootForVersion,
  parseGitRuntimeManifest,
  missingGitRootEntries,
  isUsableGitRoot,
  requiredGitEntries,
} from "../src/main/git-runtime-core.ts";

const joinPath = (a, b) => `${a}/${b}`;

// --- 版本号 ----------------------------------------------------------------
assert.ok(isValidGitVersion("2.55.0.windows.3"));
assert.ok(isValidGitVersion("2.56.1.2"));
assert.ok(!isValidGitVersion(""));
assert.ok(!isValidGitVersion(".hidden"));
assert.throws(() => gitRuntimeRootForVersion("C:/cfg/git-runtime", "../escape"), /invalid git version/);
assert.equal(gitRuntimeRootForVersion("C:/cfg/git-runtime/", "2.55.0"), "C:/cfg/git-runtime/2.55.0");

// --- 清单校验：任何一项不符都必须整份拒绝 ----------------------------------
const good = {
  schema: 1,
  embedded: true,
  gitVersion: "2.55.0.windows.3",
  platform: "win32",
  arch: "x64",
  fileName: "PortableGit-2.55.0.windows.3-pruned1.zip",
  size: 116717877,
  sha512: "0".repeat(88),
};
assert.ok(parseGitRuntimeManifest(good, "win32", "x64"));

// 平台/架构不符 → 不能用（拿 win 的包去解到 arm 机器上是典型的静默损坏）
assert.equal(parseGitRuntimeManifest({ ...good, platform: "darwin" }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest({ ...good, arch: "arm64" }, "win32", "x64"), null);
// 文件名必须可预期：主进程按它去 <resources>/git-package/ 取文件
assert.equal(parseGitRuntimeManifest({ ...good, fileName: "git.zip" }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest({ ...good, fileName: "../../etc/passwd.zip" }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest({ ...good, size: 0 }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest({ ...good, sha512: "short" }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest({ ...good, schema: 2 }, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest(null, "win32", "x64"), null);
assert.equal(parseGitRuntimeManifest("nope", "win32", "x64"), null);

// --- 目录可用性：缺任意一项都算不可用，且要能报出缺的是什么 ---------------
const present = new Set(requiredGitEntries().map((rel) => `/git/${rel}`));
const exists = (path) => present.has(path);
assert.equal(isUsableGitRoot("/git", joinPath, exists), true);
assert.deepEqual(missingGitRootEntries("/git", joinPath, exists), []);

for (const rel of requiredGitEntries()) {
  const broken = new Set(present);
  broken.delete(`/git/${rel}`);
  assert.equal(isUsableGitRoot("/git", joinPath, (p) => broken.has(p)), false, `${rel} 缺失时必须判为不可用`);
  assert.deepEqual(missingGitRootEntries("/git", joinPath, (p) => broken.has(p)), [rel]);
}

// 空目录（解压中途失败留下的）也要判不可用，不能被当成一份可用的运行时
assert.equal(isUsableGitRoot("/empty", joinPath, () => false), false);

console.log("git-runtime: ok");
