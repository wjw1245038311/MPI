<!-- created=2026-12-04 · updated=2026-12-04 · 依据=pi 1.8.0 完整包 examples/extensions/subagent 原文、MPI 权限门源码、scripts/probe-subagent-gate.mjs / probe-subagent-s1.cjs 实测 · 覆盖版本=MPI 0.17.1 / pi 1.8.0 · 状态=S1–S4 已实施并验收，S5 文档待同步 -->

# subagent（子 agent）技术方案

> 结论先行：subagent = 主进程 spawn 一个**独立的 pi 进程**（`--mode json -p`），跑完就退，只把最终结果回传给父会话。
> **权限门继承是现成的**：传 `--extension <mpi-permission-gate.ts>` + 继承 `MPI_GATE_MODE_FILE` 即可，不需要新机制，已实测验证（§5）。
> 找不到 pi 的问题也不存在——复用自己的 `resolvePiRuntime()`，不搬官方示例的 `getPiInvocation()`。
> 真正的工程量在 **UI 渲染** 与 **进程生命周期**，不在安全。

## 1 目标与非目标

### 1.1 目标

| 编号 | 目标 |
|---|---|
| G1 | 父会话能把一段任务分派给子 agent，子 agent 在**独立上下文**里跑完，只回传结论 |
| G2 | 子 agent **继承父会话的权限档**（`readonly` / `sandbox` / `strict` / `full`），不能绕过 |
| G3 | 子进程**可中止**：用户中断一轮时，子进程随之中止，不留孤儿 |
| G4 | 支持**并行**多个子 agent（如 scout + reviewer 同时跑） |
| G5 | 结果与状态在对话里可见（新卡片），不污染父会话上下文 |

### 1.2 非目标

| 编号 | 非目标 | 原因 |
|---|---|---|
| N-1 | 让子 agent 与用户交互确认 | `--mode json -p` 无 `uiContext`，`noOpUIContext` 自动拒绝；见 §4.2 |
| N-2 | 子 agent 写代码并直接合并 | 需要确认的操作会被拒；写入类工作留在主会话 |
| N-3 | 跨会话存活的常驻子 agent | 那是 `mpi_background` + 常驻进程形态，不是本方案 |
| N-4 | 子 agent 之间互相通信 | 本轮只做「父 → 子 → 父」，不做网状 |
| N-5 | 复用 RPC 模式长连 | 子 agent 跑完就退，`-p` 一次性更简单 |

## 2 关键架构判断

### 2.1 为什么子 agent 必须是独立进程

| 方案 | 为何不选 |
|---|---|
| 同进程内跑第二个 agent 循环 | pi 的 `AgentSession` 与 `Agent` 是单例语义（`activeRun` 互斥），一个会话同一时刻只能跑一轮 |
| 复用父会话的上下文 | 那就不是 subagent 了，等于父会话自己干 |
| 用 `mpi_background` 跑 | 那是纯 shell 执行，没有 LLM 循环 |

独立进程是唯一能同时满足「独立上下文 + 独立 LLM 循环 + 可中止」的形态。

### 2.2 启动参数

```ts
const rt = await resolvePiRuntime();          // { node, cli }，已有
const args = [
  rt.cli,
  "--mode", "json",       // JSONL 事件流，便于逐条解析
  "-p",                   // 一次性：跑完即退
  "--no-session",         // 不落盘会话文件（子任务是临时的）
  "--extension", gateExt, // ★ 权限门，见 §4
  "--model", modelId,     // 跟随父会话或 agent 定义
  "--append-system-prompt", tmpPromptPath,
  `Task: ${task}`,
];
spawn(rt.node, args, { cwd, env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
```

**不要用 `--mode rpc`**：rpc 需要长期 stdin 交互，且 `-p` 才是「跑完即退」的语义。

### 2.3 结果回收

读 stdout 的 JSONL 流，只关心 `message_end` 事件（与官方示例第 452 行一致）：

| 字段 | 用途 |
|---|---|
| `message.role === "assistant"` 的 `content` | 最终文本 + 中间过程 |
| `message.usage` | 累计 turns / tokens / cost |
| `message.stopReason` | 判断是正常结束还是中断 |
| `stderr` | 出错时定位（模型/网络/扩展错误） |

