import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, describe, expect, it } from "vitest";
import { parseTestCountsFromOutput, runVerifierAgent } from "../../src/agents/verifier.js";
import { LarkMemoryService } from "../../src/omega/memory.js";
import type { OmegaModelBundle } from "../../src/omega/models.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { DEFAULT_TIRION_ROUTES, type TirionRunOutcome } from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockBundle(reply: Record<string, unknown>): OmegaModelBundle {
  const provider: ModelProvider = {
    id: "omega-primary",
    supports: ["text"],
    async generate() {
      return {
        content: JSON.stringify(reply),
        usage: { inputTokens: 350, outputTokens: 110, totalTokens: 460 },
      };
    },
  };
  return {
    primaryId: "omega-primary",
    fastId: "omega-primary",
    providers: [provider],
    configuredRoutes: [{ id: "omega-primary", model: "gemini-3-flash-preview", baseUrl: "http://mock" }],
  };
}

function makeFakeOutcome(): TirionRunOutcome {
  return {
    routeUsed: DEFAULT_TIRION_ROUTES[0]!,
    isFallback: false,
    durationMs: 1200,
    parsed: {
      exitCode: 0,
      sessionId: "sess-u3",
      inputTokens: 1000,
      outputTokens: 200,
      estimatedCostUsd: 0,
      lastMessage: "Done",
      errorSummary: null,
    },
    promptFilePath: "/tmp/p.md",
    resultFilePath: "/tmp/r.json",
    jsonlLogPath: "/tmp/l.jsonl",
  };
}

