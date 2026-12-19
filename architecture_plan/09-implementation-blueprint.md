# 09 — Step-by-Step Implementation Blueprint (Dec 19–23 Schedule)

This document converts the architecture into a **dependency-ordered, zero-ambiguity build sequence** mapped to the exact hackathon deadline (**December 23, 2026 at 11:59 PM IST**), with mandatory **Tirion build checkpoints**, **Vitest coverage gates**, and **SonarQube Cloud Quality Gate** verification at every milestone.

> **Mandatory Hackathon Rule Reminder (Sonar 25 pts):** DriftZero's application code under `src/` and `tests/` must be **built with Tirion**. Use `architecture_plan/` as the exact input specifications when prompting Tirion inside `/home/sarthak/WMD` (`tirion` CLI or desktop), committing cleanly after every phase.

---

## 1. Timeline Overview (Dec 19 Night → Dec 23 Submission)

| Window | Milestone | Exit Gate |
| :--- | :--- | :--- |
| **Dec 19 Night (Tonight)** | **Phase 0 & Phase 1:** Repo hygiene (`LICENSE`), target OSS repo fork + baseline Sonar scan, Config + SQLite WAL + Ledger + Event Log | `npm run typecheck && npm test` green; SQLite crash-atomicity unit tests pass |
| **Dec 20 Morning** | **Phase 2:** Deterministic Discovery & Safety Engines (SonarQube client, Coverage scanner, Doc-Drift analyzer, Risk engine, Diff hygiene, Anti-Vacuous Test Auditor) | 100% unit-tested deterministic engines (`>= 85%` coverage on `src/engines/`) |
| **Dec 20 Afternoon** | **Phase 3:** Isolated Git Worktree Manager, Idempotent GitHub Publisher, Headless Tirion Runner & Parser | Live single-task Tirion smoke run in worktree + diff-hygiene pass |
| **Dec 20 Night** | **Phase 4:** Omega Multi-Agent Pipeline (`defineHarness`, `SqliteMemoryStore`, 6 Agents, 2-Model Router, Startup Crash Recovery Engine) | Automated `SIGKILL` integration test passes with 0 duplicate PRs & 0 dirty `main` |
| **Dec 21 Morning** | **Phase 5:** Standalone Interactive Morning Standup Dashboard (`morning-report.html` / `.json` / `summary.md`) + `cli.ts` + `scripts/run-overnight.sh` | Dashboard renders real fixture data offline; **first SonarQube Cloud scan of `Sarthakpatil23_WMD` PASSES Quality Gate** |
| **Dec 21 Afternoon** | **Phase 6:** 15-Minute Live Pre-Flight Stress Test + Real `kill -9` Pull-the-Plug Drill on forked target repo | Drill passes all 6 pass criteria in Doc 08; fix any edge cases discovered |
| **Dec 21 11:30 PM – Dec 22 6:30 AM IST** | **Phase 7:** Authentic **6+ Hour Continuous Unattended Overnight Shift** (crosses 5:30 AM IST Inferway reset) | Authentic `runs/<shift-id>/` logs + real PRs + Morning Standup Dashboard committed |
| **Dec 22 Daytime (Buffer)** | **Phase 8:** Inspect overnight results, re-run 6h shift ONLY if needed (Dec 22 night buffer), polish `README.md`, run final SonarQube Cloud scan on `Sarthakpatil23_WMD` | `main` Quality Gate **PASS** (unmodified rules), `0` secrets, `0` npm vulnerabilities |
| **Dec 23 Daytime (Submit by 11:59 PM IST)** | **Phase 9:** Record ≤3-min demo video, publish X & LinkedIn posts tagging Sonar + Future AGI + WeMakeDevs, star Omega repo, submit official form | All deliverables verified & submitted ≥ 4 hours before deadline |

---

## 2. Sequenced Build Phases (Build With Tirion!)

### Phase 1 — Core Config, SQLite WAL State Store, Ledger & Event Log
**Files to create (using Tirion referencing Docs 02, 05, 07):**
1. `LICENSE` (MIT license)
2. `src/config/env.ts` — Zod-validated loader for `.env` (supports both default Google+Inferway 2-model setup and judge custom BYOK overrides).
3. `src/config/policy.ts` — Blast-radius sensitive path regexes, protected config paths, forbidden suppression regexes, secret scanner patterns, default model pricing table.
4. `src/state/db.ts` — `better-sqlite3` WAL connection (`synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`) + idempotent schema migration DDL from Doc 05.
5. `src/state/repository.ts` — Atomic transactional state transitions (`createShift`, `upsertTasks`, `claimNextTask`, `transitionTask`, `recordAttempt`, `acquireOrRecoverLock`, `getShiftSnapshot`).
6. `src/state/ledger.ts` — Real-time token & USD spend recorder (`recordLlmUsage`, `checkBudgetAvailable`, `getCostBreakdown`).
7. `src/state/event-log.ts` — Dual-write structured logger (SQLite `shift_events` + append-only redacted `runs/<shift-id>/shift-log.jsonl` + crash-truncated-line repair).

