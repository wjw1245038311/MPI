<!-- created=2026-12-04 · updated=2026-12-04 · 依据=各厂商官方文档、GitHub issue/PR 原文、2026-12-04 多轮检索 · 覆盖版本=截至 2026-12-04 的公开版本 · 状态=现行 -->

# 长任务机制厂商调研（2026-12-04）

> 结论先行：覆盖 15 家产品后，收敛出三种做法——**硬超时终止**（Continue / Gemini CLI / Cline / Roo / OpenHands）、
> **超时转后台不杀**（Claude Code / Devin / Codex 的 yield）、**显式后台工具 + 任务句柄**（Qwen `monitor` / Windsurf / Kiro IDE / MCP Tasks）。
> 没有一家把提示词当作主要手段；提示词兜底只见于社区 workaround（Codex #7353）和 Terraform 用户的抱怨（Codex #4775 评论）。
> 绝大多数产品把 shell 默认时限设为 **10 秒到 2 分钟**；Pi 是本次覆盖范围内唯一「不传 timeout 就无限等」的实现。
> 本仓决策记录见 `docs/LONG-TASK-OBSERVABILITY.md`；本文只做外部事实汇总，不含本仓取舍。

## 1 口径

| 项 | 值 |
|---|---|
| 调研时间 | 2026-12-04（UTC+8） |
| 检索方式 | 多轮多查询检索 + 官方文档/源码/issue 原文抓取；一手抓取失败的项目在 §5 标「未核实」 |
| 覆盖对象 | Claude Code、OpenAI Codex CLI、Gemini CLI、GitHub Copilot CLI、Qwen Code、Cursor、Windsurf、Cline、Roo Code、Continue、OpenHands、Aider、Devin、JetBrains Junie、Amazon Q CLI、Amp；以及 MCP Tasks 标准 |
| 比较维度 | 默认超时 / 到点行为 / 输出落地 / 后台任务枚举与停止 / 是否靠提示词 |
| 读者 | 本人（数月后）与其它设备 agent；只保留判据、数值和出处 |

## 2 数据

### 2.1 采用「硬超时 + 终止」的产品

| 产品 | 默认值 | 到点行为 | 输出与续跑 | 证据 |
|---|---|---|---|---|
| Gemini CLI | `tools.shell.inactivityTimeout`，说明书面单位为秒；默认数值未取得 | **无输出达到阈值即杀进程**（`AbortController` + timer） | 工具返回 `Background PIDs` 字段；结果含 Stdout/Stderr/Exit Code | 一手，E4 |
| Continue | `runTerminalCommand` 默认 120 s（`120_000` ms），`waitForCompletion` 为真才计时 | SIGTERM → 5 s 后 SIGKILL | `waitForCompletion=false` 直接后台运行；CLI 侧另加 `/jobs`（最多 5 个、1000 行输出上限、退出自动杀） | 一手，E5 |
| Cline | Background Console `run_commands` 硬编码 30 s；Terminal Settings 暴露 `shellIntegrationTimeout`（秒）与执行模式 | 到达时限终止；另有 "Proceed While Running" 让 agent 不等待继续工作 | 切到 Background Exec 是社区绕开阻塞的办法 | 二手为主，U3 |
| Roo Code | `commandExecutionTimeout`、`terminalShellIntegrationTimeout` 两个设置；单次调用可传 `timeout`（秒） | 按执行模式（Inline child process / VS Code Terminal）不同 | 单位在文档与代码间有不一致（秒 / ms），按源码 `resolveAgentTimeoutMs ×1000` 属秒 | 一手+二手，U4 |
| OpenHands | 软超时 **10 s**（PR #8106 把工具描述从 120 改正为 10）；可选 `timeout` 参数给硬超时 | 软超时仅提示 agent，硬超时终止 | issue #7422 解释动机：无输出时旧超时太长，用户分不清卡住还是在跑 | 一手，E6 |
| JetBrains Junie | shell 命令无公开默认超时；MCP 请求默认 60 s | 社区报告：长命令会挂住会话，无进程内 ^C；可用 Open / Cancel / Skip | 无后台任务表 | 二手，U7 |
| Amazon Q CLI | shell 命令无公开默认超时；MCP server 的 `timeout` 可配（示例 120000 ms） | 未取得 | MCP server 后台加载，`/tools` 显示状态 | 二手，U8 |
| Aider | `--timeout` 只控制 API 调用，不控制 shell；`!` / `/run` / `/test` 执行 shell | 无内建 shell 超时；Ctl-C 中断 | 2024 年 issue #945 要求加 kill 入口（已关闭，当前行为未复核） | 一手文档 + 二手 issue，U9 |

