import { BrowserWindow, Notification } from "electron";

export type NotificationLanguage = "en" | "zh";

export interface TaskCompletionNotification {
  language: NotificationLanguage;
  prompt?: string;
  reply?: string;
}

export interface SystemNotificationCenter {
  notifySandboxApproval(threadId: string, language: NotificationLanguage, operation?: string): void;
  notifyTaskComplete(threadId: string, details: TaskCompletionNotification): void;
  /** 定时任务结束（无人值守）：窗口不在前台时弹系统通知，失败用 persistent。 */
  notifyAutomationResult(details: AutomationResultNotification): void;
  /** 后台检查发现新版本（2026-11-03）：点击只把 MPI 窗口带到前台，不自动下载。 */
  notifyAppUpdate(version: string, language: NotificationLanguage): void;
  /** 后台任务到声明的时限已被终止：与 Claude Code 的 stop notice 同步告知用户。 */
  notifyBackgroundTimeout(details: BackgroundTimeoutNotification): void;
}

export interface BackgroundTimeoutNotification {
  language: NotificationLanguage;
  /** 任务描述（面板上显示的标题）。 */
  label: string;
  /** 模型声明的时限（秒）。 */
  limitSec: number;
}

export interface AutomationResultNotification {
  language: NotificationLanguage;
  /** 任务名。 */
  name: string;
  ok: boolean;
  error?: string;
  /** 本次运行的会话文件；点击通知后由渲染层按它打开会话。 */
  sessionFile?: string;
}

type WindowGetter = () => BrowserWindow | null;

/** Keep native notification content compact enough for both Windows and macOS banners. */
export function truncateNotificationText(value: unknown, maxLength: number): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

/** The permission gate identifies its actionable prompts through this stable title prefix.
 * Newer builds use the generic “权限确认 / Permission required” prefix for all gated
 * modes; older sandbox prefixes are kept so in-flight requests still match. */
const GATE_TITLE_PREFIX = /^(?:Permission\s+required|权限确认|Sandbox\s+authorization|Sandbox\s+请求授权|沙盒\s*请求授权|请求授权)\s*[:：]/i;

export function isSandboxApprovalRequest(request: unknown): boolean {
  if (!request || typeof request !== "object") return false;
  const value = request as { method?: unknown; title?: unknown };
  if (value.method !== "select" || typeof value.title !== "string") return false;
  return GATE_TITLE_PREFIX.test(value.title.trim());
}

/** Extract only the operation label; the full command remains inside MPI. */
export function sandboxOperationFromTitle(title: unknown, language: NotificationLanguage = "en"): string {
  if (typeof title !== "string") return language === "zh" ? "命令行" : "Shell";
  const firstLine = title.split(/\r?\n/, 1)[0] || "";
  const operation = firstLine.replace(GATE_TITLE_PREFIX, "").trim();
  return truncateNotificationText(operation || (language === "zh" ? "命令行" : "Shell"), 80);
}

function revealThread(getWindow: WindowGetter, threadId: string): void {
  const window = getWindow();
  if (!window || window.isDestroyed()) return;

  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();

  const sendFocus = () => {
    if (!window.isDestroyed()) window.webContents.send("app:focus-thread", { threadId });
  };
  if (window.webContents.isLoading()) window.webContents.once("did-finish-load", sendFocus);
  else sendFocus();
}

