// Vendored copy of src/shared/widget-csp.ts —— 手机端 PWA 用同一份实现（桌面端另有自己的副本）。
// 必须逐字一致：scripts/test-pwa-shared.mjs 逐字节比对，漂移即失败。
// 修改请改 src/shared/widget-csp.ts 后重新拷贝，不要只改这一份。
/**
 * 对话内 HTML 面板（Widget）的沙箱 CSP —— 桌面端与手机端 PWA 共用同一份。
 *
 * 为什么抽到这里：桌面端走 `mpiwidget:` 自定义协议（骨架文档自带 CSP），
 * 手机端 PWA 没有宿主 CSP，走 `iframe srcdoc`（也会自带同一份 CSP）。
 * 端口不同、策略必须相同——否则「手机上能跑的库在桌面上被拦」这类
 * 两端行为漂移没人能一眼看出来。
 *
 * 验证：scripts/test-widget-csp-parity.mjs 断言两端都用这一份常量。
 */

/**
 * 允许面板从这些 CDN 加载脚本（P-4 决策，2026-12-01：只放 script-src，不放 connect-src）。
 *
 * 白名单依据：覆盖绝大多数图表/可视化库的官方推荐入口，同时都是成熟 CDN。
 * 加新域之前先想清楚「这个域被投毒时面板能做什么」——面板里跑的任何代码都和
 * 模型同权，所以这份名单实际上是「模型能引入的外部代码来源」清单。
 */
export const WIDGET_CDN_HOSTS = ["cdn.jsdelivr.net", "unpkg.com", "esm.sh"] as const;

/**
 * CSP 设计：
 *   - default-src 'none'      一切默认拒绝
 *   - script-src  'unsafe-inline' 'unsafe-eval' blob: + 3 个 CDN
 *       内联骨架 + 模型代码里的 new Function（图表库常用）+ .js 走 blob，
 *       另放行 jsdelivr / unpkg / esm.sh 的 https 以加载 ECharts 这类图表库。
 *       注意：只放 script-src，connect-src 仍为 'none' ——
 *       <script src> 只能「加载并执行」，fetch 却能把面板里的数据（含用户填的内容）
 *       发到外部，两者风险面不同。
 *   - img-src data: blob:     本地图片由宿主转 dataURL 回填；不放行 http
 *   - connect-src 'none'      面板不能自己发网络请求
 *   - frame-src 'none'        面板内不能再嵌 iframe
 *   - form-action / base-uri  'none'
 */
export const WIDGET_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' blob: ${WIDGET_CDN_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  // 样式：内联 + CDN（图表库常带独立 css）。不要另写 style-src-elem——
  // 它一旦出现会覆盖 style-src，内联样式就没了。
  `style-src 'unsafe-inline' ${WIDGET_CDN_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  // 字体：图表库的 woff2 也从同一批 CDN 取
  `font-src data: ${WIDGET_CDN_HOSTS.map((h) => `https://${h}`).join(" ")}`,
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
].join("; ");
