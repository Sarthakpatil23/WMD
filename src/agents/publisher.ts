import { agent, runAgent, tool } from "@future-agi/omega-sdk";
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
import { extractRunOutputText, parseJsonObjectFromText } from "../omega/json-utils.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import type { VerificationVerdict } from "./verifier.js";

export interface PublisherAgentInput {
  readonly task: TaskRow;
  readonly worktree: WorktreeHandle;
  readonly repoRoot: string;
  readonly repoSlug: string;
  readonly summary?: string;
  readonly unifiedDiff?: string;
  readonly verdict: VerificationVerdict;
  readonly dryRun?: boolean;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly ledger?: TokenBudgetLedger | null;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly publisher: GitHubPublisher;
}

export interface PublisherAgentOutput {
  readonly commitSha: string;
  readonly publishResult: PublishPrResult;
  readonly prTitle: string;
  readonly prBody: string;
}

interface AuthoredPrNarrative {
  readonly title: string;
  readonly why: string;
  readonly whatChanged: ReadonlyArray<string>;
}

const INTERNAL_CHATTER_PATTERNS: ReadonlyArray<RegExp> = [
  /explicitly forbids/i,
  /\bgit commit\b/i,
  /\bgit push\b/i,
  /leave (?:the )?verified edits in the worktree/i,
  /(?:Lark|DriftZero)'s Verifier/i,
  /for (?:Lark|DriftZero)/i,
];

function containsInternalChatter(text: string): boolean {
  return INTERNAL_CHATTER_PATTERNS.some((pattern) => pattern.test(text));
}

function buildConventionalCommitTitle(task: TaskRow): string {
  const prefix =
    task.pillar === "quality"
      ? "fix(quality)"
      : (task.pillar === "coverage" ? "test(coverage)" : "docs(drift)");
  const cleanTitle = task.title.replace(/\s+/g, " ").trim().slice(0, 56);
  return `${prefix}: ${cleanTitle}`;
}