**不要**把子 agent 的全部消息倒进父会话上下文——那会把「独立上下文」的优势抵消。只回传**最终汇总**（最后一次 assistant 文本）+ 用量统计。

## 3 进程生命周期

### 3.1 中继

沿用 `background-monitor.ts` 的模式：主进程持有全局表，但**不持久化**（子 agent 随父会话一轮结束而销毁）。

| 事件 | 动作 |
|---|---|
| 父会话启动一轮并调用 `mpi_subagent` | 主进程 spawn，登记到子 agent 表 |
| 用户中断父回话（`abortThread`） | 向所有属于该 thread 的子进程发 SIGTERM，5s 后 SIGKILL（照官方示例第 494–501 行） |
| 子进程自然退出 | 落结果，通知父会话的工具调用返回 |
| 应用退出 | `stopAllSubagents()` 兜底，避免孤儿 |

### 3.2 与后台任务的差异

| 维度 | `mpi_background` | `mpi_subagent` |
|---|---|---|
| 载体 | shell 命令 | pi 进程（有 LLM） |
| 生命周期 | **跨会话存活** | 绑父会话的一轮，结束即销毁 |
| 输出 | 写日志文件 + 面板卡片 | 回传最终文本 + 对话内卡片 |
| 通知 | 不进对话（见 `BACKGROUND-TASKS-DESIGN.md` §9.7 第六处修正） | **进入**对话（工具调用的返回值） |

## 4 权限门继承（已验证）

### 4.1 三个必要条件

| 条件 | 说明 |
|---|---|
| `--extension <userData>/mpi-permission-gate.ts` | 加载门本体（`ensureGateExtension()` 已存在） |
| `env.MPI_GATE_MODE_FILE = <父会话的 mode 文件>` | 门的档位来源；**每次工具调用重新读文件**，所以父会话中途改档也立刻跟随 |
| `env.MPI_SHELL_INFO` | 门的命令方言判定需要 |

`permission-gate-ext.ts:917` 读环境变量，`:923-933` 每次调用重读，未知值回落 `sandbox`。

### 4.2 为什么不需要转发 UI 事件

`--mode json` / `-p` 调 `bindExtensions()` 时**不传 `uiContext`**（`dist/modes/print-mode.js` 第 90–110 行只有 `commandContextActions` 与 `onError`）。`core/extensions/runner.js:362` 于是回落到：

```js
const noOpUIContext = { select: async () => undefined, confirm: async () => false, ... };
```

权限门 `permission-gate-ext.ts:1098` 是 `const choice = await ctx.ui.select(heading, choices)`，`:1099`：

```ts
if (!choice || choice === deny) return blocked("用户未授权，沙盒已阻止执行");
```

**`undefined` → blocked**。所以：

| 档位 | 子 agent 实际行为 |
|---|---|
| `readonly` | 全拦写操作（正确） |
| `sandbox` | 写类需确认的操作被拒；读操作放行 |
| `strict` | 所有写入/编辑被拒 |
| `full` | `permission-gate-ext.ts` 的 `if (mode === "full" && !enforce) return undefined;` 早退，完全不拦（正确） |
| 任务模式只读地板 | 靠 `config.threadTaskModes` + mode 文件，同样继承 |

### 4.3 已确认的用户可见后果

静默拒绝不是「悄悄什么都没发生」：`blocked()` 返回的是一句明确的 tool result，**模型能看到「用户未授权」**（`scripts/probe-subagent-gate.mjs` 断言 2）。模型可能重试，但不会误以为写成功了。

**已接受的取舍（用户选 B）**：`sandbox` / `strict` 档下子 agent 无法完成需要确认的写操作。这是「跟随父档」的必然结果，不用特判。

## 5 最小可行性验证（已执行）

`scripts/probe-subagent-gate.mjs`，5 项断言全过：

| # | 场景 | 结果 |
|---|---|---|
| 1 | `readonly` 档写文件 | 被拦，且模型收到拒绝信息 |
| 2 | `full` 档写同样文件 | 正常放行 |
| 3 | `sandbox` 档写 `.env` | 被拦（`noOpUIContext` 自动拒绝） |
| 4 | 缺 `MPI_GATE_MODE_FILE` | 与显式 `sandbox` 行为一致 → 回落到 sandbox |

