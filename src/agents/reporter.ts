import fs from "node:fs";
import path from "node:path";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import { extractRunOutputText } from "../omega/json-utils.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger, ShiftEventRecord } from "../state/event-log.js";
import type { AgentLlmTelemetry, ShiftCostBreakdown, TokenBudgetLedger } from "../state/ledger.js";
import type { ShiftRow, StateRepository, TaskAttemptRow, TaskRow } from "../state/repository.js";

export interface ReportArtifacts {
  readonly jsonPath: string;
  readonly markdownPath: string;
  readonly htmlPath: string | null;
}

export type HtmlReportRenderer = (reportPayload: MorningReportPayload) => string;

export interface AgentCrewStat {
  readonly agentName: string;
  readonly role: string;
  readonly runs: number;
  readonly passes: number;
  readonly vetoesOrFailures: number;
  readonly fallbacks: number;
  readonly tokens: number;
  readonly avgLatencyMs: number;
}

export interface ShiftTelemetrySummary {
  readonly falsePositivesDropped: number;
  readonly criticApprovals: number;
  readonly criticVetoes: number;
  readonly averageCriticScore: number | null;
  readonly memoryPromotions: number;
  readonly crewStats: ReadonlyArray<AgentCrewStat>;
}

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
  readonly telemetry?: ShiftTelemetrySummary;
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
  telemetry: ShiftTelemetrySummary,
): string {
  const verifiedTotal = counts.greenReadyPrs + counts.yellowDraftPrs;
  const criticNote =
    telemetry.averageCriticScore !== null
      ? ` Cross-model Critic avg: ${telemetry.averageCriticScore.toFixed(1)}/10 (${telemetry.criticVetoes} vetoed).`
      : "";
  const fpNote =
    telemetry.falsePositivesDropped > 0
      ? ` Filtered ${telemetry.falsePositivesDropped} false-positive doc candidate(s).`
      : "";

  return [
    `Lark completed ${verifiedTotal} verified maintenance PR(s) (${counts.greenReadyPrs} Ready, ${counts.yellowDraftPrs} Draft),`,
    `safely escalated ${counts.redEscalations} high-risk finding(s) without touching code,`,
    `and cleanly skipped ${counts.skippedBlocked} task(s) after bounded retries.`,
    `Crash recoveries: ${crashCount}. Out-of-pocket spend: $${economics.actualOutOfPocketUsd.toFixed(4)} (list-price equiv: $${economics.listPriceEquivalentUsd.toFixed(4)}).${criticNote}${fpNote}`,
  ].join(" ");
}

