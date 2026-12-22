import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, describe, expect, it } from "vitest";
import { runRiskAssessorAgent } from "../../src/agents/risk-assessor.js";
import { startLarkHarness } from "../../src/omega/harness.js";
import type { OmegaModelBundle } from "../../src/omega/models.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { buildSurgicalContextPack, readNumberedCodeSlice } from "../../src/tirion/context-packer.js";
import { buildTirionPrompt } from "../../src/tirion/prompt-builder.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("U2: Surgical Context Packer, Code-Aware Red Security Architect & Harness Memory", () => {
  it("packs numbered slices, Sonar rule docs, existing test style sample, and fast targeted test command", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u2-pack-"));
    tempDirs.push(root);

    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "sample", scripts: { test: "vitest run" } }),
    );
    fs.writeFileSync(
      path.join(root, "src/parser.ts"),
      Array.from({ length: 220 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "tests/parser.test.ts"),
      [
        'import { describe, expect, it } from "vitest";',
        'import { line1 } from "../src/parser.js";',
        'describe("parser", () => { it("works", () => { expect(line1).toBe(1); }); });',
      ].join("\n"),
    );

    // Path traversal blocked
    expect(readNumberedCodeSlice(root, "../outside.ts", 1)).toBeNull();

    // Quality context pack
    const qPack = buildSurgicalContextPack({
      repoRoot: root,
      pillar: "quality",
      targetFiles: ["src/parser.ts"],
      evidence: {
        rule: "typescript:S1854",
        ruleName: "Unused assignments should be removed",
        ruleSummary: "Remove dead stores.",
        line: 120,
        message: "Remove useless assignment",
      },
      fullTestCommand: "npm test",
    });

    expect(qPack.targetCodeSlice).toContain("120 | export const line120 = 120;");
    expect(qPack.targetCodeSlice).not.toContain("  1 | export const line1 = 1;");
    expect(qPack.sonarRuleGuidance).toContain("Unused assignments should be removed");
    expect(qPack.fastTargetedTestCommand).toBe("npx vitest run tests/parser.test.ts");

    // Coverage context pack
    const cPack = buildSurgicalContextPack({
      repoRoot: root,
      pillar: "coverage",
      targetFiles: ["src/parser.ts"],
      evidence: {
        lineCoveragePct: 40,
        uncoveredLineCount: 25,
        uncoveredLineNumbers: [10, 11, 12],
      },
      fullTestCommand: "npm test",
    });

    expect(cPack.testConventionFile).toBe("tests/parser.test.ts");
    expect(cPack.testConventionSample).toContain('import { describe, expect, it } from "vitest";');
    expect(cPack.uncoveredLineSummary).toContain("40%");

    const prompt = buildTirionPrompt({
      taskId: "dz-q-1234",
      pillar: "quality",
      riskTier: "TIER_1_GREEN",
      title: "Fix dead store",
      targetFiles: ["src/parser.ts"],
      allowedPaths: ["src/parser.ts"],
      maxDiffLines: 150,
      sonarRule: "typescript:S1854",
      sonarSeverity: "MAJOR",
      evidence: { line: 120 },
      testCommand: "npm test",
      contextPack: qPack,
      attemptNumber: 1,
    });
    expect(prompt).toContain("Pre-Loaded Surgical Context Pack");
    expect(prompt).toContain("npx vitest run tests/parser.test.ts");
  });

  it("feeds actual source lines into Omega RiskAssessorAdvisor on Tier 3 Red findings", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u2-red-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "src/auth"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "src/auth/jwt.ts"),
      [
        "export function verifyToken(token: string) {",
        '  const secret = "hardcoded-demo-secret";',
        "  return token === secret;",
        "}",
      ].join("\n"),
    );

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: root,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(root, "runs"));
      const ledger = new TokenBudgetLedger(db, {
        shiftBudgetCapUsd: 5,
        perTaskBudgetCapUsd: 1,
        maxTasksPerShift: 20,
      });

      const dedupeKey = computeTaskDedupeKey("quality", "src/auth/jwt.ts", "hardcoded-secret", "line:2");
      repo.upsertTasks([
        {
          taskId: "dz-q-red01",
          shiftId: shift.shift_id,
          dedupeKey,
          pillar: "quality",
          title: "Security Hotspot: Hardcoded secret in auth",
          targetFiles: ["src/auth/jwt.ts"],
          sonarRule: "typescript:S2068",
          sonarSeverity: "CRITICAL",
          sonarType: "SECURITY_HOTSPOT",
          evidence: { line: 2, message: "Hard-coded credentials" },
          priorityScore: 95,
        },
      ]);

      let capturedPrompt = "";
      const mockProvider: ModelProvider = {
        id: "omega-fast",
        supports: ["text"],
        async generate(req) {
          capturedPrompt = JSON.stringify(req.messages);
          return {
            content: JSON.stringify({
              summary: "Hardcoded secret in verifyToken",
              cweOrCategory: "CWE-798",
              rootCause: "Secret literal embedded in src/auth/jwt.ts:2",
              blastRadius: "Authentication bypass across all token callers",
              recommendedFixStrategy: [
                "Move secret to process.env.JWT_SECRET",
                "Use timingSafeEqual",
                "Add negative auth tests",
              ],
              suggestedPatchHint: "const secret = process.env.JWT_SECRET;",
              manualVerificationSteps: ["Rotate exposed secret", "Run auth integration suite"],
            }),
            usage: { inputTokens: 200, outputTokens: 90, totalTokens: 290 },
          };
        },
      };

      const bundle: OmegaModelBundle = {
        primaryId: "omega-fast",
        fastId: "omega-fast",
        providers: [mockProvider],
        configuredRoutes: [{ id: "omega-fast", model: "gemini-3.5-flash-lite", baseUrl: "http://mock" }],
      };

      const task = repo.getTask("dz-q-red01")!;
      const result = await runRiskAssessorAgent({
        task,
        repoRoot: root,
        repository: repo,
        eventLogger,
        ledger,
        modelBundle: bundle,
      });

      expect(result.risk.tier).toBe("TIER_3_RED");
      expect(capturedPrompt).toContain("hardcoded-demo-secret");
      expect(result.escalationAdvisory?.cweOrCategory).toBe("CWE-798");
      expect(result.escalationAdvisory?.suggestedPatchHint).toContain("process.env.JWT_SECRET");
    } finally {
      db.close();
    }
  });

  it("registers Omega Society and round-trips verified facts through verifiedMemoryView", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u2-harness-"));
    tempDirs.push(stateDir);

    const harness = await startLarkHarness(stateDir, "test-repo");
    try {
      expect(harness.society.roster().length).toBe(6);
      harness.recordVerifiedFact({
        taskId: "dz-q-001",
        summary: "Use vitest run for unit tests in this repo",
        tags: ["quality"],
      });
      const facts = harness.readVerifiedFacts(5);
      expect(facts.some((f) => f.includes("Use vitest run"))).toBe(true);
    } finally {
      await harness.stop();
    }
  });
});
