# Lark — Trust-First Autonomous Overnight Repository Maintainer

> **Core Stack:** **Tirion CLI** · **SonarQube Cloud** · **Future AGI Omega (`@future-agi/omega-*` v1.5.0)** · **SQLite WAL** · **Isolated Git Worktrees**
>
> **Core Promise:** *Eliminate quality drift, test coverage drift, and documentation drift while your team sleeps — without ever making reckless, unverified, or secret-leaking changes.*

![Lark — Overnight Repo Maintainer Architecture](./assets/lark-architecture.png)

---

## Quick Start

### Prerequisites
- **Node.js `>= 22.18.0`**
- **Tirion CLI** (`tirion`) configured with your provider profile(s)
- **GitHub CLI** (`gh`) authenticated for PR creation (`GITHUB_TOKEN`)
- **SonarScanner CLI** (`sonar-scanner`) + SonarQube Cloud credentials (`SONAR_TOKEN`, `SONAR_ORG`)

### Setup & First Run
```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables (never commit .env)
cp .env.example .env

# 3. Verify binaries, API keys, SonarCloud config, and SQLite WAL integrity
npm run dev -- doctor

# 4. Typecheck, build, and run all 25 test suites (88 tests)
npm run typecheck && npm run build && npm test

# 5. Launch an autonomous Night Shift on any GitHub repo or local path
npm run dev -- nightshift https://github.com/owner/repo --max-tasks 3 --dry-run
```

Inside **Tirion CLI** or **Tirion Desktop**, you can also run the modular slash commands directly from this workspace:
`/scout <repo>` → `/assess` → `/fix` → `/standup` → `/nightshift <repo>` → `/dz-status`.

---

## Table of Contents

