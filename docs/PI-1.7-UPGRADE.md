<!-- created=2026-12-03 · updated=2026-12-03 · 依据=上游 1.6.1/1.7.0 CHANGELOG、本机执行记录、仓库静态扫描 · 覆盖版本=1.6.0 → 1.7.0 · 状态=已执行（带三项待人工） -->

# Pi 1.7.0 升级记录（2026-12-03）

> 结论先行：**内置运行时已从 `1.6.0` 升到 `1.7.0` 并重打归档**
> （`MPI-Runtime-1.7.0-win-x64.tar.gz`，49 390 057 B / 47.1 MiB），本机 dev 实例已手工装到
> `runtime/versions/1.7.0`（`current.json` 已指向它，**重启后生效**）。
> 1.6.1 / 1.7.0 的 breaking 条目在 MPI 侧全部静态排除；typecheck 干净、全量 L1 196 通过 3 跳过 0 失败；
> RPC 生命周期事件计数与 1.6.0 逐项相同，18 个生成扩展的冒烟 stderr 0 行。
> 待人工三项：PTY 里 Ctrl+Break、非默认位置 Git 的图形界面验证、长会话压缩 / MCP 入参 / 交互 TUI。
> 上一份同类记录：`docs/PI-1.6-UPGRADE.md`。

## 1 版本事实

| 项 | 值 |
|---|---|
| 升级前内置 | `1.6.0`（`package.json:4` → `piRuntimeVersion`） |
| 升级后内置 | `1.7.0`（2026-11-27 发布） |
| 中间版本 | `1.6.1`（2026-11-25）—— 本次一并接收 |
| 运行时依赖树 | `@earendil-works/pi-agent-core / pi-ai / pi-codemode / pi-mcp / pi-tui@1.7.0`、`typebox`、`undici 8.12.4` 等 129 个包 |
| 归档产物 | `runtime-release/MPI-Runtime-1.7.0-win-x64.tar.gz`，49 390 057 B，`resources/runtime-manifest.json` schema 2（size 与 sha512 已自检相等） |
| 装机后目录 | `<userData>/runtime/versions/1.7.0/{node,npm,pi}`，164 MB；自带 `node -v` → v24.19.0，`pi/dist/cli.js --version` → 1.7.0 |
| 上游包体积 | tarball 7.7 MB；包内 `npm install --omit=dev --ignore-scripts` 129 包 / 28s → 79 个顶层目录 / 128 MB |

应用内「更新 Pi」只装内置归档（`src/main/core-updater.ts`：上游比内置新时在下载前返回「升级 MPI 本体」），
所以升 pi 的唯一做法是改 `piRuntimeVersion` + 重打 bundle，随 MPI 发版。

## 2 breaking 与静态核查

### 2.1 1.7.0 的唯一一条 breaking

| 上游变化 | MPI 侧核对 |
|---|---|
| 移除安装遥测：`/api/report-install`、`enableInstallTelemetry`（`SettingsManager.get/setEnableInstallTelemetry()`）、`PI_TELEMETRY` | **已实测**：1.7.0 的 `dist/` 对这三个键**零命中**（1.6.0 有 5 个文件命中）；本仓 `src/`、`scripts/` 亦零命中。**但 `@earendil-works/pi-telemetry@1.7.0` 仍在依赖树里**——它是 `pi-ai@1.7.0` 的依赖（遥测库本身，非安装上报）。写记录时不能写成「依赖已消失」 |

### 2.2 1.6.1 的 breaking

| 上游变化 | MPI 侧核对 |
|---|---|
| `showCacheMissNotices` 拆为 `notices.cacheMisses` / `notices.cacheWarming` / `notices.compactionCosts` / `notices.reasoningDrops`；`getShowCacheMissNotices()` / `setShowCacheMissNotices()` 移除 | 本机 `~/.pi/agent/settings.json` 无旧键；设置页不暴露这组键 → 不受影响 |

### 2.3 其它已核对项（沿用升级前的静态扫描）

| 上游变化 | 版本 | 结论 |
|---|---|---|
| `ctx.ui.select / confirm / input` 新增 `blockedKind` | 1.6.1 added | 可选参数；`src/main/mpi-*.ts` 现有调用均未传 |
| codemode 决策模型、`responseId`、Radius 图像、`generateImages` 第三参 | 1.6.1 / 1.7.0 | 相关 API 在 `src/`、`scripts/` 零命中 |
| `--agent-dir` 与 OSC 7577 会话恢复 | 1.7.0 added | RPC 桥用 `--session` 指定文件；`src/main/models-service.ts` 的临时探针设了 `PI_CODING_AGENT_DIR`，但指向隔离目录 |
| 默认模型替换（Cloudflare / ant-ling / Qwen） | 1.7.0 changed | 本机 `models.json` 五个 provider 全为 `openai-completions` 且自带 `models` 列表，不走内置目录默认值 |
| MCP `command` 内嵌参数改为按单个命令引用 | 1.6.1 changed | 本机 `mcp.json` 的 lark-mcp 已用 `command` + `args` 数组 |
| `models.json` 非法配置在所有模式报诊断 | 1.7.0 fixed | `src/main/pi-bridge.ts:517-519` 仅在非预期退出时保留 stderr 尾部；该缺口仍是 §6 待办 |

