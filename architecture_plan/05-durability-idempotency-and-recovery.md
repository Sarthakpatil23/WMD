# 05 — Durability, Idempotency & Pull-the-Plug (`SIGKILL`) Recovery Spec

> **Judge-Proof Mandate:** Top finalists will have their DriftZero process abruptly terminated mid-task (`SIGKILL` / `Ctrl+C` / terminal closed) by the judging panel on the judges' own machine. On restart, DriftZero **must** clean up half-finished state, **never** repeat completed tasks, **never** open duplicate PRs, **never** leave dirty branches/worktrees, and record a visible `CRASH_RECOVERED` event.

---

## 1. Shift & Task Finite State Machine

Every task progresses strictly forward through persisted SQLite states — there are **zero** in-memory-only transitions:

```mermaid
stateDiagram-v2
    [*] --> PENDING : Scout discovers & deduplicates
    PENDING --> ASSESSING : RiskAssessor claims task
    ASSESSING --> ESCALATED_RED : Tier 3 Red (No code touched)
    ASSESSING --> WORKTREE_READY : Tier 1 Green / Tier 2 Yellow\nWorktree + branch created

    WORKTREE_READY --> FIXING : Fixer launches Headless Tirion
    FIXING --> VERIFYING : Tirion exits 0
    FIXING --> RETRY_WAIT : Tirion timeout / failed\n(attempt < 2)
    FIXING --> SKIPPED_FAILED : Tirion failed\n(attempt >= 2)

    VERIFYING --> PUBLISHING : Closed 4-Stage Gate PASS
    VERIFYING --> RETRY_WAIT : Gate FAIL (attempt < 2)\nStore failureDiagnostics
    VERIFYING --> SKIPPED_FAILED : Gate FAIL (attempt >= 2)

    RETRY_WAIT --> WORKTREE_READY : Reset worktree to clean base\nIncrement attempt_count

    PUBLISHING --> COMPLETED : Idempotent push + PR created\n(or existing PR reconciled)\nWorktree pruned

    COMPLETED --> [*]
    ESCALATED_RED --> [*]
    SKIPPED_FAILED --> [*]
```

### Non-Terminal ("In-Flight") States Vulnerable to `SIGKILL`
If the process dies abruptly while any task is in one of `{ASSESSING, WORKTREE_READY, FIXING, VERIFYING, RETRY_WAIT, PUBLISHING}`, the **Startup Crash Recovery Engine** intercepts it deterministically before the main shift loop claims a single new task.

---

## 2. Authoritative SQLite WAL Schema (`.driftzero/state.sqlite`)

SQLite is opened on every startup with strict durability pragmas:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

### Full DDL (`src/state/db.ts`)

```sql
CREATE TABLE IF NOT EXISTS shifts (
  shift_id              TEXT PRIMARY KEY,          -- UUID v4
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
  target_duration_sec   INTEGER NOT NULL DEFAULT 21600, -- 6 hours
  started_at            TEXT NOT NULL,             -- ISO-8601 UTC
  last_heartbeat_at     TEXT NOT NULL,
  ended_at              TEXT,
  baseline_metrics_json TEXT,                      -- Before SonarQube + coverage snapshot
  final_metrics_json    TEXT                       -- After SonarQube + coverage snapshot
);

CREATE TABLE IF NOT EXISTS tasks (
  task_id               TEXT PRIMARY KEY,          -- e.g. "dz-q-0001"
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  dedupe_key            TEXT NOT NULL,             -- SHA-256 hex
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
  branch_name           TEXT,                      -- "driftzero/<pillar>/<task_id>"
  worktree_path         TEXT,
  commit_sha            TEXT,
  pr_number             INTEGER,
  pr_url                TEXT,
  pr_is_draft           INTEGER DEFAULT 0,
  escalation_json       TEXT,                      -- Populated for TIER_3_RED
  last_error            TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  completed_at          TEXT,
  UNIQUE(shift_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_tasks_shift_status ON tasks(shift_id, status, priority_score DESC);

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
  diff_insertions       INTEGER DEFAULT 0,
  diff_deletions        INTEGER DEFAULT 0,
  verdict_passed        INTEGER,                   -- NULL=in-flight, 0=fail, 1=pass
  failed_stage          TEXT,
  diagnostics_json      TEXT,
  started_at            TEXT NOT NULL,
  ended_at              TEXT,
  UNIQUE(task_id, attempt_number)
);

CREATE TABLE IF NOT EXISTS llm_ledger (
  entry_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  task_id               TEXT,
  agent_name            TEXT NOT NULL,             -- Scout|RiskAssessor|Fixer|Verifier|Reporter
  provider              TEXT NOT NULL,             -- google|inferway|custom
  model                 TEXT NOT NULL,
  input_tokens          INTEGER NOT NULL,
  output_tokens         INTEGER NOT NULL,
  reasoning_tokens      INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd    REAL NOT NULL,
  latency_ms            INTEGER NOT NULL,
  is_fallback           INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_events (
  event_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id              TEXT NOT NULL REFERENCES shifts(shift_id),
  task_id               TEXT,
  event_type            TEXT NOT NULL,             -- SHIFT_STARTED, CRASH_RECOVERED, HANDOFF,
                                                   -- PROVIDER_FALLBACK, PR_OPENED, TASK_SKIPPED, ...
  agent_name            TEXT NOT NULL,
  payload_json          TEXT NOT NULL,
  created_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS active_locks (
  lock_name             TEXT PRIMARY KEY,          -- "shift_runner"
  shift_id              TEXT NOT NULL,
  pid                   INTEGER NOT NULL,
  hostname              TEXT NOT NULL,
  acquired_at           TEXT NOT NULL,
  heartbeat_at          TEXT NOT NULL
);
```

