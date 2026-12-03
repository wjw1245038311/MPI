import { memo, createContext, useContext, useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import { renderMd } from "./md-pipeline";
import { useStore } from "../store";
import { WidgetPanel } from "../components/WidgetPanel";
import { FileTypeIcon } from "../components/FileTypeIcon";
import { fileCategory } from "../../../shared/file-kind";
import { isWidgetFenceLang, parseWidgetFence } from "../../../shared/widget-fence";
import {
  detectChatPath,
  extractPurePath,
  isAbsoluteChatPath,
  lineRangeSuffix,
  resolveChatPath,
  trimPathPunctuation,
  truncateChatPath,
} from "./chat-path.ts";
import { lookupPathKind, peekPathKind, type PathTargetKind } from "./path-exists.ts";

function extractText(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (typeof node === "object" && "props" in (node as any)) return extractText((node as any).props?.children);
  return "";
}

function CodeBlock({ className, children }: { className?: string; children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const language = useStore((s) => s.config?.language || "en");
  const lang = (className || "").match(/language-([\w-]+)/)?.[1] || "";
  const text = extractText(children);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="code-block">
      <div className="code-block-bar">
        <span className="code-block-lang">{lang || "code"}</span>
        <button className="code-copy" onClick={copy} title={language === "zh" ? "复制" : "Copy"}>
          {copied ? (language === "zh" ? "已复制" : "Copied") : language === "zh" ? "复制" : "Copy"}
        </button>
      </div>
      <pre>
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

// --- Mermaid diagrams -------------------------------------------------------
// ```mermaid fences render as SVG via the mermaid package — lazy-loaded so its
// ~400KB chunk only downloads when a diagram is actually present on screen.
let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;
function loadMermaid() {
  if (!mermaidModulePromise) mermaidModulePromise = import("mermaid");
  return mermaidModulePromise;
}

let mermaidSeq = 0;
let mermaidInitializedTheme: string | null = null;

function MermaidDiagram({ code }: { code: string }) {
  const themePref = useStore((s) => s.config?.theme || "light");
  // Mirror App.tsx's resolution (config.theme; system → prefers-color-scheme).
  const [resolved, setResolved] = useState<"dark" | "light">(() =>
    themePref === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : (themePref as "dark" | "light"),
  );
  useEffect(() => {
    if (themePref !== "system") {
      setResolved(themePref);
      return;
    }
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolved(m.matches ? "dark" : "light");
    onChange();
    m.addEventListener?.("change", onChange);
    return () => m.removeEventListener?.("change", onChange);
  }, [themePref]);

  const [state, setState] = useState<{ status: "loading" | "ok" | "error"; svg?: string }>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id = `mpi-mermaid-${++mermaidSeq}`;
      try {
        const mermaid = (await loadMermaid()).default;
        if (mermaidInitializedTheme !== resolved) {
          // securityLevel strict sanitizes html labels — content may come from
          // agent output, so keep the default-safe setting.
          // suppressErrorRendering: without it, v12 draws its own giant red
          // “Syntax error” bomb SVG into a temp div in document.body on failed
          // renders and leaves that div behind (stray graphic at the window's
          // bottom-left) instead of throwing — we want our graceful raw-code
          // fallback below, so make render() throw on parse/draw errors.
          mermaid.initialize({
            startOnLoad: false,
            theme: resolved === "dark" ? "dark" : "default",
            securityLevel: "strict",
            suppressErrorRendering: true,
          });
          mermaidInitializedTheme = resolved;
        }
        const { svg } = await mermaid.render(id, code);
        if (alive) setState({ status: "ok", svg });
      } catch {
        // Defensive cleanup: a failed render can leave mermaid's temp container
        // (#d{id} / #i{id}) with an error graphic in document.body.
        for (const sel of [`#d${id}`, `#i${id}`]) {
          try {
            document.querySelector(sel)?.remove();
          } catch {
            /* ignore */
          }
        }
        if (alive) setState({ status: "error" });
      }
    })();
    return () => {
      alive = false;
    };
  }, [code, resolved]);

  const language = useStore((s) => s.config?.language || "en");
  if (state.status === "ok") {
    return <div className="mermaid-diagram" dangerouslySetInnerHTML={{ __html: state.svg! }} />;
  }
  if (state.status === "error") {
    return (
      <>
        <CodeBlock className="language-mermaid">{code}</CodeBlock>
        <div className="mermaid-error">
          {language === "zh" ? "Mermaid 语法错误，已显示原始代码。" : "Mermaid syntax error — showing raw code."}
        </div>
      </>
    );
  }
  return (
    <div className="code-block">
      <div className="code-block-bar">
        <span className="code-block-lang">mermaid</span>
        <span className="spinner" />
      </div>
    </div>
  );
}

