import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 源级护栏：聊天区「贴底跟随」的四条不变量。
// 背景（用户 2026-02 实测）：多轮「思考 → 工具 → 思考」的会话里，每进入下一段
// 视图会先退回上一个节点、再被拉回最新——拉扯长度随轮次增长。成因是高度变化
// 发生在 React 提交之后（content-visibility 估算高度解析、streaming→final 替换、
// Markdown 增量布局），当时只有提交时的一次性 scrollTop 写入，没人补中间态；
// 浏览器把 scrollTop 钳到收缩后的新底部，下一段 delta 才拉回底部。
//
// 这里钉住三处修法，防止以后重构时被悄悄抹掉：
//   ① 贴底收敛：ResizeObserver 在布局后、绘制前补齐，且带跟随/恢复/手势三重让位；
//   ② 贴底态关掉浏览器滚动锚定（overflow-anchor），否则锚定补偿与程序化贴底互相打架；
//   ③ 回合结束（streaming → null）的贴底不做平滑动画——动画会与随后每段的即时
//      写入抢同一个位置，方向相反时就是用户看到的「先退后进」。

const chat = readFileSync(new URL("../src/renderer/src/components/Chat.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/renderer/src/styles.css", import.meta.url), "utf8");

// --- ① 贴底收敛 ------------------------------------------------------------

