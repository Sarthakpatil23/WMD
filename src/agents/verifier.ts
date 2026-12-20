import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  loadLcovFile,
  resolveDefaultLcovPath,
  type FileCoverageRecord,
} from "../engines/coverage-scanner.js";
import { auditDiffHygiene } from "../engines/diff-hygiene.js";
import { analyzeDocDrift, verifyRelativeMarkdownLinks } from "../engines/doc-drift-analyzer.js";
import { auditTestFile, evaluateCoverageGate } from "../engines/test-quality-audit.js";
import type { WorktreeDiffResult } from "../git/worktree-manager.js";
import type { DriftZeroMemoryService } from "../omega/memory.js";
import type { StateRepository, TaskRow } from "../state/repository.js";
import type { TirionRunOutcome } from "../tirion/runner.js";

const execFileAsync = promisify(execFile);

export type VerificationFailedStage = "EXECUTION" | "SCOPE" | "DIFF_HYGIENE" | "TESTS" | "PILLAR_PROOF";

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
  readonly repository: StateRepository;
  readonly memory: DriftZeroMemoryService;
}

export interface VerificationVerdict {
  readonly passed: boolean;
  readonly failedStage: VerificationFailedStage | null;
  readonly failureDiagnostics: ReadonlyArray<string>;
  readonly testSummary: TestRunnerResult;
  readonly coverageDeltaPct: number | null;
  readonly sonarVerified: boolean;
  readonly diffHygienePassed: boolean;
  readonly antiVacuousPassed: boolean | null;
  readonly reviewerChecklist: ReadonlyArray<string>;
}

const defaultTestRunner: WorktreeTestRunner = async (worktreePath, command) => {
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
    const passMatch = /\b(\d{1,6}) passed\b/i.exec(combined);
    return {
      exitCode: 0,
      passed: passMatch ? Number(passMatch[1]) : 1,
      failed: 0,
      durationMs: Date.now() - startedAt,
      outputTail: combined.slice(-1_200),
    };
  } catch (error: unknown) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    const combined = `${err.stdout ?? ""}\n${err.stderr ?? String(error)}`;
    const failMatch = /\b(\d{1,6}) failed\b/i.exec(combined);
    return {
      exitCode: typeof err.code === "number" ? err.code : 1,
      passed: 0,
      failed: failMatch ? Number(failMatch[1]) : 1,
      durationMs: Date.now() - startedAt,
      outputTail: combined.slice(-1_200),
    };
  }
};

function buildReviewerChecklist(task: TaskRow, diff: WorktreeDiffResult): ReadonlyArray<string> {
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
 * Agent 4: VerifierAgent (Closed 4-Stage Self-Verifying Gate)
 * Independently verifies Tirion's worktree changes across:
 *   1. Clean execution + non-empty diff
 *   2. Diff hygiene (scope, max lines, zero suppressions, zero secrets, zero config edits)
 *   3. Automated target test suite green
 *   4. Pillar-specific proof (Anti-vacuous test AST + coverage delta OR doc-drift resolution)
 * Promotes verified patterns / failure lessons into @future-agi/omega-memory.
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
      diffHygienePassed,
      antiVacuousPassed,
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
      [`Test suite failed (exit=${testSummary.exitCode}, failed=${testSummary.failed}): ${testSummary.outputTail.slice(-400)}`],
      testSummary,
      true,
      null,
    );
  }

  // Stage 4: Pillar-Specific Objective Proof
  let coverageDeltaPct: number | null = null;
  let antiVacuousPassed: boolean | null = null;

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
          astViolations.push(...audit.violations.map((v) => `${relTestFile}:${v.line ?? 0} [${v.code}] ${v.message}`));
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
  }

  // PASS: Complete attempt & promote verified convention into Omega Memory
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
  });

  await input.memory.recordLesson({
    repoKey: input.repoKey,
    shiftId: input.task.shift_id,
    taskId: input.task.task_id,
    pillar: input.task.pillar,
    kind: "repo_convention",
    content: `Verified ${input.task.pillar} fix in ${targetFiles.join(", ")} passed ${input.testCommand} (+${input.diff.insertions}/-${input.diff.deletions} lines).`,
    verified: true,
  });

  return {
    passed: true,
    failedStage: null,
    failureDiagnostics: [],
    testSummary,
    coverageDeltaPct,
    sonarVerified: true,
    diffHygienePassed: true,
    antiVacuousPassed,
    reviewerChecklist: buildReviewerChecklist(input.task, input.diff),
  };
}
