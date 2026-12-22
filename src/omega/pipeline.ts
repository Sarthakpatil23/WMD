import path from "node:path";
import { runFixerAgent } from "../agents/fixer.js";
import { runPublisherAgent } from "../agents/publisher.js";
import {
  runReporterAgent,
  synthesizeExecutiveBriefWithOmega,
  type HtmlReportRenderer,
  type MorningReportPayload,
} from "../agents/reporter.js";
import { runRiskAssessorAgent } from "../agents/risk-assessor.js";
import { runScoutAgent } from "../agents/scout.js";
import { runVerifierAgent, type WorktreeTestRunner } from "../agents/verifier.js";
import { RETRY_POLICY, type DriftPillar } from "../config/policy.js";
import type { FileCoverageRecord } from "../engines/coverage-scanner.js";
import type { SonarQubeClient } from "../engines/sonarqube-client.js";
import type { GitHubPublisher } from "../git/github-publisher.js";
import { removeTaskWorktree, type WorktreeHandle } from "../git/worktree-manager.js";
import {
  parseExcludedTaskIdsFromMarkdown,
  writeAssessmentMarkdown,
  writeScoutIssuesMarkdown,
} from "../report/stage-markdown.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { ShiftStatus, StateRepository, TaskRow } from "../state/repository.js";
import type { HeadlessTirionRunner } from "../tirion/runner.js";
import type { LarkHarnessContext } from "./harness.js";
import type { LarkMemoryService } from "./memory.js";
import type { OmegaModelBundle } from "./models.js";
import { recoverShiftOnStartup, type CrashRecoverySummary } from "./recovery.js";

export interface ShiftPipelineOptions {
  readonly shiftId: string;
  readonly repoRoot: string;
  readonly repoSlug: string;
  readonly repoKey: string;
  readonly baseBranch: string;
  readonly stateDir: string;
  readonly runsRootDir: string;
  readonly testCommand: string;
  readonly tirionTimeoutSec: number;
  readonly maxTaskTokens: number;
  readonly targetDurationSec: number;
  readonly maxTasksToProcess?: number;
  readonly dryRunPublish?: boolean;
  readonly skipInitialScout?: boolean;
  readonly autoAssessPending?: boolean;
  readonly keepShiftRunningOnLimit?: boolean;
  readonly ignoreShiftStartClock?: boolean;
  readonly pillarFilter?: DriftPillar;
  readonly taskIdFilter?: string;
  readonly excludedTaskIds?: ReadonlySet<string>;
  readonly warnings?: ReadonlyArray<string>;
  readonly baselineTestsPassed?: number;
  readonly baselineCoverage?: ReadonlyMap<string, FileCoverageRecord>;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly harness: LarkHarnessContext;
  readonly memory: LarkMemoryService;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly sonarClient?: SonarQubeClient | null;
  readonly tirionRunner: HeadlessTirionRunner;
  readonly publisher: GitHubPublisher;
  readonly testRunner?: WorktreeTestRunner;
  readonly htmlRenderer?: HtmlReportRenderer;
  readonly abortSignal?: AbortSignal;
}

export interface ShiftPipelineResult {
  readonly shiftId: string;
  readonly finalStatus: ShiftStatus;
  readonly recovery: CrashRecoverySummary;
  readonly tasksProcessed: number;
  readonly tasksFixed: number;
  readonly autoAssessedCount: number;
  readonly excludedSkippedCount: number;
  readonly assessmentMarkdownPath: string | null;
  readonly scoutMarkdownPath: string | null;
  readonly resumedFromCheckpointId: string | null;
  readonly latestCheckpointId: string | null;
  readonly checkpointsWritten: number;
  readonly report: MorningReportPayload;
}

export interface AssessStageOptions {
  readonly shiftId: string;
  readonly repoRoot: string;
  readonly runsRootDir: string;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly ledger: TokenBudgetLedger;
  readonly harness?: LarkHarnessContext | null;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly excludedTaskIds?: ReadonlySet<string>;
}

export interface AssessStageResult {
  readonly shiftId: string;
  readonly assessedCount: number;
  readonly greenCount: number;
  readonly yellowCount: number;
  readonly redCount: number;
  readonly totalTasks: number;
  readonly assessmentMarkdownPath: string;
}

