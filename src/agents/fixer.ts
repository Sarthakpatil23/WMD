import fs from "node:fs";
import path from "node:path";
import { agent, tool } from "@future-agi/omega-sdk";
import type { RiskTier } from "../config/policy.js";
import {
  createTaskWorktree,
  getWorktreeDiff,
  resetTaskWorktree,
  type WorktreeDiffResult,
  type WorktreeHandle,
} from "../git/worktree-manager.js";
import type { LarkHarnessContext } from "../omega/harness.js";
import type { LarkMemoryService } from "../omega/memory.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import { estimateModelCostUsd, type TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import { buildSurgicalContextPack, type SurgicalContextPack } from "../tirion/context-packer.js";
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
  readonly priorAttemptDiffExcerpt?: string | null;
  readonly harness?: LarkHarnessContext | null;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly memory: LarkMemoryService;
  readonly tirionRunner: HeadlessTirionRunner;
}

export interface FixerAgentOutput {
  readonly attemptId: string;
  readonly worktree: WorktreeHandle;
  readonly tirionOutcome: TirionRunOutcome;
  readonly diff: WorktreeDiffResult;
  readonly diffArtifactPath: string;
  readonly contextPack: SurgicalContextPack;
  readonly omegaAgentId: string;
}

/**
 * Agent 3: FixerAgent (v2 Super-Soldier)
 * Registered as an Omega agent() with typed tool() bindings:
 *   - prepare_worktree
 *   - recall_verified_memory (reads BOTH FileMemoryStore AND Omega Harness verifiedMemoryView!)
 *   - build_context_pack (pre-packs ±45-line code slice, Sonar rule doc, test style sample, fast test cmd)
 *   - invoke_headless_tirion (3-tier cross-provider fallback + diff persistence)
 */
