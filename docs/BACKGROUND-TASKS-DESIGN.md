<!-- created=2026-12-04 · updated=2026-12-04 · 依据=pi 1.8.0 扩展文档与实测、现有 LongTaskMonitor/transfer-monitor 链路、docs/LONG-TASK-VENDOR-SURVEY.md · 覆盖版本=MPI 0.17.1 / pi 1.8.0 · 状态=已实施（S1–S4 完成，S5 机制链路已验证，面板多任务需界面人工验收） -->

# 后台 shell 任务与进度面板技术方案

> 结论先行：用 pi 的自定义工具 `mpi_background` 触发，但**进程归主进程管理**（全局任务表，仿 `transfer-monitor.ts`），任务跨会话存活；面板 `LongTaskMonitor` 改为展示**全部会话的运行中任务**，支持同时看多个下载/构建、单独停止、看实时输出。不是硬杀、不绑会话、不造假进度。
> 本方案替代 `docs/LONG-TASK-OBSERVABILITY.md` §4 的方案 A（注入硬超时）——硬杀误杀长下载，与需求不符。外部做法对照见 `docs/LONG-TASK-VENDOR-SURVEY.md`。

## 1 目标与非目标

### 1.1 目标

| 编号 | 目标 |
|---|---|
| G1 | 长任务（下载、构建、watch）在后台运行，不阻塞模型主流程 |
| G2 | 任务**跨会话存活**：同时开两个对话，切走不打断后台任务 |
| G3 | 面板展示**全部任务**（不只 activeThreadId）：多个下载/构建同屏，各自命令、耗时、状态、实时输出 |
| G4 | 用户能**单独停止一个任务**，不影响对话、不影响其它任务 |
| G5 | 不靠提示词兜底；能力由工具与面板机制提供 |

### 1.2 非目标

| 编号 | 非目标 | 原因 |
|---|---|---|
| N-1 | 改 pi 内置 bash 的超时语义 | 硬杀误杀长任务；pi 无转后台原语 |
| N-2 | 覆盖/重写内置 `bash` 工具 | 同名覆盖后无法委托原实现，代价大（见 `docs/LONG-TASK-OBSERVABILITY.md` C1） |
| N-3 | 协议化任务（MCP Tasks / durable execution） | 本仓无任务型服务端，架构不匹配 |
| N-4 | 手机端独立面板 | 本次只做桌面；手机端沿用工具卡状态 |
| N-5 | 百分比进度（shell 命令） | shell 无可靠总量，显示"在输出什么"而非假百分比；传输类仍用真百分比 |

## 2 约束与关键架构判断

| 项 | 内容 |
|---|---|
| **归属决定** | 任务必须归**主进程**管理，不能归 pi 子进程：pi 会话/进程结束会带走子进程内的一切，做不到跨会话存活。主进程全局表仿 `src/main/transfer-monitor.ts`（现成的全局注册 + 节流广播 + cancel 样板） |
| pi 与任务的关系 | pi 扩展只负责**发起**（把命令交给主进程）和**回收结果**（工具立即返回 task_id，或轮询后返回）；进程句柄在主进程，pi 会话结束不杀它 |
| 触发方式 | 模型显式调用 `mpi_background(command, description)`；不自动转后台 |
| 进度链路 | 主进程任务表 → `pi:background-tasks` 广播（仿 `pi:transfers`）→ `LongTaskMonitor`；不走 pi 的 `tool_execution_update`（那个绑会话） |
| 停止链路 | 面板按钮 → IPC `background:stop` → 主进程 kill 进程树（Windows `taskkill /f /t`）→ 广播状态更新 |
| shell 解析 | 复用 `src/main/shell-bootstrap.ts` 的 `getShellState()` 拿到与模型一致的 shell（Git Bash / PowerShell） |
| 安全 | 后台命令与 bash 走同一权限门；`permission-gate-ext.ts` 的 `tool_call` 按 `command` 判定，新工具纳入 |
| UI 规范 | 颜色用变量、字号 7 档、圆角 6 档；状态矩阵登记到 `docs/UI-SPEC.md` §2.7 |