1. [What Lark Is & The Problem It Solves](#1-what-lark-is--the-problem-it-solves)
2. [High-Level System Architecture & End-to-End Flow](#2-high-level-system-architecture--end-to-end-flow)
3. [The Agent Roster: How Many Agents & What Each One Does](#3-the-agent-roster-how-many-agents--what-each-one-does)
   - [Agent 1: ScoutAgent (+ ScoutCritic)](#agent-1-scoutagent--scoutcritic)
   - [Agent 2: RiskAssessorAgent (+ RiskAssessorAdvisor)](#agent-2-riskassessoragent--riskassessoradvisor)
   - [Agent 3: FixerAgent (FixerOrchestrator + Headless Tirion)](#agent-3-fixeragent-fixerorchestrator--headless-tirion)
   - [Agent 4: VerifierAgent (5-Stage Gate + AdversarialCodeCritic)](#agent-4-verifieragent-5-stage-gate--adversarialcodecritic)
   - [Agent 5: PublisherAgent (+ PublisherAuthor)](#agent-5-publisheragent--publisherauthor)
   - [Agent 6: ReporterAgent (+ StandupSynthesizer)](#agent-6-reporteragent--standupsynthesizer)
   - [Infrastructure Worker: CrashRecovery Engine](#infrastructure-worker-crashrecovery-engine)
4. [Sponsor Tools Integration & How They Make Lark Better](#4-sponsor-tools-integration--how-they-make-lark-better)
   - [Sponsor 1: Sonar (Tirion CLI, SonarQube Cloud, SonarScanner, SonarQube MCP)](#sponsor-1-sonar-tirion-cli-sonarqube-cloud-sonarscanner-sonarqube-mcp)
   - [Sponsor 2: Future AGI Omega (`omega-core`, `omega-sdk`, `omega-memory`)](#sponsor-2-future-agi-omega-omega-core-omega-sdk-omega-memory)
   - [How Tirion + SonarQube + Omega Create True Multi-Tool Synergy](#how-tirion--sonarqube--omega-create-true-multi-tool-synergy)
5. [Deterministic Analysis & Guardrail Engines](#5-deterministic-analysis--guardrail-engines)
6. [Headless Tirion Execution, Context Packing & Multi-Key Failover](#6-headless-tirion-execution-context-packing--multi-key-failover)
7. [Durability, State Machine & `SIGKILL` Crash Recovery](#7-durability-state-machine--sigkill-crash-recovery)
8. [Cost Governance & Token Budget Ledger](#8-cost-governance--token-budget-ledger)
9. [Human-in-the-Loop Controls, Morning Dashboard & Notifications](#9-human-in-the-loop-controls-morning-dashboard--notifications)
10. [CLI Commands, Tirion Slash Commands & Operational Scripts](#10-cli-commands-tirion-slash-commands--operational-scripts)
11. [Environment Configuration Reference](#11-environment-configuration-reference)
12. [Complete Codebase Directory Map](#12-complete-codebase-directory-map)

---

## 1. What Lark Is & The Problem It Solves

Engineering teams shipping under sprint deadlines accumulate three silent forms of **repository drift**:

1. **Pillar 1 — Quality & Security Drift:** Bugs, maintainability code smells, vulnerabilities, and security hotspots piling up in SonarQube Cloud.
2. **Pillar 2 — Test Coverage Drift:** Production modules with low line coverage and uncovered branches that make future refactors risky.
3. **Pillar 3 — Code-to-Docs Drift:** `README.md`, `docs/`, and `.env.example` drifting out of sync with real `package.json` scripts, `process.env.*` variables, CLI flags, exported TypeScript symbols, and relative Markdown links.

Most autonomous coding bots fail the **Trust Test** because they edit sensitive files without permission, open broken PRs, write vacuous tests (`expect(true).toBe(true)`), corrupt `main` on crash, or burn runaway LLM budgets.

**Lark** *(formerly DriftZero)* is engineered from first principles around **trust, restraint, and verifiable proof**:
- **Zero writes to `main`:** Every edit runs inside an isolated Git worktree (`lark/<pillar>/<taskId>`).
- **Hard Security Redlines:** Security hotspots, vulnerabilities, and sensitive paths (`auth`, `crypto`, `billing`, `migrations`, `infra`, `.github/workflows`, `sonar-project.properties`, etc.) are classified **`TIER_3_RED`** and are **never modified** — instead, Lark generates a Staff Security Architect remediation brief.
- **No Auto-Merging:** Humans retain 100% merge authority. Low-risk fixes open **Ready PRs**; medium-risk fixes open **Draft PRs** with reviewer checklists.
- **Closed 5-Stage Verification + Cross-Model Critic:** No PR is ever opened unless execution succeeds, diff hygiene passes, the full test suite passes, pillar-specific objective proof passes, *and* an independent reviewer model scores the diff `>= 7/10`.
- **Pull-the-Plug Crash Proof:** You can `kill -9` Lark at any millisecond and resume with zero duplicate PRs, zero orphaned worktrees, and zero corrupted state.

---

## 2. High-Level System Architecture & End-to-End Flow

Lark runs as a **durable, sequential multi-agent pipeline** orchestrated by Future AGI Omega and persisted to SQLite WAL + Omega Checkpoints:

```mermaid
flowchart TD
    CLI["CLI / Tirion Slash Commands<br/>(/scout, /assess, /fix, /standup, /nightshift)"] --> REC["Startup CrashRecovery<br/>(Lock check, /proc orphan reaper, JSONL repair,<br/>worktree prune, GitHub PR reconciliation)"]
    REC --> SCOUT["Agent 1: ScoutAgent<br/>• SonarQube Cloud API + Auto-Provision/Scan<br/>• LCOV Coverage Scanner<br/>• Deterministic Doc-Drift Analyzer<br/>• Omega ScoutCritic (drops false positives)"]
    SCOUT -->|"Writes scout-issues.md<br/>(checkbox opt-out)"| ASSESS["Agent 2: RiskAssessorAgent<br/>• Deterministic Blast-Radius Score (0-100)<br/>• Fan-in caller count & hard redlines<br/>• Omega RiskAssessorAdvisor for TIER_3_RED"]
    ASSESS -->|"Writes assessment.md<br/>TIER_3_RED -> ESCALATED_RED (untouched)"| LOOP{"Task Loop<br/>(Green first -> Yellow next)<br/>Budget / Clock / Signal Guard"}
    LOOP -->|"Next PENDING task"| FIXER["Agent 3: FixerAgent (FixerOrchestrator)<br/>1. Isolated Git Worktree + node_modules symlink<br/>2. Recall Verified Omega Memory<br/>3. Surgical Context Packer<br/>4. Headless Tirion (Multi-Key + Cross-Provider Failover)"]
    FIXER -->|"verified.diff + session receipt"| VERIFIER["Agent 4: VerifierAgent (5-Stage Closed Gate)<br/>Stage 1: Clean Tirion Exit<br/>Stage 2: Diff Hygiene (scope, cap, secrets, anti-tamper)<br/>Stage 3: Full Automated Test Suite<br/>Stage 4: Pillar Proof (AST test audit / coverage delta / doc drift)<br/>Stage 5: Cross-Model AdversarialCodeCritic (>= 7/10)"]
    VERIFIER -->|"FAIL (attempt < 2)<br/>Feeds diagnostics + diff excerpt"| FIXER
    VERIFIER -->|"FAIL (attempt == 2)"| SKIP["SKIPPED_FAILED<br/>(Remove worktree & branch)"]
    VERIFIER -->|"PASS<br/>Promotes Verified Memory"| PUB["Agent 5: PublisherAgent<br/>• Omega PublisherAuthor (Staff-Eng PR narrative)<br/>• Git Commit in Worktree<br/>• Idempotent gh PR (Ready=Green / Draft=Yellow)<br/>• Cleanup Worktree"]
    PUB --> LOOP
    SKIP --> LOOP
    LOOP -->|"Shift End / Stop"| REP["Agent 6: ReporterAgent<br/>• Omega StandupSynthesizer (Executive Brief)<br/>• Atomic morning-report.json, summary.md, morning-report.html<br/>• Optional: GitHub Pages + Slack + WhatsApp"]
```

### Task State Machine (SQLite WAL)

Every discovered task moves through a strict transactional state machine stored in `.lark/state.sqlite`:

```mermaid
stateDiagram-v2
    [*] --> PENDING: ScoutAgent discovers & deduplicates
    PENDING --> ASSESSING: Single-task assessment
    PENDING --> ESCALATED_RED: Batch /assess classifies TIER_3_RED
    ASSESSING --> ESCALATED_RED: TIER_3_RED (never touched)
    ASSESSING --> WORKTREE_READY: TIER_1_GREEN or TIER_2_YELLOW
    PENDING --> WORKTREE_READY: Pre-assessed task claimed by /fix
    WORKTREE_READY --> FIXING: Headless Tirion starts
    FIXING --> VERIFYING: Tirion exits & diff captured
    VERIFYING --> RETRY_WAIT: Failed gate (attempt 1 of 2)
    RETRY_WAIT --> WORKTREE_READY: Bounded retry with failure diagnostics
    VERIFYING --> SKIPPED_FAILED: Failed gate (attempt 2) or budget cap
    VERIFYING --> PUBLISHING: Passed all 5 stages + Critic
    PUBLISHING --> COMPLETED: Committed, pushed & PR opened/reconciled
```

---

## 3. The Agent Roster: How Many Agents & What Each One Does

Lark has **6 core specialist agents** registered in a durable **Future AGI Omega Society (`lark-crew`)** inside `src/omega/harness.ts`, plus **1 deterministic CrashRecovery infrastructure worker**.

Inside those 6 core agents, Lark runs **5 specialized LLM-powered Omega sub-agents** (using `agent()`, `tool()`, `runAgent()` from `@future-agi/omega-sdk`) and **1 governed Headless Tirion coding engine**, while keeping all scanning, scoring, diff auditing, AST analysis, and test execution **100% deterministic (0 LLM tokens)**.

| # | Core Agent | Source File | Embedded Omega / AI Worker | Model Role | Primary Responsibility |
| :-: | :--- | :--- | :--- | :--- | :--- |
| **1** | **ScoutAgent** | `src/agents/scout.ts` | `ScoutCritic` (Omega `agent()`) | `omega-fast` (Gemini 3.5 Flash Lite / Inferway fallback) | Multi-pillar discovery (SonarQube + LCOV + Doc Drift) & false-positive filtering |
| **2** | **RiskAssessorAgent** | `src/agents/risk-assessor.ts` | `RiskAssessorAdvisor` (Omega `agent()`) | `omega-fast` | Deterministic 0–100 Blast-Radius scoring, Green/Yellow/Red tiering, & Red security advisories |
| **3** | **FixerAgent** | `src/agents/fixer.ts` | `FixerOrchestrator` (Omega `agent()` with 4 typed tools) + **Headless Tirion** | Tier 0: Inferway Qwen4 35B → Tier 1: Qwen3.8 27B → Tier 2: Gemini 3 Flash | Worktree sandboxing, memory recall, surgical context packing, & headless code remediation |
| **4** | **VerifierAgent** | `src/agents/verifier.ts` | `AdversarialCodeCritic` (Omega `agent()`) | `omega-primary` (Gemini 3 Flash — cross-model vs Qwen4) | Closed 5-stage verification gate, cross-model code review (`>= 7/10`), & verified memory promotion |
| **5** | **PublisherAgent** | `src/agents/publisher.ts` | `PublisherAuthor` (Omega `agent()`) | `omega-fast` | Staff-engineer PR narrative authoring, git commit, idempotent GitHub PR shipping, & worktree cleanup |
| **6** | **ReporterAgent** | `src/agents/reporter.ts` | `StandupSynthesizer` (Omega `agent()`) | `omega-fast` | Crew telemetry aggregation, executive brief synthesis, atomic JSON/MD/HTML dashboard rendering |
| **—** | **CrashRecovery** *(Infra)* | `src/omega/recovery.ts` | Deterministic engine (0 LLM tokens) | N/A | Startup `SIGKILL` recovery, lock takeover, `/proc` orphan reaper, JSONL repair, PR reconciliation |

---

### Agent 1: ScoutAgent (+ ScoutCritic)
**File:** `src/agents/scout.ts`

- **What it does:** Discovers an authentic, deduplicated backlog across all 3 drift pillars and interleaves them round-robin (`quality → coverage → docs`, default cap 60 tasks per cycle) so overnight runs make balanced progress across every pillar.
- **How it works (Two-Stage Architecture):**
  - **Stage A — Deterministic Discovery (0 tokens):**
    1. **Pillar 1 (Quality & Security):** Queries SonarQube Cloud in parallel for up to 100 open issues (`BUG`, `CODE_SMELL`, `VULNERABILITY`) and 50 open `SECURITY_HOTSPOT`s. Fetches live rule remediation docs (`/api/rules/show`) in batches of 5 for up to 20 unique rules so `FixerAgent` knows *why* the rule matters. Assigns priority scores (`SECURITY_HOTSPOT`: 95, `BUG`/`VULNERABILITY`/`BLOCKER`/`CRITICAL`: 92, `MAJOR`: 86, `MINOR`: 78, `INFO`: 72).
    2. **Pillar 2 (Coverage):** Queries SonarQube's `/api/measures/component_tree` sorted by `uncovered_lines DESC` (filtering out tests, `.d.ts`, `dist/`, `migrations/`, requiring `>= 20` NCLOC, `>= 10` uncovered lines, `< 80%` coverage). If Sonar returns no coverage data, automatically falls back to parsing local `coverage/lcov.info` via `coverage-scanner.ts`.
    3. **Pillar 3 (Docs):** Runs `analyzeDocDrift()` (`src/engines/doc-drift-analyzer.ts`) using the TypeScript Compiler API to detect stale npm scripts, undocumented `process.env.*` vars, stale CLI flags, stale exported symbol imports, and broken relative Markdown links — capturing ±15 lines of surrounding Markdown context.
  - **Stage B — `ScoutCritic` False-Positive Filter (Omega `agent()`):**
    - Sends up to 25 candidate doc-drift findings (with surrounding Markdown context and code snippets) to `ScoutCritic` running on `omega-fast` with a typed `get_doc_drift_candidates` tool.
    - Rejects tutorial pseudo-code (e.g., imaginary `./Post` imports), third-party library examples, or illustrative placeholders before they ever enter SQLite.
    - Logs every rejection as a `FALSE_POSITIVE_DROPPED` event (and gracefully falls back if LLM is unavailable).
- **Outputs:** Deduplicated tasks inserted into SQLite (`SHA-256` dedupe keys) + `runs/<shift-id>/scout-issues.md` with interactive `[x]` checkboxes.

---

### Agent 2: RiskAssessorAgent (+ RiskAssessorAdvisor)
**File:** `src/agents/risk-assessor.ts`

- **What it does:** Scores every task's **Blast Radius (0–100)** *before any file is touched*, assigns strict scope boundaries (`allowedPaths`, `maxDiffLines`), and immediately quarantines high-risk items as `ESCALATED_RED`.
- **How it works:**
  1. Counts real import fan-in (`countFileCallers`) by scanning repository source files for relative `import`/`require` references to the target file.
  2. Runs deterministic `scoreTaskRisk()` (`src/engines/risk-engine.ts`):
     - **Instant Hard Redlines (`score = 100`, `TIER_3_RED`, `maxDiffLines = 0`):** Any `SECURITY_HOTSPOT` or `VULNERABILITY`, or any file matching `SENSITIVE_REDLINE_PATH_PATTERN` (`auth`, `oauth`, `jwt`, `crypto`, `cipher`, `secret`, `token`, `billing`, `payment`, `stripe`, `migration(s)`, `schema`, `infra`, `terraform`, `k8s`, `docker`) or `PROTECTED_CONFIG_PATHS` (`sonar-project.properties`, `.github/workflows/*`, `package.json`, lockfiles, `tsconfig*.json`, eslint/vitest/jest configs, `.env*`).
     - **Additive Scoring (0–100):**
       - Pillar base: `docs` (+5), `coverage` (+10), `quality` code smell (+15), `quality` bug (+35).
       - Sonar severity: `INFO`/`MINOR` (+5), `MAJOR` (+15), `CRITICAL` (+25), `BLOCKER` (+35).
       - Blast radius: `> 3` target files (+40), `2–3` files (+20), `> 10` callers (+30), `4–10` callers (+15), `< 4` callers (+0).
       - Historical penalty: `+15` if the target has prior failed attempts in the shift.
     - **Tier Thresholds & Diff Caps:**
       - **`TIER_1_GREEN` (0–34):** Max **150** changed lines → Auto-fix → Ready PR.
       - **`TIER_2_YELLOW` (35–69):** Max **250** changed lines → Auto-fix → Draft PR with reviewer checklist.
       - **`TIER_3_RED` (70–100):** Max **0** lines → **Intentionally untouched** → Human escalation.
  3. **For `TIER_3_RED` tasks (`RiskAssessorAdvisor`):**
     - Reads a read-only ±30-line source code slice around the flagged line via `readNumberedCodeSlice()`.
     - Invokes `RiskAssessorAdvisor` (Omega `agent()` on `omega-fast` with `inspect_code_slice` tool) to write a Staff Security Architect escalation brief containing: `summary`, `cweOrCategory`, `rootCause`, `blastRadius`, 3-step `recommendedFixStrategy`, a safe `suggestedPatchHint` (<= 12 lines), and 2 `manualVerificationSteps`.
     - Persists `ESCALATED_RED` in SQLite, issues an Omega `HandoffReceipt` (`RiskAssessorAgent → ReporterAgent`), and writes `runs/<shift-id>/assessment.md`.

---

### Agent 3: FixerAgent (FixerOrchestrator + Headless Tirion)
**File:** `src/agents/fixer.ts`

- **What it does:** Executes the actual code, test, or documentation edit inside an isolated Git worktree using **Headless Tirion**, armed with pre-packed surgical context and verified institutional memory.
- **How it works:**
  - Defined as an Omega `agent("FixerOrchestrator")` with **4 typed Omega `tool()` bindings** executed in deterministic sequence (zero wasted orchestration tokens):
    1. **`prepare_worktree`:** Creates (or resets on retry) an isolated Git worktree at `.lark/worktrees/<taskId>` on branch `lark/<pillar>/<taskId>` branched from `baseBranch`, and symlinks `node_modules` (including monorepo subpackages like `client/`, `server/`, `frontend/`, `backend/`, `web/`, `api/`, `app/`) so tests run instantly without reinstalling packages.
    2. **`recall_verified_memory`:** Queries **both** `@future-agi/omega-memory` (`FileMemoryStore`) and the Omega Harness `verifiedMemoryView` (`includeUnverified: false`) for up to 5 verified repository conventions and failure lessons relevant to the task's pillar, files, and Sonar rule.
    3. **`build_context_pack`:** Runs `buildSurgicalContextPack()` (`src/tirion/context-packer.ts`) to pre-load a line-numbered ±45-line code slice (up to 5,800 chars), live SonarQube rule remediation guidance, uncovered line numbers, an existing test style sample (for coverage tasks), ±15-line doc context + verified code ground truth (for docs tasks), and a **fast targeted test command** (e.g., `npx vitest run <matchedTestFile>` or `npx jest <file> --runInBand`) so Tirion solves tasks in 2–4 turns instead of 10+ blind greps.
    4. **`invoke_headless_tirion`:** Builds the structured 6-section prompt (`src/tirion/prompt-builder.ts`) — including Attempt 2 failure diagnostics and previous diff excerpts on retries — and invokes `HeadlessTirionRunner.runTaskAttempt()` through `harness.createTirionExecutor()`, which records an immutable Omega `runGovernedCommand` receipt.
  - Records token usage and cost into `TokenBudgetLedger`, captures the complete worktree diff (including new untracked test files via `git add -N`), and saves `verified.diff` as the single source of truth for Verifier and Publisher.

---

### Agent 4: VerifierAgent (5-Stage Gate + AdversarialCodeCritic)
**File:** `src/agents/verifier.ts`

- **What it does:** Acts as Lark's **fail-closed quality gate**. Every single attempt from `FixerAgent` must pass **all 5 stages** sequentially; a failure at any stage immediately halts, records concrete diagnostics, stores a verified `failure_lesson` in Omega Memory, and triggers either Attempt 2 (with exact diagnostics + diff excerpt) or `SKIPPED_FAILED`.
- **The 5 Closed Verification Stages:**
  1. **Stage 1 — Execution (`EXECUTION`):** Verifies Headless Tirion exited with code `0`.
  2. **Stage 2 — Diff Hygiene & Scope (`SCOPE` / `DIFF_HYGIENE`):** Calls `auditDiffHygiene()` (`src/engines/diff-hygiene.ts`) to enforce:
     - Non-empty diff
     - Every changed file matches `allowedPaths` globs
     - Zero edits to `PROTECTED_CONFIG_PATHS`
     - Total changed lines (`insertions + deletions`) `<= maxDiffLines` (150 Green / 250 Yellow)
     - Zero rule-tampering additions (`NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `istanbul/c8/v8 ignore`, `.skip`, `.only`, `.todo`, `xit`, `xdescribe`, `fit`, `fdescribe`)
     - Zero leaked secrets across 10 regex patterns (GitHub tokens, Sonar tokens, Inferway keys, Google API keys, OpenAI keys, CallMeBot keys, Slack tokens/webhooks, private key headers).
  3. **Stage 3 — Full Automated Test Suite (`TESTS`):** Runs the repository's full test command inside the worktree (180s timeout; supports `auto-syntax` fallback using `node --check` and JSON parsing for repos without test suites). Parses exact test case counts from Jest (`Tests:`), Vitest, or Mocha/Node outputs (stripping ANSI codes linearly). Requires `exitCode === 0` and `failed === 0`.
  4. **Stage 4 — Honest Pillar-Specific Objective Proof (`PILLAR_PROOF`):**
     - **Coverage pillar:** Requires at least one modified/added `*.test.*` or `*.spec.*` file; runs TypeScript AST **Anti-Vacuous Test Audit** (`auditTestFile()`) verifying the test imports the target module, contains real `it()`/`test()` blocks, has zero skipped/focused tests, zero tautological literal-to-literal assertions (`expect(true).toBe(true)`), and at least one meaningful behavioral assertion (not just `toBeDefined`/`toBeTruthy`/`toBeTypeOf`). If baseline LCOV exists, verifies `evaluateCoverageGate()` (new passing tests AND strict line coverage increase on the target file).
     - **Docs pillar:** Rejects any edit to non-`.md` / non-`.env.example` files; verifies zero broken relative Markdown links via `verifyRelativeMarkdownLinks()`; re-runs `analyzeDocDrift()` to prove the exact targeted `dedupeKey` mismatch has been eliminated.
     - **Quality pillar:** Honestly reports `VERIFIED_BY_SCANNER` (when verified by SonarScanner) or `VERIFIED_BY_LOCAL_STATIC` (never fakes `sonarVerified: true`).
  5. **Stage 5 — Cross-Model Adversarial Code-Review Critic (`ADVERSARIAL_CRITIC`):**
     - Runs `AdversarialCodeCritic` (Omega `agent()` on `omega-primary` — e.g., **Gemini 3 Flash** reviewing **Qwen4's** diff — with `inspect_unified_diff` tool).
     - Grades the exact unified diff on correctness, minimalism, and idiomatic fit (`1–10`).
     - **Vetoes (`approved === false` or `score < 7`)** if the diff removes valid tutorial code, adds unused imports, masks a bug instead of fixing it, or writes shallow tests. Veto feedback (`[CRITIC 4/10] ...`) is fed straight into Attempt 2.
     - On approval (`>= 7/10`), generates 2–3 diff-grounded `reviewerChecklist` items for human PR reviewers.
- **Verified Memory Promotion:** Only upon passing all 5 stages does `VerifierAgent` promote a `repo_convention` lesson into **both** `@future-agi/omega-memory` (`FileMemoryStore`) and the Omega Harness (`handle.os.memory.append` -> `MEMORY_PROMOTED` event).

---

### Agent 5: PublisherAgent (+ PublisherAuthor)
**File:** `src/agents/publisher.ts`

- **What it does:** Turns verified worktree edits into Staff-Engineer-quality GitHub Pull Requests with strict idempotency and zero auto-merging.
- **How it works:**
  1. **Policy & Idempotency Guard:** Throws if `riskTier === "TIER_3_RED"`. Returns immediately if `task.pr_url` is already populated in SQLite.
  2. **Staff-Engineer PR Narrative (`PublisherAuthor`):** Runs an Omega `agent()` on `omega-fast` with `inspect_pr_context` tool to author a Conventional Commit title (`fix(quality): ...`, `test(coverage): ...`, `docs(drift): ...` `<= 72 chars`), a 1–2 sentence **Why**, and 2–4 concrete **What Changed** bullets grounded strictly in `verified.diff`. Includes an `INTERNAL_CHATTER_PATTERNS` filter so internal agent instructions (like `"git commit"`, `"worktree"`, `"Lark's Verifier"`) never leak into public PR descriptions.
  3. **Git Commit:** Unlinks temporary `node_modules` symlinks, verifies the branch is not `main`/`master`/`develop`/`production`, and commits with `--no-verify` inside the worktree. Transitions task to `PUBLISHING` with `commitSha`.
  4. **Formatted PR Body (`formatPrBody`):** Includes Risk Classification + Blast-Radius Score, SonarQube Rule, Why, What Changed, a **Closed 5-Stage Verification Proof** table (Tests, Pillar Proof, Diff Hygiene, Coverage Delta, Cross-Model Critic Score), and the Reviewer Focus Checklist.
  5. **Idempotent GitHub Shipping (`GitHubPublisher.createOrReconcilePr`):**
     - First runs `gh pr list --head <branchName> --state all` to detect if a PR already exists (preventing duplicates after a `SIGKILL` during `PUBLISHING`).
     - Pushes branch `lark/<pillar>/<taskId>` with 3x linear backoff retry (`5s`, `10s`).
     - Opens a **Ready PR** for `TIER_1_GREEN` or a **Draft PR (`--draft`)** for `TIER_2_YELLOW` (or skips remote calls in `--dry-run` mode).
  6. **Cleanup:** Transitions task to `COMPLETED`, removes the local worktree directory, and logs `PR_OPENED`.

---

### Agent 6: ReporterAgent (+ StandupSynthesizer)
**File:** `src/agents/reporter.ts`

- **What it does:** Aggregates the entire overnight shift into machine-readable, Markdown, and interactive HTML Morning Standup briefings, and delivers them to humans.
- **How it works:**
  1. **Crew Telemetry Aggregation:** Joins SQLite `tasks`, `task_attempts`, `shift_events`, and `llm_ledger` to build per-agent stats (`runs`, `passes`, `vetoesOrFailures`, `fallbacks`, `tokens`, `avgLatencyMs`), false positives dropped, average critic score, critic vetoes, and memory promotions.
  2. **Executive Brief Synthesis (`StandupSynthesizer`):** At shift end, invokes Omega `agent("StandupSynthesizer")` on `omega-fast` with `get_shift_scorecard` tool to write a plain-text 2–3 sentence morning standup memo (<= 420 chars) highlighting shipped wins, top human attention items (Yellow Drafts / Red Escalations), and cost/durability status.
  3. **Atomic Artifact Generation (`writeFileAtomically` — temp file → `fsync` → POSIX rename):**
     - `runs/<shift-id>/morning-report.json` — Zod-validated full shift payload (`MorningReportSchema`).
     - `runs/<shift-id>/summary.md` — Scannable Markdown receipt with PR links and queue counts.
     - `runs/<shift-id>/morning-report.html` — Standalone, zero-CDN, 100% offline interactive dashboard hydrated from `src/report/templates/morning-report.template.html` with XSS-escaped JSON (`safeJsonForScriptTag`), stripping bulky raw diffs to keep the HTML lightweight.
  4. **Optional Delivery:** Auto-deploys `morning-report.html` to an orphan `gh-pages` branch via `pages-deployer.ts` and sends Slack Block Kit & WhatsApp (CallMeBot) summaries with the live HTTPS report link.

---

### Infrastructure Worker: CrashRecovery Engine
**File:** `src/omega/recovery.ts`

- **What it does:** Runs deterministically on every startup *before* any new task is claimed.
- **How it works:**
  1. Acquires or recovers the SQLite `active_locks` PID lock (detecting dead PIDs via `process.kill(pid, 0)`). Blocks startup if another live Lark process owns the lock.
  2. Scans Linux `/proc/<pid>/cmdline` (pure Node `fs`, zero shell subprocesses) to `SIGTERM` any orphaned `tirion`, `jest`, or `vitest` worker processes left running inside `.lark/worktrees`.
  3. Repairs `shift-log.jsonl` via `repairTruncatedJsonl()` if a `SIGKILL` truncated the final JSON line mid-write.
  4. Reconciles all in-flight tasks (`ASSESSING`, `WORKTREE_READY`, `FIXING`, `VERIFYING`, `RETRY_WAIT`, `PUBLISHING`):
     - If `PUBLISHING`: queries GitHub via `gh pr list --head <branch>` — if the PR was already created before the crash, marks the task `COMPLETED` and cleans up the worktree (zero duplicate PRs); otherwise resets to `PENDING` with `+1000` priority boost.
     - For all other interrupted stages: closes interrupted attempt rows, removes the partial worktree, resets to `PENDING` with `+1000` priority boost **without penalizing `attempt_count`**.
  5. Prunes any orphan directories under `.lark/worktrees/`, runs `git worktree prune`, and removes stale `.git/index.lock` files older than 60 seconds.
  6. Increments `shifts.crash_recovery_count` and emits a visible `CRASH_RECOVERED` event to SQLite + JSONL.

---

## 4. Sponsor Tools Integration & How They Make Lark Better

Lark is **not** a single-tool wrapper. Both sponsor ecosystems — **Sonar (Tirion + SonarQube)** and **Future AGI Omega** — are deeply load-bearing at runtime and reinforce each other at every stage of the loop.

### Sponsor 1: Sonar (Tirion CLI, SonarQube Cloud, SonarScanner, SonarQube MCP)

| Capability | Where Used in Codebase | How It Works | How It Makes Lark Better |
| :--- | :--- | :--- | :--- |
| **Headless Tirion CLI** | `src/tirion/runner.ts`, `src/agents/fixer.ts` | Spawned in isolated worktrees with `--mode build --access auto --prompt-permission-mode auto-approve-ask --format jsonl --result-file --output-last-message --session-storage-dir --prompt @prompt.md`. | Gives Lark a battle-tested, agentic code-editing runtime with structured JSONL telemetry, exact token/cost accounting, and tool execution — without building a fragile custom coding loop. |
| **Tirion Native Session Resume (`--resume`)** | `src/tirion/runner.ts` | When an API key/model hits `429`/`402`/`5xx` mid-task, Lark passes `--resume <sessionId> --no-resume-picker` with a compact continuation prompt to the next healthy key/model. | Eliminates wasted work and token re-burns during overnight rate limits — the next model continues with full conversation & tool history intact. |
| **Tirion Custom Slash Commands** | `.tirion/prompts/{scout,assess,fix,standup,nightshift,dz-status}.md` | Exposes modular Lark stages (`/scout`, `/assess`, `/fix`, `/standup`, `/nightshift`, `/dz-status`) directly inside interactive Tirion sessions. | Engineers can run Lark interactively step-by-step inside Tirion, inspect Markdown queues, uncheck tasks, or launch a full unattended overnight shift with one command. |
| **SonarQube Cloud Auto-Provisioning & `sonar-scanner`** | `src/engines/sonarqube-client.ts`, `src/git/repo-resolver.ts`, `src/cli.ts` | `ensureProjectAndScan()` automatically finds or creates a SonarCloud project under `SONAR_ORG`, runs `sonar-scanner` with smart exclusions + LCOV ingestion, and polls `/api/ce/task` until complete. | Zero manual setup — point Lark at *any* GitHub URL or local repo and it automatically connects it to SonarQube Cloud and scans it before scouting. |
| **SonarQube Cloud REST API + Live Rule Docs** | `src/engines/sonarqube-client.ts`, `src/agents/scout.ts`, `src/omega/pipeline.ts` | Fetches open Bugs/Smells/Vulnerabilities (`/api/issues/search`), Security Hotspots (`/api/hotspots/search`), uncovered files (`/api/measures/component_tree`), live rule docs (`/api/rules/show`), and refreshes Quality Gate snapshots every 5 tasks. | Grounds Lark's entire backlog in real static-analysis truth (zero hallucinated issues), feeds exact rule remediation guidance to Tirion, and tracks real Before/After Quality Gate metrics. |
| **SonarQube MCP Server** | `src/tirion/prompt-builder.ts` | Headless Tirion prompts inform the coding agent that the live `sonarqube` MCP server is available for deeper rule/issue context during Pillar 1 edits. | Lets the coding agent query live SonarQube context on demand during complex fixes without bloating the initial prompt. |

---

### Sponsor 2: Future AGI Omega (`omega-core`, `omega-sdk`, `omega-memory`)

| Capability | Where Used in Codebase | How It Works | How It Makes Lark Better |
| :--- | :--- | :--- | :--- |
| **Omega Harness (`defineHarness`) & Society (`defineSociety`)** | `src/omega/harness.ts` | Boots a local governed harness (`lark-nightshift`) in `.lark/omega/` and registers all 6 specialist agents as a durable society (`lark-crew`) that reattaches seamlessly after `SIGKILL`. | Provides clean multi-agent topology, scoped duties, and unified runtime governance across all 6 specialists. |
| **Governed Command Execution (`runGovernedCommand`)** | `src/omega/harness.ts` | Wraps every Headless Tirion invocation with an immutable Omega ground-truth receipt (`subjectKind: "tirion-task-attempt"`, `producer: "FixerAgent"`). | Guarantees every external coding execution has a verifiable audit trail inside the Omega harness sandbox. |
| **Typed Handoff Receipts (`createHandoffReceipt`)** | `src/omega/harness.ts`, `src/omega/pipeline.ts` | Generates structured handoff receipts at every agent boundary (`RiskAssessor → Fixer`, `RiskAssessor → Reporter`, `Fixer → Verifier`, `Verifier → Publisher`), logged to SQLite & JSONL. | Makes every inter-agent transition auditable, traceable in the Morning Standup timeline, and debuggable. |
| **Durable Workflow Checkpointer (`FileWorkflowRunStore`, `createWorkflowCheckpointer`)** | `src/omega/harness.ts`, `src/omega/pipeline.ts` | Sync-durability (`durability: "sync"`) checkpoint journal (`.lark/omega/workflow-runs.json`) across the 5-node DAG (`recovery → scout → assess → task_loop → report`) with `workflowThreadState` & `workflowThreadStateHistory`. | Persists superstep state after every single stage and task, enabling deterministic recovery and checkpoint history inspection across crashes. |
| **Typed Omega Agents & Tools (`agent()`, `tool()`, `runAgent()`)** | `scout.ts`, `risk-assessor.ts`, `fixer.ts`, `verifier.ts`, `publisher.ts`, `reporter.ts` | Powers all 5 LLM sub-agents (`ScoutCritic`, `RiskAssessorAdvisor`, `AdversarialCodeCritic`, `PublisherAuthor`, `StandupSynthesizer`) and `FixerOrchestrator`'s 4 typed tools. | Enforces strict tool-bound, single-responsibility agents with predictable JSON contracts and minimal token footprint. |
| **Fail-Closed Institutional Memory (`FileMemoryStore` + `defineMemoryView({ includeUnverified: false })`)** | `src/omega/memory.ts`, `src/omega/harness.ts`, `src/agents/verifier.ts`, `src/agents/fixer.ts` | Dual verified memory layer: only `VerifierAgent` can promote verified `repo_convention` and `failure_lesson` records; unverified claims are hidden by default. `FixerAgent` recalls top 5 lessons into Tirion prompts. | Prevents memory poisoning and hallucination loops while allowing Lark to learn repo-specific patterns and avoid repeating failed strategies over a 6+ hour shift. |
| **Rate-Limited Multi-Key Providers (`chatCompletionsModel`, `createModelRateLimiter`, `withModelRateLimit`)** | `src/omega/models.ts` | Combines Omega's token-bucket rate limiters with Lark's `SharedPoolHealthTracker` and `createRotatingKeyPoolProvider` across Google Gemini + N Inferway keys. | Prevents 429 storms and provides instant, context-preserving failover across providers and API keys for every Omega agent. |

---

### How Tirion + SonarQube + Omega Create True Multi-Tool Synergy

Instead of running in silos, the tools form a **closed-loop feedback engine**:

1. **SonarQube Cloud → Omega ScoutAgent → Omega RiskAssessorAgent:** SonarQube provides deterministic ground-truth issues, hotspots, coverage gaps, and rule docs. Omega agents filter false positives (`ScoutCritic`) and quarantine `TIER_3_RED` security hotspots untouched with Staff Security Architect advisories (`RiskAssessorAdvisor`).
2. **Omega FixerOrchestrator → Omega Verified Memory → Headless Tirion (with SonarQube MCP):** Omega prepares an isolated worktree, recalls verified lessons from Omega Memory, pre-packs Sonar rule guidance + code slices, and invokes Headless Tirion as a governed Omega command.
3. **Headless Tirion (Qwen4) → Omega VerifierAgent + AdversarialCodeCritic (Gemini 3 Flash):** Tirion's edit is verified deterministically (diff hygiene + full tests + AST test audit / coverage delta / doc-drift elimination) and then **cross-model reviewed** by an Omega Critic running on a *different* model family (Gemini reviewing Qwen).
4. **Omega VerifierAgent → Omega Memory → Future Tirion Runs:** Verified wins and failure diagnostics are promoted into Omega's fail-closed memory, making subsequent Headless Tirion attempts on later tasks faster and more accurate.
5. **Omega Checkpointer + SQLite WAL → CrashRecovery:** If power is cut mid-Tirion run, Omega checkpoints + SQLite state + Git worktree isolation + GitHub PR reconciliation recover cleanly without losing progress or duplicating PRs.

---

## 5. Deterministic Analysis & Guardrail Engines

All 6 engines in `src/engines/` run with **0 LLM tokens** so discovery, risk tiering, and verification are fast, repeatable, and impossible to prompt-inject:

1. **Blast-Radius Risk Engine (`src/engines/risk-engine.ts`):**
   - Computes 0–100 risk score from pillar base, Sonar severity, target file spread, real import fan-in (`countFileCallers`), and prior failures.
   - Enforces hard redlines for security issues, sensitive paths, and protected config files.
   - Derives per-pillar `allowedPaths` globs (e.g., `coverage` allows target file + `tests/**` + `**/*.test.*` + `**/*.spec.*`; `docs` allows target file + `README.md` + `docs/**` + `.env.example`; `quality` allows only the target file(s)).
2. **Diff Hygiene & Anti-Tampering Engine (`src/engines/diff-hygiene.ts`):**
   - Audits unified diffs line-by-line for `EMPTY_DIFF`, `OUT_OF_SCOPE_FILE`, `PROTECTED_CONFIG_EDIT`, `DIFF_SIZE_EXCEEDED`, `RULE_TAMPERING` (5 forbidden suppression patterns), and `SECRET_LEAKAGE` (10 linear-time secret regexes, zero ReDoS risk).
3. **Code-to-Docs Drift Analyzer (`src/engines/doc-drift-analyzer.ts`):**
   - Uses the **TypeScript Compiler API (`ts.createSourceFile`)** to extract all exported functions, classes, interfaces, types, enums, and variables from `src/`.
   - Cross-checks `README.md`, `docs/**/*.md`, and `.env.example` for 6 drift types: `STALE_NPM_SCRIPT`, `MISSING_ENV_VAR_DOC`, `STALE_ENV_VAR_DOC`, `STALE_CLI_FLAG`, `STALE_EXPORT_REFERENCE` (package-aware so third-party imports are ignored), and `BROKEN_MARKDOWN_LINK`.
4. **Anti-Vacuous Test Quality Auditor (`src/engines/test-quality-audit.ts`):**
   - Parses generated/edited test files with the TypeScript Compiler API AST.
   - Rejects `MISSING_TARGET_IMPORT`, `NO_TESTS_FOUND`, `SKIPPED_OR_FOCUSED_TEST`, `TAUTOLOGICAL_ASSERTION` (literal-to-literal `expect(true).toBe(true)`), and `EMPTY_OR_ASSERTIONLESS_TEST` (including tests that only use weak existence matchers like `toBeDefined`, `toBeTruthy`, or `toBeTypeOf`).
   - `evaluateCoverageGate()` enforces `afterTestsFailed === 0`, `afterTestsPassed > baselineTestsPassed`, and strict line coverage improvement (`afterLinesHit > beforeLinesHit && afterPct > beforePct`).
5. **Coverage Scanner (`src/engines/coverage-scanner.ts`):**
   - Parses Vitest v8 / Istanbul `coverage/lcov.info` files and selects high-impact uncovered files from either SonarQube or local LCOV.
6. **SonarQube Cloud Client (`src/engines/sonarqube-client.ts`):**
   - Full REST client with 20s request timeouts, in-memory rule caching, linear-time HTML-to-text rule stripping, `sonar-scanner` CLI runner with temp working directory cleanup, `report-task.txt` parsing, CE task polling, and idempotent auto-provisioning (`ensureProjectAndScan`).

---

## 6. Headless Tirion Execution, Context Packing & Multi-Key Failover

Overnight runs on free-tier or rate-limited APIs require industrial-grade provider resilience. Lark implements **tiered multi-key rotation and context-preserving failover** in both Omega (`src/omega/models.ts`) and Headless Tirion (`src/tirion/runner.ts`):

### Multi-Provider Routing Tiers
- **For Headless Tirion (`FixerAgent`):**
  - **Tier 0 (Primary Coding):** `qwen/qwen4-35b-a3b-uncensored` rotated round-robin across **all** configured Inferway keys (`INFERWAY_API_KEY`, `INFERWAY_API_KEY_1..N`, `INFERWAY_API_KEYS`). Uses Tirion's env-backed `inferway_pool` profile (passing `INFERWAY_ACTIVE_API_KEY` per invocation without ever writing secrets to disk) or named profiles (`inferway`, `inferway_2`, ...).
  - **Tier 1 (Secondary Coding):** `inferway/qwen3.8-27b-uncensored` rotated across all Inferway keys.
  - **Tier 2 (Cross-Provider Fallback):** Google Gemini (`gemini-3-flash-preview`).
- **For Omega Agents (`ScoutCritic`, `RiskAssessorAdvisor`, `AdversarialCodeCritic`, `PublisherAuthor`, `StandupSynthesizer`):**
  - **BYOK Override:** If `OMEGA_BASE_URL` + `OMEGA_API_KEY` are set, routes cleanly to any OpenAI-compatible endpoint.
  - **Default Pool:** `omega-primary` prefers Google `gemini-3-flash-preview` (Tier 0) → `gemini-3.5-flash-lite` (Tier 1) → Inferway Qwen4 across all keys (Tier 2) → Inferway Qwen3.8 across all keys (Tier 3). `omega-fast` flips Tier 0/1 to prefer `gemini-3.5-flash-lite` first.
  - `SharedPoolHealthTracker` shares cooldown state across `omega-primary` and `omega-fast` so a `429`/`402` on one agent immediately protects all other agents.

### Smart Circuit Breaker (`ProviderCircuitBreaker`)
Classifies every Tirion exit (`src/tirion/parser.ts`) and applies scoped cooldowns:
- **`402` / `PROVIDER_QUOTA_EXHAUSTED`:** Cools down the **entire API key slot** across all models until `00:01 UTC` next day.
- **`429` / `PROVIDER_RATE_LIMITED`:** Parses `Retry-After` (supporting both seconds and duration strings like `8h 33m 05s`). Honors multi-hour resets up to 12h across the entire key slot, or applies escalating cooldown (`90s * multiplier`).
- **`401`/`403` / `PROVIDER_AUTH_ERROR`:** Cools down the key slot for 15 minutes.
- **`5xx` / `TIMEOUT` / `PROVIDER_UNAVAILABLE`:** Cools down the specific route for 60 seconds (or 15 minutes after 3 consecutive failures).

### Seamless Mid-Task Context Carryover on Failover
When a Tirion route fails mid-task (up to `18` switches per attempt):
1. **Primary Mode (`native_session_resume`):** Captures a live worktree diff snapshot + extracts tool actions from `tirion-stream-hop-N.jsonl`, then launches the next healthy route with `--resume <sessionId> --no-resume-picker` and a compact continuation prompt so it picks up immediately from the exact turn where the previous route stopped.
2. **Fallback Mode (`structured_checkpoint_prompt`):** If no session ID was persisted yet or if cross-provider `--resume` is rejected, Lark automatically generates a standalone handoff prompt embedding the original prompt + files inspected + completed tool actions + partial reasoning/output tail + live partial `git diff` on disk.

---

## 7. Durability, State Machine & `SIGKILL` Crash Recovery

Lark uses a **dual-layer durability architecture** so an abrupt power loss or `kill -9` never loses state or corrupts the target repository:

### Layer 1: SQLite WAL Transactional Database (`.lark/state.sqlite`)
Configured with `journal_mode = WAL`, `synchronous = FULL`, `foreign_keys = ON`, `busy_timeout = 5000` (`src/state/db.ts`), containing **6 tables**:
1. `shifts` — Shift metadata, repo/Sonar keys, status (`RUNNING`, `COMPLETED`, `BUDGET_CAPPED`, `QUEUE_EXHAUSTED`, `CIRCUIT_OPEN`, `INTERRUPTED`), budget cap, cumulative spend/tokens, `crash_recovery_count`, baseline & final Sonar metrics JSON.
2. `tasks` — Deduplicated task queue (`UNIQUE(shift_id, dedupe_key)`), pillar, status, risk score/tier/factors, allowed paths, max diff lines, Sonar metadata, evidence JSON, priority score, attempt counts, branch/worktree/commit/PR columns, and Red escalation JSON.
3. `task_attempts` — Per-attempt execution telemetry (`UNIQUE(task_id, attempt_number)`), provider/model used, Tirion session ID, exit code, duration, tokens, cost, diff stats, verdict, failed stage, diagnostics JSON, `critic_score`, `critic_verdict`, and full `diff_text`.
4. `llm_ledger` — Append-only token and cost ledger per LLM call across all agents, tracking both `estimated_cost_usd` (list-price equivalent) and `actual_cost_usd` (free-tier aware), latency, and fallback flag.
5. `shift_events` — Append-only structured audit log of 25 event types (`SHIFT_STARTED`, `SCOUT_COMPLETED`, `ASSESS_COMPLETED`, `FALSE_POSITIVE_DROPPED`, `HANDOFF`, `CRITIC_APPROVED`, `CRITIC_VETOED`, `MEMORY_PROMOTED`, `SONAR_PROVISIONED`, `SONAR_REFRESHED`, `PR_OPENED`, `ESCALATED_RED`, `TASK_SKIPPED`, `PROVIDER_FALLBACK`, `CRASH_RECOVERED`, `OMEGA_CHECKPOINT`, `BUDGET_CAP_REACHED`, notification/deploy events, `SHIFT_ENDED`). Mirrored to `runs/<shift-id>/shift-log.jsonl` with automatic secret redaction.
6. `active_locks` — Single-writer PID + hostname lock with heartbeat timestamps and automatic stale-PID recovery.

### Layer 2: Future AGI Omega Durable Checkpointer (`.lark/omega/workflow-runs.json`)
- Writes sync-durable workflow checkpoints after `recovery`, `scout`, `assess`, every completed task in `task_loop`, and `report`.
- Tracks `superstep`, `completedNodeIds`, `nextNodeIds`, live PR/escalation counts, and list spend.

---

## 8. Cost Governance & Token Budget Ledger

**Files:** `src/state/ledger.ts` & `src/config/policy.ts`

- **Dual Accounting:** Tracks both:
  - **`actualOutOfPocketUsd`** (`$0.00` for free-tier eligible models like Inferway Qwen4/Qwen3.8 and Google Gemini free tier).
  - **`listPriceEquivalentUsd`** (calculated against `MODEL_PRICING_TABLE` per 1M input/output tokens) and **`costPerVerifiedFixUsd`** so teams know true unit economics even on free-tier runs.
- **Hard Guardrails Checked Before Every Task & Attempt:**
  - **Shift Dollar Cap:** Default `$5.00` (`LARK_MAX_BUDGET_USD` / `--budget`). Reaching the cap terminates the shift cleanly as `BUDGET_CAPPED` and renders the Morning Report.
  - **Per-Task Token Ceiling:** Default `180,000` tokens (`LARK_MAX_TASK_TOKENS`). Exceeding it marks the task `SKIPPED_FAILED` and cleans up its worktree so a single stubborn task can never drain the overnight budget.

---

## 9. Human-in-the-Loop Controls, Morning Dashboard & Notifications

### Markdown Checkbox Opt-Out (Human-in-the-Loop)
- After `/scout` writes `runs/<shift-id>/scout-issues.md` or `/assess` writes `runs/<shift-id>/assessment.md`, engineers can open either Markdown file and uncheck any item (`- [x]` → `- [ ]`).
- `parseExcludedTaskIdsFromMarkdown()` reads both files before `/fix` runs (`assessment.md` overrides `scout-issues.md`) and skips unchecked tasks automatically.

### Standalone Offline Morning Standup Dashboard (`morning-report.html`)
- **Files:** `src/report/html-renderer.ts`, `src/report/templates/morning-report.template.html`, `src/report/schema.ts`
- Zero external CDNs, zero backend server required — opens directly in any browser.
- Displays:
  - Synthesized Executive Brief + Shift Status, Duration, Crash Recoveries, and Cost-per-Verified-Fix.
  - Before/After SonarQube Quality Gate metrics.
  - Categorized review queues: **Green (Ready PRs)**, **Yellow (Draft PRs + Checklists)**, **Red (Untouched Security Escalations + Patch Hints)**, and **Skipped/Blocked**.
  - **Agent Crew Telemetry** table (runs, passes, vetoes, fallbacks, tokens, avg latency per agent).
  - Chronological **Shift Timeline** with highlighted `CRASH_RECOVERED`, `CRITIC_VETOED`, `PROVIDER_FALLBACK`, and `PR_OPENED` events.

### Live Hosting & Morning Notifications
1. **GitHub Pages Auto-Deploy (`src/report/pages-deployer.ts`):**
   - Publishes `morning-report.html` to an isolated orphan `gh-pages` branch in a temp directory (never touching `main`), writes both `/reports/<shiftId>/index.html` and root `/index.html`, auto-enables GitHub Pages via `gh api`, and polls until HTTP 200 live.
2. **Slack Block Kit (`src/notify/slack.ts`, `src/notify/templates/slack-morning.template.json`):**
   - Supports Incoming Webhook (`SLACK_WEBHOOK_URL`) or Bot API (`SLACK_BOT_TOKEN` + `SLACK_CHANNEL_ID`).
   - Sends a scannable morning briefing with file summaries, cost/crash footer, and a clickable **"Open Live Morning Report"** button (when Pages is deployed). Enforces per-shift idempotency via `SLACK_NOTIFIED` events.
3. **WhatsApp via CallMeBot (`src/notify/whatsapp.ts`):**
   - Formats a mobile-friendly WhatsApp summary (`<= 1,450 chars`) with PR links, Red escalations, executive brief, and live report URL. Masks phone numbers in logs and enforces per-shift idempotency via `WHATSAPP_NOTIFIED` events.

---

## 10. CLI Commands, Tirion Slash Commands & Operational Scripts

### Tirion Interactive Slash Commands (`.tirion/prompts/`)
| Slash Command | Underlying CLI Command | Purpose |
| :--- | :--- | :--- |
| `/scout <repo>` | `npx tsx src/cli.ts agent scout ...` | Auto-provision/scan SonarCloud + run `ScoutAgent` + `ScoutCritic` → `scout-issues.md` |
| `/assess` | `npx tsx src/cli.ts agent assess ...` | Run `RiskAssessorAgent` + `RiskAssessorAdvisor` → `assessment.md` |
| `/fix [maxTasks]` | `npx tsx src/cli.ts agent fix ...` | Auto-assess if needed, then run `Fixer → Verifier → Publisher` loop |
| `/standup` | `npx tsx src/cli.ts agent report ...` | Run `ReporterAgent` + `StandupSynthesizer` → `morning-report.html` & `summary.md` |
| `/nightshift <repo>` | `npx tsx src/cli.ts nightshift ...` | Full end-to-end unattended overnight pipeline |
| `/dz-status` | `npx tsx src/cli.ts shift status ...` | Inspect active shift progress, PR counts, Red escalations, and remaining queue |

### Full CLI Reference (`src/cli.ts`)
```bash
# Pre-flight environment, binary, API key, & SQLite WAL integrity check
npm run dev -- doctor

# Modular agent stages
npm run dev -- agent scout [repoUrlOrPath] [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--new-shift]
npm run dev -- agent assess [--shift-id <uuid>]
npm run dev -- agent fix [maxTasks] [--dry-run] [--pillar quality|coverage|docs] [--task-id <id>]
npm run dev -- agent report [--shift-id <uuid>] [--no-ai] [--notify]

# Full overnight shift lifecycle
npm run dev -- nightshift [repoUrlOrPath] [--duration-min 375] [--budget 5.00] [--max-tasks <n>] [--dry-run]
npm run dev -- shift start --target <repoPath> [--sonar-project <key>] [--duration-min 375] [--budget 5.00] [--dry-run-publish]
npm run dev -- shift resume [--shift-id <uuid>] [--dry-run-publish]
npm run dev -- shift status [--shift-id <uuid>]

# Reporting, deployment & notifications
npm run dev -- report render [--shift-id <uuid>]
npm run dev -- report deploy [--shift-id <uuid>] [--repo owner/repo] [--notify]
npm run dev -- report notify [--channel slack|whatsapp|all] [--shift-id <uuid>] [--text "..."] [--dry-run]
```

### Operational Shell Scripts
- **`scripts/run-overnight.sh`:** Runs `doctor` pre-flight and launches a 6+ hour (`375m`) unattended shift wrapped in Linux `systemd-inhibit --what=sleep:idle` so the host never auto-suspends overnight.
- **`scripts/crash-drill.sh`:** Automated Pull-the-Plug (`kill -9`) verification drill: starts a live shift, waits 25s for an in-flight task, sends `SIGKILL`, confirms the target repo's `main` branch is 100% clean (`git status --short`), resumes the shift, and verifies `CRASH_RECOVERED` + zero duplicate PRs.

---

## 11. Environment Configuration Reference

Validated at startup by Zod in `src/config/env.ts` (template in `.env.example`):

| Group | Environment Variables | Default / Behavior |
| :--- | :--- | :--- |
| **Google AI Studio (Omega Primary + Tirion Fallback)** | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), `GOOGLE_OPENAI_BASE_URL`, `OMEGA_PRIMARY_MODEL`, `OMEGA_FAST_MODEL` | `gemini-3-flash-preview` (primary), `gemini-3.5-flash-lite` (fast) |
| **Judge BYOK Override** | `OMEGA_BASE_URL`, `OMEGA_API_KEY` | Optional; routes all Omega agents to any OpenAI-compatible endpoint |
| **Inferway (Tirion Primary + Multi-Key Pool)** | `INFERWAY_API_KEY`, `INFERWAY_API_KEY_1..N`, `INFERWAY_API_KEYS`, `INFERWAY_BASE_URL`, `TIRION_PRIMARY_PROFILE`, `TIRION_SECONDARY_PROFILE`, `TIRION_FALLBACK_PROFILE`, `TIRION_UTILITY_PROFILE` | `qwen4-35b-a3b-uncensored` → `qwen3-8-27b-uncensored` → `gemini-3-flash-preview` |
| **Timeouts, State & Budget** | `LLM_REQUEST_TIMEOUT_MS` (120000), `TIRION_TASK_TIMEOUT_SEC` (480), `LARK_MAX_BUDGET_USD` (5.00), `LARK_MAX_TASK_TOKENS` (180000), `LARK_STATE_DIR` (`.lark`), `LARK_RUNS_DIR` (`runs`) | Legacy `DRIFTZERO_*` and `.driftzero` automatically supported as fallbacks |
| **SonarQube Cloud & GitHub** | `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`, `SONAR_BASE_URL` (`https://sonarcloud.io`), `SONAR_AUTO_PROVISION` (`true`), `GITHUB_TOKEN` | Auto-provisions & scans repos under `SONAR_ORG` when enabled |
| **GitHub Pages (Optional)** | `LARK_PAGES_REPO`, `LARK_PAGES_BRANCH` (`gh-pages`), `LARK_PAGES_ENABLED` | Auto-deploys `morning-report.html` and attaches live HTTPS URL to notifications |
| **Slack (Optional)** | `SLACK_WEBHOOK_URL` *(preferred)* or `SLACK_BOT_TOKEN` + `SLACK_CHANNEL_ID`, `SLACK_NOTIFY_ENABLED` | Sends Block Kit morning summary on shift completion |
| **WhatsApp / CallMeBot (Optional)** | `CALLMEBOT_PHONE`, `CALLMEBOT_API_KEY`, `CALLMEBOT_BASE_URL`, `WHATSAPP_NOTIFY_ENABLED` | Sends compact mobile summary via CallMeBot GET API |

---

## 12. Complete Codebase Directory Map

```text
lark/
├── assets/
│   └── lark-architecture.png         # System architecture diagram
├── .tirion/prompts/                  # 6 interactive Tirion slash commands (/scout, /assess, /fix, /standup, /nightshift, /dz-status)
├── scripts/
│   ├── run-overnight.sh              # 6+ hour unattended runner with systemd-inhibit
│   └── crash-drill.sh                # Automated SIGKILL pull-the-plug recovery test
├── src/
│   ├── cli.ts                        # CLI parser, doctor, modular stage & shift commands
│   ├── config/
│   │   ├── env.ts                    # Zod env validation + multi-key Inferway collector
│   │   └── policy.ts                 # Redline paths, protected configs, forbidden suppressions, secret regexes, diff caps, pricing table
│   ├── agents/
│   │   ├── scout.ts                  # Agent 1: Multi-pillar discovery + Omega ScoutCritic
│   │   ├── risk-assessor.ts          # Agent 2: Blast-radius triage + Omega RiskAssessorAdvisor
│   │   ├── fixer.ts                  # Agent 3: Omega FixerOrchestrator (4 tools) + Headless Tirion
│   │   ├── verifier.ts               # Agent 4: Closed 5-stage gate + Omega AdversarialCodeCritic + Memory promotion
│   │   ├── publisher.ts              # Agent 5: Omega PublisherAuthor + idempotent Git/GitHub PR shipper
│   │   └── reporter.ts               # Agent 6: Crew telemetry + Omega StandupSynthesizer + atomic report writer
│   ├── omega/
│   │   ├── harness.ts                # Future AGI Omega Harness, 6-agent Society, Checkpointer, MemoryView, Governed Executor
│   │   ├── memory.ts                 # Fail-closed FileMemoryStore wrapper (@future-agi/omega-memory)
│   │   ├── models.ts                 # Rate-limited multi-key rotating pool (Google Gemini + Inferway)
│   │   ├── pipeline.ts               # Main durable shift loop, batch /assess, Omega checkpoints, mid-shift Sonar refresh
│   │   ├── recovery.ts               # Deterministic SIGKILL startup recovery, /proc orphan reaper, PR reconciliation
│   │   └── json-utils.ts             # Resilient JSON extraction from LLM outputs
│   ├── tirion/
│   │   ├── runner.ts                 # Headless Tirion runner, tiered key rotation, circuit breaker, --resume & checkpoint failover
│   │   ├── context-packer.ts         # Deterministic surgical context pack (±45 lines, Sonar rule docs, test samples, fast test cmd)
│   │   ├── prompt-builder.ts         # 6-section structured prompt builder + Attempt 2 critic feedback injection
│   │   └── parser.ts                 # JSONL stream parser, exit classifier, Retry-After parser, progress checkpoint extractor
│   ├── engines/
│   │   ├── sonarqube-client.ts       # SonarQube Cloud REST API, rule cache, auto-provisioning & sonar-scanner runner
│   │   ├── risk-engine.ts            # Deterministic 0-100 blast-radius scorer & import fan-in counter
│   │   ├── diff-hygiene.ts           # Scope, diff-cap, rule-tampering & secret-leakage auditor
│   │   ├── doc-drift-analyzer.ts     # TS Compiler API code-to-docs drift detector (6 drift kinds)
│   │   ├── test-quality-audit.ts     # TS Compiler API anti-vacuous test auditor & coverage gate
│   │   └── coverage-scanner.ts       # LCOV parser & Sonar/LCOV uncovered file candidate selector
│   ├── git/
│   │   ├── worktree-manager.ts       # Isolated worktree lifecycle, node_modules symlinking, orphan pruning
│   │   ├── github-publisher.ts       # Idempotent gh pr list/create, branch push retry, PR body formatter
│   │   └── repo-resolver.ts          # Local path / GitHub URL / slug resolver, Sonar config resolver, test command detector
│   ├── state/
│   │   ├── db.ts                     # SQLite WAL schema (6 tables) & integrity verification
│   │   ├── repository.ts             # Transactional CRUD, priority claiming, lock management
│   │   ├── ledger.ts                 # Dual-accounting TokenBudgetLedger & per-agent telemetry
│   │   └── event-log.ts              # Secret-redacted SQLite + JSONL event logger & SIGKILL JSONL repair
│   ├── report/
│   │   ├── html-renderer.ts          # Standalone offline HTML Morning Standup renderer
│   │   ├── pages-deployer.ts         # Orphan gh-pages deployer + live HTTP 200 verifier
│   │   ├── stage-markdown.ts         # scout-issues.md & assessment.md writers + checkbox opt-out parser
│   │   ├── schema.ts                 # Zod schema for MorningReportPayload
│   │   └── templates/morning-report.template.html
│   └── notify/
│       ├── slack.ts                  # Slack Block Kit notifier (Webhook + Bot API)
│       ├── whatsapp.ts               # WhatsApp notifier via CallMeBot
│       └── templates/slack-morning.template.json
├── tests/
│   ├── unit/                         # 23 unit test suites covering every agent, engine, failover & notifier
│   └── integration/                  # 2 integration suites: crash recovery & Git worktree isolation
└── runs/<shift-id>/                  # Per-shift artifacts: scout-issues.md, assessment.md, shift-log.jsonl, summary.md, morning-report.{json,html}
```

---

## License

MIT
