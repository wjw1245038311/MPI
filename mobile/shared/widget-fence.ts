// Vendored copy of src/shared/widget-fence.ts —— 手机端 PWA 用同一份实现（桌面端另有自己的副本）。
// 必须逐字一致：scripts/test-pwa-shared.mjs 逐字节比对，漂移即失败。
// 修改请改 src/shared/widget-fence.ts 后重新拷贝，不要只改这一份。
/**
 * 对话内 HTML 面板（Widget）的围栏解析。
 *
 * 纯函数模块：不依赖 store / window / React，可被 node 直接 import 做断言
 * （见 scripts/test-widget-fence.mjs）。方案见 docs/MESSAGE-WIDGET-PLAN.md §4.1。
 *
 * 放在 src/shared 的原因：桌面渲染层与手机端 PWA 必须用**同一份**围栏语义，
 * 否则「桌面认得出的面板手机上变成代码块」这类漂移要靠人肉眼发现。
 *
 * 两种围栏形态：
 *   ```widget            裸 HTML
 *   ```show-widget       JSON { title, widget_code, loading_messages[] }
 *   ```show_widget       同上（下划线别名）
 *   ```visualizer_widget 同上（旧别名，与上游工具名一致）
 *
 * 流式容错是本模块的主要复杂度来源：模型逐字输出时围栏内容随时是残片，
 * 解析必须尽量给出「当前能渲染的部分」而不是抛错——渲染侧靠
 * update/finalize 两阶段消化这个残片（§4.4）。
 */

/** 会被识别为面板的围栏语言标记（小写比较）。 */
export const WIDGET_FENCE_LANGS = ["widget", "show-widget", "show_widget", "visualizer_widget"] as const;

/** 内容为 JSON（而不是裸 HTML）的语言标记。 */
const JSON_FENCE_LANGS = new Set(["show-widget", "show_widget", "visualizer_widget"]);

/** 支持的围栏标记（正则片段，供 hasWidgetFence 用）。 */
const FENCE_LANGS_PATTERN = "show[_-]widget|widget|visualizer_widget";

export type WidgetFenceData = {
  /** 可直接投喂 iframe 的 HTML。JSON 形态取 widget_code，裸形态取原文。 */
  html: string;
  /** 面板标题；裸 HTML 形态没有标题。 */
  title?: string;
  /** show_widget 的加载提示轮换文案。 */
  loadingMessages?: string[];
};

export type WidgetSegment =
  | { type: "text"; content: string }
  | { type: "widget"; data: WidgetFenceData };

/** 语言标记是否表示「这是一块面板」。 */
export function isWidgetFenceLang(lang: string | null | undefined): boolean {
  if (!lang) return false;
  return (WIDGET_FENCE_LANGS as readonly string[]).includes(String(lang).toLowerCase());
}

/** 快速判定：文本里是否出现过面板围栏。无围栏的普通消息不进拆分逻辑。 */
export function hasWidgetFence(text: string | null | undefined): boolean {
  if (!text) return false;
  // 只认行首（可带缩进）的三反引号，避免正文里讨论围栏语法时被误判。
  return new RegExp("(?:^|\\n)[ \\t]*```(?:" + FENCE_LANGS_PATTERN + ")\\b", "i").test(text);
}

/**
 * 截掉未闭合的 <script> 块。
 *
 * 流式中模型可能刚写到 `<script>const a = ` 就停了；把这段交给沙箱会在
 * 定稿前触发语法错误。此处退回到最后一个 `<script` 之前，让残片至少能渲染
 * 出已完成的静态结构。
 */
export function trimUnclosedScriptBlock(html: string): string {
  if (!html) return html;
  const open = html.lastIndexOf("<script");
  if (open === -1) return html;
  const close = html.lastIndexOf("</script>");
  // 没有闭合标签，或闭合标签出现在更早的脚本块里 → 当前块不完整。
  if (close === -1 || close < open) return html.slice(0, open);
  return html;
}