function revealAppWindow(getWindow: WindowGetter): void {
  const window = getWindow();
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

export function createSystemNotificationCenter(getWindow: WindowGetter): SystemNotificationCenter {
  // Keeping a reference until close makes the click handler reliable on Windows,
  // where the native toast can outlive the JavaScript call stack.
  const active = new Set<Notification>();

  const show = (
    threadId: string | null,
    language: NotificationLanguage,
    options: { title: string; subtitle?: string; body: string; persistent?: boolean },
  ) => {
    if (!Notification.isSupported()) return;
    const window = getWindow();
    // The in-app confirmation card and transcript are already visible when Pi
    // MPI owns the foreground. Native banners are for other apps/desktops.
    if (window && !window.isDestroyed() && window.isFocused()) return;

    let notification: Notification;
    try {
      notification = new Notification({
        title: options.title,
        subtitle: options.subtitle,
        body: options.body,
        silent: false,
        timeoutType: options.persistent ? "never" : "default",
      });
    } catch {
      return;
    }

    active.add(notification);
    notification.once("click", () => (threadId ? revealThread(getWindow, threadId) : revealAppWindow(getWindow)));
    notification.once("close", () => active.delete(notification));
    notification.once("failed", (_event, error) => {
      active.delete(notification);
      // eslint-disable-next-line no-console
      console.warn(`[notification] native notification failed: ${error}`);
    });
    notification.show();
  };

  /** 定时任务的通知点击时不是「聚焦某个已在内存里的 threadId」，而是「打开某份会话文件」。 */
  const showAutomation = (
    sessionFile: string | undefined,
    language: NotificationLanguage,
    options: { title: string; subtitle?: string; body: string; persistent?: boolean },
  ) => {
    if (!Notification.isSupported()) return;
    const window = getWindow();
    if (window && !window.isDestroyed() && window.isFocused()) return;

    let notification: Notification;
    try {
      notification = new Notification({
        title: options.title,
        subtitle: options.subtitle,
        body: options.body,
        silent: false,
        timeoutType: options.persistent ? "never" : "default",
      });
    } catch {
      return;
    }

    active.add(notification);
    notification.once("click", () => revealAppWindow(getWindow));
    notification.once("close", () => active.delete(notification));
    notification.once("failed", (_event, error) => {
      active.delete(notification);
      // eslint-disable-next-line no-console
      console.warn(`[notification] native notification failed: ${error}`);
    });
    notification.show();
  };

  return {
    notifySandboxApproval(threadId, language, operation) {
      const label = truncateNotificationText(operation || (language === "zh" ? "命令行" : "Shell"), 80);
      show(threadId, language, {
        title: language === "zh" ? "MPI · 需要确认" : "MPI · Approval required",
        subtitle: label,
        body:
          language === "zh"
            ? `操作正在等待确认（${label}）。点击此提醒返回 MPI。`
            : `A gated operation is waiting for approval (${label}). Click to return to MPI.`,
        persistent: true,
      });
    },

    notifyAppUpdate(version, language) {
      const label = truncateNotificationText(version, 24);
      show(null, language, {
        title: language === "zh" ? "MPI · 有新版本" : "MPI · Update available",
        subtitle: `v${label}`,
        body:
          language === "zh"
            ? `MPI v${label} 已发布。点击打开 MPI，在「关于」里下载（不会自动安装）。`
            : `MPI v${label} is available. Click to open MPI and download it from About (nothing installs automatically).`,
      });
    },

    notifyTaskComplete(threadId, details) {
      const language = details.language;
      const prompt = truncateNotificationText(details.prompt, 72);
      const reply = truncateNotificationText(details.reply, 220);
      const body = reply || (language === "zh" ? "点击此提醒查看完整回复。" : "Click to view the completed reply.");
      show(threadId, language, {
        title: language === "zh" ? "MPI · 任务完成" : "MPI · Task completed",
        subtitle: prompt || undefined,
        body,
      });
    },
    notifyBackgroundTimeout(details) {
      const language = details.language;
      const label = truncateNotificationText(details.label, 60);
      // 不主动点开任何东西：用户可能不在；点击后默认把 MPI 带到前台，
      // 自己去面板里看就是。
      show(null, language, {
        title: language === "zh" ? "MPI · 后台任务已停止" : "MPI · Background task stopped",
        subtitle: label || undefined,
        body:
          language === "zh"
            ? `已到声明的时限 ${details.limitSec}s，任务已终止。可在长任务面板查看输出；如需继续，请让模型用更大的 timeoutSeconds 重新发起。`
            : `Reached its declared limit of ${details.limitSec}s and was terminated. See the task panel for output; to continue, ask the model to start it again with a larger timeoutSeconds.`,
      });
    },
    notifyAutomationResult(details) {
      const language = details.language;
      const name = truncateNotificationText(details.name, 60);
      const body = details.ok
        ? language === "zh"
          ? "定时任务已完成，点击查看结果会话。"
          : "The scheduled task finished. Click to open its session."
        : language === "zh"
          ? `定时任务失败：${truncateNotificationText(details.error, 160) || "未知原因"}`
          : `The scheduled task failed: ${truncateNotificationText(details.error, 160) || "unknown reason"}`;
      // 失败用 persistent（不自动消失）：无人值守的失败很容易被漏看。
      showAutomation(details.sessionFile, language, {
        title: details.ok
          ? language === "zh" ? "MPI · 定时任务完成" : "MPI · Scheduled task finished"
          : language === "zh" ? "MPI · 定时任务失败" : "MPI · Scheduled task failed",
        subtitle: name || undefined,
        body,
        persistent: !details.ok,
      });
    },
  };
}