// 解析管线（插件列表 + processor + post）在 ./md-pipeline.ts——纯函数模块，
// 可被 node 测试直接 import 与 react-markdown 原库对拍。
// --- Local file link resolution (markdown previews of on-disk files) -------
// Relative links in a rendered .md should open the target file in the preview
// panel, not as a web page. Resolution order: directory of the md file first,
// then the project root (covers "repo-relative" links like the user manual's).
const platformSep = (): string => (/Win/.test(navigator.platform || "") ? "\\" : "/");

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Join a base dir with a relative path, resolving . / .. segments. */
function joinPath(base: string, rel: string): string {
  const parts = normalizeSlashes(base).split("/").filter(Boolean);
  for (const seg of normalizeSlashes(rel).split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      // Never pop past a Windows drive root (e:/) or POSIX root (/).
      const last = parts[parts.length - 1];
      if (last && !/^[a-zA-Z]:$/.test(last)) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join("/");
}

/** Directory containing the rendered md file (null when not rendering a file). */
function dirOfFile(p: string | null | undefined): string | null {
  if (!p) return null;
  const parts = normalizeSlashes(p).split("/");
  parts.pop();
  return parts.join("/") || "/";
}

/** Candidate absolute paths for a local-file href, in resolution order:
 *  the md file's own directory first, then the project root. */
function localLinkCandidates(href: string, mdFileDir?: string | null, projectRoot?: string | null): string[] {
  const clean = (href.split("#")[0] || "").split("?")[0];
  if (!clean) return [];
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    /* malformed % sequence — use the raw value */
  }
  // Windows 盘符 / UNC / POSIX 根 / Git Bash 挂载点都算绝对：本地图片常见 `E:\out\a.png`
  // 与 `/e/out/a.png` 两种写法，后者必须能转回盘符路径才能读。
  const isAbsolute = /^[a-zA-Z]:[\\/]/.test(decoded) || decoded.startsWith("/");
  if (isAbsolute) return [normalizeSlashes(decoded)];
  const out: string[] = [];
  for (const dir of [mdFileDir, projectRoot]) {
    if (!dir) continue;
    const candidate = joinPath(dir, decoded);
    if (!out.some((c) => c.toLowerCase() === candidate.toLowerCase())) out.push(candidate);
  }
  return out;
}

