import { agent, runAgent } from "@future-agi/omega-sdk";
import { countFileCallers, scoreTaskRisk, type RiskScoreResult } from "../engines/risk-engine.js";
import type { SonarIssueType, SonarSeverity } from "../engines/sonarqube-client.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";

export interface EscalationAdvisory {
  readonly summary: string;
  readonly rootCause: string;
  readonly blastRadius: string;
  readonly recommendedFixStrategy: ReadonlyArray<string>;
  readonly manualVerificationSteps: ReadonlyArray<string>;
}

export interface RiskAssessmentOutput {
  readonly taskId: string;
  readonly risk: RiskScoreResult;
  readonly escalationAdvisory: EscalationAdvisory | null;
}

export interface RiskAssessorInput {
  readonly task: TaskRow;
  readonly repoRoot: string;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly ledger: TokenBudgetLedger;
  readonly modelBundle?: OmegaModelBundle | null;
}

function buildDeterministicAdvisory(task: TaskRow, risk: RiskScoreResult): EscalationAdvisory {
  const targetFiles = JSON.parse(task.target_files_json) as string[];
  const reason = risk.hardRedlineReason ?? `Blast-radius score reached ${risk.score}/100 (TIER_3_RED)`;

  return {
    summary: `Intentionally left untouched: ${task.title}`,
    rootCause: reason,
    blastRadius: `Affects sensitive/high-fan-in surface: ${targetFiles.join(", ")}`,
    recommendedFixStrategy: [
      `Inspect ${targetFiles.join(", ")} manually with domain context for ${task.sonar_rule ?? task.pillar}.`,
      "Design a minimal patch with explicit security/regression review before merging.",
      "Add targeted unit & negative security test cases covering the sensitive path.",
    ],
    manualVerificationSteps: [
      "Run the full automated test suite and typecheck locally.",
      "Verify SonarQube Cloud Quality Gate and Security Hotspot review status.",
    ],
  };
}

async function generateOmegaEscalationAdvisory(
  task: TaskRow,
  risk: RiskScoreResult,
  modelBundle: OmegaModelBundle,
  ledger: TokenBudgetLedger,
): Promise<EscalationAdvisory> {
  const fallback = buildDeterministicAdvisory(task, risk);

  try {
    const advisorAgent = agent({
      name: "RiskAssessorAdvisor",
      model: modelBundle.fastId,
      instructions:
        "You are a Staff Security & Reliability Engineer writing a concise escalation brief for a high-risk finding that DriftZero intentionally refused to modify overnight. Return ONLY valid JSON with keys: summary, rootCause, blastRadius, recommendedFixStrategy (array of 3 concise steps), manualVerificationSteps (array of 2 concise checks).",
    });

    const startedAt = Date.now();
    const prompt = JSON.stringify({
      taskId: task.task_id,
      title: task.title,
      pillar: task.pillar,
      targetFiles: JSON.parse(task.target_files_json),
      sonarRule: task.sonar_rule,
      sonarSeverity: task.sonar_severity,
      sonarType: task.sonar_type,
      riskScore: risk.score,
      hardRedlineReason: risk.hardRedlineReason,
      evidence: JSON.parse(task.evidence_json),
    });

    const output = await runAgent(advisorAgent, prompt, {
      providers: [...modelBundle.providers],
    });
    const latencyMs = Date.now() - startedAt;

    const rawText = typeof output.content === "string" ? output.content : JSON.stringify(output.content ?? "");
    const usage = (output as unknown as { usage?: { inputTokens?: number; outputTokens?: number } }).usage;

    ledger.recordLlmUsage({
      shiftId: task.shift_id,
      taskId: task.task_id,
      agentName: "RiskAssessorAgent",
      provider: "omega",
      model: modelBundle.configuredRoutes[0]?.model ?? "gemini-3.5-flash-lite",
      inputTokens: usage?.inputTokens ?? Math.ceil(prompt.length / 4),
      outputTokens: usage?.outputTokens ?? Math.ceil(rawText.length / 4),
      latencyMs,
    });

    const firstBrace = rawText.indexOf("{");
    const lastBrace = rawText.lastIndexOf("}");
    if (firstBrace < 0 || lastBrace <= firstBrace) {
      return fallback;
    }

    const parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1)) as Partial<EscalationAdvisory>;
    if (
      typeof parsed.summary === "string" &&
      typeof parsed.rootCause === "string" &&
      typeof parsed.blastRadius === "string" &&
      Array.isArray(parsed.recommendedFixStrategy) &&
      Array.isArray(parsed.manualVerificationSteps)
    ) {
      return {
        summary: parsed.summary,
        rootCause: parsed.rootCause,
        blastRadius: parsed.blastRadius,
        recommendedFixStrategy: parsed.recommendedFixStrategy.map(String),
        manualVerificationSteps: parsed.manualVerificationSteps.map(String),
      };
    }

    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Agent 2: RiskAssessorAgent
 * Computes deterministic Blast-Radius score (0–100) before any file is touched.
 * Tier 3 Red tasks are immediately persisted as ESCALATED_RED with zero code modifications.
 */
export async function runRiskAssessorAgent(input: RiskAssessorInput): Promise<RiskAssessmentOutput> {
  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const callerCount =
    targetFiles.length === 1 && targetFiles[0]
      ? countFileCallers(input.repoRoot, targetFiles[0])
      : 0;

  const risk = scoreTaskRisk({
    pillar: input.task.pillar,
    targetFiles,
    sonarType: (input.task.sonar_type as SonarIssueType | null) ?? null,
    sonarSeverity: (input.task.sonar_severity as SonarSeverity | null) ?? null,
    callerCount,
    priorFailuresOnTarget: input.task.attempt_count,
  });

  if (risk.tier === "TIER_3_RED") {
    const advisory = input.modelBundle
      ? await generateOmegaEscalationAdvisory(input.task, risk, input.modelBundle, input.ledger)
      : buildDeterministicAdvisory(input.task, risk);

    input.repository.transitionTask(input.task.task_id, "ESCALATED_RED", {
      riskScore: risk.score,
      riskTier: risk.tier,
      riskFactors: risk.factors.map((f) => ({ ...f })),
      allowedPaths: [],
      maxDiffLines: 0,
      escalation: { ...advisory },
    });

    input.eventLogger.append({
      shiftId: input.task.shift_id,
      taskId: input.task.task_id,
      eventType: "ESCALATED_RED",
      agentName: "RiskAssessorAgent",
      payload: {
        score: risk.score,
        hardRedlineReason: risk.hardRedlineReason,
        targetFiles,
        summary: advisory.summary,
      },
    });

    return {
      taskId: input.task.task_id,
      risk,
      escalationAdvisory: advisory,
    };
  }

  input.repository.transitionTask(input.task.task_id, "ASSESSING", {
    riskScore: risk.score,
    riskTier: risk.tier,
    riskFactors: risk.factors.map((f) => ({ ...f })),
    allowedPaths: risk.allowedPaths,
    maxDiffLines: risk.maxDiffLines,
  });

  return {
    taskId: input.task.task_id,
    risk,
    escalationAdvisory: null,
  };
}
