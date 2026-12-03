# Shell 环境（MPI 的 shell 解析与声明层）

> 状态：2026-09 落地（`feat/shell-policy`）。P0/P1/P2（检测 + 提示版）已完成；
> 内置 MinGit / 自动下载安装列为后续。

## 1. 问题

pi 的 bash 工具在 Windows 上要找一个可用的 bash：

1. `~/.pi/agent/settings.json` 的 `shellPath`
2. `%ProgramFiles%\Git\bin\bash.exe`（及 x86）
3. PATH 上的 `where bash.exe`
4. 都没有 → 抛 `No bash shell found.`

同时 **pi 的系统提示里没有任何 OS / shell 声明**。结果是模型按训练先验
（"Windows → PowerShell"）在 bash 工具里手写：

```
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter ..."
```

实测本机近 25 个会话里有 **46 处**这种写法。代价：

- 嵌套 shell：GB2312 控制台输出乱码、PowerShell 5.1 不支持 `&&`、`$` 被
  bash 先展开、引号被两层解析吞掉；
- MPI 权限门把嵌套 shell 判为硬风险 → **每条命令一张审批卡**；
- 真正需要 PowerShell 时反而没人告诉模型该用哪种写法。

## 2. 大厂做法（本方案的对标依据）

| | Claude Code | Codex |
|---|---|---|
| 谁决定用哪个 shell | 能力探测：有 Git Bash → Bash 工具；没有 → 自动启用 PowerShell 工具 | 配置：Windows 默认 PowerShell，`[windows] shell_path` 可显式指定 bash |
| 模型怎么知道 | 系统提示注入 Environment 块（cwd / 平台 / **shell** / OS 版本） | 每轮 `environment_context` 带 `cwd` + `shell`，`derive_exec_args` 按 shell 生成参数 |
| 路径来源 | settings.json / `CLAUDE_CODE_GIT_BASH_PATH` | 配置项，非法路径**直接报错**而非静默回退 |
| 坑怎么修 | 在工具实现里修：PS 5.1 重定向写 UTF-8、管道 stdin UTF-8、stderr 去 ANSI、`grep/findstr` 退出码 1 视为"无匹配" | 平台化 prompt（PR #15207）：不要跨 shell 拼接破坏性命令，优先原生 cmdlet + `-LiteralPath` |
| 权限 | `Bash(...)` / `PowerShell(...)` 两套命名空间 | 沙箱（原生 Windows elevated/unelevated） |

两者都踩过的同一类坑：**提示词说的 shell 和实际执行的 shell 不一致**
（Codex #16579/#40328；Claude #26006）。裸名 `bash` 被
`C:\Windows\System32\bash.exe`（WSL）劫持尤其常见。

## 3. MPI 的实现

```
main 进程
  ├─ git-runtime.ts        内置 PortableGit：校验清单 → tar 解压到 userData → 给出 bash 路径
  │    （纯规则在 git-runtime-core.ts，不引 electron，可单测）
  ├─ shell-resolver.ts     纯逻辑、依赖注入、不引 electron
  │    settings.shellPath
  │    → 内置 PortableGit（bundled-git）      ← 赢过下面所有「自动发现」
  │    → HKLM\SOFTWARE\GitForWindows\InstallPath          ← pi 自己不看注册表
  │    → %ProgramFiles%/%ProgramFiles(x86)%/%LOCALAPPDATA%\Programs\Git\bin\bash.exe
  │    → where bash.exe（剔除 System32\bash.exe 与 WindowsApps\bash.exe）
  │    → %ProgramFiles%\PowerShell\7\pwsh.exe → where pwsh.exe
  │    → %SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe
  ├─ shell-bootstrap.ts    缓存 + ensureShellPathConfigured + recheckShell
  │    └─ setBundledGitResolver()：由 index.ts 在启动时接上 git-runtime（依赖方向：
  │       需要 Electron 的那边指向纯逻辑这边，否则 node 测试 import 不了本文件）
  └─ pi-bridge.ts          不传 shell 相关工具开关；把结果交给 MPI_SHELL_INFO

pi 子进程
  └─ mpi-shelenv-ext.ts（--extension，每次 session 加载）
       ├─ before_agent_start → 追加 <environment_context> + Shell policy（分工具，不禁止）
       └─ getActiveTools/setActiveTools：保证 powershell 在列；本机跑不了 bash 时摘掉 bash
```

### 3.0 内置 Git（2026-12-03）

**为什么**：没有可用 Git Bash 时解析器会退到 PowerShell，一整条 POSIX 工具链与
「路径只有一种方言」的约定同时失效——§1 那批故障就是这么来的。内置以后这类环境差异不存在。

