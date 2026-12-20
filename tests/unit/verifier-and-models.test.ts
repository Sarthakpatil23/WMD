import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runVerifierAgent } from "../../src/agents/verifier.js";
import { runCli } from "../../src/cli.js";
import { loadEnv } from "../../src/config/env.js";
import { DriftZeroMemoryService } from "../../src/omega/memory.js";
import { createOmegaModelBundle } from "../../src/omega/models.js";
import { openStateDatabase } from "../../src/state/db.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { DEFAULT_TIRION_ROUTES } from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

function mkTemp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-covboost-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeTirionOutcome(exitCode: number) {
  return {
    routeUsed: DEFAULT_TIRION_ROUTES[0]!,
    isFallback: false,
    durationMs: 120,
    parsed: {
      exitCode,
      classification: exitCode === 0 ? ("SUCCESS" as const) : ("OPERATION_FAILED" as const),
      shouldFallbackProvider: false,
      isDailyQuotaExhausted: false,
      sessionId: "sess_test",
      inputTokens: 500,
      outputTokens: 100,
      estimatedCostUsd: 0.001,
      lastMessage: "done",
      errorSummary: exitCode === 0 ? null : "tirion failed",
    },
    promptFilePath: "",
    resultFilePath: "",
    jsonlLogPath: "",
  };
}

