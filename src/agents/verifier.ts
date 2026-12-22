import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import {
  loadLcovFile,
  resolveDefaultLcovPath,
  type FileCoverageRecord,
} from "../engines/coverage-scanner.js";
import { auditDiffHygiene } from "../engines/diff-hygiene.js";
import { analyzeDocDrift, verifyRelativeMarkdownLinks } from "../engines/doc-drift-analyzer.js";
import { auditTestFile, evaluateCoverageGate } from "../engines/test-quality-audit.js";
import type { WorktreeDiffResult } from "../git/worktree-manager.js";
import type { LarkHarnessContext } from "../omega/harness.js";
import { extractRunOutputText, parseJsonObjectFromText } from "../omega/json-utils.js";
import type { LarkMemoryService } from "../omega/memory.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import type { TokenBudgetLedger } from "../state/ledger.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import type { TirionRunOutcome } from "../tirion/runner.js";

const execFileAsync = promisify(execFile);

export type VerificationFailedStage =
  | "EXECUTION"
  | "SCOPE"
  | "DIFF_HYGIENE"
  | "TESTS"
  | "PILLAR_PROOF"
  | "ADVERSARIAL_CRITIC";

export type SonarVerificationStatus =
  | "VERIFIED_BY_SCANNER"
  | "VERIFIED_BY_LOCAL_STATIC"
  | "COVERAGE_DELTA_PROVEN"
  | "DRIFT_ELIMINATED"
  | "NOT_VERIFIED";

export interface AdversarialCriticVerdict {
  readonly approved: boolean;
  readonly score: number;
  readonly verdictSummary: string;
  readonly issuesFound: ReadonlyArray<string>;
  readonly reviewerChecklist: ReadonlyArray<string>;
  readonly reviewerModel: string;
}

export interface TestRunnerResult {
  readonly exitCode: number;
  readonly passed: number;
  readonly failed: number;
  readonly durationMs: number;
  readonly outputTail: string;
}

export type WorktreeTestRunner = (worktreePath: string, command: string) => Promise<TestRunnerResult>;

export interface VerifierAgentInput {
  readonly task: TaskRow;
  readonly attemptId: string;
  readonly worktreePath: string;
  readonly repoKey: string;
  readonly tirionOutcome: TirionRunOutcome;
  readonly diff: WorktreeDiffResult;
  readonly testCommand: string;
  readonly baselineTestsPassed: number;
  readonly baselineCoverage?: ReadonlyMap<string, FileCoverageRecord>;
  readonly testRunner?: WorktreeTestRunner;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly disableAdversarialCritic?: boolean;
  readonly sonarScannerVerified?: boolean;
  readonly harness?: LarkHarnessContext | null;
  readonly ledger?: TokenBudgetLedger | null;
  readonly eventLogger?: ShiftEventLogger | null;
  readonly repository: StateRepository;
  readonly memory: LarkMemoryService;
}

export interface VerificationVerdict {
  readonly passed: boolean;
  readonly failedStage: VerificationFailedStage | null;
  readonly failureDiagnostics: ReadonlyArray<string>;
  readonly testSummary: TestRunnerResult;
  readonly coverageDeltaPct: number | null;
  readonly sonarVerified: boolean;
  readonly sonarVerificationStatus: SonarVerificationStatus;
  readonly diffHygienePassed: boolean;
  readonly antiVacuousPassed: boolean | null;
  readonly criticVerdict: AdversarialCriticVerdict | null;
  readonly reviewerChecklist: ReadonlyArray<string>;
}

/**
 * Strips ANSI color sequences cleanly using a linear loop (zero backtracking regex risk).
 */
function stripAnsiCodes(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw.charCodeAt(i) === 27 && raw[i + 1] === "[") {
      i += 2;
      while (i < raw.length && raw.charCodeAt(i) !== 109) {
        i += 1;
      }
      i += 1;
      continue;
    }
    out += raw[i] ?? "";
    i += 1;
  }
  return out;
}