---

## 3. Atomic Write Protocol & Dual Persistence Sync

1. **Database Transactions:** Every state transition wraps `(UPDATE tasks + INSERT shift_events + UPDATE shifts.last_heartbeat_at)` in a single `db.transaction(() => { ... })()` block. Either the whole transition commits to WAL with `synchronous=FULL` or none of it does.
2. **Append-Only JSONL Log (`runs/<shift-id>/shift-log.jsonl`):** Every event written to `shift_events` is simultaneously appended as a single UTF-8 JSON line (`\n`-terminated) with `fs.appendFileSync`. On restart after crash, if the last line of `shift-log.jsonl` is truncated/invalid JSON (mid-write `SIGKILL`), startup recovery truncates only the incomplete trailing bytes and reconciles against `shift_events` in SQLite.
3. **Atomic Report Writes (`morning-report.json`, `morning-report.html`, `summary.md`):** Never overwrite in place. Always write to `<file>.tmp.<pid>`, call `fs.fsyncSync(fd)`, close, and execute atomic POSIX `fs.renameSync(tmpPath, finalPath)`. Even if `SIGKILL` hits mid-render, the previous valid dashboard remains 100% intact!
4. **Omega Harness Receipts (`.driftzero/omega/`):** All governed commands (`tirion`, `npm test`, `sonar-scanner`) and promoted memory facts persist automatically via Omega's hash-chained `memory/events.jsonl` and `promotion/decisions.jsonl`.

---

## 4. Startup Crash-Recovery & Orphan Reaper Protocol

Whenever `driftzero shift resume` (or `driftzero shift start` detecting an existing `RUNNING` shift) boots, it runs **`recoverShiftOnStartup()`** *before* executing any agent:

### Step 1: Single-Instance Stale Lock Check
- Read `active_locks` for `lock_name = 'shift_runner'`.
- If a PID is recorded:
  - Test process liveness via `process.kill(pid, 0)`.
  - If **alive**: refuse to start a duplicate runner (`Another DriftZero shift process (PID <pid>) is already running`).
  - If **dead (`ESRCH`)**: previous process died abruptly! Flag `recoveredFromCrash = true`, increment `shifts.crash_recovery_count`, and acquire lock with current `process.pid`.

### Step 2: Reconcile Every Non-Terminal ("In-Flight") Task
Query all tasks where `status IN ('ASSESSING','WORKTREE_READY','FIXING','VERIFYING','RETRY_WAIT','PUBLISHING')`:

- **Case A — `status === 'PUBLISHING'` (Most Critical for Duplicate-PR Prevention!):**
  1. Check remote GitHub for an existing PR matching `head = driftzero/<pillar>/<task_id>`:
     ```bash
     gh pr list --repo <owner/repo> --head "driftzero/<pillar>/<task_id>" --state all --json number,url,isDraft,headRefOid
     ```
  2. **If PR ALREADY exists on GitHub:** Record `pr_number`, `pr_url`, `pr_is_draft`, transition task directly to **`COMPLETED`**, prune local worktree, log `CRASH_RECOVERED` (`action: "RECONCILED_EXISTING_PR"`). **Zero duplicate PRs!**
  3. **If remote branch exists with our commit, but NO PR yet:** Open the PR idempotently from that branch, mark **`COMPLETED`**, prune worktree.
  4. **If neither remote branch nor PR exists (killed before push):** If local worktree still has a clean verified commit matching `commit_sha`, re-push and open PR; otherwise cleanly reset task to `PENDING` (after pruning worktree) so it runs cleanly from scratch.