该脚本保留在仓库，改这块时可直接重跑（约 1 分钟，**不进 L1 套件**）。

## 6 UI 方案（已实施）

### 6.0 开关：默认不注册（重要）
`mpi_subagent` **默认关闭**，设置页（权限页）里手动开启。

**为什么默认关**：工具 schema 是**每一轮 API 请求都要付**的固定开销。实测参照（GitHub issue，非官方基准）：Claude Code 全部工具定义约 16.5k tokens；其中 Task（subagent）工具仅 142 个子 agent 的 description 就常驻约 4.5k tokens/轮（#18245）。依赖模型自己判断「何时该委派」不可靠，性价比不成立。

关闭时的实现：主进程不传 `MPI_SUBAGENT_ENABLED=1` → 扩展里 `if (...!== "1") return;` **不调用 `registerTool`** → 不进 schema → **真正零开销**。

参考主流：ChatGPT 只在最高智能级别主动委派，其余情况必须用户显式要求（`learn.chatgpt.com/docs/agent-configuration/subagents.md`）。

### 6.0.1 启动开销：~25 秒（已实测）

2026-12-04 真机实测：一个「数一数 `src/main` 下有多少个 `.ts` 文件」的任务，实际工作量 0.1 秒，
但子 agent **约 25–30 秒**才返回结果。开销全在**子进程冷启动 + 一次模型推理**，与任务大小无关。

| 含义 | 结论 |
|---|---|
| 子 agent 不适合小事 | 30 秒内能自己做完的，派出去纯亏 |
| 值得用的场景 | 本来就要读一堆文件 / 跑一堆命令、且中间过程你不需要看 |
| 并行仍然划算 | 多个子 agent 的启动开销重叠，不叠加 |

已在工具的 `description` 与 `promptGuidelines` 里写明这一点（防止模型拿它做快速查询）。
改这句文案时保留量级（「约 25 秒」），模糊成「较慢」对模型没有约束力。

### 6.1 实现形态：附属行，不是独立卡片

子 agent 绑父会话的**一轮**，生命周期短（几秒到几分钟），单独一块面板反而抢占空间。
信息分层：

| 层 | 内容 |
|---|---|
| 工具卡标题 | 派了什么任务（`toolSummary` 对 `mpi_subagent` 取 `task` 参数） |
| **卡片下边缘的附属行**（`SubagentRow`） | 现在跑到哪了：agent 名、状态、最近一行输出、轮数、token、耗时 |
| 卡片结果区 | 最终结论（由主进程 `deliverMessage` 回传成一条消息） |

### 6.2 数据通道

`window.pi.subagents.on()`（preload）→ 主进程 `send("pi:subagent", { threadId, info })` →
`SubagentRow` 按 **threadId + toolCallId** 过滤。

**为什么没有快照接口**：子 agent 不跨会话、不落盘，迟到订阅者不会错过已结束的——它们已经反映在消息里。这与 `backgroundTasks.getSnapshot()` 不同。

**为什么不过 store**：进度只影响这一张卡。进 store 会让每次进度更新都重建整列消息（与 `ToolCard` 内部秒表同理，见 `Chat.tsx` 的 `now` 注释）。

### 6.3 状态与样式

| 状态 | 左侧竖线 | 说明 |
|---|---|---|
| running | `--accent` | spinner + 每秒走动 |
| completed | `--border-strong` | 转环形点，无秒表 |
| failed | `--danger` | 同上报错 |
| aborted | `--border-strong` | 随本轮中断 |

样式全走变量（无裸 hex/rgba）、字号 11px 档、圆角 `--radius-xs`（4px）。暗色自动适配（主规则全变量）。

### 6.4 端到端验收（已执行）

| 场景 | 结果 |
|---|---|
| 派一条只读子任务（`ls docs`） | ✅ 2 轮 / 5141 tokens，文件名正确回传 |
| 派一条 25s 任务，观察卡片 | ✅ 进度行显示、秒数递增、终态转「已完成」 |
| 派一条 80s 任务 | ✅ 4 轮 / 239 tokens，无残留进程 |

## 7 剩余风险与工作量

