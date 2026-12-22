import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shifts (
  shift_id              TEXT PRIMARY KEY,
  repo_path             TEXT NOT NULL,
  repo_remote_url       TEXT NOT NULL,
  default_branch        TEXT NOT NULL,
  sonar_org             TEXT NOT NULL,
  sonar_project_key     TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN (
                          'RUNNING','COMPLETED','BUDGET_CAPPED',
                          'QUEUE_EXHAUSTED','CIRCUIT_OPEN','INTERRUPTED'
                        )),
  budget_cap_usd        REAL NOT NULL,
  total_spend_usd       REAL NOT NULL DEFAULT 0.0,
  total_input_tokens    INTEGER NOT NULL DEFAULT 0,
  total_output_tokens   INTEGER NOT NULL DEFAULT 0,
  crash_recovery_count  INTEGER NOT NULL DEFAULT 0,
  target_duration_sec   INTEGER NOT NULL DEFAULT 21600,
  started_at            TEXT NOT NULL,
  last_heartbeat_at     TEXT NOT NULL,
  ended_at              TEXT,
  baseline_metrics_json TEXT,
  final_metrics_json    TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  task_id               TEXT PRIMARY KEY,
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  dedupe_key            TEXT NOT NULL,
  pillar                TEXT NOT NULL CHECK (pillar IN ('quality','coverage','docs')),
  title                 TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN (
                          'PENDING','ASSESSING','WORKTREE_READY','FIXING',
                          'VERIFYING','RETRY_WAIT','PUBLISHING',
                          'COMPLETED','ESCALATED_RED','SKIPPED_FAILED'
                        )),
  risk_score            INTEGER,
  risk_tier             TEXT CHECK (risk_tier IN ('TIER_1_GREEN','TIER_2_YELLOW','TIER_3_RED')),
  risk_factors_json     TEXT,
  target_files_json     TEXT NOT NULL,
  allowed_paths_json    TEXT,
  max_diff_lines        INTEGER,
  sonar_key             TEXT,
  sonar_rule            TEXT,
  sonar_severity        TEXT,
  sonar_type            TEXT,
  evidence_json         TEXT NOT NULL,
  priority_score        REAL NOT NULL,
  attempt_count         INTEGER NOT NULL DEFAULT 0,
  max_attempts          INTEGER NOT NULL DEFAULT 2,
  branch_name           TEXT,
  worktree_path         TEXT,
  commit_sha            TEXT,
  pr_number             INTEGER,
  pr_url                TEXT,
  pr_is_draft           INTEGER NOT NULL DEFAULT 0,
  escalation_json       TEXT,
  last_error            TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  completed_at          TEXT,
  UNIQUE(shift_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_tasks_shift_status
  ON tasks(shift_id, status, priority_score DESC);

CREATE TABLE IF NOT EXISTS task_attempts (
  attempt_id            TEXT PRIMARY KEY,
  task_id               TEXT NOT NULL REFERENCES tasks(task_id),
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  attempt_number        INTEGER NOT NULL,
  provider_used         TEXT NOT NULL,
  model_used            TEXT NOT NULL,
  tirion_session_id     TEXT,
  exit_code             INTEGER,
  duration_ms           INTEGER,
  input_tokens          INTEGER NOT NULL DEFAULT 0,
  output_tokens         INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd    REAL NOT NULL DEFAULT 0.0,
  diff_insertions       INTEGER NOT NULL DEFAULT 0,
  diff_deletions        INTEGER NOT NULL DEFAULT 0,
  verdict_passed        INTEGER,
  failed_stage          TEXT,
  diagnostics_json      TEXT,
  critic_score          INTEGER,
  critic_verdict        TEXT,
  diff_text             TEXT,
  started_at            TEXT NOT NULL,
  ended_at              TEXT,
  UNIQUE(task_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS llm_ledger (
  entry_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  task_id               TEXT,
  agent_name            TEXT NOT NULL,
  provider              TEXT NOT NULL,
  model                 TEXT NOT NULL,
  input_tokens          INTEGER NOT NULL,
  output_tokens         INTEGER NOT NULL,
  reasoning_tokens      INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd    REAL NOT NULL,
  actual_cost_usd       REAL NOT NULL DEFAULT 0.0,
  latency_ms            INTEGER NOT NULL,
  is_fallback           INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_ledger_shift
  ON llm_ledger(shift_id, created_at);

CREATE TABLE IF NOT EXISTS shift_events (
  event_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  task_id               TEXT,
  event_type            TEXT NOT NULL,
  agent_name            TEXT NOT NULL,
  payload_json          TEXT NOT NULL,
  created_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shift_events_shift
  ON shift_events(shift_id, event_id);

CREATE TABLE IF NOT EXISTS active_locks (
  lock_name             TEXT PRIMARY KEY,
  shift_id              TEXT NOT NULL,
  pid                   INTEGER NOT NULL,
  hostname              TEXT NOT NULL,
  acquired_at           TEXT NOT NULL,
  heartbeat_at          TEXT NOT NULL
);
`;

export type LarkDatabase = Database.Database;
export type DriftZeroDatabase = LarkDatabase;

export function openStateDatabase(dbPath: string): LarkDatabase {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA_SQL);
  ensureTaskAttemptV2Columns(db);
  return db;
}

function ensureTaskAttemptV2Columns(db: LarkDatabase): void {
  const columns = db
    .prepare("PRAGMA table_info(task_attempts)")
    .all() as Array<{ name: string }>;
  const existing = new Set(columns.map((col) => col.name));

  if (!existing.has("critic_score")) {
    db.exec("ALTER TABLE task_attempts ADD COLUMN critic_score INTEGER");
  }
  if (!existing.has("critic_verdict")) {
    db.exec("ALTER TABLE task_attempts ADD COLUMN critic_verdict TEXT");
  }
  if (!existing.has("diff_text")) {
    db.exec("ALTER TABLE task_attempts ADD COLUMN diff_text TEXT");
  }
}

export function verifyDatabaseIntegrity(db: LarkDatabase): boolean {
  const row = db.pragma("integrity_check", { simple: true });
  return row === "ok";
}