function buildCrewTelemetry(
  tasks: ReadonlyArray<TaskRow>,
  attempts: ReadonlyArray<TaskAttemptRow>,
  events: ReadonlyArray<ShiftEventRecord>,
  llmByAgent: ReadonlyArray<AgentLlmTelemetry>,
): ShiftTelemetrySummary {
  const llmMap = new Map<string, AgentLlmTelemetry>();
  for (const row of llmByAgent) {
    llmMap.set(row.agentName, row);
  }

  const falsePositivesDropped = events.filter((e) => e.eventType === "FALSE_POSITIVE_DROPPED").length;
  const criticApprovals = events.filter((e) => e.eventType === "CRITIC_APPROVED").length;
  const criticVetoes = events.filter((e) => e.eventType === "CRITIC_VETOED").length;
  const memoryPromotions = events.filter((e) => e.eventType === "MEMORY_PROMOTED").length;

  const scoredAttempts = attempts
    .map((a) => a.critic_score)
    .filter((s): s is number => typeof s === "number" && Number.isFinite(s));
  const averageCriticScore =
    scoredAttempts.length > 0
      ? Math.round((scoredAttempts.reduce((acc, n) => acc + n, 0) / scoredAttempts.length) * 10) / 10
      : null;

  const scoutRuns = events.filter((e) => e.eventType === "SCOUT_COMPLETED").length;
  const redEscalations = tasks.filter((t) => t.status === "ESCALATED_RED").length;
  const assessedCount = tasks.filter((t) => t.risk_tier !== null).length;
  const passedAttempts = attempts.filter((a) => a.verdict_passed === 1).length;
  const failedAttempts = attempts.filter((a) => a.verdict_passed === 0).length;
  const prsOpened = events.filter((e) => e.eventType === "PR_OPENED").length;
  const crashEvents = events.filter((e) => e.eventType === "CRASH_RECOVERED").length;

  const verifierLlm = llmMap.get("VerifierCritic");
  const fixerLlm = llmMap.get("FixerAgent");
  const riskLlm = llmMap.get("RiskAssessorAgent");
  const pubLlm = llmMap.get("PublisherAgent");
  const repLlm = llmMap.get("ReporterAgent");
  const scoutLlm = llmMap.get("ScoutAgent");

  const crewStats: AgentCrewStat[] = [
    {
      agentName: "ScoutAgent",
      role: "Discovery & False-Positive Critic",
      runs: scoutRuns,
      passes: tasks.length,
      vetoesOrFailures: falsePositivesDropped,
      fallbacks: scoutLlm?.fallbacks ?? 0,
      tokens: scoutLlm?.tokens ?? 0,
      avgLatencyMs: scoutLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "RiskAssessorAgent",
      role: "Blast-Radius & Red Security Architect",
      runs: assessedCount,
      passes: Math.max(0, assessedCount - redEscalations),
      vetoesOrFailures: redEscalations,
      fallbacks: riskLlm?.fallbacks ?? 0,
      tokens: riskLlm?.tokens ?? 0,
      avgLatencyMs: riskLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "FixerAgent",
      role: "Context-Packed Headless Tirion",
      runs: attempts.length,
      passes: attempts.filter((a) => a.exit_code === 0).length,
      vetoesOrFailures: attempts.filter((a) => a.exit_code !== null && a.exit_code !== 0).length,
      fallbacks: fixerLlm?.fallbacks ?? 0,
      tokens: fixerLlm?.tokens ?? 0,
      avgLatencyMs: fixerLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "VerifierAgent",
      role: "5-Stage Gate + Cross-Model Critic",
      runs: attempts.length,
      passes: passedAttempts,
      vetoesOrFailures: failedAttempts,
      fallbacks: verifierLlm?.fallbacks ?? 0,
      tokens: verifierLlm?.tokens ?? 0,
      avgLatencyMs: verifierLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "PublisherAgent",
      role: "Staff-Engineer PR Author & Shipper",
      runs: prsOpened,
      passes: prsOpened,
      vetoesOrFailures: 0,
      fallbacks: pubLlm?.fallbacks ?? 0,
      tokens: pubLlm?.tokens ?? 0,
      avgLatencyMs: pubLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "ReporterAgent",
      role: "Executive Standup Synthesizer",
      runs: 1,
      passes: 1,
      vetoesOrFailures: 0,
      fallbacks: repLlm?.fallbacks ?? 0,
      tokens: repLlm?.tokens ?? 0,
      avgLatencyMs: repLlm?.avgLatencyMs ?? 0,
    },
    {
      agentName: "CrashRecovery",
      role: "Pull-the-Plug SIGKILL Resilience",
      runs: crashEvents,
      passes: crashEvents,
      vetoesOrFailures: 0,
      fallbacks: 0,
      tokens: 0,
      avgLatencyMs: 0,
    },
  ];

  return {
    falsePositivesDropped,
    criticApprovals,
    criticVetoes,
    averageCriticScore,
    memoryPromotions,
    crewStats,
  };
}

/**
 * Uses Omega StandupSynthesizer agent (at shift finalization) to write a crisp,
 * 3-sentence Staff-Engineer morning standup memo grounded in real shift outcomes.
 */