## 3 候选对比

| 方案 | 代价 | 风险 | 不选的理由 |
|---|---|---|---|
| 注入默认 timeout（硬杀） | 小 | 误杀长下载 | 用户明确不要硬杀；无面板、无转后台 |
| 任务归 pi 子进程（绑会话） | 中 | 切会话即杀，后台失去意义 | 与用户"同时两个对话"用法冲突 |
| **任务归主进程（全局表）+ 显式触发** | 中（工具桥 + 全局表 + IPC + 面板） | 进程清理、跨会话归属 | **选用** |
| 超时自动转后台 | 大 | 与权限门、pi 执行顺序耦合 | pi 1.8 无 run_in_background 原语；显式触发已满足 |
| MCP Tasks / Temporal | 架构级 | 与单机桌面不匹配 | 非目标 N-3 |

## 4 关键设计

### 4.1 数据流

```
模型调用 mpi_background(command, description)
        │（pi 扩展，经 IPC 把命令交给主进程）
        ▼
主进程 background-monitor.ts（全局任务表，仿 transfer-monitor.ts）
  ├─ spawn 后台进程（复用 shell-bootstrap 的 shell）
  ├─ 收集 stdout/stderr → 写输出文件 + 维护最近 N 行 + 字节/行计数
  ├─ 节流广播 pi:background-tasks（500ms）→ 所有渲染进程/窗口
  └─ 进程结束 → 更新状态 → 广播完成；输出文件保留到会话结束或手动清
        │
        ▼
扩展立即把 task_id 返回给模型；模型可继续别的活（不阻塞主流程）
        │
        ▼
LongTaskMonitor 面板（全局）：列出所有任务，含发起会话名；点卡片看输出，点停止单独杀
```

### 4.2 主进程任务表（`src/main/background-monitor.ts`）

仿 `transfer-monitor.ts`：

| 项 | 设计 |
|---|---|
| 条目 | `{ id, threadId, cwd, sessionLabel, command, description, startedAt, expectedSeconds?, status, outputFile, recentLines, bytes, exitCode?, cancel() }` |
| 全局性 | 单一 `Map`，不按会话过滤；广播全量快照 |
| 广播 | `setBackgroundBroadcaster(fn)` + 500ms 节流；renderer 本地按 startedAt 算耗时，无空转 tick |
| 输出 | 写 userData 临时区 `<userData>/background-tasks/<id>.log`；`recentLines` 保留最近 50 行供面板显示；面板可打开完整文件 |
| 并发 | 不设硬上限（用户要同时多个下载/构建）；超过 20 个时面板分组/滚动 |
| 生命周期 | 进程自然结束 → status=completed/failed，保留结果到应用退出；**应用退出时** kill 全部（不残留孤儿）；切会话不影响 |
| 时间进度 | 有 `expectedSeconds`（扩展调用时传入，取模型估计或 timeout）→ 面板显示 `elapsed/expected` 进度条，标"预计"；到 100% 后转"超时中"但**不杀**。无预期时长则显示状态 + 输出 tail；输出里若有真实百分比（wget/构建工具）优先显示真实值 |

### 4.3 工具接口

| 字段 | 类型 | 说明 |
|---|---|---|
| `command` | string | shell 命令 |
| `description` | string（可选） | 面板一句话说明；缺省取命令首行 |
| `expectedSeconds` | number（可选） | 预期时长，用于面板时间进度条（标"预计"）；不设则只显示输出 tail |
| 返回 | `{ task_id, output_file, status: "running" }` | 立即返回，不等完成 |
| 附加工具（可选） | `mpi_background_list` / `mpi_background_output` / `mpi_background_stop` | 让模型也能查/停；第一版可只做 `mpi_background` + 面板 |

### 4.4 面板增强（`LongTaskMonitor.tsx`）