### 2.2 采用「超时转后台、不杀进程」的产品

| 产品 | 默认时限 | 到点行为 | 输出与任务管理 | 证据 |
|---|---|---|---|---|
| Claude Code | 前台默认 **2 分钟**（`BASH_DEFAULT_TIMEOUT_MS`）；可请求上限 10 分钟（`BASH_MAX_TIMEOUT_MS`）；后台命令 30 分钟、最大 2 小时 | 前台超时**转后台不终止**（`sleep` 开头除外），结果文本写明 `Command did not complete within its 120s timeout and was moved to the background` + 任务 ID + 输出文件路径 | 运行中流式写文件；用 `Read` 读输出（`TaskOutput` 已在 v2.1.277 删除）；`TaskStop` 按 ID 停；`/tasks` 列出当前会话后台任务；`claude agents` 列出全部后台会话 | 一手，E1、E2 |
| Devin CLI | 「default wait period」具体数值未公开 | 超过默认等待即转后台，显示等待时长与后台 shell ID；随后可查输出 | 后台命令可能让线程显示 Done 而命令仍在跑（公开 issue #29291） | 一手文档 + issue，E7 |
| OpenAI Codex CLI | `exec_command` 的 `yield_time_ms` 默认 **10 s**（范围 250–30 000 ms，Windows 有效 10 000–30 000）；`DEFAULT_EXEC_COMMAND_TIMEOUT_MS` 也是 10 s | 达到 yield 窗口**不杀进程**，返回部分输出 + session ID；模型用 `write_stdin` 轮询；另有真正的超时（退出码 124）会终止 | `/ps` 列出后台终端、`/stop` 停止（第三方资料，未在官方确认）；用户仍缺可配的默认时限（issue #4775 截至 2026-02 仍 open） | 一手源码+issue，E3、E8 |

### 2.3 采用「显式后台工具 + 任务句柄」的产品

| 产品 | 前台工具 | 后台工具与生命周期 | 证据 |
|---|---|---|---|
| Qwen Code | `run_shell_command`，支持 `is_background` 直接后台 | `monitor`：每行输出作为通知事件回喂模型（burst 5 + 约 1 事件/秒，超出丢弃）；`max_events` 默认 1000 / 上限 10000；`idle_timeout_ms` 默认 5 分钟 / 上限 10 分钟；`/tasks` 列出、`task_stop` 停止（SIGTERM → 200 ms 后 SIGKILL；Windows `taskkill /f /t`）；单会话上限 16 个 monitor | 一手，E9 |
| Windsurf Cascade | `run_command`，`Blocking=true` 等待完成 | `Blocking=false` 返回 `CommandId`，`WaitMsBeforeAsync` 控制等待；`command_status` 轮询、`read_terminal` 读全量；无正式 timeout 规格，公开 issue 有卡死报告 | 二手为主，U10 |
| Kiro（IDE） | 长命令自动放到专用终端，不阻塞 | `control_bash_process` / `get_process_output` / `list_processes` 在 IDE 中 GA，**CLI 不提供**；CLI 有长命令挂住的 issue #11028 | 一手文档 + issue，U11 |
| GitHub Copilot CLI | 工具调用有权限审批（`allow once` / `allow for session`，`/permissions manual|show`） | 检索资料未给出 shell 超时或后台任务机制 | 一手文档（仅覆盖权限），U12 |
| Amp（Sourcegraph） | Execute mode 等 agent 结束回合才退出 | `amp -ox` 把任务放到服务端 orb，CLI 立即退出；本地长任务靠第三方 `amp-bg-tasks` 社区方案 | 一手文档 + 第三方，U13 |

### 2.4 标准化协议：MCP Tasks（SEP-2663）

| 项 | 内容 |
|---|---|
| 状态机 | `working` / `input_required` / `completed` / `failed` / `cancelled` |
| 方法 | `tasks/get`、`tasks/update`、`tasks/cancel`；结果内联在 `get` 中一次往返；`tasks/result` 已移除（-32601） |
| 刻意不做 | 移除 `tasks/list`（SEP-2663）；`notifications/progress` 不用于 task |
| 取消语义 | **协作式**：客户端发 `tasks/cancel`，服务端确认意图但不保证真的停止工作或转 `cancelled` |
| 版本 | SEP-2663 于 2026-07-28 Final，取代 SEP-1686 core tasks |
| 证据 | 检索摘要一致；一手页面为 SPA，直接抓取失败 → **未核实**，U1 |

