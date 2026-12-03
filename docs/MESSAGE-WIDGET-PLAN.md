# 对话内 HTML 面板（Widget）实施方案

<!-- created=2026-12-01 · updated=2026-12-01 · 依据=WorkBuddy 5.12.2 app.asar 解包阅读 + 本仓实测 · 覆盖版本=MPI 0.17.1 · 状态=现行（P0 / P1 / P2 已实施并验收） -->

> 面向：维护这套功能的人或 agent。本文定 P0（围栏 + 沙箱 + 高度协议），P1 / P2 只列范围。
> P0 / P1 / P2 已于 2026-12-01 实施并人工验收通过，实现与本文的差异见文末「实施记录」。
> 对照对象是 WorkBuddy 对话里的「可操作 HTML 卡片」，机制细节见 §8。

---

## 结论

**选 B（已实测确认）：自定义协议 `mpiwidget:` 返固定骨架 + postMessage 推送模型产出的 HTML。**

三个前置疑问于 2026-12-01 在 Electron 33.4.11 上实测完成（`scripts/test-widget-sandbox.cjs`，15 条断言全过）：

| 实测结论 | 数值 | 对方案的影响 |
|---|---|---|
| **自定义协议的文档不继承宿主 CSP** | 面板内 `new Function` 正常返回 `2` | 方案 B 成立；主窗口不必加 `unsafe-eval` |
| **`srcdoc` / `blob:` 继承宿主 CSP** | 同一份代码在两种形态下都被拒（`EvalError`） | 方案 A 彻底失效；除非给整个 renderer 加 `unsafe-eval` |
| **自带 `<meta CSP>` 在三种形态下都生效** | 探针图片被 `img-src` 拦下并触发违规事件 | §4.3 的骨架 CSP 是真防护，不是摆设 |
| **无 `allow-same-origin` 下双向 postMessage 可用** | 三个形态均 `ok` | G4 隔离目标与消息协议不冲突 |

理由三条：主窗口 CSP 不含 `unsafe-eval`，而 `srcdoc` / `blob:` 会继承宿主策略（方案 A 失效，已实测）；iframe 要 `allow-scripts` 但**不能**给 `allow-same-origin`（方案 C 的 `pi-preview:` 语义相反）；骨架固定不变，流式过程中才不必重载 iframe。

---

## 1. 目标与非目标

### 1.1 目标

| 编号 | 目标 | 可判定标准 |
|---|---|---|
| G1 | ```` ```widget ```` / ```` ```show-widget ```` 围栏在消息气泡内渲染为可交互面板 | 粘贴样例后出现输入框与按钮，点击改变页面状态 |
| G2 | 面板高度随内容自适应，无内层滚动条 | 内容增高时外层消息区滚动，面板内部不出现纵向滚动条 |
| G3 | 流式过程中不重建 iframe、不闪白、不丢状态 | 流式增长期间面板内已填的输入值保持不变 |
| G4 | 面板与宿主不同源 | `sandbox` 不含 `allow-same-origin`；面板内 `parent.document` 抛错 |

### 1.2 非目标

| 编号 | 不做 | 归属 |
|---|---|---|
| N1 | 导出 PNG、另存 HTML（需 `foreignObject` + canvas 合成） | P2 |
| N2 | 宿主设计 token 注入（主题跟随）；P0 只预留 `widget:theme` 分支 | P1 |
| N3 | `window.sendPrompt` 回填输入框、本地图片转 dataURL | P1 / P2 |
| N4 | 手机端 PWA（走 `mobile/pwa/src/lib/markdown-lite.ts`，另立方案） | 独立 |
| N5 | 复用 `src/renderer/src/components/Preview.tsx`（面盘文件 + 已给 `allow-same-origin`，定位冲突） | 不复用 |

---

## 2. 约束

| 编号 | 约束 | 出处 | 影响 |
|---|---|---|---|
| C1 | 主窗口 `frame-src 'self' pi-preview: mpipdf: data: blob:` | `src/renderer/index.html` 第 6 行 | 新 scheme 必须加白，否则 iframe 被拦 |
| C2 | 主窗口 `script-src` 无 `unsafe-eval` | 同上 | 面板内不得依赖 `eval` / `new Function` / 动态 `import()`，除非 P-1 结论允许 |
| C3 | 主题变量只在 `src/renderer/src/styles.css` 的 `:root` 与 `:root[data-theme="dark"]` 定义 | `styles.css` | P1 注入时从 `getComputedStyle(documentElement)` 采集 |
| C4 | 主题切换入口是 `document.documentElement.dataset.theme` | `src/renderer/src/App.tsx:63` | P1 监听该属性变化 |
| C5 | 自定义协议需 `registerSchemesAsPrivileged` + ready 后 `protocol.handle` | `src/main/html-preview-protocol.ts` 第 291、358 行 | 照抄该文件的双段式注册 |
| C6 | 所有 `postMessage` 接收端校验 `event.source === frame.contentWindow` | `src/renderer/src/components/Preview.tsx:828` | 防宿主其它窗口伪造 |
| C7 | `.md` 已在 i18n 的 `PROTECTED_TEXT_SELECTOR` 内 | `src/renderer/src/lib/i18n.ts:774` | 面板内容不受语言桥影响 |

---

## 3. 候选对比

