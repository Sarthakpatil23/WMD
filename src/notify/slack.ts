import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MorningReportPayload } from "../agents/reporter.js";
import type { LarkEnv } from "../config/env.js";
import { redactSecrets } from "../config/policy.js";
import type { ShiftEventLogger } from "../state/event-log.js";

export type SlackFetchLike = typeof fetch;

export interface SlackBlockMessagePayload {
  readonly text: string;
  readonly blocks: ReadonlyArray<Record<string, unknown>>;
}

export interface SlackSendResult {
  readonly ok: boolean;
  readonly transport: "webhook" | "bot_api";
  readonly httpStatus: number;
  readonly error?: string;
}

export interface SlackShiftNotifyInput {
  readonly payload: MorningReportPayload;
  readonly env: Pick<
    LarkEnv,
    "slackWebhookUrl" | "slackBotToken" | "slackChannelId" | "slackNotifyEnabled"
  >;
  readonly eventLogger?: ShiftEventLogger;
  readonly dashboardPath?: string;
  readonly reportUrl?: string;
  readonly force?: boolean;
  readonly dryRun?: boolean;
  readonly customText?: string;
  readonly fetchImpl?: SlackFetchLike;
}

export interface SlackShiftNotifyResult {
  readonly status: "sent" | "dry_run" | "skipped" | "failed";
  readonly transport?: "webhook" | "bot_api";
  readonly reason?: string;
  readonly fallbackText: string;
  readonly messagePayload: SlackBlockMessagePayload;
  readonly httpStatus?: number;
}

interface RawSlackTemplate {
  readonly text: string;
  readonly blocks: ReadonlyArray<Record<string, unknown>>;
}

const SLACK_CHAT_POST_URL = "https://slack.com/api/chat.postMessage";
const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the editable Slack Block Kit template across both `src/` and `dist/`.
 */
export function resolveSlackTemplatePath(): string {
  const candidates = [
    path.resolve(CURRENT_DIR, "templates", "slack-morning.template.json"),
    path.resolve(CURRENT_DIR, "..", "..", "src", "notify", "templates", "slack-morning.template.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Slack morning template not found. Checked: ${candidates.join(", ")}`);
}

export function loadSlackTemplate(): RawSlackTemplate {
  const raw = fs.readFileSync(resolveSlackTemplatePath(), "utf8");
  return JSON.parse(raw) as RawSlackTemplate;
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

function extractRepoSlug(repoRemoteUrl: string, repoPath: string): string {
  const trimmed = repoRemoteUrl.replace(/\.git$/i, "").replace(/\/$/, "");
  const match = /github\.com[:/](.+)$/i.exec(trimmed);
  if (match?.[1]) {
    return match[1];
  }
  const parts = repoPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "repository";
}

function parsePrimaryFileName(rawJson: string | null | undefined, fallback: string): string {
  if (!rawJson) return fallback;
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed) && typeof parsed[0] === "string" && parsed[0].length > 0) {
      const normalized = parsed[0].replaceAll("\\", "/");
      return normalized.split("/").pop() ?? normalized;
    }
  } catch {
    // ignore malformed json
  }
  return fallback;
}

