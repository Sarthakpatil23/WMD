import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openStateDatabase, verifyDatabaseIntegrity } from "../../src/state/db.js";
import { repairTruncatedJsonl, ShiftEventLogger } from "../../src/state/event-log.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-phase1-"));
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

describe("StateRepository & SQLite WAL durability", () => {
  it("opens WAL database, passes integrity check, and deduplicates tasks by SHA-256 key", () => {
    const dir = createTempDir();
    const db = openStateDatabase(path.join(dir, "state.sqlite"));
    try {
      expect(verifyDatabaseIntegrity(db)).toBe(true);
      const repo = new StateRepository(db);

      const shift = repo.createShift({
        repoPath: "/tmp/target-repo",
        repoRemoteUrl: "https://github.com/example/target.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "sarthakpatil23_target",
        budgetCapUsd: 5.0,
      });

      const dedupeA = computeTaskDedupeKey("quality", "src/parser.ts", "typescript:S3776", "line:42");
      const dedupeB = computeTaskDedupeKey("coverage", "src/utils.ts", "uncovered", "lines:10-40");

      const firstBatch = repo.upsertTasks([
        {
          taskId: "dz-q-0001",
          shiftId: shift.shift_id,
          dedupeKey: dedupeA,
          pillar: "quality",
          title: "Reduce cognitive complexity in parser",
          targetFiles: ["src/parser.ts"],
          sonarRule: "typescript:S3776",
          sonarSeverity: "MAJOR",
          sonarType: "CODE_SMELL",
          evidence: { line: 42 },
          priorityScore: 80,
        },
        {
          taskId: "dz-c-0002",
          shiftId: shift.shift_id,
          dedupeKey: dedupeB,
          pillar: "coverage",
          title: "Add unit tests for utils",
          targetFiles: ["src/utils.ts"],
          evidence: { uncoveredLines: 25 },
          priorityScore: 95,
        },
      ]);
      expect(firstBatch).toEqual({ inserted: 2, skippedDuplicates: 0 });

      // Duplicate dedupeKey must be ignored atomically
      const secondBatch = repo.upsertTasks([
        {
          taskId: "dz-q-0099",
          shiftId: shift.shift_id,
          dedupeKey: dedupeA,
          pillar: "quality",
          title: "Duplicate task",
          targetFiles: ["src/parser.ts"],
          evidence: { line: 42 },
          priorityScore: 99,
        },
      ]);
      expect(secondBatch).toEqual({ inserted: 0, skippedDuplicates: 1 });

      // Highest priority pending task claimed first
      const claimed = repo.claimNextPendingTask(shift.shift_id);
      expect(claimed?.task_id).toBe("dz-c-0002");
      expect(claimed?.status).toBe("ASSESSING");
    } finally {
      db.close();
    }
  });

  it("transitions tasks atomically, records attempts, and closes interrupted attempts after crash", () => {
    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: "/tmp/repo",
        repoRemoteUrl: "https://github.com/example/repo.git",
        defaultBranch: "main",
        sonarOrg: "sarthakpatil23",
        sonarProjectKey: "sarthakpatil23_repo",
        budgetCapUsd: 5.0,
      });

      repo.upsertTasks([
        {
          taskId: "dz-q-0001",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/a.ts", "S100"),
          pillar: "quality",
          title: "Fix smell in a.ts",
          targetFiles: ["src/a.ts"],
          evidence: {},
          priorityScore: 70,
        },
      ]);

      repo.claimNextPendingTask(shift.shift_id);
      const fixing = repo.transitionTask("dz-q-0001", "FIXING", {
        riskScore: 20,
        riskTier: "TIER_1_GREEN",
        allowedPaths: ["src/a.ts"],
        maxDiffLines: 150,
        branchName: "driftzero/quality/dz-q-0001",
        worktreePath: "/tmp/.driftzero/worktrees/dz-q-0001",
      });
      expect(fixing.status).toBe("FIXING");
      expect(fixing.risk_tier).toBe("TIER_1_GREEN");

      const attempt = repo.recordAttemptStart({
        taskId: "dz-q-0001",
        shiftId: shift.shift_id,
        attemptNumber: 1,
        providerUsed: "inferway",
        modelUsed: "qwen/qwen4-35b-a3b-uncensored",
      });
      expect(attempt.ended_at).toBeNull();

      // Simulate SIGKILL recovery
      const inFlight = repo.getInFlightTasks(shift.shift_id);
      expect(inFlight).toHaveLength(1);
      expect(repo.closeInterruptedAttempts("dz-q-0001")).toBe(1);
      expect(repo.incrementCrashRecoveryCount(shift.shift_id)).toBe(1);

      const snapshot = repo.getShiftSnapshot(shift.shift_id);
      expect(snapshot.shift.crash_recovery_count).toBe(1);
      expect(snapshot.attempts[0]?.failed_stage).toBe("CRASH_INTERRUPTED");
      expect(snapshot.attempts[0]?.verdict_passed).toBe(0);
    } finally {
      db.close();
    }
  });

  it("blocks duplicate live runner locks and takes over stale dead-PID locks", () => {
    const db = openStateDatabase(":memory:");
    try {
      const alivePids = new Set<number>([1001, 2002]);
      const repo = new StateRepository(db, {
        isPidAlive: (pid) => alivePids.has(pid),
      });

      const shift = repo.createShift({
        repoPath: "/tmp/repo",
        repoRemoteUrl: "https://github.com/example/repo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "proj",
        budgetCapUsd: 5,
      });

      const first = repo.acquireOrRecoverLock(shift.shift_id, "shift_runner", 1001);
      expect(first).toEqual({
        acquired: true,
        recoveredFromCrash: false,
        previousPid: null,
        activeOwnerPid: 1001,
      });

      // Live PID 1001 blocks PID 2002
      const blocked = repo.acquireOrRecoverLock(shift.shift_id, "shift_runner", 2002);
      expect(blocked.acquired).toBe(false);
      expect(blocked.activeOwnerPid).toBe(1001);

      // PID 1001 dies abruptly (SIGKILL) -> PID 2002 recovers lock
      alivePids.delete(1001);
      const recovered = repo.acquireOrRecoverLock(shift.shift_id, "shift_runner", 2002);
      expect(recovered).toEqual({
        acquired: true,
        recoveredFromCrash: true,
        previousPid: 1001,
        activeOwnerPid: 2002,
      });

      repo.releaseLock("shift_runner", 2002);
    } finally {
      db.close();
    }
  });
});

