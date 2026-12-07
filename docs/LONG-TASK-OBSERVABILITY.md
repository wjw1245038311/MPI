<!-- created=2026-12-03 · updated=2026-12-03 · 依据=Claude Code 工具参考、claude-code issue #87439、pi 1.6.0 运行时源码、本仓 tool-progress 实现（编号 E1–E6，见 §5） · 覆盖版本=MPI 0.17.1 / pi 1.6.0 · 状态=现行 -->

# 长任务的可观测性与超时策略

> 记录一次外部做法调研与由此确定的取舍，供后续动工具层时引用出处。
> 界面状态定义与阈值的权威在 `src/renderer/src/lib/tool-progress.ts`，状态矩阵在 `docs/UI-SPEC.md` §2.7；本文不复述实现细节。

## 0 结论

| # | 结论 | 支撑 |
|---|---|---|
| 结论 1 | 被广泛复用的是「有限默认超时（前台 2 分钟）＋模型可显式抬到 10 分钟＋到点**转后台不杀掉**＋输出流式落文件＋按 ID 可停」这一结构；方向上没有争议 | E1 |
| 结论 2 | 同一套做法的已知缺口是**转后台之后的生命周期**：无 deadline、无「列出全部后台任务」的能力、超时不取消进程。后者有 strace 级证据并造成过数小时磁盘 I/O 打满，维护者以「文档即如此，可用 `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` 关闭」结案 | E2、U4 |
| 结论 3 | 在「任务生命周期」这一维度上存在更成熟的方案：协议化异步任务（MCP Tasks，含 `input_required` 状态与 `tasks/cancel`）与 durable execution（时间/定时器是一等公民）。二者都不适合本仓自建，但**它们把「在等一个输入」列为一等状态**这一点，正是本仓权限确认卡的缺口 | U1、U3 |
| 结论 4 | 本仓当前差距只有一处需要接受：shell 由 pi 提供，默认无超时、到点即终止并向模型报 `Command timed out after N seconds`；扩展的 `tool_call` 钩子只能拦截、**改不了参数**，所以「注入默认超时」无法在扩展层做 | E3、E4 |

## 1 口径

| 项 | 值 |
|---|---|
| 调研时间 | 2026-12-03（UTC+8） |
| 检索方式 | 两轮多查询网络检索 + 关键页直抓（原文抓取失败的在 §5 标为未核实） |
| 本仓版本 | MPI 0.17.1，工作分支 main（提交 914f0fc） |
| 运行时版本 | pi 1.6.0（`<PI_PACKAGE_DIR>/dist`，取值来源见仓库根 `AGENTS.md`「打包时的两个坑」） |
| 主体读者 | 本人（数月后）与其它设备的 agent：故只保留判据、命令、决策理由与出处 |

## 2 数据

### 2.1 Claude Code 的超时与后台语义（一手，E1）

| 项 | 值 / 行为 |
|---|---|
| 前台默认超时 | 2 分钟（`BASH_DEFAULT_TIMEOUT_MS`）；模型想要更长就在该次调用传 `timeout` |
| 可请求的上限 | 出厂 10 分钟；生效上限取两个环境变量中较大者 |
| PowerShell 工具 | 同一套超时规则、读同一组变量 |
| 到点行为 | 转后台，**不终止**（以 `sleep` 开头的命令除外）；结果文本明确写 `Command did not complete within its 120s timeout and was moved to the background` + 任务 ID + 正在写入的输出文件路径 |
| 关闭该行为 | `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`（同时关掉整个后台能力） |
| 后台任务时限 | 无人值守会话默认 30 分钟、最大 2 小时；交互式本地会话无时限；到点停止并告知原因 |
| 输出处理 | 运行中即流式写工作文件（超 5 GB 才终止）；成功结果 ≤~30k 字符内联，超出改为「文件路径 + ≤2k 预览」；失败结果 ≤10k，取头尾摘录 |
| 后台任务的读法 | `TaskOutput` 工具已在 v2.1.277 移除，改为用现成的 `Read` 读输出文件 |
| 另一类等待的兜底 | `askUserQuestionTimeout`（60s/5m/10m）：到点自动提交已选项并让模型自行判断继续；最后 20 秒显示倒计时；终端窗口在前台时不倒计时 |
| 其它约束 | `Monitor` 工具把后台命令的每行输出回喂模型；`CLAUDE_CODE_TOOL_MEMORY_LIMIT` 用 cgroup 给工具进程设内存上限 |

### 2.2 该实现的已知缺口（E2 已核实；U4 未核实）