| 维度 | A：`srcdoc` 内联 | **B：`mpiwidget:` + postMessage（选）** | C：复用 `Preview.tsx` + 落临时文件 |
|---|---|---|---|
| 主窗口 CSP 依赖 | 需加 `unsafe-eval`（**实测：`srcdoc` 严格继承宿主 `script-src`**） | **只需加白 `frame-src`**（实测无继承） | 只需现有 `pi-preview:` |
| 面板内脚本能力 | 受主窗口 `script-src` 限制（实测被拒） | **骨架自带 CSP + CDN 白名单（实测生效）** | 受协议返回内容控制 |
| 流式不重建 iframe | 可行 | **可行** | 不可行：内容变化即重写文件 + 重载 |
| 与宿主隔离 | 好（opaque origin） | **好（opaque origin）** | 差（`allow-same-origin`） |
| 单面板开销 | 0 | **1 个 Map 条目 + token** | 1 个磁盘文件 + 清理逻辑 |
| 落盘副作用 | 无 | **无** | 有：回放历史累积临时文件 |

不选 A 的实测依据：同一份带 `<meta CSP script-src 'unsafe-eval'>` 的文档，在 `srcdoc` 与 `blob:` 两种形态下 `new Function` 都被拒（`EvalError: Refused to evaluate a string as JavaScript`），而在 `mpiwidgetdemo:` 协议下正常返回。自带 CSP 无法放宽继承来的 `script-src`。
不选 C 的理由：见 N5 与「隔离」行。

---

## 4. 关键设计

### 4.1 围栏语法与解析

| 围栏标记 | 内容格式 | 行为 |
|---|---|---|
| ```` ```widget ```` | 裸 HTML | 直接渲染 |
| ```` ```show-widget ```` / ```` ```show_widget ```` | JSON `{title, widget_code, loading_messages[]}` | 取 `widget_code`；`title` 作面板标题 |

解析放在 `src/renderer/src/lib/widget-fence.ts`（纯函数，可被 node 直接 import 做断言）：

| 函数 | 职责 |
|---|---|
| `hasWidgetFence(text)` | 快速判定，无围栏文本不进拆分逻辑 |
| `splitWidgetSegments(text)` | 已定稿消息 → `[{type:"text"|"widget", …}]` |
| `extractStreamingWidget(text)` | 流式中 → 已完成段 + 当前未闭合段 |
| `trimUnclosedScriptBlock(html)` | 未闭合时截到最后一个 `<script` 之前 |

流式容错：`widget_code` 未闭合时，用 `"widget_code"` 定位后取到下一个未转义引号；取不到就取到文本末尾并把 `\n` / `\t` / `\"` 反转义。

### 4.2 文件清单

| 文件 | 动作 | 估行数 |
|---|---|---|
| `src/renderer/src/lib/widget-fence.ts` | **已实现**：围栏解析纯函数 | 210 |
| `src/renderer/src/components/WidgetPanel.tsx` | **已实现**：iframe 宿主 + 消息桥 + 高度状态 + 预览栏出口 | 390 |
| `src/main/widget-protocol.ts` | **已实现**：scheme 注册 + 骨架文档 + token 生命周期 | 400 |
| `src/main/widget-snapshot.ts` | **已实现**（实施期新增）：预览栏落盘 + 总量淘汰 | 100 |
| `scripts/test-widget-sandbox.cjs` | **已完成**：沙箱 CSP / postMessage 验收（15 条断言） | 175 |
| `scripts/test-widget-fence.mjs` | **已实现**：围栏解析断言（12 条） | 160 |
| `scripts/test-widget-panel.cjs` | **已实现**（实施期新增）：协议 + 骨架端到端验收（6 条） | 330 |
| `src/renderer/src/lib/markdown.tsx` | 改：`MD_COMPONENTS.code` 加 `language-widget` 分支 | +12 |
| `src/renderer/index.html` | 改：`frame-src` 加 `mpiwidget:` | 1 行 |
| `src/main/index.ts` | 改：ready 后注册协议 | +2 |
| `src/main/ipc.ts` | 改：新增 `widget:create-url` channel | +12 |
| `src/renderer/src/styles.css` | 改：`.widget-panel*` 亮暗两套 | +50 |
| `src/renderer/src/lib/i18n.ts` | 改：`widget.*` 文案对 | +10 |
| `docs/UI-SPEC.md` | 改：§2 新增 WidgetPanel 状态矩阵 | +30 |

### 4.3 沙箱骨架与 CSP

骨架是主进程返回的固定字符串（与 `HTML_ANNOTATION_BRIDGE` 同风格：模板字符串内联脚本）。

```html
<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';
  script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net https://unpkg.com https://esm.sh;
  style-src 'unsafe-inline'; img-src data: blob:; font-src https://cdn.jsdelivr.net https://unpkg.com;
  connect-src https://cdn.jsdelivr.net https://unpkg.com https://esm.sh;
  base-uri 'none'; form-action 'none'; frame-src 'none'">
<style>*,*::before,*::after{box-sizing:border-box}html,body{margin:0;height:auto;overflow:visible}</style>
</head><body><div id="root"></div><script>/* 骨架脚本 */</script></body></html>
```

| 关键点 | 取值 | 说明 |
|---|---|---|
| `script-src` | `'unsafe-inline' 'unsafe-eval' blob:` + 3 个 CDN | 内联脚本 + 图表库的 `new Function`；`.js` 走 blob；CDN 见 §9.8 |
| 外网资源 | `script-src`/`style-src`/`font-src` 放行 3 个 CDN；`connect-src` 仍 `none` | 能加载库，但不能发请求（§9.8） |
| `form-action` / `base-uri` | `'none'` | 禁表单外发与 `<base>` 劫持 |
| `frame-src` | `'none'` | 面板内不能再嵌 iframe（P0 不支持「网页预览」类需求） |

iframe 标签（`src/renderer/src/components/WidgetPanel.tsx`）：

```tsx
<iframe ref={frameRef} src={url} title="widget"
  sandbox="allow-scripts allow-forms allow-modals allow-downloads"
  referrerPolicy="no-referrer"
  style={{ width: "100%", height, border: 0, display: "block" }} />
```