function makeAnchorComponent(fileBasePath?: string | null, projectRoot?: string | null) {
  return function Anchor({ href, children, ...rest }: any) {
    // 对话里的 md 没有 fileBasePath：基准用 PathLinkContext 的会话 cwd，
    // 否则相对链接（`[文档](./docs/a.md)`）会走浏览器默认行为、什么也不发生。
    const ctx = useContext(PathLinkContext);
    const mdFileDir = dirOfFile(fileBasePath) ?? ctx?.baseDir ?? null;
    const root = projectRoot ?? ctx?.projectRoot ?? null;
    // Fragment links (#anchor) jump to headings inside the app instead of
    // opening a new window; everything else keeps target="_blank".
    const isFragment = typeof href === "string" && href.length > 1 && href.startsWith("#");
    return (
      <a
        href={href}
        {...rest}
        target={isFragment ? undefined : "_blank"}
        rel="noreferrer noopener"
        onClick={(e) => {
          if (!href || typeof href !== "string") return;
          if (/^https?:/i.test(href)) {
            e.preventDefault();
            window.open(href, "_blank");
            return;
          }
          if (isFragment) {
            e.preventDefault();
            // react-markdown percent-encodes non-ASCII in hrefs (#1-%E8%AE%A4…)
            // while rehype-slug keeps heading ids raw — decode before lookup.
            let id = href.slice(1);
            try {
              id = decodeURIComponent(id);
            } catch {
              /* malformed % sequence — fall back to the raw value */
            }
            const el = document.getElementById(id);
            if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
            return;
          }
          // Other schemes (mailto:, tel:) keep the default browser behaviour.
          if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
          // Local file link — only meaningful when rendering an on-disk md
          // file; in chat messages there is no base dir, so leave as-is.
          const candidates = localLinkCandidates(href, mdFileDir, root);
          if (!candidates.length) return;
          e.preventDefault();
          void (async () => {
            for (const candidate of candidates) {
              try {
                if (await window.pi.app.fileExists(candidate)) {
                  const sep = platformSep();
                  const abs = normalizeSlashes(candidate).split("/").join(sep);
                  useStore.getState().openPreview(abs, root ?? undefined);
                  return;
                }
              } catch {
                /* keep trying the next candidate */
              }
            }
            const zh = (useStore.getState().config?.language || "en") === "zh";
            useStore.getState().pushToast(
              "error",
              zh
                ? `文件不存在：${candidates[0].split("/").pop()}`
                : `File not found: ${candidates[0].split("/").pop()}`,
            );
          })();
        }}
      >
        {children}
      </a>
    );
  };
}

// --- Local images in markdown previews -------------------------------------
// Relative ![](img/x.png) refs resolve against the md file's directory (then
// project root), are read via IPC and inlined as data URLs — the renderer is
// served from http://(dev)/the app protocol, so a bare relative src would 404.
const mdImageDataCache = new Map<string, string>(); // path → data URL
const MD_IMAGE_CACHE_MAX = 40;

function LocalImage({
  src,
  alt,
  width,
  height,
  fileBasePath,
  projectRoot,
}: {
  src?: string;
  alt?: string;
  /** Raw-HTML <img width="100%"> support (README screenshot tables). */
  width?: string | number;
  height?: string | number;
  fileBasePath: string | null;
  projectRoot?: string | null;
}) {
  const hasSrc = typeof src === "string" && src.length > 0;
  const isRemote = hasSrc && /^(https?:|data:|blob:)/i.test(src);
  // 基准目录：读磁盘 md 时是文件所在目录，对话里是会话 cwd（来自 PathLinkContext）。
  const ctx = useContext(PathLinkContext);
  const mdFileDir = dirOfFile(fileBasePath) ?? ctx?.baseDir ?? null;
  const root = projectRoot ?? ctx?.projectRoot ?? null;
  const candidates = useMemo(
    () => (hasSrc && !isRemote ? localLinkCandidates(src!, mdFileDir, root) : []),
    [src, hasSrc, isRemote, mdFileDir, root],
  );
  // Synchronous cache check so re-renders don't flash an empty box.
  const [dataUrl, setDataUrl] = useState<string | null>(() => {
    for (const c of candidates) {
      const hit = mdImageDataCache.get(c);
      if (hit) return hit;
    }
    return null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!candidates.length || dataUrl) return;
    let alive = true;
    void (async () => {
      for (const candidate of candidates) {
        if (mdImageDataCache.has(candidate)) continue;
        try {
          const img = await window.pi.app.readImageForMd?.(candidate);
          if (!img) continue; // missing / too big / not an image — try next
          const url = `data:${img.mime};base64,${img.base64}`;
          mdImageDataCache.set(candidate, url);
          if (mdImageDataCache.size > MD_IMAGE_CACHE_MAX) {
            // FIFO eviction — Map preserves insertion order.
            const first = mdImageDataCache.keys().next().value;
            if (first !== undefined) mdImageDataCache.delete(first);
          }
          if (alive) setDataUrl(url);
          return;
        } catch {
          /* try the next candidate */
        }
      }
      if (alive && !dataUrl) setFailed(true);
    })();
    return () => {
      alive = false;
    };
  }, [candidates, dataUrl]);

  if (isRemote || !hasSrc)
    return <img className="md-img" src={src} alt={alt || ""} width={width} height={height} />;
  if (dataUrl) return <img className="md-img" src={dataUrl} alt={alt || ""} width={width} height={height} />;
  if (failed) {
    const zh = (useStore.getState().config?.language || "en") === "zh";
    const name = (src || "").split(/[\\/]/).pop() || "";
    return (
      <div className="md-img-missing" title={src}>
        {alt ? `${alt}（${zh ? "图片加载失败" : "image failed to load"}）` : zh ? `图片不存在：${name}` : `Image not found: ${name}`}
      </div>
    );
  }
  return <img className="md-img md-img-loading" alt={alt || ""} />;
}