| 现状 | 改为 |
|---|---|
| 只显示 `activeThreadId` 的任务 | **全局**：`window.pi.backgroundTasks.getSnapshot()` + `on(...)`，列出所有任务 |
| 只有 agent 任务 + transfer 两类 | 新增第三类"后台命令任务"，与 transfer 并列显示 |
| agent 任务进度条 indeterminate 假进度 | 后台任务显示状态徽标（运行中/完成/失败/已停止）+ 最近输出行 + 输出文件路径；无百分比不造假 |
| 停止按钮 = `abortThread`（停整轮） | 后台任务按钮 = `background:stop`（单独停）；普通 bash 任务仍标"停止本轮" |
| 10s 后才出现 | 后台任务立即可见（显式启动即用户意图） |
| 单列堆叠 | 任务多时按"运行中优先 + 时间倒序"排序，卡片可滚动；每张卡显示发起会话名 |
| 挂在 `Composer`（按会话渲染，`Chat.tsx:1376`） | 全局数据从 API 重新订阅，切会话不丢；但弹窗 `open` 状态会重置——实施时接受重置，或把后台任务卡片提到全局位置 |

### 4.5 手动停止后反馈给模型

用户在面板单独停止任务后，必须让发起该任务的会话知道，否则模型会以为任务还在跑。链路：

```
面板点停止 → IPC background:stop → 主进程 kill 进程树 + status=stopped
  ├─ 广播 pi:background-tasks（面板更新）
  └─ 按任务 threadId 找对应 PiBridge → bridge.steer(停止通知)
       → 注入该会话上下文（deliverAs=steer，排队不打断当前工具）
```

| 项 | 设计 |
|---|---|
| 消息内容 | 任务 ID、命令、"用户手动停止"、运行时长、输出文件路径——让模型知道停了以及去哪看残留 |
| 投递方式 | 主进程 `bridge.steer()`（`pi-bridge.ts:612`）；pi 扩展侧等价物是 `pi.sendMessage(..., {deliverAs:"steer"})`（`docs/extensions.md:1627`） |
| triggerTurn | 默认 false：只入上下文，不强制模型立刻回应；需要模型接力时再显式开启 |
| 时机 | 忙时按 steer 语义排队（当前工具跑完后、下一次模型调用前送达），不打断执行 |
| 归属 | 任务表记 threadId，主进程持有 thread→PiBridge 映射，精确注入对应会话 |
| 待验证 | 主进程 `bridge.steer()` 在会话空闲时能否稳定注入而不报错——S2 用真实会话测；不通则退回扩展侧 `pi.sendMessage` |

### 4.6 权限与安全

- `mpi_background` 在 `permission-gate-ext.ts` 的 `tool_call` 里按 `command` 走与 bash 相同的分级（只读放行、写操作按档弹卡）。
- 工具 `promptSnippet` 明写："长任务（下载、watch、长构建）用 mpi_background，可后台并行、面板可看进度与停止"。
- 输出文件落 userData 临时区，会话/任务结束可清；路径不暴露敏感信息到模型之外。

## 5 风险与回滚

| 风险 | 缓解 | 不可逆？ |
|---|---|---|
| 后台进程残留 | 进程组 kill（Windows `taskkill /f /t`）；应用退出钩子 kill 全部 | 否 |
| 全局任务表内存泄漏 | 任务结束保留结果到应用退出；输出文件单独清理策略 | 否 |
| 面板性能（多任务高频输出） | 500ms 节流广播 + recentLines 上限 + 渲染侧不逐 token 刷新 | 否 |
| 跨会话归属混乱 | 每张卡显示发起会话名 + cwd；不按会话隐藏 | 否 |
| 权限门绕过 | 显式纳入 shell 判定名单 + 测试 | 否 |

**回滚**：全为新增 + 面板局部增强；回滚 = 移除扩展挂载、恢复 `LongTaskMonitor.tsx`（git）、删任务表/IPC 条目。不改 pi 运行时。