## 3 执行步骤与结果

| 编号 | 动作 | 结果 |
|---|---|---|
| A1 | `package.json:4` → `1.7.0` | 已改 |
| A2 | `npm pack @earendil-works/pi-coding-agent@1.7.0` → 解包 → 包内 `npm install --omit=dev --ignore-scripts` → `PI_PACKAGE_DIR=<包> npm run bundle` | 已执行。`[bundle-runtime] pruned pi runtime: 16066 files/116.2 MiB -> 5789 files/51.0 MiB`；归档 47.1 MiB；manifest `runtimeVersion=1.7.0`、size/sha512 自检通过；`bundle-git` 仅校验现有 PortableGit 2.55.0 产物，未重新下载 |
| A3 | 升级记录不再把 pi-telemetry 当作已消失 | 已按 §2.1 的实测结论改写（库仍在，上报已移除） |
| A4 | `npm run typecheck` + 全量 `npm test` | typecheck 干净；`==== MPI L1 summary: 196 passed, 3 skipped, 0 failed (of 199) ====`（含 `shell-resolver`、`shell-e2e`、`shell-env-ext`、`tool-progress`） |

打包目录：`Work/tempfile/pi-170/`（包 156 MB + 探针 + 抓取数据，可随时清）。
用到过 `--ignore-scripts`：该包已跑通 `--version`、print 对话、RPC 命令、18 个扩展加载。

## 4 实测记录

方法：`PI_CODING_AGENT_DIR` 指向临时配置（只有 `models.json` + 最小 `settings.json`）、`PI_OFFLINE=1`、
`TEST_SESSION_DIR` 指临时目录；记忆扩展的 inbox / pool 用 `MPI_MEMORY_*` 指到临时目录（实测未写入真实池）。
探针沿用 `Work/tempfile/pi-160/` 的 `cap.js` / `cap2.js` / `rpc-drive.js` / `smoke-ext.js`。

### 4.1 RPC 会话生命周期（命令序列与 1.6 记录相同）

`get_state → prompt → new_session → switch_session → fork → switch_session → clone`：

| 指标 | 1.6.0 | 1.7.0 |
|---|---|---|
| `get_state.success` | true | true |
| `get_state` 字段集合 | 11 项（`sessionFile`、`messageCount`…） | **逐项相同** |
| `prompt` 接受 / `new_session` / `switch_session` / `clone` | 成功 | 成功 |
| `fork` | `Invalid entry ID for forking` | 同样报错（探针的 entryId 取法问题，两版一致） |
| `session_start` / `resources_discover` / `session_shutdown` | 5 / 5 / 5 | **5 / 5 / 5** |
| stdout 事件计数 | `agent_start 1, turn_start 1, message_start 3, message_end 3, turn_end 1, agent_end 1, agent_settled 1` | 相同（`message_update` 次数随流式分片，不作判据） |

### 4.2 请求体与系统提示

| 项 | 1.6.0 | 1.7.0 |
|---|---|---|
| role 序列（basalt） | `developer, user` | 相同 |
| 顶层键 | `max_completion_tokens, messages, model, prompt_cache_key, prompt_cache_retention, reasoning_effort, store, stream, stream_options` | 逐项相同 |
| 默认系统提示 | 1607 B | 1520 B，**diff 仅 8 行**：文档 / 示例路径指向各自包目录，无规则文本变化 |

### 4.3 全部生成扩展的 RPC 冒烟

`%APPDATA%/MPI Dev/*.ts` 共 **18** 个生成扩展（17 个 `mpi-*.ts` + `pi-studio-permission-gate.ts`，比 1.6 记录多一个）：

| 跑法 | 结果 |
|---|---|
| 未修剪的包（`Work/tempfile/pi-170/package`） | 扩展数=18，`get_state.success=true`，stderr **0 行** |
| 装机后的 `runtime/versions/1.7.0`（自带 node + 修剪后的 pi） | 同上 |

### 4.4 bash 工具（1.6.1 的 Git Bash 解析修复）

用装机后的运行时跑一次真实工具调用（`--tools bash`，让模型执行 `echo SHELL=$0; which bash; printf 'ok-%s\n' 170`）：
`SHELL=/usr/bin/bash`、`which bash → /usr/bin/bash`、输出 `ok-170`。**未落到 System32 的 WSL 启动器**。

### 4.5 未覆盖