describe("U3: Exact Test Count Parser & Stage 5 Cross-Model Adversarial Critic", () => {
  it("parses exact Jest test counts (806 passed, NOT 15 suites) and Vitest ANSI summaries", () => {
    const jestOutput = [
      "Test Suites: 15 passed, 15 total",
      "Tests:       806 passed, 806 total",
      "Snapshots:   0 total",
      "Time:        4.821 s",
    ].join("\n");
    expect(parseTestCountsFromOutput(jestOutput, 0)).toEqual({ passed: 806, failed: 0 });

    const jestFailOutput = [
      "Test Suites: 1 failed, 14 passed, 15 total",
      "Tests:       3 failed, 803 passed, 806 total",
    ].join("\n");
    expect(parseTestCountsFromOutput(jestFailOutput, 1)).toEqual({ passed: 803, failed: 3 });

    const vitestAnsi = "\u001b[32m Test Files  14 passed (14)\u001b[39m\n\u001b[32m      Tests  48 passed (48)\u001b[39m\n";
    expect(parseTestCountsFromOutput(vitestAnsi, 0)).toEqual({ passed: 48, failed: 0 });
  });

  it("vetoes a broken tutorial diff (like v1 PR #1) at Stage 5 ADVERSARIAL_CRITIC and persists critic telemetry", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u3-veto-"));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "vitest" } }));
    fs.writeFileSync(path.join(dir, "README.md"), "# Demo\nUpdated docs.\n");

    const db = openStateDatabase(path.join(dir, "state.sqlite"));
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));
      const ledger = new TokenBudgetLedger(db, {
        shiftBudgetCapUsd: 5,
        perTaskBudgetCapUsd: 1,
        maxTasksPerShift: 20,
      });
      const memory = new LarkMemoryService(path.join(dir, "mem"));

      const dedupeKey = computeTaskDedupeKey("docs", "README.md", "STALE_EXPORT_REFERENCE", "IsLongerThan");
      repo.upsertTasks([
        {
          taskId: "dz-d-bad01",
          shiftId: shift.shift_id,
          dedupeKey,
          pillar: "docs",
          title: "Reconcile README.md (IsLongerThan)",
          targetFiles: ["README.md"],
          evidence: { kind: "STALE_EXPORT_REFERENCE", symbol: "IsLongerThan" },
          priorityScore: 82,
        },
      ]);

      const attempt = repo.recordAttemptStart({
        taskId: "dz-d-bad01",
        shiftId: shift.shift_id,
        attemptNumber: 1,
        providerUsed: "inferway",
        modelUsed: "qwen/qwen4-35b-a3b-uncensored",
      });

      const vetoBundle = createMockBundle({
        approved: false,
        score: 2,
        verdictSummary: "Removed valid custom decorator tutorial import and inserted unused import.",
        issuesFound: [
          "Deleted valid tutorial import './IsLongerThan'",
          "Added unused ValidationOptions import",
        ],
        reviewerChecklist: [],
      });

      const verdict = await runVerifierAgent({
        task: repo.getTask("dz-d-bad01")!,
        attemptId: attempt.attempt_id,
        worktreePath: dir,
        repoKey: "demo",
        tirionOutcome: makeFakeOutcome(),
        diff: {
          unifiedDiff: "--- a/README.md\n+++ b/README.md\n-import { IsLongerThan } from './IsLongerThan';\n+import { ValidationOptions } from 'class-validator';\n",
          changedFiles: ["README.md"],
          insertions: 1,
          deletions: 1,
        },
        testCommand: "npm test",
        baselineTestsPassed: 10,
        testRunner: async () => ({ exitCode: 0, passed: 10, failed: 0, durationMs: 50, outputTail: "10 passed" }),
        modelBundle: vetoBundle,
        ledger,
        eventLogger,
        repository: repo,
        memory,
      });

      expect(verdict.passed).toBe(false);
      expect(verdict.failedStage).toBe("ADVERSARIAL_CRITIC");
      expect(verdict.criticVerdict?.score).toBe(2);
      expect(verdict.failureDiagnostics[0]).toContain("Deleted valid tutorial import");
      expect(verdict.sonarVerified).toBe(false);

      const snapshot = repo.getShiftSnapshot(shift.shift_id);
      expect(snapshot.attempts[0]?.critic_score).toBe(2);
      expect(snapshot.attempts[0]?.diff_text).toContain("ValidationOptions");
      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "CRITIC_VETOED")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("approves clean diff with critic score >= 7, sets honest DRIFT_ELIMINATED status, and surfaces critic checklist", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u3-pass-"));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { test: "vitest" } }));
    fs.writeFileSync(path.join(dir, "README.md"), "# Demo\nRun `npm run test`.\n");

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));
      const memory = new LarkMemoryService(path.join(dir, "mem"));

      const dedupeKey = computeTaskDedupeKey("docs", "README.md", "STALE_NPM_SCRIPT", "old-script");
      repo.upsertTasks([
        {
          taskId: "dz-d-good01",
          shiftId: shift.shift_id,
          dedupeKey,
          pillar: "docs",
          title: "Reconcile README.md (old-script)",
          targetFiles: ["README.md"],
          evidence: { kind: "STALE_NPM_SCRIPT", symbol: "old-script" },
          priorityScore: 82,
        },
      ]);
      const attempt = repo.recordAttemptStart({
        taskId: "dz-d-good01",
        shiftId: shift.shift_id,
        attemptNumber: 1,
        providerUsed: "inferway",
        modelUsed: "qwen/qwen4-35b-a3b-uncensored",
      });

      const approveBundle = createMockBundle({
        approved: true,
        score: 9,
        verdictSummary: "Minimal and accurate fix updating stale npm script to npm run test.",
        issuesFound: [],
        reviewerChecklist: ["Verify README.md line 2 matches package.json scripts.test"],
      });

      const verdict = await runVerifierAgent({
        task: repo.getTask("dz-d-good01")!,
        attemptId: attempt.attempt_id,
        worktreePath: dir,
        repoKey: "demo",
        tirionOutcome: makeFakeOutcome(),
        diff: {
          unifiedDiff: "--- a/README.md\n+++ b/README.md\n-Run `npm run old-script`.\n+Run `npm run test`.\n",
          changedFiles: ["README.md"],
          insertions: 1,
          deletions: 1,
        },
        testCommand: "npm test",
        baselineTestsPassed: 10,
        testRunner: async () => ({ exitCode: 0, passed: 10, failed: 0, durationMs: 40, outputTail: "10 passed" }),
        modelBundle: approveBundle,
        eventLogger,
        repository: repo,
        memory,
      });

      expect(verdict.passed).toBe(true);
      expect(verdict.sonarVerificationStatus).toBe("DRIFT_ELIMINATED");
      expect(verdict.sonarVerified).toBe(false); // Honest: SonarQube scanner did not verify a doc-only edit!
      expect(verdict.criticVerdict?.score).toBe(9);
      expect(verdict.reviewerChecklist).toEqual(["Verify README.md line 2 matches package.json scripts.test"]);
      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "CRITIC_APPROVED")).toBe(true);
    } finally {
      db.close();
    }
  });
});
