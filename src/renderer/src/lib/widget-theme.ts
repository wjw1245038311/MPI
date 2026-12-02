/**
 * 对话内 HTML 面板（Widget）的主题采集。
 *
 * 面板是独立文档（自定义协议、opaque origin），宿主的 CSS 变量不会继承进去；
 * 想让它跟着 MPI 换主题，只能由宿主动态把变量值读出来再推给沙箱。
 *
 * 为什么是「读计算样式」而不是「维护一份变量名清单」：
 * 变量名的真相源是 `src/renderer/src/styles.css`，硬编码清单会在加变量时静默漏掉。
 * `getComputedStyle(documentElement)` 会把该元素上**生效的**自定义属性全部列出来
 * （含 `:root[data-theme="dark"]` 块里的覆盖值），所以切主题后重读自然拿到新值。
 *
 * 过滤规则：
 *   - 只送「布局无关的语义变量」（颜色 / 圆角 / 字体 / 阴影）。尺寸类（--sidebar-w 等）
 *     传进去只会误导面板作者。
 *   - 只送已经解析成具体值的（跳过 `linear-gradient(...)` 这类在 var() 里也能用、
 *     但面板内没有对应变量的情况可以保留 —— 见下方实现，实际上整值照传）。
 */

/** 传给面板的变量前缀白名单。与 styles.css 的命名保持一致。 */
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
  "--preview",
  "--overlay",
  "--hairline",
  "--scrim",
  "--danger",
  "--warn",
  "--tone",
  "--radius",
  "--shadow",
  "--font",
  "--mono",
  "--ring",
  "--rail",
];

function isAllowed(name: string): boolean {
  for (const prefix of ALLOWED_PREFIXES) {
    if (name === prefix || name.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * 采集当前主题下宿主 `:root` 上的自定义属性。
 *
 * 返回值直接作为 `widget:theme` 的 `vars` 投喂给沙箱；沙箱用
 * `documentElement.style.setProperty` 逐个写入，面板里的 `var(--bg)` 等即可用。
 *
 * 已知限制：MPI 的变量名与面板作者预期的名字不一定一致（模型不会知道 MPI 的命名），
 * 所以沙箱侧同时提供一组别名（见 widget-protocol.ts 的 THEME_ALIASES），
 * 让 `var(--color-background-primary)` 这类通用写法也能落到 `--surface` 上。
 */
export function collectThemeVars(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const out: Record<string, string> = {};
  const root = document.documentElement;
  const computed = getComputedStyle(root);
  // 自定义属性不在标准声明的属性列表里，只能靠 length + item() 枚举。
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

/** 当前是否是暗色主题（沙箱据此加 `.dark` 类与 color-scheme）。 */
export function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.theme === "dark";
}
