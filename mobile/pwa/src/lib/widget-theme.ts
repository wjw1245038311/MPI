/**
 * 对话内 HTML 面板（Widget）的主题采集 —— 手机端版本。
 *
 * 桌面端对应 `src/renderer/src/lib/widget-theme.ts`。手机端与桌面端的变量名
 * 第一段同名同值（见 mobile/pwa/src/styles.css 的 `:root` 与
 * `@media (prefers-color-scheme: dark)`），所以这里能直接沿用同一份别名表：
 * 面板作者写的 `var(--color-background-primary)` 在两端都会落到宿主底色上。
 *
 * 与桌面端的两处差异（都是环境差异，不是策略差异）：
 *   1. 手机端没有 `data-theme` 属性，暗色由 `prefers-color-scheme` 决定，
 *      所以这里没有 MutationObserver 的触发点——调用方改在
 *      `matchMedia("(prefers-color-scheme: dark)")` 变化时重新推。
 *   2. 手机端变量集更小（没有 --preview / --scrim 之类桌面专属），
 *      白名单按实际存在的取，取不到就跳过。
 */

/** 传给面板的变量前缀白名单（与 desktop 版保持一致，多出来的取不到就跳过）。 */
const ALLOWED_PREFIXES = [
  "--bg",
  "--surface",
  "--border",
  "--text",
  "--accent",
  "--send",
  "--code",
  "--user-bubble",
  "--control",
  "--overlay",
  "--danger",
  "--radius",
  "--shadow",
  "--font",
  "--mono",
  "--ok",
  "--err",
];

function isAllowed(name: string): boolean {
  for (const prefix of ALLOWED_PREFIXES) {
    if (name === prefix || name.startsWith(prefix)) return true;
  }
  return false;
}

/** 采集当前生效的 `:root` 自定义属性。 */
export function collectThemeVars(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const out: Record<string, string> = {};
  const computed = getComputedStyle(document.documentElement);
  // 自定义属性不在标准属性列表里，只能靠 length + item() 枚举。
  for (let i = 0; i < computed.length; i += 1) {
    const name = computed.item(i);
    if (!name || !name.startsWith("--")) continue;
    if (!isAllowed(name)) continue;
    const value = computed.getPropertyValue(name).trim();
    if (!value) continue;
    out[name] = value;
  }
  return out;
}

/** 当前是否是暗色（沙箱据此加 `.dark` 类与 color-scheme）。 */
export function isDarkTheme(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** 主题变化的订阅入口（手机上就是系统明暗切换）。返回取消函数。 */
export function observeThemeChanges(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  // Safari 13 / 旧安卓 WebView 只有 addListener；两者都试，存在哪个用哪个。
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }
  mq.addListener(onChange);
  return () => mq.removeListener(onChange);
}
