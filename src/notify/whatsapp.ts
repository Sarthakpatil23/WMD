import type { MorningReportPayload } from "../agents/reporter.js";
import type { LarkEnv } from "../config/env.js";
import type { ShiftEventLogger } from "../state/event-log.js";

export type FetchLike = typeof fetch;

export interface CallMeBotSendInput {
  readonly phone: string;
  readonly apiKey: string;
  readonly text: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: FetchLike;
}

export interface CallMeBotSendResult {
  readonly ok: boolean;
  readonly httpStatus: number;
  readonly responseSnippet: string;
  readonly error?: string;
}

export interface WhatsAppShiftNotifyInput {
  readonly payload: MorningReportPayload;
  readonly env: Pick<
    LarkEnv,
    "callMeBotPhone" | "callMeBotApiKey" | "callMeBotBaseUrl" | "whatsappNotifyEnabled"
  >;
  readonly eventLogger?: ShiftEventLogger;
  readonly dashboardPath?: string;
  readonly reportUrl?: string;
  readonly force?: boolean;
  readonly dryRun?: boolean;
  readonly customText?: string;
  readonly fetchImpl?: FetchLike;
}

export interface WhatsAppShiftNotifyResult {
  readonly status: "sent" | "dry_run" | "skipped" | "failed";
  readonly reason?: string;
  readonly message: string;
  readonly maskedPhone?: string;
  readonly httpStatus?: number;
}

const DEFAULT_CALLMEBOT_URL = "https://api.callmebot.com/whatsapp.php";
const DEFAULT_MAX_MESSAGE_CHARS = 1_450;

/**
 * Normalizes a phone number into CallMeBot's expected `+<country><number>` form.
 */
export function normalizeWhatsAppPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, "");
  if (cleaned.length === 0) {
    return "";
  }
  if (cleaned.startsWith("+")) {
    return `+${cleaned.slice(1).replace(/\D/g, "")}`;
  }
  if (cleaned.startsWith("00")) {
    return `+${cleaned.slice(2).replace(/\D/g, "")}`;
  }
  return `+${cleaned.replace(/\D/g, "")}`;
}

/**
 * Masks a phone number for safe logs/telemetry (e.g. `+919876543210` -> `+91••••3210`).
 */
export function maskPhoneNumber(phone: string): string {
  const normalized = normalizeWhatsAppPhone(phone);
  if (normalized.length <= 6) {
    return "••••";
  }
  return `${normalized.slice(0, 3)}••••${normalized.slice(-4)}`;
}

function compactTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.0+$/, "")}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}K`;
  }
  return String(Math.round(n));
}

function formatDuration(minutes: number): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${minutes.toFixed(1).replace(/\.0$/, "")}m`;
}