function makeImgComponent(fileBasePath?: string | null, projectRoot?: string | null) {
  return function Img({ src, alt, width, height }: any) {
    // 没有 fileBasePath（对话里的 md）时，相对图片仍可解析 —— 基准是 PathLinkContext
    // 里的会话 cwd（下面的 LocalImage 读 context）。绝对本地路径（E:\… / /e/…）
    // 不走 <img src>，因为渲染层是 http 源，浏览器不会为本机文件发请求。
    return (
      <LocalImage
        src={src}
        alt={alt}
        width={width}
        height={height}
        fileBasePath={fileBasePath ?? null}
        projectRoot={projectRoot ?? undefined}
      />
    );
  };
}

// --- 对话内 HTML 面板 ---------------------------------------------------------
// 围栏解析在 ./widget-fence.ts（纯函数，可单测）；沙箱与协议见 docs/MESSAGE-WIDGET-PLAN.md。
//
// 流式判定：Markdown 的 noCache 就是「这份文本还在变」的信号，正好对应面板的
// update（只 patch DOM、不跑脚本）与 finalize（重建 + 按序跑脚本）两阶段。
// 用 context 传递而不进组件参数：MD_COMPONENTS 与缓存元素树是跨实例共享的，
// 把 streaming 烘进去会让首发流式的内容卡在 streaming 状态。
const WidgetStreamingContext = createContext(false);

function WidgetFenceBlock({ lang, code }: { lang: string; code: string }) {
  const streaming = useContext(WidgetStreamingContext);
  const parsed = useMemo(() => parseWidgetFence(lang, code), [lang, code]);
  // 解析不出可渲染内容（如 show_widget 还没写到 widget_code）时保留代码块，
  // 让用户至少能看到模型正在写什么。
  if (!parsed || (!parsed.html && !streaming)) {
    return <CodeBlock className={`language-${lang}`}>{code}</CodeBlock>;
  }
  // 会话 id 从 store 取：Markdown 组件不接收它（会污染解析缓存的 key 维度），
  // 但面板回填输入框时必须知道自己在哪条会话里，否则会写进别的草稿。
  const threadId = useStore((s) => s.activeThreadId);
  return <WidgetPanel data={parsed} streaming={streaming || undefined} threadId={threadId ?? undefined} />;
}

// --- 路径点击（行内代码 + 正文裸路径）--------------------------------------
//
// 为什么走 context 而不是组件 props：`MD_COMPONENTS` 与缓存下来的元素树是**跨实例
// 共享**的（切会话免重解析，见下方的解析缓存），把 cwd 烘进组件会让不同会话复用
// 同一棵缓存树 —— 路径按错的目录拼。context 在渲染时才展开，缓存树保持中立。
//
// 谁提供：对话里是 Chat.tsx（会话 cwd）；只有读磁盘 md 的预览栏才给 fileBasePath。
interface PathLinkContextValue {
  /** 相对路径的基准目录；null = 不处理相对路径（只用绝对路径）。 */
  baseDir: string | null;
  /** 预览栏的 md 文件路径（相对链接先按它所在目录找）。 */
  fileBasePath: string | null;
  projectRoot: string | null;
}

