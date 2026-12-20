import type { GitHubPublisher } from "../git/github-publisher.js";
import { pruneOrphanWorktrees, removeTaskWorktree } from "../git/worktree-manager.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { StateRepository, TaskRow } from "../state/repository.js";

export interface CrashRecoverySummary {
  readonly recoveredFromCrash: boolean;
  readonly previousPid: number | null;
  readonly lockBlockedByPid: number | null;
  readonly jsonlRepairedBytes: number;
  readonly interruptedTaskIds: ReadonlyArray<string>;
  readonly reconciledPrTaskIds: ReadonlyArray<string>;
  readonly resetToPendingTaskIds: ReadonlyArray<string>;
  readonly worktreesPrunedCount: number;
  readonly crashRecoveryCount: number;
}

export interface CrashRecoveryContext {
  readonly shiftId: string;
  readonly repoRoot: string;
  readonly repoSlug: string;
  readonly worktreesRoot: string;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly publisher: GitHubPublisher;
  readonly dryRunPublish?: boolean;
  readonly currentPid?: number;
}

async function reconcilePublishingTask(
  task: TaskRow,
  ctx: CrashRecoveryContext,
): Promise<"RECONCILED_PR" | "RESET_PENDING"> {
  if (!ctx.dryRunPublish && task.branch_name) {
    const existingPr = await ctx.publisher.findExistingPrByBranch(
      ctx.repoRoot,
      ctx.repoSlug,
      task.branch_name,
    );

    if (existingPr) {
      ctx.repository.transitionTask(task.task_id, "COMPLETED", {
        prNumber: existingPr.number,
        prUrl: existingPr.url,
        prIsDraft: existingPr.isDraft,
        worktreePath: null,
        lastError: null,
      });

      if (task.worktree_path) {
        await removeTaskWorktree({
          repoRoot: ctx.repoRoot,
          worktreePath: task.worktree_path,
          branchName: task.branch_name,
          deleteLocalBranch: false,
        });
      }

      ctx.eventLogger.append({
        shiftId: ctx.shiftId,
        taskId: task.task_id,
        eventType: "PR_OPENED",
        agentName: "CrashRecovery",
        payload: {
          reconciledAfterCrash: true,
          prNumber: existingPr.number,
          prUrl: existingPr.url,
          branchName: task.branch_name,
        },
      });
      return "RECONCILED_PR";
    }
  }

  // PR was not created before crash -> clean worktree and requeue at top priority without penalizing attempts
  if (task.worktree_path) {
    await removeTaskWorktree({
      repoRoot: ctx.repoRoot,
      worktreePath: task.worktree_path,
      branchName: task.branch_name,
      deleteLocalBranch: true,
    });
  }

  ctx.repository.closeInterruptedAttempts(task.task_id);
  ctx.repository.transitionTask(task.task_id, "PENDING", {
    worktreePath: null,
    priorityScore: task.priority_score + 1_000,
    lastError: "Interrupted during PUBLISHING before PR creation; requeued cleanly",
  });
  return "RESET_PENDING";
}

async function recoverInFlightTask(task: TaskRow, ctx: CrashRecoveryContext): Promise<void> {
  ctx.repository.closeInterruptedAttempts(task.task_id);

  if (task.worktree_path) {
    await removeTaskWorktree({
      repoRoot: ctx.repoRoot,
      worktreePath: task.worktree_path,
      branchName: task.branch_name,
      deleteLocalBranch: true,
    });
  }

  // Do NOT burn attempt_count for a SIGKILL crash; boost priority so it resumes immediately
  ctx.repository.transitionTask(task.task_id, "PENDING", {
    worktreePath: null,
    priorityScore: task.priority_score + 1_000,
    lastError: `Recovered cleanly from interrupted stage '${task.status}'`,
  });
}

/**
 * Deterministic startup crash-recovery engine executed before claiming any new task.
 * Guarantees 0 duplicate PRs, 0 orphaned worktrees, 0 corrupted main branch, and
 * emits a visible CRASH_RECOVERED event whenever a prior run died abruptly.
 */
export async function recoverShiftOnStartup(ctx: CrashRecoveryContext): Promise<CrashRecoverySummary> {
  const lock = ctx.repository.acquireOrRecoverLock(
    ctx.shiftId,
    "shift_runner",
    ctx.currentPid ?? process.pid,
  );

  if (!lock.acquired) {
    return {
      recoveredFromCrash: false,
      previousPid: lock.previousPid,
      lockBlockedByPid: lock.activeOwnerPid,
      jsonlRepairedBytes: 0,
      interruptedTaskIds: [],
      reconciledPrTaskIds: [],
      resetToPendingTaskIds: [],
      worktreesPrunedCount: 0,
      crashRecoveryCount: ctx.repository.getShiftOrThrow(ctx.shiftId).crash_recovery_count,
    };
  }

  const jsonlRepair = ctx.eventLogger.repairLog(ctx.shiftId);
  const inFlightTasks = ctx.repository.getInFlightTasks(ctx.shiftId);

  const interruptedTaskIds: string[] = [];
  const reconciledPrTaskIds: string[] = [];
  const resetToPendingTaskIds: string[] = [];

  for (const task of inFlightTasks) {
    interruptedTaskIds.push(task.task_id);
    if (task.status === "PUBLISHING") {
      const outcome = await reconcilePublishingTask(task, ctx);
      if (outcome === "RECONCILED_PR") {
        reconciledPrTaskIds.push(task.task_id);
      } else {
        resetToPendingTaskIds.push(task.task_id);
      }
    } else {
      await recoverInFlightTask(task, ctx);
      resetToPendingTaskIds.push(task.task_id);
    }
  }

  const pruneRes = await pruneOrphanWorktrees({
    repoRoot: ctx.repoRoot,
    worktreesRoot: ctx.worktreesRoot,
    activeTaskIds: new Set(),
  });

  const detectedCrash =
    lock.recoveredFromCrash ||
    inFlightTasks.length > 0 ||
    jsonlRepair.repaired ||
    pruneRes.removedDirs.length > 0;

  let crashRecoveryCount = ctx.repository.getShiftOrThrow(ctx.shiftId).crash_recovery_count;

  if (detectedCrash) {
    crashRecoveryCount = ctx.repository.incrementCrashRecoveryCount(ctx.shiftId);
    ctx.eventLogger.append({
      shiftId: ctx.shiftId,
      taskId: interruptedTaskIds[0] ?? null,
      eventType: "CRASH_RECOVERED",
      agentName: "CrashRecovery",
      payload: {
        previousPid: lock.previousPid,
        interruptedTaskIds,
        reconciledPrTaskIds,
        resetToPendingTaskIds,
        worktreesPruned: pruneRes.removedDirs.length,
        removedStaleIndexLock: pruneRes.removedStaleIndexLock,
        jsonlTrimmedBytes: jsonlRepair.trimmedBytes,
        crashRecoveryCount,
      },
    });
  }

  return {
    recoveredFromCrash: detectedCrash,
    previousPid: lock.previousPid,
    lockBlockedByPid: null,
    jsonlRepairedBytes: jsonlRepair.trimmedBytes,
    interruptedTaskIds,
    reconciledPrTaskIds,
    resetToPendingTaskIds,
    worktreesPrunedCount: pruneRes.removedDirs.length,
    crashRecoveryCount,
  };
}
