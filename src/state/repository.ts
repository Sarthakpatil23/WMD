import crypto from "node:crypto";
import os from "node:os";
import type { DriftPillar, RiskTier } from "../config/policy.js";
import type { LarkDatabase } from "./db.js";

export type ShiftStatus =
  | "RUNNING"
  | "COMPLETED"
  | "BUDGET_CAPPED"
  | "QUEUE_EXHAUSTED"
  | "CIRCUIT_OPEN"
  | "INTERRUPTED";

export type TaskStatus =
  | "PENDING"
  | "ASSESSING"
  | "WORKTREE_READY"
  | "FIXING"
  | "VERIFYING"
  | "RETRY_WAIT"
  | "PUBLISHING"
  | "COMPLETED"
  | "ESCALATED_RED"
  | "SKIPPED_FAILED";

export const IN_FLIGHT_TASK_STATUSES: ReadonlyArray<TaskStatus> = [
  "ASSESSING",
  "WORKTREE_READY",
  "FIXING",
  "VERIFYING",
  "RETRY_WAIT",
  "PUBLISHING",
];

export interface ShiftRow {
  readonly shift_id: string;
  readonly repo_path: string;
  readonly repo_remote_url: string;
  readonly default_branch: string;
  readonly sonar_org: string;
  readonly sonar_project_key: string;
  readonly status: ShiftStatus;
  readonly budget_cap_usd: number;
  readonly total_spend_usd: number;
  readonly total_input_tokens: number;
  readonly total_output_tokens: number;
  readonly crash_recovery_count: number;
  readonly target_duration_sec: number;
  readonly started_at: string;
  readonly last_heartbeat_at: string;
  readonly ended_at: string | null;
  readonly baseline_metrics_json: string | null;
  readonly final_metrics_json: string | null;
}