const roStart = chat.indexOf("const pin = () => {");
assert.ok(roStart > 0, "Chat.tsx 必须用 ResizeObserver 做贴底收敛（找不到贴底收敛函数 pin）");
// 窗口拉到整段 effect（含新增的容器观察器），因为 pin 到依赖数组的距离
// 随代码增长而变化——固定的字符数不是不变量。
const roAnchor = chat.indexOf("}, [activeThreadId, tuiMode]);", roStart);
assert.ok(roAnchor > roStart, "找不到 ResizeObserver effect 的依赖数组 [activeThreadId, tuiMode]");
const roBody = chat.slice(roStart, roAnchor + 40);
assert.ok(roBody.includes("new ResizeObserver("), "贴底收敛必须由 ResizeObserver 驱动（布局后、绘制前纠正）");
assert.ok(roBody.includes("stickRef.current"), "ResizeObserver 贴底必须受 stick 意图约束（阅读历史时不许拽回）");
assert.ok(roBody.includes("isRestoring()"), "ResizeObserver 贴底必须让位给切会话恢复期");
// 2026-11-25 取证后**反向**：贴底不得再被手势窗口挡掉（见该行下方 ①d 的说明）。
assert.ok(!/const pin = \(\) => \{[\s\S]*?hasScrollGesture\(\)[\s\S]*?\};/.test(roBody), "pin() 不得再用手势窗口挡贴底——stick 已是唯一事实源（2026-11-25 scroll-pin 日志实证）");
assert.ok(roBody.includes("lastScrollTopRef.current"), "程序化写入必须同步 lastScrollTopRef，否则会被误判成用户上滚");
assert.ok(roBody.includes("ro.observe(host)"), "ResizeObserver 必须观察 transcript 容器（.messages）");
assert.ok(roBody.includes("[activeThreadId, tuiMode]"), "ResizeObserver effect 依赖必须含 tuiMode（TUI 模式整体替换聊天区）");// 观察目标必须真的挂到 .messages 上，否则观察器永远收不到高度变化。
assert.ok(/<div\s+className=\{`messages[^`]*`\}\s+ref=\{messagesRef\}/.test(chat), ".messages 必须挂 ref={messagesRef}");

// --- ①b 容器自身也要观察（v0.15.2 漏掉的那一侧）--------------------------------
//
// 滚动容器变矮（窗口高变化 / 输入框长高 / 兄弟元素出现）时 max 变小、scrollTop 被钳到
// 新底部，而 .messages 的尺寸没变 → 只观察内容收不到这次变化。少了这条，多轮会话里
// 「先停在上一条」仍然会出现（2026-11-25 复现）。
assert.ok(roBody.includes("roScroller.observe(scroller)"), "必须同时观察滚动容器（scroller），否则容器变矮导致的钳制无人补");
assert.ok(/const roScroller = new ResizeObserver\(/.test(roBody), "容器必须有独立的 ResizeObserver 回调");
assert.ok(roBody.includes("roScroller.disconnect()"), "容器观察器必须在 effect 清理时断开");

// --- ①d stick 是唯一事实源（2026-11-25 取证结论）--------------------------------
//
// mpi-diag.log 的 167 条 scroll-pin 里，148 条 ro-content 全部卡在
// `stick=true` + `skipped:"gesture"`：滚轮归因窗口（200ms）比流式内容增长慢，
// 窗口内每帧贴底被挡；窗口到期后 handleUserScroll 把那段位移当布局噪声，
// 不再补位 → 视口留在半路（实测 gap=11342，约 18 屏）。
//
// 所以贴底只能由 stick（+ 切会话恢复期）决定。手势窗口的职责是「归因」，
// 它已经把结论写进 stick 了；再挡一次就是第二套判定。
{
  const pinBody = chat.slice(chat.indexOf("const pin = () => {"), chat.indexOf("const ro = new ResizeObserver(pin)"));
  assert.ok(pinBody.includes("stickRef.current"), "pin() 必须看 stick");
  assert.ok(pinBody.includes("isRestoring()"), "pin() 必须让位给切会话恢复期（那段位置由 applySavedScroll 负责）");
  assert.ok(!pinBody.includes("hasScrollGesture"), "pin() 不得引用手势判定——stick 已包含该结论");
  const pinScrollerBody = chat.slice(chat.indexOf("const pinScroller = () => {"), chat.indexOf("const roScroller = new ResizeObserver"));
  assert.ok(!pinScrollerBody.includes("hasScrollGesture"), "容器观察器的贴底同样不得被手势挡掉");
  // 反向护栏：手势归因本身不能删——handleUserScroll / handleWheel 仍靠它区分用户意图与布局位移。
  assert.ok(chat.includes("const hasScrollGesture = ()"), "手势归因函数必须保留（handleUserScroll / 恢复期让位仍在用）");
}

// --- ①c 取证埋点：贴底被让位 / 补了还有差距时要留下证据 -------------------------
//
// 没有样本就只能继续猜。每次都写会刷屏，所以实现里按几何去重——但采样调用必须存在。
assert.ok(chat.includes("logScrollPin("), "贴底收敛必须上报诊断样本（否则下次复现仍然只能猜）");
for (const source of ["ro-content", "ro-scroller"]) {
  assert.ok(chat.includes(`"${source}"`), `诊断样本必须区分触发源：${source}`);
}

// --- ①e 恢复期间的 content-visibility 必须覆盖两类块 -----------------------
//
// 2026-11-25「偶尔跳到中间某个地方」取证：同一个 scrollTop 39463 在 23 条日志里被反复写回，
// 而 max 在持续增长。恢复期的锚点算法是
//   el.scrollTop += node.getBoundingClientRect().top - el.top - mem.anchor.delta
// 它依赖锚点节点的**真实**位置。视口外块若仍是 content-visibility:auto（按
// contain-intrinsic-size 估算：assistant 420px / custom 96px），算出的 delta 就是错的，
// 落点自然不在原处。
//
// 原 CSS 只写了 `.messages.no-cv > .msg.assistant`，漏了 `.msg.custom`（用户消息 / 工具结果）——
// 锚点一旦落在 custom 块上，恢复位置就不对。这条护栏钉住两类块都要覆盖。
{
  const noCv = css.match(/\.messages\.no-cv[^{]*\{([^}]*)\}/g) || [];
  const joined = noCv.join("\n");
  assert.ok(/\.messages\.no-cv[^{]*\.msg\.assistant/.test(joined), ".no-cv 必须覆盖 .msg.assistant（否则锚点在 assistant 块上算错）");
  assert.ok(/\.messages\.no-cv[^{]*\.msg\.custom/.test(joined), ".no-cv 必须覆盖 .msg.custom —— 只覆盖 assistant 时，锚点落在用户消息/工具结果上会用估算高度，恢复落点偏移（2026-11-25 实测）");
  assert.ok(/content-visibility:\s*visible/.test(joined), ".no-cv 覆盖必须设 content-visibility: visible");
}

// --- ①f 写入者标记：scrollTop 是多点写入的，日志要能区分「谁写的」---------
//
// 上面那个 bug 卡了一整轮就是因为日志只能看到结果（同一个 top 反复出现），看不出是谁写回去的。
// 9 处写入点都要打标记，采样时带上 lastWriter。
{
  assert.ok(chat.includes("markScrollWriter("), "Chat.tsx 必须在 scrollTop 写入点调用 markScrollWriter()");
  for (const writer of ["pin-content", "pin-scroller", "commit-stick", "turn-end", "restore-anchor", "restore-pixels"]) {
    assert.ok(chat.includes(`markScrollWriter("${writer}")`), `写入点缺少标记：${writer}`);
  }
  assert.ok(chat.includes("lastScrollWriterInfo()"), "采样时必须读 lastScrollWriterInfo() 并写进样本");
}

// --- ② 贴底态关闭滚动锚定 ---------------------------------------------------

// `.sticking` 只跟「跟随意图」（stick/following），不跟「距底 < 半屏」：
// 后者会让上滚 300px 的阅读态也关掉滚动锚定，此时展开上方思考块就把视口推走
// （2026-12-01 复现：「我移到上面，展开一个块就乱跳」）。
assert.ok(
  /className=\{`chat-scroll\$\{(?:following|atBottom) \? " sticking" : ""\}`\}/.test(chat),
  ".chat-scroll 必须按跟随意图加 sticking 类",
);
assert.ok(/\.chat-scroll\.sticking\s*\{[^}]*overflow-anchor:\s*none/.test(css), "styles.css 必须给 .chat-scroll.sticking 设 overflow-anchor: none");
// 反向护栏：不能在阅读态也关掉锚定——那会让长会话上翻时位置漂移。
const stickyRule = css.match(/\.chat-scroll\.sticking\s*\{[^}]*\}/)?.[0] || "";
assert.ok(!/^\.chat-scroll\s*\{[^}]*overflow-anchor/m.test(css), ".chat-scroll 基础规则不得无条件关闭锚定（只在 sticking 态关）");
assert.ok(stickyRule.length > 0);

// --- ②b 重新武装跟随的阈值必须严于「半屏带」 ---------------------------------
//
// 用户口径（2026-12-01）：「我移动到上面，MPI 有新输入不应该刷新对话框，除非已经
// 拉到最下方了」。旧实现把「重新武装」与「浮动按钮的显示阈值」混用同一个半屏值
// nearBottomPx，于是上滚 < 半屏即被判定「还在跟随」，此后每条 delta 与每次展开块
// 都被 pin() 拽回底部 —— 用户看到的就是「随便展开一个思考块就乱跳」。
{
  const resume = chat.match(/const STICK_RESUME_PX = (\d+);/);
  assert.ok(resume, "必须定义 STICK_RESUME_PX —— 重新武装跟随的阈值");
  const px = Number(resume[1]);
  assert.ok(px > 0 && px <= 40, `STICK_RESUME_PX 必须是「真的在底部」的量级（≤40px），当前 ${px}`);
  assert.ok(
    chat.includes("const atAbsoluteBottom = (el: HTMLElement): boolean => bottomGapPx(el) < STICK_RESUME_PX;"),
    "必须用 atAbsoluteBottom() 判定是否回到跟随态",
  );
  // 反向护栏：重新武装不得再用半屏带（否则 bug 原样复现）。
  assert.ok(
    !/if \(!stickRef\.current && near\)/.test(chat),
    "重新武装跟随不得用 near（半屏带）——必须用 atAbsoluteBottom（2026-12-01 回归）",
  );
  assert.ok(
    /if \(!stickRef\.current && !atAbsoluteBottom\(el\)\)/.test(chat),
    "向下滚动但未到底时必须保持阅读态（不得提前重新武装）",
  );
  // 阅读态的无手势位移也要带锚点，否则上方内容变高会把阅读位置冲掉。
  assert.ok(
    chat.includes("anchor: stickRef.current ? undefined : (captureAnchor(el) ?? undefined),"),
    "记录位置时，阅读态必须带锚点（布局位移下位置才不漂）",
  );
}

// --- ②c 跟随意图必须同步到渲染态（.sticking / 浮动按钮） ---------------------
//
// stickRef 改动不触发渲染。`.sticking` 若绑在 atBottom 上，就会出现
// 「stick=false 但仍在半屏带内」→ 锚定被关且无人 pin → 展开块把视口推走。
{
  assert.ok(chat.includes("const updateStick = (next: boolean) =>"), "必须有统一的 updateStick() 入口");
  assert.ok(
    /const \[following, setFollowing\] = useState\(true\)/.test(chat),
    "跟随意图必须有渲染态镜像（following）",
  );
  const badAssign = [...chat.matchAll(/stickRef\.current = (?!next;)/g)];
  for (const m of badAssign) {
    const line = chat.slice(Math.max(0, m.index - 200), m.index + 40).split(String.fromCharCode(10)).slice(-3).join(String.fromCharCode(10));
    assert.fail(`stickRef 必须只经 updateStick() 修改，发现有直接赋值：
${line}`);
  }
}

// --- ③ 回合结束的贴底不做平滑动画 -------------------------------------------

const turnEndStart = chat.indexOf("prev.on && !now");
assert.ok(turnEndStart > 0, "找不到回合结束（streaming → null）的贴底分支");
const turnEndBody = chat.slice(turnEndStart, turnEndStart + 900);
assert.ok(turnEndBody.includes("el.scrollTop = el.scrollHeight"), "回合结束必须直接贴底");
assert.ok(!turnEndBody.includes('behavior: "smooth"'), "回合结束的贴底不得用平滑动画（会与后续 delta 的即时写入抢位置）");

// 反向护栏：用户显式点「跳转到最新」仍可平滑滚动（那是用户的主动操作，不是跟随）。
assert.ok(/jump-latest[\s\S]{0,600}behavior: "smooth"/.test(chat), "「跳转到最新」按钮应保留平滑滚动");

console.log("chat-scroll: 全部通过（贴底收敛 / 容器变矮 / no-cv 覆盖两类块 / 写入者标记 / 取证埋点 / 锚定 / 段末贴底 / 显式跳转）");
