import fs from "node:fs";
import path from "node:path";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { ShiftCostBreakdown, TokenBudgetLedger } from "../state/ledger.js";
import type { ShiftRow, StateRepository, TaskAttemptRow, TaskRow } from "../state/repository.js";

export interface ReportArtifacts {
  readonly jsonPath: string;
  readonly markdownPath: string;
  readonly htmlPath: string | null;
}

export type HtmlReportRenderer = (reportPayload: MorningReportPayload) => string;

export interface MorningReportPayload {
  readonly schemaVersion: "1.0";
  readonly generatedAt: string;
  readonly shift: {
    readonly shiftId: string;
    readonly repoPath: string;
    readonly repoRemoteUrl: string;
    readonly sonarOrg: string;
    readonly sonarProjectKey: string;
    readonly status: string;
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly durationMinutes: number;
    readonly crashRecoveryCount: number;
    readonly executiveBrief: string;
  };
  readonly counts: {
    readonly totalTasks: number;
    readonly greenReadyPrs: number;
    readonly yellowDraftPrs: number;
    readonly redEscalations: number;
    readonly skippedBlocked: number;
    readonly pendingRemaining: number;
  };
  readonly baselineMetrics: Record<string, unknown> | null;
  readonly finalMetrics: Record<string, unknown> | null;
  readonly economics: ShiftCostBreakdown;
  readonly tasks: ReadonlyArray<TaskRow>;
  readonly attempts: ReadonlyArray<TaskAttemptRow>;
  readonly timeline: ReadonlyArray<{
    readonly eventId: number;
    readonly timestamp: string;
    readonly offsetMinutes: number;
    readonly eventType: string;
    readonly agentName: string;
    readonly taskId: string | null;
    readonly payload: Record<string, unknown>;
  }>;
}

export interface ReporterAgentInput {
  readonly shiftId: string;
  readonly runsRootDir: string;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly htmlRenderer?: HtmlReportRenderer;
  readonly executiveBriefOverride?: string;
}

/**
 * Atomic file write (write temp -> fsync -> POSIX rename) so an abrupt SIGKILL
 * mid-render NEVER corrupts the existing Morning Standup Dashboard.
 */