## 6 实施步骤

| 步骤 | 内容 | 验证 |
|---|---|---|
| S1 | 新增 `background-monitor.ts`（全局表 + 广播 + kill + 输出文件）+ 单测 | `npm test -- background`；真跑 `sleep` 并 stop |
| S2 | IPC（`background:list/stop`）+ preload 暴露 + 主进程 spawn 接 shell-bootstrap | IPC 单测；两会话各起一任务互不干扰 |
| S3 | 新增 `mpi-background-ext.ts` + 桥接 + 权限门纳入 + promptSnippet | `npm test -- permission background`；模型能调用并拿 task_id |
| S4 | 增强 `LongTaskMonitor.tsx`（全局、多任务、状态、停止、输出）+ UI-SPEC §2.7 | typecheck + 肉眼验收 |
| S5 | 全量 typecheck + `npm test` + 重启 + 端到端 | 见 §7 |

## 7 验证口径

| 编号 | 命令 / 操作 | 期望 |
|---|---|---|
| V1 | `npm run typecheck` | 无错误 |
| V2 | `npm test -- background permission tool-progress` | 全绿 |
| V3 | 会话 A 起两个后台任务（下载 + 构建），会话 B 起一个 | 面板同屏显示 3 个任务，各带会话名、命令、状态、输出 |
| V4 | 切到会话 B | 会话 A 的任务**继续跑**，面板仍可见 |
| V5 | 点其中一个任务的停止 | 仅该任务停止，其余任务与对话不受影响 |
| V6 | 点任务卡打开输出文件 | 看到完整日志 |
| V7 | 退出应用后 `tasklist` | 无残留后台进程 |
| V8 | 起任务时带 `expectedSeconds=60`，观察面板 | 显示预计进度条，到 100% 标"超时中"但任务仍在跑 |
| V9 | 点停止后看发起会话 | 模型上下文收到"任务已被用户手动停止"通知；空闲会话也不报错（验证 steer 空闲投递） |

## 8 证据与依据

| 编号 | 内容 |
|---|---|
| F1 | pi 1.8.0 `docs/extensions.md:1582`：自定义工具 `execute(..., signal, onUpdate, ctx)` 支持异步与进度；本机实测扩展钩子可用 |
| F2 | `src/main/transfer-monitor.ts`：现成的全局注册表 + 节流广播 + cancel 样板；`src/main/ipc.ts:2156`、`src/preload/index.ts:281` 的 `pi:transfers` 全链路 |
| F3 | `src/renderer/src/components/LongTaskMonitor.tsx`：现面板现状（仅 activeThreadId、假进度、abortThread） |
| F4 | `src/main/shell-bootstrap.ts`：可复用 shell 解析，保证后台任务与模型同 shell |
| F5 | `docs/LONG-TASK-VENDOR-SURVEY.md` §2.3：Qwen `/tasks`+`task_stop`、Claude `/tasks`+`TaskStop`、Windsurf `command_status` 的列/查/停三件套 |
| F6 | `docs/LONG-TASK-OBSERVABILITY.md` §4：方案 A 硬杀的误杀风险；用户明确不要硬杀、要全局多任务面板 |
| F7 | `src/main/pi-bridge.ts:612` `steer()` RPC；pi 1.8.0 `docs/extensions.md:1627` `pi.sendMessage(..., {deliverAs:"steer", triggerTurn})`——手动停止反馈模型的两条候选链路 |

## 9 实施结果（2026-12-04）

### 9.1 已落地