describe("VerifierAgent edge gates, Omega BYOK models & CLI doctor/resume paths", () => {
  it("supports judge BYOK custom Omega endpoint and rejects empty provider env", () => {
    const customEnv = loadEnv({
      source: {
        OMEGA_BASE_URL: "https://api.example.com/v1",
        OMEGA_API_KEY: "sk-judge-custom",
        OMEGA_PRIMARY_MODEL: "gpt-custom",
      },
    });
    const customBundle = createOmegaModelBundle(customEnv);
    expect(customBundle.primaryId).toBe("omega-primary");
    expect(customBundle.configuredRoutes).toHaveLength(1);
    expect(customBundle.configuredRoutes[0]?.model).toBe("gpt-custom");

    const emptyEnv = loadEnv({ source: {} });
    expect(() => createOmegaModelBundle(emptyEnv)).toThrow(/Cannot build Omega model providers/);
  });

  it("rejects EXECUTION failure, TESTS failure, missing coverage test file, vacuous AST test, and non-doc/broken-link doc edits", async () => {
    const root = mkTemp();
    const stateDir = path.join(root, ".driftzero");
    const db = openStateDatabase(path.join(stateDir, "state.sqlite"));

    try {
      const repo = new StateRepository(db);
      const memory = new DriftZeroMemoryService(stateDir);
      const shift = repo.createShift({
        repoPath: root,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "Sarthakpatil23_demo",
        budgetCapUsd: 5,
      });

      const addTask = (taskId: string, pillar: "quality" | "coverage" | "docs", targetFile: string, allowedPaths: string[]) => {
        repo.upsertTasks([
          {
            taskId,
            shiftId: shift.shift_id,
            dedupeKey: computeTaskDedupeKey(pillar, targetFile, taskId),
            pillar,
            title: `Task ${taskId}`,
            targetFiles: [targetFile],
            evidence: {},
            priorityScore: 50,
          },
        ]);
        repo.transitionTask(taskId, "FIXING", {
          riskScore: 15,
          riskTier: "TIER_1_GREEN",
          allowedPaths,
          maxDiffLines: 150,
        });
        return repo.recordAttemptStart({
          taskId,
          shiftId: shift.shift_id,
          attemptNumber: 1,
          providerUsed: "inferway",
          modelUsed: "qwen/qwen4-35b-a3b-uncensored",
        });
      };

      // 1. EXECUTION failure (exitCode != 0)
      const att1 = addTask("dz-exec-fail", "quality", "src/a.ts", ["src/a.ts"]);
      const v1 = await runVerifierAgent({
        task: repo.getTask("dz-exec-fail")!,
        attemptId: att1.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(1),
        diff: { unifiedDiff: "+x", changedFiles: ["src/a.ts"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        repository: repo,
        memory,
      });
      expect(v1.passed).toBe(false);
      expect(v1.failedStage).toBe("EXECUTION");

      // 2. TESTS failure
      const att2 = addTask("dz-test-fail", "quality", "src/a.ts", ["src/a.ts"]);
      const v2 = await runVerifierAgent({
        task: repo.getTask("dz-test-fail")!,
        attemptId: att2.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(0),
        diff: { unifiedDiff: "+++ b/src/a.ts\n@@ -1,0 +1,1 @@\n+export const x = 1;\n", changedFiles: ["src/a.ts"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        testRunner: async () => ({ exitCode: 1, passed: 0, failed: 2, durationMs: 10, outputTail: "2 failed" }),
        repository: repo,
        memory,
      });
      expect(v2.passed).toBe(false);
      expect(v2.failedStage).toBe("TESTS");

      // 3. Coverage task without any test file touched
      const att3 = addTask("dz-cov-notest", "coverage", "src/math.ts", ["src/math.ts", "tests/**"]);
      const v3 = await runVerifierAgent({
        task: repo.getTask("dz-cov-notest")!,
        attemptId: att3.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(0),
        diff: { unifiedDiff: "+++ b/src/math.ts\n@@ -1,0 +1,1 @@\n+export const y = 2;\n", changedFiles: ["src/math.ts"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        testRunner: async () => ({ exitCode: 0, passed: 2, failed: 0, durationMs: 10, outputTail: "2 passed" }),
        repository: repo,
        memory,
      });
      expect(v3.passed).toBe(false);
      expect(v3.failedStage).toBe("PILLAR_PROOF");

      // 4. Coverage task with vacuous tautological test
      fs.mkdirSync(path.join(root, "tests"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tests/vacuous.test.ts"),
        'import { it, expect } from "vitest";\nit("fake", () => { expect(true).toBe(true); });\n',
      );
      const att4 = addTask("dz-cov-vacuous", "coverage", "src/math.ts", ["src/math.ts", "tests/**"]);
      const v4 = await runVerifierAgent({
        task: repo.getTask("dz-cov-vacuous")!,
        attemptId: att4.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(0),
        diff: { unifiedDiff: "+++ b/tests/vacuous.test.ts\n@@ -1,0 +1,1 @@\n+expect(true).toBe(true);\n", changedFiles: ["tests/vacuous.test.ts"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        testRunner: async () => ({ exitCode: 0, passed: 2, failed: 0, durationMs: 10, outputTail: "2 passed" }),
        repository: repo,
        memory,
      });
      expect(v4.passed).toBe(false);
      expect(v4.antiVacuousPassed).toBe(false);

      // 5. Docs task that edits source code instead of markdown -> rejected
      const att5 = addTask("dz-docs-badfile", "docs", "README.md", ["README.md", "src/a.ts"]);
      const v5 = await runVerifierAgent({
        task: repo.getTask("dz-docs-badfile")!,
        attemptId: att5.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(0),
        diff: { unifiedDiff: "+++ b/src/a.ts\n@@ -1,0 +1,1 @@\n+export const z = 3;\n", changedFiles: ["src/a.ts"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        testRunner: async () => ({ exitCode: 0, passed: 2, failed: 0, durationMs: 10, outputTail: "2 passed" }),
        repository: repo,
        memory,
      });
      expect(v5.passed).toBe(false);
      expect(v5.failedStage).toBe("PILLAR_PROOF");

      // 6. Docs task introducing a broken relative link -> rejected
      fs.writeFileSync(path.join(root, "README.md"), "# Demo\nSee [Missing](./docs/nope.md).\n");
      const att6 = addTask("dz-docs-brokenlink", "docs", "README.md", ["README.md"]);
      const v6 = await runVerifierAgent({
        task: repo.getTask("dz-docs-brokenlink")!,
        attemptId: att6.attempt_id,
        worktreePath: root,
        repoKey: "demo",
        tirionOutcome: makeTirionOutcome(0),
        diff: { unifiedDiff: "+++ b/README.md\n@@ -1,0 +1,1 @@\n+See [Missing](./docs/nope.md).\n", changedFiles: ["README.md"], insertions: 1, deletions: 0 },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        testRunner: async () => ({ exitCode: 0, passed: 2, failed: 0, durationMs: 10, outputTail: "2 passed" }),
        repository: repo,
        memory,
      });
      expect(v6.passed).toBe(false);
      expect(v6.failureDiagnostics[0]).toContain("Broken relative Markdown link");
    } finally {
      db.close();
    }
  });

  it("runs CLI doctor and shift resume cleanly when no running shift exists", async () => {
    const root = mkTemp();
    const prevState = process.env.DRIFTZERO_STATE_DIR;
    const prevRuns = process.env.DRIFTZERO_RUNS_DIR;
    process.env.DRIFTZERO_STATE_DIR = path.join(root, ".driftzero");
    process.env.DRIFTZERO_RUNS_DIR = path.join(root, "runs");
    try {
      const doctorExit = await runCli(["doctor"]);
      expect([0, 1]).toContain(doctorExit);
      expect(await runCli(["shift", "resume"])).toBe(1);
    } finally {
      if (prevState === undefined) {
        delete process.env.DRIFTZERO_STATE_DIR;
      } else {
        process.env.DRIFTZERO_STATE_DIR = prevState;
      }
      if (prevRuns === undefined) {
        delete process.env.DRIFTZERO_RUNS_DIR;
      } else {
        process.env.DRIFTZERO_RUNS_DIR = prevRuns;
      }
    }
  });
});