**故意不给** `allow-same-origin`、`allow-popups`、`allow-pointer-lock`。

### 4.4 消息协议

| 方向 | type | payload | 触发 |
|---|---|---|---|
| 宿主 → 面板 | `widget:host-ready` | — | `onLoad` 起每 250ms 一次，收到 `ready` 停止；60s 上限（防丢首包） |
| 宿主 → 面板 | `widget:update` | `{html}` | 流式帧；**不**执行 `<script>` |
| 宿主 → 面板 | `widget:finalize` | `{html}` | 定稿帧；清空重建 + 按序执行 `<script>` |
| 面板 → 宿主 | `widget:ready` | — | 骨架装载完成 |
| 面板 → 宿主 | `widget:resize` | `{height}` | `ResizeObserver` + `rAF` 节流 |
| 面板 → 宿主 | `widget:error` | `{phase, message, detail}` | 渲染或脚本异常 |

接收端统一校验 `event.source`（C6）。定稿帧先释放旧图表实例（模型常用 ECharts：先清 canvas 再重跑脚本，否则同一容器二次 `init` 会爆栈）。

### 4.5 高度协议

| 规则 | 取值 | 理由 |
|---|---|---|
| 夹取区间 | `[20, 2000]` px | 低于 20 说明未渲染；高于 2000 由外层滚动 |
| 缩小 | 立即接受 | 内容变少必须马上收 |
| 抖动抑制 | 单次增长 ≤2px 且距上次接受 <300ms，连续 6 次则丢弃 | 拦 CSS 动画（骨架脉冲）导致的无限增高 |
| 初值 | 320px | 未收到 `resize` 前的占位高度 |
| 节流 | `ResizeObserver` 回调里合并到一次 `requestAnimationFrame` | 避免同帧多次 `postMessage` |

容器结构：`.widget-panel`（边框圆角）→ `.widget-panel-head`（标题 + 查看代码 / 复制代码 / 收起）→ `.widget-panel-body`（iframe）→ `.widget-panel-error`（三要素条）。

### 4.6 主进程协议与生命周期