- **Case B — `status IN ('ASSESSING', 'WORKTREE_READY', 'FIXING', 'VERIFYING', 'RETRY_WAIT')`:**
  1. Kill any orphaned child `tirion` / `vitest` process whose `cwd` points inside `.driftzero/worktrees/<task_id>`.
  2. Remove the orphaned worktree forcefully (`git worktree remove --force <path>`) and delete the unpushed local branch (`git branch -D driftzero/<pillar>/<task_id>` if not on remote).
  3. Close any open `task_attempts` row with `ended_at = NOW()`, `failed_stage = 'CRASH_INTERRUPTED'`, `verdict_passed = 0`.
  4. **Do NOT penalize `attempt_count`** for a `SIGKILL` interruption — reset task back to `PENDING` (or `RETRY_WAIT` if Attempt 1 had already legitimately failed before the crash), preserving its original `priority_score + 1000` so it resumes immediately as the very next task!

### Step 3: Global Git Worktree & Lock Orphan Sweep
- Run `git worktree prune` inside the target repository.
- Scan `.driftzero/worktrees/` for any leftover directories not tied to an active task and remove them.
- Remove stale `.git/index.lock` if owned by a dead process (`fuser`/mtime check) so git commands never deadlock on restart.

### Step 4: Emit Visible `CRASH_RECOVERED` Timeline Marker
- Insert a `CRASH_RECOVERED` event into `shift_events` and `runs/<shift-id>/shift-log.jsonl` containing: `previousPid`, `interruptedTaskId`, `interruptedStage`, `worktreesPruned`, `prsReconciled`, `resumedAt`.
- Immediately regenerate `morning-report.html` so the crash-recovery marker is visibly pinned on the shift timeline.

---

## 5. Millisecond-by-Millisecond `SIGKILL` Crash Proof Table

| Exact Millisecond of `SIGKILL` | State on Disk at Crash | What Happens on Restart | Guaranteed Invariant |
| :--- | :--- | :--- | :--- |
| **During `Scout` discovery** | Partial/0 tasks committed (atomic SQLite batch TX) | Re-runs `Scout`; `UNIQUE(shift_id, dedupe_key)` ignores any already-inserted tasks | Zero duplicate tasks |
| **Mid `RiskAssessor` scoring** | Task in `ASSESSING` | Reverts to `PENDING`, re-scores deterministically | Identical risk score & tier |
| **Mid `git worktree add`** | Partial folder in `.driftzero/worktrees/`, task in `ASSESSING`/`WORKTREE_READY` | `git worktree remove --force` + `git worktree prune` + `rm -rf` stray dir; task resets to `PENDING` | Target repo `main` 100% clean |
| **Mid Headless Tirion code edit** | Partial uncommitted edits inside isolated worktree, task in `FIXING` | Orphaned worktree destroyed, local unpushed branch deleted, open attempt marked `CRASH_INTERRUPTED`, task resumes from clean base without burning retry | Zero half-edited code or corrupted `main` |
| **Mid `Verifier` test/Sonar run** | Task in `VERIFYING`, worktree has Tirion's edits | Worktree cleaned, task resets cleanly (or re-verifies if commit SHA saved), no unverified PR ever opened | Zero unverified PRs |
| **After `git push`, BEFORE `gh pr create`** | Task in `PUBLISHING`, remote branch exists, no PR on GitHub | Startup checks `gh pr list --head <branch>` (none found), sees remote branch exists, creates PR cleanly, marks `COMPLETED` | Exactly 1 PR opened |
| **After `gh pr create`, BEFORE SQLite `UPDATE COMPLETED`** | Task in `PUBLISHING`, PR **already exists** on GitHub, SQLite still says `PUBLISHING` | Startup checks `gh pr list --head <branch>` → **finds existing PR**, backfills `pr_url` into SQLite, marks `COMPLETED`, prunes worktree | **Zero duplicate PRs** |
| **After SQLite `COMPLETED`, BEFORE `Reporter` HTML write** | Task `COMPLETED` in SQLite, `morning-report.html` is 1 task behind (previous atomic version intact) | Startup immediately runs `Reporter.render()` from SQLite, catching dashboard up before next task | Zero corrupted HTML; never repeats completed task |
| **Mid `morning-report.html.tmp` write** | Incomplete `.tmp.<pid>` file; previous `morning-report.html` untouched | Orphan `.tmp.*` removed; fresh atomic write + `fsync` + `rename` succeeds | Always valid standalone HTML |
