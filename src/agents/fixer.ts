import path from "node:path";
import type { RiskTier } from "../config/policy.js";
import {
  createTaskWorktree,
  getWorktreeDiff,
  resetTaskWorktree,
  type WorktreeDiffResult,
  type WorktreeHandle,
} from "../git/worktree-manager.js";
import type { DriftZeroMemoryService } from "../omega/memory.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import { estimateModelCostUsd, type TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import { buildTirionPrompt } from "../tirion/prompt-builder.js";
import type { HeadlessTirionRunner, TirionRunOutcome } from "../tirion/runner.js";

export interface FixerAgentInput {
  readonly task: TaskRow;
  readonly attemptNumber: number;
  readonly repoRoot: string;
  readonly repoKey: string;
  readonly baseBranch: string;
  readonly worktreesRoot: string;
  readonly attemptsRootDir: string;
  readonly testCommand: string;
  readonly timeoutSec: number;
  readonly existingWorktree?: WorktreeHandle | null;
  readonly priorFailureDiagnostics?: ReadonlyArray<string>;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly memory: DriftZeroMemoryService;
  readonly tirionRunner: HeadlessTirionRunner;
}

export interface FixerAgentOutput {
  readonly attemptId: string;
  readonly worktree: WorktreeHandle;
  readonly tirionOutcome: TirionRunOutcome;
  readonly diff: WorktreeDiffResult;
}

/**
 * Agent 3: FixerAgent
 * Manages the isolated Git worktree sandbox, recalls verified institutional memory lessons,
 * constructs the constrained 5-section prompt, and executes Headless Tirion with
 * automatic cross-provider fallback and real-time token/cost ledger tracking.
 */
export async function runFixerAgent(input: FixerAgentInput): Promise<FixerAgentOutput> {
  const worktree = input.existingWorktree
    ? (await resetTaskWorktree(input.repoRoot, input.existingWorktree.worktreePath, input.baseBranch),
      input.existingWorktree)
    : await createTaskWorktree({
        repoRoot: input.repoRoot,
        worktreesRoot: input.worktreesRoot,
        taskId: input.task.task_id,
        pillar: input.task.pillar,
        baseBranch: input.baseBranch,
      });

  input.repository.transitionTask(input.task.task_id, "WORKTREE_READY", {
    branchName: worktree.branchName,
    worktreePath: worktree.worktreePath,
    attemptCount: input.attemptNumber,
  });

  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const allowedPaths = input.task.allowed_paths_json
    ? (JSON.parse(input.task.allowed_paths_json) as string[])
    : targetFiles;
  const evidence = JSON.parse(input.task.evidence_json) as Record<string, unknown>;

  const lessons = await input.memory.recallVerifiedLessons({
    repoKey: input.repoKey,
    query: `${input.task.pillar} ${targetFiles.join(" ")} ${input.task.sonar_rule ?? ""}`,
    pillar: input.task.pillar,
    limit: 5,
  });

  const promptText = buildTirionPrompt({
    taskId: input.task.task_id,
    pillar: input.task.pillar,
    riskTier: (input.task.risk_tier as RiskTier | null) ?? "TIER_1_GREEN",
    title: input.task.title,
    targetFiles,
    allowedPaths,
    maxDiffLines: input.task.max_diff_lines ?? 150,
    sonarRule: input.task.sonar_rule,
    sonarSeverity: input.task.sonar_severity,
    evidence,
    testCommand: input.testCommand,
    verifiedMemoryLessons: lessons.map((l) => `[${l.kind}] ${l.content}`),
    attemptNumber: input.attemptNumber,
    priorFailureDiagnostics: input.priorFailureDiagnostics,
  });

  input.repository.transitionTask(input.task.task_id, "FIXING", {
    attemptCount: input.attemptNumber,
  });

  const attemptArtifactsDir = path.join(
    input.attemptsRootDir,
    input.task.task_id,
    `attempt-${input.attemptNumber}`,
  );

  const attemptRow = input.repository.recordAttemptStart({
    taskId: input.task.task_id,
    shiftId: input.task.shift_id,
    attemptNumber: input.attemptNumber,
    providerUsed: "inferway",
    modelUsed: "qwen/qwen4-35b-a3b-uncensored",
  });

  const tirionOutcome = await input.tirionRunner.runTaskAttempt({
    taskId: input.task.task_id,
    attemptNumber: input.attemptNumber,
    worktreePath: worktree.worktreePath,
    attemptArtifactsDir,
    promptText,
    timeoutSec: input.timeoutSec,
    onProviderFallback: (ev) => {
      input.eventLogger.append({
        shiftId: input.task.shift_id,
        taskId: input.task.task_id,
        eventType: "PROVIDER_FALLBACK",
        agentName: "FixerAgent",
        payload: {
          fromProvider: ev.fromRoute.providerProfile,
          fromModel: ev.fromRoute.baseModel,
          toProvider: ev.toRoute.providerProfile,
          toModel: ev.toRoute.baseModel,
          reason: ev.reason,
        },
      });
    },
  });

  const costEst = estimateModelCostUsd(
    tirionOutcome.routeUsed.baseModel,
    tirionOutcome.parsed.inputTokens,
    tirionOutcome.parsed.outputTokens,
  );

  input.ledger.recordLlmUsage({
    shiftId: input.task.shift_id,
    taskId: input.task.task_id,
    agentName: "FixerAgent",
    provider: tirionOutcome.routeUsed.providerProfile,
    model: tirionOutcome.routeUsed.baseModel,
    inputTokens: tirionOutcome.parsed.inputTokens,
    outputTokens: tirionOutcome.parsed.outputTokens,
    latencyMs: tirionOutcome.durationMs,
    isFallback: tirionOutcome.isFallback,
    isFreeTier: tirionOutcome.routeUsed.isFreeTier,
    overrideEstimatedCostUsd: tirionOutcome.parsed.estimatedCostUsd ?? costEst.estimatedCostUsd,
  });

  const diff = await getWorktreeDiff(worktree.worktreePath);

  return {
    attemptId: attemptRow.attempt_id,
    worktree,
    tirionOutcome,
    diff,
  };
}
