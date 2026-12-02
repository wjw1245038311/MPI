export type Language = "en" | "zh";

/**
 * The existing UI was authored in Chinese. This dictionary-backed DOM bridge
 * lets every panel participate in the app language immediately while keeping
 * extension/model/user content untouched. Exact UI labels are translated;
 * dynamic labels are handled by the small patterns below.
 */
const exact: Record<string, string> = {
  "近期": "Recent",
  "未命名会话": "Untitled",
  "进程已回收以释放内存，点击打开会自动恢复": "Process released to free memory; opening restores it",
  "已回收": "reclaimed",
  "设置": "Settings",
  "模型与提供商": "Models & providers",
  "会话存储位置": "Session storage location",
  "待办数据位置": "Todo data location",
  "更改…": "Change…",
  "恢复默认": "Reset",
  "所有 pi 会话记录（.jsonl）的存放目录。更改后下次启动自动迁移，终端 pi 也会跟随新位置；旧文件在迁移完成前仍可正常读取。":
    "Where all pi session records (.jsonl) live. Changes migrate automatically on next launch; terminal pi follows the new location too, and old files stay readable until the move completes.",
  "待办任务（todos.json）、附件与智能体收件箱的存放目录。更改后下次启动自动迁移；旧位置的附件仍可正常打开和删除。":
    "Where todo tasks (todos.json), attachments and the agent inbox live. Changes migrate automatically on next launch; attachments from old locations keep working.",
  "⚠ 位置已更改，文件将在下次启动时迁移。重启前应用仍读取旧位置。":
    "⚠ Location changed — files move on next launch. Until then the app still reads the old location.",
  "更新 Pi": "Update Pi",
  "新建任务": "New task",
  "定时任务": "Automations",
  "扩展功能": "Extensions",
  "应用商店": "App Store",
  // Sidebar conditional labels (language === "zh" ? zh : en). Every pair MUST
  // have an entry here: before config loads the fallback renders English and
  // the DOM bridge records it as the node's original; without a reverse entry
  // the label stays stuck in English once the real (zh) config arrives.
  "调整导航栏宽度": "Resize sidebar",
  // 对话内 HTML 面板（docs/MESSAGE-WIDGET-PLAN.md §4.9）。组件已按 language 分支取词，
  // 这里补一份是为了 DOM 语言桥在切换语言时能反查（与其它组件同惯例）。
  "交互面板": "Interactive panel",
  "展开面板": "Expand panel",
  "收起面板": "Collapse panel",
  "查看代码": "View code",
  "复制代码": "Copy code",
  "正在创建面板…": "Creating panel…",
  "正在生成面板…": "Building panel…",
  "面板渲染失败": "Panel failed to render",
  "技术细节": "Technical detail",
  "面板初始化超时": "Widget initialization timed out",
  "手机远程控制（云中继）": "Phone remote control (cloud relay)",
  "打开手机远程控制配置": "Open phone remote control settings",
  "拖动调整导航栏宽度；双击恢复默认": "Drag to resize; double-click to reset",
  "知芽：智能体的大脑与灵魂": "Zhiya: the agent's brain & soul",
  "知芽 Zhiya": "Zhiya",
  "知芽": "Zhiya",
  "打开文件夹": "Open folder",
  "已置顶项目": "Pinned project",
  "取消置顶项目": "Unpin project",
  "已置顶会话": "Pinned session",
  "在资源管理器中打开": "Open in File Explorer",
  "更新项目路径…": "Update project path…",
  "项目文件夹被移动后，把会话与配置指向新位置": "Re-point sessions and settings after the project folder moved",
  "把当前会话完整复制成一个新会话": "Duplicate the whole session into a new one",
  "克隆会话": "Clone session",
  "交接到新会话": "Hand off to new session",
  "删除？": "Delete?",
  "消息接入": "Messaging",
  "会话": "Sessions",
  "归档": "Archive",
  "文件": "Files",
  "项目": "Projects",
  "暂无会话": "No sessions yet",
  "尚无项目，点击 + 打开一个文件夹。": "No projects yet. Click + to open a folder.",
  "今日用量": "Today",
  "总用量": "Total",
  "刷新": "Refresh",
  "打开项目文件夹": "Open project folder",
  "尚未打开任何项目。": "No projects have been opened.",
  "正在启动 pi 进程…": "Starting pi process…",
  "新会话": "New session",
  "置顶会话": "Pin session",
  "取消置顶会话": "Unpin session",
  "上移": "Move up",
  "下移": "Move down",
  "图片消息": "Image message",
  "搜索项目": "Search projects",
  "没有匹配的项目": "No matching projects",
  "新建项目": "New project",
  "只能在发送第一条消息前更换项目文件夹。": "The project folder can only be changed before the first message is sent.",
  "归档项目": "Archive project",
  "归档项目失败：": "Failed to archive project: ",
  "新位置与当前项目路径相同": "New location is the same as the current project path",
  "所选位置不存在或不是文件夹": "Selected location does not exist or is not a folder",
  "恢复项目": "Restore project",
  "会话已归档，可在设置的“已归档会话”中恢复。": "Session archived. Restore it from Archived sessions in Settings.",
  "会话已恢复到导航栏。": "Session restored to the sidebar.",
  "已归档项目": "Archived projects",
  "已归档会话": "Archived sessions",
  "暂无归档项目。": "No archived projects.",
  "暂无归档会话。": "No archived sessions.",
  "归档只会从导航栏、搜索和新建会话的项目列表中隐藏文件夹，不会删除文件夹或其中的会话。": "Archiving only hides the folder from the sidebar, search, and new-session project list. It does not delete the folder or its sessions.",
  "归档只会隐藏会话，不会删除会话文件；恢复后会话会重新出现在所属项目下。": "Archiving only hides the session; it does not delete the session file. Restored sessions reappear under their project.",
  "恢复会话": "Restore session",
  "Commands, extensions & skills": "Commands, extensions & skills",
  "项目已归档，可在设置的“归档项目”中恢复。": "Project archived. Restore it from Archived projects in Settings.",
  "项目已恢复到导航栏。": "Project restored to the sidebar.",
  "复制": "Copy",
  "用户": "User",
  "复制这条用户消息": "Copy this user message",
  "默认思考深度": "Default effort",
  "默认提供商": "Default provider",
  "默认模型": "Default model",
  "隐藏思考块": "Hide thinking block",
  "（未设）": "(Not set)",
  "保存思考默认值": "Save thinking defaults",
  "保存模型配置": "Save model config",
  "重新加载": "Reload",
  "关闭": "Close",
  "添加提供商": "Add provider",
  "创建": "Create",
  "取消": "Cancel",
  "模型": "Models",
  "添加模型": "Add model",
  "暂无模型，点击“添加模型”。": "No models yet. Click “Add model”.",
  "思考": "Reasoning",
  "图像": "Images",
  "高级": "Advanced",
  // todo panel (待办任务)
  "待办任务": "Todos",
  "全部项目": "All projects",
  "目标项目": "Target project",
  "添加待办，回车创建（支持：明天 / 周五 / 9月30日 / 14:30）": "Add a todo and press Enter (supports: tomorrow / Friday / Sep 30 / 14:30)",
  // Message right-click menu (引用到输入框 / 添加为待办) — conditional labels.
  "引用到输入框": "Quote to composer",
  "添加为待办": "Add as todo",
  "移除引用": "Remove quote",
  "全部": "All",
  "今天": "Today",
  "明天": "Tomorrow",
  "本周": "This week",
  "稍后": "Later",
  "无日期": "No date",
  "已完成": "Done",
  "暂无待办": "No todos yet",
  "备注（可选）": "Note (optional)",
  "截止日期": "Due date",
  "时间（可选，精确到分钟）": "Time (optional, to the minute)",
  "清除日期": "Clear date",
  "添加本地文件": "Add local file",
  "添加本地文件：点击 ＋ 或拖拽": "Add local files: click + or drag & drop",
  "拖拽文件到此处，或点击 ＋ 添加": "Drag files here, or click + to add",
  "放大": "Zoom in",
  "缩小": "Zoom out",
  "关闭预览": "Close preview",
  "移除附件": "Remove attachment",
  "最多 10 个附件": "Up to 10 attachments",
  "当前版本不支持附件，请重启应用": "This version does not support attachments; restart the app",
  "保存": "Save",
  "标记为未完成": "Mark as not done",
  "标记为已完成": "Mark as done",
  "由智能体添加": "Added by agent",
  "清空已完成": "Clear completed",
  "请先打开一个项目再添加待办": "Open a project first to add todos",
  "删除": "Delete",
  "删除模型": "Delete model",
  "删除提供商": "Delete provider",
  "显示": "Show",
  "隐藏": "Hide",
  "请求头": "Request headers",
  "请求头名称": "Header name",
  "添加请求头": "Add header",
  "API 类型": "API type",
  "配置文件": "Configuration files",
  "打开配置目录": "Open config folder",
  "语言": "Language",
  "英文": "English",
  "中文": "Chinese",
  "拒绝": "Deny",
  "允许": "Allow",
  "需要确认": "Confirmation required",
  "选择一个选项": "Choose an option",
  "图片预览": "Image preview",
  "终端 pi 的 Windows 桌面端：完整继承模型、运行框架与扩展功能。左侧选择项目与会话，右侧预览文件。": "A Windows desktop client for terminal Pi, with its models, harness, and extension system. Choose projects and sessions on the left and preview files on the right.",
  "搜索会话与文件": "Search sessions and files",
  "折叠导航栏": "Collapse sidebar",
  "先在“会话”页打开一个项目。": "Open a project from the Sessions tab first.",
  "加载中…": "Loading…",
  "连接中": "Connecting",
  "重命名": "Rename",
  "当前会话上下文用量": "Current session context usage",
  "上下文窗口": "Context window",
  "暂无上下文数据": "No context data",
  "切换工作文件夹": "Change working folder",
  "切换预览": "Toggle preview",
  "刷新预览": "Refresh preview",
  "在独立窗口打开": "Open in separate window",
  "关闭其他": "Close Others",
  "全部关闭": "Close All",
  "文件产物": "File outputs",
  "原内容": "Original content",
  "新内容": "New content",
  "写入内容": "Written content",
  "写入": "Write",
  "无法创建 HTML 预览地址。": "Could not create the HTML preview URL.",
  "思考中": "Thinking",
  "待处理 follow-up": "Pending follow-up",
  "· 当前任务完成后自动发送": "· Sends when the current task finishes",
  "重新编辑": "Edit again",
  "完全权限": "Full access",
  "敏感命令执行前需确认（默认）": "Confirm sensitive commands before execution (default)",
  "pi 默认，不拦截任何操作": "Pi default; no operations are intercepted",
  "命令": "Commands",
  "无可用命令": "No commands available",
  "没有匹配的命令": "No matching commands",
  "搜索命令、扩展功能或技能": "Search commands, extensions, or skills",
  "模型与思考等级": "Model and effort",
  "无可用模型（检查 auth）": "No models available (check auth)",
  "思考等级": "Effort",
  "JSON 语法错误，保存前请修正": "Invalid JSON. Fix it before saving.",
  "显示名称": "Display name",
  "支持扩展思考": "Supports extended reasoning",
  "（继承 / 未设）": "(Inherit / not set)",
  "提供商级 compat（高级 JSON）": "Provider compat (advanced JSON)",
  "编辑会写入 ~/.pi/agent，与终端 pi 共享。": "Changes are written to ~/.pi/agent and shared with terminal Pi.",
  "已保存 ✓": "Saved ✓",
  "Pi 运行时": "Pi runtime",
  "node 版本": "Node version",
  "pi 版本": "Pi version",
  "配置目录": "Config directory",
  "在资源管理器显示": "Show in File Explorer",
  "在资源管理器中显示": "Show in File Explorer",
  "更新 Pi 核心": "Update Pi core",
  "当前版本": "Current version",
  "最新版本": "Latest version",
  "可更新": "Update available",
  "检查并更新中…": "Checking and updating…",
  "检查并更新 Pi": "Check and update Pi",
  "立即重启 MPI": "Restart MPI now",
  "未检测到 pi：": "Pi was not detected: ",
  "请填写任务名称": "Enter a task name",
  "请选择工作文件夹": "Choose a working folder",
  "请填写要执行的 prompt": "Enter a prompt to run",
  "请填写要执行的提示词": "Enter a prompt to run",
  "定时执行可使用 skill 的自定义 prompt（仅在 MPI 运行时调度）": "Schedule custom prompts that can use skills (runs while MPI is open)",
  "共": "Total",
  "个任务": "tasks",
  "尚无定时任务。点“新建任务”创建一个。": "No scheduled tasks yet. Select New task to create one.",
  "未命名任务": "Untitled task",
  "上次失败": "Last run failed",
  "已错过": "Missed",
  "错过计划时刻": "Missed scheduled slot",
  "运行中": "Running",
  "上次运行": "Last run",
  "上次 ": "Last ",
  "正在运行，完成后可再次触发": "Running; available again when it finishes",
  "运行历史": "Run history",
  "还没有运行记录。": "No runs yet.",
  "打开会话": "Open session",
  "无会话": "No session",
  "全部标为已读": "Mark all reviewed",
  "成功": "OK",
  "失败": "Failed",
  "已中止": "Aborted",
  "未完成": "Incomplete",
  "手动": "Manual",
  "补跑": "Catch-up",
  "按时": "Scheduled",
  "超时": "Timeout",
  "分钟未完成则停止（上限 180）": "minutes, then stop (max 180)",
  "无人值守任务卡住时会占着一个 pi 进程；超时后按中止（aborted）记录。":
    "A stuck unattended run would hold a Pi process; on timeout it is recorded as aborted.",
  "失败重试": "Retry on failure",
  "不重试": "No retry",
  "再试 1 次": "1 more try",
  "再试 2 次": "2 more tries",
  "间隔": "backoff",
  "分钟": "min",
  "只重试网络 / 进程退出这类抖动失败；模型不存在、需要人工交互、超时都不重试。":
    "Only transient failures (network, process exit) are retried; missing models, approval prompts and timeouts are not.",
  "工作树隔离": "Worktree isolation",
  "直接在工作目录跑": "Run in place",
  "独立工作树": "Separate worktree",
  "隔离工作树": "Worktree",
  "待确认": "Draft",
  "产物校验": "Verify outputs",
  "可写路径": "Writable paths",
  "未配置：任务只能写工作目录内（项目内写入在沙盒下已经放行）。要写项目外的文件才需要在这里列出。":
    "Not configured: the task can write inside its working folder (in-project writes already pass under sandbox). List paths here only when it must write outside.",
  "移除这条路径": "Remove path",
  "＋ 添加路径": "+ Add path",
  "支持 glob：reports/** 跨层、reports/*.md 单层。相对路径以任务工作目录为基准，也可填绝对路径。":
    "Glob supported: reports/** matches across folders, reports/*.md one level. Relative paths resolve against the task folder; absolute paths also work.",
  "⚠ 白名单是无人值守下的持久授权：列在这里的路径，任务每次运行都能写。敏感路径（.git、.env、密钥、系统目录）与磁盘/仓库级危险命令不在此列豁免，永远需要人工授权。越界只会拦那一次操作，任务本身继续执行。":
    "⚠ An allowlist is a standing grant for unattended runs: listed paths are writable on every run. Sensitive paths (.git, .env, keys, system folders) and disk/repo-level dangerous commands are never exempted and always need approval. An out-of-scope operation is blocked for that call only; the run itself continues.",
  "前置门控": "Precondition",
  "启用门控": "Enable gate",
  "关闭门控": "Disable gate",
  "已跳过": "Skipped",
  "条件命令": "Condition",
  "退出 0 才执行，例如 scripts/should-run.sh": "Runs only when this exits 0, e.g. scripts/should-run.sh",
  "参数（空格分隔）": "Arguments (space-separated)",
  "跳过日期": "Skip dates",
  "不按日期跳过": "Do not skip by date",
  "手动填写日期": "Enter dates",
  "读取日期文件": "Read dates from a file",
  "日期（每行一个）": "Dates (one per line)",
  "文件路径": "File path",
  "相对任务工作目录，每行一个 YYYY-MM-DD": "Relative to the task folder; one YYYY-MM-DD per line",
  "条件不满足或日期命中时记为「跳过」：不算失败、不弹通知、不进待查看。条件命令无法执行也算跳过——无人值守不硬闯。":
    "When the condition fails or the date matches, the run is recorded as skipped: not a failure, no notification, no unreviewed badge. A condition that cannot run also skips — unattended runs do not force their way through.",
  "未配置：只要模型正常说完就算成功。「脚本退出码 0 但什么都没写」也会被记成完成——无人值守时建议至少加一条。":
    "Not configured: a run succeeds as long as the model finishes normally — a script that exits 0 without writing anything still counts. Add at least one rule for unattended runs.",
  "移除这条规则": "Remove rule",
  "＋ 添加校验规则…": "+ Add a rule…",
  "全部规则都要通过才算成功；任一条不过即记失败并写明原因。路径相对任务的工作目录（开了工作树隔离时是工作树）。":
    "All rules must pass; any failure marks the run failed with the reason. Paths are relative to the task working folder (the worktree when isolation is on).",
  "退出码": "Exit code",
  "文件存在": "File exists",
  "文件本次有更新": "File updated this run",
  "文件包含内容": "File contains",
  "文件大小下限": "Min file size",
  "命令成功": "Command succeeds",
  "每": "Every",
  "分钟（最小 15）": "minutes (min 15)",
  "执行时刻": "Run at",
  "跑完自动停用": "auto-disables after it runs",
  "按间隔": "Interval",
  "只跑一次": "Once",
  "智能体起草，尚未启用": "Drafted by the agent, not enabled yet",
  "并发上限导致的等待": "Waited for a concurrency slot",
  " 排队": " queued",
  "开启后任务在 git 工作树副本里跑，项目工作区不动；跑完保留分支与目录，由你决定查看 diff、合并还是丢弃。仅 git 仓库生效，非 git 目录会直接报错。":
    "When enabled the run happens in a git worktree copy; your project workspace is untouched. The branch and directory are kept so you can review the diff, merge, or discard. Git repositories only — a non-git folder fails instead of silently running in place.",
  "立即运行": "Run now",
  "编辑": "Edit",
  "例如：每日晨报": "For example: Daily briefing",
  "选择任务运行的项目目录": "Choose the project folder for this task",
  "选择": "Select",
  "要执行的指令，可调用技能，例如：\n/standup 生成今日 standup 报告并写入 docs/": "Instructions to run. Skills are supported, for example:\n/standup Create today's standup report in docs/",
  "触发时在该文件夹新建一个 pi 会话执行，完成后保存为可查看的会话。": "Each run starts a new Pi session in this folder and is saved as a viewable session.",
  "留空则使用 pi 的默认模型。所选模型后来被删除时，任务会运行失败并提示（不会静默换模型）。":
    "Leave empty to use pi's default model. If the chosen model is removed later, runs fail with a clear error (no silent fallback).",
  "定时任务无法等待授权。沙盒会阻止需要确认的操作；完全权限仅用于你明确信任的任务。":
    "Automations cannot wait for approval. Sandbox blocks operations that require confirmation; use Full access only for explicitly trusted tasks.",
  // Automation panel: these labels now render through `language === "zh" ? … : …`
  // pairs. Every pair needs an entry here as well — the DOM language bridge stores
  // whatever text it first sees as the node's original, so a missing entry during a
  // language switch leaves the label stuck in the other language.
  "删除定时任务": "Delete automation",
  "任务名称": "Task name",
  "工作文件夹": "Working folder",
  "提示词": "Prompt",
  "模型（可选）": "Model (optional)",
  "跟随默认模型": "Follow default model",
  "选择模型…": "Choose a model…",
  "运行权限": "Run permission",
  "沙盒": "Sandbox",
  "重复": "Repeat",
  "按小时": "Hourly",
  "每天": "Daily",
  "每周": "Weekly",
  "每小时第": "At minute",
  "分钟执行": "of every hour",
  "时刻": "Time",
  "保存任务": "Save task",
  "pi 进程连接中；历史已可浏览，发送消息会自动等待连接完成": "Connecting to Pi. History is available; sending will wait for the connection.",
  "从此 Agent 回复分支": "Branch from this Agent reply",
  "从这条 Agent 回复开始创建新分支": "Create a new branch from this Agent reply",
  "连接并保存会话后可 Fork": "Fork is available after the session connects and saves",
  "复制截至这条 Agent 回复的分支": "Clone the branch through this Agent reply",
  "连接并保存会话后可 Clone": "Clone is available after the session connects and saves",
  "思考过程 ·": "Reasoning ·",
  "字": "chars",
  "立即 steering（尽快插入上下文执行）": "Steer now (insert into context as soon as possible)",
  "输入插话… Enter 存为待处理 follow-up（完成后发送），Alt+Enter 立即 steering（中断当前）": "Type a message… Enter queues a follow-up; Alt+Enter steers immediately",
  "随心输入 · 粘贴/拖拽图片 · + 添加文件": "Type a message · Paste or drop images · + Add files",
  "随心输入  ·  粘贴/拖拽图片  ·  + 添加文件": "Type a message · Paste or drop images · + Add files",
  "权限级别：sandbox 自动放行可判断为低风险的明确操作，删除项目、敏感路径、外部脚本及无法确认的操作需用户确认；完全权限为 pi 默认无限制模式": "Permission level: sandbox auto-allows verifiable low-risk explicit operations and asks before project deletion, sensitive paths, external scripts, or uncertain actions; full access uses Pi's unrestricted mode",
  "存为待处理 follow-up（Enter）；Alt+Enter 立即 steering": "Queue as follow-up (Enter); Alt+Enter steers immediately",
  "本地": "Local",
  "管理 pi 的 extension 包与 skill": "Manage Pi extension packages and skills",
  "开关写入 ~/.pi/agent/settings.json，与终端 pi 共享；更改在下次启动 pi 会话时生效。": "Changes are written to ~/.pi/agent/settings.json and shared with terminal Pi. They apply to the next Pi session.",
  "开关写入 ~/.pi/agent/settings.json，与终端 pi 共享；自动扫描 ~/.pi/agent/skills、~/.pi/agent/skill 和当前项目的 .pi skill 目录。": "Changes are written to ~/.pi/agent/settings.json and shared with terminal Pi. Pi scans ~/.pi/agent/skills, ~/.pi/agent/skill, and the current project's .pi skill folders.",
  "清除搜索": "Clear search",
  "刷新扩展功能和技能": "Refresh extensions and skills",
  "命令已复制": "Command copied",
  "Markdown 已复制": "Markdown copied",
  "复制失败": "Copy failed",
  "更新全部": "Update all",
  "检查并更新所有扩展（pi update --extensions）": "Check and update all extensions (pi update --extensions)",
  "安装来源，如 npm:@foo/bar 或 git:github.com/user/repo 或本地路径": "Package source, such as npm:@foo/bar, git:github.com/user/repo, or a local path",
  "安装": "Install",
  "尚未安装任何 extension 包。": "No extension packages are installed.",
  "已停用": "Disabled",
  "检查并更新此扩展": "Check and update this extension",
  "移除": "Remove",
  "未在 ~/.pi/agent/skills 等目录发现独立 skill。": "No standalone skills were found in ~/.pi/agent/skills or other skill folders.",
  "停用 skill 会将其入口文件重命名为 *.disabled（可逆）。": "Disabling a skill renames its entry file to *.disabled and can be reversed.",
  "从左侧文件树点一个文件以预览。": "Select a file in the left file tree to preview it.",
  "支持：文本 / 代码 / Markdown / HTML / 图片 / Word(.docx) / Excel(.xlsx, .csv)": "Supports text, code, Markdown, HTML, images, Word (.docx), and Excel (.xlsx, .csv).",
  "文件过大，已截断。": "The file is too large and has been truncated.",
  "文件过大，无法预览。": "The file is too large to preview.",
  "文件不存在": "File not found",
  "该格式暂不支持预览": "Preview is not available for this format",
  "搜索会话": "Search sessions",
  "搜索所有会话中的关键词…": "Search across all sessions…",
  "清空": "Clear",
  "输入关键词，在全部项目的会话中搜索。": "Enter keywords to search sessions across all projects.",
  "匹配会话标题与用户 / 助手消息内容。": "Matches session titles and user or assistant messages.",
  "搜索本会话消息（Ctrl+F）": "Search messages in this session (Ctrl+F)",
  "搜索本会话…": "Search this session…",
  "无匹配": "No matches",
  "上一个匹配（Shift+Enter）": "Previous match (Shift+Enter)",
  "下一个匹配（Enter）": "Next match (Enter)",
  "关闭搜索（Esc）": "Close search (Esc)",
  "未找到包含": "No sessions found containing",
  "的会话。": ".",
  "处匹配": "matches",
  "条": "messages",
  "打开": "Open",
  "个会话": "sessions",
  "header 名": "Header name",
  "值（支持 $ENV / !cmd）": "Value (supports $ENV / !cmd)",
  "模型 id（必填）": "Model ID (required)",
  "上下文 128000": "Context 128000",
  "上下文长度 (tokens)": "Context length (tokens)",
  "最大输出 16384": "Max output 16384",
  "最大输出 tokens": "Maximum output tokens",
  "兼容性覆盖，如 thinkingFormat / supportsDeveloperRole 等": "Compatibility overrides such as thinkingFormat or supportsDeveloperRole",
  "pi 思考等级 → 提供方取值；null 表示隐藏该等级": "Pi effort level → provider value; null hides the level",
  "JSON 对象：键为思考等级，值为提供方取值或 null": "JSON object mapping effort levels to provider values or null",
  "自定义 API 接入地址，如 https://api.example.com/v1": "Custom API endpoint, such as https://api.example.com/v1",
  "支持明文、环境变量 $MY_KEY、或 shell 命令 !cmd": "Supports plain text, environment variables such as $MY_KEY, or shell commands with !cmd",
  "sk-... 或 $ENV_VAR 或 !command": "sk-..., $ENV_VAR, or !command",
  "自定义请求头，值同样支持 $ENV / !cmd": "Custom request headers; values also support $ENV / !cmd",
  "重新读取 models.json": "Reload models.json",
  "自定义提供商与模型，参考 models.md。常用字段图形化；compat 在“高级”里用 JSON 编辑，thinkingLevelMap 按档位配置。": "Configure custom providers and models using models.md. Common fields have controls; edit compat as JSON under Advanced and configure thinkingLevelMap by level.",
  "提供商标识符，如 my-proxy": "Provider ID, such as my-proxy",
  "尚无提供商。点“添加提供商”接入自定义 API（OpenAI / Anthropic / Gemini 兼容端点、Ollama、代理等）。": "No providers yet. Select Add provider to connect a custom API, compatible endpoint, Ollama, or proxy.",
  "新建会话的初始思考等级；模型需 reasoning=true 才生效": "Initial effort for new sessions; the model must have reasoning=true",
  "新建会话的初始提供商；写入 settings.json（~/.pi/agent），与终端 pi 共享。": "Initial provider for new sessions; written to settings.json (~/.pi/agent) and shared with terminal pi.",
  "这些是全局默认值，写入 settings.json。单个模型的思考能力由该模型的“思考”开关与 compat 决定。": "These global defaults are written to settings.json. Each model's reasoning support is controlled by its Reasoning setting and compat fields.",
  "打开 settings.json": "Open settings.json",
  "打开 models.json": "Open models.json",
  "编辑会写入": "Changes are written to",
  "，与终端 pi 共享。": " and shared with terminal Pi.",
  "这些文件由桌面端与终端 pi 共享。在此面板保存会原子写回并保留你手写的高级字段；也可用上方按钮直接在外部编辑。": "These files are shared by MPI and terminal Pi. Saving here writes atomically and preserves advanced fields; the buttons above open them for external editing.",
  "新建会话": "New session",
  "打开文件夹…": "Open folder…",
  "剪切": "Cut",
  "粘贴": "Paste",
  "进入设置…": "Open Settings…",
  "视图": "View",
  "展开导航栏": "Expand sidebar",
  "切换预览面板": "Toggle preview panel",
  "帮助": "Help",
  "关于 MPI": "About MPI",
  "MPI · 终端 pi 的 Windows 桌面端": "MPI · Windows desktop client for terminal Pi",
  "条 ·": "messages ·",
  "Extension 包（": "Extension packages (",
  "请等待当前回复结束后再 Fork。": "Wait for the current reply to finish before forking.",
  "已从所选 Agent 回复创建 Fork。": "Created a fork from the selected Agent reply.",
  "请等待当前回复结束后再 Clone。": "Wait for the current reply to finish before cloning.",
  "已 Clone 截至所选 Agent 回复的分支。": "Cloned the branch through the selected Agent reply.",
  "模型配置已保存，新模型现在可在对话框中选择。": "Model configuration saved. The new model is now available in the chat.",
  "切换失败": "Change failed",
  "该扩展已是最新版本。": "This extension is already up to date.",
  "所有扩展已是最新版本。": "All extensions are already up to date.",
  "扩展已更新到最新版本。": "The extension was updated to the latest version.",
  "所有扩展已更新到最新版本。": "All extensions were updated to the latest version.",
  "扩展已更新。": "Extension updated.",
  "更新命令已执行，但进程退出异常。请检查扩展版本。": "The update command ran, but the process exited unexpectedly. Check the extension version.",
  "未知错误": "Unknown error",
  "删除失败": "Deletion failed",
  "会话已永久删除，无法恢复。": "Session permanently deleted and cannot be recovered.",
  "会话已移入回收站，可在设置「数据管理」中恢复或永久删除。": "Session moved to trash. Restore or permanently delete it from Settings → Data management.",
  "已从回收站永久删除，无法恢复。": "Permanently deleted from trash and cannot be recovered.",
  "当前 dev 实例启动早于回收站功能，请完整重启 MPI 后再试。": "This dev instance predates the trash feature; fully restart MPI to use it.",
  "任务已开始执行…": "Task started…",
  "已切换到 sandbox（低风险明确操作自动执行，危险、敏感、外部脚本及无法确认的操作需确认）。": "Switched to sandbox. Low-risk explicit operations run automatically; destructive, sensitive, external-code, and uncertain actions require confirmation.",
  "已切换到完全权限。": "Switched to full access.",
  "Pi 已是最新版本。": "Pi is already up to date.",
  "Pi 已更新到最新版本。": "Pi was updated to the latest version.",
  "Pi 更新命令已执行，但进程退出时出现已知 Windows 兼容问题。请重启 MPI 以使用新版本。": "The Pi update ran, but the process hit a known Windows exit issue. Restart MPI to use the new version.",
  "Pi 更新状态不确定（进程退出异常）。请重启 MPI 后检查版本。": "Pi update status is uncertain because the process exited unexpectedly. Restart MPI and check the version.",
  "请输入提供商标识符（如 my-proxy）": "Enter a provider ID, such as my-proxy",
  "标识符已存在": "That ID already exists",
  "请先修正标红的高级 JSON 字段": "Fix the highlighted advanced JSON fields first",
  "模型配置已保存到 models.json。新模型在新建会话时生效；已有会话需重新开始。": "Model configuration was saved to models.json. New models apply to new sessions; restart existing ones to pick them up.",
  "思考默认值已保存到 settings.json。": "Thinking defaults were saved to settings.json.",
  "有未保存的更改，确定放弃并关闭？": "Discard unsaved changes and close?",
  "将丢弃未保存的模型编辑并重新读取 models.json，继续？": "Discard unsaved model changes and reload models.json?",
  "Pi 核心由 MPI 统一管理（内置副本不可被": "MPI manages the Pi core. The bundled copy cannot be updated in place by",
  "原地更新）。点击下方按钮后，MPI 会自行下载并安装新版本到应用数据目录，更新完成后新开的会话使用新版本。扩展请在「扩展功能」面板更新。": ". Use the button below to download and install a new version into app data. New sessions use it after the update. Update extensions in the Extensions panel.",
  "运行": "Run",
  "更新 pi CLI 本体（不含扩展，扩展请在「扩展功能」面板更新）。会先检查是否为最新版本，结果以提示呈现。更新完成后新开的会话使用新版本。": "to update the Pi CLI itself. Extensions are updated separately in the Extensions panel. Pi checks the current version first, and new sessions use the updated version.",
  "正在检查最新版本…": "Checking for updates…",
  "正在下载 Pi 核心…": "Downloading Pi core…",
  "更新全部扩展包": "Update all extension packages",
  "更新 Pi CLI（系统安装）": "Updating Pi CLI (system install)",
  "已取消": "Cancelled",
  "正在解压安装包…": "Extracting package…",
  "正在精简运行时文件…": "Pruning runtime files…",
  "正在激活新版本…": "Activating the new version…",
  "正在检查 GitHub 发布页最新版本…": "Checking the latest GitHub Release…",
  "当前环境不能自动安装应用更新": "This environment cannot install app updates automatically",
  "请先下载应用更新": "Download the app update first",
  "更新服务没有返回版本信息": "The update service did not return version information",
  "更新服务没有返回 Windows 安装包": "The update service did not return a Windows installer",
  // 会话列表 / 批量操作 / 右键菜单（2026-10-28）
  "全选": "Select all",
  "退出批量操作": "Exit batch mode",
  "批量操作": "Batch",
  "进入多选模式，批量归档或删除会话": "Multi-select to archive or delete in bulk",
  "克隆": "Clone",
  "导出": "Export",
  "置顶": "Pin",
  "取消置顶": "Unpin",
  "置顶：": "Pin: ",
  "取消置顶：": "Unpin: ",
  "归档：": "Archive: ",
  "在文件夹中打开": "Reveal in folder",
  "还没有会话，点左上角 + 新建。": "No sessions yet — hit + to start one.",
  " · 已回收": " · reclaimed",
};