function escapeMrkdwn(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function summarizeFilesCompact(
  tasks: ReadonlyArray<MorningReportPayload["tasks"][number]>,
  maxFiles = 4,
): string {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    const name = parsePrimaryFileName(task.target_files_json, task.pillar);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  const shown = sorted
    .slice(0, maxFiles)
    .map(([file, count]) => (count > 1 ? `\`${escapeMrkdwn(file)}\` (${count})` : `\`${escapeMrkdwn(file)}\``));
  if (sorted.length > maxFiles) {
    shown.push(`+${sorted.length - maxFiles} more`);
  }
  return shown.join(" · ");
}

function buildMorningHeadline(counts: MorningReportPayload["counts"]): string {
  const ready = counts.greenReadyPrs;
  const draft = counts.yellowDraftPrs;
  const red = counts.redEscalations;

  if (ready > 0 && red > 0) {
    return `${ready} ${ready === 1 ? "PR" : "PRs"} ready to merge, ${red} held for your eyes.`;
  }
  if (ready > 0 && draft > 0) {
    return `${ready} ready to merge and ${draft} draft ${draft === 1 ? "PR" : "PRs"} waiting.`;
  }
  if (ready > 0) {
    return `${ready} ${ready === 1 ? "PR" : "PRs"} ready to merge.`;
  }
  if (draft > 0) {
    return `${draft} draft ${draft === 1 ? "PR needs" : "PRs need"} your review.`;
  }
  if (red > 0) {
    return `${red} high-risk ${red === 1 ? "issue" : "issues"} held for your eyes.`;
  }
  return "All quiet overnight — nothing needed changes.";
}

function hydrateTemplateValue(value: unknown, vars: Readonly<Record<string, string>>): unknown {
  if (typeof value === "string") {
    return value.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_match, key: string) => vars[key] ?? "");
  }
  if (Array.isArray(value)) {
    return value.map((item) => hydrateTemplateValue(item, vars));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__if") continue;
      out[k] = hydrateTemplateValue(v, vars);
    }
    return out;
  }
  return value;
}

/**
 * Masks a Slack webhook URL for safe logs/telemetry.
 */
export function maskSlackWebhookUrl(url: string): string {
  const match = /^(https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+)\/[A-Za-z0-9]+\/([A-Za-z0-9_-]{4})/.exec(
    url.trim(),
  );
  if (match) {
    return `${match[1]}/••••/${match[2]}••••`;
  }
  return "https://hooks.slack.com/services/••••";
}

/**
 * Builds a minimal, scannable Slack Block Kit Morning Briefing from
 * `src/notify/templates/slack-morning.template.json`.
 */