export function writeFileAtomically(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmpPath, "w");
  try {
    fs.writeSync(fd, content, 0, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

function computeDurationMinutes(shift: ShiftRow): number {
  const startMs = Date.parse(shift.started_at);
  const endMs = shift.ended_at ? Date.parse(shift.ended_at) : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return 0;
  }
  return Math.round(((endMs - startMs) / 60_000) * 10) / 10;
}

function buildDefaultExecutiveBrief(
  counts: MorningReportPayload["counts"],
  crashCount: number,
  economics: ShiftCostBreakdown,
): string {
  const verifiedTotal = counts.greenReadyPrs + counts.yellowDraftPrs;
  return [
    `DriftZero completed ${verifiedTotal} verified maintenance PR(s) (${counts.greenReadyPrs} Ready, ${counts.yellowDraftPrs} Draft),`,
    `safely escalated ${counts.redEscalations} high-risk finding(s) without touching code,`,
    `and cleanly skipped ${counts.skippedBlocked} task(s) after bounded retries.`,
    `Crash recoveries: ${crashCount}. Out-of-pocket spend: $${economics.actualOutOfPocketUsd.toFixed(4)} (list-price equiv: $${economics.listPriceEquivalentUsd.toFixed(4)}).`,
  ].join(" ");
}

function buildMarkdownSummary(payload: MorningReportPayload): string {
  const lines: string[] = [
    `# DriftZero Morning Standup Receipt — Shift \`${payload.shift.shiftId}\``,
    "",
    `- **Status:** \`${payload.shift.status}\``,
    `- **Duration:** ${payload.shift.durationMinutes} minutes`,
    `- **Crash Recoveries (\`SIGKILL\`):** ${payload.shift.crashRecoveryCount}`,
    `- **Out-of-Pocket Spend:** $${payload.economics.actualOutOfPocketUsd.toFixed(4)} (List-price equiv: $${payload.economics.listPriceEquivalentUsd.toFixed(4)} / $${payload.economics.budgetCapUsd.toFixed(2)} cap)`,
    `- **Cost per Verified Fix (Equiv):** $${payload.economics.costPerVerifiedFixUsd.toFixed(4)}`,
    "",
    `> ${payload.shift.executiveBrief}`,
    "",
    "## Morning Review Queue Summary",
    "| Risk Queue | Count |",
    "| :--- | :---: |",
    `| Green — Ready to Merge PRs | ${payload.counts.greenReadyPrs} |`,
    `| Yellow — Draft PRs (Needs Eyes) | ${payload.counts.yellowDraftPrs} |`,
    `| Red — Intentionally Untouched Escalations | ${payload.counts.redEscalations} |`,
    `| Skipped / Blocked (Failed Gate) | ${payload.counts.skippedBlocked} |`,
  ];

  const completed = payload.tasks.filter((t) => t.status === "COMPLETED");
  if (completed.length > 0) {
    lines.push("", "## Verified Pull Requests");
    for (const task of completed) {
      const label = task.pr_is_draft ? "[DRAFT]" : "[READY]";
      const link = task.pr_url ? `[PR #${task.pr_number ?? ""}](${task.pr_url})` : `(branch \`${task.branch_name ?? ""}\`)`;
      lines.push(`- ${label} \`${task.task_id}\` (${task.pillar}) — ${task.title} ${link}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Agent 6: ReporterAgent
 * Deterministically aggregates SQLite state, cost ledger, and event timeline,
 * writing morning-report.json, summary.md, and (when provided) standalone morning-report.html atomically.
 */
export function runReporterAgent(input: ReporterAgentInput): {
  readonly payload: MorningReportPayload;
  readonly artifacts: ReportArtifacts;
} {
  const snapshot = input.repository.getShiftSnapshot(input.shiftId);
  const economics = input.ledger.getCostBreakdown(input.shiftId);
  const events = input.eventLogger.listEvents(input.shiftId);

  const greenReadyPrs = snapshot.tasks.filter(
    (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_1_GREEN",
  ).length;
  const yellowDraftPrs = snapshot.tasks.filter(
    (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_2_YELLOW",
  ).length;
  const redEscalations = snapshot.tasks.filter((t) => t.status === "ESCALATED_RED").length;
  const skippedBlocked = snapshot.tasks.filter((t) => t.status === "SKIPPED_FAILED").length;
  const pendingRemaining = snapshot.tasks.filter((t) => t.status === "PENDING").length;

  const counts = {
    totalTasks: snapshot.tasks.length,
    greenReadyPrs,
    yellowDraftPrs,
    redEscalations,
    skippedBlocked,
    pendingRemaining,
  };

  const shiftStartMs = Date.parse(snapshot.shift.started_at);
  const timeline = events.map((ev) => {
    const evMs = Date.parse(ev.createdAt);
    const offsetMinutes =
      Number.isFinite(shiftStartMs) && Number.isFinite(evMs)
        ? Math.max(0, Math.round(((evMs - shiftStartMs) / 60_000) * 10) / 10)
        : 0;
    return {
      eventId: ev.eventId,
      timestamp: ev.createdAt,
      offsetMinutes,
      eventType: ev.eventType,
      agentName: ev.agentName,
      taskId: ev.taskId,
      payload: ev.payload,
    };
  });

  const payload: MorningReportPayload = {
    schemaVersion: "1.0",
    generatedAt: new Date().toISOString(),
    shift: {
      shiftId: snapshot.shift.shift_id,
      repoPath: snapshot.shift.repo_path,
      repoRemoteUrl: snapshot.shift.repo_remote_url,
      sonarOrg: snapshot.shift.sonar_org,
      sonarProjectKey: snapshot.shift.sonar_project_key,
      status: snapshot.shift.status,
      startedAt: snapshot.shift.started_at,
      endedAt: snapshot.shift.ended_at,
      durationMinutes: computeDurationMinutes(snapshot.shift),
      crashRecoveryCount: snapshot.shift.crash_recovery_count,
      executiveBrief:
        input.executiveBriefOverride ??
        buildDefaultExecutiveBrief(counts, snapshot.shift.crash_recovery_count, economics),
    },
    counts,
    baselineMetrics: snapshot.shift.baseline_metrics_json
      ? (JSON.parse(snapshot.shift.baseline_metrics_json) as Record<string, unknown>)
      : null,
    finalMetrics: snapshot.shift.final_metrics_json
      ? (JSON.parse(snapshot.shift.final_metrics_json) as Record<string, unknown>)
      : null,
    economics,
    tasks: snapshot.tasks,
    attempts: snapshot.attempts,
    timeline,
  };

  const shiftDir = path.join(input.runsRootDir, input.shiftId);
  const jsonPath = path.join(shiftDir, "morning-report.json");
  const markdownPath = path.join(shiftDir, "summary.md");
  writeFileAtomically(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
  writeFileAtomically(markdownPath, buildMarkdownSummary(payload));

  let htmlPath: string | null = null;
  if (input.htmlRenderer) {
    htmlPath = path.join(shiftDir, "morning-report.html");
    writeFileAtomically(htmlPath, input.htmlRenderer(payload));
  }

  return {
    payload,
    artifacts: { jsonPath, markdownPath, htmlPath },
  };
}