const prefixes: Array<[string, string]> = [
  // todo panel (longer prefix first so it wins over the bare form)
  ["由智能体添加 · ", "Added by agent · "],
  ["已添加待办：", "Added todo: "],
  ["加载待办任务失败：", "Failed to load todos: "],
  ["添加待办失败：", "Failed to add todo: "],
  ["保存待办失败：", "Failed to save todo: "],
  ["更新待办失败：", "Failed to update todo: "],
  ["删除待办失败：", "Failed to delete todo: "],
  ["已跳过重复附件：", "Skipped duplicate attachment: "],
  ["附件添加失败：", "Failed to add attachment: "],
  ["移除附件失败：", "Failed to remove attachment: "],
  ["打开附件失败：", "Failed to open attachment: "],
  ["清空已完成失败：", "Failed to clear completed todos: "],
  ["未检测到 pi：", "Pi was not detected: "],
  ["归档项目失败：", "Failed to archive project: "],
  ["恢复项目失败：", "Failed to restore project: "],
  ["恢复会话失败：", "Failed to restore session: "],
  ["归档失败：", "Failed to archive: "],
  ["归档：", "Archive: "],
  ["在文件管理器中打开：", "Open in File Explorer: "],
  ["在资源管理器中显示失败：", "Could not show file in explorer: "],
  ["连接 pi 进程失败：", "Failed to connect to Pi: "],
  ["加载扩展功能失败：", "Failed to load extensions: "],
  ["安装失败：", "Installation failed: "],
  ["移除失败：", "Removal failed: "],
  ["加载任务失败：", "Failed to load tasks: "],
  ["保存任务失败：", "Failed to save task: "],
  ["执行失败：", "Execution failed: "],
  ["切换权限失败：", "Failed to change permissions: "],
  ["切换文件夹失败：", "Failed to change folder: "],
  ["Pi 更新失败：", "Pi update failed: "],
  ["更新扩展失败：", "Failed to update extension: "],
  ["更新全部扩展失败：", "Failed to update all extensions: "],
  ["读取配置失败：", "Failed to read configuration: "],
  ["保存失败：", "Save failed: "],
  ["打开失败：", "Open failed: "],
  ["检查失败：", "Check failed: "],
  ["定时任务完成：", "Automation task completed: "],
  ["定时任务失败：", "Automation task failed: "],
  ["MPI 更新失败：", "MPI update failed: "],
  ["启动安装程序失败：", "Failed to start the installer: "],
  ["删除会话失败：", "Failed to delete session: "],
  ["读取回收站失败：", "Failed to read trash: "],
  ["从回收站恢复会话失败：", "Failed to restore session from trash: "],
  ["从回收站删除失败：", "Failed to delete from trash: "],
  ["清空回收站失败：", "Failed to empty trash: "],
  ["保存回收站设置失败：", "Failed to save trash setting: "],
  ["Pi 运行时包安装失败：", "Pi runtime package installation failed: "],
];