function buildDeterministicNarrative(
  task: TaskRow,
  targetFiles: ReadonlyArray<string>,
  verdict: VerificationVerdict,
  unifiedDiff?: string,
): AuthoredPrNarrative {
  const title = buildConventionalCommitTitle(task);
  const evidence = JSON.parse(task.evidence_json) as Record<string, unknown>;
  const evidenceMsg = typeof evidence.message === "string" ? evidence.message : task.title;

  let why = `Resolves ${evidenceMsg} in ${targetFiles.join(", ")}.`;
  if (task.pillar === "coverage") {
    why = `Improves test coverage and behavioral verification for ${targetFiles.join(", ")}.`;
  } else if (task.pillar === "docs") {
    why = `Reconciles verified documentation drift in ${targetFiles.join(", ")} against source code ground truth.`;
  }

  const changedBullets: string[] = [];
  if (unifiedDiff) {
    const fileHeaders = unifiedDiff
      .split(/\r?\n/)
      .filter((line) => line.startsWith("+++ b/"))
      .map((line) => line.slice(6).trim());
    if (fileHeaders.length > 0) {
      changedBullets.push(`Updated ${fileHeaders.map((f) => `\`${f}\``).join(", ")} with minimal scoped changes.`);
    }
  }
  if (changedBullets.length === 0) {
    changedBullets.push(`Applied minimal scoped remediation to ${targetFiles.map((f) => `\`${f}\``).join(", ")}.`);
  }
  changedBullets.push(
    `Verified with ${verdict.testSummary.passed} passing test(s) and 0 failures.`,
  );
  if (verdict.criticVerdict?.verdictSummary) {
    changedBullets.push(`Cross-model Critic (${verdict.criticVerdict.score}/10): ${verdict.criticVerdict.verdictSummary}`);
  }

  return { title, why, whatChanged: changedBullets };
}

/**
 * Authors a Staff-Engineer-grade PR title, Why, and What Changed strictly from
 * the verified unified diff and verification receipts — NEVER pasting raw Tirion prompt chatter!
 */
export async function authorPrNarrativeWithOmega(input: {
  readonly task: TaskRow;
  readonly targetFiles: ReadonlyArray<string>;
  readonly unifiedDiff?: string;
  readonly verdict: VerificationVerdict;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly ledger?: TokenBudgetLedger | null;
}): Promise<AuthoredPrNarrative> {
  const fallback = buildDeterministicNarrative(
    input.task,
    input.targetFiles,
    input.verdict,
    input.unifiedDiff,
  );

  if (!input.modelBundle) {
    return fallback;
  }

  const diffExcerpt = (input.unifiedDiff ?? "").slice(0, 8_000);
  const inspectPrContextTool = tool({
    name: "inspect_pr_context",
    description: "Returns the verified unified diff, task metadata, and test/critic verification proof.",
    execute: () => ({
      taskId: input.task.task_id,
      pillar: input.task.pillar,
      title: input.task.title,
      targetFiles: [...input.targetFiles],
      testsPassed: input.verdict.testSummary.passed,
      criticScore: input.verdict.criticVerdict?.score ?? null,
      unifiedDiff: diffExcerpt,
    }),
  });

  const authorAgent = agent({
    name: "PublisherAuthor",
    model: input.modelBundle.fastId,
    tools: [inspectPrContextTool],
    instructions: [
      "You are a Staff Software Engineer writing a crisp, zero-fluff GitHub Pull Request title and description strictly grounded in the provided unified diff.",
      "NEVER mention git commit restrictions, worktrees, agent instructions, or internal prompts.",
      'Return ONLY valid JSON: { "title": "fix(quality)|test(coverage)|docs(drift): <= 72 chars", "why": "1-2 concise sentences explaining the real problem", "whatChanged": ["2-3 concrete bullet points grounded strictly in the diff lines"] }.',
    ].join(" "),
  });

  try {
    const startedAt = Date.now();
    const prompt = JSON.stringify({
      taskId: input.task.task_id,
      pillar: input.task.pillar,
      originalTitle: input.task.title,
      sonarRule: input.task.sonar_rule,
      targetFiles: input.targetFiles,
      testsPassed: input.verdict.testSummary.passed,
      criticSummary: input.verdict.criticVerdict?.verdictSummary ?? null,
      unifiedDiff: diffExcerpt,
    });

    const output = await runAgent(authorAgent, prompt, {
      providers: [...input.modelBundle.providers],
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = extractRunOutputText(output.content);
    const usage = (output as unknown as { usage?: { inputTokens?: number; outputTokens?: number } }).usage;

    if (input.ledger) {
      input.ledger.recordLlmUsage({
        shiftId: input.task.shift_id,
        taskId: input.task.task_id,
        agentName: "PublisherAgent",
        provider: "omega",
        model: input.modelBundle.configuredRoutes[0]?.model ?? "gemini-3.5-flash-lite",
        inputTokens: usage?.inputTokens ?? Math.ceil(prompt.length / 4),
        outputTokens: usage?.outputTokens ?? Math.ceil(rawText.length / 4),
        latencyMs,
      });
    }

    const parsed = parseJsonObjectFromText<{
      title?: string;
      why?: string;
      whatChanged?: unknown[];
    }>(rawText);

    if (
      parsed &&
      typeof parsed.title === "string" &&
      typeof parsed.why === "string" &&
      Array.isArray(parsed.whatChanged) &&
      parsed.whatChanged.length > 0
    ) {
      const cleanTitle = parsed.title.replace(/\s+/g, " ").trim().slice(0, 72);
      const cleanWhy = parsed.why.trim();
      const cleanBullets = parsed.whatChanged
        .map((item) => String(item).trim())
        .filter((b) => b.length > 0 && !containsInternalChatter(b))
        .slice(0, 4);

      if (
        cleanTitle.length >= 10 &&
        !containsInternalChatter(cleanTitle) &&
        !containsInternalChatter(cleanWhy) &&
        cleanBullets.length > 0
      ) {
        return {
          title: cleanTitle,
          why: cleanWhy,
          whatChanged: cleanBullets,
        };
      }
    }

    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Agent 5: PublisherAgent (v2 Super-Soldier)
 * Uses Omega PublisherAuthor to generate crisp, diff-grounded Staff-Engineer PR descriptions
 * with ZERO raw Tirion prompt chatter, commits inside the isolated worktree, idempotently opens
 * Ready (Green) or Draft (Yellow) PRs, and prunes the worktree cleanly. Never auto-merges.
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
      prTitle: buildConventionalCommitTitle(input.task),
      prBody: "",
    };
  }

  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const narrative = await authorPrNarrativeWithOmega({
    task: input.task,
    targetFiles,
    unifiedDiff: input.unifiedDiff,
    verdict: input.verdict,
    modelBundle: input.modelBundle,
    ledger: input.ledger,
  });

  const commitTitle = narrative.title;
  const commitSha = await commitWorktreeChanges(input.worktree.worktreePath, commitTitle);

  input.repository.transitionTask(input.task.task_id, "PUBLISHING", {
    commitSha,
    branchName: input.worktree.branchName,
  });

  const prBody = formatPrBody({
    taskId: input.task.task_id,
    pillar: input.task.pillar,
    riskTier,
    riskScore: input.task.risk_score ?? 0,
    summary: narrative.why,
    why: narrative.why,
    whatChanged: narrative.whatChanged,
    targetFiles,
    sonarRule: input.task.sonar_rule,
    testSummary: `${input.verdict.testSummary.passed} passed, ${input.verdict.testSummary.failed} failed`,
    coverageDeltaPct: input.verdict.coverageDeltaPct,
    sonarVerified: input.verdict.sonarVerified,
    sonarVerificationStatus: input.verdict.sonarVerificationStatus,
    criticScore: input.verdict.criticVerdict?.score ?? null,
    criticVerdict: input.verdict.criticVerdict?.verdictSummary ?? null,
    criticReviewerModel: input.verdict.criticVerdict?.reviewerModel ?? null,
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
      criticScore: input.verdict.criticVerdict?.score ?? null,
    },
  });

  return { commitSha, publishResult, prTitle: commitTitle, prBody };
}