export interface TaskRow {
  readonly task_id: string;
  readonly shift_id: string;
  readonly dedupe_key: string;
  readonly pillar: DriftPillar;
  readonly title: string;
  readonly status: TaskStatus;
  readonly risk_score: number | null;
  readonly risk_tier: RiskTier | null;
  readonly risk_factors_json: string | null;
  readonly target_files_json: string;
  readonly allowed_paths_json: string | null;
  readonly max_diff_lines: number | null;
  readonly sonar_key: string | null;
  readonly sonar_rule: string | null;
  readonly sonar_severity: string | null;
  readonly sonar_type: string | null;
  readonly evidence_json: string;
  readonly priority_score: number;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly branch_name: string | null;
  readonly worktree_path: string | null;
  readonly commit_sha: string | null;
  readonly pr_number: number | null;
  readonly pr_url: string | null;
  readonly pr_is_draft: number;
  readonly escalation_json: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

export interface TaskAttemptRow {
  readonly attempt_id: string;
  readonly task_id: string;
  readonly shift_id: string;
  readonly attempt_number: number;
  readonly provider_used: string;
  readonly model_used: string;
  readonly tirion_session_id: string | null;
  readonly exit_code: number | null;
  readonly duration_ms: number | null;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly estimated_cost_usd: number;
  readonly diff_insertions: number;
  readonly diff_deletions: number;
  readonly verdict_passed: number | null;
  readonly failed_stage: string | null;
  readonly diagnostics_json: string | null;
  readonly critic_score: number | null;
  readonly critic_verdict: string | null;
  readonly diff_text: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
}

export interface CreateShiftInput {
  readonly shiftId?: string;
  readonly repoPath: string;
  readonly repoRemoteUrl: string;
  readonly defaultBranch: string;
  readonly sonarOrg: string;
  readonly sonarProjectKey: string;
  readonly budgetCapUsd: number;
  readonly targetDurationSec?: number;
  readonly baselineMetrics?: Record<string, unknown>;
}

export interface UpsertTaskInput {
  readonly taskId: string;
  readonly shiftId: string;
  readonly dedupeKey: string;
  readonly pillar: DriftPillar;
  readonly title: string;
  readonly targetFiles: ReadonlyArray<string>;
  readonly sonarKey?: string | null;
  readonly sonarRule?: string | null;
  readonly sonarSeverity?: string | null;
  readonly sonarType?: string | null;
  readonly evidence: Record<string, unknown>;
  readonly priorityScore: number;
  readonly maxAttempts?: number;
}

export interface TaskTransitionPatch {
  readonly riskScore?: number | null;
  readonly riskTier?: RiskTier | null;
  readonly riskFactors?: ReadonlyArray<Record<string, unknown>> | null;
  readonly allowedPaths?: ReadonlyArray<string> | null;
  readonly maxDiffLines?: number | null;
  readonly priorityScore?: number;
  readonly attemptCount?: number;
  readonly branchName?: string | null;
  readonly worktreePath?: string | null;
  readonly commitSha?: string | null;
  readonly prNumber?: number | null;
  readonly prUrl?: string | null;
  readonly prIsDraft?: boolean;
  readonly escalation?: Record<string, unknown> | null;
  readonly lastError?: string | null;
  readonly completedAt?: string | null;
}

export interface RecordAttemptInput {
  readonly attemptId?: string;
  readonly taskId: string;
  readonly shiftId: string;
  readonly attemptNumber: number;
  readonly providerUsed: string;
  readonly modelUsed: string;
  readonly tirionSessionId?: string | null;
}

export interface CompleteAttemptInput {
  readonly attemptId: string;
  readonly tirionSessionId?: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number;
  readonly diffInsertions?: number;
  readonly diffDeletions?: number;
  readonly verdictPassed: boolean;
  readonly failedStage?: string | null;
  readonly diagnostics?: ReadonlyArray<string>;
  readonly criticScore?: number | null;
  readonly criticVerdict?: string | null;
  readonly diffText?: string | null;
}

export interface LockAcquisitionResult {
  readonly acquired: boolean;
  readonly recoveredFromCrash: boolean;
  readonly previousPid: number | null;
  readonly activeOwnerPid: number | null;
}

export interface ShiftSnapshot {
  readonly shift: ShiftRow;
  readonly tasks: ReadonlyArray<TaskRow>;
  readonly attempts: ReadonlyArray<TaskAttemptRow>;
}

function defaultIsPidAlive(pid: number): boolean {
  if (pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function computeTaskDedupeKey(
  pillar: DriftPillar,
  filePath: string,
  ruleOrSymbol: string,
  anchor = "",
): string {
  const normalized = [
    pillar,
    filePath.replaceAll("\\", "/").trim().toLowerCase(),
    ruleOrSymbol.trim().toLowerCase(),
    anchor.trim().toLowerCase(),
  ].join("|");
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

export class StateRepository {
  private readonly db: LarkDatabase;
  private readonly now: () => string;
  private readonly isPidAlive: (pid: number) => boolean;

  constructor(
    db: LarkDatabase,
    options: { now?: () => string; isPidAlive?: (pid: number) => boolean } = {},
  ) {
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  }

  createShift(input: CreateShiftInput): ShiftRow {
    const shiftId = input.shiftId ?? crypto.randomUUID();
    const timestamp = this.now();
    this.db
      .prepare(
        `INSERT INTO shifts (
          shift_id, repo_path, repo_remote_url, default_branch,
          sonar_org, sonar_project_key, status, budget_cap_usd,
          target_duration_sec, started_at, last_heartbeat_at, baseline_metrics_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?, ?)`,
      )
      .run(
        shiftId,
        input.repoPath,
        input.repoRemoteUrl,
        input.defaultBranch,
        input.sonarOrg,
        input.sonarProjectKey,
        input.budgetCapUsd,
        input.targetDurationSec ?? 21_600,
        timestamp,
        timestamp,
        input.baselineMetrics ? JSON.stringify(input.baselineMetrics) : null,
      );

    return this.getShiftOrThrow(shiftId);
  }

  getShift(shiftId: string): ShiftRow | undefined {
    return this.db
      .prepare("SELECT * FROM shifts WHERE shift_id = ?")
      .get(shiftId) as ShiftRow | undefined;
  }

  getShiftOrThrow(shiftId: string): ShiftRow {
    const row = this.getShift(shiftId);
    if (!row) {
      throw new Error(`Shift not found: ${shiftId}`);
    }
    return row;
  }

  getLatestRunningShift(): ShiftRow | undefined {
    return this.db
      .prepare("SELECT * FROM shifts WHERE status = 'RUNNING' ORDER BY started_at DESC LIMIT 1")
      .get() as ShiftRow | undefined;
  }

  getLatestShift(): ShiftRow | undefined {
    return (
      this.getLatestRunningShift() ??
      (this.db
        .prepare("SELECT * FROM shifts ORDER BY started_at DESC LIMIT 1")
        .get() as ShiftRow | undefined)
    );
  }

  getUnassessedPendingTasks(shiftId: string): ReadonlyArray<TaskRow> {
    return this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE shift_id = ? AND status = 'PENDING' AND risk_tier IS NULL
         ORDER BY priority_score DESC, created_at ASC`,
      )
      .all(shiftId) as TaskRow[];
  }

  listPendingTasks(shiftId: string): ReadonlyArray<TaskRow> {
    return this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE shift_id = ? AND status = 'PENDING'
         ORDER BY
           CASE risk_tier
             WHEN 'TIER_1_GREEN' THEN 1
             WHEN 'TIER_2_YELLOW' THEN 2
             WHEN 'TIER_3_RED' THEN 3
             ELSE 4
           END ASC,
           priority_score DESC,
           created_at ASC`,
      )
      .all(shiftId) as TaskRow[];
  }

  updateShiftStatus(
    shiftId: string,
    status: ShiftStatus,
    finalMetrics?: Record<string, unknown>,
  ): ShiftRow {
    const timestamp = this.now();
    const endedAt = status === "RUNNING" ? null : timestamp;
    this.db
      .prepare(
        `UPDATE shifts
         SET status = ?,
             last_heartbeat_at = ?,
             ended_at = COALESCE(?, ended_at),
             final_metrics_json = COALESCE(?, final_metrics_json)
         WHERE shift_id = ?`,
      )
      .run(
        status,
        timestamp,
        endedAt,
        finalMetrics ? JSON.stringify(finalMetrics) : null,
        shiftId,
      );
    return this.getShiftOrThrow(shiftId);
  }

  setShiftBaselineMetrics(shiftId: string, metrics: Record<string, unknown>): void {
    this.db
      .prepare("UPDATE shifts SET baseline_metrics_json = ?, last_heartbeat_at = ? WHERE shift_id = ?")
      .run(JSON.stringify(metrics), this.now(), shiftId);
  }

  incrementCrashRecoveryCount(shiftId: string): number {
    this.db
      .prepare(
        `UPDATE shifts
         SET crash_recovery_count = crash_recovery_count + 1,
             last_heartbeat_at = ?
         WHERE shift_id = ?`,
      )
      .run(this.now(), shiftId);
    return this.getShiftOrThrow(shiftId).crash_recovery_count;
  }

  upsertTasks(candidates: ReadonlyArray<UpsertTaskInput>): { inserted: number; skippedDuplicates: number } {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO tasks (
        task_id, shift_id, dedupe_key, pillar, title, status,
        target_files_json, sonar_key, sonar_rule, sonar_severity, sonar_type,
        evidence_json, priority_score, max_attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const timestamp = this.now();
    let inserted = 0;
    let skippedDuplicates = 0;

    const runBatch = this.db.transaction((items: ReadonlyArray<UpsertTaskInput>) => {
      for (const item of items) {
        const result = stmt.run(
          item.taskId,
          item.shiftId,
          item.dedupeKey,
          item.pillar,
          item.title,
          JSON.stringify(item.targetFiles),
          item.sonarKey ?? null,
          item.sonarRule ?? null,
          item.sonarSeverity ?? null,
          item.sonarType ?? null,
          JSON.stringify(item.evidence),
          item.priorityScore,
          item.maxAttempts ?? 2,
          timestamp,
          timestamp,
        );
        if (result.changes > 0) {
          inserted += 1;
        } else {
          skippedDuplicates += 1;
        }
      }
    });

    runBatch(candidates);
    return { inserted, skippedDuplicates };
  }

  getTask(taskId: string): TaskRow | undefined {
    return this.db
      .prepare("SELECT * FROM tasks WHERE task_id = ?")
      .get(taskId) as TaskRow | undefined;
  }

  claimNextPendingTask(
    shiftId: string,
    options?: {
      readonly pillar?: DriftPillar;
      readonly taskId?: string;
      readonly excludedTaskIds?: ReadonlySet<string>;
    },
  ): TaskRow | undefined {
    const claimTx = this.db.transaction((): TaskRow | undefined => {
      const whereParts = ["shift_id = ?", "status = 'PENDING'"];
      const params: Array<string> = [shiftId];

      if (options?.pillar) {
        whereParts.push("pillar = ?");
        params.push(options.pillar);
      }
      if (options?.taskId) {
        whereParts.push("task_id = ?");
        params.push(options.taskId);
      }

      const candidates = this.db
        .prepare(
          `SELECT * FROM tasks
           WHERE ${whereParts.join(" AND ")}
           ORDER BY
             CASE risk_tier
               WHEN 'TIER_1_GREEN' THEN 1
               WHEN 'TIER_2_YELLOW' THEN 2
               WHEN 'TIER_3_RED' THEN 3
               ELSE 4
             END ASC,
             priority_score DESC,
             created_at ASC`,
        )
        .all(...params) as TaskRow[];

      const excluded = options?.excludedTaskIds;
      const next = excluded && excluded.size > 0
        ? candidates.find((row) => !excluded.has(row.task_id))
        : candidates[0];

      if (!next) {
        return undefined;
      }

      const timestamp = this.now();
      this.db
        .prepare("UPDATE tasks SET status = 'ASSESSING', updated_at = ? WHERE task_id = ?")
        .run(timestamp, next.task_id);
      this.db
        .prepare("UPDATE shifts SET last_heartbeat_at = ? WHERE shift_id = ?")
        .run(timestamp, shiftId);

      return this.getTask(next.task_id);
    });

    return claimTx();
  }

  getInFlightTasks(shiftId: string): ReadonlyArray<TaskRow> {
    const placeholders = IN_FLIGHT_TASK_STATUSES.map(() => "?").join(", ");
    return this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE shift_id = ? AND status IN (${placeholders})
         ORDER BY updated_at ASC`,
      )
      .all(shiftId, ...IN_FLIGHT_TASK_STATUSES) as TaskRow[];
  }

  transitionTask(taskId: string, nextStatus: TaskStatus, patch: TaskTransitionPatch = {}): TaskRow {
    const tx = this.db.transaction((): TaskRow => {
      const current = this.getTask(taskId);
      if (!current) {
        throw new Error(`Task not found: ${taskId}`);
      }

      const timestamp = this.now();
      const isTerminal =
        nextStatus === "COMPLETED" ||
        nextStatus === "ESCALATED_RED" ||
        nextStatus === "SKIPPED_FAILED";
      const completedAt = patch.completedAt !== undefined
        ? patch.completedAt
        : (isTerminal ? timestamp : current.completed_at);

      this.db
        .prepare(
          `UPDATE tasks SET
            status = ?,
            risk_score = ?,
            risk_tier = ?,
            risk_factors_json = ?,
            allowed_paths_json = ?,
            max_diff_lines = ?,
            priority_score = ?,
            attempt_count = ?,
            branch_name = ?,
            worktree_path = ?,
            commit_sha = ?,
            pr_number = ?,
            pr_url = ?,
            pr_is_draft = ?,
            escalation_json = ?,
            last_error = ?,
            updated_at = ?,
            completed_at = ?
           WHERE task_id = ?`,
        )
        .run(
          nextStatus,
          patch.riskScore !== undefined ? patch.riskScore : current.risk_score,
          patch.riskTier !== undefined ? patch.riskTier : current.risk_tier,
          patch.riskFactors !== undefined
            ? (patch.riskFactors ? JSON.stringify(patch.riskFactors) : null)
            : current.risk_factors_json,
          patch.allowedPaths !== undefined
            ? (patch.allowedPaths ? JSON.stringify(patch.allowedPaths) : null)
            : current.allowed_paths_json,
          patch.maxDiffLines !== undefined ? patch.maxDiffLines : current.max_diff_lines,
          patch.priorityScore !== undefined ? patch.priorityScore : current.priority_score,
          patch.attemptCount !== undefined ? patch.attemptCount : current.attempt_count,
          patch.branchName !== undefined ? patch.branchName : current.branch_name,
          patch.worktreePath !== undefined ? patch.worktreePath : current.worktree_path,
          patch.commitSha !== undefined ? patch.commitSha : current.commit_sha,
          patch.prNumber !== undefined ? patch.prNumber : current.pr_number,
          patch.prUrl !== undefined ? patch.prUrl : current.pr_url,
          patch.prIsDraft !== undefined ? Number(patch.prIsDraft) : current.pr_is_draft,
          patch.escalation !== undefined
            ? (patch.escalation ? JSON.stringify(patch.escalation) : null)
            : current.escalation_json,
          patch.lastError !== undefined ? patch.lastError : current.last_error,
          timestamp,
          completedAt,
          taskId,
        );

      this.db
        .prepare("UPDATE shifts SET last_heartbeat_at = ? WHERE shift_id = ?")
        .run(timestamp, current.shift_id);

      return this.getTask(taskId) as TaskRow;
    });

    return tx();
  }

  recordAttemptStart(input: RecordAttemptInput): TaskAttemptRow {
    const attemptId = input.attemptId ?? crypto.randomUUID();
    const timestamp = this.now();
    this.db
      .prepare(
        `INSERT INTO task_attempts (
          attempt_id, task_id, shift_id, attempt_number,
          provider_used, model_used, tirion_session_id, started_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attemptId,
        input.taskId,
        input.shiftId,
        input.attemptNumber,
        input.providerUsed,
        input.modelUsed,
        input.tirionSessionId ?? null,
        timestamp,
      );

    return this.db
      .prepare("SELECT * FROM task_attempts WHERE attempt_id = ?")
      .get(attemptId) as TaskAttemptRow;
  }

  completeAttempt(input: CompleteAttemptInput): TaskAttemptRow {
    const timestamp = this.now();
    this.db
      .prepare(
        `UPDATE task_attempts SET
          tirion_session_id = COALESCE(?, tirion_session_id),
          exit_code = ?,
          duration_ms = ?,
          input_tokens = ?,
          output_tokens = ?,
          estimated_cost_usd = ?,
          diff_insertions = ?,
          diff_deletions = ?,
          verdict_passed = ?,
          failed_stage = ?,
          diagnostics_json = ?,
          critic_score = ?,
          critic_verdict = ?,
          diff_text = ?,
          ended_at = ?
         WHERE attempt_id = ?`,
      )
      .run(
        input.tirionSessionId ?? null,
        input.exitCode,
        input.durationMs,
        input.inputTokens,
        input.outputTokens,
        input.estimatedCostUsd,
        input.diffInsertions ?? 0,
        input.diffDeletions ?? 0,
        Number(input.verdictPassed),
        input.failedStage ?? null,
        input.diagnostics ? JSON.stringify(input.diagnostics) : null,
        input.criticScore ?? null,
        input.criticVerdict ?? null,
        input.diffText ? input.diffText.slice(0, 24_000) : null,
        timestamp,
        input.attemptId,
      );

    return this.db
      .prepare("SELECT * FROM task_attempts WHERE attempt_id = ?")
      .get(input.attemptId) as TaskAttemptRow;
  }

  closeInterruptedAttempts(taskId: string): number {
    const result = this.db
      .prepare(
        `UPDATE task_attempts
         SET verdict_passed = 0,
             failed_stage = 'CRASH_INTERRUPTED',
             ended_at = ?
         WHERE task_id = ? AND ended_at IS NULL`,
      )
      .run(this.now(), taskId);
    return result.changes;
  }

  acquireOrRecoverLock(
    shiftId: string,
    lockName = "shift_runner",
    pid = process.pid,
  ): LockAcquisitionResult {
    const tx = this.db.transaction((): LockAcquisitionResult => {
      const existing = this.db
        .prepare("SELECT * FROM active_locks WHERE lock_name = ?")
        .get(lockName) as { pid: number; shift_id: string } | undefined;

      const timestamp = this.now();
      const host = os.hostname();

      if (existing && existing.pid !== pid && this.isPidAlive(existing.pid)) {
        return {
          acquired: false,
          recoveredFromCrash: false,
          previousPid: existing.pid,
          activeOwnerPid: existing.pid,
        };
      }

      const recoveredFromCrash = Boolean(existing && existing.pid !== pid);
      this.db
        .prepare(
          `INSERT INTO active_locks (lock_name, shift_id, pid, hostname, acquired_at, heartbeat_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(lock_name) DO UPDATE SET
             shift_id = excluded.shift_id,
             pid = excluded.pid,
             hostname = excluded.hostname,
             acquired_at = excluded.acquired_at,
             heartbeat_at = excluded.heartbeat_at`,
        )
        .run(lockName, shiftId, pid, host, timestamp, timestamp);

      return {
        acquired: true,
        recoveredFromCrash,
        previousPid: existing ? existing.pid : null,
        activeOwnerPid: pid,
      };
    });

    return tx();
  }

  releaseLock(lockName = "shift_runner", pid = process.pid): void {
    this.db
      .prepare("DELETE FROM active_locks WHERE lock_name = ? AND pid = ?")
      .run(lockName, pid);
  }

  getShiftSnapshot(shiftId: string): ShiftSnapshot {
    const shift = this.getShiftOrThrow(shiftId);
    const tasks = this.db
      .prepare("SELECT * FROM tasks WHERE shift_id = ? ORDER BY created_at ASC")
      .all(shiftId) as TaskRow[];
    const attempts = this.db
      .prepare("SELECT * FROM task_attempts WHERE shift_id = ? ORDER BY started_at ASC")
      .all(shiftId) as TaskAttemptRow[];
    return { shift, tasks, attempts };
  }
}