/**
 * A small reverse catalog is intentional here. Most renderer copy is authored
 * in Chinese and translated by `exact`, but a few desktop controls originated
 * in English. Keeping their reverse labels here prevents those controls from
 * leaking into the Chinese UI without translating arbitrary transcript or
 * extension content.
 */
const englishExact: Record<string, string> = {
  ...Object.fromEntries(Object.entries(exact).map(([source, target]) => [target, source])),
  "Settings": "设置",
  "Minimize": "最小化",
  "Maximize": "最大化",
  "Close": "关闭",
  "Dismiss": "关闭提示",
  "Toggle preview": "切换预览",
  "Copy": "复制",
  "Copied": "已复制",
  "Good": "有帮助",
  "Bad": "没帮助",
  "Fork": "分支",
  "Forking…": "创建分支中…",
  "Clone": "克隆",
  "Cloning…": "克隆中…",
  "Tool activity": "工具活动",
  "call": "调用",
  "calls": "次调用",
  "Waiting for tool data": "等待工具数据",
  "Waiting for execution data": "等待执行数据",
  "Output will appear here while the tool runs": "工具运行时会显示输出",
  "Queued — execution has not started": "排队中，尚未开始执行",
  "No output returned": "未返回输出",
  "Arguments": "参数",
  "Arguments unavailable": "参数不可用",
  "Output": "输出",
  "Read": "读取",
  "attachment": "附件",
  "MPI Agent": "MPI 智能体",
  "Commands, extensions & skills": "命令、扩展功能和技能",
  "image": "图像",
  "Add files": "添加文件",
  "Slash commands / skills": "斜杠命令 / 技能",
  "Stop": "停止",
  "Send": "发送",
  "No project": "暂无项目",
  "Prompt": "提示词",
  "Sandbox": "沙盒",
  "Skills Hub": "技能中心",
  "Help": "帮助",
  "Open folder": "打开文件夹",
  "New thread": "新会话",
  "New Thread": "新会话",
  "New conversation": "新建会话",
  "New Conversation": "新会话",
  "New Session": "新会话",
  "English": "英文",
  "Pi extension": "Pi 扩展",
  "No": "否",
  "Yes": "是",
  "Cancel": "取消",
  "OK": "确定",
  "Save": "保存",
  "connection failed": "连接失败",
  "ready": "就绪",
  "connecting…": "连接中…",
  "Pi ready": "Pi 已就绪",
  "Pi unavailable": "Pi 不可用",
  "Close remote settings": "关闭远程设置",
  "Open project folder": "打开项目文件夹",
  "Attach files": "添加文件",
  "Model started responding successfully.": "模型已成功响应。",
  "File not found": "文件不存在",
  "This is a folder": "这是一个文件夹",
  "Binary file": "二进制文件",
  "No preview available for this file type": "暂不支持预览此文件类型",
  "This file is actually in the legacy Office format (.doc/.ppt, OLE2). Please re-save it as .docx/.pptx and try again.":
    "该文件实际是旧版 Office 格式（.doc/.ppt），请另存为 .docx/.pptx 后再试。",
  "Legacy Word/PowerPoint format (.doc/.ppt) is not supported for preview. Please re-save as .docx/.pptx.":
    "暂不支持旧版 Word/PowerPoint 格式（.doc/.ppt）预览，请另存为 .docx/.pptx。",
  "Excel preview could not be parsed on the MPI host": "MPI 无法解析此 Excel 预览",
  "docx parse failed": "DOCX 解析失败",
  "xlsx parse failed": "XLSX 解析失败",
  "pptx parse failed": "PPTX 解析失败",
  "stat failed": "读取文件状态失败",
  "Model request failed.": "模型请求失败。",
  "The model process exited without producing a response.": "模型进程退出时没有返回响应。",
  "The model did not start responding within 120 seconds.": "模型在 120 秒内没有开始响应。",
  "Select all": "全选",
  "Exit batch mode": "退出批量操作",
  "Batch": "批量操作",
  "Multi-select to archive or delete in bulk": "进入多选模式，批量归档或删除会话",
  "Export": "导出",
  "Pin": "置顶",
  "Unpin": "取消置顶",
  "Pin: ": "置顶：",
  "Unpin: ": "取消置顶：",
  "Archive: ": "归档：",
  "Reveal in folder": "在文件夹中打开",
  "No sessions yet — hit + to start one.": "还没有会话，点左上角 + 新建。",
  " · reclaimed": " · 已回收",
};

