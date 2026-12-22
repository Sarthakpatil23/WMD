import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MorningReportPayload } from "../agents/reporter.js";
import { MorningReportSchema } from "./schema.js";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));

const DATA_BLOCK_REGEX =
  /<!-- LARK:DATA:START -->[\s\S]*?<!-- LARK:DATA:END -->/;
const NOSCRIPT_BLOCK_REGEX =
  /<!-- LARK:NOSCRIPT:START -->[\s\S]*?<!-- LARK:NOSCRIPT:END -->/;
const TITLE_TAG_REGEX = /<title>[\s\S]*?<\/title>/;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/**
 * Resolves the standalone HTML template across both `src/` (tsx / vitest)
 * and compiled `dist/` execution layouts.
 */
export function resolveMorningReportTemplatePath(): string {
  const candidates = [
    path.resolve(CURRENT_DIR, "templates", "morning-report.template.html"),
    path.resolve(CURRENT_DIR, "..", "..", "src", "report", "templates", "morning-report.template.html"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Morning report HTML template not found. Checked: ${candidates.join(", ")}`,
  );
}

export function loadMorningReportTemplate(): string {
  return fs.readFileSync(resolveMorningReportTemplatePath(), "utf8");
}

function formatDurationShort(durationMinutes: number): string {
  const hours = Math.floor(durationMinutes / 60);
  const mins = Math.round(durationMinutes % 60);
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return `${durationMinutes.toFixed(1)}m`;
}

/**
 * Renders the Morning Standup Dashboard by hydrating the standalone template
 * (`src/report/templates/morning-report.template.html`) with a Zod-validated,
 * XSS-escaped `MorningReportPayload` JSON block.
 *
 * Zero external CDNs, 100% offline single-file HTML. Any agent (including Tirion)
 * can also populate the template directly by swapping only the `#lark-data` JSON.
 */
export function renderMorningStandupHtml(payload: MorningReportPayload): string {
  MorningReportSchema.parse(payload);

  const template = loadMorningReportTemplate();
  if (!DATA_BLOCK_REGEX.test(template)) {
    throw new Error(
      "Morning report template is missing LARK:DATA:START / LARK:DATA:END markers.",
    );
  }

  const shortId = payload.shift.shiftId.slice(0, 8);
  const durationLabel = formatDurationShort(payload.shift.durationMinutes);
  const titleHtml = `<title>Lark — Morning Standup (${escapeHtml(shortId)})</title>`;

  // Keep the standalone morning briefing lightweight & focused on PR gists + links:
  // strip bulky raw unified code diffs from the embedded HTML payload (full diffs live on GitHub PRs and in morning-report.json).
  const lightweightPayload = {
    ...payload,
    attempts: payload.attempts.map(({ diff_text: _omittedDiff, ...rest }) => ({
      ...rest,
      diff_text: null,
    })),
  };
  const embeddedJson = safeJsonForScriptTag(lightweightPayload);

  const dataBlock = [
    "<!-- LARK:DATA:START -->",
    `  <script id="lark-data" type="application/json">${embeddedJson}</script>`,
    "  <!-- LARK:DATA:END -->",
  ].join("\n");

  const noscriptSummary = escapeHtml(
    `Lark Shift ${shortId} (${payload.shift.status}, ${durationLabel}) — ` +
      `Ready PRs: ${payload.counts.greenReadyPrs}, Draft PRs: ${payload.counts.yellowDraftPrs}, ` +
      `Escalated: ${payload.counts.redEscalations}, Skipped: ${payload.counts.skippedBlocked}. ` +
      `${payload.shift.executiveBrief}`,
  );

  let html = template
    .replace(TITLE_TAG_REGEX, () => titleHtml)
    .replace(DATA_BLOCK_REGEX, () => dataBlock);

  if (NOSCRIPT_BLOCK_REGEX.test(html)) {
    html = html.replace(
      NOSCRIPT_BLOCK_REGEX,
      () => `<!-- LARK:NOSCRIPT:START -->${noscriptSummary}<!-- LARK:NOSCRIPT:END -->`,
    );
  }

  return html;
}