### 2.5 等待输入的兜底（与 shell 超时相邻的一类等待）

| 产品 | 机制 |
|---|---|
| Claude Code | `askUserQuestionTimeout` 三档（60 s / 5 min / 10 min），到点自动提交已选项并让模型自行判断继续；最后 20 秒倒计时；终端在前台时不倒计时 |
| Codex CLI | TUI 审批弹窗；无公开的超时自动继续（issue 层有人要求进度条 + 快捷键延长/取消，见 E3 评论） |
| GitHub Copilot CLI | 交互式审批 + 非交互式 `--assisted-approval`；无公开超时继续 |
| Junie / Q CLI | 命令审批默认要求用户确认，可「允许一次 / 始终允许」；无等待超时 |

## 3 分析

| 结论 | 对应数据 | 推理 |
|---|---|---|
| 结论 1：硬默认时限是主流，10–120 s 是常见区间 | §2.1 全部、§2.2 Claude / Codex | 15 家中至少 8 家给出了秒级默认值；Pi 的「不传就无限」在样本中是孤例。Codex 的 10 s 一项为检索摘要（未读源码原文） |
| 结论 2：到点后的两条分叉是「杀」与「转后台」 | §2.1 vs §2.2 | 杀实现简单但丢失现场；转后台保留工作但引出新缺口——Claude 的 strace issue #87439 证明超时不取消进程可造成数小时 I/O 打满（见 `docs/LONG-TASK-OBSERVABILITY.md` §2.2） |
| 结论 3：完整方案都带「任务句柄」三件套——列、查、停 | §2.2 Claude `TaskStop`/`/tasks`、§2.3 Qwen `/tasks`+`task_stop`、Windsurf `command_status`、Kiro `list_processes` | 只有给出句柄，才能把「等不到结果」变成可恢复状态；MCP Tasks 把这个形状写进协议标准 |
| 结论 4：等待模型输入被当作一等状态只有标准化方案 | §2.4、§2.5 | MCP Tasks 明列 `input_required`；Claude 用确认框超时兜底；本仓确认卡缺等价物（见 `docs/LONG-TASK-OBSERVABILITY.md` 结论 3） |
| 结论 5：提示词不是主流手段 | §2 全部 | 产品侧机制全部落在工具/协议层；提示词兜底仅见 Codex 社区 workaround（在 AGENTS.md 写「Use a default timeout of 300 seconds」，issue #7353） |

## 4 局限与未测项

| 项 | 说明 |
|---|---|
| 一手覆盖不均 | Claude、Gemini、Qwen、OpenHands、Codex、Continue、Devin 有一手文档或源码；Cursor、Windsurf、Cline、Junie、Amazon Q、Amp 的具体数值来自 issue / 论坛 / 二手 |
| 数值时效性 | 各产品在快速迭代；`10 s` / `120 s` 等为抓取当日的公开值，应用升级后需复核 |
| 未验证实际行为 | 所有产品均未在本机实跑；「默认超时」以文档/源码为准 |
| MCP Tasks 一手缺失 | §2.4 依据检索摘要与 SEP 编号，一手 SPA 页面抓取失败 |
| 未覆盖 | Temporal 等 durable execution 的具体产品化实现（见 `docs/LONG-TASK-OBSERVABILITY.md` U3） |

## 5 证据说明