**Phase 1 Verification Gate:**
- `tests/unit/state-repository.test.ts` (deduplication, atomic transitions, stale-PID lock takeover)
- `tests/unit/ledger.test.ts` (hard budget cap trigger, per-pillar & per-model aggregation)
- Command: `npm run typecheck && npm run test`

---

### Phase 2 — Deterministic Discovery, Risk & Verification Engines (0 LLM Tokens)
**Files to create (using Tirion referencing Docs 03, 04, 07):**
1. `src/engines/sonarqube-client.ts` — SonarQube Cloud REST API client (`sonarcloud.io/api/*`) + `sonar-scanner` wrapper + CE task poller.
2. `src/engines/coverage-scanner.ts` — Extracts uncovered files from SonarQube `component_tree` and parses `lcov.info` / `coverage-summary.json` deltas.
3. `src/engines/doc-drift-analyzer.ts` — 4 deterministic extractors (npm scripts, env vars, CLI flags, TS exported symbols) compared against `README.md` and `docs/**/*.md` + relative Markdown link verifier.
4. `src/engines/risk-engine.ts` — Pure deterministic 0–100 Blast-Radius scorer + Hard Redline Tier 3 overrides + fan-in caller counter.
5. `src/engines/diff-hygiene.ts` — Parses `git diff --unified=0 HEAD` added lines for diff-size caps, allowed-path enforcement, secret patterns, protected configs, and rule-tampering (`NOSONAR`, `eslint-disable`, `@ts-ignore`, `.skip`).
6. `src/engines/test-quality-audit.ts` — TypeScript Compiler API AST auditor rejecting vacuous tests, tautologies, empty tests, skipped tests, and missing target imports.

**Phase 2 Verification Gate:**
- `tests/unit/risk-engine.test.ts` (tests Green/Yellow/Red scoring + auth/hotspot hard redlines)
- `tests/unit/diff-hygiene.test.ts` (blocks `NOSONAR`, `eslint-disable`, `gho_` token, `sonar-project.properties` edit, >150 lines)
- `tests/unit/test-quality-audit.test.ts` (rejects `expect(true).toBe(true)`, `.skip`, missing import; accepts real unit test)
- `tests/unit/doc-drift-analyzer.test.ts` (detects stale npm script, missing env var, renamed CLI flag on fixture repo)
- Command: `npm run typecheck && npm run test:coverage`

---

### Phase 3 — Isolated Git Worktrees, Idempotent GitHub Publisher & Headless Tirion Runner
**Files to create (using Tirion referencing Docs 04, 05):**
1. `src/git/worktree-manager.ts` — `createTaskWorktree`, `resetTaskWorktree`, `removeTaskWorktree`, `pruneOrphanWorktrees`, `getWorktreeDiff`, `commitWorktreeChanges`, plus read-only `node_modules` symlink helper.
2. `src/git/github-publisher.ts` — Idempotent `findExistingPrByBranch`, `pushBranchWithRetry`, `createOrReconcilePr` via `gh` CLI (strictly never pushes to `main`, never auto-merges).
3. `src/tirion/prompt-builder.ts` — Builds the 5-section constrained prompt per pillar (Quality / Coverage / Docs) + verified memory lessons + Attempt 2 failure feedback injector.
4. `src/tirion/parser.ts` — Parses Tirion `--result-file` JSON, `--format jsonl` stream events, and classifies exit codes (`0/1/2/3/75/130/143`).
5. `src/tirion/runner.ts` — Invokes headless `tirion` via Omega's `harness.runGovernedCommand(...)` with automatic 3-tier provider fallback (`Inferway Qwen4 → Inferway Qwen3.8 → Google Gemini 3 Flash`) and circuit breaker state.

**Phase 3 Verification Gate:**
- `tests/unit/tirion-parser.test.ts` (all exit codes, fallback trigger classification, token/cost extraction)
- `tests/integration/worktree-manager.test.ts` (real temporary git repo: create worktree, dirty it, destroy it, assert `main` untouched)

---

### Phase 4 — Omega Multi-Agent Pipeline, Memory & Crash Recovery Engine
**Files to create (using Tirion referencing Docs 03, 05):**
1. `src/omega/models.ts` — Configures `chatCompletionsModel` + `withModelFallbacks` + `withModelRateLimit` (Google Gemini 3 Flash → Gemini 3.5 Flash-Lite → Inferway Qwen3.8, or judge BYOK override).
2. `src/omega/harness.ts` — Boots `@future-agi/omega-sdk` `defineHarness({ name: "driftzero-nightshift", rootDir: ".driftzero/omega", sandbox: "local" })`.
3. `src/omega/memory.ts` — Wires `@future-agi/omega-memory` `SqliteMemoryStore` + `harness.defineMemoryView({ id: "verified-repo-facts", includeUnverified: false })` + post-verification lesson promotion.
4. `src/agents/scout.ts`, `src/agents/risk-assessor.ts`, `src/agents/fixer.ts`, `src/agents/verifier.ts`, `src/agents/publisher.ts`, `src/agents/reporter.ts` — All 6 scoped Omega agents with strict Zod contracts and `createHandoffReceipt`.
5. `src/omega/recovery.ts` — Implements `recoverShiftOnStartup()` (stale PID check, `PUBLISHING` GitHub PR reconciliation, in-flight worktree cleanup, `CRASH_RECOVERED` timeline event).
6. `src/omega/pipeline.ts` — Main durable overnight shift loop connecting recovery → Scout → per-task agent handoffs → incremental Reporter → clean termination.