| 缺口 | 证据强度 | 关键事实 |
|---|---|---|
| `timeout` 触发后不取消进程 | **已核实**（读过 issue 原文） | `timeout: 3000` 的命令在工具报「已超时」后仍运行约 16 秒（strace）；在并发子代理负载下与两次持续数小时的磁盘饱和（176.2 / 176.8 MB/s）相关，需手工重启才恢复；2026-08-17 以「文档行为」结案 |
| 后台任务无 deadline / 无类型化取消 | 未核实 | issue #87025（closed、stale） |
| 后台任务无 age / 最近输出时间 | 未核实 | issue #109809 |
| 无「列出会话内活动后台任务」的工具，停止必须先知道 ID | 未核实 | issue #84432；后果是上下文压缩后无法清场 |
| 过期通知触发无人值守重启循环，消耗额度 | 未核实 | issue #108225 |

### 2.3 更标准化的两类方案（均未核实，见 §5）

| 方案 | 与 §2.1 的差 | 适用条件 | 不选的理由 |
|---|---|---|---|
| MCP Tasks 扩展（SEP-2663） | 显式状态机 `working / input_required / completed / failed / cancelled`；`tasks/get` 幂等读 + 服务器建议 `pollIntervalMs`；`tasks/cancel`；要求「创建后必须先可查再返回」；**刻意不提供 `tasks/list`** | 客户端与服务端都实现了该扩展 | 本仓无 MCP 任务型服务端；SDK 落地有缺口（Python 侧未实现）——均见 U1 |
| Durable execution（Temporal 一类） | 时间/定时器/取消是一等公民；历史重放恢复，跨天等待与人工介入不占资源；批评现有 agent 普遍在用 `sleep` 轮询循环白烧轮次 | 服务端编排、多日流程 | 架构级投入；本地单机桌面应用不匹配 |
| Job handle（submit → poll → result） | 状态作为持久事件；调用方超时不再毁掉已完成的工作 | 工具形状由自己定义时 | 本仓 shell 工具形状由 pi 定义，无改动入口 |

### 2.4 界面层与命令层的分工（一手，E6）

命令自身应守的规矩与界面提示是两件事，原文观点：**监控面板是给 operator 看的，不是给等在终端前的人看的**（U-相关：同文引用 clig.dev、12 Factor CLI Apps）。硬要求包括：100 ms 内往 stderr 写起始消息；每个 >2 s 的步骤显示步骤/位置/活动迹象；进度条只在交互式终端；每个网络调用有默认超时与可改 flag；长静默前先 flush 进度；改状态的命令必须可续跑或幂等；结束时说明改了什么、在哪、下一步跑什么。

### 2.5 本仓现状（已核实，E3、E4、E5）

| 项 | 现状 |
|---|---|
| bash 默认超时 | **无**。`timeout` 可选，参数描述即 "optional, no default timeout"；上限 `MAX_TIMEOUT_MS = 2_147_483_647`（等于不设上限） |
| 到点行为 | 终止并向模型报 `Command timed out after N seconds`；另有 `shellExit` 分支专门处理「shell 已退出但后台进程占着 stdout/stderr 管道，工具仍在等」 |
| 截断输出 | 已有 `full_output_path`（与 §2.1 的「文件 + 预览」同思路） |
| 扩展能否注入默认超时 | 不能。`tool_call` 处理结果只识别 `block`，无法改写工具入参 |
| 界面侧 | 已实现按「距最后一次新输出」分级：45 s 提示、120 s 升级为疑似挂住并给出停止入口；`lastOutputAt` 只在输出确实增长时推进 |
| 模型侧 | 已提示词引导：可估量级的命令自带 `timeout`、长命令输出进度、不可预期的先说明在等什么 |

## 3 分析

| 结论 | 对应数据 | 推理 |
|---|---|---|
| 结论 1 | §2.1 + U6 | 三家以上独立实现（含被删除的 `TaskOutput` 改用通用读文件）收敛到同一形状，属结构共识而非某家偏好 |
| 结论 2 | §2.2 | 「转后台」把不确定性从「一次调用」转移到「一个不再有约束的进程」，缺口全在后者：无期限、无枚举、无强杀。这三项恰是 §2.3 两个方案的一等内容 |
| 结论 3 | §2.1 末行 + §2.3 + 本仓权限门 | 本仓确认卡没有等价物。MCP 把 `input_required` 写进状态机、Claude 给确认框配自动继续，两条路都指向同一实现成本：等待必须有出口 |
| 结论 4 | §2.5 | 本仓无法在扩展层给 bash 加默认超时；能做的是让超时结果可续读（已有 `full_output_path`）与让等待可解释（已实现）。真正补差距需要 pi 上游能力 |

## 4 下一步与不做的事