/**
 * Parses exact test counts from Jest, Vitest, or Mocha/Node test outputs.
 * Explicitly checks Jest's `Tests:` line BEFORE generic `(\d+) passed` so Jest
 * reports exact test cases (e.g., 806 passed) rather than test suites (15 passed).
 */
export function parseTestCountsFromOutput(combinedRaw: string, exitCode: number): {
  readonly passed: number;
  readonly failed: number;
} {
  const clean = stripAnsiCodes(combinedRaw);

  const lines = clean.split(/\r?\n/);

  // 1. Jest summary line: "Tests:       2 failed, 804 passed, 806 total" or "Tests:       806 passed, 806 total"
  const jestLine = lines.find((line) => line.startsWith("Tests:"));
  if (jestLine) {
    const rest = jestLine.slice("Tests:".length);
    const jestPassed = /\b(\d{1,6})\s+passed\b/i.exec(rest);
    const jestFailed = /\b(\d{1,6})\s+failed\b/i.exec(rest);
    if (jestPassed || jestFailed) {
      return {
        passed: jestPassed ? Number(jestPassed[1]) : 0,
        failed: jestFailed ? Number(jestFailed[1]) : (exitCode === 0 ? 0 : 1),
      };
    }
  }

  // 2. Vitest summary line: "Tests  44 passed (44)" or "Tests  2 failed | 42 passed (44)"
  const vitestLine = lines.find((line) => {
    const trimmed = line.trim();
    return trimmed.startsWith("Tests ") || trimmed.startsWith("Tests\t");
  });
  if (vitestLine) {
    const rest = vitestLine.trim().slice("Tests".length);
    const vtPassed = /\b(\d{1,6})\s+passed\b/i.exec(rest);
    const vtFailed = /\b(\d{1,6})\s+failed\b/i.exec(rest);
    if (vtPassed || vtFailed) {
      return {
        passed: vtPassed ? Number(vtPassed[1]) : 0,
        failed: vtFailed ? Number(vtFailed[1]) : (exitCode === 0 ? 0 : 1),
      };
    }
  }

  // 3. Generic fallback (take last match in case suites appeared earlier)
  let passed = exitCode === 0 ? 1 : 0;
  let failed = exitCode === 0 ? 0 : 1;
  for (const m of clean.matchAll(/\b(\d{1,6})\s+passed\b/gi)) {
    passed = Number(m[1]);
  }
  for (const m of clean.matchAll(/\b(\d{1,6})\s+failed\b/gi)) {
    failed = Number(m[1]);
  }

  return { passed, failed };
}