const PathLinkContext = createContext<PathLinkContextValue | null>(null);

const PathLinkProvider = PathLinkContext.Provider;

// --- 正文里的裸路径（rehype-bare-paths.ts 切出来的 span）-------------------
//
// 切分只是「候选」；**存在才变链接**（P2-7 的硬要求）。判定用的基准目录来自上面的
// PathLinkContext，存在性交给 path-exists（合批 + 缓存）。没基准目录时只认绝对路径。

/** 相对路径的基准目录：读磁盘 md 时优先文件所在目录，否则用会话 cwd。 */
function baseDirOf(ctx: PathLinkContextValue | null): string | null {
  if (!ctx) return null;
  if (ctx.fileBasePath) return dirOfFile(ctx.fileBasePath);
  return ctx.baseDir;
}

function absPathFor(raw: string, ctx: PathLinkContextValue | null): string {
  const pure = extractPurePath(trimPathPunctuation(raw));
  if (!pure) return "";
  const base = isAbsoluteChatPath(pure) ? null : baseDirOf(ctx);
  return resolveChatPath(pure, base);
}

function BarePathLink({ path }: { path: string }) {
  const ctx = useContext(PathLinkContext);
  const language = useStore((s) => s.config?.language || "en");
  const zh = language === "zh";
  const abs = useMemo(() => absPathFor(path, ctx), [path, ctx]);
  const [kind, setKind] = useState<PathTargetKind | null | undefined>(() => peekPathKind(abs));

  useEffect(() => {
    if (!abs) return;
    const known = peekPathKind(abs);
    if (known !== undefined) {
      setKind(known);
      return;
    }
    let alive = true;
    void lookupPathKind(abs).then((hit) => {
      if (alive) setKind(hit);
    });
    return () => {
      alive = false;
    };
  }, [abs]);

  // 还不知道 / 查过不存在 → 原文。这是「不许乱变蓝」的兜底。
  if (!abs || !kind) return <>{path}</>;

  return (
    <PathChip
      abs={abs}
      display={path}
      kind={kind}
      zh={zh}
      onOpen={() => openResolvedPath(abs, kind, ctx)}
    />
  );
}

/** 路径打开的单一入口（行内代码与正文裸路径共用）。目录走资源管理器。 */
function openResolvedPath(abs: string, kind: PathTargetKind, ctx: PathLinkContextValue | null): void {
  if (kind === "dir") {
    void window.pi.app.openFolderInExplorer(abs).catch(() => {});
    return;
  }
  const root = ctx?.projectRoot ?? baseDirOf(ctx) ?? undefined;
  void useStore.getState().openPreview(abs, root);
}

function PathChip({
  abs,
  display,
  kind,
  zh,
  onOpen,
  inline = false,
}: {
  abs: string;
  display: string;
  kind: PathTargetKind;
  zh: boolean;
  onOpen: () => void;
  inline?: boolean;
}) {
  return (
    <button
      type="button"
      className={`md-path${inline ? " md-path-inline" : ""} md-path-${kind}`}
      title={`${zh ? "打开" : "Open"}：${abs}`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onOpen();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void window.pi.app.showFileContextMenu(abs, { copyPath: true });
      }}
    >
      <FileTypeIcon
        isDir={kind === "dir"}
        cat={kind === "dir" ? undefined : fileCategory(display)}
        size={12}
        variant="line"
      />
      <span className="md-path-text">{truncateChatPath(display)}</span>
    </button>
  );
}

/**
 * 行内代码：可能是路径（`E:\out\a.pptx`、`src/a.ts#L12`）。
 *
 * 与正文裸路径的区别：这里**不查磁盘**。反引号是作者显式标的「标识」，把它链接化
 * 是显式语义；文件不在时由预览栏自己报「File not found」，而不是把用户写的东西
 * 默认成普通文本。
 */