| 编号 | 级别 | 内容与出处 |
|---|---|---|
| E1 | 已核实（原文抓取） | Claude Code 官方 tools reference，`https://code.claude.com/docs/en/tools-reference`：§Timeout and output limits（`BASH_DEFAULT_TIMEOUT_MS` 2 分钟 / `BASH_MAX_TIMEOUT_MS` 10 分钟）、§Background commands、§Foreground commands that move to the background（明确文案、任务 ID、输出文件路径）、工具表（`TaskOutput` removed in v2.1.277、`TaskStop`、`/tasks`） |
| E2 | 已核实（原文抓取） | Claude Code 官方 commands 页，`https://code.claude.com/docs/en/commands`：`/tasks` 列当前会话后台任务、`claude agents` 列全部后台会话、`/background` 脱离会话 |
| E3 | 部分核实 | issue #4775 **原文已抓**（2025-10 提出、2026-02 状态更新：`DEFAULT_EXEC_COMMAND_TIMEOUT_MS` 提供兜底、超时退出码 124、TUI 与模型均有反馈；用户可配默认时限仍缺）。`yield_time_ms` 默认 10 000 ms 与范围（250–30 000 / Windows 10 000–30 000）、`EXEC_TIMEOUT_EXIT_CODE=124` 来自检索摘要，源码原文抓取失败（raw.githubusercontent 连接中断），**未核实** |
| E4 | 已核实（原文抓取） | Gemini CLI 官方 shell 工具页 `https://geminicli.com/docs/tools/shell/`：`is_background` 参数、`Background PIDs` 字段、`tools.shell.inactivityTimeout`（Seconds to wait for output before killing the process）；实现 PR #13531 用 `AbortController` + timer |
| E5 | 已核实（PR 原文） | Continue PR #10550（默认 120 000 ms、SIGTERM→SIGKILL）、#8979（30 s → 120 s）、#10285（`/jobs`、1000 行、5 并发、退出自动杀） |
| E6 | 已核实（PR 原文） | OpenHands PR #8106（可选 `timeout` 参数、软超时描述由 120 改 10）、issue #7422（无输出时旧超时太长的动机） |
| E7 | 已核实（原文抓取） | Devin 官方 `https://docs.devin.ai/cli/essential-commands`：默认等待后转后台并显示等待时长与 shell ID；issue #29291（后台命令让线程显示 Done） |
| E8 | 未核实 | Codex issue #33816（模型在 10 s yield 后丢 session 所有权）、#60960（超时退出码 124 与程序自身 124 不可区分）、#57604（要求可配最小 yield）——仅检索摘要，未读原文 |
| E9 | 已核实（原文抓取） | Qwen Code 官方 `https://qwenlm.github.io/qwen-code-docs/en/developers/tools/monitor/`：`max_events` 1000/10000、`idle_timeout_ms` 5/10 分钟、`/tasks`、`task_stop`、信号升级、16 并发、节流 burst 5 + 1/s |
| U1 | 未核实 | MCP Tasks SEP-2663 的状态机、方法集合、无 `tasks/list`、协作式取消——多轮检索摘要一致，一手 SPA 页面抓取失败；需读 `https://modelcontextprotocol.io/seps/2663-tasks-extension` 原文 |
| U2 | 部分核实 | Claude 后台任务缺口（strace、磁盘饱和、关闭 issue）在本仓决策记录 E2 已核实；本报告的引用属转引 |
| U3 | 未核实 | Cline 30 s 硬超时（issue #13246）、`shellIntegrationTimeout`（讨论 #14837）、PR #7171 合并——仅检索摘要 |
| U4 | 未核实 | Roo Code 设置键（`commandExecutionTimeout`、`terminalShellIntegrationTimeout`）与超时单位不一致——仅检索摘要 |
| U5 | 未核实 | OpenHands 的 `WaitAction` 与 tmux sleep 问题（issue #7723）——仅检索摘要 |
| U6 | 未核实 | Codex `/ps`、`/stop` 后台终端命令——第三方中文源码解读，未在官方文档确认 |
| U7 | 未核实 | Junie 长命令挂住会话（YouTrack JUNIE-493 + JetBrains 社区帖）、MCP 默认 60 s——社区与产品文档摘要 |
| U8 | 未核实 | Amazon Q CLI `execute_bash` 无公开 shell 超时、MCP `timeout` 示例 120000 ms——文档摘要 |
| U9 | 未核实 | Aider `!` / `/run` / `/test` 与 `--timeout` 仅 API（官方文档已抓）；无 kill 入口来自 2024 年 issue #945，当前行为未复核 |
| U10 | 未核实 | Windsurf `run_command` / `command_status` / `read_terminal`、`Blocking` 与 `WaitMsBeforeAsync` 来自第三方 system prompt 汇编；卡死 issue #245/#183 仅摘要 |
| U11 | 部分核实 | Kiro IDE 长命令专用终端（官方文档摘要）、后台进程工具在 IDE GA 但 CLI 不可用（tools 页摘要）、CLI issue #11028 |
| U12 | 未核实（仅权限） | Copilot CLI 权限审批文档已抓；未找到 shell 超时/后台机制的一手说明 |
| U13 | 未核实 | Amp execute mode 与 orbs（官方 CLI 文档摘要）、`amp-bg-tasks`（第三方仓库） |
