import path from "node:path";
import { runFixerAgent } from "../agents/fixer.js";
import { runPublisherAgent } from "../agents/publisher.js";
import {
  runReporterAgent,
  type HtmlReportRenderer,
  type MorningReportPayload,
} from "../agents/reporter.js";
import { runRiskAssessorAgent } from "../agents/risk-assessor.js";
import { runScoutAgent } from "../agents/scout.js";
import { runVerifierAgent, type WorktreeTestRunner } from "../agents/verifier.js";
import { RETRY_POLICY } from "../config/policy.js";
import type { FileCoverageRecord } from "../engines/coverage-scanner.js";
import type { SonarQubeClient } from "../engines/sonarqube-client.js";
import type { GitHubPublisher } from "../git/github-publisher.js";
import { removeTaskWorktree, type WorktreeHandle } from "../git/worktree-manager.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { ShiftStatus, StateRepository, TaskRow } from "../state/repository.js";
import type { HeadlessTirionRunner } from "../tirion/runner.js";
import type { DriftZeroHarnessContext } from "./harness.js";
import type { DriftZeroMemoryService } from "./memory.js";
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
  readonly baselineTestsPassed?: number;
  readonly baselineCoverage?: ReadonlyMap<string, FileCoverageRecord>;
  readonly repository: StateRepository;
  readonly ledger: TokenBudgetLedger;
  readonly eventLogger: ShiftEventLogger;
  readonly harness: DriftZeroHarnessContext;
  readonly memory: DriftZeroMemoryService;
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
  readonly report: MorningReportPayload;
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
  // 1. RiskAssessorAgent (Deterministic Blast-Radius + Tier 3 Escalation)
  const riskOut = await runRiskAssessorAgent({
    task,
    repoRoot: opts.repoRoot,
    repository: opts.repository,
    eventLogger: opts.eventLogger,
    ledger: opts.ledger,
    modelBundle: opts.modelBundle,
  });

  if (riskOut.risk.tier === "TIER_3_RED") {
    recordHandoff(opts, "RiskAssessorAgent", "ReporterAgent", task.task_id, "Escalated TIER_3_RED untouched");
    return;
  }

  recordHandoff(
    opts,
    "RiskAssessorAgent",
    "FixerAgent",
    task.task_id,
    `Approved ${riskOut.risk.tier} (score ${riskOut.risk.score}/100)`,
  );

  // 2. Bounded Fixer -> Verifier loop (max 2 attempts)
  const maxAttempts = task.max_attempts || RETRY_POLICY.maxTaskAttempts;
  let activeWorktree: WorktreeHandle | null = null;
  let priorDiagnostics: ReadonlyArray<string> = [];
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
      repository: opts.repository,
      memory: opts.memory,
    });

    if (verdict.passed) {
      recordHandoff(opts, "VerifierAgent", "PublisherAgent", task.task_id, "Closed 4-stage gate PASS");
      await runPublisherAgent({
        task: opts.repository.getTask(task.task_id) ?? latestTask,
        worktree: fixOut.worktree,
        repoRoot: opts.repoRoot,
        repoSlug: opts.repoSlug,
        summary: fixOut.tirionOutcome.parsed.lastMessage || task.title,
        verdict,
        dryRun: opts.dryRunPublish,
        repository: opts.repository,
        eventLogger: opts.eventLogger,
        publisher: opts.publisher,
      });
      return;
    }

    priorDiagnostics = verdict.failureDiagnostics;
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
      `Another DriftZero shift process (PID ${recovery.lockBlockedByPid}) is already running`,
    );
  }

  let finalStatus: ShiftStatus = "COMPLETED";
  let tasksProcessed = 0;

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
        },
      });
    } else {
      // Refresh dashboard immediately so CRASH_RECOVERED marker is visible on timeline
      runReporterAgent({
        shiftId: opts.shiftId,
        runsRootDir: opts.runsRootDir,
        repository: opts.repository,
        ledger: opts.ledger,
        eventLogger: opts.eventLogger,
        htmlRenderer: opts.htmlRenderer,
      });
    }

    const shiftRow = opts.repository.getShiftOrThrow(opts.shiftId);
    const shiftStartMs = Date.parse(shiftRow.started_at);

    // Initial Scout pass if no pending tasks exist yet
    if (opts.repository.getShiftSnapshot(opts.shiftId).tasks.every((t) => t.status !== "PENDING")) {
      await runScoutAgent({
        shiftId: opts.shiftId,
        repoRoot: opts.repoRoot,
        sonarClient: opts.sonarClient,
        repository: opts.repository,
        eventLogger: opts.eventLogger,
      });
    }

    while (true) {
      if (opts.abortSignal?.aborted) {
        finalStatus = "INTERRUPTED";
        break;
      }

      if (opts.maxTasksToProcess !== undefined && tasksProcessed >= opts.maxTasksToProcess) {
        finalStatus = "COMPLETED";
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

      const nextTask = opts.repository.claimNextPendingTask(opts.shiftId);
      if (!nextTask) {
        finalStatus = "QUEUE_EXHAUSTED";
        break;
      }

      await processSingleTask(nextTask, opts, worktreesRoot, attemptsRootDir);
      tasksProcessed += 1;

      // Incremental atomic dashboard refresh after every task
      runReporterAgent({
        shiftId: opts.shiftId,
        runsRootDir: opts.runsRootDir,
        repository: opts.repository,
        ledger: opts.ledger,
        eventLogger: opts.eventLogger,
        htmlRenderer: opts.htmlRenderer,
      });
    }

    opts.repository.updateShiftStatus(opts.shiftId, finalStatus);
    opts.eventLogger.append({
      shiftId: opts.shiftId,
      eventType: "SHIFT_ENDED",
      agentName: "Pipeline",
      payload: { finalStatus, tasksProcessed },
    });

    const finalReport = runReporterAgent({
      shiftId: opts.shiftId,
      runsRootDir: opts.runsRootDir,
      repository: opts.repository,
      ledger: opts.ledger,
      eventLogger: opts.eventLogger,
      htmlRenderer: opts.htmlRenderer,
    });

    return {
      shiftId: opts.shiftId,
      finalStatus,
      recovery,
      tasksProcessed,
      report: finalReport.payload,
    };
  } finally {
    opts.repository.releaseLock("shift_runner", process.pid);
  }
}