export async function runFixerAgent(input: FixerAgentInput): Promise<FixerAgentOutput> {
  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const allowedPaths = input.task.allowed_paths_json
    ? (JSON.parse(input.task.allowed_paths_json) as string[])
    : targetFiles;
  const evidence = JSON.parse(input.task.evidence_json) as Record<string, unknown>;

  let worktree: WorktreeHandle | null = null;
  let mergedLessons: string[] = [];
  let contextPack: SurgicalContextPack | null = null;
  let tirionOutcome: TirionRunOutcome | null = null;

  const prepareWorktreeTool = tool({
    name: "prepare_worktree",
    description: "Creates or resets the isolated git worktree sandbox for this task.",
    execute: async () => {
      worktree = input.existingWorktree
        ? (await resetTaskWorktree(input.repoRoot, input.existingWorktree.worktreePath, input.baseBranch),
          input.existingWorktree)
        : await createTaskWorktree({
            repoRoot: input.repoRoot,
            worktreesRoot: input.worktreesRoot,
            taskId: input.task.task_id,
            pillar: input.task.pillar,
            baseBranch: input.baseBranch,
          });
      return { branchName: worktree.branchName, worktreePath: worktree.worktreePath };
    },
  });

  const recallMemoryTool = tool({
    name: "recall_verified_memory",
    description: "Recalls verified repository conventions from Omega FileMemoryStore and Harness verifiedMemoryView.",
    execute: async () => {
      const fileLessons = await input.memory.recallVerifiedLessons({
        repoKey: input.repoKey,
        query: `${input.task.pillar} ${targetFiles.join(" ")} ${input.task.sonar_rule ?? ""}`,
        pillar: input.task.pillar,
        limit: 4,
      });
      const harnessFacts = input.harness ? input.harness.readVerifiedFacts(3) : [];
      const seen = new Set<string>();
      const combined: string[] = [];
      for (const item of [...fileLessons.map((l) => `[${l.kind}] ${l.content}`), ...harnessFacts]) {
        if (!seen.has(item)) {
          seen.add(item);
          combined.push(item);
        }
      }
      mergedLessons = combined.slice(0, 5);
      return { count: mergedLessons.length };
    },
  });

  const buildContextPackTool = tool({
    name: "build_context_pack",
    description: "Deterministically pre-packs target source slice, Sonar rule guidance, test style sample, and fast test command.",
    execute: () => {
      contextPack = buildSurgicalContextPack({
        repoRoot: worktree?.worktreePath ?? input.repoRoot,
        pillar: input.task.pillar,
        targetFiles,
        evidence,
        fullTestCommand: input.testCommand,
      });
      return {
        estimatedChars: contextPack.estimatedChars,
        fastTargetedTestCommand: contextPack.fastTargetedTestCommand,
      };
    },
  });

  const attemptArtifactsDir = path.join(
    input.attemptsRootDir,
    input.task.task_id,
    `attempt-${input.attemptNumber}`,
  );

  const invokeTirionTool = tool({
    name: "invoke_headless_tirion",
    description: "Executes headless Tirion inside the isolated worktree with 3-tier cross-provider fallback.",
    execute: async () => {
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
        contextPack,
        verifiedMemoryLessons: mergedLessons,
        attemptNumber: input.attemptNumber,
        priorFailureDiagnostics: input.priorFailureDiagnostics,
        priorAttemptDiffExcerpt: input.priorAttemptDiffExcerpt,
      });

      tirionOutcome = await input.tirionRunner.runTaskAttempt({
        taskId: input.task.task_id,
        attemptNumber: input.attemptNumber,
        worktreePath: worktree!.worktreePath,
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
              fromKeySlot: ev.fromRoute.keySlot ?? ev.fromRoute.providerProfile,
              fromModel: ev.fromRoute.baseModel,
              toProvider: ev.toRoute.providerProfile,
              toKeySlot: ev.toRoute.keySlot ?? ev.toRoute.providerProfile,
              toModel: ev.toRoute.baseModel,
              reason: ev.reason,
              contextCarryoverMode: ev.contextCarryoverMode,
              resumedSessionId: ev.resumedSessionId,
            },
          });
        },
      });
      return { exitCode: tirionOutcome.parsed.exitCode, modelUsed: tirionOutcome.routeUsed.baseModel };
    },
  });

  // Register governed Omega FixerOrchestrator agent specification with its 4 typed tools
  const fixerAgent = agent({
    name: "FixerOrchestrator",
    instructions:
      "Execute isolated worktree preparation, verified memory recall, surgical context packing, and headless Tirion remediation in strict sequence.",
    tools: [prepareWorktreeTool, recallMemoryTool, buildContextPackTool, invokeTirionTool],
  });

  // Execute the governed Omega tool chain deterministically (zero wasted orchestration tokens)
  const toolCtx = { agentId: fixerAgent.spec.id, runId: input.task.task_id } as never;
  await prepareWorktreeTool.execute({}, toolCtx);

  const readyWorktree = worktree!;
  input.repository.transitionTask(input.task.task_id, "WORKTREE_READY", {
    branchName: readyWorktree.branchName,
    worktreePath: readyWorktree.worktreePath,
    attemptCount: input.attemptNumber,
  });

  await recallMemoryTool.execute({}, toolCtx);
  await buildContextPackTool.execute({}, toolCtx);

  input.repository.transitionTask(input.task.task_id, "FIXING", {
    attemptCount: input.attemptNumber,
  });

  const initialRoute = input.tirionRunner.getRoutes()[0];
  const attemptRow = input.repository.recordAttemptStart({
    taskId: input.task.task_id,
    shiftId: input.task.shift_id,
    attemptNumber: input.attemptNumber,
    providerUsed: initialRoute?.keySlot ?? initialRoute?.providerProfile ?? "inferway",
    modelUsed: initialRoute?.baseModel ?? "qwen/qwen4-35b-a3b-uncensored",
  });

  await invokeTirionTool.execute({}, toolCtx);
  const completedOutcome = tirionOutcome!;

  const costEst = estimateModelCostUsd(
    completedOutcome.routeUsed.baseModel,
    completedOutcome.parsed.inputTokens,
    completedOutcome.parsed.outputTokens,
  );

  input.ledger.recordLlmUsage({
    shiftId: input.task.shift_id,
    taskId: input.task.task_id,
    agentName: "FixerAgent",
    provider: completedOutcome.routeUsed.keySlot ?? completedOutcome.routeUsed.providerProfile,
    model: completedOutcome.routeUsed.baseModel,
    inputTokens: completedOutcome.parsed.inputTokens,
    outputTokens: completedOutcome.parsed.outputTokens,
    latencyMs: completedOutcome.durationMs,
    isFallback: completedOutcome.isFallback,
    isFreeTier: completedOutcome.routeUsed.isFreeTier,
    overrideEstimatedCostUsd: completedOutcome.parsed.estimatedCostUsd ?? costEst.estimatedCostUsd,
  });

  const diff = await getWorktreeDiff(readyWorktree.worktreePath);

  // Persist exact unified diff artifact so Verifier, Adversarial Critic, Publisher & Dashboard share one source of truth
  fs.mkdirSync(attemptArtifactsDir, { recursive: true });
  const diffArtifactPath = path.join(attemptArtifactsDir, "verified.diff");
  fs.writeFileSync(diffArtifactPath, diff.unifiedDiff, "utf8");

  return {
    attemptId: attemptRow.attempt_id,
    worktree: readyWorktree,
    tirionOutcome: completedOutcome,
    diff,
    diffArtifactPath,
    contextPack: contextPack!,
    omegaAgentId: fixerAgent.spec.id,
  };
}