const englishPrefixes: Array<[string, string]> = [
  ...prefixes.map(([source, target]) => [target, source] as [string, string]),
  ["Failed to load settings: ", "加载设置失败："],
  ["Failed to load projects: ", "加载项目失败："],
  ["Open folder failed: ", "打开文件夹失败："],
  ["Open session failed: ", "打开会话失败："],
  ["Pin project failed", "置顶项目失败"],
  ["Unpin project failed", "取消置顶项目失败"],
  ["Pin session failed", "置顶会话失败"],
  ["Unpin session failed", "取消置顶会话失败"],
  ["prompt failed", "提示失败"],
  ["abort failed", "中止失败"],
  ["set model failed", "设置模型失败"],
  ["set thinking failed", "设置思考等级失败"],
  ["new session failed", "新建会话失败"],
  ["fork failed", "创建分支失败"],
  ["clone failed", "克隆失败"],
  ["rename failed", "重命名失败"],
  ["load tree failed", "加载文件树失败"],
  ["read failed", "读取失败"],
  ["Could not locate Pi runtime", "未找到 Pi 运行时"],
  ["Timed out while locating the Pi runtime", "查找 Pi 运行时超时"],
  ["Pi runtime package could not be installed: ", "Pi 运行时包安装失败："],
  ["No managed Node runtime is available to install the Pi update", "没有可用于安装 Pi 更新的托管 Node 运行时"],
  ["Model test process exited with code ", "模型测试进程以代码 "],
];

