/**
 * MPI subagent bridge（经 --extension 加载，见 subagent-extension.ts）。
 *
 * 让模型把一段任务分派给独立的子 agent：子 agent 在自己的上下文里跑完，
 * 只把最终结论回传。工具本身不 spawn 任何进程——和 mpi_background 一样，
 * 它通过 pi.appendEntry 发一条 `mpi_task_dispatch` 请求，由主进程真正 spawn。
 *
 * 嵌套防护：主进程 spawn 子 agent 时会设 MPI_SUBAGENT_DEPTH=1，
 * 此时本扩展**不注册工具**，避免子 agent 递归 spawn 耗尽内存。
 */

import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const DispatchParams = Type.Object({
  task: Type.String({ description: "What the subagent should accomplish. Be specific and self-contained." }),
  agent: Type.Optional(
    Type.String({ description: "Subagent profile name (e.g. scout, reviewer). Omit for a general-purpose agent." }),
  ),
  tools: Type.Optional(
    Type.Array(Type.String(), { description: "Restrict the subagent to these tool names. Omit to inherit defaults." }),
  ),
  model: Type.Optional(
    Type.String({ description: "Model for the subagent as provider/modelId. Omit to inherit the current model." }),
  ),
});

export default function mpiSubagent(pi: ExtensionAPI): void {
  // 嵌套防护：子 agent 进程里不注册本工具。
  if (String(process.env.MPI_SUBAGENT_DEPTH || "0") !== "0") return;

  // 工具开关：主进程按配置传 MPI_SUBAGENT_ENABLED=1。
  // 默认（未设/为 0）**不注册** —— 不注册 = 不进 tool schema = 每轮零上下文成本。
  // 这是刻意选择：依赖模型自己判断「何时该委派」不可靠，而工具描述是每轮都要付的固定开销。
  if (String(process.env.MPI_SUBAGENT_ENABLED || "0") !== "1") return;

  pi.registerTool({
    name: "mpi_subagent",
    label: "Delegate to subagent",
    description:
      "Delegate a self-contained task to a subagent that runs in its own isolated context and returns only its final answer. " +
      "Use it for research/analysis that would otherwise flood the main conversation with intermediate steps. " +
      "Each subagent costs roughly 25 seconds of startup before it does any work, so it only pays off for tasks that " +
      "would otherwise take minutes or produce a lot of output you do not need. " +
      "The subagent inherits this thread's permission level and cannot ask the user for approval, so write operations that " +
      "need confirmation will be refused there — do writes in the main conversation instead.",
    promptSnippet: "Delegate a self-contained task to a subagent with an isolated context (slow to start)",
    promptGuidelines: [
      "Use mpi_subagent when a task would produce a lot of intermediate output you don't need in this conversation.",
      "Do NOT use it for quick lookups or anything finishable in under a minute yourself — a subagent needs about 25 seconds just to start, which costs more than doing the work inline.",
      "Write the task so it is fully self-contained: the subagent cannot see this conversation.",
      "Do not delegate work that requires user approval (file writes under sandbox/strict) — those will be refused.",
    ],
    parameters: DispatchParams,

    async execute(toolCallId, params) {
      const task = String(params.task || "").trim();
      if (!task) {
        return { content: [{ type: "text", text: "Error: task is required." }] };
      }
      const id = `sa-${randomUUID().slice(0, 8)}`;
      // 与 mpi_background 同一模式：只发请求，主进程负责真正 spawn。
      pi.appendEntry("mpi_task_dispatch", {
        id,
        toolCallId,
        task,
        ...(params.agent ? { agent: String(params.agent) } : {}),
        ...(Array.isArray(params.tools) && params.tools.length ? { tools: params.tools.map(String) } : {}),
        ...(params.model ? { model: String(params.model) } : {}),
      });
      return {
        content: [
          {
            type: "text",
            text: `已派出子 agent ${id}，完成后结果会出现在这里。`,
          },
        ],
      };
    },
  });
}