| 编号 | 项 | 原因 |
|---|---|---|
| V2 | PTY 内 Ctrl+Break、关闭控制台后的残留进程 | 需真实交互终端，本次未做 |
| V3（图形界面部分） | Git 装在非默认位置时从应用里发命令 | 只做了运行时层验证（§4.4），界面路径未走 |
| V4 | 切换 cwd 续会话后的记忆池快照 | 本次未触发（`src/main` 与扩展侧的套件已全绿） |
| V5 | 长会话压缩、MCP 工具入参、交互 TUI、`cacheWarming` 空闲请求 | 需在应用里人工过一遍 |

## 5 本机采纳（dev，2026-12-03）与回滚

dev 模式下 `embeddedRuntimeArchivePath()` 会直接抛「只在打包应用里可用」，所以按 1.6 记录同样的手工流程：

```bash
RT="$APPDATA/MPI Dev/runtime"
cp -p "$RT/current.json" "$RT/current.json.bak-1.6.0"
mkdir -p "$RT/.staging-manual/extracted"
/c/Windows/System32/tar.exe -xzf runtime-release/MPI-Runtime-1.7.0-win-x64.tar.gz -C "$RT/.staging-manual/extracted"
mv "$RT/.staging-manual/extracted" "$RT/versions/1.7.0"
# current.json → {"schema":1,"version":"1.7.0"}
```

| 检查 | 结果 |
|---|---|
| 归档完整性 | size 49 390 057 一致；sha512（base64）与 `resources/runtime-manifest.json` 相等 |
| 目录布局 | `versions/1.7.0/{node,node.exe}` + `pi/dist/cli.js` 齐全，164 MB |
| 自带 node 自检 | `node -v` → v24.19.0；跑 `pi/dist/cli.js --version` → 1.7.0 |
| 装机后的 RPC 冒烟 | 见 §4.3 第二行 |
| 当前进程的运行时 | **仍是 1.6.0**（`resolvePiRuntime()` 按进程缓存）→ 重启 dev 才换 |

**回滚**：`cp "$APPDATA/MPI Dev/runtime/current.json.bak-1.6.0" …/current.json` 后重启；
1.6.0 的已装机目录已备份到 `Work/tempfile/runtime-backup/1.6.0`（163 MB）。
注意 `cleanupRuntimeVersions()` 在每次启动时删掉所有非 active 版本目录（dev 也一样），
所以一旦用 1.7.0 启过一次，`versions/1.6.0` 就没了——这就是为什么要先备份。
仓库侧回滚 = `piRuntimeVersion` 改回 `1.6.0` + 同一份包重跑 `npm run bundle`。

## 6 遗留风险与待办

| 项 | 说明 |
|---|---|
| RPC stderr 诊断不进界面 | 1.7.0 把「`models.json` 非法」的诊断扩到所有模式（`diagnostics`），仍是 RPC stderr；`src/main/pi-bridge.ts:517-519` 只在异常退出时保留尾部。建议按行落日志面板（独立小改动） |
| 长任务可观测性 | `docs/LONG-TASK-OBSERVABILITY.md` 的结论在 1.7.0 上不变（bash 工具依旧 `no default timeout`、`MAX_TIMEOUT_MS` 不变）；但该文档引用的 `bash.js` 行号已变（超时报错文本在 1.7.0 的 `:304`），且 1.6.1 新增了 `full_output_error` 字段——处理该问题时一并修 |
| 长会话压缩 / MCP 入参 / 交互 TUI | 仍需在应用里人工过一遍（1.5、1.6 记录同样未覆盖） |
| `cacheWarming` 默认 `idle` | 沿用 1.6 记录的观察项，本次未改配置 |

## 7 证据说明

| 级别 | 证据 |
|---|---|
| 已核实（上游） | 1.7.0 包内 `CHANGELOG.md` 的 1.6.1、1.7.0 段（本机解包后直接读取）；`package.json` 依赖列表 |
| 已核实（本仓实测） | §1 的体积/哈希/版本自检、§3 的 bundle 输出与 `npm run typecheck` / `npm test` 摘要（日志 `Work/tempfile/pi-170/verify.log`）、§4 的探针抓取数据（`Work/tempfile/pi-170/out/*.jsonl`、`out/sys-*.txt`）、§5 的装机检查 |
| 已核实（本仓静态） | §2.3 各条：`src/main/pi-bridge.ts`、`models-service.ts`、`shell-resolver.ts`、`skills-hub.ts` 逐处读取；`rg` 扫 `src/`、`scripts/` 确认遥测键与 codemode 图像 API 无命中 |
| 推断 | 「dev 实例下次启动会删掉 `versions/1.6.0`」来自 `src/main/index.ts` 的 `cleanupOldRuntimes()` 调用与 1.6 记录的实测；本次未重启验证 |
| 未覆盖 | §4.5 的 V2 / V3 界面部分 / V4 / V5 |
