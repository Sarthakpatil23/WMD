import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import { countFileCallers, scoreTaskRisk, type RiskScoreResult } from "../engines/risk-engine.js";
import type { SonarIssueType, SonarSeverity } from "../engines/sonarqube-client.js";
import { extractRunOutputText, parseJsonObjectFromText } from "../omega/json-utils.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import { readNumberedCodeSlice } from "../tirion/context-packer.js";

export interface EscalationAdvisory {
  readonly summary: string;
  readonly cweOrCategory?: string;
  readonly rootCause: string;
  readonly blastRadius: string;
  readonly recommendedFixStrategy: ReadonlyArray<string>;
  readonly suggestedPatchHint?: string;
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
  /**
   * Status to persist for approved TIER_1_GREEN / TIER_2_YELLOW tasks.
   * Defaults to "ASSESSING" (in-flight single-task mode); batch `/assess` passes "PENDING"
   * so pre-assessed tasks wait cleanly in queue without triggering false crash recovery.
   */
  readonly approvedStatus?: "ASSESSING" | "PENDING";
}

function buildDeterministicAdvisory(task: TaskRow, risk: RiskScoreResult): EscalationAdvisory {
  const targetFiles = JSON.parse(task.target_files_json) as string[];
  const reason = risk.hardRedlineReason ?? `Blast-radius score reached ${risk.score}/100 (TIER_3_RED)`;

  return {
    summary: `Intentionally left untouched: ${task.title}`,
    cweOrCategory: task.sonar_rule ?? task.sonar_type ?? "HIGH_RISK_CHANGE",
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
  repoRoot: string,
  risk: RiskScoreResult,
  modelBundle: OmegaModelBundle,
  ledger: TokenBudgetLedger,
): Promise<EscalationAdvisory> {
  const fallback = buildDeterministicAdvisory(task, risk);
  const targetFiles = JSON.parse(task.target_files_json) as string[];
  const evidence = JSON.parse(task.evidence_json) as Record<string, unknown>;
  const targetLine = typeof evidence.line === "number" ? evidence.line : null;
  const codeSlice = targetFiles[0]
    ? readNumberedCodeSlice(repoRoot, targetFiles[0], targetLine, 30, 2500)
    : null;

  try {
    const inspectCodeSliceTool = tool({
      name: "inspect_code_slice",
      description: "Returns the read-only ±30-line source code slice around the flagged high-risk finding.",
      execute: () => ({ file: targetFiles[0] ?? null, line: targetLine, slice: codeSlice }),
    });

    const advisorAgent = agent({
      name: "RiskAssessorAdvisor",
      model: modelBundle.fastId,
      tools: [inspectCodeSliceTool],
      instructions: [
        "You are a Staff Security & Reliability Architect writing a code-grounded escalation brief for a Tier 3 RED finding that Lark intentionally refused to modify overnight.",
        "NEVER tell the system to edit files; instead provide concrete, code-aware remediation guidance based on the actual source lines.",
        "Return ONLY valid JSON with keys:",
        "summary (string), cweOrCategory (string), rootCause (string), blastRadius (string),",
        "recommendedFixStrategy (array of 3 concise steps), suggestedPatchHint (short safe code pattern snippet, <= 12 lines),",
        "manualVerificationSteps (array of 2 concise checks).",
      ].join(" "),
    });

    const startedAt = Date.now();
    const prompt = JSON.stringify({
      taskId: task.task_id,
      title: task.title,
      pillar: task.pillar,
      targetFiles,
      sonarRule: task.sonar_rule,
      sonarSeverity: task.sonar_severity,
      sonarType: task.sonar_type,
      riskScore: risk.score,
      hardRedlineReason: risk.hardRedlineReason,
      evidence,
      sourceCodeSlice: codeSlice,
    });

    const output = await runAgent(advisorAgent, prompt, {
      providers: [...modelBundle.providers],
    });
    const latencyMs = Date.now() - startedAt;

    const rawText = extractRunOutputText(output.content);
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

    const parsed = parseJsonObjectFromText<Partial<EscalationAdvisory>>(rawText);
    if (
      parsed &&
      typeof parsed.summary === "string" &&
      typeof parsed.rootCause === "string" &&
      typeof parsed.blastRadius === "string" &&
      Array.isArray(parsed.recommendedFixStrategy) &&
      Array.isArray(parsed.manualVerificationSteps)
    ) {
      return {
        summary: parsed.summary,
        cweOrCategory: typeof parsed.cweOrCategory === "string" ? parsed.cweOrCategory : fallback.cweOrCategory,
        rootCause: parsed.rootCause,
        blastRadius: parsed.blastRadius,
        recommendedFixStrategy: parsed.recommendedFixStrategy.map(String),
        suggestedPatchHint: typeof parsed.suggestedPatchHint === "string" ? parsed.suggestedPatchHint : undefined,
        manualVerificationSteps: parsed.manualVerificationSteps.map(String),
      };
    }

    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Agent 2: RiskAssessorAgent (v2 Super-Soldier)
 * Computes deterministic Blast-Radius score (0–100) before any file is touched.
 * Tier 3 Red tasks are immediately persisted as ESCALATED_RED with zero code modifications,
 * enriched with a code-slice-aware Staff Security Architect advisory and safe patch hint.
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
      ? await generateOmegaEscalationAdvisory(
          input.task,
          input.repoRoot,
          risk,
          input.modelBundle,
          input.ledger,
        )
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
        cweOrCategory: advisory.cweOrCategory ?? null,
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

  input.repository.transitionTask(input.task.task_id, input.approvedStatus ?? "ASSESSING", {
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