export async function synthesizeExecutiveBriefWithOmega(input: {
  readonly shiftId: string;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly modelBundle?: OmegaModelBundle | null;
}): Promise<string | undefined> {
  if (!input.modelBundle) {
    return undefined;
  }

  const snapshot = input.repository.getShiftSnapshot(input.shiftId);
  const economics = input.ledger.getCostBreakdown(input.shiftId);
  const events = input.eventLogger.listEvents(input.shiftId);
  const telemetry = buildCrewTelemetry(
    snapshot.tasks,
    snapshot.attempts,
    events,
    input.ledger.getAgentTelemetry(input.shiftId),
  );

  const greenPrs = snapshot.tasks
    .filter((t) => t.status === "COMPLETED" && t.risk_tier === "TIER_1_GREEN")
    .map((t) => ({ id: t.task_id, pillar: t.pillar, title: t.title, prNumber: t.pr_number }));
  const yellowPrs = snapshot.tasks
    .filter((t) => t.status === "COMPLETED" && t.risk_tier === "TIER_2_YELLOW")
    .map((t) => ({ id: t.task_id, pillar: t.pillar, title: t.title, prNumber: t.pr_number }));
  const redEscalations = snapshot.tasks
    .filter((t) => t.status === "ESCALATED_RED")
    .map((t) => ({ id: t.task_id, title: t.title, rule: t.sonar_rule }));

  const scorecard = {
    status: snapshot.shift.status,
    durationMinutes: computeDurationMinutes(snapshot.shift),
    crashRecoveryCount: snapshot.shift.crash_recovery_count,
    greenReadyPrs: greenPrs.slice(0, 6),
    yellowDraftPrs: yellowPrs.slice(0, 6),
    redEscalations: redEscalations.slice(0, 5),
    skippedBlocked: snapshot.tasks.filter((t) => t.status === "SKIPPED_FAILED").length,
    falsePositivesDropped: telemetry.falsePositivesDropped,
    averageCriticScore: telemetry.averageCriticScore,
    criticVetoes: telemetry.criticVetoes,
    actualOutOfPocketUsd: economics.actualOutOfPocketUsd,
    listPriceEquivalentUsd: economics.listPriceEquivalentUsd,
  };

  const inspectScorecardTool = tool({
    name: "get_shift_scorecard",
    description: "Returns the completed overnight shift scorecard, top PRs, Red escalations, and critic telemetry.",
    execute: () => scorecard,
  });

  const synthAgent = agent({
    name: "StandupSynthesizer",
    model: input.modelBundle.fastId,
    tools: [inspectScorecardTool],
    instructions: [
      "You are Lark's Staff Engineering Manager writing a crisp 2-to-3 sentence morning standup brief for the team.",
      "Highlight: (1) top verified wins shipped (Green/Yellow PRs + critic score), (2) which Yellow Draft PR or Red Security Escalation needs human attention first, and (3) durability/cost summary.",
      "Plain text only — no Markdown headers, no bullet lists, max 420 characters.",
    ].join(" "),
  });

  try {
    const startedAt = Date.now();
    const prompt = `Write the 2-3 sentence Morning Standup Executive Brief from this shift scorecard:\n${JSON.stringify(scorecard)}`;
    const output = await runAgent(synthAgent, prompt, {
      providers: [...input.modelBundle.providers],
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = extractRunOutputText(output.content).replace(/\s+/g, " ").trim();
    const usage = (output as unknown as { usage?: { inputTokens?: number; outputTokens?: number } }).usage;

    input.ledger.recordLlmUsage({
      shiftId: input.shiftId,
      agentName: "ReporterAgent",
      provider: "omega",
      model: input.modelBundle.configuredRoutes[0]?.model ?? "gemini-3.5-flash-lite",
      inputTokens: usage?.inputTokens ?? Math.ceil(prompt.length / 4),
      outputTokens: usage?.outputTokens ?? Math.ceil(rawText.length / 4),
      latencyMs,
    });

    if (rawText.length >= 25) {
      return rawText.slice(0, 500);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function buildMarkdownSummary(payload: MorningReportPayload): string {
  const lines: string[] = [
    `# Lark Morning Standup Receipt — Shift \`${payload.shift.shiftId}\``,
    "",
    `- **Status:** \`${payload.shift.status}\``,
    `- **Duration:** ${payload.shift.durationMinutes} minutes`,
    `- **Crash Recoveries (\`SIGKILL\`):** ${payload.shift.crashRecoveryCount}`,
    `- **Out-of-Pocket Spend:** $${payload.economics.actualOutOfPocketUsd.toFixed(4)} (List-price equiv: $${payload.economics.listPriceEquivalentUsd.toFixed(4)} / $${payload.economics.budgetCapUsd.toFixed(2)} cap)`,
    `- **Cost per Verified Fix (Equiv):** $${payload.economics.costPerVerifiedFixUsd.toFixed(4)}`,
  ];

  if (payload.telemetry) {
    lines.push(
      `- **False Positives Filtered:** ${payload.telemetry.falsePositivesDropped}`,
      `- **Cross-Model Critic Avg Score:** ${payload.telemetry.averageCriticScore !== null ? `${payload.telemetry.averageCriticScore}/10` : "N/A"} (${payload.telemetry.criticVetoes} vetoed)`,
    );
  }

  lines.push(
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
  );

  const completed = payload.tasks.filter((t) => t.status === "COMPLETED");
  if (completed.length > 0) {
    lines.push("", "## Verified Pull Requests");
    for (const task of completed) {
      const label = task.pr_is_draft ? "[DRAFT]" : "[READY]";
      const link = task.pr_url
        ? `[PR #${task.pr_number ?? ""}](${task.pr_url})`
        : `(branch \`${task.branch_name ?? ""}\`)`;
      lines.push(`- ${label} \`${task.task_id}\` (${task.pillar}) — ${task.title} ${link}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Agent 6: ReporterAgent (v2 Super-Soldier)
 * Deterministically aggregates SQLite state, cost ledger, Agent Crew telemetry, and event timeline,
 * writing morning-report.json, summary.md, and standalone morning-report.html atomically.
 */
export function runReporterAgent(input: ReporterAgentInput): {
  readonly payload: MorningReportPayload;
  readonly artifacts: ReportArtifacts;
} {
  const snapshot = input.repository.getShiftSnapshot(input.shiftId);
  const economics = input.ledger.getCostBreakdown(input.shiftId);
  const events = input.eventLogger.listEvents(input.shiftId);
  const telemetry = buildCrewTelemetry(
    snapshot.tasks,
    snapshot.attempts,
    events,
    input.ledger.getAgentTelemetry(input.shiftId),
  );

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
        buildDefaultExecutiveBrief(counts, snapshot.shift.crash_recovery_count, economics, telemetry),
    },
    counts,
    telemetry,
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