| 步骤 | 产物 |
|---|---|
| S1 | `src/main/background-monitor.ts`（全局表 + 节流广播 + spawn/kill 进程树 + 输出文件 + 时间进度）+ `scripts/test-background-monitor.mjs`（7 项）+ `package.json` 的 `test:background` |
| S2 | `src/main/ipc.ts`：`background:snapshot` / `background:stop` IPC、`pi:background-tasks` 广播、`entry_appended(mpi_bg_start)` 拦截与 spawn、停止后 `bridge.steer` 反馈、退出 `stopAllBackground`；`src/preload/index.ts` 暴露 `window.pi.backgroundTasks`；`src/renderer/src/lib/types.ts` 加 `BackgroundTaskInfo` |
| S3 | `src/main/mpi-background-ext.ts`（自定义工具 + promptSnippet）、`src/main/background-extension.ts` 桥接；挂载到 `ipc.ts` 与 `automation.ts`；权限门 `permission-gate-ext.ts` 纳入 `mpi_background` 判定并有测试断言；`tsconfig.node.json` 排除扩展源 |
| S4 | `LongTaskMonitor.tsx` 全局订阅 + 后台任务卡（会话名/命令/状态/输出/预计进度/单独停止）；`styles.css` 新增 `.ltm-*` 样式（变量色、11px 合规字号）；`docs/UI-SPEC.md` §2.8 状态矩阵 |

### 9.2 机制链路验证（已跑）

| 编号 | 验证 | 结果 |
|---|---|---|
| V1 | `npm run typecheck` | 干净 |
| V2 | 全量 `npm test` | 196 通过 / 3 跳过 / 0 失败（含 background-monitor、permission-gate 新断言） |
| V-a | RPC 模式加载 `mpi_background` 并调用 | `entry_appended` 事件带 `{customType:"mpi_bg_start", data:{id,command,description}}`——主进程触发链路成立 |
| V-b | 真实 shell 起后台任务并收集输出 | status=completed、exitCode=0、recentLines 正确（`QUICK`），字节数正确 |
| V-c | 面板 UI 规范自查 | 无裸 hex；新增字号均 11/12px（合规）；全文件非法字号计数与 HEAD 基线一致（42，非本次引入） |
| V-d | 重启 dev 后构建产物 | `out/main/index.js` 含 `background:snapshot` / `mpi_background` / `pi:background-tasks`（4 处命中）；扩展写入 userData；runtime 保持 1.8.0 |

### 9.3 待界面人工验收（V3–V9 的界面部分）

需要在应用里实际操做：

1. 两个会话各起一个后台任务 → 面板同屏显示两条，各带会话名、命令、状态、输出。
2. 切会话 → 后台任务继续跑，面板仍可见（全局表，不绑会话）。
3. 点单条停止 → 只停该任务；发起会话收到「任务已被用户手动停止」的 steer 消息（含 task_id、命令、时长、输出路径）。
4. 带 `expectedSeconds` 的任务 → 面板显示「预计」进度，超时标「已超过预计时长」但不杀。
5. 退出应用 → `tasklist` 无残留后台进程。

### 9.4 已知限制与修正记录

- **任务 id 一致性**：扩展用 `b-<uuid8>` 自生成 id，`beginBackground` 支持传入 id 复用，保证模型侧 task_id 与面板/反馈一致。
- **触发链路的 `--print` 陷阱**：`pi.appendEntry` 的 `entry_appended` 事件在 `--print` 模式下不发给扩展监听器，但在 MPI 使用的 **RPC 模式**下正常发出（已实测捕获）。探针必须用 RPC 模式。
- **cwd 来源**：启动请求不信任扩展传来的 cwd（扩展进程 cwd 可能与会话不同），主进程用 `handle.bridge.cwd`。
- **进度语义**：shell 无可靠总量；真实百分比（输出里的 `N%`）优先，其次是标明的「预计」，都没有则 indeterminate——不造假。
- **面板挂载**：`LongTaskMonitor` 在按会话渲染的 `Composer` 内，切会话时全局数据从 API 重新订阅不丢，但弹窗 `open` 状态会重置（可接受）。

### 9.5 首轮实机测试后的修正（2026-12-04，用户反馈）

实机跑两个下载任务后，用户指出「对话里展示的东西偏多」「日志读起来像程序自己打印了脚本」。据此改了三处：

