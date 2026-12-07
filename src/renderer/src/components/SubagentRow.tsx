/**
 * 子 agent 进度条（`mpi_subagent` 工具卡下方的附属行）。
 *
 * 为什么不上独立卡片：子 agent 绑父会话的**一轮**，生命周期短（几秒到几分钟），
 * 单独一块面板反而抢占空间。信息分层是：工具卡标题给「派了什么」，
 * 这一行给「现在跑到哪了」，最终结论回到工具卡的结果区。
 *
 * 数据来自 `window.pi.subagents.on`（主进程广播），不经过 store：
 * 它只影响这一张卡，进 store 会让每次进度更新都重建整列消息。
 */

import { useEffect, useState } from "react";
import type { SubagentInfo } from "../lib/types";

/** 人类可读的 token 数（1234 → 1.2k）。 */
function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** 已用时长（秒 → 12s / 3m 20s / 1h 5m）。 */
function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function SubagentRow({
  threadId,
  toolCallId,
  language,
}: {
  threadId: string | undefined;
  /** 父会话里的工具调用 id；用它把广播对回这张卡。 */
  toolCallId: string | undefined;
  language: "en" | "zh";
}) {
  const [info, setInfo] = useState<SubagentInfo | null>(null);

  useEffect(() => {
    const api = window.pi?.subagents;
    if (!api || typeof api.on !== "function" || !threadId || !toolCallId) return;
    return api.on((p) => {
      // 只认本会话 + 本工具调用：同会话可能并行派多个子 agent。
      if (!p || p.threadId !== threadId) return;
      if (p.info?.toolCallId !== toolCallId) return;
      setInfo(p.info);
    });
  }, [threadId, toolCallId]);

  // 运行中才走秒表；结束后用固定耗时，避免继续空转重渲染。
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (info?.status !== "running") return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [info?.status]);

  if (!info) return null;

  const running = info.status === "running";
  const elapsed = Math.max(0, ((info.endedAt ?? now) - info.startedAt) / 1000);
  const elapsedLabel = formatElapsed(elapsed);

  const statusLabel =
    info.status === "running"
      ? language === "zh" ? "运行中" : "running"
      : info.status === "completed"
        ? language === "zh" ? "已完成" : "done"
        : info.status === "aborted"
          ? language === "zh" ? "已中断" : "aborted"
          : language === "zh" ? "失败" : "failed";

  return (
    <div className={`subagent-row state-${info.status}`} role="status">
      <span className={running ? "spinner" : "subagent-dot"} />
      <span className="subagent-agent">{info.agent}</span>
      <span className="subagent-status">{statusLabel}</span>
      {/* 运行中显示「正在做什么」，结束后它已无意义（结果在卡片结果区）。 */}
      {running && info.lastLine ? (
        <span className="subagent-line" title={info.lastLine}>
          {info.lastLine}
        </span>
      ) : null}
      <span className="subagent-meta">
        {info.turns > 0 ? `${info.turns} ${language === "zh" ? "轮" : "turns"} · ` : ""}
        {info.tokens > 0 ? `${formatTokens(info.tokens)} tok · ` : ""}
        {elapsedLabel}
      </span>
    </div>
  );
}
