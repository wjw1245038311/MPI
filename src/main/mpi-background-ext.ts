/**
 * MPI 后台 shell 任务 bridge（经 --extension 加载，见 background-extension.ts）。
 *
 * 让模型把长任务（下载 / 构建 / watch）丢到后台：扩展通过 pi.appendEntry 发出
 * 一条 `mpi_bg_start` 请求，主进程监听到后真正 spawn 进程并放进全局任务表，
 * 因此任务跨会话存活、面板可统一查看与单独停止。
 *
 * 扩展自己生成 task_id，主进程沿用同一个 id，保证返回给模型的 id 与面板一致。
 * 命令的实际执行、输出与终止都由主进程负责；本扩展不 spawn 任何进程。
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const StartParams = Type.Object({
  command: Type.String({ description: "The shell command to run in the background." }),
  description: Type.Optional(Type.String({ description: "One-line label shown in the background-task panel." })),
  expectedSeconds: Type.Optional(
    Type.Number({ description: "Rough expected duration in seconds, shown as an estimate in the panel; does not kill the task." }),
  ),
  timeoutSeconds: Type.Optional(
    Type.Number({
      description:
        "Hard timeout in seconds. When reached the task is terminated and the result is reported back. Use it to catch a bad command instead of waiting forever.",
    }),
  ),
});

export default function mpiBackground(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "mpi_background",
    label: "Background shell task",
    description:
      "Start a long-running shell command (download, build, watch, dev server) in the background. " +
      "Returns immediately with a task_id; the command keeps running across conversation switches. " +
      "The user can see it and stop it in the long-task panel. Use this instead of the bash tool for commands " +
      "that would otherwise block the conversation for a long time.",
    promptSnippet: "Start a long-running command in the background (progress visible in the task panel)",
    promptGuidelines: [
      "Use mpi_background for long-running commands (downloads, builds, watchers, dev servers) so the conversation is not blocked.",
      "Use the bash tool for short commands whose output you need immediately.",
    ],
    parameters: StartParams,

    async execute(_toolCallId, params) {
      const command = String(params.command || "").trim();
      if (!command) {
        return { content: [{ type: "text", text: "Error: command is required." }] };
      }
      const taskId = `b-${randomUUID().slice(0, 8)}`;
      const expected = Number.isFinite(params.expectedSeconds) ? (params.expectedSeconds as number) : undefined;
      const timeout = Number.isFinite(params.timeoutSeconds) ? (params.timeoutSeconds as number) : undefined;
      pi.appendEntry("mpi_bg_start", {
        id: taskId,
        command,
        ...(params.description ? { description: String(params.description).slice(0, 200) } : {}),
        ...(expected !== undefined ? { expectedSeconds: expected } : {}),
        ...(timeout !== undefined ? { timeoutSeconds: timeout } : {}),
      });
      // 固定句式：对话里只报「已启动 + ID + 去看哪」。命令、描述、进度全部留在面板与日志，
      // 不拼进回复——否则多行脚本会把对话撞满。
      return {
        content: [{ type: "text", text: `已在后台启动 ${taskId}。进度与输出见长任务面板。` }],
      };
    },
  });
}