describe("ShiftEventLogger & JSONL crash repair", () => {
  it("redacts secrets in dual-written SQLite + JSONL logs and repairs truncated trailing lines", () => {
    const dir = createTempDir();
    const db = openStateDatabase(path.join(dir, "state.sqlite"));
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: "/tmp/repo",
        repoRemoteUrl: "https://github.com/example/repo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "proj",
        budgetCapUsd: 5,
      });

      const logger = new ShiftEventLogger(db, path.join(dir, "runs"));
      const evt = logger.append({
        shiftId: shift.shift_id,
        eventType: "SHIFT_STARTED",
        agentName: "Pipeline",
        payload: {
          note: `leaked ${"gho_"}ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 and ${"inferway_live_"}1234567890abcdefghijklmnop`,
        },
      });

      expect(String(evt.payload.note)).toContain("[REDACTED:github_token]");
      expect(String(evt.payload.note)).toContain("[REDACTED:inferway_key]");
      expect(String(evt.payload.note)).not.toContain("gho_ABC");

      // Simulate mid-write SIGKILL leaving corrupt trailing bytes
      const logPath = logger.getLogFilePath(shift.shift_id);
      fs.appendFileSync(logPath, '{"eventId":999,"truncated":true', "utf8");

      const repaired = repairTruncatedJsonl(logPath);
      expect(repaired.repaired).toBe(true);
      expect(repaired.validLines).toBe(1);
      expect(repaired.trimmedBytes).toBeGreaterThan(0);

      const finalLines = fs.readFileSync(logPath, "utf8").trim().split("\n");
      expect(finalLines).toHaveLength(1);
      expect(() => JSON.parse(finalLines[0] ?? "")).not.toThrow();
    } finally {
      db.close();
    }
  });
});