| 改动 | 前 | 后 |
|---|---|---|
| 工具返回值 | 回显整条 command（多行脚本，几十行） | **固定句式**：`已在后台启动 <id>。进度与输出见长任务面板。` |
| 手动停止的 steer 通知 | 回显整条 command | **固定句式**：`[后台任务 <id> 已被用户手动停止，已运行 Ns] 详情见长任务面板与日志。` |
| 输出日志头部 | `# <整条命令>` 然后才是 `# started` | 只写 `# started <ISO>`；**不再写命令源码**（避免与程序输出混淆） |
| 停止/结束可追溯 | 无标记，无法区分「用户停止」与「脚本崩溃」 | 停止写 `# stopped by user at <ISO> (elapsed Ns)`；自然结束写 `# completed exit=0` / `# failed exit=N` |

对应单测已加断言：日志以 `# started` 开头、不含命令源码、停止与自然结束各有终态标记。

### 9.6 停止通知的触发时机（2026-12-04，用户实测发现）

**现象**：手动停止任务后，会话里看不到任何反应，直到用户自己说下一句话才「紧跟着」出现反馈。

**根因**：`bridge.steer()` 的语义是「agent **运行时**排队」，文档原文：`Queue the message while the agent is running... delivered after the current assistant turn finishes`。会话空闲时它只是入队，不会起一轮——所以消息憋到用户下一次输入才被处理。

**修法**：新增 `PiBridge.deliverMessage()`，按忙闲分流：

| 会话状态 | 走哪条 | 效果 |
|---|---|---|
| 空闲（`hasActiveRun === false`） | `prompt` | 立刻起一轮，通知马上可见 |
| 繁忙 | `steer` | 排队不打断当前工具 |
| 判断后瞬间开工（竞争） | 捕获 `streaming` 错误后退回 `steer` | 不丢消息 |

**配套**：同时停止多个任务会各起一轮，白烧模型调用。加 300ms 聚合窗口（`queueStopNotice`），把同一会话的多条停止通知合成一条再投递。

### 9.7 跑中监控与硬超时（2026-12-04）

用户补充的诉求：**不一定是工具写错，有些是网络慢**；模型有时反应得过来、有时不行。

> ⚠️ 这一节的前两段是**历史记录**（已被第五处修正推翻）。当时设计了四条判据（`heartbeat` / `slow` / `silent` / `timeout`），后经两轮实测确认前三条是自造需求、应完全删除。保留原文只为说明「怎么走到今天这一步」，**不要按这两段实现**。当前行为以 §9.7 第五处修正为准。

四条判据（已废弃）互不重叠，全部由 `background-monitor.ts` 的 15s tick 判定：

| 报告类型 | 触发条件 | 投递方式 | 语义 |
|---|---|---|---|
| `heartbeat` | 每 60s 且确实有新输出 | **静默入上下文**（`followUp`，不起一轮） | 证明还活着，不打扰 |
| `slow` | ≥60s、有输出，但 60s 窗口内百分比增长 <5% 或字节增长 <64KB | **主动起一轮** | 慢 ≠ 错，可能是网络/源站限速 |
| `silent` | ≥90s 没有任何新输出 | **主动起一轮** | 可能卡住或在等输入 |
| `timeout` | 达到 `timeoutSeconds` | **主动起一轮 + 终止进程** | 兜底，抓「写错的命令一直挂着」 |

新鲜度判据沿用 `tool-progress` 的思路：看**有没有新输出**，而不是看跑了多久。

工具参数新增 `timeoutSeconds`（硬超时），与 `expectedSeconds`（只影响面板预计进度、不杀任务）**语义分离**：前者防挂死，后者只是展示。

同一任务的 `slow` / `silent` 各只告警一次（`sentSlow` / `sentSilent`），避免反复打扰。

#### 实测发现的两处修正（2026-12-04）