function translateToEnglish(value: string): string {
  const trimmed = value.trim();
  if (exact[trimmed]) return value.replace(trimmed, exact[trimmed]);
  let translated = value;
  for (const [source, target] of prefixes) {
    if (trimmed.startsWith(source)) {
      translated = value.replace(source, target);
      break;
    }
  }
  return translated
    .replace(/共\s*(\d+)\s*个任务/g, "$1 tasks")
    .replace(/(\d+)\s*个任务/g, "$1 tasks")
    .replace(/(\d+)\s*处匹配/g, "$1 matches")
    .replace(/^回收站已清空，(\d+) 个会话被永久删除。$/, "Trash emptied; $1 sessions were permanently deleted.")
    .replace(/(\d+)\s*个会话/g, "$1 sessions")
    .replace(/(\d+)\s*条\s*·/g, "$1 messages ·")
    .replace(/(\d+)\s*条/g, "$1 messages")
    .replace(/(\d+)\s*个附件/g, "$1 attachments")
    .replace(/(\d+)\s*模型/g, "$1 models")
    .replace(/^每小时 第\s*(\d+)\s*分钟$/, "Hourly at minute $1")
    .replace(/^每天\s+/, "Daily at ")
    .replace(/^每周\s+/, "Weekly on ")
    .replace(/^更新到\s+v(.+)$/, "Update to v$1")
    .replace(/^发现新版本\s+v(.+)（当前\s+v(.+)）$/, "Found v$1 (current v$2)")
    .replace(/^正在安装依赖（(.+?)）…$/, "Installing dependencies ($1)…")
    .replace(/^已更新到\s+v(.+)$/, "Updated to v$1")
    .replace(/^Pi 核心已更新到\s+v(.+)，新开的会话将使用新版本。$/, "Pi core updated to v$1. New sessions will use it.")
    .replace(/^正在下载 MPI v(.+)…$/, "Downloading MPI v$1…")
    .replace(/^安装扩展包 (.+)$/, "Installing extension package $1")
    .replace(/^更新扩展包 (.+)$/, "Updating extension package $1")
    .replace(/^移除扩展包 (.+)$/, "Removing extension package $1")
    .replace(/^MPI v(.+) 已下载，可以安装并重启$/, "MPI v$1 downloaded and ready to install")
    .replace(/^MPI 已经是最新版本（v(.+)）$/, "MPI is already up to date (v$1)")
    .replace(/^正在安装 MPI v(.+)，应用将自动重启$/, "Installing MPI v$1; the app will restart")
    .replace(/^Pi 运行时 v(.+) 已就绪$/, "Pi runtime v$1 is ready")
    .replace(/^正在准备内置 Pi 运行时 v(.+)$/, "Preparing embedded Pi runtime v$1")
    .replace(/^正在解压内置 Pi 运行时$/, "Extracting embedded Pi runtime")
    .replace(/^正在激活 Pi 运行时 v(.+)$/, "Activating Pi runtime v$1")
    .replace(/^Pi 运行时 v(.+) 已作为独立包安装到应用数据目录：(.+)$/, "Pi runtime v$1 installed as a standalone package at $2")
    .replace(/合计\s*\$/g, "Total $");
}