**Phase 4 Verification Gate:**
- `tests/integration/crash-recovery.test.ts` — Simulates abrupt crash in `FIXING`, `VERIFYING`, and `PUBLISHING` (with pre-existing remote PR mock), runs `recoverShiftOnStartup()`, asserts **0 duplicate tasks, 0 duplicate PRs, 0 orphaned worktrees, and visible `CRASH_RECOVERED` event**.

---

### Phase 5 — Morning Standup Dashboard, CLI & Overnight Scripts
**Files to create (using Tirion referencing Docs 06, 08):**
1. `src/report/schema.ts` — Strict Zod `MorningReportSchema`.
2. `src/report/html-renderer.ts` — Self-contained zero-CDN single-file HTML/CSS/JS dashboard generator (Executive Before/After Scorecard, Green/Yellow/Red/Skipped tabs, interactive 6h timeline with `CRASH_RECOVERED` pins, inline SVG Cost-per-Verified-Fix & model charts, one-click Copy Standup Markdown button) + atomic `.tmp → fsync → rename` writer.
3. `src/cli.ts` — Commands: `doctor`, `shift start`, `shift resume`, `shift status`, `report render`.
4. `scripts/run-overnight.sh` — `systemd-inhibit` overnight runner script.
5. `scripts/crash-drill.sh` — Automated 15-minute live `SIGKILL` drill helper.

**Phase 5 Verification Gate:**
- `tests/unit/html-renderer.test.ts` (valid HTML output, XSS escaping of `</script>`, all 4 risk tabs & `CRASH_RECOVERED` pin rendered).
- Run `npm run test:coverage` + `sonar-scanner` on `Sarthakpatil23_WMD` → **Verify SonarQube Cloud Quality Gate = PASS**!

---

### Phases 6–9 — Live Drill, 6-Hour Shift, Quality Gate & Submission
1. **Phase 6 (Dec 21 Afternoon):** Run 15-minute live pre-flight + real `kill -9` pull-the-plug drill on the forked target OSS repo (Doc 08 §3).
2. **Phase 7 (Dec 21 11:30 PM IST):** Run the authentic **6+ hour unattended overnight shift** via `scripts/run-overnight.sh`. Commit `runs/<shift-id>/` artifacts (verified secret-free!).
3. **Phase 8 (Dec 22):** Write complete, reproducible `README.md` with architecture diagram, setup steps, pull-the-plug reproduction steps, and link to `runs/<shift-id>/morning-report.html`. Run final `npm run typecheck && npm run test:coverage && sonar-scanner` → confirm **green SonarQube Cloud Quality Gate** on `main` (`Sarthakpatil23_WMD`).
4. **Phase 9 (Dec 23):**
   - Star **Future AGI Omega** on GitHub (Apple HomeView raffle).
   - Record **≤ 3-minute demo video** following the shot list below.
   - Publish **X + LinkedIn** showcase posts tagging Sonar, Future AGI, and WeMakeDevs (Keychron keyboard bonus).
   - Submit hackathon entry before **Dec 23, 2026, 11:59 PM IST**.

---

## 3. ≤ 3-Minute Demo Video Shot List (10 Rubric Points)

| Timestamp | Segment | What Judges Must See Clearly on Screen |
| :---: | :--- | :--- |
| **0:00 – 0:25** | **Hook & Problem** | DriftZero's 1-line pitch: *"Zero quality, coverage, and doc drift overnight — without reckless AI changes."* Show the 3 pillars + Green/Yellow/Red trust model. |
| **0:25 – 0:55** | **Tirion + SonarQube MCP** | Show DriftZero built with Tirion + `tirion mcp show sonarqube --probe` (19 live tools) + real SonarQube Cloud issues & `Sarthakpatil23_WMD` green Quality Gate. |
| **0:55 – 1:35** | **Live Omega Crew + Headless Tirion** | Show live terminal stream of Omega agents (`Scout → RiskAssessor → Fixer invoking Headless Tirion in isolated worktree → Verifier → Publisher`) opening a real verified PR on the forked OSS repo. |
| **1:35 – 2:15** | **Live Pull-the-Plug (`SIGKILL`) Recovery** | While Task #2 is mid-edit in `FIXING`, execute `kill -9` on camera! Show target `main` is completely clean (`git status`), run `driftzero shift resume`, and show the `CRASH_RECOVERED` event pruning the orphan worktree and resuming with **0 duplicate PRs**. |
| **2:15 – 2:55** | **Morning Standup Dashboard (Bonus Prize)** | Open `runs/<shift-id>/morning-report.html` from the real 6+ hour shift: Before/After Sonar scorecard, Green Ready PRs, Yellow Draft PRs, Red Untouched Security Hotspots, Skipped diagnostics, 6h crash-recovery timeline, and Cost-per-Verified-Fix ledger. |