/**
 * Batch Risk Assessment stage (`/assess`, or auto-triggered before `/fix`).
 * Scores every unassessed PENDING task in SQLite, persists Tier 1/2 tasks as PENDING
 * (preventing false crash recovery), immediately escalates Tier 3 Red untouched with
 * Staff Security Architect advisories, and atomically writes `runs/<shift-id>/assessment.md`.
 */
export async function runAssessStage(opts: AssessStageOptions): Promise<AssessStageResult> {
  const unassessed = opts.repository.getUnassessedPendingTasks(opts.shiftId);
  let greenCount = 0;
  let yellowCount = 0;
  let redCount = 0;

  for (const task of unassessed) {
    const riskOut = await runRiskAssessorAgent({
      task,
      repoRoot: opts.repoRoot,
      repository: opts.repository,
      eventLogger: opts.eventLogger,
      ledger: opts.ledger,
      modelBundle: opts.modelBundle,
      approvedStatus: "PENDING",
    });

    if (riskOut.risk.tier === "TIER_1_GREEN") {
      greenCount += 1;
    } else if (riskOut.risk.tier === "TIER_2_YELLOW") {
      yellowCount += 1;
    } else {
      redCount += 1;
      if (opts.harness) {
        const receipt = opts.harness.issueHandoff({
          fromAgent: "RiskAssessorAgent",
          toAgent: "ReporterAgent",
          taskId: task.task_id,
          summary: "Escalated TIER_3_RED untouched during batch assessment",
        });
        opts.eventLogger.append({
          shiftId: opts.shiftId,
          taskId: task.task_id,
          eventType: "HANDOFF",
          agentName: "RiskAssessorAgent",
          payload: {
            receiptId: receipt.id,
            fromAgent: "RiskAssessorAgent",
            toAgent: "ReporterAgent",
            summary: "Escalated TIER_3_RED untouched during batch assessment",
          },
        });
      }
    }
  }

  const snapshot = opts.repository.getShiftSnapshot(opts.shiftId);
  const assessmentMarkdownPath = writeAssessmentMarkdown({
    shift: snapshot.shift,
    tasks: snapshot.tasks,
    runsRootDir: opts.runsRootDir,
    excludedTaskIds: opts.excludedTaskIds,
  });

  if (unassessed.length > 0) {
    opts.eventLogger.append({
      shiftId: opts.shiftId,
      eventType: "ASSESS_COMPLETED",
      agentName: "RiskAssessorAgent",
      payload: {
        assessedCount: unassessed.length,
        greenCount,
        yellowCount,
        redCount,
        assessmentMarkdownPath,
      },
    });
  }

  return {
    shiftId: opts.shiftId,
    assessedCount: unassessed.length,
    greenCount,
    yellowCount,
    redCount,
    totalTasks: snapshot.tasks.length,
    assessmentMarkdownPath,
  };
}

function recordHandoff(
  opts: ShiftPipelineOptions,
  fromAgent: string,
  toAgent: string,
  taskId: string,
  summary: string,
): void {
  const receipt = opts.harness.issueHandoff({
    fromAgent,
    toAgent,
    taskId,
    summary,
  });
  opts.eventLogger.append({
    shiftId: opts.shiftId,
    taskId,
    eventType: "HANDOFF",
    agentName: fromAgent,
    payload: {
      receiptId: receipt.id,
      fromAgent,
      toAgent,
      summary,
    },
  });
}