| 项 | 严重度 | 说明 |
|---|---|---|
| 每子进程 100–300 MB | 中 | 并发上限**可配**（1–10，默认 3），设置页在「权限」页 |
| renderer 卡片 | — | ✅ 已完成 |
| 子进程找不到模型/凭证 | 低 | 继承 `env` 后实测可用 |
| 记忆池 | 低 | 继承 `MPI_MEMORY_*` 即可 |
| Windows 下进程树 | 低 | `SIGTERM` 实测有效；`SIGKILL` 作为 5s 兵底 |

### 7.1 已修复的两个并发 bug（均为实测发现）

| # | 问题 | 根因 | 修法 |
|---|---|---|---|
| 1 | 并发上限可被突破 | 上限检查在 `await resolvePiRuntime()` **之前**，登记在之后；pi 的 `executeToolCalls` 用 `Promise.all` 并行，N 个调用全通过检查 | 先同步占位（`running.set(id, { proc: null })`）再 await；抛错/spawn 失败时 `releaseSlot()` |
| 2 | 中止后状态停在 `completed`（间歇性） | `onAbort` 里先 `kill` 再置 `aborted`，Windows 上 SIGTERM 常让子进程以 exit 0 退出，`close` 可能在标记前就跑完；且 `finish(status)` 会覆写状态 | 先置 `aborted` 再 kill；`finish` 里一旦曾中止就不再改回 |

### 7.2 一个测试陷阱（记录下来避免重蹈）

中止验收最初用 `bash: sleep 120` 做“长任务”，结果**间歇性失败**。排查后真相是：**`sleep` 在 sandbox 档被权限门判为需确认，子进程无审批 UI → 立即被拒**，模型随后收尾退出（exit 0、turns=2），所以 abort 撞到的是一个“已完成”的任务。

这反而**反向验证了权限门继承是对的**。现在用「纯推理、无工具」的长任务测中止。

**教训**：子 agent 的测试任务不能用会被权限门拦下的命令，否则测的不是它名字说的事。

## 8 实施顺序（进度）

| 步 | 内容 | 状态 |
|---|---|---|
| S1 | 工具骨架：`mpi_subagent` 工具 + 主进程 spawn + 结果回传 | ✅ 已验收（`probe-subagent-s1.cjs` 8 项全过） |
| S2 | 中止：父会话 abort 时杀子进程树 | ✅ 已实施（`thread:abort` 先调 `stopSubagentsForThread`） |
| S3 | 并发上限 | ✅ 已实施（`MAX_CONCURRENT = 3`） |
| S4 | renderer 卡片 | ✅ 已验收（进度行 + 四态） |
| S5 | 文档同步 | 待做：`user-manual.md` 中英双份 |

## 9 与既有设计的关系

- **不是** `mpi_background` 的替代：后台任务 = 纯 shell、跨会话、不进对话；subagent = 有 LLM、绑一轮、进对话。
- **权限门**沿用 `permission-gate-ext.ts`，不新增判定逻辑。
- **进程表**可仿 `background-monitor.ts` 的 `entries: Map` + 节流广播，但**不落盘**、不跨会话。

## 10 待确认项

### 已从官方示例得到答案（不需要决策）

| # | 问题 | 官方做法 |
|---|---|---|
| Q1 | 子 agent 用哪个模型 | `agent.model ?? dispatchDefaults.model`：agent 定义优先，否则跟随父会话（`index.ts:389-395`） |
| Q3 | 结果如何截断 | 只取**最后一条** assistant 文本（`getFinalOutput`，`index.ts:176-186`），不拼历史消息 |

Q3 对本方案的额外影响：这个策略本身就限制了回传体积，但单条回复仍可能很长（子 agent 干完后写了一篇报告）。建议加一道上限（如 8000 字符），超出截断并在卡里提示「看完整输出」。

### 仍需决策

| # | 问题 | 默认建议 | 影响 |
|---|---|---|---|
| Q2 | 是否允许嵌套（子 agent 再调 `mpi_subagent`） | **禁止**（传环境变量 `MPI_SUBAGENT_DEPTH`，非 0 时不注册该工具） | 不禁的话，一个子 agent 可以无限递归 spawn，瞬间吃光内存。官方示例没有这个防护 |