function formatUsd(amount: number): string {
  if (amount === 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function formatStatusLabel(raw: string): string {
  return raw
    .toLowerCase()
    .split("_")
    .map((w) => (w.length > 0 ? w[0]!.toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

function extractRepoSlug(repoRemoteUrl: string, repoPath: string): string {
  const trimmed = repoRemoteUrl.replace(/\.git$/i, "").replace(/\/$/, "");
  const match = /github\.com[:/](.+)$/i.exec(trimmed);
  if (match?.[1]) {
    return match[1];
  }
  const parts = repoPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "repository";
}

function parseTargetFiles(rawJson: string | null | undefined): string[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Formats a concise, mobile-friendly WhatsApp Morning Standup summary using
 * WhatsApp markdown (*bold*, _italic_) while staying comfortably inside CallMeBot's
 * GET query URL limits.
 */
export function formatWhatsAppShiftSummary(
  payload: MorningReportPayload,
  options: { readonly dashboardPath?: string; readonly reportUrl?: string; readonly maxLength?: number } = {},
): string {
  const maxLength = options.maxLength ?? DEFAULT_MAX_MESSAGE_CHARS;
  const repoSlug = extractRepoSlug(payload.shift.repoRemoteUrl, payload.shift.repoPath);
  const shortShiftId = payload.shift.shiftId.slice(0, 8);
  const dur = formatDuration(payload.shift.durationMinutes);
  const statusLabel = formatStatusLabel(payload.shift.status);
  const totalTokens = payload.economics.totalInputTokens + payload.economics.totalOutputTokens;
  const criticSuffix =
    payload.telemetry?.averageCriticScore !== null && payload.telemetry?.averageCriticScore !== undefined
      ? ` (avg critic ${payload.telemetry.averageCriticScore.toFixed(1)}/10)`
      : "";

  const lines: string[] = [
    `*Lark Morning Standup* · ${repoSlug}`,
    `Shift \`${shortShiftId}\` · ${statusLabel} · ${dur}` +
      (payload.shift.crashRecoveryCount > 0
        ? ` · ${payload.shift.crashRecoveryCount} crash recovered`
        : ""),
    "",
    `• *Ready PRs:* ${payload.counts.greenReadyPrs}${criticSuffix}`,
    `• *Draft PRs:* ${payload.counts.yellowDraftPrs}`,
    `• *Escalated (untouched):* ${payload.counts.redEscalations}`,
    `• *Skipped:* ${payload.counts.skippedBlocked}`,
    `• *Spend:* ${formatUsd(payload.economics.actualOutOfPocketUsd)} actual (${formatUsd(payload.economics.listPriceEquivalentUsd)} est · ${compactTokens(totalTokens)} tok)`,
  ];

  const completedTasks = payload.tasks.filter((t) => t.status === "COMPLETED");
  if (completedTasks.length > 0) {
    lines.push("", "*Verified PRs:*");
    for (const task of completedTasks.slice(0, 4)) {
      const files = parseTargetFiles(task.target_files_json);
      const fileHint = files[0] ? files[0].split("/").slice(-1)[0] : task.pillar;
      const prTag = task.pr_url
        ? `${task.pr_is_draft ? "[Draft] " : ""}#${task.pr_number ?? ""} ${task.pr_url}`
        : `${task.pr_is_draft ? "[Draft] " : ""}${task.branch_name ?? task.task_id}`;
      lines.push(`- ${fileHint}: ${prTag}`);
    }
    if (completedTasks.length > 4) {
      lines.push(`_...+${completedTasks.length - 4} more in dashboard_`);
    }
  }

  const redTasks = payload.tasks.filter((t) => t.status === "ESCALATED_RED");
  if (redTasks.length > 0) {
    lines.push("", "*Needs human review (Red):*");
    for (const task of redTasks.slice(0, 3)) {
      const files = parseTargetFiles(task.target_files_json);
      const fileHint = files[0] ? files[0].split("/").slice(-1)[0] : task.task_id;
      const ruleHint = task.sonar_rule ? ` (${task.sonar_rule})` : "";
      lines.push(`- ${fileHint}${ruleHint}`);
    }
    if (redTasks.length > 3) {
      lines.push(`_...+${redTasks.length - 3} more escalated_`);
    }
  }

  if (payload.shift.executiveBrief.trim().length > 0) {
    lines.push("", `_${payload.shift.executiveBrief.trim()}_`);
  }

  if (options.reportUrl) {
    lines.push("", `Live report: ${options.reportUrl}`);
  } else if (options.dashboardPath) {
    lines.push("", `Dashboard: ${options.dashboardPath}`);
  }

  const joined = lines.join("\n").trim();
  if (joined.length <= maxLength) {
    return joined;
  }
  return `${joined.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

/**
 * Sends a single WhatsApp message via CallMeBot's HTTP GET API.
 * Never embeds the API key into returned error strings.
 */
export async function sendCallMeBotWhatsAppMessage(
  input: CallMeBotSendInput,
): Promise<CallMeBotSendResult> {
  const phone = normalizeWhatsAppPhone(input.phone);
  const apiKey = input.apiKey.trim();
  const text = input.text.trim();

  if (phone.length < 8) {
    return {
      ok: false,
      httpStatus: 0,
      responseSnippet: "",
      error: "Invalid CALLMEBOT_PHONE (expected international format, e.g. +919876543210).",
    };
  }
  if (apiKey.length === 0) {
    return {
      ok: false,
      httpStatus: 0,
      responseSnippet: "",
      error: "Missing CALLMEBOT_API_KEY.",
    };
  }
  if (text.length === 0) {
    return {
      ok: false,
      httpStatus: 0,
      responseSnippet: "",
      error: "Cannot send an empty WhatsApp message.",
    };
  }

  const endpoint = new URL(input.baseUrl ?? DEFAULT_CALLMEBOT_URL);
  endpoint.searchParams.set("phone", phone);
  endpoint.searchParams.set("text", text);
  endpoint.searchParams.set("apikey", apiKey);

  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? 15_000;

  try {
    const response = await fetchImpl(endpoint.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const rawBody = await response.text();
    const parts: string[] = [];
    let cursor = 0;
    while (cursor < rawBody.length) {
      const open = rawBody.indexOf("<", cursor);
      if (open === -1) {
        parts.push(rawBody.slice(cursor));
        break;
      }
      const close = rawBody.indexOf(">", open + 1);
      if (close === -1) {
        parts.push(rawBody.slice(cursor));
        break;
      }
      parts.push(rawBody.slice(cursor, open), close > open + 1 ? " " : rawBody.slice(open, close + 1));
      cursor = close + 1;
    }
    const cleanedBody = parts
      .join("")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);

    const lower = cleanedBody.toLowerCase();
    const bodyIndicatesError =
      lower.includes("apikey is invalid") ||
      lower.includes("api key is invalid") ||
      lower.includes("phone number not") ||
      lower.includes("not authorized") ||
      lower.includes("error:");

    if (!response.ok || bodyIndicatesError) {
      return {
        ok: false,
        httpStatus: response.status,
        responseSnippet: cleanedBody,
        error: cleanedBody || `CallMeBot returned HTTP ${response.status}`,
      };
    }

    return {
      ok: true,
      httpStatus: response.status,
      responseSnippet: cleanedBody || "Queued",
    };
  } catch (error: unknown) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const safeMsg = rawMsg.replace(/apikey=[^&\s]+/gi, "apikey=[REDACTED]");
    return {
      ok: false,
      httpStatus: 0,
      responseSnippet: "",
      error: safeMsg,
    };
  }
}

/**
 * High-level fail-safe notifier for Lark shift completion & CLI sends.
 * - Skips cleanly if CallMeBot is disabled or unconfigured.
 * - Enforces per-shift idempotency via ShiftEventLogger unless `force: true`.
 * - Records WHATSAPP_NOTIFIED / WHATSAPP_NOTIFY_FAILED events without leaking keys.
 */
export async function notifyShiftCompletionViaWhatsApp(
  input: WhatsAppShiftNotifyInput,
): Promise<WhatsAppShiftNotifyResult> {
  const message =
    input.customText?.trim() ||
    formatWhatsAppShiftSummary(input.payload, {
      dashboardPath: input.dashboardPath,
      reportUrl: input.reportUrl,
    });

  if (input.dryRun) {
    return {
      status: "dry_run",
      message,
      maskedPhone: input.env.callMeBotPhone ? maskPhoneNumber(input.env.callMeBotPhone) : undefined,
    };
  }

  if (!input.env.whatsappNotifyEnabled) {
    return {
      status: "skipped",
      reason: "WhatsApp notifications are disabled (WHATSAPP_NOTIFY_ENABLED=false).",
      message,
    };
  }

  if (!input.env.callMeBotPhone || !input.env.callMeBotApiKey) {
    return {
      status: "skipped",
      reason: "CallMeBot not configured (set CALLMEBOT_PHONE and CALLMEBOT_API_KEY in .env).",
      message,
    };
  }

  if (!input.force && input.eventLogger) {
    const alreadySent = input.eventLogger
      .listEvents(input.payload.shift.shiftId)
      .some((ev) => ev.eventType === "WHATSAPP_NOTIFIED");
    if (alreadySent) {
      return {
        status: "skipped",
        reason: "WhatsApp summary was already sent for this shift.",
        message,
        maskedPhone: maskPhoneNumber(input.env.callMeBotPhone),
      };
    }
  }

  const maskedPhone = maskPhoneNumber(input.env.callMeBotPhone);
  const sendRes = await sendCallMeBotWhatsAppMessage({
    phone: input.env.callMeBotPhone,
    apiKey: input.env.callMeBotApiKey,
    baseUrl: input.env.callMeBotBaseUrl,
    text: message,
    fetchImpl: input.fetchImpl,
  });

  if (sendRes.ok) {
    input.eventLogger?.append({
      shiftId: input.payload.shift.shiftId,
      eventType: "WHATSAPP_NOTIFIED",
      agentName: "ReporterAgent",
      payload: {
        provider: "callmebot",
        phone: maskedPhone,
        httpStatus: sendRes.httpStatus,
        chars: message.length,
      },
    });
    return {
      status: "sent",
      message,
      maskedPhone,
      httpStatus: sendRes.httpStatus,
    };
  }

  input.eventLogger?.append({
    shiftId: input.payload.shift.shiftId,
    eventType: "WHATSAPP_NOTIFY_FAILED",
    agentName: "ReporterAgent",
    payload: {
      provider: "callmebot",
      phone: maskedPhone,
      httpStatus: sendRes.httpStatus,
      error: sendRes.error ?? "Unknown delivery error",
    },
  });

  return {
    status: "failed",
    reason: sendRes.error ?? "CallMeBot delivery failed",
    message,
    maskedPhone,
    httpStatus: sendRes.httpStatus,
  };
}
