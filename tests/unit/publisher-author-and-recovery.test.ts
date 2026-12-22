import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, describe, expect, it } from "vitest";
import { authorPrNarrativeWithOmega } from "../../src/agents/publisher.js";
import type { VerificationVerdict } from "../../src/agents/verifier.js";
import { formatPrBody } from "../../src/git/github-publisher.js";
import type { OmegaModelBundle } from "../../src/omega/models.js";
import { cleanupOrphanedWorktreeProcesses } from "../../src/omega/recovery.js";
import { openStateDatabase } from "../../src/state/db.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockBundle(payload: Record<string, unknown>): OmegaModelBundle {
  const provider: ModelProvider = {
    id: "omega-fast",
    supports: ["text"],
    async generate() {
      return {
        content: JSON.stringify(payload),
        usage: { inputTokens: 180, outputTokens: 80, totalTokens: 260 },
      };
    },
  };
  return {
    primaryId: "omega-fast",
    fastId: "omega-fast",
    providers: [provider],
    configuredRoutes: [{ id: "omega-fast", model: "gemini-3.5-flash-lite", baseUrl: "http://mock" }],
  };
}

function makePassVerdict(): VerificationVerdict {
  return {
    passed: true,
    failedStage: null,
    failureDiagnostics: [],
    testSummary: { exitCode: 0, passed: 806, failed: 0, durationMs: 4200, outputTail: "806 passed" },
    coverageDeltaPct: null,
    sonarVerified: false,
    sonarVerificationStatus: "DRIFT_ELIMINATED",
    diffHygienePassed: true,
    antiVacuousPassed: null,
    criticVerdict: {
      approved: true,
      score: 9,
      verdictSummary: "Minimal accurate fix matching package.json scripts.",
      issuesFound: [],
      reviewerChecklist: ["Confirm README script matches package.json"],
      reviewerModel: "gemini-3-flash-preview",
    },
    reviewerChecklist: ["Confirm README script matches package.json"],
  };
}

describe("U4: Omega PublisherAuthor, Zero Chatter PR Body & Orphan PID Cleanup", () => {
  it("authors clean diff-grounded PR narrative via Omega and scrubs any internal prompt chatter", async () => {
    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: "/tmp/demo",
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const ledger = new TokenBudgetLedger(db, {
        shiftBudgetCapUsd: 5,
        perTaskBudgetCapUsd: 1,
        maxTasksPerShift: 20,
      });

      const dedupeKey = computeTaskDedupeKey("docs", "README.md", "STALE_NPM_SCRIPT", "lint:old");
      repo.upsertTasks([
        {
          taskId: "dz-d-pub01",
          shiftId: shift.shift_id,
          dedupeKey,
          pillar: "docs",
          title: "Reconcile STALE_NPM_SCRIPT in README.md (lint:old)",
          targetFiles: ["README.md"],
          evidence: { kind: "STALE_NPM_SCRIPT", symbol: "lint:old", message: "Stale script lint:old" },
          priorityScore: 82,
        },
      ]);
      const task = repo.getTask("dz-d-pub01")!;
      const verdict = makePassVerdict();
      const diff = "--- a/README.md\n+++ b/README.md\n-npm run lint:old\n+npm run test\n";

      // 1. Clean Staff-Engineer output from Omega PublisherAuthor
      const cleanBundle = createMockBundle({
        title: "docs(drift): replace removed lint:old script reference in README",
        why: "README.md instructed contributors to run `npm run lint:old`, which no longer exists in package.json.",
        whatChanged: [
          "Updated README.md command snippet to reference the existing `npm run test` script.",
          "Preserved all surrounding usage instructions and verified zero broken relative links.",
        ],
      });

      const authored = await authorPrNarrativeWithOmega({
        task,
        targetFiles: ["README.md"],
        unifiedDiff: diff,
        verdict,
        modelBundle: cleanBundle,
        ledger,
      });

      expect(authored.title).toBe("docs(drift): replace removed lint:old script reference in README");
      expect(authored.why).toContain("package.json");
      expect(authored.whatChanged).toHaveLength(2);

      const body = formatPrBody({
        taskId: task.task_id,
        pillar: task.pillar,
        riskTier: "TIER_1_GREEN",
        riskScore: 15,
        summary: authored.why,
        why: authored.why,
        whatChanged: authored.whatChanged,
        targetFiles: ["README.md"],
        testSummary: "806 passed, 0 failed",
        sonarVerified: verdict.sonarVerified,
        sonarVerificationStatus: verdict.sonarVerificationStatus,
        criticScore: verdict.criticVerdict?.score,
        criticVerdict: verdict.criticVerdict?.verdictSummary,
        criticReviewerModel: verdict.criticVerdict?.reviewerModel,
        reviewerChecklist: verdict.reviewerChecklist,
      });

      expect(body).toContain("### Why");
      expect(body).toContain("### What Changed");
      expect(body).toContain("806 passed, 0 failed");
      expect(body).toContain("Code-to-Docs Drift Eliminated");
      expect(body).toContain("Cross-Model Adversarial Critic");
      expect(body).toContain("**9/10**");
      expect(body).not.toContain("git commit");

      // 2. Chatter scrubber rejects polluted LLM reply and falls back to clean deterministic narrative
      const chatterBundle = createMockBundle({
        title: "docs(drift): update README",
        why: "The task explicitly forbids git commit so I left verified edits in the worktree for DriftZero.",
        whatChanged: ["Left edits in worktree for DriftZero's Verifier"],
      });

      const scrubbed = await authorPrNarrativeWithOmega({
        task,
        targetFiles: ["README.md"],
        unifiedDiff: diff,
        verdict,
        modelBundle: chatterBundle,
      });

      expect(scrubbed.why).not.toContain("explicitly forbids");
      expect(scrubbed.why).not.toContain("git commit");
    } finally {
      db.close();
    }
  });

  it("runs orphan worktree PID cleanup safely without touching current process", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u4-pids-"));
    tempDirs.push(dir);
    expect(cleanupOrphanedWorktreeProcesses(dir)).toBe(0);
  });
});