function InlineCodePath({ raw, children, ...rest }: { raw: string; children?: ReactNode; [key: string]: unknown }) {
  const ctx = useContext(PathLinkContext);
  const language = useStore((s) => s.config?.language || "en");
  const detected = useMemo(() => detectChatPath(raw), [raw]);
  if (!detected.isPath || detected.kind === "symbol") {
    return (
      <code className="inline-code" {...rest}>
        {children}
      </code>
    );
  }
  const abs = absPathFor(raw, ctx);
  if (!abs) {
    return (
      <code className="inline-code" {...rest}>
        {children}
      </code>
    );
  }
  return (
    <PathChip
      abs={abs}
      display={`${detected.purePath}${lineRangeSuffix(detected.range)}`}
      kind={detected.kind === "directory" ? "dir" : "file"}
      zh={language === "zh"}
      inline
      onOpen={() => openResolvedPath(abs, detected.kind === "directory" ? "dir" : "file", ctx)}
    />
  );
}

const MD_COMPONENTS = {
  pre: ({ children }: any) => <>{children}</>,
  code: ({ className, children, ...rest }: any) => {
    const isBlock = /hljs|language-/.test(className || "") || extractText(children).includes("\n");
    if (isBlock) {
      const lang = (className || "").match(/language-([\w-]+)/)?.[1] || "";
      // 对话内 HTML 面板（docs/MESSAGE-WIDGET-PLAN.md）：围栏语法见 lib/widget-fence.ts。
      // 放在 mermaid 之前判，两者互斥（语言标记不同）。
      if (isWidgetFenceLang(lang)) return <WidgetFenceBlock lang={lang} code={extractText(children)} />;
      if (/language-mermaid/i.test(className || "")) {
        return <MermaidDiagram code={extractText(children)} />;
      }
      return <CodeBlock className={className}>{children}</CodeBlock>;
    }
    // 行内代码：可能是路径（`E:\out\a.pptx`、`src/a.ts#L12`）。
    // 这里的判定**不查磁盘**：模型用反引号标出的是一个「标识」，把它当路径链接化
    // 是显式语义；文件不在时点击给 toast，而不是把用户写的东西变成普通文本。
    return (
      <InlineCodePath raw={extractText(children)} {...rest}>
        {children}
      </InlineCodePath>
    );
  },
  table: ({ children }: any) => (
    <div className="md-table-wrap">
      <table>{children}</table>
    </div>
  ),
  /** 正文里的裸路径候选（rehype-bare-paths.ts 切出来的 `span[data-mpi-path]`）。 */
  span: ({ children, ...rest }: any) => {
    const candidate = rest["data-mpi-path"];
    if (typeof candidate === "string" && candidate) return <BarePathLink path={candidate} />;
    return <span {...rest}>{children}</span>;
  },
};

// --- Parse cache（切换会话重挂载免重复解析）---------------------------------
// 切换线程会卸载/重挂整条消息列表；没有缓存时每次切换都要对每个块重跑完整
// remark/rehype 管线（highlight.js 最重）——这是「切长会话慢」的主因。
// renderMd（./md-pipeline.ts，复刻 react-markdown v9 同步路径）的产物元素树是
// (text, fileBasePath, projectRoot) 的纯函数，按此缓存、跨挂载复用。

// components 按 (fileBasePath, projectRoot) 共享：缓存的元素树引用这些函数，
// identity 必须跨实例稳定（原实现是每实例 useMemo，效果相同但不共享）。
const mdComponentsCache = new Map<string, Record<string, unknown>>();
function getMdComponents(fileBasePath?: string | null, projectRoot?: string | null): Record<string, unknown> {
  const prefix = `${fileBasePath ?? ""}\u0001${projectRoot ?? ""}`;
  let c = mdComponentsCache.get(prefix);
  if (!c) {
    c = {
      ...MD_COMPONENTS,
      a: makeAnchorComponent(fileBasePath ?? undefined, projectRoot ?? undefined),
      img: makeImgComponent(fileBasePath ?? undefined, projectRoot ?? undefined),
    };
    if (mdComponentsCache.size >= 32) mdComponentsCache.clear(); // 前缀很少，简单重置封顶
    mdComponentsCache.set(prefix, c);
  }
  return c;
}