export function buildSlackShiftPayload(
  payload: MorningReportPayload,
  options: { readonly dashboardPath?: string; readonly reportUrl?: string } = {},
): SlackBlockMessagePayload {
  const repoSlug = extractRepoSlug(payload.shift.repoRemoteUrl, payload.shift.repoPath);
  const dur = formatDuration(payload.shift.durationMinutes);
  const headline = buildMorningHeadline(payload.counts);

  const readyTasks = payload.tasks.filter(
    (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_1_GREEN",
  );
  const draftTasks = payload.tasks.filter(
    (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_2_YELLOW",
  );
  const redTasks = payload.tasks.filter((t) => t.status === "ESCALATED_RED");

  const summaryLines: string[] = [];
  if (payload.counts.greenReadyPrs > 0) {
    const filesTxt = readyTasks.length > 0 ? ` — ${summarizeFilesCompact(readyTasks)}` : "";
    summaryLines.push(`*Ready to merge (${payload.counts.greenReadyPrs})*${filesTxt}`);
  }
  if (payload.counts.yellowDraftPrs > 0) {
    const filesTxt = draftTasks.length > 0 ? ` — ${summarizeFilesCompact(draftTasks)}` : "";
    summaryLines.push(`*Draft PRs (${payload.counts.yellowDraftPrs})*${filesTxt}`);
  }
  if (payload.counts.redEscalations > 0) {
    const filesTxt = redTasks.length > 0 ? ` — ${summarizeFilesCompact(redTasks)}` : "";
    summaryLines.push(`*Held for your eyes (${payload.counts.redEscalations})*${filesTxt}`);
  }
  if (summaryLines.length === 0) {
    summaryLines.push(
      escapeMrkdwn(
        payload.shift.executiveBrief.trim() ||
          "Queue finished cleanly with zero unverified edits.",
      ),
    );
  }

  const validReportUrl =
    options.reportUrl && /^https?:\/\//i.test(options.reportUrl) ? options.reportUrl : "";

  const footerParts = [
    `${formatUsd(payload.economics.actualOutOfPocketUsd)} spent`,
    "main untouched",
  ];
  if (payload.shift.crashRecoveryCount > 0) {
    footerParts.push(
      `${payload.shift.crashRecoveryCount} ${payload.shift.crashRecoveryCount === 1 ? "crash" : "crashes"} auto-recovered`,
    );
  }
  if (payload.counts.skippedBlocked > 0) {
    footerParts.push(`${payload.counts.skippedBlocked} skipped`);
  }

  const vars: Record<string, string> = {
    FALLBACK_TEXT: `Lark · ${repoSlug} — ${headline}`,
    REPO_SLUG: escapeMrkdwn(repoSlug),
    DURATION: `${dur} overnight`,
    HEADLINE: headline.slice(0, 150),
    SUMMARY_BODY: summaryLines.join("\n"),
    REPORT_URL: validReportUrl,
    FOOTER_META: footerParts.join("  ·  "),
  };

  const template = loadSlackTemplate();
  const blocks = template.blocks
    .filter((block) => {
      const condKey = typeof block.__if === "string" ? block.__if : undefined;
      return !condKey || Boolean(vars[condKey]);
    })
    .map((block) => hydrateTemplateValue(block, vars) as Record<string, unknown>);

  return {
    text: hydrateTemplateValue(template.text, vars) as string,
    blocks,
  };
}

/**
 * Posts a Block Kit or plain text payload to a Slack Incoming Webhook URL.
 */
export async function sendSlackWebhookMessage(input: {
  readonly webhookUrl: string;
  readonly payload: SlackBlockMessagePayload;
  readonly timeoutMs?: number;
  readonly fetchImpl?: SlackFetchLike;
}): Promise<SlackSendResult> {
  const url = input.webhookUrl.trim();
  if (!/^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(url)) {
    return {
      ok: false,
      transport: "webhook",
      httpStatus: 0,
      error: "Invalid SLACK_WEBHOOK_URL (expected https://hooks.slack.com/services/...).",
    };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? 15_000;

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(input.payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const bodyText = (await response.text()).trim();
    if (!response.ok || (bodyText.length > 0 && bodyText.toLowerCase() !== "ok")) {
      return {
        ok: false,
        transport: "webhook",
        httpStatus: response.status,
        error: redactSecrets(bodyText || `Slack webhook returned HTTP ${response.status}`).slice(0, 240),
      };
    }
    return { ok: true, transport: "webhook", httpStatus: response.status };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      transport: "webhook",
      httpStatus: 0,
      error: redactSecrets(msg).slice(0, 240),
    };
  }
}

/**
 * Posts a message via Slack Web API `chat.postMessage` using a Bot Token + Channel ID.
 */
export async function sendSlackBotMessage(input: {
  readonly botToken: string;
  readonly channelId: string;
  readonly payload: SlackBlockMessagePayload;
  readonly apiUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: SlackFetchLike;
}): Promise<SlackSendResult> {
  const token = input.botToken.trim();
  const channel = input.channelId.trim();
  if (!token || !channel) {
    return {
      ok: false,
      transport: "bot_api",
      httpStatus: 0,
      error: "Missing SLACK_BOT_TOKEN or SLACK_CHANNEL_ID.",
    };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? 15_000;

  try {
    const response = await fetchImpl(input.apiUrl ?? SLACK_CHAT_POST_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        channel,
        text: input.payload.text,
        blocks: input.payload.blocks,
        unfurl_links: false,
        unfurl_media: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!response.ok || !data?.ok) {
      return {
        ok: false,
        transport: "bot_api",
        httpStatus: response.status,
        error: redactSecrets(data?.error ?? `Slack chat.postMessage returned HTTP ${response.status}`),
      };
    }
    return { ok: true, transport: "bot_api", httpStatus: response.status };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      transport: "bot_api",
      httpStatus: 0,
      error: redactSecrets(msg).slice(0, 240),
    };
  }
}

/**
 * High-level fail-safe Slack notifier for Lark shift completion & CLI sends.
 * Prefers `SLACK_WEBHOOK_URL`; falls back to `SLACK_BOT_TOKEN` + `SLACK_CHANNEL_ID`.
 */
export async function notifyShiftCompletionViaSlack(
  input: SlackShiftNotifyInput,
): Promise<SlackShiftNotifyResult> {
  const messagePayload: SlackBlockMessagePayload = input.customText?.trim()
    ? {
        text: input.customText.trim(),
        blocks: [
          {
            type: "section",
            text: { type: "mrkdwn", text: escapeMrkdwn(input.customText.trim()) },
          },
        ],
      }
    : buildSlackShiftPayload(input.payload, {
        dashboardPath: input.dashboardPath,
        reportUrl: input.reportUrl,
      });

  const hasWebhook = Boolean(input.env.slackWebhookUrl);
  const hasBot = Boolean(input.env.slackBotToken && input.env.slackChannelId);
  const transport: "webhook" | "bot_api" | undefined = hasWebhook
    ? "webhook"
    : hasBot
      ? "bot_api"
      : undefined;

  if (input.dryRun) {
    return {
      status: "dry_run",
      transport,
      fallbackText: messagePayload.text,
      messagePayload,
    };
  }

  if (!input.env.slackNotifyEnabled) {
    return {
      status: "skipped",
      reason: "Slack notifications are disabled (SLACK_NOTIFY_ENABLED=false).",
      fallbackText: messagePayload.text,
      messagePayload,
    };
  }

  if (!transport) {
    return {
      status: "skipped",
      reason:
        "Slack not configured (set SLACK_WEBHOOK_URL, or SLACK_BOT_TOKEN + SLACK_CHANNEL_ID in .env).",
      fallbackText: messagePayload.text,
      messagePayload,
    };
  }

  if (!input.force && input.eventLogger) {
    const alreadySent = input.eventLogger
      .listEvents(input.payload.shift.shiftId)
      .some((ev) => ev.eventType === "SLACK_NOTIFIED");
    if (alreadySent) {
      return {
        status: "skipped",
        transport,
        reason: "Slack summary was already sent for this shift.",
        fallbackText: messagePayload.text,
        messagePayload,
      };
    }
  }

  const sendRes =
    transport === "webhook"
      ? await sendSlackWebhookMessage({
          webhookUrl: input.env.slackWebhookUrl!,
          payload: messagePayload,
          fetchImpl: input.fetchImpl,
        })
      : await sendSlackBotMessage({
          botToken: input.env.slackBotToken!,
          channelId: input.env.slackChannelId!,
          payload: messagePayload,
          fetchImpl: input.fetchImpl,
        });

  const targetMeta =
    transport === "webhook"
      ? maskSlackWebhookUrl(input.env.slackWebhookUrl!)
      : input.env.slackChannelId!;

  if (sendRes.ok) {
    input.eventLogger?.append({
      shiftId: input.payload.shift.shiftId,
      eventType: "SLACK_NOTIFIED",
      agentName: "ReporterAgent",
      payload: {
        provider: "slack",
        transport,
        target: targetMeta,
        httpStatus: sendRes.httpStatus,
      },
    });
    return {
      status: "sent",
      transport,
      fallbackText: messagePayload.text,
      messagePayload,
      httpStatus: sendRes.httpStatus,
    };
  }

  input.eventLogger?.append({
    shiftId: input.payload.shift.shiftId,
    eventType: "SLACK_NOTIFY_FAILED",
    agentName: "ReporterAgent",
    payload: {
      provider: "slack",
      transport,
      target: targetMeta,
      httpStatus: sendRes.httpStatus,
      error: sendRes.error ?? "Unknown delivery error",
    },
  });

  return {
    status: "failed",
    transport,
    reason: sendRes.error ?? "Slack delivery failed",
    fallbackText: messagePayload.text,
    messagePayload,
    httpStatus: sendRes.httpStatus,
  };
}
