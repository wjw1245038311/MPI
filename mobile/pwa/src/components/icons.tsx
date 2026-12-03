import type { SVGProps } from "react";

/**
 * 图标与桌面端 `src/renderer/src/components/icons.tsx` 保持同一风格：
 * 24 viewBox、stroke=currentColor、strokeWidth 1.7、圆头圆角、尺寸由 size 给。
 * 手机端不 import 渲染层代码（两套构建互不依赖），只挑用得到的几个。
 */
type P = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 16, ...rest }: P) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...rest,
  };
}

export const Phone = (p: P) => (
  <svg {...base(p)}>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M11 18.5h2" />
  </svg>
);

export const ChevronRight = (p: P) => (
  <svg {...base(p)}>
    <path d="m9 5 7 7-7 7" />
  </svg>
);

export const Plus = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

/**
 * 新建会话：虚线对话气泡（用户给的目标形状就是一个 dashed 气泡 + 左下小尾巴）。
 * 虚线在语义上正好：一个还没有内容的会话。
 * dasharray 按 24 viewBox 调：一段墨 ≈2.9、一段空 ≈2.4，16px 下能分辨出是虚线而不是缺笔画。
 */
/** 项目目录（顶栏标题右边的路径徒章用，与桌面端 .chat-head-folder 的 Folder 同一图形）。 */
export const Folder = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l1.8 2.2h9A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
  </svg>
);

/** 交接新对话：文档 + 向右箭头（语义是「写一份交接文档，再开新会话」）。 */
export const Handoff = (p: P) => (
  <svg {...base(p)}>
    <path d="M13 4H7a1.8 1.8 0 0 0-1.8 1.8v12.4A1.8 1.8 0 0 0 7 20h2.2" />
    <path d="M13 4l4 4v3" />
    <path d="M13 4.8h3.2L17 8" />
    <path d="M14.5 15.5h6M18 12.5l3 3-3 3" />
  </svg>
);

export const NewChat = (p: P) => (
  <svg {...base(p)}>
    <path
      strokeDasharray="2.9 2.4"
      d="M20.5 14.6a2.4 2.4 0 0 1-2.4 2.4H7.9L3.5 21V5.4A2.4 2.4 0 0 1 5.9 3h12.2a2.4 2.4 0 0 1 2.4 2.4z"
    />
  </svg>
);

export const Refresh = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 11a8 8 0 1 0-2.3 5.7" />
    <path d="M20 5v6h-6" />
  </svg>
);

export const QrCode = (p: P) => (
  <svg {...base(p)}>
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <path d="M14 14h3v3h-3zM20 14v2M20 20h1M14 20h3" />
  </svg>
);

export const Chat = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3Z" />
  </svg>
);

export const Send = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 12 20 4l-8 16-2-6Z" />
    <path d="m10 14 4-4" />
  </svg>
);

export const Stop = (p: P) => (
  <svg {...base(p)}>
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);

export const Check = (p: P) => (
  <svg {...base(p)}>
    <path d="m4 12.5 5 5L20 6.5" />
  </svg>
);

export const Close = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

/** 置顶标记：与桌面端 icons.tsx 的 Pin 同一形状（侧栏会话行用）。 */
export const Pin = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 4h10" />
    <path d="M9.5 4v5l-2 4h9l-2-4V4" />
    <path d="M12 13v7" />
  </svg>
);

/** 展开/收起用的下三角（面板头部）。 */
export const ChevronDown = (p: P) => (
  <svg {...base(p)}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

/** 复制（面板操作行）。 */
export const Copy = (p: P) => (
  <svg {...base(p)}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </svg>
);