```ts
const SCHEME = "mpiwidget";
const MAX_SESSIONS = 32;
const sessions = new Map<string, { createdAt: number }>();   // token → 会话

export function registerWidgetScheme(): void { /* registerSchemesAsPrivileged */ }
export function createWidgetUrl(): string {
  prune();                                    // 超过上限淘汰最旧
  const token = randomUUID();
  sessions.set(token, { createdAt: Date.now() });
  return `${SCHEME}://${token}/sandbox.html`;
}
export function registerWidgetProtocol(): void {
  protocol.handle(SCHEME, (req) => {
    const token = new URL(req.url).hostname;
    if (!sessions.has(token)) return new Response("expired", { status: 404 });
    if (new URL(req.url).pathname !== "/sandbox.html") return new Response("not found", { status: 404 });
    return new Response(SANDBOX_DOC, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  });
}
```

| 规则 | 说明 |
|---|---|
| 不复用 `pi-preview:` | 后者按路径映射磁盘文件，其越界检查对无文件场景无意义 |
| 只认 `/sandbox.html` | 其余路径 404，避免变成通用资源服务 |
| token 不立即删 | 历史消息回放需重新挂载；靠 `MAX_SESSIONS` 淘汰。淘汰后表现为「面板已过期 + 重新加载」 |
| URL 失效恢复 | 挂载时无可用 token → 调 `window.pi.app.createWidgetUrl()` 现取 |

### 4.7 状态与失败路径

| 状态 | 触发 | UI |
|---|---|---|
| loading | 未 `ready`，或流式且无内容 | 骨架条 + 「正在生成面板…」 |
| streaming | 收到 `widget:update` | 正常渲染 + 顶部细进度条；不显示错误 |
| ready | `finalize` 后首次 `resize` | 无额外 UI |
| error | `widget:error`，或 60s 无 `ready` | 阶段（`render`/`script`/`bootstrap`）+ 消息 + 「复制详情」+ 「重新加载」 |
| code | 点「查看代码」 | iframe 隐藏，`<pre>` 纯文本渲染（不二次走 markdown） |
| expired | 协议返回 404 | 「面板已过期」+「重新加载」（换新 token 重挂载） |

### 4.8 样式合规

**颜色只用已存在的变量**（`src/renderer/src/styles.css` 的 `:root` 实测存在）：

| 用途 | 变量 |
|---|---|
| 面板底 / 边框 / 分隔线 | `--surface`、`--border`、`--hairline` |
| 标题 / 次级文字 | `--text`、`--text-dim` |
| 头部按钮 hover 底 | `--overlay-2`；按下 `--overlay-3` |
| 错误态 | `--danger`、`--danger-border`、`--danger-soft` |

**字号写裸 px，但取值必须落在档位内；圆角用现有变量**：

| 用途 | 取值 | 来源 |
|---|---|---|
| 面板标题 / 按钮文字 | `12px` / `11px` | `typography.scale` 的 12 / 11 档 |
| 面板圆角 | `var(--radius-md)`（=10px） | `styles.css` 已定义 |
| 按钮圆角 | `var(--radius-sm)`（=8px） | `styles.css` 已定义 |

字号特殊：`docs/DESIGN-TOKENS.md` 的 `typography.scale` 声明了 `--fs-10` … `--fs-22` 七个 token，但 `styles.css` 的 `:root` **没有**同名声明（现有代码全部写裸 px）。本方案按现有做法写裸 px 并守住档位；字号变量化属全局改造，不属本方案范围。

**未知项**：`docs/DESIGN-TOKENS.md` 的 `layout` 段列了 `--sidebar-w` / `--preview-w` / `--titlebar-h`，但 `styles.css` 的 `:root` 里 grep 不到同名声明，来源待查。本方案不依赖这三个变量。

暗色同批写 `:root[data-theme="dark"] .widget-panel { … }`，不假设自动继承（`strict.forbidden` 的 `dark-theme-missing`）。

**状态矩阵登记**（`strict.required` 的 `state-matrix`）：实施 S7 时同步在 `docs/UI-SPEC.md` §2 新增「§2.5 实例：对话内 HTML 面板（`components/WidgetPanel.tsx`）」，逐行填 default / hover / focus-visible / active / disabled / loading 六态，表格按 §2.2 的 ✅ / ❌ 判定格式写。

### 4.9 文案（`src/renderer/src/lib/i18n.ts` 精确对）

| key | zh | en |
|---|---|---|
| `widget.viewCode` / `widget.copyCode` | 查看代码 / 复制代码 | View code / Copy code |
| `widget.collapse` | 收起面板 | Collapse panel |
| `widget.loading` | 正在生成面板… | Building panel… |
| `widget.error.title` | 面板渲染失败 | Panel failed to render |
| `widget.error.retry` / `widget.expired` | 重新加载 / 面板已过期 | Reload / Panel expired |

界面不出现「iframe」「sandbox」「postMessage」（按 `ui-copy` 规则）。

---

## 5. 风险与回滚

### 5.1 不可逆项

| 编号 | 动作 | 说明 | 回滚 |
|---|---|---|---|
| Q1 | 改 `src/renderer/index.html` 的 `frame-src` | 纯增量加白 | 回退该行 |
| Q2 | 新增 scheme 注册 | 无持久化副作用 | 删 `registerWidgetProtocol` 调用 |
| Q3 | 面板内 `'unsafe-eval'` | 只作用于面板文档；若 P-1 结论相反则方案作废 | 随 Q1/Q2 一并回滚 |
| Q4 | 历史回放行为改变 | 既有 `.jsonl` 里已存 ```` ```widget ```` 的消息会开始渲染面板 | 加 `config.messageWidgets: boolean`（默认 true），置 false 即回到代码块形态 |

### 5.2 回滚步骤

```bash
cd <repo>
git revert <本方案对应 commit>
npm run typecheck   # 期望：无输出
npm run dev         # 期望：已存围栏消息回到代码块形态
```

---

## 6. 实施步骤（P0）

- [ ] **S1** 写 `scripts/test-widget-fence.mjs` + `src/renderer/src/lib/widget-fence.ts`，跑通 5 条断言（裸 HTML / JSON / 别名 / 未闭合截断 / 无围栏原样返回）
- [ ] **S2** 写 `src/main/widget-protocol.ts`；`registerWidgetScheme()` 与 `registerHtmlPreviewScheme()` 同批（`app.whenReady` 之前），`registerWidgetProtocol()` 放 ready 段
- [ ] **S3** preload 暴露 `createWidgetUrl` → main 侧 `widget:create-url`，返回 `{ url }`
- [ ] **S4** `src/renderer/index.html` 的 `frame-src` 加 `mpiwidget:`
- [ ] **S5** 写 `src/renderer/src/components/WidgetPanel.tsx`：iframe + 握手 + 高度夹取/抖动抑制 + 三按钮 + 六态
- [ ] **S6** `src/renderer/src/lib/markdown.tsx` 的 `code` 分支加 `language-widget`（非流式走 `splitWidgetSegments`，流式走 `extractStreamingWidget`）。`src/renderer/src/components/Chat.tsx:2708` 已有 `noCache={streaming}`，无需改
- [ ] **S7** `src/renderer/src/styles.css` 补 `.widget-panel*` 亮暗两套；`i18n.ts` 补 §4.9 文案；`docs/UI-SPEC.md` §2 补状态矩阵（§4.8 末段）
- [ ] **S8** `bash scripts/restart-dev.sh`（改主进程 / preload 必须重启，`Ctrl+R` 不算），按 §7.3 人工验收

---

## 7. 验证口径

### 7.1 前置实测（已完成，2026-12-01）

脚本：`scripts/test-widget-sandbox.cjs`（Electron 33.4.11，隐藏窗口，15 条断言）。

```bash
cd <repo>
node_modules/electron/dist/electron.exe scripts/test-widget-sandbox.cjs
# 期望末行：ALL CHECKS PASSED，退出码 0
```

| 编号 | 待验 | 结论 | 对方案的影响 |
|---|---|---|---|
| P-1 | 自定义协议 iframe 是否继承宿主 CSP | **不继承**：`new Function` 正常返回；`srcdoc`/`blob:` 则被拒 | 方案 B 成立，无需动主窗口 CSP |
| P-2 | 无 `allow-same-origin` 时双向 postMessage | **可用**，三形态均 `ok` | 消息协议与 G4 隔离不冲突 |
| P-4 | 骨架自带 `<meta CSP>` 是否生效 | **生效**（探针图片被 `img-src` 拦下） | §4.3 的 CSP 是真防护 |

仍未定的 P-3（高度协议抖动阈值）属于观感，不阻塞开工，在 S5 落地时用真实面板复测。

### 7.2 命令

```bash
cd <repo>
npm run typecheck                                   # 期望：无输出
node_modules/electron/dist/electron.exe scripts/test-widget-sandbox.cjs   # 期望：ALL CHECKS PASSED
node --experimental-strip-types scripts/test-widget-fence.mjs   # 期望：退出码 0
npm test -- markdown slugs widget                   # 期望：三套件全过
bash scripts/restart-dev.sh                         # 期望：构建成功 + 新实例启动
```

### 7.3 人工验收

| 编号 | 动作 | 期望 |
|---|---|---|
| A1 | 发含 ```` ```widget ```` + 输入框 + 按钮的消息 | 气泡内出现面板，点击改变状态 |
| A2 | 面板内输入字符，触发同一消息继续流式 | 输入值不丢、不闪白、不出现第二个 iframe |
| A3 | 内容高度 100px → 1500px | 无内层纵向滚动条，外层滚动 |
| A4 | 面板内访问 `document.cookie` / `parent.document` | 前者为空，后者抛跨域错误 |
| A5 | 模型代码写 `while(true){}` | 面板卡死但主界面可用；60s 后显示错误条 + 重新加载 |
| A6 | 切会话再切回 | 面板重新挂载并正常渲染 |
| A7 | 点「查看代码」 | 纯文本代码，不被 markdown 二次解析 |
| A8 | 切暗色主题 | 底色 / 边框跟随，无白块残留 |

---

## 8. 证据说明

### 已核实（读过代码 / 读过规范条目）

| 事实 | 出处 |
|---|---|
| 主窗口 `frame-src 'self' pi-preview: mpipdf: data: blob:`，`script-src` 无 `unsafe-eval` | `src/renderer/index.html` 第 6 行 |
| 自定义 scheme 的双段注册范式 | `src/main/html-preview-protocol.ts` 第 291、358 行 |
| 现有 HTML 预览加了 `allow-same-origin`，并用 `event.source` 校验 | `src/renderer/src/components/Preview.tsx` 第 913、828 行 |
| 块级组件分派点与 mermaid 特例的位置 | `src/renderer/src/lib/markdown.tsx` 第 372-381 行 |
| 流式消息已带 `noCache` | `src/renderer/src/components/Chat.tsx:2708` |
| 主题入口是 `dataset.theme` | `src/renderer/src/App.tsx:63` |
| `srcdoc` 的 policy container 从父文档继承；`csp` 属性无法关闭继承 | WHATWG HTML issue #4926、w3c/webappsec-csp issue #700 |
| WorkBuddy 的 `srcdoc` 路径只给 `allow-scripts`，骨架允许 `unsafe-eval` 与 `blob:` | 解包 `WorkBuddy/versions/5.12.2/resources/app.asar` 后 `renderer/assets/src-BBqD5zHg.js`、`renderer/assets/preview-reV_QQ0E.js` |
| **自定义协议的文档不继承宿主 CSP**（`new Function` 可跑） | `scripts/test-widget-sandbox.cjs` 断言 A1 → `eval":"ok:2"` |
| **`srcdoc` 与 `blob:` 的文档继承宿主 `script-src`**（`new Function` 被拒） | 同上，断言 A2 / A2b → `EvalError` |
| **自带 `<meta CSP>` 在三种形态下均生效** | 同上，断言 A4 → `selfCsp:"enforced"`（探针图片被 `img-src` 拦下） |
| **无 `allow-same-origin` 时双向 postMessage 可用，且三形态都是 opaque origin** | 同上，断言 A3 / A5 |

### 未核实（推断，未执行验证）

| 推断 | 依据 | 影响 |
|---|---|---|
| 抖动阈值（2px / 300ms / 6 次）够用 | 参照 WorkBuddy 实测常量，未在本仓复测 | 只影响观感；在 S5 落地时复测（P-3） |
| `DESIGN-TOKENS.md` 的 `typography.scale` 里的 `--fs-*` 未在 CSS 定义 | 该段只声明档位与 token 名，`styles.css` 全量 grep 无 `--fs-` 声明 | 本方案写裸 px 守档位 |
| `DESIGN-TOKENS.md` 的 `layout` 段（`--sidebar-w` 等）取值 | 该段只给名称与注释值，`styles.css` 的 `:root` 无同名声明 | 本方案不依赖，不影响实施 |

### 待确认

| 编号 | 缺什么 | 谁能提供 | 影响 |
|---|---|---|---|
| ~~P-4~~ | **已决策（2026-12-01）：只放 `script-src` 白名单（3 个 CDN），`connect-src` 保持 `none`** | 用户决策 | 见 §9.8 |
| ~~P-5~~ | **已决策并实施（2026-12-03）：手机端 PWA 同版支持，含导出 PNG；安卓原生壳下一轮** | 用户决策 | 见 §9.10 |

### 自查说明

`doc-spec` §10 的第 2 条（盘符正则）会命中本文件 §4.3 的 `https://` 与 §4.6 的 `mpiwidget://`，属正则误报；已人工确认无本机绝对路径。

---

## 变更记录

| 日期 | 版本 | 改动 | 影响面 |
|---|---|---|---|
| 2026-12-01 | 0.1 | 首版：P0 范围、方案 B 选型、消息与高度协议、验收清单 | 新增文档，未改代码 |
| 2026-12-01 | 0.2 | P-1/P-2/P-4 实测完成（`scripts/test-widget-sandbox.cjs`，15 条断言全过）：自定义协议不继承宿主 CSP，`srcdoc`/`blob:` 继承；方案 B 选型由「推断」升为「实测」 | §结论、§3、§7.1、§8 |
| 2026-12-01 | 0.3 | P0 实施完成并验收；P1（主题注入 + sendPrompt 回填 + openLink）落地，新增 `lib/widget-theme.ts` 与 `scripts/test-widget-p1.cjs`（7 条断言） | §9、§4.4 |
| 2026-12-01 | 0.4 | P2 落地：本地图片兜底、导出 PNG、另存 HTML；头部按钮收进「更多」菜单。新增 `main/widget-files.ts` 与 `scripts/test-widget-p2.cjs`（8 条断言） | §9.3、§9.6 |
| 2026-12-01 | 0.5 | 修：预览栏里图片全 404（`pi-preview:` 只认文件所在目录为资源根）。协议加「额外资源根」，新增 `scripts/test-preview-roots.cjs`（5 条断言，含反向断言） | §9.7 |
| 2026-12-01 | 0.6 | P-4 决策落地：`script-src` 放行 jsdelivr / unpkg / esm.sh，`connect-src` 仍 `'none'`；外部脚本从 fetch 改 `<script src>` 直载。新增 `scripts/test-widget-p4.cjs`（5 条断言） | §9.8 |
| 2026-12-01 | 0.7 | 修：骨架里出现字面 `</script` 导致**所有面板空白且无报错**；新增 `repairScriptTags`（兼容模型把闭合标签写成 `<\/script>`）。新增静态检查 `scripts/test-widget-sandbox-escape.mjs`（8 条断言） | §9.9 |

---

## 9. 实施记录（2026-12-01）

### 9.1 与本文的差异

| 项 | 方案原文 | 实际实现 | 原因 |
|---|---|---|---|
| 高度上限 | 完整展开，夹取 2000px | **默认裁到单屏**（窗口高 55%、上限 720px），可展开 | 验收时 1600px 面板占满两屏，后文被顶出视野；内部滚动优于长滚动页 |
| iframe 高度 vs 容器高度 | 未区分 | **iframe 永远完整高度，只裁容器** | 两者同时裁会出现内外双层滚动条 |
| `widget:resize` 抖动抑制 | 已有 | 保留（2px / 300ms / 6 次） | 实测未出现抖动，阈值未调 |
| morph 属性回写 | 未提 | `value` / `checked` 在元素为 `activeElement` 时**跳过** | 否则流式每帧都会冲掉用户正在输入的内容 |
| 预览栏出口 | 原设计只在气泡内 | **新增「预览栏」按钮**（`widget-snapshot.ts` + `openPreview`） | 气泡会被后续消息刷走，复杂面板需要固定位置 |
| 裁剪提示 | 设计为贴底胶囊条 | **删除**（只留头部「展开」） | 文案口语化且遮挡内容；功能不丢 |

### 9.2 验收结果

自动化（全部通过）：

```bash
npm run typecheck                                                  # 无输出
npm test -- widget                                                 # 12 断言
node_modules/electron/dist/electron.exe scripts/test-widget-sandbox.cjs   # 15 断言
node_modules/electron/dist/electron.exe scripts/test-widget-panel.cjs     # 6 断言
```

人工（A1–A8 + 回归 + 两次复杂面板）：

| 项 | 结果 |
|---|---|
| A1 基础面板可交互（脚本执行） | 通过 |
| A2 流式不丢状态 | 通过（输入值与计数保活） |
| A3 高度自适应 | 通过 |
| A5 错误路径 | 通过（阶段标记 + 三要素 + 技术细节） |
| A6 切会话再切回 | 通过 |
| A7 查看代码不二次解析 | 通过 |
| A8 暗色主题 | 通过 |
| 回归：`widgets` 复数不是别名 | 通过（仍是代码块） |
| 复杂面板（表格 + SVG + canvas + 多输入联动） | 气泡与预览栏均正常 |

### 9.3 P1 实施（2026-12-01，同日）

| 能力 | 实现 | 边界 |
|---|---|---|
| 主题跟随 | `lib/widget-theme.ts` 读 `getComputedStyle(documentElement)` 上的自定义属性，过滤到语义前缀白名单；握手成功后推一次，`data-theme` / `data-accent` 变化时用 `MutationObserver` 重推 | 只推已解析的值；尺寸类变量（`--sidebar-w` 等）不推，避免误导面板作者 |
| 通用别名 | 沙箱侧 `THEME_ALIASES`：`--color-background-primary` → `--surface` 等 15 条 | 面板作者用通用命名也能落到正确颜色；宿主已给同名变量时不覆盖 |
| 面板回填输入框 | 面板侧 `window.sendPrompt(text)` → 沙箱截断 500 字符 → `widget:sendPrompt` → 宿主派发 `mpi-widget-to-composer` → `Composer.tsx` **追加**到当前会话草稿并聚焦、光标置尾 | 是「回填」不是「代发」，消息不会自动发出；跨会话不串台（按 `threadId` 过滤） |
| 面板内链接 | `window.openLink(url)` → 沙箱只放行 `http(s)` → `app:openExternalUrl` IPC（主进程二次校验协议） | `javascript:` / `file://` / 自定义协议在沙箱侧就被拒 |
| 主题重注入的清理 | 沙箱记录 `injectedVars`，每次推新值前先逐个 `removeProperty` | 避免切主题后残留旧键导致半亮半暗 |

验收：`node_modules/electron/dist/electron.exe scripts/test-widget-p1.cjs`（7 条断言）——
别名映射、`var()` 实际生效、`sendPrompt` 到达且截断、`javascript:` 被拦、`https` 放行。

### 9.4 P2 实施（2026-12-01，同日）

| 能力 | 实现 | 边界 |
|---|---|---|
| 本地图片兜底 | 沙箱监听 `img/image` 的 `error` → `widget:image-error{src}` → 宿主调 `app:widgetLocalImage` 读盘转 dataURL → `widget:image-fix` 换 src | 限定**项目根目录内** + 7 种位图扩展名 + 单文件 8MB；`data:`/`blob:`/`http(s)` 的失败不救（前者不需要，后者被 CSP 禁了救不了） |
| 导出为图片 | 沙箱内合成：克隆 root → `<canvas>` 单独 `toDataURL` 后换占位 → `foreignObject` 序列化 → `<img>` → canvas 合成 → canvas 图按坐标叠加 → `widget:export-image{dataUrl}` → 宿主 `showSaveDialog` 保存 | 高度 >8000px 时降采样为 1x；`foreignObject` 失败降级为「只画 canvas」并标 `degraded`；15s 超时由宿主兜底 |
| 另存为 HTML | `app:saveWidgetFile` → `showSaveDialog` → 写文件 | 与「预览栏」共用同一份 HTML；超过 1MB 的面板不落盘 |
| 防死循环 | 宿主记录 `rescuedRef`（已尝试过的 src 集合），同一张图只救一次 | 图片本身真的不存在时不会无限重试 |
| 头部按钮密度 | 6 个文字按钮收成「预览栏 + 更多菜单」 | 原文在 900px 宽窗口下会挤成一条看不清的按钮带 |

验收：`node_modules/electron/dist/electron.exe scripts/test-widget-p2.cjs`（8 条断言）——
本地图片上报、`http(s)`/`data:` 不误报、PNG 合成为合法 `data:image/png`、尺寸覆盖内容。

### 9.5 仍未做（P3 及以后）

手机端 PWA 已于 2026-12-03 同版支持（P-5，见 §9.10）。仍未做的是**安卓原生壳**
（`mobile/app/`，Compose 渲染栈，与 PWA 不是同一份代码）——按用户 2026-12-03 的决定排在下一轮。

### 9.6 已知边界

| 边界 | 说明 |
|---|---|
| 用户消息里的围栏不渲染 | 用户输入一律纯文本，不执行脚本（`Chat.tsx` 的 `MarkedText` 路径） |
| 面板不能发外网请求（但可加载 CDN 脚本） | `connect-src 'none'` + `script-src` 三域白名单，见 §9.8 |
| 面板内不能嵌 iframe、不能开弹窗 | 骨架 CSP `frame-src 'none'` + sandbox 无 `allow-popups` |
| 面板内链接点击被拦截 | 沙箱里没有历史栈，导航即白屏，统一 `preventDefault` |
| 预览栏副本是快照 | 在预览栏里的改动（如改了输入框）不会回写气泡；两者是两份独立实例 |
| 快照目录 16MB 上限 | 超出按 mtime 从旧到新删；删了只影响预览栏那个标签页 |
| 本地图片只能读项目根内的文件 | 面板是不可信内容，不限定目录等于给它整盘读取权 |
| 导出的 PNG 宽度 = 当前面板宽度 | 截图反映「你现在看到的布局」，不重排；窄窗口里导出也窄 |
| 并发面板上限 64 | 超出淘汰最旧 token，表现为「面板已过期」+ 重新加载 |


### 9.7 缺陷记录：预览栏里图片 404（2026-12-01）

| 项 | 内容 |
|---|---|
| 现象 | 面板在气泡里图片正常；点「预览栏」后同一份内容全是占位框 |
| 成因 | 快照落在 `<userData>/widget-snapshots/`，而 `pi-preview:` 用 `dirname(文件)` 当唯一资源根。面板里的 `resources/icon.png` 是相对**项目目录**写的，在快照目录下必然 404 |
| 为什么气泡里没事 | 气泡走沙箱内联（HTML 字符串直接推给 iframe），不经过磁盘，也不解析相对路径；图片是宿主读盘转 dataURL 补进去的 |
| 修法 | `PreviewSession` 加 `extraRoots`；handler 依次在主根与额外根里找，**每个根各自做 `inside()` 越界检查**。`app:readPreview` 把传入的 `projectRoot` 同时当主根候选与额外根 |
| 关键约束 | 额外根不能变成逃逸通道 —— 测试断言 A3（`../secret.txt` → 404）专门守这条 |
| 回归测试 | `scripts/test-preview-roots.cjs`，其中 **B1 是反向断言**：不传额外根时 `resources/icon.png` 必须 404，明确复现修复前行为 |
| 踩坑 | 在 `data:` 页面里 `fetch` 自定义协议会让 Chromium network service 崩溃（`exit_code=143`）；测试必须让窗口真正导航到目标页再取资源 |

### 9.8 P-4 决策：CDN 白名单（2026-12-01）

| 项 | 决定 |
|---|---|
| 放行范围 | `script-src` 增加 `https://cdn.jsdelivr.net`、`https://unpkg.com`、`https://esm.sh` |
| 未放行 | **`connect-src` 仍为 `'none'`** —— 面板不能 `fetch` 外网 |
| 连带放行 | `style-src` / `font-src` 也加同一批域（图表库常带独立 css 与 woff2） |
| 界面提示 | **不加**。面板内容本来就来自模型，多一行提示只是噪声 |

**为什么只放 `script-src` 不放 `connect-src`**：`<script src>` 只能「加载并执行」，而 `fetch` 能把面板里的数据（含用户填进输入框的内容）发到外部。少一个出口就少一类滥用。需要联网取数时，由模型在正文给数据、或走 `sendPrompt` 让宿主去取。

**实现要点**：外部脚本改用 `<script src>` 直接插入，不再 fetch 回来塞 blob —— 因为 `connect-src 'none'` 会让 fetch 失败，而 `<script src>` 不受 `connect-src` 约束。

**已知副作用**：放行 CDN 后，模型可以引入外部代码。这与「面板本来就是不可信内容」的定位一致（面板本来就能跑任意内联脚本），但意味着面板能力不再完全封闭。

**验证**：`npm run test:widget-p4`（5 条断言）—— CDN 脚本能加载执行、`fetch` 仍被拒。测这条时踩过一个坑：最初用 73KB 的 lodash 做样本，本机冷下载 12.4s，撞上测试窗口被误判成「实现坏了」；换成 7KB 的 dayjs（0.4s / 冷 6.7s）后稳定。**慢网络下的大文件不适合做能力断言。**

### 9.9 事故记录：所有面板空白且无报错（2026-12-01）

| 项 | 内容 |
|---|---|
| 现象 | 面板完全不渲染（骨架 `widget:ready` 都没发出），宿主侧看不到任何 CSP 违规或运行时错误 |
| 成因 | 往骨架脚本里加功能时写了 `out += '</script';`。骨架是被拼进 `<script>…</script>` 的，这句**提前闭合了标签**，后面所有骨架代码变成 HTML 文本节点 —— HTML 解析层面完全合法，所以浏览器不报任何错 |
| 为什么难查 | 三层都「正常」：HTML 合法、CSP 无违规、宿主收到消息但 iframe 里没有可执行的骨架。表现为「面板一片空白」而不是「报错」 |
| 修法 | 骨架内 5 处字面 `</script`（含两处注释！）全部改为 `<\/script`；注释同样会提前闭合，这点容易漏 |
| 连带修复 | 新增 `repairScriptTags()`：模型/写作者常把闭合标签写成 `<\/script>`，解析前归一化。用**字符码扫描**而不是正则 —— 反斜杠在正则字面量里的层数与调用方转义层数叠加，极易写错 |
| 防回归 | `scripts/test-widget-sandbox-escape.mjs`：静态断言骨架内无字面 `</script`（失败时给出行号）、骨架语法合法、关键函数齐全。已接入 `npm test` 自动发现 |

**教训**：骨架这类「被拼进 HTML 的 JS 字符串」，任何地方（含注释）都不能出现 `</script` 字面量。这类错误没有报错，只能靠静态断言拦住。同时，改动后**先跑一遍端到端脚本**再让人验收 —— 本次三个端到端脚本当场就红了（`ready: 0`），只是被发现得晚。

---

### 9.10 P-5 实施：手机端 PWA 同版支持（2026-12-03）

用户 2026-12-03 拍板：**先只做 PWA，安卓原生壳下一轮**；并且**不砍「导出为图片」**（明确要求手机端也能导出）。

关键事实（`scripts/test-pwa-widget-srcdoc.cjs`，11 条断言全过，Electron 环境）：

| 事实 | 桌面端 | 手机端 PWA |
|---|---|---|
| 承载方式 | `mpiwidget://` 自定义协议文档 | `iframe srcdoc` |
| 为什么不同 | 主窗口 CSP 无 `unsafe-eval`，srcdoc 会继承宿主策略 → `new Function` 被拒（`EvalError`） | PWA 页面**没有任何 CSP**（既无 `<meta>` 也没有响应头），srcdoc 里自带 `<meta CSP>` 即可放开 `unsafe-eval` |
| 沙箱隔离 | `sandbox` 无 `allow-same-origin` | 同上（实测宿主读 DOM 抛错） |
| CSP / 骨架 | 各自一份 | **同一份**（`src/shared/widget-csp.ts` + `widget-sandbox.ts`，`mobile/shared/` 逐字副本由 `test:pwa-shared` 守护） |

**为什么抽到 `src/shared/`**：骨架有 600 行，按 `String.raw` 保存（含 `'<\/script'` 字面量，见 §9.9）。
两端各抄一份的话，漂移的表现是「某个面板手机上白屏但桌面正常」，排查成本极高。
现在手机端不再需要「桌面骨架 → 手抄一份」这条路，`test:pwa-shared` 直接逐字节比对。

| 端口差异 | 说明 |
|---|---|
| 预览栏 | 手机没有常驻侧栏，**不提供**；面板「收起」后仍在对话里 |
| 保存为 HTML | **不提供**：手机浏览器下载通道只留图片（用户明确要求的是「导出图」） |
| 导出为图片 | **保留**：沙箱内合成 PNG → `dataUrl` → 宿主 `<a download>` |
| 本地图片兜底 | **不做**：面板里的相对路径指向主机磁盘，要救就得把路径发回中继按需取文件——多一条外发通路，收益有限 |
| 头部按钮 | 桌面 6 个收成「预览栏 + 更多」；手机改**头部只留标题 / 展开 / 重载**，查看代码·复制·导出放底部操作行（412px 宽放不下） |
| 高度裁剪线 | 桌面 = 可视高 55%（上限 720）；手机 = 可视高 50%（上限 520） |

**流式规则与桌面端一致、与 choices 不同**：面板在流式中就渲染（走 `widget:update` 只 patch DOM，不跑脚本），
这样用户能看到它边写边长、且已填的输入不被冲掉。choices 仍要等定稿（流式中的 choices 常是重试轮的误写）。
`withChoiceSegments` 因此不能再在 `finalized=false` 时整段原样返回，要先挑出面板段。

**踩到同一个坑两次**：给 `src/shared/widget-sandbox.ts` 写文件头注释时直接写了字面 `</script`，
而该文件会被「抽出来拼进 script 标签」的脚本整段读取 —— 注释同样是字符串的一部分，
于是测试页的宿主 `<script>` 被提前闭合，报 `Script failed to execute` 而不是面板报错。
修法：注释里也一律写 `<\/script`。§9.9 的静态断言只覆盖脚本体、**覆盖不到文件头注释**，
这次是靠端到端脚本立刻红了才发现的。

验收：

```bash
npm run test:pwa-widget           # 10 断言：解析层（流式渲染 / 退回代码块 / 与 choices 互斥）
npm run test:pwa-widget-srcdoc    # 11 断言：srcdoc 形态真跑起来、new Function 可用、隔离成立、导出 PNG
npm run test:pwa-shared           # 断言三份共享文件两端逐字一致
npm test -- pwa                   # 手机端 24 套件
cd mobile/pwa && npx tsc --noEmit # 手机端类型
```

<!-- 维护：改高度策略或消息协议时，同步更新本文 §4.4 / §4.5 与 §9.1 的差异表。 -->
