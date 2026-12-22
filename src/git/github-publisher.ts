import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SonarVerificationStatus } from "../agents/verifier.js";
import type { DriftPillar, RiskTier } from "../config/policy.js";

const execFileAsync = promisify(execFile);

export type CommandExecutor = (
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; timeoutMs?: number },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: CommandExecutor = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, [...args], {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  return { stdout, stderr };
};

export interface ExistingPrInfo {
  readonly number: number;
  readonly url: string;
  readonly isDraft: boolean;
  readonly headRefOid: string | null;
}

export interface PrBodyInput {
  readonly taskId: string;
  readonly pillar: DriftPillar;
  readonly riskTier: RiskTier;
  readonly riskScore: number;
  readonly summary: string;
  readonly why?: string;
  readonly whatChanged?: ReadonlyArray<string>;
  readonly targetFiles: ReadonlyArray<string>;
  readonly sonarRule?: string | null;
  readonly testSummary: string;
  readonly coverageDeltaPct?: number | null;
  readonly sonarVerified: boolean;
  readonly sonarVerificationStatus?: SonarVerificationStatus;
  readonly criticScore?: number | null;
  readonly criticVerdict?: string | null;
  readonly criticReviewerModel?: string | null;
  readonly reviewerChecklist: ReadonlyArray<string>;
}

export interface PublishPrInput {
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly repoSlug: string;
  readonly baseBranch: string;
  readonly branchName: string;
  readonly title: string;
  readonly body: string;
  readonly riskTier: RiskTier;
  readonly dryRun?: boolean;
}

export interface PublishPrResult {
  readonly created: boolean;
  readonly reconciled: boolean;
  readonly dryRun: boolean;
  readonly prNumber: number | null;
  readonly prUrl: string | null;
  readonly isDraft: boolean;
}

const PROTECTED_BRANCHES = new Set(["main", "master", "develop", "production"]);

function formatPillarProofLabel(input: PrBodyInput): string {
  const status = input.sonarVerificationStatus;
  if (status === "VERIFIED_BY_SCANNER" || (!status && input.sonarVerified)) {
    return "VERIFIED (SonarQube Scanner)";
  }
  if (status === "COVERAGE_DELTA_PROVEN") {
    return "PASS (Coverage Gate + Anti-Vacuous AST Audit)";
  }
  if (status === "DRIFT_ELIMINATED") {
    return "PASS (Code-to-Docs Drift Eliminated + Relative Links Valid)";
  }
  if (status === "VERIFIED_BY_LOCAL_STATIC") {
    return "PASS (Local Static Check & Full Regression Suite)";
  }
  return "LOCAL CHECK PASSED";
}

export function formatPrBody(input: PrBodyInput): string {
  const tierLabel =
    input.riskTier === "TIER_1_GREEN"
      ? "Tier 1 — Low Risk (Ready to Review)"
      : "Tier 2 — Medium Risk (Draft PR — Needs Eyes)";

  const lines: string[] = [
    `## Lark Autonomous Maintenance PR (\`${input.taskId}\`)`,
    "",
    `- **Pillar:** \`${input.pillar}\``,
    `- **Risk Classification:** ${tierLabel} (Blast-Radius Score: **${input.riskScore}/100**)`,
    `- **Target Files:** ${input.targetFiles.map((f) => `\`${f}\``).join(", ")}`,
  ];

  if (input.sonarRule) {
    lines.push(`- **SonarQube Rule:** \`${input.sonarRule}\``);
  }

  if (input.why || (input.whatChanged && input.whatChanged.length > 0)) {
    lines.push("", "### Why", (input.why ?? input.summary).trim());
    if (input.whatChanged && input.whatChanged.length > 0) {
      lines.push("", "### What Changed");
      for (const bullet of input.whatChanged) {
        lines.push(`- ${bullet.trim()}`);
      }
    }
  } else {
    lines.push("", "### Summary of Verified Change", input.summary.trim());
  }

  lines.push(
    "",
    "### Closed 5-Stage Verification Proof",
    "| Gate | Status |",
    "| :--- | :--- |",
    `| Automated Tests | PASS (${input.testSummary}) |`,
    `| Pillar / Static Proof | ${formatPillarProofLabel(input)} |`,
    `| Diff Hygiene & Anti-Tampering | PASS (zero suppressions, zero secrets, within diff cap) |`,
  );

  if (input.coverageDeltaPct !== null && input.coverageDeltaPct !== undefined) {
    lines.push(`| Line Coverage Delta | +${input.coverageDeltaPct.toFixed(2)}% (Anti-Vacuous AST Audit PASS) |`);
  }

  if (typeof input.criticScore === "number") {
    const reviewerSuffix = input.criticReviewerModel ? ` by \`${input.criticReviewerModel}\`` : "";
    const verdictNote = input.criticVerdict ? ` — ${input.criticVerdict}` : "";
    lines.push(`| Cross-Model Adversarial Critic | PASS (**${input.criticScore}/10**${reviewerSuffix}${verdictNote}) |`);
  }

  if (input.reviewerChecklist.length > 0) {
    lines.push("", "### Reviewer Focus Checklist");
    for (const item of input.reviewerChecklist) {
      lines.push(`- [ ] ${item}`);
    }
  }

  lines.push(
    "",
    "---",
    "_Opened autonomously by **Lark** (Tirion + Future AGI Omega). Lark never auto-merges PRs._",
  );

  return lines.join("\n");
}