// LRU：外层 prefix → 内层 src → {len, node}；按缓存源文本总字节数封顶。
// 元素树比源文本重（约一个数量级），2MB 源 ≈ 可容纳数个长会话的热工作集。
const MD_PARSE_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const mdParseCache = new Map<string, Map<string, { len: number; node: ReactNode }>>();
let mdParseCacheBytes = 0;

function cachedRenderMd(src: string, prefix: string, components: Record<string, unknown>): ReactNode {
  let inner = mdParseCache.get(prefix);
  if (inner) {
    const hit = inner.get(src);
    if (hit) {
      // LRU touch：移到末尾（内层 + 外层）
      inner.delete(src);
      inner.set(src, hit);
      mdParseCache.delete(prefix);
      mdParseCache.set(prefix, inner);
      return hit.node;
    }
  } else {
    inner = new Map();
    mdParseCache.set(prefix, inner);
  }
  const node = renderMd(src, components);
  inner.set(src, { len: src.length, node });
  mdParseCacheBytes += src.length;
  while (mdParseCacheBytes > MD_PARSE_CACHE_MAX_BYTES) {
    // 从最旧的前缀里逐条淘汰（跨前缀近似 LRU，足够当内存护栏）
    const oldestPrefix = mdParseCache.keys().next();
    if (oldestPrefix.done) break;
    const oldestInner = mdParseCache.get(oldestPrefix.value)!;
    const oldestSrc = oldestInner.keys().next();
    if (oldestSrc.done) {
      mdParseCache.delete(oldestPrefix.value);
      continue;
    }
    const entry = oldestInner.get(oldestSrc.value)!;
    oldestInner.delete(oldestSrc.value);
    mdParseCacheBytes -= entry.len;
    if (!oldestInner.size) mdParseCache.delete(oldestPrefix.value);
  }
  return node;
}

export const Markdown = memo(
  function Markdown({
    text,
    containerRef,
    fileBasePath,
    projectRoot,
    cwd,
    noCache,
  }: {
    text: string;
    containerRef?: Ref<HTMLDivElement>;
    /** Absolute path of the on-disk .md being rendered (preview panel only) —
     *  enables relative links to open local files. */
    fileBasePath?: string | null;
    projectRoot?: string | null;
    /** 会话工作目录：相对路径用它拼绝对路径（对话里的产物路径、相对链接、
     *  相对图片都靠它）。不传 = 只认绝对路径。 */
    cwd?: string | null;
    /** 流式内容每个 tick 都在变：不入缓存，避免中间态挤掉已定稿条目。 */
    noCache?: boolean;
  }) {
    const src = text || "";
    const node = useMemo(() => {
      const components = getMdComponents(fileBasePath ?? undefined, projectRoot ?? undefined);
      if (noCache) return renderMd(src, components);
      return cachedRenderMd(src, `${fileBasePath ?? ""}\u0001${projectRoot ?? ""}`, components);
    }, [src, fileBasePath, projectRoot, noCache]);
    // 路径上下文（不进 memo 依赖：解析后的元素树是 context 无关的，只在渲染时读）
    const pathContext = useMemo<PathLinkContextValue>(
      () => ({ baseDir: cwd ?? null, fileBasePath: fileBasePath ?? null, projectRoot: projectRoot ?? null }),
      [cwd, fileBasePath, projectRoot],
    );
    // noCache 同时当作「内容还在流式」的信号，供对话内面板区分 update/finalize。
    return (
      <PathLinkProvider value={pathContext}>
        <div className="md" ref={containerRef}>
          <WidgetStreamingContext.Provider value={!!noCache}>{node}</WidgetStreamingContext.Provider>
        </div>
      </PathLinkProvider>
    );
  },
);