function translateToChinese(value: string): string {
  const trimmed = value.trim();
  if (englishExact[trimmed]) return value.replace(trimmed, englishExact[trimmed]);
  for (const [source, target] of englishPrefixes) {
    if (trimmed.startsWith(source)) {
      return value.replace(source, target);
    }
  }
  return value
    .replace(/^(\d+) tasks$/, "$1 个任务")
    .replace(/^(\d+) matches$/, "$1 处匹配")
    .replace(/^(\d+) threads$/, "$1 个会话")
    .replace(/^(\d+) messages$/, "$1 条消息")
    .replace(/^Trash emptied; (\d+) sessions were permanently deleted\.$/, "回收站已清空，$1 个会话被永久删除。")
    .replace(/^(\d+) sessions$/, "$1 个会话")
    .replace(/^(\d+) attachments$/, "$1 个附件")
    .replace(/^(\d+) models$/, "$1 个模型")
    .replace(/^Hourly at minute\s+(\d+)$/, "每小时 第 $1 分钟")
    .replace(/^Daily at\s+/, "每天 ")
    .replace(/^Weekly on\s+/, "每周 ")
    .replace(/^Update to\s+v(.+)$/, "更新到 v$1")
    .replace(/^Installing extension package (.+)$/, "安装扩展包 $1")
    .replace(/^Updating extension package (.+)$/, "更新扩展包 $1")
    .replace(/^Removing extension package (.+)$/, "移除扩展包 $1")
    .replace(/^Pi runtime v(.+) is ready$/, "Pi 运行时 v$1 已就绪")
    .replace(/^Preparing embedded Pi runtime v(.+)$/, "正在准备内置 Pi 运行时 v$1")
    .replace(/^Extracting embedded Pi runtime$/, "正在解压内置 Pi 运行时")
    .replace(/^Activating Pi runtime v(.+)$/, "正在激活 Pi 运行时 v$1")
    .replace(/^Pi runtime v(.+) installed as a standalone package at (.+)$/, "Pi 运行时 v$1 已作为独立包安装到应用数据目录：$2")
    .replace(/^Total\s+\$/g, "合计 $");
}