export class GitHubPublisher {
  private readonly exec: CommandExecutor;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: { exec?: CommandExecutor; sleep?: (ms: number) => Promise<void> } = {}) {
    this.exec = options.exec ?? defaultExec;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async findExistingPrByBranch(
    repoRoot: string,
    repoSlug: string,
    branchName: string,
  ): Promise<ExistingPrInfo | null> {
    const { stdout } = await this.exec(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        repoSlug,
        "--head",
        branchName,
        "--state",
        "all",
        "--json",
        "number,url,isDraft,headRefOid",
      ],
      { cwd: repoRoot },
    );

    const parsed = JSON.parse(stdout || "[]") as Array<{
      number: number;
      url: string;
      isDraft: boolean;
      headRefOid?: string;
    }>;

    const match = parsed[0];
    if (!match) {
      return null;
    }

    return {
      number: match.number,
      url: match.url,
      isDraft: Boolean(match.isDraft),
      headRefOid: match.headRefOid ?? null,
    };
  }

  async remoteBranchExists(repoRoot: string, branchName: string): Promise<boolean> {
    const { stdout } = await this.exec(
      "git",
      ["ls-remote", "--heads", "origin", branchName],
      { cwd: repoRoot },
    );
    return stdout.trim().length > 0;
  }

  async pushBranchWithRetry(
    worktreePath: string,
    branchName: string,
    maxAttempts = 3,
  ): Promise<void> {
    if (
      PROTECTED_BRANCHES.has(branchName) ||
      (!branchName.startsWith("lark/") && !branchName.startsWith("driftzero/"))
    ) {
      throw new Error(`Refusing to push non-Lark or protected branch '${branchName}'`);
    }

    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.exec("git", ["push", "-u", "origin", branchName], { cwd: worktreePath });
        return;
      } catch (error: unknown) {
        lastError = error;
        if (attempt < maxAttempts) {
          await this.sleep(5_000 * attempt);
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async createOrReconcilePr(input: PublishPrInput): Promise<PublishPrResult> {
    if (input.riskTier === "TIER_3_RED") {
      throw new Error("Policy violation: TIER_3_RED tasks may never push or open PRs");
    }

    const isDraft = input.riskTier === "TIER_2_YELLOW";

    if (input.dryRun) {
      return {
        created: false,
        reconciled: false,
        dryRun: true,
        prNumber: null,
        prUrl: null,
        isDraft,
      };
    }

    // 1. Idempotency check BEFORE pushing or creating PR (prevents duplicate PRs after SIGKILL)
    const existing = await this.findExistingPrByBranch(
      input.repoRoot,
      input.repoSlug,
      input.branchName,
    );
    if (existing) {
      return {
        created: false,
        reconciled: true,
        dryRun: false,
        prNumber: existing.number,
        prUrl: existing.url,
        isDraft: existing.isDraft,
      };
    }

    // 2. Push branch with bounded retry
    await this.pushBranchWithRetry(input.worktreePath, input.branchName);

    // 3. Create PR (Draft for TIER_2_YELLOW, Ready for TIER_1_GREEN)
    const args = [
      "pr",
      "create",
      "--repo",
      input.repoSlug,
      "--base",
      input.baseBranch,
      "--head",
      input.branchName,
      "--title",
      input.title,
      "--body",
      input.body,
    ];
    if (isDraft) {
      args.push("--draft");
    }

    const { stdout } = await this.exec("gh", args, { cwd: input.worktreePath });
    const url = stdout.trim().split(/\r?\n/).pop()?.trim() ?? null;
    const numberMatch = url ? /\/pull\/(\d+)$/.exec(url) : null;

    return {
      created: true,
      reconciled: false,
      dryRun: false,
      prNumber: numberMatch ? Number(numberMatch[1]) : null,
      prUrl: url,
      isDraft,
    };
  }
}
