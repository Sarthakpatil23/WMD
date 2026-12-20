import { describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import {
  isProtectedConfigPath,
  isSensitiveRedlinePath,
  redactSecrets,
} from "../../src/config/policy.js";
import { openStateDatabase } from "../../src/state/db.js";
import { estimateModelCostUsd, TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";

describe("TokenBudgetLedger & cost accounting", () => {
  it("tracks free-tier actual $0 spend alongside list-price equivalent cost and enforces caps", () => {
    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const ledger = new TokenBudgetLedger(db);

      const shift = repo.createShift({
        repoPath: "/tmp/repo",
        repoRemoteUrl: "https://github.com/example/repo.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "sarthakpatil23_repo",
        budgetCapUsd: 0.5,
      });

      repo.upsertTasks([
        {
          taskId: "dz-q-0001",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/a.ts", "S100"),
          pillar: "quality",
          title: "Fix smell",
          targetFiles: ["src/a.ts"],
          evidence: {},
          priorityScore: 80,
        },
        {
          taskId: "dz-c-0002",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("coverage", "src/b.ts", "uncovered"),
          pillar: "coverage",
          title: "Add tests",
          targetFiles: ["src/b.ts"],
          evidence: {},
          priorityScore: 70,
        },
      ]);

      // Free-tier Inferway Qwen4 call -> actualCostUsd = 0, list-price equivalent tracked
      const rec1 = ledger.recordLlmUsage({
        shiftId: shift.shift_id,
        taskId: "dz-q-0001",
        agentName: "Fixer",
        provider: "inferway",
        model: "qwen/qwen4-35b-a3b-uncensored",
        inputTokens: 100_000,
        outputTokens: 10_000,
        latencyMs: 4200,
      });
      expect(rec1.actualCostUsd).toBe(0);
      expect(rec1.estimatedCostUsd).toBeGreaterThan(0);
      expect(rec1.budgetExceeded).toBe(false);

      // Mark task 1 completed so Cost-per-Verified-Fix computes cleanly
      repo.transitionTask("dz-q-0001", "COMPLETED", { prNumber: 1, prUrl: "https://github.com/a/b/pull/1" });

      // Fallback call on Gemini 3 Flash
      ledger.recordLlmUsage({
        shiftId: shift.shift_id,
        taskId: "dz-c-0002",
        agentName: "Fixer",
        provider: "google",
        model: "gemini-3-flash-preview",
        inputTokens: 50_000,
        outputTokens: 5_000,
        latencyMs: 3100,
        isFallback: true,
      });

      // Per-task token ceiling check
      const taskCapCheck = ledger.checkBudgetAvailable(shift.shift_id, {
        taskId: "dz-q-0001",
        maxTaskTokens: 100_000,
      });
      expect(taskCapCheck.allowed).toBe(false);
      expect(taskCapCheck.reason).toContain("Per-task token ceiling reached");

      // Paid model call exceeding $0.50 shift cap
      const rec3 = ledger.recordLlmUsage({
        shiftId: shift.shift_id,
        taskId: "dz-c-0002",
        agentName: "Fixer",
        provider: "google",
        model: "gemini-4-neon",
        inputTokens: 100_000,
        outputTokens: 20_000,
        latencyMs: 5000,
        isFreeTier: false,
      });
      expect(rec3.actualCostUsd).toBeCloseTo(0.6, 5);
      expect(rec3.budgetExceeded).toBe(true);

      const shiftCapCheck = ledger.checkBudgetAvailable(shift.shift_id);
      expect(shiftCapCheck.allowed).toBe(false);
      expect(shiftCapCheck.reason).toContain("Shift budget cap reached");

      const breakdown = ledger.getCostBreakdown(shift.shift_id);
      expect(breakdown.budgetCapUsd).toBe(0.5);
      expect(breakdown.actualOutOfPocketUsd).toBeCloseTo(0.6, 5);
      expect(breakdown.byPillar.quality.tasks).toBe(1);
      expect(breakdown.byModel["gemini-3-flash-preview"]?.fallbacks).toBe(1);
      expect(breakdown.costPerVerifiedFixUsd).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it("estimates pricing for known and unknown custom models", () => {
    const qwen = estimateModelCostUsd("qwen/qwen4-35b-a3b-uncensored", 1_000_000, 1_000_000);
    expect(qwen.freeTierEligible).toBe(true);
    expect(qwen.estimatedCostUsd).toBeCloseTo(0.336, 6);

    const custom = estimateModelCostUsd("custom/my-model", 1_000_000, 500_000);
    expect(custom.freeTierEligible).toBe(false);
    expect(custom.estimatedCostUsd).toBeCloseTo(1.5, 6);
  });
});

describe("Config env loader & safety policy helpers", () => {
  it("loads defaults cleanly and enforces required provider/Sonar guards when requested", () => {
    const cfg = loadEnv({
      source: {
        GEMINI_API_KEY: "AQ.test-key",
        DRIFTZERO_MAX_BUDGET_USD: "7.5",
      },
      requireProviderKey: true,
    });
    expect(cfg.googleApiKey).toBe("AQ.test-key");
    expect(cfg.maxBudgetUsd).toBe(7.5);
    expect(cfg.omegaPrimaryModel).toBe("gemini-3-flash-preview");
    expect(cfg.tirionPrimaryProfile).toBe("qwen4-35b-a3b-uncensored");

    expect(() =>
      loadEnv({ source: {}, requireProviderKey: true }),
    ).toThrow(/Missing LLM API key/);

    expect(() =>
      loadEnv({ source: { GEMINI_API_KEY: "AQ.ok" }, requireSonar: true }),
    ).toThrow(/Missing SonarQube Cloud credentials/);
  });

  it("classifies sensitive redline paths, protected configs, and redacts secrets", () => {
    expect(isSensitiveRedlinePath("src/auth/jwt.ts")).toBe(true);
    expect(isSensitiveRedlinePath("src/billing/stripe.ts")).toBe(true);
    expect(isSensitiveRedlinePath("sonar-project.properties")).toBe(true);
    expect(isProtectedConfigPath(".github/workflows/ci.yml")).toBe(true);
    expect(isProtectedConfigPath(".env.example")).toBe(false);
    expect(isProtectedConfigPath(".env")).toBe(true);
    expect(isSensitiveRedlinePath("src/utils/string-format.ts")).toBe(false);

    const clean = redactSecrets("token=sqp_123456789012345678901234567890");
    expect(clean).toBe("token=[REDACTED:sonar_token]");
  });
});