async function processSingleTask(
  task: TaskRow,
  opts: ShiftPipelineOptions,
  worktreesRoot: string,
  attemptsRootDir: string,
): Promise<void> {
  // 1. RiskAssessorAgent (Reuse pre-assessed score/tier if `/assess` already ran; otherwise assess now)
  const isPreAssessed =
    task.risk_tier !== null &&
    task.risk_score !== null &&
    task.allowed_paths_json !== null &&
    task.max_diff_lines !== null;

  let resolvedTier = task.risk_tier;
  let resolvedScore = task.risk_score ?? 0;

  if (!isPreAssessed) {
    const riskOut = await runRiskAssessorAgent({
      task,
      repoRoot: opts.repoRoot,
      repository: opts.repository,
      eventLogger: opts.eventLogger,
      ledger: opts.ledger,
      modelBundle: opts.modelBundle,
    });
    resolvedTier = riskOut.risk.tier;
    resolvedScore = riskOut.risk.score;
  }

  if (resolvedTier === "TIER_3_RED") {
    if (task.status !== "ESCALATED_RED") {
      opts.repository.transitionTask(task.task_id, "ESCALATED_RED", {
        allowedPaths: [],
        maxDiffLines: 0,
      });
    }
    recordHandoff(opts, "RiskAssessorAgent", "ReporterAgent", task.task_id, "Escalated TIER_3_RED untouched");
    return;
  }

  recordHandoff(
    opts,
    "RiskAssessorAgent",
    "FixerAgent",
    task.task_id,
    `Approved ${resolvedTier ?? "TIER_1_GREEN"} (score ${resolvedScore}/100)${isPreAssessed ? " [pre-assessed]" : ""}`,
  );

  // 2. Bounded Fixer -> Verifier loop (max 2 attempts)
  const maxAttempts = task.max_attempts || RETRY_POLICY.maxTaskAttempts;
  let activeWorktree: WorktreeHandle | null = null;
  let priorDiagnostics: ReadonlyArray<string> = [];
  let priorAttemptDiffExcerpt: string | null = null;
  let latestTask = opts.repository.getTask(task.task_id) ?? task;

  for (let attempt = latestTask.attempt_count + 1; attempt <= maxAttempts; attempt += 1) {
    const budgetCheck = opts.ledger.checkBudgetAvailable(opts.shiftId, {
      taskId: task.task_id,
      maxTaskTokens: opts.maxTaskTokens,
    });
    if (!budgetCheck.allowed) {
      opts.repository.transitionTask(task.task_id, "SKIPPED_FAILED", {
        worktreePath: null,
        lastError: budgetCheck.reason ?? "Budget/token ceiling reached",
      });
      if (activeWorktree) {
        await removeTaskWorktree({
          repoRoot: opts.repoRoot,
          worktreePath: activeWorktree.worktreePath,
          branchName: activeWorktree.branchName,
          deleteLocalBranch: true,
        });
      }
      return;
    }

    const fixOut = await runFixerAgent({
      task: latestTask,
      attemptNumber: attempt,
      repoRoot: opts.repoRoot,
      repoKey: opts.repoKey,
      baseBranch: opts.baseBranch,
      worktreesRoot,
      attemptsRootDir,
      testCommand: opts.testCommand,
      timeoutSec: opts.tirionTimeoutSec,
      existingWorktree: activeWorktree,
      priorFailureDiagnostics: priorDiagnostics,
      priorAttemptDiffExcerpt,
      harness: opts.harness,
      repository: opts.repository,
      ledger: opts.ledger,
      eventLogger: opts.eventLogger,
      memory: opts.memory,
      tirionRunner: opts.tirionRunner,
    });
    activeWorktree = fixOut.worktree;
    latestTask = opts.repository.getTask(task.task_id) ?? latestTask;

    recordHandoff(
      opts,
      "FixerAgent",
      "VerifierAgent",
      task.task_id,
      `Attempt ${attempt} exited ${fixOut.tirionOutcome.parsed.exitCode} (+${fixOut.diff.insertions}/-${fixOut.diff.deletions})`,
    );

    const verdict = await runVerifierAgent({
      task: latestTask,
      attemptId: fixOut.attemptId,
      worktreePath: fixOut.worktree.worktreePath,
      repoKey: opts.repoKey,
      tirionOutcome: fixOut.tirionOutcome,
      diff: fixOut.diff,
      testCommand: opts.testCommand,
      baselineTestsPassed: opts.baselineTestsPassed ?? 0,
      baselineCoverage: opts.baselineCoverage,
      testRunner: opts.testRunner,
      modelBundle: opts.modelBundle,
      harness: opts.harness,
      ledger: opts.ledger,
      eventLogger: opts.eventLogger,
      repository: opts.repository,
      memory: opts.memory,
    });

    if (verdict.passed) {
      const criticNote = verdict.criticVerdict
        ? ` + Critic ${verdict.criticVerdict.score}/10`
        : "";
      recordHandoff(
        opts,
        "VerifierAgent",
        "PublisherAgent",
        task.task_id,
        `Closed 5-stage gate PASS${criticNote}`,
      );
      await runPublisherAgent({
        task: opts.repository.getTask(task.task_id) ?? latestTask,
        worktree: fixOut.worktree,
        repoRoot: opts.repoRoot,
        repoSlug: opts.repoSlug,
        unifiedDiff: fixOut.diff.unifiedDiff,
        verdict,
        dryRun: opts.dryRunPublish,
        modelBundle: opts.modelBundle,
        ledger: opts.ledger,
        repository: opts.repository,
        eventLogger: opts.eventLogger,
        publisher: opts.publisher,
      });
      return;
    }

    priorDiagnostics = verdict.failureDiagnostics;
    priorAttemptDiffExcerpt = fixOut.diff.unifiedDiff.slice(0, 2_500) || null;
    if (attempt < maxAttempts) {
      opts.repository.transitionTask(task.task_id, "RETRY_WAIT", {
        lastError: priorDiagnostics[0] ?? "Verification failed; scheduling bounded retry",
      });
    } else {
      opts.repository.transitionTask(task.task_id, "SKIPPED_FAILED", {
        worktreePath: null,
        lastError: priorDiagnostics.join(" | "),
      });
      await removeTaskWorktree({
        repoRoot: opts.repoRoot,
        worktreePath: fixOut.worktree.worktreePath,
        branchName: fixOut.worktree.branchName,
        deleteLocalBranch: true,
      });
      opts.eventLogger.append({
        shiftId: opts.shiftId,
        taskId: task.task_id,
        eventType: "TASK_SKIPPED",
        agentName: "VerifierAgent",
        payload: {
          attempts: attempt,
          failedStage: verdict.failedStage,
          diagnostics: priorDiagnostics,
        },
      });
    }
  }
}