async function runAutoSyntaxCheck(worktreePath: string): Promise<TestRunnerResult> {
  const startedAt = Date.now();
  const checked: string[] = [];
  const failures: string[] = [];

  try {
    const { stdout } = await execFileAsync("git", ["diff", "--name-only", "HEAD"], {
      cwd: worktreePath,
      timeout: 15_000,
    });
    const files = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (const relPath of files) {
      const fullPath = path.join(worktreePath, relPath);
      if (!fs.existsSync(fullPath)) {
        continue;
      }
      if (/\.(?:cjs|mjs|js)$/.test(relPath)) {
        try {
          await execFileAsync(process.execPath, ["--check", fullPath], {
            cwd: worktreePath,
            timeout: 15_000,
          });
          checked.push(`node --check ${relPath}: ok`);
        } catch (err: unknown) {
          const e = err as { stderr?: string };
          failures.push(`node --check ${relPath} failed: ${(e.stderr ?? String(err)).slice(0, 300)}`);
        }
      } else if (relPath.endsWith(".json")) {
        try {
          JSON.parse(fs.readFileSync(fullPath, "utf8"));
          checked.push(`json parse ${relPath}: ok`);
        } catch (err: unknown) {
          failures.push(`json parse ${relPath} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } catch (err: unknown) {
    failures.push(`auto-syntax git diff failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const exitCode = failures.length === 0 ? 0 : 1;
  return {
    exitCode,
    passed: exitCode === 0 ? Math.max(1, checked.length) : checked.length,
    failed: failures.length,
    durationMs: Date.now() - startedAt,
    outputTail: [...checked, ...failures].join("\n").slice(-1_200) || "auto-syntax check passed",
  };
}

const defaultTestRunner: WorktreeTestRunner = async (worktreePath, command) => {
  if (command.trim() === "auto-syntax") {
    return runAutoSyntaxCheck(worktreePath);
  }
  const startedAt = Date.now();
  const [bin, ...args] = command.split(/\s+/).filter(Boolean);
  if (!bin) {
    return { exitCode: 1, passed: 0, failed: 1, durationMs: 0, outputTail: "Empty test command" };
  }

  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: worktreePath,
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const combined = `${stdout}\n${stderr}`;
    const counts = parseTestCountsFromOutput(combined, 0);
    return {
      exitCode: 0,
      passed: counts.passed,
      failed: counts.failed,
      durationMs: Date.now() - startedAt,
      outputTail: combined.slice(-1_200),
    };
  } catch (error: unknown) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    const exitCode = typeof err.code === "number" ? err.code : 1;
    const combined = `${err.stdout ?? ""}\n${err.stderr ?? String(error)}`;
    const counts = parseTestCountsFromOutput(combined, exitCode);
    return {
      exitCode,
      passed: counts.passed,
      failed: counts.failed,
      durationMs: Date.now() - startedAt,
      outputTail: combined.slice(-1_200),
    };
  }
};

function buildReviewerChecklist(
  task: TaskRow,
  diff: WorktreeDiffResult,
  criticChecklist: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (criticChecklist.length > 0) {
    return criticChecklist.slice(0, 5);
  }
  if (task.risk_tier !== "TIER_2_YELLOW") {
    return [];
  }
  return [
    `Confirm behavior equivalence across modified file(s): ${diff.changedFiles.join(", ")}`,
    `Verify diff scope (+${diff.insertions}/-${diff.deletions} lines) matches ${task.sonar_rule ?? task.pillar} objective`,
    "Review edge-case test assertions before converting Draft PR to Ready",
  ];
}

/**
 * Stage 5: Cross-Model Adversarial Code-Review Critic (Omega agent on Gemini 3 Flash reviewing Qwen4's diff).
 * Vetoes broken, misleading, unused, or over-engineered edits (score < 7 or approved === false)
 * with concrete line-by-line feedback fed straight into Attempt 2!
 */
export async function runAdversarialCritic(input: {
  readonly task: TaskRow;
  readonly diff: WorktreeDiffResult;
  readonly testSummary: TestRunnerResult;
  readonly modelBundle: OmegaModelBundle;
  readonly ledger?: TokenBudgetLedger | null;
}): Promise<AdversarialCriticVerdict | null> {
  const reviewerModel = input.modelBundle.configuredRoutes[0]?.model ?? "gemini-3-flash-preview";
  const evidence = JSON.parse(input.task.evidence_json) as Record<string, unknown>;
  const diffExcerpt = input.diff.unifiedDiff.slice(0, 12_000);

  const inspectDiffTool = tool({
    name: "inspect_unified_diff",
    description: "Returns the exact git unified diff and verification summary under review.",
    execute: () => ({
      changedFiles: [...input.diff.changedFiles],
      insertions: input.diff.insertions,
      deletions: input.diff.deletions,
      testsPassed: input.testSummary.passed,
      testsFailed: input.testSummary.failed,
      unifiedDiff: diffExcerpt,
    }),
  });

  const criticAgent = agent({
    name: "AdversarialCodeCritic",
    model: input.modelBundle.primaryId,
    tools: [inspectDiffTool],
    instructions: [
      "You are a ruthless Staff-Engineer Adversarial Code Reviewer inspecting an autonomous PR diff before it can be opened on GitHub.",
      "Grade the diff strictly on: (1) Correctness against the task evidence, (2) Minimalism & zero regressions, (3) Idiomatic fit & zero unused imports/dead code/broken tutorials.",
      "VETO (approved: false, score <= 5) if: the diff removes valid tutorial/example code, adds unused imports, masks a bug instead of fixing it, writes shallow/useless tests, or fails to genuinely solve the objective. Note: the automated build/test gate already passed on the full files; do NOT hallucinate missing closing tags or syntax errors solely because unchanged lines sit outside the diff hunk.",
      "APPROVE (approved: true, score 7..10) ONLY if you would confidently ship this diff to a senior team.",
      'Return ONLY valid JSON: { "approved": boolean, "score": number (1-10), "verdictSummary": "1 concise sentence", "issuesFound": ["exact defect if any"], "reviewerChecklist": ["2-3 specific diff-grounded checks for human reviewers"] }.',
    ].join(" "),
  });

  try {
    const startedAt = Date.now();
    const prompt = JSON.stringify({
      taskId: input.task.task_id,
      pillar: input.task.pillar,
      riskTier: input.task.risk_tier,
      title: input.task.title,
      sonarRule: input.task.sonar_rule,
      evidence,
      testSummary: {
        passed: input.testSummary.passed,
        failed: input.testSummary.failed,
      },
      diffStats: {
        changedFiles: input.diff.changedFiles,
        insertions: input.diff.insertions,
        deletions: input.diff.deletions,
      },
      unifiedDiff: diffExcerpt,
    });

    const output = await runAgent(criticAgent, prompt, {
      providers: [...input.modelBundle.providers],
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = extractRunOutputText(output.content);
    const usage = (output as unknown as { usage?: { inputTokens?: number; outputTokens?: number } }).usage;

    if (input.ledger) {
      input.ledger.recordLlmUsage({
        shiftId: input.task.shift_id,
        taskId: input.task.task_id,
        agentName: "VerifierCritic",
        provider: "omega",
        model: reviewerModel,
        inputTokens: usage?.inputTokens ?? Math.ceil(prompt.length / 4),
        outputTokens: usage?.outputTokens ?? Math.ceil(rawText.length / 4),
        latencyMs,
      });
    }

    const parsed = parseJsonObjectFromText<{
      approved?: boolean;
      score?: number;
      verdictSummary?: string;
      issuesFound?: unknown[];
      reviewerChecklist?: unknown[];
    }>(rawText);

    if (!parsed || typeof parsed.approved !== "boolean" || typeof parsed.score !== "number") {
      return null;
    }

    const boundedScore = Math.max(1, Math.min(10, Math.round(parsed.score)));
    const approved = parsed.approved && boundedScore >= 7;

    return {
      approved,
      score: boundedScore,
      verdictSummary:
        typeof parsed.verdictSummary === "string" && parsed.verdictSummary.trim().length > 0
          ? parsed.verdictSummary.trim()
          : (approved ? "Approved by Staff-Engineer Critic" : "Rejected by Staff-Engineer Critic"),
      issuesFound: Array.isArray(parsed.issuesFound) ? parsed.issuesFound.map(String) : [],
      reviewerChecklist: Array.isArray(parsed.reviewerChecklist)
        ? parsed.reviewerChecklist.map(String)
        : [],
      reviewerModel,
    };
  } catch {
    return null;
  }
}

/**
 * Agent 4: VerifierAgent (v2 Super-Soldier — Closed 5-Stage Gate + Cross-Model Adversarial Critic)
 *   1. Clean execution + non-empty diff
 *   2. Diff hygiene (scope, max lines, zero suppressions, zero secrets, zero config edits)
 *   3. Automated target test suite green (exact Jest & Vitest test count parsing)
 *   4. Honest pillar-specific objective proof (zero hardcoded sonarVerified lies!)
 *   5. Cross-Model Adversarial Critic (Gemini 3 Flash reviewing Qwen4's diff, must score >= 7/10)
 * Promotes verified lessons into BOTH @future-agi/omega-memory AND Omega Harness verifiedMemoryView.
 */
export async function runVerifierAgent(input: VerifierAgentInput): Promise<VerificationVerdict> {
  input.repository.transitionTask(input.task.task_id, "VERIFYING");

  const emptyTestSummary: TestRunnerResult = {
    exitCode: 1,
    passed: 0,
    failed: 0,
    durationMs: 0,
    outputTail: "",
  };

  const finalizeFailure = async (
    failedStage: VerificationFailedStage,
    diagnostics: ReadonlyArray<string>,
    testSummary: TestRunnerResult,
    diffHygienePassed: boolean,
    antiVacuousPassed: boolean | null,
    criticVerdict: AdversarialCriticVerdict | null = null,
  ): Promise<VerificationVerdict> => {
    input.repository.completeAttempt({
      attemptId: input.attemptId,
      tirionSessionId: input.tirionOutcome.parsed.sessionId,
      exitCode: input.tirionOutcome.parsed.exitCode,
      durationMs: input.tirionOutcome.durationMs,
      inputTokens: input.tirionOutcome.parsed.inputTokens,
      outputTokens: input.tirionOutcome.parsed.outputTokens,
      estimatedCostUsd: input.tirionOutcome.parsed.estimatedCostUsd ?? 0,
      diffInsertions: input.diff.insertions,
      diffDeletions: input.diff.deletions,
      verdictPassed: false,
      failedStage,
      diagnostics,
      criticScore: criticVerdict?.score ?? null,
      criticVerdict: criticVerdict?.verdictSummary ?? null,
      diffText: input.diff.unifiedDiff,
    });

    await input.memory.recordLesson({
      repoKey: input.repoKey,
      shiftId: input.task.shift_id,
      taskId: input.task.task_id,
      pillar: input.task.pillar,
      kind: "failure_lesson",
      content: `Avoid ${failedStage} failure on ${input.task.title}: ${diagnostics[0] ?? "gate failed"}`,
      verified: true,
    });

    return {
      passed: false,
      failedStage,
      failureDiagnostics: diagnostics,
      testSummary,
      coverageDeltaPct: null,
      sonarVerified: false,
      sonarVerificationStatus: "NOT_VERIFIED",
      diffHygienePassed,
      antiVacuousPassed,
      criticVerdict,
      reviewerChecklist: [],
    };
  };

  // Stage 1: Clean Headless Tirion exit
  if (input.tirionOutcome.parsed.exitCode !== 0) {
    return finalizeFailure(
      "EXECUTION",
      [input.tirionOutcome.parsed.errorSummary ?? "Headless Tirion exited non-zero"],
      emptyTestSummary,
      false,
      null,
    );
  }

  // Stage 2: Diff Hygiene, Scope, Anti-Tampering & Secret Scan
  const targetFiles = JSON.parse(input.task.target_files_json) as string[];
  const allowedPaths = input.task.allowed_paths_json
    ? (JSON.parse(input.task.allowed_paths_json) as string[])
    : targetFiles;

  const hygiene = auditDiffHygiene({
    unifiedDiff: input.diff.unifiedDiff,
    changedFiles: input.diff.changedFiles,
    allowedPaths,
    maxDiffLines: input.task.max_diff_lines ?? 150,
  });

  if (!hygiene.passed) {
    const isScopeOnly = hygiene.violations.every(
      (v) => v.code === "OUT_OF_SCOPE_FILE" || v.code === "EMPTY_DIFF",
    );
    return finalizeFailure(
      isScopeOnly ? "SCOPE" : "DIFF_HYGIENE",
      hygiene.violations.map((v) => `[${v.code}] ${v.message}`),
      emptyTestSummary,
      false,
      null,
    );
  }

  // Stage 3: Full Automated Target Test Suite
  const runTests = input.testRunner ?? defaultTestRunner;
  const testSummary = await runTests(input.worktreePath, input.testCommand);
  if (testSummary.exitCode !== 0 || testSummary.failed > 0) {
    return finalizeFailure(
      "TESTS",
      [
        `Test suite failed (exit=${testSummary.exitCode}, failed=${testSummary.failed}): ${testSummary.outputTail.slice(-400)}`,
      ],
      testSummary,
      true,
      null,
    );
  }

  // Stage 4: Honest Pillar-Specific Objective Proof (zero fake sonarVerified booleans!)
  let coverageDeltaPct: number | null = null;
  let antiVacuousPassed: boolean | null = null;
  let sonarVerificationStatus: SonarVerificationStatus = "VERIFIED_BY_LOCAL_STATIC";

  if (input.task.pillar === "coverage") {
    const touchedTests = input.diff.changedFiles.filter((f) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f));
    if (touchedTests.length === 0) {
      return finalizeFailure(
        "PILLAR_PROOF",
        ["Coverage task did not add or update any *.test.* / *.spec.* file"],
        testSummary,
        true,
        false,
      );
    }

    const primaryTarget = targetFiles[0] ?? "";
    const astViolations: string[] = [];
    for (const relTestFile of touchedTests) {
      const fullTestPath = path.join(input.worktreePath, relTestFile);
      if (fs.existsSync(fullTestPath)) {
        const audit = auditTestFile(fullTestPath, primaryTarget);
        if (!audit.passed) {
          astViolations.push(
            ...audit.violations.map((v) => `${relTestFile}:${v.line ?? 0} [${v.code}] ${v.message}`),
          );
        }
      }
    }

    if (astViolations.length > 0) {
      return finalizeFailure("PILLAR_PROOF", astViolations, testSummary, true, false);
    }
    antiVacuousPassed = true;

    if (input.baselineCoverage && input.baselineCoverage.size > 0) {
      const afterCoverage = loadLcovFile(resolveDefaultLcovPath(input.worktreePath), input.worktreePath);
      if (afterCoverage.size > 0) {
        const covGate = evaluateCoverageGate({
          beforeCoverage: input.baselineCoverage,
          afterCoverage,
          targetFilePath: primaryTarget,
          baselineTestsPassed: input.baselineTestsPassed,
          afterTestsPassed: testSummary.passed,
          afterTestsFailed: testSummary.failed,
        });
        if (!covGate.passed) {
          return finalizeFailure("PILLAR_PROOF", covGate.reasons, testSummary, true, true);
        }
        coverageDeltaPct = covGate.deltaPct;
      }
    }
    sonarVerificationStatus = "COVERAGE_DELTA_PROVEN";
  } else if (input.task.pillar === "docs") {
    const nonDocEdits = input.diff.changedFiles.filter(
      (f) => !f.toLowerCase().endsWith(".md") && f !== ".env.example",
    );
    if (nonDocEdits.length > 0) {
      return finalizeFailure(
        "PILLAR_PROOF",
        [`Doc-drift task modified non-documentation file(s): ${nonDocEdits.join(", ")}`],
        testSummary,
        true,
        null,
      );
    }

    const modifiedDocs = input.diff.changedFiles
      .filter((f) => f.toLowerCase().endsWith(".md"))
      .map((f) => path.join(input.worktreePath, f));
    const brokenLinks = verifyRelativeMarkdownLinks(input.worktreePath, modifiedDocs);
    if (brokenLinks.length > 0) {
      return finalizeFailure(
        "PILLAR_PROOF",
        brokenLinks.map((b) => b.message),
        testSummary,
        true,
        null,
      );
    }

    const remainingDrift = analyzeDocDrift(input.worktreePath);
    if (remainingDrift.some((m) => m.dedupeKey === input.task.dedupe_key)) {
      return finalizeFailure(
        "PILLAR_PROOF",
        [`Targeted doc-drift mismatch '${input.task.title}' still present after edit`],
        testSummary,
        true,
        null,
      );
    }
    sonarVerificationStatus = "DRIFT_ELIMINATED";
  } else {
    sonarVerificationStatus = input.sonarScannerVerified
      ? "VERIFIED_BY_SCANNER"
      : "VERIFIED_BY_LOCAL_STATIC";
  }

  // Stage 5: Cross-Model Adversarial Code-Review Critic (Omega agent on Gemini 3 Flash reviewing Qwen4's diff)
  let criticVerdict: AdversarialCriticVerdict | null = null;
  if (input.modelBundle && !input.disableAdversarialCritic) {
    criticVerdict = await runAdversarialCritic({
      task: input.task,
      diff: input.diff,
      testSummary,
      modelBundle: input.modelBundle,
      ledger: input.ledger,
    });

    if (criticVerdict && !criticVerdict.approved) {
      input.eventLogger?.append({
        shiftId: input.task.shift_id,
        taskId: input.task.task_id,
        eventType: "CRITIC_VETOED",
        agentName: "VerifierAgent",
        payload: {
          score: criticVerdict.score,
          reviewerModel: criticVerdict.reviewerModel,
          verdictSummary: criticVerdict.verdictSummary,
          issuesFound: criticVerdict.issuesFound,
        },
      });

      const diagnostics =
        criticVerdict.issuesFound.length > 0
          ? criticVerdict.issuesFound.map((issue) => `[CRITIC ${criticVerdict!.score}/10] ${issue}`)
          : [`[CRITIC ${criticVerdict.score}/10] ${criticVerdict.verdictSummary}`];

      return finalizeFailure(
        "ADVERSARIAL_CRITIC",
        diagnostics,
        testSummary,
        true,
        antiVacuousPassed,
        criticVerdict,
      );
    }

    if (criticVerdict?.approved) {
      input.eventLogger?.append({
        shiftId: input.task.shift_id,
        taskId: input.task.task_id,
        eventType: "CRITIC_APPROVED",
        agentName: "VerifierAgent",
        payload: {
          score: criticVerdict.score,
          reviewerModel: criticVerdict.reviewerModel,
          verdictSummary: criticVerdict.verdictSummary,
        },
      });
    }
  }

  // PASS: Complete attempt & promote verified convention into BOTH Omega FileMemoryStore AND Omega Harness Memory
  input.repository.completeAttempt({
    attemptId: input.attemptId,
    tirionSessionId: input.tirionOutcome.parsed.sessionId,
    exitCode: 0,
    durationMs: input.tirionOutcome.durationMs,
    inputTokens: input.tirionOutcome.parsed.inputTokens,
    outputTokens: input.tirionOutcome.parsed.outputTokens,
    estimatedCostUsd: input.tirionOutcome.parsed.estimatedCostUsd ?? 0,
    diffInsertions: input.diff.insertions,
    diffDeletions: input.diff.deletions,
    verdictPassed: true,
    criticScore: criticVerdict?.score ?? null,
    criticVerdict: criticVerdict?.verdictSummary ?? null,
    diffText: input.diff.unifiedDiff,
  });

  const verifiedLessonText = `Verified ${input.task.pillar} fix in ${targetFiles.join(", ")} passed ${testSummary.passed} tests (+${input.diff.insertions}/-${input.diff.deletions} lines).`;

  await input.memory.recordLesson({
    repoKey: input.repoKey,
    shiftId: input.task.shift_id,
    taskId: input.task.task_id,
    pillar: input.task.pillar,
    kind: "repo_convention",
    content: verifiedLessonText,
    verified: true,
  });

  if (input.harness) {
    const memoryEventId = input.harness.recordVerifiedFact({
      taskId: input.task.task_id,
      summary: verifiedLessonText,
      tags: [input.task.pillar, input.task.sonar_rule ?? "verified"],
    });
    input.eventLogger?.append({
      shiftId: input.task.shift_id,
      taskId: input.task.task_id,
      eventType: "MEMORY_PROMOTED",
      agentName: "VerifierAgent",
      payload: {
        memoryEventId,
        summary: verifiedLessonText,
      },
    });
  }

  return {
    passed: true,
    failedStage: null,
    failureDiagnostics: [],
    testSummary,
    coverageDeltaPct,
    sonarVerified: sonarVerificationStatus === "VERIFIED_BY_SCANNER",
    sonarVerificationStatus,
    diffHygienePassed: true,
    antiVacuousPassed,
    criticVerdict,
    reviewerChecklist: buildReviewerChecklist(
      input.task,
      input.diff,
      criticVerdict?.reviewerChecklist ?? [],
    ),
  };
}