/** Translate application-owned UI copy. User, Agent, tool, and extension content is excluded by the DOM bridge. */
export function translateUiText(value: string, language: Language): string {
  return language === "en" ? translateToEnglish(value) : translateToChinese(value);
}

const originals = new WeakMap<Node, string>();
const attrOriginals = new WeakMap<Element, Map<string, string>>();
const PROTECTED_TEXT_SELECTOR = ".md,.toast,.msg-user-text,.thinking-body,.tool-output,.tool-name,.tool-summary,.modal-title,.modal-msg,.extui-card-message,.extui-card-title,.extui-card-options,.pname,.tt-text,.chat-head-title,.chat-head-folder-path,.project-menu-option,.thread-preview,.project-context-name,.archived-project-name,.archived-thread-name,.archived-thread-path,.msg-artifact-name,.msg-artifact-path,.ft-name,.plugins-row-name,.plugins-row-sub,.auto-prompt,.skills-hub-card-name,.skills-hub-card-source,.skills-hub-description,.skills-hub-install-command,.skills-hub-file,.skills-hub-markdown,.preview-title,.set-prov-id,.search-item-title,.search-item-snippet,.search-item-proj,.todo-title,.todo-note,.todo-proj-name,.todo-opt,.todo-att-name,.msg-user-quote-text,.attach-chip .nm";

