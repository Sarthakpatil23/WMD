import type { RiskTier } from "../config/policy.js";
import {
  formatPrBody,
  type GitHubPublisher,
  type PublishPrResult,
} from "../git/github-publisher.js";
import {
  commitWorktreeChanges,
  removeTaskWorktree,
  type WorktreeHandle,
} from "../git/worktree-manager.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import type { VerificationVerdict } from "./verifier.js";

export interface PublisherAgentInput {
  readonly task: TaskRow;
  readonly worktree: WorktreeHandle;
  readonly repoRoot: string;
  readonly repoSlug: string;
  readonly summary: string;
  readonly verdict: VerificationVerdict;
  readonly dryRun?: boolean;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly publisher: GitHubPublisher;
}

export interface PublisherAgentOutput {
  readonly commitSha: string;
  readonly publishResult: PublishPrResult;
}

function buildConventionalCommitTitle(task: TaskRow): string {
  const prefix =
    task.pillar === "quality"
      ? "fix(quality)"
      : (task.pillar === "coverage" ? "test(coverage)" : "docs(drift)");
  const cleanTitle = task.title.replace(/\s+/g, " ").trim().slice(0, 72);
  return `${prefix}: ${cleanTitle}`;
}

/**
 * Agent 5: PublisherAgent
 * Commits verified changes inside the isolated worktree, pushes the deterministic branch,
 * idempotently opens a Ready PR (Green) or Draft PR (Yellow), records COMPLETED in SQLite,
 * and prunes the temporary worktree. Never pushes to main and never auto-merges.
 */
export async function runPublisherAgent(input: PublisherAgentInput): Promise<PublisherAgentOutput> {
  const riskTier = (input.task.risk_tier as RiskTier | null) ?? "TIER_1_GREEN";
  if (riskTier === "TIER_3_RED") {
    throw new Error(`Refusing to publish TIER_3_RED task '${input.task.task_id}'`);
  }

  // Already published earlier (idempotency guard)
  if (input.task.pr_url) {
    return {
      commitSha: input.task.commit_sha ?? "",
      publishResult: {
        created: false,
        reconciled: true,
        dryRun: Boolean(input.dryRun),
        prNumber: input.task.pr_number,
        prUrl: input.task.pr_url,
        isDraft: Boolean(input.task.pr_is_draft),
      },
    };
  }

  const commitTitle = buildConventionalCommitTitle(input.task);
  const commitSha = await commitWorktreeChanges(input.worktree.worktreePath, commitTitle);

  input.repository.transitionTask(input.task.task_id, "PUBLISHING", {
    commitSha,
    branchName: input.worktree.branchName,
  });

  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const prBody = formatPrBody({
    taskId: input.task.task_id,
    pillar: input.task.pillar,
    riskTier,
    riskScore: input.task.risk_score ?? 0,
    summary: input.summary || input.task.title,
    targetFiles,
    sonarRule: input.task.sonar_rule,
    testSummary: `${input.verdict.testSummary.passed} passed, ${input.verdict.testSummary.failed} failed`,
    coverageDeltaPct: input.verdict.coverageDeltaPct,
    sonarVerified: input.verdict.sonarVerified,
    reviewerChecklist: input.verdict.reviewerChecklist,
  });

  const publishResult = await input.publisher.createOrReconcilePr({
    repoRoot: input.repoRoot,
    worktreePath: input.worktree.worktreePath,
    repoSlug: input.repoSlug,
    baseBranch: input.worktree.baseBranch,
    branchName: input.worktree.branchName,
    title: commitTitle,
    body: prBody,
    riskTier,
    dryRun: input.dryRun,
  });

  input.repository.transitionTask(input.task.task_id, "COMPLETED", {
    commitSha,
    prNumber: publishResult.prNumber,
    prUrl: publishResult.prUrl,
    prIsDraft: publishResult.isDraft,
    worktreePath: null,
    lastError: null,
  });

  await removeTaskWorktree({
    repoRoot: input.repoRoot,
    worktreePath: input.worktree.worktreePath,
    branchName: input.worktree.branchName,
    deleteLocalBranch: false,
  });

  input.eventLogger.append({
    shiftId: input.task.shift_id,
    taskId: input.task.task_id,
    eventType: "PR_OPENED",
    agentName: "PublisherAgent",
    payload: {
      commitSha,
      branchName: input.worktree.branchName,
      prNumber: publishResult.prNumber,
      prUrl: publishResult.prUrl,
      isDraft: publishResult.isDraft,
      reconciled: publishResult.reconciled,
      dryRun: publishResult.dryRun,
    },
  });

  return { commitSha, publishResult };
}
