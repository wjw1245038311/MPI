<!-- created=2026-12-04 · updated=2026-12-04 · 依据=1.8.0 包内 CHANGELOG、本机执行记录、仓库静态扫描 · 覆盖版本=1.7.0 → 1.8.0 · 状态=已执行（带人工未覆盖项） -->

# Pi 1.8.0 升级记录（2026-12-04）

> 结论先行：**内置运行时已从 `1.7.0` 升到 `1.8.0` 并重打归档**
> （`MPI-Runtime-1.8.0-win-x64.tar.gz`，49 421 669 B / 47.1 MiB），本机 dev 实例已装机并重启，
> 当前会话跑在 1.8.0。breaking 三条（Git Bash `commandTransport:env`、`SessionManager.open` 默认目录、
> `openrouter-images` 改名）在 MPI 侧静态排除；typecheck 干净、全量 L1 195 通过 / 3 跳过 / 0 失败。
> 重点实测：Git Bash 超长命令完整执行、`tool_call` 钩子注入 `timeout` 仍生效（机制级超时改造的前提）。
> 上一份：`docs/PI-1.7-UPGRADE.md`。

## 1 版本事实

| 项 | 值 |
|---|---|
| 升级前内置 | `1.7.0`（`package.json:4` → `piRuntimeVersion`） |
| 升级后内置 | `1.8.0`（2026-12-03 发布） |
| 运行时依赖树 | 129 个包 / 79 个顶层目录 / 128 MB（与 1.7.0 相同规模） |
| 归档产物 | `runtime-release/MPI-Runtime-1.8.0-win-x64.tar.gz`，49 421 669 B，`resources/runtime-manifest.json` schema 2（size / sha512 自检相等） |
| 装机目录 | `<userData>/runtime/versions/1.8.0/{node,npm,pi}`，164 MB；自带 node v24.19.0，`pi/dist/cli.js --version` → 1.8.0 |

## 2 breaking 与静态核查

| 上游变化（1.8.0 breaking） | MPI 侧核对结果 |
|---|---|
| `getShellConfig()` 对 Git Bash 返回 `commandTransport: "env"`，命令改由 `SHELL_COMMAND_ENV_VAR`（=`PI_BASH_COMMAND`）环境变量传入，不再拼在 `args` 后（#12340） | **本仓不经手**：`rg "getShellConfig|SHELL_COMMAND_ENV_VAR|commandTransport" src/ scripts/` 只命中 `src/main/shell-resolver.ts:11` 与 `shell-bootstrap.ts:159` 两处注释。MPI 自己解析 shell 路径并回写 settings.json 的 `shellPath`，pi 内部的命令传输方式由 pi 自己消费。实测 bash 工具长命令执行正常（§3） |
| `SessionManager.open(path)` 未传 `sessionDir` 时，新建会话改到 cwd 的默认目录 | MPI 走 RPC + `--session` / `--session-dir`，未用 SDK 的 `SessionManager.open`；静态不受影响 |
| `openrouter-images` 改指 `POST /images`，chat-completions 图片模型改 `openrouter-chat-images` | 本机 `models.json` 五个 provider 全为 `openai-completions`，无 `openrouter-images`；静态不受影响 |

其余变更（`pi.appendUsage()`、MCP 2026-07-28、`mcp.json` `$schema`、决策模型新增、`cross-spawn` / `minimatch` 安全更新）为新增或修复，本仓不依赖相关 API；`cross-spawn` 的 Windows 命令引用变化对 `mcp.json` 里已用 `command` + `args` 数组的配置无影响。

## 3 执行与验证

