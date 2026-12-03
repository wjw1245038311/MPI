/**
 * Markdown 解析管线（纯函数，无 store/window 依赖——可被 node 测试直接 import）。
 *
 * 复刻 react-markdown v9 的同步渲染路径：unified(remarkParse → remark 插件 →
 * remarkRehype{allowDangerousHtml} → rehype 插件).runSync → post（raw 兜底 +
 * URL 消毒 + hast-util-to-jsx-runtime）。见 node_modules/react-markdown/lib/
 * index.js 的 Markdown/createProcessor/post。行为等价由构造保证：插件列表与
 * react-markdown 默认选项逐项一致；唯一差异是不传 passNode（我们的组件不用
 * hast node，省一份树引用）——静态输出不受影响。
 *
 * 拆成独立模块的原因：markdown.tsx 的解析缓存需要跨挂载复用管线产物，而
 * markdown.tsx 依赖 store/window 无法在 node 里验证；本模块可被
 * scripts/test-md-pipeline.mjs 直接 import，与 react-markdown 原库对拍。
 */
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { ReactNode } from "react";
import { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import rehypeSlug from "rehype-slug";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { VFile } from "vfile";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import { CODE_LANGUAGE_ALIASES, CODE_LANGUAGE_NAMES, CODE_LANGUAGES } from "./code-languages.ts";
import { remarkTrimAutolinkTrailingUnicode } from "./remark-autolink-trim.ts";
import { rehypeMpiBarePaths } from "./rehype-bare-paths.ts";

// Module-level constants: markdown parsing + highlight.js is the single most
// expensive thing the renderer does. The processor must be created once and
// reused (react-markdown rebuilds it on every render — we don't pay that).
// The trim plugin must run after gfm (it fixes autolink literals gfm produced).
export const REMARK_PLUGINS = [remarkGfm, remarkTrimAutolinkTrailingUnicode];

// rehype-raw enables inline HTML in markdown (READMEs use <table>/<img> for
// screenshot grids). Raw markup can carry event-handler attributes — react-
// markdown v9 does not filter those itself, so strip on* props before render.
function stripEventProps(node: any): void {
  if (!node || typeof node !== "object") return;
  if (node.type === "element" && node.properties) {
    for (const key of Object.keys(node.properties)) {
      if (/^on/i.test(key)) delete node.properties[key];
    }
  }
  if (Array.isArray(node.children)) node.children.forEach(stripEventProps);
}
const rehypeStripEvents = () => (tree: any) => stripEventProps(tree);

export const REHYPE_PLUGINS = [
  // Must run first: turns raw HTML text nodes into real elements so the rest
  // of the pipeline (and our component overrides, e.g. local <img>) sees them.
  rehypeRaw,
  // 正文里的裸路径 → <span data-mpi-path>。必须排在 rehypeRaw 之后：
  // 自定义节点在 raw 之前会被它重整回 text（见 rehype-bare-paths.ts 文件头）。
  rehypeMpiBarePaths,
  rehypeStripEvents,
  // GitHub-style heading ids so in-document anchor links (e.g. the user
  // manual's table of contents) can jump to headings inside the app.
  rehypeSlug,
  [
    rehypeHighlight,
    {
      aliases: CODE_LANGUAGE_ALIASES,
      // Detect unlabeled fenced blocks after checking explicit languages. This
      // makes copied shell/code snippets useful while keeping the subset small.
      detect: true,
      languages: CODE_LANGUAGES,
      subset: CODE_LANGUAGE_NAMES,
    },
  ],
] as any;

const mdProcessor = unified()
  .use(remarkParse)
  .use(REMARK_PLUGINS as any)
  .use(remarkRehype, { allowDangerousHtml: true }) // react-markdown 的默认 remarkRehypeOptions
  .use(REHYPE_PLUGINS as any);

/**
 * URL 消毒（与 react-markdown 的 defaultUrlTransform 同构，但**额外放行本地路径**）。
 *
 * 为什么需要：defaultUrlTransform 只允许 `https?|ircs?|mailto|xmpp` 和「没有协议」的
 * 相对路径，而 Windows 绝对路径 `E:\out\a.png` 会被当成未知协议 `e:` → 清成空串，
 * 渲染出来就是一个空 <img>（「图片显示异常」的另一半原因）。这里对它放行，
 * 真正的文件读取仍由本地 <img> 组件走 IPC（不做网络加载）。
 *
 * 放行范围严格：只剩「盘符路径 / UNC / POSIX 根 / Git Bash 挂载点」，其它一律走默认。
 */
const LOCAL_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\|\/(?:[a-zA-Z]\/|[^\/]))/;

export function sanitizeUrl(value: string): string {
  if (LOCAL_PATH.test(value)) return value;
  return defaultUrlTransform(value);
}

/** post() 复刻：残留 raw 节点转文本 + URL 属性消毒（defaultUrlTransform）+ hast→React。 */
function postMd(tree: any, components: Record<string, unknown>): ReactNode {
  visit(tree, (node: any, index: number | undefined, parent: any) => {
    if (node.type === "raw" && parent && typeof index === "number") {
      // rehype-raw 之后正常不会剩 raw；与 react-markdown 一致地兜底转文本
      parent.children[index] = { type: "text", value: node.value };
      return index as any;
    }
    if (node.type === "element" && node.properties) {
      for (const key in urlAttributes) {
        const test = (urlAttributes as Record<string, string[] | null>)[key];
        if (Object.hasOwn(urlAttributes, key) && Object.hasOwn(node.properties, key)) {
          if (test === null || test.includes(node.tagName)) {
            // 默认实现只用第一个参数（类型也只声明一个）；本地路径单独放行。
            node.properties[key] = sanitizeUrl(String(node.properties[key] || ""));
          }
        }
      }
    }
  });
  return toJsxRuntime(tree as any, {
    Fragment,
    components: components as any,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    // 不传 passNode：我们的组件不用 hast node，省一份树引用
  }) as ReactNode;
}

/** 同步渲染 markdown → React 元素树（= react-markdown v9 Markdown 组件的内部路径）。 */
export function renderMd(src: string, components: Record<string, unknown>): ReactNode {
  const file = new VFile();
  file.value = src;
  return postMd(mdProcessor.runSync(mdProcessor.parse(file), file) as any, components);
}
