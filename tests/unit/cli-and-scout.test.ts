import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runScoutAgent } from "../../src/agents/scout.js";
import { runVerifierAgent } from "../../src/agents/verifier.js";
import { detectGitMetadata, extractGitHubSlug, parseCliArgs, runCli } from "../../src/cli.js";
import { parseLcovContent } from "../../src/engines/coverage-scanner.js";
import { SonarQubeClient } from "../../src/engines/sonarqube-client.js";
import { DriftZeroMemoryService } from "../../src/omega/memory.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { DEFAULT_TIRION_ROUTES } from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("CLI argument parser & ScoutAgent multi-pillar discovery", () => {
  it("parses all CLI subcommands and extracts GitHub slugs from HTTPS and SSH remotes", () => {
    expect(parseCliArgs(["doctor"]).command).toBe("doctor");
    expect(parseCliArgs(["shift", "start", "--target", "/tmp/repo", "--dry-run-publish"])).toEqual({
      command: "shift:start",
      flags: { target: "/tmp/repo", "dry-run-publish": true },
    });
    expect(parseCliArgs(["shift", "resume", "--shift-id", "abc"]).command).toBe("shift:resume");
    expect(parseCliArgs(["shift", "status"]).command).toBe("shift:status");
    expect(parseCliArgs(["report", "render"]).command).toBe("report:render");
    expect(parseCliArgs([]).command).toBe("help");

    expect(extractGitHubSlug("https://github.com/Sarthakpatil23/WMD.git")).toBe("Sarthakpatil23/WMD");
    expect(extractGitHubSlug("git@github.com:Sarthakpatil23/target-oss.git")).toBe(
      "Sarthakpatil23/target-oss",
    );
  });

  it("discovers and interleaves tasks across all 3 drift pillars via ScoutAgent", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-scout-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "scout-fixture", scripts: { test: "vitest" } }),
    );
    fs.writeFileSync(path.join(root, "src/index.ts"), "export const v = process.env.UNDOC_VAR;\n");
    fs.writeFileSync(path.join(root, "README.md"), "# Fixture\nRun `npm run removed:cmd`.\n");

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const logger = new ShiftEventLogger(db, path.join(root, "runs"));
      const shift = repo.createShift({
        repoPath: root,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/scout-fixture.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "Sarthakpatil23_scout-fixture",
        budgetCapUsd: 5,
      });

      const mockSonar = new SonarQubeClient({
        token: "tok",
        organization: "sarthakpatil23",
        projectKey: "Sarthakpatil23_scout-fixture",
        fetchImpl: (async (input: string | URL | Request) => {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
          if (url.pathname === "/api/issues/search") {
            return new Response(
              JSON.stringify({
                issues: [
                  {
                    key: "I-1",
                    rule: "typescript:S3776",
                    severity: "MAJOR",
                    type: "CODE_SMELL",
                    component: "Sarthakpatil23_scout-fixture:src/index.ts",
                    line: 1,
                    message: "Reduce complexity",
                  },
                ],
              }),
              { status: 200 },
            );
          }
          if (url.pathname === "/api/hotspots/search") {
            return new Response(
              JSON.stringify({
                hotspots: [
                  {
                    key: "H-1",
                    securityCategory: "auth",
                    vulnerabilityProbability: "HIGH",
                    component: "Sarthakpatil23_scout-fixture:src/auth.ts",
                    line: 5,
                    message: "Check auth",
                    status: "TO_REVIEW",
                  },
                ],
              }),
              { status: 200 },
            );
          }
          if (url.pathname === "/api/measures/component_tree") {
            return new Response(
              JSON.stringify({
                components: [
                  {
                    key: "Sarthakpatil23_scout-fixture:src/big.ts",
                    path: "src/big.ts",
                    measures: [
                      { metric: "coverage", value: "10" },
                      { metric: "uncovered_lines", value: "30" },
                      { metric: "ncloc", value: "40" },
                    ],
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response("{}", { status: 200 });
        }) as typeof fetch,
      });

      const out = await runScoutAgent({
        shiftId: shift.shift_id,
        repoRoot: root,
        sonarClient: mockSonar,
        repository: repo,
        eventLogger: logger,
      });

      expect(out.countsByPillar.quality).toBe(2);
      expect(out.countsByPillar.coverage).toBe(1);
      expect(out.countsByPillar.docs).toBeGreaterThanOrEqual(2);
      expect(out.insertedCount).toBe(out.discoveredCount);

      // Re-running Scout must deduplicate 100% of already-discovered tasks
      const second = await runScoutAgent({
        shiftId: shift.shift_id,
        repoRoot: root,
        sonarClient: mockSonar,
        repository: repo,
        eventLogger: logger,
      });
      expect(second.insertedCount).toBe(0);
      expect(second.skippedDuplicates).toBe(out.discoveredCount);
    } finally {
      db.close();
    }
  });

  it("reads git metadata safely, runs CLI help/status/render/doctor commands, and verifies coverage gate in VerifierAgent", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-cli-"));
    tempDirs.push(root);

    // Mock .git/HEAD and .git/config
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/develop\n");
    fs.writeFileSync(
      path.join(root, ".git", "config"),
      '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/Sarthakpatil23/WMD.git\n',
    );
    const meta = detectGitMetadata(root);
    expect(meta).toEqual({
      remoteUrl: "https://github.com/Sarthakpatil23/WMD.git",
      defaultBranch: "develop",
      repoSlug: "Sarthakpatil23/WMD",
    });

    // Exercise CLI help, status, report render, and doctor cleanly against isolated temp stateDir
    const prevState = process.env.DRIFTZERO_STATE_DIR;
    const prevRuns = process.env.DRIFTZERO_RUNS_DIR;
    const stateDir = path.join(root, ".driftzero");
    const runsDir = path.join(root, "runs");
    process.env.DRIFTZERO_STATE_DIR = stateDir;
    process.env.DRIFTZERO_RUNS_DIR = runsDir;

    try {
      expect(await runCli(["help"])).toBe(0);
      expect(await runCli(["shift", "status"])).toBe(1);

      const db = openStateDatabase(path.join(stateDir, "state.sqlite"));
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: root,
        repoRemoteUrl: meta.remoteUrl,
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "Sarthakpatil23_WMD",
        budgetCapUsd: 5,
      });

      // Test VerifierAgent coverage path (positive coverage + valid AST test -> PASS, vacuous -> FAIL)
      fs.mkdirSync(path.join(root, "tests"), { recursive: true });
      fs.mkdirSync(path.join(root, "coverage"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "tests/math.test.ts"),
        'import { expect, it } from "vitest";\nimport { add } from "../src/math.js";\nit("adds", () => { expect(add(2, 3)).toBe(5); });\n',
      );
      fs.writeFileSync(
        path.join(root, "coverage/lcov.info"),
        ["SF:src/math.ts", "DA:1,1", "DA:2,1", "DA:3,1", "end_of_record"].join("\n"),
      );

      repo.upsertTasks([
        {
          taskId: "dz-c-cov1",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("coverage", "src/math.ts", "uncovered"),
          pillar: "coverage",
          title: "Add tests for math.ts",
          targetFiles: ["src/math.ts"],
          evidence: {},
          priorityScore: 80,
        },
      ]);
      repo.transitionTask("dz-c-cov1", "FIXING", {
        riskScore: 10,
        riskTier: "TIER_1_GREEN",
        allowedPaths: ["src/math.ts", "tests/**"],
        maxDiffLines: 150,
      });
      const attempt = repo.recordAttemptStart({
        taskId: "dz-c-cov1",
        shiftId: shift.shift_id,
        attemptNumber: 1,
        providerUsed: "inferway",
        modelUsed: "qwen/qwen4-35b-a3b-uncensored",
      });

      const beforeCov = parseLcovContent(
        ["SF:src/math.ts", "DA:1,1", "DA:2,0", "DA:3,0", "end_of_record"].join("\n"),
      );
      const memory = new DriftZeroMemoryService(stateDir);
      const verdict = await runVerifierAgent({
        task: repo.getTask("dz-c-cov1")!,
        attemptId: attempt.attempt_id,
        worktreePath: root,
        repoKey: "test-repo",
        tirionOutcome: {
          routeUsed: DEFAULT_TIRION_ROUTES[0]!,
          isFallback: false,
          durationMs: 100,
          parsed: {
            exitCode: 0,
            classification: "SUCCESS",
            shouldFallbackProvider: false,
            isDailyQuotaExhausted: false,
            sessionId: "sess_1",
            inputTokens: 100,
            outputTokens: 50,
            estimatedCostUsd: 0.001,
            lastMessage: "added math test",
            errorSummary: null,
          },
          promptFilePath: "",
          resultFilePath: "",
          jsonlLogPath: "",
        },
        diff: {
          unifiedDiff: "+++ b/tests/math.test.ts\n@@ -0,0 +1,2 @@\n+import { add } from '../src/math.js';\n+expect(add(2,3)).toBe(5);\n",
          changedFiles: ["tests/math.test.ts"],
          insertions: 2,
          deletions: 0,
        },
        testCommand: "npm test",
        baselineTestsPassed: 1,
        baselineCoverage: beforeCov,
        testRunner: async () => ({ exitCode: 0, passed: 2, failed: 0, durationMs: 20, outputTail: "2 passed" }),
        repository: repo,
        memory,
      });

      expect(verdict.passed).toBe(true);
      expect(verdict.antiVacuousPassed).toBe(true);
      expect(verdict.coverageDeltaPct).toBeGreaterThan(60);

      db.close();

      expect(await runCli(["shift", "status"])).toBe(0);
      expect(await runCli(["report", "render"])).toBe(0);
      expect(fs.existsSync(path.join(runsDir, shift.shift_id, "morning-report.html"))).toBe(true);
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