| 问题 | 现象 | 修法 |
|---|---|---|
| **`followUp` 假静默** | 心跳用 `followUp` 投递，但它在会话空闲时会被**立刻消费并起一轮**（文档：delivered only when agent has no more tool calls，空闲即满足）——用户被每分钟打扰一次 | `deliverPassively` 改用 `steer`：空闲时留在队列，等用户下次发话才一起处理，才是真静默 |
| **`slow` 永不触发** | 用 `curl --limit-rate 8k -o file` 验证：命令只写文件、stdout 空，采样进不来 → `recent.length < 2` → 落到 `silent`，把「慢」误报成「卡住」 | `slow` 判据改为「≥60s 未结束且窗口内增长不足」，不再要求多行输出；无速率数据时文案说明「该命令可能不打印进度」而不是断言卡住 |

这两条都是**实测才暴露的**，静态读代码看不出来：一条是 RPC 命令的隐式语义，一条是命令自身不输出造成的监控盲区。

#### 第三处修正：判据误报（2026-12-04，实测再犯）

| 现象 | 误报原因 | 修法 |
|---|---|---|
| 任务百分比 2%→4%→6%→12% 明显在推进，却被报 `slow` | 旧判据用「60s 窗口内字节增长 <64KB」，而只打印百分比的任务几乎不产生字节 | **判据改为「有没有推进」**：有百分比就比百分比增量（>0 即正常），无百分比才比字节。慢是命令自己的节奏，不是异常 |
| 同一任务先报 `slow` 又报 `silent` | 两个告警互不知情，同一现象打扰两次 | 报过 `slow` 就不再报 `silent` |

设计原则：**慢 ≠ 异常**。用户自己写的 `sleep` 循环、限速下载本来就是这个节奏，误报一次就是噪音。只有**零推进**（百分比不涨、字节不涨）才值得告警。

#### 第四处修正：汇报不再打扰主对话（2026-12-04，用户实测反馈）

**实测后果**：心跳与 `slow`/`silent` 主动起一轮，直接打断了正在进行的交互——用户正在点的选项被顶掉、正在问的问题被新消息插队。用户原话：「刚刚你给我发的问题，我都没法点击」。

**根因判断**：这些通知进的是**同一个对话**，任何一条主动起轮都会抢占 UI。并行本是为了不阻塞主流程，汇报机制反而制造了新的阻塞。

**修正**：只有 `timeout` 主动起一轮（任务已终止，必须让模型知道）；`heartbeat` / `slow` / `silent` 全部改走 `deliverPassively`（`steer` 静默入队，用户下次发话时才被处理）。

**确立原则**：后台工作只在两个时刻接触主对话——① 用户主动询问；② 任务终结（完成/失败）。**过程中一律不打扰**，过程可见性交给面板。

这条也回答了「要不要用 subagent」：需要思考的长任务更适合 subagent（独立上下文，只回传最终结果），`mpi_background` 保持为「纯执行命令」的轻量工具。

单测补了两条防回归断言：百分比持续推进时不得报 `slow`；零推进时报一次 `slow` 且不再报 `silent`。

#### 第五处修正（最终）：跑中一律不播报，只留「声明的时限到点」（2026-12-04）

**实测**：T1 判据（起一个 5 分钟任务，观察 120s 不得被打断）**连续失败**——60s / 120s / 180s / 240s 各来一条心跳，全进主对话。

**根因**（`pi` 1.8.0 `dist/core/agent-session.js` 原文，不是推断）：

- `_startRun`（L1509 起）跑完一轮后是 `while` 循环，每轮调 `_handlePostAgentRun()`
- `_handlePostAgentRun`（L1650）返回 `!this._agentRunAbortRequested && this.agent.hasQueuedMessages()`
- `hasQueuedMessages()` **包含 steering 队列**；返回 true 就 `await this.agent.continue()`