function isProtectedText(element: Element | null): boolean {
  return !!element?.closest(PROTECTED_TEXT_SELECTOR);
}

function localizeNode(root: ParentNode, language: Language): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || isProtectedText(parent)) continue;
    if (!originals.has(node)) originals.set(node, node.nodeValue || "");
    const original = originals.get(node) || "";
    const next = translateUiText(original, language);
    if (node.nodeValue !== next) node.nodeValue = next;
  }
  const elements = root instanceof Element ? [root, ...root.querySelectorAll("*")] : [...root.querySelectorAll("*")];
  for (const el of elements) {
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const current = el.getAttribute(attr);
      if (current == null) continue;
      if (isProtectedText(el) || (attr === "title" && el.matches(".thread,.project-head"))) continue;
      let map = attrOriginals.get(el);
      if (!map) {
        map = new Map();
        attrOriginals.set(el, map);
      }
      if (!map.has(attr)) map.set(attr, current);
      const original = map.get(attr)!;
      const next = translateUiText(original, language);
      if (current !== next) el.setAttribute(attr, next);
    }
  }
}

export function installLanguageBridge(language: Language): () => void {
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  localizeNode(document.body, language);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof Element && record.attributeName) {
        const el = record.target;
        const attr = record.attributeName;
        const current = el.getAttribute(attr);
        const map = attrOriginals.get(el);
        const oldOriginal = map?.get(attr);
        const expected = oldOriginal == null ? null : translateUiText(oldOriginal, language);
        // React may update a title/aria-label/placeholder on an existing node.
        // Adopt that new source value, but ignore the attribute write made by
        // this bridge itself.
        if (current != null && expected !== null && current !== expected) map!.set(attr, current);
        localizeNode(el, language);
        continue;
      }
      if (record.type === "characterData" && record.target.parentNode) {
        const oldOriginal = originals.get(record.target);
        const current = record.target.nodeValue || "";
        const expected = oldOriginal == null ? null : translateUiText(oldOriginal, language);
        // A React update changed a previously localized text node. Adopt the
        // new source value before translating it, while ignoring our own write.
        if (expected !== null && current !== expected) originals.set(record.target, current);
        localizeNode(record.target.parentNode, language);
      }
      for (const added of record.addedNodes) {
        if (added.nodeType === Node.ELEMENT_NODE) localizeNode(added as Element, language);
      }
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["title", "aria-label", "placeholder"],
  });
  return () => observer.disconnect();
}