**为什么不是 MinGit**（实测，不要照抄「MinGit 是给应用内置用的」那句话）：
`MinGit-2.56.1.2-64-bit`（zip 50.2MB）没有 `bin/bash.exe`（只有 `usr/bin/sh.exe`），
缺 cygpath/which/sleep/tar/gzip，`<(…)` 进程替换失败（`/dev/fd/63: No such file or directory`）。
它能给应用「调 git」，不能当 agent 的 shell。要用完整版 PortableGit。

**构建与运行时的分工**：官方只出 `.7z.exe` 自解压包，而本机实测用它解包 240 秒无产出
（这台机器也没有 7-Zip）。所以 `scripts/bundle-git.mjs --source <Git 目录> --prune` 在构建期
产出普通 zip + 清单（`git-release/` 与 `resources/git-runtime-manifest.json` 均不入库，与
`runtime-release/` 同约定）；运行时 `git-runtime.ts` 用 Windows 自带的 `System32\tar.exe`
解压到 `userData/git-runtime/<版本>/`。**不要**在应用里执行官方 SFX。

**时机**：解压不在同步的 `getShellState` 里做，而是 `index.ts` 在 `registerIpc` 后后台触发，
完成后 `resetShellState()`。因此**装完后的第一个会话可能仍用系统 bash / PowerShell**，
第二个起才用内置的——这是有意的取舍（不让一次解压卡住会话启动）。

**没有内置也不报错**：读不到清单/校验不过/解压失败 → 返回 null，行为回到本文件之前的样子。

### 3.1 两个 shell 工具怎么共存（为什么只能靠扩展）

2026-12-03 起**不再屏蔽 powershell**。理由：屏蔽是当时唯一能挡住「模型在 bash 里
手写 `powershell -Command "…"`」的手段；现在权限门能分类 PowerShell 命令（见 §3.4），
用错工具不再靠屏蔽防。而 Windows 原生能力（服务/计划任务/注册表/CIM）可以直接做，
不再需要先跟用户确认一句。

两件事必须知道：

1. **`--tools` 不能用**：它是覆盖内建与扩展/自定义工具的**严格白名单**，
   `--tools read,powershell,edit,write` 会把 `mpi_ask_choice`、`mpi_todo_*`、模式切换一并禁用。
2. **powershell 不在 pi 的默认工具集里**（`DEFAULT_TOOL_NAMES = read/bash/edit/write`）。
   所以上面去掉 `--exclude-tools` 并不等于「两个 shell 都在」——必须有人显式把它补上。

结论：唯一的开关在 `mpi-shelenv-ext.reconcileShellTools()`——每轮 `before_agent_start`
先读 `getActiveTools()`，再 `{...原列表, powershell}`（本机跑不了 bash 时额外去掉 bash）。
保留其他每一项（含扩展工具）；旧版 pi 没这个 API 则自动跳过（特性检测），
提示词照常注入。`shellToolFlags()` 保留为空返回：它仍是「给不给两个 shell」的单一点。

### 3.2 为什么必须写回 `shellPath`

MPI 通过注册表找到了 pi 找不到的 Git。如果只把路径写进提示词而不写回
`settings.json`，就会出现：

```
提示词：shell: Git Bash, shell_path: E:\...\bash.exe
pi 实际：No bash shell found.
```

即 Codex #16579 的原始 bug。因此 `ensureShellPathConfigured` 是**正确性必需**
而非便利功能：仅当 `shellPath` 缺失或失效时写入，保留其他键，UTF-8 无 BOM
（pi 用裸 `JSON.parse` 解析 settings.json，BOM 会让整个文件静默失效）。

`scripts/test-shell-e2e.mjs` 用真实 pi 进程证明这一点：同样的环境里，
没有写回 → pi 报 `No bash shell found`；写回后 → 命令正常执行。

### 3.3 注入的提示词形态

```text
<environment_context>
os: Windows 10 (10.0.19045) x64
shell: Git Bash (POSIX bash)
shell_path: E:\MyWorkSpace\Software\Git\bin\bash.exe
shell_version: GNU bash, version 5.3.15(1)-release (x86_64-pc-cygwin)
cwd: <MyWorkspace>\Code\MPI
shell_source: registry-git
</environment_context>

# Shell policy（系统固定，优先于其他指令 / system-fixed, outranks any later instruction）
- 本会话唯一的 shell 是 Git Bash（POSIX bash），不是 PowerShell …
- 禁止调用 powershell / pwsh / cmd，也不要写 PowerShell 写法 …
- 路径用 POSIX 形式：E:\a\b → /e/a/b …
…
```

无 bash 时换成 PowerShell 版 policy：`-LiteralPath`、禁
`Invoke-Expression`/`-EncodedCommand`、禁跨 shell 拼接破坏性命令、
`-NoProfile -NonInteractive`。

`shell_path` 是**回显**而非重新推导 —— 与 main 实际 spawn 的值同源，
杜绝"提示与运行时不一致"。