/**
 * Main Durable Omega Shift Loop.
 * 1. Runs deterministic Startup Crash Recovery before touching new work.
 * 2. Discovers backlog via ScoutAgent when queue is empty.
 * 3. Processes tasks sequentially with incremental atomic Morning Report updates.
 * 4. Terminates cleanly on duration target, budget cap, queue exhaustion, or abort signal.
 */
export async function runShiftPipeline(opts: ShiftPipelineOptions): Promise<ShiftPipelineResult> {
  const worktreesRoot = path.resolve(opts.stateDir, "worktrees");
  const attemptsRootDir = path.resolve(opts.stateDir, "attempts", opts.shiftId);

  const recovery = await recoverShiftOnStartup({
    shiftId: opts.shiftId,
    repoRoot: opts.repoRoot,
    repoSlug: opts.repoSlug,
    worktreesRoot,
    repository: opts.repository,
    eventLogger: opts.eventLogger,
    publisher: opts.publisher,
    dryRunPublish: opts.dryRunPublish,
  });

  if (recovery.lockBlockedByPid !== null) {
    throw new Error(
      `Another Lark shift process (PID ${recovery.lockBlockedByPid}) is already running`,
    );
  }

  let finalStatus: ShiftStatus = "COMPLETED";
  let tasksFixed = 0;
  let autoEscalatedRedCount = 0;
  let autoAssessedCount = 0;
  let scoutMarkdownPath: string | null = null;
  let assessmentMarkdownPath: string | null = null;
  let checkpointsWritten = 0;
  let latestCheckpointId: string | null = null;
  let fatalErrorMessage: string | null = null;

  const priorCheckpoint = await opts.harness.getLatestCheckpoint(opts.shiftId).catch(() => undefined);
  const resumedFromCheckpointId = priorCheckpoint?.checkpointId ?? null;
  if (resumedFromCheckpointId) {
    latestCheckpointId = resumedFromCheckpointId;
  }

  const completedStages = new Set<string>(
    resumedFromCheckpointId ? ["recovery"] : [],
  );

  const saveOmegaCheckpoint = async (cp: {
    readonly stage: "recovery" | "scout" | "assess" | "task_loop" | "report";
    readonly phase: "after_superstep" | "waiting" | "failed" | "finished";
    readonly nextStages: ReadonlyArray<string>;
    readonly taskId?: string | null;
    readonly extraState?: Record<string, string | number | boolean | null>;
  }): Promise<void> => {
    try {
      const snap = opts.repository.getShiftSnapshot(opts.shiftId);
      const econ = opts.ledger.getCostBreakdown(opts.shiftId);
      const readyPrs = snap.tasks.filter(
        (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_1_GREEN",
      ).length;
      const draftPrs = snap.tasks.filter(
        (t) => t.status === "COMPLETED" && t.risk_tier === "TIER_2_YELLOW",
      ).length;
      const redEscalations = snap.tasks.filter((t) => t.status === "ESCALATED_RED").length;
      const skipped = snap.tasks.filter((t) => t.status === "SKIPPED_FAILED").length;
      const pending = snap.tasks.filter((t) => t.status === "PENDING").length;

      completedStages.add(cp.stage);
      const recorded = await opts.harness.recordCheckpoint({
        shiftId: opts.shiftId,
        stage: cp.stage,
        phase: cp.phase,
        completedStages: Array.from(completedStages),
        nextStages: cp.nextStages,
        startedAt: snap.shift.started_at,
        state: {
          repoSlug: opts.repoSlug,
          finalStatus,
          tasksFixed,
          readyPrs,
          draftPrs,
          redEscalations,
          skipped,
          pending,
          listSpendUsd: econ.listPriceEquivalentUsd,
          lastTaskId: cp.taskId ?? null,
          ...(cp.extraState ?? {}),
        },
      });
      latestCheckpointId = recorded.checkpointId;
      checkpointsWritten += 1;
      opts.eventLogger.append({
        shiftId: opts.shiftId,
        taskId: cp.taskId ?? null,
        eventType: "OMEGA_CHECKPOINT",
        agentName: "OmegaCheckpointer",
        payload: {
          checkpointId: recorded.checkpointId,
          superstep: recorded.superstep,
          stage: cp.stage,
          phase: recorded.phase,
          pending,
          readyPrs,
          redEscalations,
        },
      });
    } catch {
      // Never abort a shift due to auxiliary checkpoint serialization error
    }
  };

  const markdownExcluded = parseExcludedTaskIdsFromMarkdown(opts.runsRootDir, opts.shiftId);
  const effectiveExcluded = new Set<string>([
    ...markdownExcluded,
    ...(opts.excludedTaskIds ?? []),
  ]);

  try {
    if (!recovery.recoveredFromCrash) {
      opts.eventLogger.append({
        shiftId: opts.shiftId,
        eventType: "SHIFT_STARTED",
        agentName: "Pipeline",
        payload: {
          repoRoot: opts.repoRoot,
          repoSlug: opts.repoSlug,
          targetDurationSec: opts.targetDurationSec,
          resumedFromCheckpointId,
        },
      });
    } else {
      await saveOmegaCheckpoint({
        stage: "recovery",
        phase: "after_superstep",
        nextStages: ["scout", "assess", "task_loop"],
        extraState: {
          recoveredFromCrash: true,
          resumedFromCheckpointId,
          crashRecoveryCount: recovery.crashRecoveryCount,
        },
      });
    }

    const shiftRow = opts.repository.getShiftOrThrow(opts.shiftId);
    const shiftStartMs = opts.ignoreShiftStartClock ? Date.now() : Date.parse(shiftRow.started_at);

    try {
      // Initial Scout pass if no pending tasks exist yet (skipped in fix-only mode)
      if (
        !opts.skipInitialScout &&
        opts.repository.getShiftSnapshot(opts.shiftId).tasks.every((t) => t.status !== "PENDING")
      ) {
        const scoutOut = await runScoutAgent({
          shiftId: opts.shiftId,
          repoRoot: opts.repoRoot,
          sonarClient: opts.sonarClient,
          modelBundle: opts.modelBundle,
          repository: opts.repository,
          eventLogger: opts.eventLogger,
        });
        const postScoutSnapshot = opts.repository.getShiftSnapshot(opts.shiftId);
        scoutMarkdownPath = writeScoutIssuesMarkdown({
          shift: postScoutSnapshot.shift,
          tasks: postScoutSnapshot.tasks,
          runsRootDir: opts.runsRootDir,
          falsePositivesDropped: scoutOut.falsePositivesDroppedCount,
          warnings: opts.warnings,
        });
        await saveOmegaCheckpoint({
          stage: "scout",
          phase: "after_superstep",
          nextStages: ["assess"],
          extraState: { discoveredCount: scoutOut.discoveredCount },
        });
      }

      // Auto-assess any unassessed PENDING tasks before fixing (guarantees Green -> Yellow order & Red untouched)
      const shouldAutoAssess = opts.autoAssessPending ?? true;
      if (shouldAutoAssess && opts.repository.getUnassessedPendingTasks(opts.shiftId).length > 0) {
        const assessOut = await runAssessStage({
          shiftId: opts.shiftId,
          repoRoot: opts.repoRoot,
          runsRootDir: opts.runsRootDir,
          repository: opts.repository,
          eventLogger: opts.eventLogger,
          ledger: opts.ledger,
          harness: opts.harness,
          modelBundle: opts.modelBundle,
          excludedTaskIds: effectiveExcluded,
        });
        autoAssessedCount = assessOut.assessedCount;
        autoEscalatedRedCount = assessOut.redCount;
        assessmentMarkdownPath = assessOut.assessmentMarkdownPath;
        await saveOmegaCheckpoint({
          stage: "assess",
          phase: "after_superstep",
          nextStages: ["task_loop"],
          extraState: {
            assessedCount: assessOut.assessedCount,
            redCount: assessOut.redCount,
          },
        });
      }

      while (true) {
        if (opts.abortSignal?.aborted) {
          finalStatus = "INTERRUPTED";
          break;
        }

        if (opts.maxTasksToProcess !== undefined && tasksFixed >= opts.maxTasksToProcess) {
          const remaining = opts.repository
            .listPendingTasks(opts.shiftId)
            .filter((t) => !effectiveExcluded.has(t.task_id));
          finalStatus = opts.keepShiftRunningOnLimit && remaining.length > 0 ? "RUNNING" : "COMPLETED";
          break;
        }

        const elapsedSec = (Date.now() - shiftStartMs) / 1_000;
        if (elapsedSec >= opts.targetDurationSec) {
          finalStatus = "COMPLETED";
          break;
        }

        const budget = opts.ledger.checkBudgetAvailable(opts.shiftId);
        if (!budget.allowed) {
          finalStatus = "BUDGET_CAPPED";
          opts.eventLogger.append({
            shiftId: opts.shiftId,
            eventType: "BUDGET_CAP_REACHED",
            agentName: "Pipeline",
            payload: {
              totalSpendUsd: budget.totalSpendUsd,
              budgetCapUsd: budget.budgetCapUsd,
            },
          });
          break;
        }

        const nextTask = opts.repository.claimNextPendingTask(opts.shiftId, {
          pillar: opts.pillarFilter,
          taskId: opts.taskIdFilter,
          excludedTaskIds: effectiveExcluded,
        });
        if (!nextTask) {
          const remainingAll = opts.repository
            .listPendingTasks(opts.shiftId)
            .filter((t) => !effectiveExcluded.has(t.task_id));
          finalStatus =
            opts.keepShiftRunningOnLimit && remainingAll.length > 0 ? "RUNNING" : "QUEUE_EXHAUSTED";
          break;
        }

        await processSingleTask(nextTask, opts, worktreesRoot, attemptsRootDir);
        tasksFixed += 1;

        // Periodic mid-shift SonarQube snapshot refresh every 5 tasks
        if (opts.sonarClient && tasksFixed % 5 === 0) {
          try {
            const snapshot = await opts.sonarClient.getProjectSnapshot();
            opts.repository.updateShiftStatus(opts.shiftId, "RUNNING", { ...snapshot });
            opts.eventLogger.append({
              shiftId: opts.shiftId,
              eventType: "SONAR_REFRESHED",
              agentName: "Pipeline",
              payload: {
                tasksProcessed: tasksFixed + autoEscalatedRedCount,
                qualityGateStatus: snapshot.qualityGateStatus,
                bugs: snapshot.bugs,
                codeSmells: snapshot.codeSmells,
                coveragePct: snapshot.coveragePct,
              },
            });
          } catch {
            // Non-fatal mid-shift telemetry refresh failure
          }
        }

        // Persist durable Omega checkpoint + live assessment.md after every task
        // (Morning Report HTML is intentionally generated only once at shift end / stop)
        const liveSnapshot = opts.repository.getShiftSnapshot(opts.shiftId);
        assessmentMarkdownPath = writeAssessmentMarkdown({
          shift: liveSnapshot.shift,
          tasks: liveSnapshot.tasks,
          runsRootDir: opts.runsRootDir,
          excludedTaskIds: effectiveExcluded,
        });

        await saveOmegaCheckpoint({
          stage: "task_loop",
          phase: "after_superstep",
          nextStages: ["task_loop", "report"],
          taskId: nextTask.task_id,
        });
      }
    } catch (unexpectedError: unknown) {
      finalStatus = "INTERRUPTED";
      fatalErrorMessage =
        unexpectedError instanceof Error ? unexpectedError.message : String(unexpectedError);
      await saveOmegaCheckpoint({
        stage: "task_loop",
        phase: "failed",
        nextStages: ["task_loop"],
        extraState: { fatalError: fatalErrorMessage.slice(0, 240) },
      });
    }

    const tasksProcessed = tasksFixed + autoEscalatedRedCount;
    opts.repository.updateShiftStatus(opts.shiftId, finalStatus);
    if (finalStatus !== "RUNNING") {
      opts.eventLogger.append({
        shiftId: opts.shiftId,
        eventType: "SHIFT_ENDED",
        agentName: "Pipeline",
        payload: {
          finalStatus,
          tasksProcessed,
          tasksFixed,
          ...(fatalErrorMessage ? { error: fatalErrorMessage.slice(0, 240) } : {}),
        },
      });
    }

    const executiveBriefOverride =
      finalStatus === "RUNNING"
        ? undefined
        : await synthesizeExecutiveBriefWithOmega({
            shiftId: opts.shiftId,
            repository: opts.repository,
            ledger: opts.ledger,
            eventLogger: opts.eventLogger,
            modelBundle: opts.modelBundle,
          });

    const finalSnapshot = opts.repository.getShiftSnapshot(opts.shiftId);
    assessmentMarkdownPath = writeAssessmentMarkdown({
      shift: finalSnapshot.shift,
      tasks: finalSnapshot.tasks,
      runsRootDir: opts.runsRootDir,
      excludedTaskIds: effectiveExcluded,
    });

    // Record final Omega workflow checkpoint before generating the terminal Morning Briefing
    const terminalPhase =
      finalStatus === "RUNNING" || finalStatus === "INTERRUPTED"
        ? "waiting"
        : "finished";
    await saveOmegaCheckpoint({
      stage: "report",
      phase: terminalPhase,
      nextStages: terminalPhase === "waiting" ? ["task_loop"] : [],
      extraState: {
        finalStatus,
        ...(fatalErrorMessage ? { fatalError: fatalErrorMessage.slice(0, 240) } : {}),
      },
    });

    // Generate morning-report.html ONLY when the shift ends or stops (COMPLETED / QUEUE_EXHAUSTED / BUDGET_CAPPED / INTERRUPTED)
    const finalReport = runReporterAgent({
      shiftId: opts.shiftId,
      runsRootDir: opts.runsRootDir,
      repository: opts.repository,
      ledger: opts.ledger,
      eventLogger: opts.eventLogger,
      htmlRenderer: finalStatus === "RUNNING" ? undefined : opts.htmlRenderer,
      executiveBriefOverride,
    });

    return {
      shiftId: opts.shiftId,
      finalStatus,
      recovery,
      tasksProcessed,
      tasksFixed,
      autoAssessedCount,
      excludedSkippedCount: effectiveExcluded.size,
      assessmentMarkdownPath,
      scoutMarkdownPath,
      resumedFromCheckpointId,
      latestCheckpointId,
      checkpointsWritten,
      report: finalReport.payload,
    };
  } finally {
    opts.repository.releaseLock("shift_runner", process.pid);
  }
}