所以「`steer` = 静默」只在会话**完全空闲**（`runDepth === 0`）时成立；会话跑着时 steer 一条消息，当前工具调用一结束就会被 drain 进下一轮。这正是「打断回合」。第四处修正把心跳改投 `deliverPassively`（`steer`）没能解决问题，因为心跳几乎总在忙碌时到达。

**对照 Claude Code**（`code.claude.com/docs/en/tools-reference`，逐字）：

> In a session that runs unattended, such as a run with the `-p` flag, an Agent SDK application, a CI job, or a cloud session, background Bash and PowerShell commands have a time limit. A local session you work in from a terminal, the desktop app, or the VS Code extension has no time limit on background commands.
>
> When a background command reaches its time limit, Claude Code stops it and tells Claude why, and Claude can start the command again with a longer `timeout` if the work still needs it. The stop notice reads `Background command "<description>" was stopped after reaching its background time limit`.

要点：

- 它**根本没有跑步中进度播报**（心跳 / 慢 / 静默都不存在）。这三条是 MPI 自己加的，是噪声根源。
- 它判定「有人看」的依据是**启动方式与产品形态**（`-p` / SDK / CI / cloud vs 终端 / 桌面 App / 扩展），**不是**用户是否在看（无焦点检测、无空闲检测）。MPI 是桌面 App → 归入**无时限**一类。
- 时限的语义是**模型自己声明的承诺**，不是产品替用户定的默认值。

**最终实现**：

| 项 | 行为 |
|---|---|
| `heartbeat` / `slow` / `silent` | **删除**。`onReport` → 换成只服务超时的 `onTimeout` |
| 默认时限 | **不加**（对齐 Claude 对桌面 App 的处理）；不声明 `timeoutSeconds` 就不起监控定时器 |
| `timeoutSeconds` 到点 | **先终止**（`stopBackground`）**再回调**——告知的是「已被停」这个既成事实，不是「快到期」 |
| 告知用户 | `systemNotifications.notifyBackgroundTimeout()`（横幅；现有 `show()` 只在窗口不在前台时弹） |
| 告知模型 | **不告知**（见第六处修正） |

单测同步替换：旧的三条误报防护断言（已无对应实现）换成两条新断言——「到时限先杀再回调一次且 status 已是 stopped」「无时限任务全程静默且不被终止」。

#### 第六处修正：完成/失败/停止也不进对话（2026-12-04，用户明确要求）

第五处改完后，完成/失败仍走 `deliverMessage`（空闲起一轮、繁忙 steer）——实测中一条「失败，耗时 213s」的消息直接插进了对话，用户判定为不当：“这条不应该出现啊，静默通知才对”。

**根因（结构性，非参数问题）**：RPC 协议（`dist/modes/rpc/rpc-mode.js` 的 `case` 列表）里**没有任何「只写记录、不触发轮次」的命令**。可用通道只有三种，全部进对话：

| 通道 | 空闲时 | 忙碌时 |
|---|---|---|
| `prompt` | 立刻起一轮 | 报错/排队 |
| `follow_up` | 立刻起一轮 | 当前轮结束后起一轮 |
| `steer`（即原 `deliverPassively`） | 排队等下次发话 | **当前工具调用结束后 drain 进下一轮**（`hasQueuedMessages()` 含 steering 队列） |

pi 真正静默的 `session.sendCustomMessage(msg, {triggerTurn:false})` 在**扩展 API** 内，不在 RPC 协议里，主进程无法直接调用。

**决议（用户选 A）**：后台任务的通知**完全不进对话**。完成/失败/停止/超时一律只写主进程 console + 面板 + 系统通知。

**代价（已知且接受）**：模型不知道该任务的结局，不会自动接力或重开。这是「对话绝对零打扰」换取的必要让出。

**波及清理**：`pi-bridge.ts` 的 `deliverMessage()` / `deliverPassively()` 已两处都没用上，**删除**；`queueTaskNotice` 不再查 `bridges`（会话已关闭也照样记日志，以前 `if (!h) return` 会把结果静默丢掉）。