/** 反转义一段 JSON 字符串字面量里的转义序列（残片解析用，容忍尾部不完整）。 */
function unescapeJsonString(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\r/g, "\r")
    .replace(/\\"/g, '"')
    .replace(/\\\//g, "/")
    .replace(/\\\\/g, "\\");
}

/** 从 `"key": "` 之后取出字符串值；未闭合时取到文本末尾（流式残片）。 */
function readJsonStringField(text: string, key: string): string | null {
  const keyAt = text.indexOf(`"${key}"`);
  if (keyAt === -1) return null;
  const colon = text.indexOf(":", keyAt + key.length + 2);
  if (colon === -1) return null;
  const quote = text.indexOf('"', colon + 1);
  if (quote === -1) return null;
  let escape = false;
  for (let i = quote + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      // 闭合了：交给下面的统一反转义
      return unescapeJsonString(text.slice(quote + 1, i));
    }
  }
  // 没有闭合引号：流式残片，取到末尾
  return unescapeJsonString(text.slice(quote + 1));
}

/** 解析完整 JSON；失败返回 null（交给残片解析兜底）。 */
function parseCompleteJson(raw: string): WidgetFenceData | null {
  const text = raw.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const code = typeof parsed.widget_code === "string" ? parsed.widget_code : null;
    if (code === null) return null;
    return {
      html: code,
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title : undefined,
      loadingMessages: Array.isArray(parsed.loading_messages)
        ? parsed.loading_messages.filter((m): m is string => typeof m === "string")
        : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * 把一块围栏内容解析成可渲染的数据。
 *
 * 顺序：完整 JSON → JSON 残片（正则取值）→ 裸 HTML。
 * 裸 HTML 形态永不返回空（除非内容全空白），因为「渲染不出」比「不渲染」更糟：
 * 用户至少能看到面板外壳与错误条。
 */
export function parseWidgetFence(lang: string, raw: string): WidgetFenceData | null {
  const text = raw ?? "";
  if (!isWidgetFenceLang(lang)) return null;
  const isJson = JSON_FENCE_LANGS.has(String(lang).toLowerCase());

  if (isJson) {
    const complete = parseCompleteJson(text);
    if (complete) {
      return { ...complete, html: trimUnclosedScriptBlock(complete.html) };
    }
    // 流式残片：逐字段抠
    const code = readJsonStringField(text, "widget_code");
    if (code === null) return { html: "", title: readJsonStringField(text, "title") ?? undefined };
    return {
      html: trimUnclosedScriptBlock(code),
      title: readJsonStringField(text, "title") ?? undefined,
    };
  }

  return { html: trimUnclosedScriptBlock(text) };
}

/** 围栏标记正则：行首（允许缩进）的三反引号 + 语言标记。 */
const FENCE_OPEN = new RegExp("(?:^|\\n)[ \\t]*```(" + FENCE_LANGS_PATTERN + ")[ \\t]*\\n?", "gi");
const FENCE_CLOSE = "```";

/**
 * 把整段文本按面板围栏切成 text / widget 片段。
 *
 * markdown 渲染路径不依赖它（remark 已经把围栏拆成代码块，见 markdown.tsx），
 * 保留它是为了：① 断言脚本能直接验证围栏语义；② 将来非 markdown 场景
 * （如工具输出、通知正文）复用同一套判定。
 */
export function splitWidgetSegments(text: string): WidgetSegment[] {
  const src = text ?? "";
  const out: WidgetSegment[] = [];
  let cursor = 0;
  FENCE_OPEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCE_OPEN.exec(src)) !== null) {
    const start = match.index;
    const lang = match[1];
    const bodyStart = start + match[0].length;
    if (start > cursor) {
      const chunk = src.slice(cursor, start);
      if (chunk.trim()) out.push({ type: "text", content: chunk });
    }
    const close = src.indexOf(FENCE_CLOSE, bodyStart);
    if (close === -1) {
      // 未闭合：整块当面板残片交给渲染侧（update 阶段）
      const data = parseWidgetFence(lang, src.slice(bodyStart));
      if (data) out.push({ type: "widget", data });
      cursor = src.length;
      break;
    }
    const data = parseWidgetFence(lang, src.slice(bodyStart, close));
    if (data) out.push({ type: "widget", data });
    cursor = close + FENCE_CLOSE.length;
    if (src[cursor] === "\n") cursor += 1;
  }
  if (cursor < src.length) {
    const tail = src.slice(cursor);
    if (tail.trim()) out.push({ type: "text", content: tail });
  }
  return out;
}