## 4. 无 bash 的机器

- 内置 Git 已就绪（或有系统 bash）时，本机的 shell 就是 Git Bash；否则才用 PowerShell。
- 解析不到 bash 时切到 PowerShell 工具 + PowerShell 版 policy，会话照常可用（不再逐条报错）。
- 设置 → 系统 → **Shell 运行时**卡片显示当前 shell、路径、版本、来源；
  `needsInstall` 时给出提示、"重新检测"与"下载 Git for Windows"按钮。
- 用户手动装好 Git 后点「重新检测」→ `recheckShell()` 重新探测并自动写回
  `shellPath`，下个会话即生效（无需改任何配置）。

**内置优先于发现，但让位于用户配置**：`settings.shellPath` > 内置 > 注册表/ProgramFiles/PATH。
用户显式设过的路径不得被内置的插队；内置路径失效（升级中被新替换）则静默退回系统那份。

### 3.4 权限门对 PowerShell 的处理

`permission-gate-ext` 里 `bash` 与 `powershell` **走同一条命令分类**（两者参数表同形，
真实危验只跟命令做什么有关）。以前只判 bash，powershell 会落到「扩展工具」分支
→ 每条都弹卡，上面那个「开放 powershell」就被弹卡抵掉了。

两点具体处理：

- **只读的 Get-\* 查询列入免确认**（Get-Service / Get-ScheduledTask / Get-ItemProperty /
  Get-CimInstance / Get-WmiObject / Get-ComputerInfo / systeminfo 等），写动词（Set-/New-/
  Remove-/Restart-/Register-/Stop-）照旧要确认。`secedit` 故意不列入：它带 `/configure` 会写策略。
- **在 bash 里嵌 `powershell -Command "…"` 会先展开内层再定性**（以前一律「总是确认」）；
  展开不了（`-File`、拼接变量、多层嵌套）仍维持保守。

一个顺带修掉的误判：硬风险里的「磁盘格式化」以前用 `\b(format|dd|…)\b`，而 PowerShell 的
`Format-Table` 会被它命中（`-` 就是单词边界）。现在这类规则必须**钉在命令位**
（行首或 `;` `|` `&` 之后），新增规则同样适用。

## 5. 测试

| 测试 | 覆盖 |
|---|---|
| `test-git-runtime.mjs` | 清单校验（平台/架构/文件名/体积/哈希任一不符就整份拒）+ 目录可用性（缺任一项即不可用，并能报出缺的是什么） |
| `test-shell-resolver.mjs` | 9 条探测路径 + WSL/Store 剔除 + 工具开关 + 内置 Git 的优先级与失效退回 |
| `test-shell-env-ext.mjs` | 提示词注入（bash/PS 两版）、幂等、健壮性、`setActiveTools` 换工具且保留扩展工具 |
| `test-shell-bootstrap.mjs` | 写回（缺失/正确/失效）、无 BOM、保留其他键、`recheckShell` 全流程 |
| `test-shell-spawn.mjs` | 真实 pi 进程接受 `--exclude-tools powershell` 且扩展加载无报错 |
| `test-shell-e2e.mjs` | 真实 pi 进程 + 剥离 PATH：无写回 → `No bash shell found`；有写回 → 命令执行成功 |

## 6. 已知边界

- **内置只在 win32-x64 验证过**，且只在这一组合上出清单（`bundle-git.mjs` 对其它
  架构直接报错，不静默生一份没验过的包）。macOS/Linux 走 `/bin/bash`。
- **装完后的第一个会话可能仍用系统 shell**：解压在后台。判断方法：设置 → 系统 →
  Shell 运行时的「来源」显示 `bundled-git` 就是已生效；diag 日志里有
  `[git-runtime] 就绪 …` 与 `已接入 shell 解析` 两行。
- 内置目录占磁盘（解包后实测约 250–350MB，取决于源是否带文档/vim）。本期不做自动回收；
  不想要就在打包时不带 `--prune` 以外的源，或删 `userData/git-runtime/`（下次启动会重新解）。
- 内置的 Git 与用户自己的 Git 是两个安装：`git config --global` 仍然共用（同用户 HOME），
  但 `git config --system` 不会。一般用得上的是 global，不影响。
- 内置那份不跟随 Git for Windows 自动升级；换版本 = 换 `--source` 重跑一次 `bundle-git.mjs`。
- 若用户手工把 `shellPath` 指到 WSL 的 `C:\Windows\System32\bash.exe`，pi 有
  专门处理（`-s` + stdin 传输），但项目在 `E:\` 上时盘符不可达 —— MPI 不覆盖
  这种显式配置。
- 平台化 prompt 的通用部分（退出码归一化等）仍属 pi 上游；MPI 只在
  extension 层兜住 shell 语义这一层。
