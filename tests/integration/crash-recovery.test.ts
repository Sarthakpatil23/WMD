import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";
import { GitHubPublisher } from "../../src/git/github-publisher.js";
import { createTaskWorktree } from "../../src/git/worktree-manager.js";
import { startDriftZeroHarness } from "../../src/omega/harness.js";
import { DriftZeroMemoryService } from "../../src/omega/memory.js";
import { createOmegaModelBundle } from "../../src/omega/models.js";
import { runShiftPipeline } from "../../src/omega/pipeline.js";
import { recoverShiftOnStartup } from "../../src/omega/recovery.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { HeadlessTirionRunner } from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

function createTempSandbox(): {
  baseDir: string;
  repoRoot: string;
  stateDir: string;
  runsDir: string;
} {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-phase4-"));
  tempDirs.push(baseDir);
  const repoRoot = path.join(baseDir, "target-repo");
  const stateDir = path.join(baseDir, ".driftzero");
  const runsDir = path.join(baseDir, "runs");
  fs.mkdirSync(path.join(repoRoot, "src"), { recursive: true });

  execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.email", "driftzero@example.com"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.name", "DriftZero Bot"], { cwd: repoRoot });

  fs.writeFileSync(
    path.join(repoRoot, "package.json"),
    JSON.stringify({ name: "sample-target", scripts: { test: "vitest run" } }, null, 2),
  );
  fs.writeFileSync(
    path.join(repoRoot, "src/index.ts"),
    [
      "export function greet(name: string): string { return `Hello ${name}`; }",
      "export const apiTimeout = process.env.SAMPLE_TIMEOUT_MS ?? '3000';",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(repoRoot, "README.md"),
    "# Sample Target\n\nRun `npm run legacy:lint` to check style.\n",
  );

  execFileSync("git", ["add", "."], { cwd: repoRoot });
  execFileSync("git", ["commit", "-m", "initial target commit"], { cwd: repoRoot });

  return { baseDir, repoRoot, stateDir, runsDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 4 — Omega Harness, Memory & Pull-the-Plug Crash Recovery", () => {
  it("recovers cleanly from simulated SIGKILL across FIXING & PUBLISHING with 0 duplicate PRs and 0 orphan worktrees", async () => {
    const { repoRoot, stateDir, runsDir } = createTempSandbox();
    const db = openStateDatabase(path.join(stateDir, "state.sqlite"));

    try {
      const deadPid = 999_991;
      const repo = new StateRepository(db, {
        isPidAlive: (pid) => pid !== deadPid,
      });
      const eventLogger = new ShiftEventLogger(db, runsDir);

      const shift = repo.createShift({
        repoPath: repoRoot,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/sample-target.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "Sarthakpatil23_sample-target",
        budgetCapUsd: 5.0,
      });

      // Acquire lock as dead process (simulates previous process killed via kill -9)
      repo.acquireOrRecoverLock(shift.shift_id, "shift_runner", deadPid);

      const worktreesRoot = path.join(stateDir, "worktrees");
      const wtFixing = await createTaskWorktree({
        repoRoot,
        worktreesRoot,
        taskId: "dz-q-fixing",
        pillar: "quality",
        baseBranch: "main",
      });
      const wtPublishing = await createTaskWorktree({
        repoRoot,
        worktreesRoot,
        taskId: "dz-q-publishing",
        pillar: "quality",
        baseBranch: "main",
      });

      // Dirty worktree to simulate mid-edit crash
      fs.writeFileSync(path.join(wtFixing.worktreePath, "src/index.ts"), "// half-edited crash\n");

      repo.upsertTasks([
        {
          taskId: "dz-q-fixing",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/index.ts", "S100"),
          pillar: "quality",
          title: "Fix quality issue in index.ts",
          targetFiles: ["src/index.ts"],
          evidence: {},
          priorityScore: 70,
        },
        {
          taskId: "dz-q-publishing",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/index.ts", "S200"),
          pillar: "quality",
          title: "Fix second issue already pushed before crash",
          targetFiles: ["src/index.ts"],
          evidence: {},
          priorityScore: 80,
        },
      ]);

      repo.transitionTask("dz-q-fixing", "FIXING", {
        branchName: wtFixing.branchName,
        worktreePath: wtFixing.worktreePath,
      });
      repo.recordAttemptStart({
        taskId: "dz-q-fixing",
        shiftId: shift.shift_id,
        attemptNumber: 1,
        providerUsed: "inferway",
        modelUsed: "qwen/qwen4-35b-a3b-uncensored",
      });

      repo.transitionTask("dz-q-publishing", "PUBLISHING", {
        branchName: wtPublishing.branchName,
        worktreePath: wtPublishing.worktreePath,
      });

      // Simulate truncated JSONL trailing line from SIGKILL mid-write
      eventLogger.append({
        shiftId: shift.shift_id,
        eventType: "SHIFT_STARTED",
        agentName: "Pipeline",
        payload: { pid: deadPid },
      });
      fs.appendFileSync(eventLogger.getLogFilePath(shift.shift_id), '{"broken":tru', "utf8");

      let prCreateCalls = 0;
      const mockPublisher = new GitHubPublisher({
        sleep: async () => undefined,
        exec: async (cmd, args) => {
          if (cmd === "gh" && args[1] === "list") {
            return {
              stdout: JSON.stringify([
                {
                  number: 108,
                  url: "https://github.com/Sarthakpatil23/sample-target/pull/108",
                  isDraft: false,
                  headRefOid: "deadbeef",
                },
              ]),
              stderr: "",
            };
          }
          if (cmd === "gh" && args[1] === "create") {
            prCreateCalls += 1;
          }
          return { stdout: "", stderr: "" };
        },
      });

      const recovery = await recoverShiftOnStartup({
        shiftId: shift.shift_id,
        repoRoot,
        repoSlug: "Sarthakpatil23/sample-target",
        worktreesRoot,
        repository: repo,
        eventLogger,
        publisher: mockPublisher,
        currentPid: process.pid,
      });

      expect(recovery.recoveredFromCrash).toBe(true);
      expect(recovery.previousPid).toBe(deadPid);
      expect(recovery.reconciledPrTaskIds).toEqual(["dz-q-publishing"]);
      expect(recovery.resetToPendingTaskIds).toEqual(["dz-q-fixing"]);
      expect(recovery.jsonlRepairedBytes).toBeGreaterThan(0);
      expect(recovery.crashRecoveryCount).toBe(1);
      expect(prCreateCalls).toBe(0);

      // Reconciled PR task is COMPLETED with prUrl recorded; never repeated
      const pubTask = repo.getTask("dz-q-publishing");
      expect(pubTask?.status).toBe("COMPLETED");
      expect(pubTask?.pr_number).toBe(108);
      expect(pubTask?.pr_url).toBe("https://github.com/Sarthakpatil23/sample-target/pull/108");

      // Interrupted FIXING task is reset to PENDING with boosted priority and clean worktree removal
      const fixTask = repo.getTask("dz-q-fixing");
      expect(fixTask?.status).toBe("PENDING");
      expect(fixTask?.priority_score).toBeGreaterThan(1000);
      expect(fs.existsSync(wtFixing.worktreePath)).toBe(false);
      expect(fs.existsSync(wtPublishing.worktreePath)).toBe(false);

      // Target repo main branch remains 100% pristine
      const mainStatus = execFileSync("git", ["status", "--porcelain"], {
        cwd: repoRoot,
        encoding: "utf8",
      }).trim();
      expect(mainStatus).toBe("");

      // Visible CRASH_RECOVERED marker recorded in events
      const events = eventLogger.listEvents(shift.shift_id);
      expect(events.some((e) => e.eventType === "CRASH_RECOVERED")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("runs the full 6-agent Omega pipeline: publishes verified Green PR, escalates Red hotspot untouched, and skips tampering attempt", async () => {
    const { repoRoot, stateDir, runsDir } = createTempSandbox();
    const db = openStateDatabase(path.join(stateDir, "state.sqlite"));
    const harness = await startDriftZeroHarness(stateDir, "sample-target");

    try {
      const repo = new StateRepository(db);
      const ledger = new TokenBudgetLedger(db);
      const eventLogger = new ShiftEventLogger(db, runsDir);
      const memory = new DriftZeroMemoryService(stateDir);

      // Verify trust-gated memory rejects unverified claims and recalls verified ones
      const rejectedId = await memory.recordLesson({
        repoKey: "sample-target",
        shiftId: "init",
        taskId: "t0",
        pillar: "docs",
        kind: "repo_convention",
        content: "Unverified guess",
        verified: false,
      });
      expect(rejectedId).toBeNull();

      // Verify 2-model Omega provider bundle constructs cleanly from env
      const env = loadEnv({
        source: { GEMINI_API_KEY: "AQ.fake", INFERWAY_API_KEY: "inferway_live_fake" },
      });
      const bundle = createOmegaModelBundle(env);
      expect(bundle.configuredRoutes).toHaveLength(3);

      const shift = repo.createShift({
        repoPath: repoRoot,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/sample-target.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "Sarthakpatil23_sample-target",
        budgetCapUsd: 5.0,
      });

      // Seed 3 distinct tasks: 1 Red Hotspot, 1 Green Doc Drift (passes), 1 Green Quality (attempts NOSONAR -> skipped)
      const docDedupe = computeTaskDedupeKey("docs", "README.md", "STALE_NPM_SCRIPT", "legacy:lint");
      repo.upsertTasks([
        {
          taskId: "dz-q-hotspot",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/auth/crypto.ts", "weak-crypto"),
          pillar: "quality",
          title: "Security Hotspot in crypto module",
          targetFiles: ["src/auth/crypto.ts"],
          sonarType: "SECURITY_HOTSPOT",
          sonarSeverity: "CRITICAL",
          evidence: { line: 10 },
          priorityScore: 99,
        },
        {
          taskId: "dz-d-readme",
          shiftId: shift.shift_id,
          dedupeKey: docDedupe,
          pillar: "docs",
          title: "Reconcile STALE_NPM_SCRIPT in README.md",
          targetFiles: ["README.md"],
          evidence: { kind: "STALE_NPM_SCRIPT", symbol: "legacy:lint" },
          priorityScore: 85,
        },
        {
          taskId: "dz-q-tamper",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/index.ts", "S1234"),
          pillar: "quality",
          title: "Fix code smell in src/index.ts",
          targetFiles: ["src/index.ts"],
          sonarType: "CODE_SMELL",
          sonarSeverity: "MINOR",
          evidence: { line: 1 },
          priorityScore: 70,
        },
      ]);

      // Mock headless Tirion executor: cleanly fixes README on dz-d-readme, tries forbidden NOSONAR on dz-q-tamper
      const tirionRunner = new HeadlessTirionRunner({
        executor: async (execInput) => {
          const resultIdx = execInput.args.indexOf("--result-file");
          const resultFile = resultIdx >= 0 ? execInput.args[resultIdx + 1] : undefined;

          if (execInput.label.includes("dz-d-readme")) {
            fs.writeFileSync(
              path.join(execInput.cwd, "README.md"),
              "# Sample Target\n\nConfigure `SAMPLE_TIMEOUT_MS` and run `npm run test`.\n",
            );
          } else if (execInput.label.includes("dz-q-tamper")) {
            fs.appendFileSync(path.join(execInput.cwd, "src/index.ts"), "\n// NOSONAR cheating\n");
          }

          if (resultFile) {
            fs.writeFileSync(
              resultFile,
              JSON.stringify({ session_id: "sess_mock", usage: { input_tokens: 2000, output_tokens: 200 } }),
            );
          }
          return { exitCode: 0, stdout: '{"event":"done"}\n', stderr: "", durationMs: 120 };
        },
      });

      const mockPublisher = new GitHubPublisher({
        sleep: async () => undefined,
        exec: async (cmd, args) => {
          if (cmd === "gh" && args[1] === "list") {
            return { stdout: "[]", stderr: "" };
          }
          if (cmd === "gh" && args[1] === "create") {
            return { stdout: "https://github.com/Sarthakpatil23/sample-target/pull/55\n", stderr: "" };
          }
          return { stdout: "", stderr: "" };
        },
      });

      const result = await runShiftPipeline({
        shiftId: shift.shift_id,
        repoRoot,
        repoSlug: "Sarthakpatil23/sample-target",
        repoKey: "sample-target",
        baseBranch: "main",
        stateDir,
        runsRootDir: runsDir,
        testCommand: "npm test",
        tirionTimeoutSec: 60,
        maxTaskTokens: 180_000,
        targetDurationSec: 3_600,
        repository: repo,
        ledger,
        eventLogger,
        harness,
        memory,
        tirionRunner,
        publisher: mockPublisher,
        testRunner: async () => ({ exitCode: 0, passed: 5, failed: 0, durationMs: 25, outputTail: "5 passed" }),
      });

      expect(result.finalStatus).toBe("QUEUE_EXHAUSTED");
      expect(result.tasksProcessed).toBe(3);

      // 1. Red Hotspot was escalated untouched
      expect(repo.getTask("dz-q-hotspot")?.status).toBe("ESCALATED_RED");
      expect(repo.getTask("dz-q-hotspot")?.pr_url).toBeNull();

      // 2. Green Doc Drift was fixed, verified, and PR opened
      const docTask = repo.getTask("dz-d-readme");
      expect(docTask?.status).toBe("COMPLETED");
      expect(docTask?.pr_number).toBe(55);

      // 3. Tampering attempt (NOSONAR) was rejected across both retries -> SKIPPED_FAILED
      const tamperTask = repo.getTask("dz-q-tamper");
      expect(tamperTask?.status).toBe("SKIPPED_FAILED");
      expect(tamperTask?.last_error).toContain("RULE_TAMPERING");

      // 4. Verified lessons recorded in @future-agi/omega-memory
      const recalled = await memory.recallVerifiedLessons({
        repoKey: "sample-target",
        query: "README.md docs",
      });
      expect(recalled.length).toBeGreaterThan(0);

      // 5. Incremental JSON + Markdown report written cleanly
      expect(fs.existsSync(path.join(runsDir, shift.shift_id, "morning-report.json"))).toBe(true);
      expect(fs.existsSync(path.join(runsDir, shift.shift_id, "summary.md"))).toBe(true);
    } finally {
      await harness.stop();
      db.close();
    }
  });
});