| 编号 | 动作 | 触发条件 | 代价 |
|---|---|---|---|
| N1 | 权限确认卡补「等待有出口」：可选自动继续（默认关闭），并让工具卡/输入区显示「在等什么、等了多久」 | 下一次出现「确认卡挂一整天」的实际抱怨 | 小；涉及 store 与确认框一处状态，需与 `docs/UI-SPEC.md` §3 防错可逆条款对齐 |
| N2 | 提示词补一条：带 `timeout` 的命令超时后，先读 `full_output_path` 判断已完成到哪一步，再决定重试或分段，禁止整段重跑有副作用的命令 | 随时可做 | 一句话 + 更新 `scripts/test-shell-env-ext.mjs` 断言 |
| N3 | 工具卡把「阈值提示」升级为「可查证事实」：显示开始时刻与最近输出时刻，而不只在超阈值时给一句结论 | N1/N2 之后，或做后台任务时一并 | 中；纯渲染层，但要在 §2.7 状态矩阵登记 |
| 不做 | 自建后台任务表 / 自建 durable execution / 自造 `TaskOutput` 式读取工具 | — | 前两者需要 shell 会话生命周期所有权；第三条已有反例（Claude 删掉了它） |

## 5 证据说明

| 编号 | 级别 | 内容与出处 |
|---|---|---|
| E1 | 已核实 | Claude Code 官方工具参考（2026-12-03 直抓全文，§Timeout and output limits、§Background commands、§Foreground commands that move to the background、§Output limits、工具表 `Monitor`/`TaskStop`/`TaskOutput`、§AskUserQuestion tool behavior），https://code.claude.com/docs/en/tools-reference |
| E2 | 已核实 | claude-code issue #87439 全文（含报告者 strace 输出与维护者 bcherny 回复、2026-08-17 closed as answered），https://github.com/anthropics/claude-code/issues/87439 |
| E3 | 已核实（读源码） | pi 1.6.0 运行时：`dist/core/tools/bash.js:30`（无默认超时）、同文件 `MAX_TIMEOUT_MS`、`ShellTimeoutError` 与 `:299` 的报错文本、管道占用注释；另同包 dist/bundle/chunks/ 内 Anthropic beta 工具集那条路径确有 2 分钟默认（**不是本仓在用的本地 shell 工具**，勿混淆） |
| E4 | 已核实（读源码） | 同包 dist/bundle/chunks/ 中 `tool_call` 处理仅识别 `block`；dist/core/extensions/loader.js:239 的 `registerTool` 按名存入扩展 Map 后 `refreshTools()` |
| E5 | 已核实（跑过） | 本仓 `src/renderer/src/lib/tool-progress.ts`、`src/renderer/src/store.ts`、`scripts/test-tool-progress.mjs`；命令 `npm run test:tool-progress` → `tool-progress: ok` |
| E6 | 已核实 | agentpractices BP-0050 全文（十条 MUST/SHOULD 与「面板不是给等终端的人看的」一句），https://agentpractices.dev/software-engineering/cli-design/keep-long-running-commands-responsive-and-resumable/ |
| U1 | **未核实** | MCP Tasks 扩展（SEP-2663）状态机、`tasks/get`/`tasks/cancel`/`pollIntervalMs`、无 `tasks/list` 的理由、`notifications/progress` 不适用于 task、Python SDK 未实现——两次独立检索结果一致，但一手页面为 SPA 抓取失败。若要据此下结论，需先读 https://tasks.extensions.modelcontextprotocol.io/ 原文 |
| U2 | **未核实** | ACP v2 终端输出：`terminal_update.output` 为权威全量快照而非 diff、客户端不得拼接、跨块需保留 ANSI/UTF-8 解析状态，https://agentclientprotocol.com/rfds/v2/terminal-output。**影响 §2.5 最后两行的判据成立条件**（现依赖 pi 的 partialResult 是全量重发） |
| U3 | **未核实** | Temporal durable AI 文档与教程（workflow/activity 分离、历史重放、「非确定 IO 必须在 activity」），https://docs.temporal.io/ai |
| U4 | **未核实** | claude-code issue #87025 / #109809 / #84432 / #108225，仅检索摘要，未读原文 |
| U5 | **未核实** | OpenHands 软超时 10 s 与 timeout 参数 PR、Qwen Code `monitor` 工具——仅检索摘要 |
| C1 | **待确认** | `pi.registerTool({ name: "bash" })` 能否覆盖内置同名工具：需读 `refreshTools()` 的合并顺序。影响「能否在 MPI 侧给 bash 加默认超时」这条路线的可行性，决定 §4 是否要新增一行 |
| C2 | **待确认** | 用输出长度增长判「有进展」是否长期可靠：取决于 pi 是否会改成分片下发。若改，判据要换成事件计数或字节数单调性检查。影响 `src/renderer/src/lib/tool-progress.ts` 的注释与 U2 |
| C3 | **自定，未校准** | 45 s / 120 s 两个阈值为自定值，无实测数据支撑；调整时同步 `docs/UI-SPEC.md` §2.7 |
