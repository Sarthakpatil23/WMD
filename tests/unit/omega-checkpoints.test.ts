import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitHubPublisher } from "../../src/git/github-publisher.js";
import { startLarkHarness } from "../../src/omega/harness.js";
import { LarkMemoryService } from "../../src/omega/memory.js";
import { runShiftPipeline } from "../../src/omega/pipeline.js";
import { renderMorningStandupHtml } from "../../src/report/html-renderer.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { StateRepository } from "../../src/state/repository.js";
import { HeadlessTirionRunner } from "../../src/tirion/runner.js";

function createMinimalGitRepo(rootDir: string): string {
  const repoRoot = path.join(rootDir, "repo");
  fs.mkdirSync(repoRoot, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoRoot });
  fs.writeFileSync(path.join(repoRoot, "README.md"), "# Demo\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: repoRoot });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoRoot });
  return repoRoot;
}

describe("Omega Workflow Checkpoints & End-of-Shift Morning Report Timing", () => {
  it("persists sync Omega workflow checkpoints across harness restarts", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-omega-cp-"));
    const stateDir = path.join(dir, ".lark");
    const shiftId = "cp-shift-101";

    const h1 = await startLarkHarness(stateDir, "sample-repo");
    try {
      const cp1 = await h1.recordCheckpoint({
        shiftId,
        stage: "scout",
        phase: "after_superstep",
        completedStages: ["scout"],
        nextStages: ["assess"],
        state: { discovered: 12 },
      });
      expect(cp1.superstep).toBe(1);
      expect(cp1.checkpointId).toBe(`${shiftId}:cp:1`);

      const cp2 = await h1.recordCheckpoint({
        shiftId,
        stage: "task_loop",
        phase: "after_superstep",
        completedStages: ["scout", "assess", "task_loop"],
        nextStages: ["task_loop", "report"],
        state: { tasksFixed: 3, pending: 9 },
      });
      expect(cp2.superstep).toBe(2);
      const omegaFiles = fs.readdirSync(h1.rootDir);
      expect(omegaFiles.some((f) => f.startsWith("workflow-runs.json"))).toBe(true);
    } finally {
      await h1.stop();
    }

    // Re-open a fresh harness instance (simulating post-SIGKILL process restart)
    const h2 = await startLarkHarness(stateDir, "sample-repo");
    try {
      const latest = await h2.getLatestCheckpoint(shiftId);
      expect(latest).toBeDefined();
      expect(latest!.checkpointId).toBe(`${shiftId}:cp:2`);
      expect(latest!.superstep).toBe(2);
      expect(latest!.state.tasksFixed).toBe(3);

      const history = await h2.listCheckpointHistory(shiftId, 10);
      expect(history.length).toBe(2);
      expect(history[0]!.checkpointId).toBe(`${shiftId}:cp:2`);
      expect(history[1]!.checkpointId).toBe(`${shiftId}:cp:1`);

      // Next checkpoint after restart increments monotonically to superstep 3
      const cp3 = await h2.recordCheckpoint({
        shiftId,
        stage: "report",
        phase: "finished",
        completedStages: ["scout", "assess", "task_loop", "report"],
        nextStages: [],
        state: { finalStatus: "COMPLETED" },
      });
      expect(cp3.superstep).toBe(3);
      expect(cp3.status).toBe("succeeded");
    } finally {
      await h2.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("defers morning-report.html until shift ends or is interrupted, while writing Omega checkpoints", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-end-report-"));
    const repoRoot = createMinimalGitRepo(dir);
    const stateDir = path.join(dir, ".lark");
    const runsDir = path.join(dir, "runs");
    const db = openStateDatabase(path.join(stateDir, "state.sqlite"));

    const harness = await startLarkHarness(stateDir, "demo-repo");
    try {
      const repo = new StateRepository(db);
      const ledger = new TokenBudgetLedger(db);
      const eventLogger = new ShiftEventLogger(db, runsDir);
      const memory = new LarkMemoryService(stateDir);
      const publisher = new GitHubPublisher();
      const tirionRunner = new HeadlessTirionRunner({
        routes: [],
        executor: harness.createTirionExecutor(),
      });

      const shift = repo.createShift({
        repoPath: repoRoot,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });

      // Seed 1 pending task so maxTasksToProcess=0 with keepShiftRunningOnLimit=true stops in RUNNING state
      repo.upsertTasks([
        {
          taskId: "dz-d-cp1",
          shiftId: shift.shift_id,
          dedupeKey: "k".repeat(64),
          pillar: "docs",
          title: "Fix broken README link",
          targetFiles: ["README.md"],
          evidence: {},
          priorityScore: 50,
        },
      ]);

      let htmlRenderCalls = 0;
      const countingRenderer = (payload: Parameters<typeof renderMorningStandupHtml>[0]): string => {
        htmlRenderCalls += 1;
        return renderMorningStandupHtml(payload);
      };

      // 1. Partial run that keeps shift RUNNING -> should NOT render morning-report.html yet,
      //    but MUST save Omega workflow checkpoints.
      const partialRes = await runShiftPipeline({
        shiftId: shift.shift_id,
        repoRoot,
        repoSlug: "Sarthakpatil23/demo",
        repoKey: "demo",
        baseBranch: "main",
        stateDir,
        runsRootDir: runsDir,
        testCommand: "true",
        tirionTimeoutSec: 30,
        maxTaskTokens: 50_000,
        targetDurationSec: 3600,
        maxTasksToProcess: 0,
        keepShiftRunningOnLimit: true,
        skipInitialScout: true,
        autoAssessPending: false,
        dryRunPublish: true,
        repository: repo,
        ledger,
        eventLogger,
        harness,
        memory,
        tirionRunner,
        publisher,
        htmlRenderer: countingRenderer,
      });

      expect(partialRes.finalStatus).toBe("RUNNING");
      expect(htmlRenderCalls).toBe(0);
      expect(fs.existsSync(path.join(runsDir, shift.shift_id, "morning-report.html"))).toBe(false);
      expect(partialRes.checkpointsWritten).toBeGreaterThanOrEqual(1);
      expect(partialRes.latestCheckpointId).not.toBeNull();

      // 2. Interrupted run (abortSignal aborted) -> MUST resume from prior Omega checkpoint,
      //    record terminal checkpoint, and generate morning-report.html exactly once!
      const abortController = new AbortController();
      abortController.abort();

      const interruptedRes = await runShiftPipeline({
        shiftId: shift.shift_id,
        repoRoot,
        repoSlug: "Sarthakpatil23/demo",
        repoKey: "demo",
        baseBranch: "main",
        stateDir,
        runsRootDir: runsDir,
        testCommand: "true",
        tirionTimeoutSec: 30,
        maxTaskTokens: 50_000,
        targetDurationSec: 3600,
        skipInitialScout: true,
        autoAssessPending: false,
        dryRunPublish: true,
        repository: repo,
        ledger,
        eventLogger,
        harness,
        memory,
        tirionRunner,
        publisher,
        htmlRenderer: countingRenderer,
        abortSignal: abortController.signal,
      });

      expect(interruptedRes.finalStatus).toBe("INTERRUPTED");
      expect(interruptedRes.resumedFromCheckpointId).toBe(partialRes.latestCheckpointId);
      expect(htmlRenderCalls).toBe(1);
      expect(fs.existsSync(path.join(runsDir, shift.shift_id, "morning-report.html"))).toBe(true);
      expect(
        eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "OMEGA_CHECKPOINT"),
      ).toBe(true);
    } finally {
      await harness.stop();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