| 编号 | 动作 | 结果 |
|---|---|
| A1 | `package.json:4` → `1.8.0` | 已改 |
| A2 | `npm pack @earendil-works/pi-coding-agent@1.8.0` → 包内 `npm install --omit=dev --ignore-scripts`（129 包 / 22s）→ `PI_PACKAGE_DIR=<包> npm run bundle` | `[bundle-runtime] pruned pi runtime: 16096 files/116.5 MiB -> 5798 files/51.1 MiB`；归档 47.1 MiB；size / sha512 自检通过；`bundle-git` 仅校验现有 PortableGit 2.55.0 产物 |
| A3 | `npm run typecheck` + 全量 `npm test` | typecheck 干净；`==== MPI L1 summary: 195 passed, 3 skipped, 0 failed (of 198) ====`。比 1.7 的 199 少 1 项，原因是工作区同时删除了 `scripts/test-bare-paths.mjs` 套件（changelog 第 11 条的路径降级改动，非本次升级），无 FAIL |
| A4 | 1.8.0 `--version` | 1.8.0 |
| A5 | 真实 bash 调用：超过 8 KB 的长命令 + `SHELL_OK` | 完整执行、输出正确、无截断（1.8.0 修复的 #12340 生效） |
| A6 | `tool_call` 扩展注入 `timeout=1` 到一条 `sleep 5` 命令 | 命令 1 秒后报 `Command timed out after 1 seconds`，`PROBE_DONE` 未执行 → **1.8.0 仍支持 `event.input` 原地改参** |
| A7 | 装机 + 重启 dev | `runtime/current.json` → 1.8.0；`logs/dev-run.log`：runtime resolved 指向 `versions/1.8.0`；本次会话已在 1.8.0 上 |

打包目录 `Work/tempfile/pi-180/`（包 156 MB + 探针，可清）。探针脚本 `probe-timeout.ts` 在同目录。

## 4 本机采纳与回滚

dev 下按 1.7 记录同样的手工流程：

```bash
RT="$APPDATA/MPI Dev/runtime"
cp -p "$RT/current.json" "$RT/current.json.bak-1.7.0"
mkdir -p "$RT/.staging-manual/extracted"
/c/Windows/System32/tar.exe -xzf runtime-release/MPI-Runtime-1.8.0-win-x64.tar.gz -C "$RT/.staging-manual/extracted"
mv "$RT/.staging-manual/extracted" "$RT/versions/1.8.0"
# current.json → {"schema":1,"version":"1.8.0"}
```

**回滚**：`cp "$APPDATA/MPI Dev/runtime/current.json.bak-1.7.0" …/current.json` 后重启。
1.7.0 与 1.6.0 的装机目录已分别备份至 `Work/tempfile/runtime-backup/1.7.0`（165 MB）、
`Work/tempfile/runtime-backup/1.6.0`（163 MB）——重启后 `versions/` 只留 1.8.0，备份即唯一回滚素材。
仓库侧回滚 = `piRuntimeVersion` 改回 `1.7.0` + 同一份包重跑 `npm run bundle`。

## 5 遗留与未覆盖

| 项 | 说明 |
|---|---|
| 机制级超时改造 | 本次只为升级；`tool_call` 注入默认超时的方案待 `docs/LONG-TASK-OBSERVABILITY.md` 结论更正后实施 |
| 长会话压缩 / MCP 入参 / 交互 TUI | 仍需人工在应用里过一遍（1.5/1.6/1.7 记录同样未覆盖） |
| PTY Ctrl+Break / 关闭控制台 | 1.6.1 与 1.7.0 各有修复，未在真实交互终端验证 |
| `cacheWarming` 默认 `idle` | 沿用 1.6 记录的观察项，未改配置 |

## 6 证据说明

| 级别 | 证据 |
|---|---|
| 已核实（上游） | 1.8.0 包内 `CHANGELOG.md` 全文（解包后直接读取），breaking 三条逐条对应 |
| 已核实（本仓实测） | §1 哈希 / 版本自检、§3 的 bundle 输出、`npm run typecheck` / `npm test` 摘要（日志 `Work/tempfile/pi-180/verify.log`）、长命令与 `tool_call` 注入探针、§4 装机检查 |
| 已核实（本仓静态） | `rg` 扫 `src/`、`scripts/` 确认 `getShellConfig` / `SHELL_COMMAND_ENV_VAR` / `commandTransport` 仅在注释出现；`models.json` provider 均为 `openai-completions` |
| 未覆盖 | §5 四项 |
