# MASTER SPECIFICATION & ARCHITECTURAL DIRECTIVE
## Project: DriftZero — Trust-First Autonomous Repo Maintainer
### Event: WeMakeDevs Night Shift 2026 Hackathon Submission

---

## 1. CRITICAL DIRECTIVE FOR THE AI AGENT READING THIS FILE

You are acting as the **Principal Systems Architect and Lead Engineer** for our WeMakeDevs Night Shift 2026 hackathon entry: **DriftZero**.

**DO NOT write application code yet.**  
**DO NOT rush or produce surface-level summaries.**

The **product concept, scope boundaries, and core feature pillars** for DriftZero are now **locked in** (see Section 7). Your job is to **think as deeply as possible from first principles**, analyze every rule, constraint, judging criterion, and feature requirement below, and **design the highest-scoring, most reliable, judge-proof system architecture and implementation blueprint possible**.

### Your Immediate Deliverable
Take all the time and reasoning depth required to:
1. Analyze every requirement, disqualification trap, scoring vector, and locked DriftZero feature in this document.
2. Design the complete system architecture, agent orchestration topology, deterministic discovery engines (SonarQube quality, coverage gaps, code-to-docs drift), blast-radius risk tiering engine, crash-recovery mechanics, cost/safety guardrails, and interactive Morning Standup Dashboard.
3. Create a dedicated folder in the **root directory** of this repository (for example, `architecture_plan/`) containing a complete, modular suite of **extremely detailed Markdown files** that fully specify the system and provide a step-by-step implementation blueprint.

Every decision you make must be justified with clear engineering trade-offs, concrete data structures, exact file/folder layouts, failure-mode analyses, and zero hand-waving.

---

## 2. HACKATHON OVERVIEW & DEADLINE

- **Event:** WeMakeDevs Night Shift Hackathon 2026
- **Submission Deadline:** **December 23, 2026 at 11:59 PM IST**
- **Timeline Constraint:** Because a real 6+ hour unattended run must execute before submission (targeting Dec 21 night, with Dec 22 night as buffer), the architecture must be cleanly scoped and buildable within 2–2.5 days of implementation (Dec 19–21 daytime).
- **Core Premise:** Build an autonomous AI agent system that operates unattended while engineers sleep (minimum 6 continuous hours), survives abrupt termination ("pull-the-plug" crash recovery), maintains strict code quality, and delivers an actionable Morning Report.
- **Judging Panel Profile:** Senior engineers, Staff/Principal engineers, SREs, and engineering leaders from companies including Netflix, Amazon, Uber, Meta, Microsoft, and Adobe. They value real-world engineering rigor, reliability, verifiable results, and genuine trust over flashy toy demos.

---

## 3. PRIZE STRUCTURE & TARGETS

| Prize Category | Award | Eligibility & Selection Criteria |
| :--- | :--- | :--- |
| **Best Use of Both Tools** | **$1,500** cash | Highest combined score out of 100 (Sonar + Future AGI + WeMakeDevs) |
| **Best Use of Tirion** | **$1,000** cash | Highest Tirion sub-score (selected by Sonar) |
| **Best Use of Omega** | **$1,000** cash | Highest Omega sub-score (selected by Future AGI) |
| **Best Morning Report** | **AirPods 5** (per team member) | Bonus prize for the smartest, most useful, or most memorable handover report |
| **Best Social Media Post** | **Keychron Mechanical Keyboard** | Bonus prize; post on both X and LinkedIn tagging Sonar, Future AGI, and WeMakeDevs |
| **GitHub Star Raffle** | **Apple HomeView** | Star Omega on GitHub before submission closes |

*Note: A team may win at most one cash prize, but can stack bonus prizes (e.g., $1,500 + AirPods 5).*

---

## 4. EXACT JUDGING RUBRIC (100 POINTS)

Your design must explicitly optimize for every point in this rubric:

1. **Tirion & SonarQube Integration — 25 Points (Judged by Sonar)**
   - Project must be built with Tirion.
   - Real SonarQube issues (bugs, code smells, security hotspots, coverage gaps) must be detected and visibly resolved.
   - Clean SonarQube Quality Gate pass on real, non-trivial code.
2. **Omega Runtime & Durability — 25 Points (Judged by Future AGI)**
   - Distinct, well-scoped agents handing work off to one another.
   - Clean checkpointing and crash recovery (zero duplicated work, zero corrupted state or duplicate PRs on abrupt restart).
   - Readable, authentic 6+ hour execution log.
3. **Synergy Between Both Tools — 20 Points (Joint)**
   - **Basic tier (qualifies only):** Built with Tirion, runs on Omega.
   - **Winning tier (required target):** Omega agents actively integrate with Tirion and SonarQube during the overnight shift (invoking Tirion headlessly to fix code, write missing tests, and reconcile doc drift, and gating all outcomes on test suites + SonarQube verification).
4. **Real-World Engineering Value & Trust — 20 Points (Judged by WeMakeDevs)**
   - Core question: *"Would a real engineering team actually leave this running overnight on a real repository?"*
   - Evaluates usefulness, safety, autonomy, signal-to-noise ratio, and resistance to reckless AI behavior.
5. **Demo Video — 10 Points**
   - Maximum length: **3 minutes**.
   - Must clearly demonstrate: Tirion, live Omega agents, the pull-the-plug crash & recovery test, and the Morning Report.

---

## 5. NON-NEGOTIABLE RULES & DISQUALIFICATION TRAPS

Violating **any** of the following results in immediate disqualification:

1. **Dual-Tool Mandate:** Both **Tirion** and **Omega** must be genuinely used. Single-tool projects are disqualified from all prizes.
2. **Authentic 6-Hour Continuous Unattended Run:**
   - The system must run completely unattended for at least **6 continuous hours**.
   - Authentic execution logs must be saved and committed in a `runs/` directory in the repository.
   - Faked logs, artificial `sleep()` padding with no real work, or staged runs = instant disqualification.
3. **Pull-the-Plug Recovery Test:**
   - Killing the running process abruptly mid-task (e.g., `SIGKILL` / `Ctrl+C` / closing terminal) and restarting it must resume cleanly from the last checkpoint without repeating already-completed tasks or leaving corrupted files/branches/worktrees.
   - **Critical Constraint:** For top finalists, **the judges will run the pull-the-plug test themselves** on their own environment. Setup, reproducibility, and recovery reliability must be bulletproof.
4. **SonarQube Quality Gate Integrity:**
   - The repository's `main` branch must pass the hackathon's SonarQube Quality Gate.
   - Weakening, bypassing, disabling, or altering Quality Gate rules = disqualification.
5. **Repository Hygiene:**
   - Public GitHub repository.
   - Valid open-source license (e.g., MIT).
   - Clear, reproducible `README.md`.
   - Zero committed secrets, API keys, or credentials.
   - No proprietary/employer code or data.
6. **Target Codebase Realism:**
   - The overnight shift runs on a forked real, medium-sized open-source repository with genuine SonarQube issues, uncovered files, and documentation drift (not a trivial toy repo).

---

## 6. MANDATORY SPONSOR TOOL CONSTRAINTS

### A. Tirion (by Sonar)
- AI coding agent (CLI/desktop) supporting Bring-Your-Own-Model (BYOM) across 31+ providers (including Google Gemini API, OpenRouter, etc.).
- Integrates with SonarQube Cloud via SonarQube MCP to read quality gates, bugs, security hotspots, coverage metrics, and vulnerable dependencies.
- Supports **headless unattended execution** via CLI flags (e.g., `tirion --prompt`, `--prompt-permission-mode`, `--timeout`, `--format result-json`), allowing Omega agents to invoke Tirion programmatically during the overnight shift.

### B. Omega (by Future AGI)
- Open-source durable agent framework (TypeScript/Node.js or Python).
- **Hard Runtime Requirement (Node.js):** Requires **Node.js 22.18+**.
- **Hard Package Requirement:** Must use official packages under the `@future-agi/` scope:
  - `@future-agi/omega-core`
  - `@future-agi/omega-sdk`
  - `@future-agi/omega-memory`
  - *(NEVER install packages from the unrelated `@omega` npm scope.)*
- Provides multi-agent orchestration, handoffs, durable checkpointing, and persistent memory.

### C. SonarQube Cloud
- Connected to both our public GitHub repository (for our own `main` Quality Gate) and the forked target open-source repository (for overnight scanning and verification).
- Acts as the hard automated quality, coverage, and security gate for all overnight code changes.

### D. Model & Cost Constraints
- We have access to frontier models (e.g., `gemini-4-neon` via paid API/OpenRouter) as well as faster/cheaper models for routing/triage/summarization.
- Note on `gemini-4-neon`: High output/thinking token cost ($3/1M input, $15/1M output) and strict multi-turn tool-call thought-signature handling (and strict parameter bounds). Any 6-hour design must account for token economics, smart model routing, rate limits, and API resilience.

---

## 7. LOCKED PRODUCT CONCEPT & CORE FEATURE SPECIFICATION: DRIFTZERO

### 7.1 Product Identity
**DriftZero** is a **Trust-First Autonomous Repo Maintainer** built around one promise: **zero quality drift, zero coverage drift, and zero documentation drift while you sleep—without reckless AI changes.**

Rather than building a generic SonarQube auto-fixer (which many hackathon teams will attempt) or an unreliable event-driven GitHub issue bot (which stalls overnight without synthetic issues), DriftZero operates **one unified, durable Omega pipeline** that chews through a real, deterministic overnight backlog across **three high-value drift pillars**.

### 7.2 The Three Overnight Drift Pillars (Unified Single Pipeline)
Every discovered task—regardless of pillar—flows through the exact same checkpointed Omega workflow:
`Discover → Deduplicate & Prioritize → Blast-Radius Risk Score → Isolated Git Worktree → Headless Tirion Execution → Verification Gate (Tests + SonarQube + Diff Audit) → PR Packaging or Morning Escalation`.

1. **Pillar 1 — Quality & Security Drift Remediation (SonarQube Core)**
   - Queries SonarQube Cloud for real bugs, code smells, maintainability issues, and security hotspots on the target repository.
   - Resolves safe and medium-risk issues via headless Tirion; strictly escalates high-risk security hotspots without modifying code.
   - Verifies every fix against both the repository's existing test suite and SonarQube checks (ensuring zero new issues or regressions).

2. **Pillar 2 — Coverage & Regression Hardening (Test Drift)**
   - Identifies SonarQube-flagged uncovered or under-tested files and critical execution paths.
   - Invokes headless Tirion to write real, meaningful unit tests targeting actual behavior and edge cases.
   - Includes automated **test-quality verification** (must pass test runner, must increase measurable coverage, and must reject vacuous/tautological tests or skipped assertions).

3. **Pillar 3 — Code-to-Docs Drift Reconciliation (Doc Drift)**
   - Deterministically extracts ground truth directly from the codebase (e.g., exported functions/APIs, CLI flags/commands, environment variables, package scripts, config schemas, API routes) and compares it against `README.md` and `docs/`.
   - Flags concrete, verifiable mismatches (renamed flags, missing env vars, outdated scripts, stale API signatures) rather than subjective prose opinions.
   - Invokes headless Tirion to update documentation accurately with zero hallucinated claims, verified via diff audit and link/syntax checks.

### 7.3 Explicit Scope Boundaries (Non-Goals)
To protect 6-hour authenticity, judge reproducibility, and our 5-day build schedule, DriftZero **explicitly excludes**:
- Event-driven GitHub issue triage or attempting to reproduce vague natural-language bug reports overnight (high flakiness, empty 3:00 AM queue on forked repos unless artificially seeded, runaway exploratory token costs).
- Auto-merging Pull Requests (humans always retain final merge authority).
- Modifying high-risk security/auth/payment/infrastructure code autonomously.

### 7.4 Trust-First Guardrails & Safety Features (Core Differentiators)
1. **Blast-Radius Risk Tiering Engine**
   - Every task is deterministically scored before Tirion ever touches a file (combining file sensitivity paths, SonarQube severity/type, number of affected files/callers, and pillar type):
     - **Tier 1 — Low Risk (Green):** Safe code smells, isolated unit tests, verified README/doc flag or script mismatches → **Open Ready-to-Review PR**.
     - **Tier 2 — Medium Risk (Yellow):** Logic bug fixes, multi-file edits, non-trivial refactors → **Open Draft PR** with explicit review checklist and risk notes.
     - **Tier 3 — High Risk (Red):** Auth, crypto, billing/payment, core architecture, or SonarQube Security Hotspots → **DO NOT touch code or open a PR**. Produce a structured human advisory note with root-cause context and suggested fix strategy in the Morning Report.
2. **Isolated Git Worktree Sandboxing**
   - Every task executes inside its own temporary Git worktree and deterministic branch (`driftzero/<pillar>/<task-id>`).
   - The target repo's `main` branch is never dirtied or corrupted.
   - Failed, rejected, or aborted attempts are cleanly discarded and worktrees pruned.
3. **Closed Self-Verifying Gate (No Unverified PRs)**
   - A task can only produce a PR if:
     1. Headless Tirion exits cleanly within its timeout and diff-size guardrails.
     2. The repository's automated test suite passes completely.
     3. SonarQube verification confirms the targeted issue/coverage improved with zero regressions.
     4. Diff hygiene check confirms no secret leakage, no unrelated file edits, and no weakened lint/test/Sonar rules.
   - Failed verification triggers bounded retry with structured failure feedback (e.g., max 2 retries), after which the task is cleanly marked `SKIPPED/FAILED` with full diagnostics so the shift moves on without infinite loops.
4. **Hard Dollar Budget Cap & Token Economics**
   - Strict configurable per-shift dollar ceiling (e.g., `$5` / `$10`) and per-task token/cost ceiling.
   - Real-time ledger tracking input/output/thinking tokens across every Omega agent call and headless Tirion invocation.
   - Smart model routing (lightweight/cheap models for triage, classification, and report assembly; frontier coding models reserved for Tirion code/test fixes).
   - Hitting the budget cap triggers graceful shift termination and immediate Morning Report generation—never runaway API spend.
5. **Judge-Proof Pull-the-Plug Durability & Idempotency**
   - Every task state transition is persisted atomically via Omega checkpoints + durable local state store (e.g., SQLite with WAL mode or atomic JSONL/checkpoint journal).
   - On restart after `SIGKILL` / `Ctrl+C` / terminal termination:
     - Detects any in-flight task interrupted mid-execution.
     - Safely cleans up orphaned Git worktrees or partial uncommitted edits.
     - Checks existing branches/PRs idempotently so completed tasks are **never** repeated and duplicate PRs are **never** opened.
     - Records a visible `CRASH_RECOVERED` event in the execution log and Morning Report timeline, then resumes from the exact next pending step.

### 7.5 Interactive Morning Standup Dashboard (Bonus Prize Target: AirPods 5)
DriftZero generates a self-contained, interactive HTML Morning Report (plus structured JSON/Markdown summary) updated incrementally after every task and finalized at shift end:
- **Executive Before vs. After Scorecard:** SonarQube Quality Gate status, total issues resolved, security hotspots flagged, test coverage delta, and doc-drift mismatches fixed.
- **Risk-Tiered Morning Review Queue (Actionable Tabs):**
  - **Green Tab (Ready to Merge):** Low-risk verified PRs with direct GitHub links, diff stats, and verification badges.
  - **Yellow Tab (Needs Eyes — Draft PRs):** Medium-risk Draft PRs with blast-radius explanation and reviewer focus points.
  - **Red Tab (Intentionally Untouched — Escalations):** High-risk findings/hotspots DriftZero refused to modify, with detailed human action plans.
  - **Skipped / Blocked Tab:** Tasks that failed verification or hit retry limits, with exact failure reasons (builds huge trust with senior engineers).
- **Full Overnight Shift Receipt:**
  - Interactive chronological 6+ hour shift timeline showing every agent handoff, task duration, verification result, and explicit crash/recovery checkpoint markers.
  - Exact **Cost-per-Verified-Fix** ledger (total spend vs. budget cap, token breakdown by pillar and model).

---

## 8. REQUIRED OUTPUT: ROOT-LEVEL PLANNING FOLDER

Create a new folder in the root directory (e.g., `architecture_plan/`) and populate it with deeply detailed, production-grade Markdown files. You may organize the files however you think is cleanest, provided you cover **all** of the following areas in extreme depth:

1. **Executive Concept & Rubric Alignment**
   - Summary of DriftZero's 3-pillar + trust-first positioning, why it outperforms generic SonarQube bots and event-driven GitHub bots, and an explicit point-by-point mapping against the 100-point rubric and bonus prizes.
2. **System Architecture & Technical Decisions (ADRs)**
   - Full architecture diagrams (Mermaid/ASCII), component boundaries, data flow, and exact repository directory structure.
   - Explicit ADRs justifying runtime (Node.js 22.18+ TypeScript), storage/checkpoint engine, deterministic doc-drift analyzer design, git worktree manager, and multi-model routing strategy.
3. **Agent Topology, Handoffs & Omega Memory Design**
   - Detailed specification of every Omega agent (`Scout`, `RiskAssessor`, `Fixer/TirionOrchestrator`, `Verifier`, `Publisher`, `Reporter`, etc.): role, inputs, outputs, strict JSON schemas, handoff rules, `@future-agi/omega-memory` read/write patterns, and termination conditions.
4. **Tirion + Omega + SonarQube + Doc-Drift Deep Integration Spec**
   - Exact CLI invocation contracts for headless Tirion (`tirion --prompt ...`), timeout/permission modes, structured output parsing, SonarQube Cloud API/MCP queries, test-coverage + test-quality validation, deterministic code-to-docs drift detection algorithms, and bounded retry/circuit-breaker logic.
5. **Durability, Idempotency & Pull-the-Plug Recovery Spec**
   - Exact task & shift state machine, SQLite/checkpoint schema, atomic write strategy, git worktree lifecycle & orphan cleanup protocol, idempotent branch/PR reconciliation, and step-by-step proof of recovery if killed with `SIGKILL` at *any* millisecond of execution.
6. **Morning Standup Dashboard Specification (Bonus Prize Target)**
   - Exact JSON report schema, incremental regeneration strategy, interactive HTML/CSS/JS UI layout (standalone zero-server single-file HTML), metrics formulas, timeline visualization, and handover UX tailored to Staff/Principal engineering judges.
7. **Failure Modes, Guardrails, Security & Cost Control**
   - Comprehensive threat/failure matrix: rate limits, API outages, Gemini thought-signature/tool-call errors, runaway loops, flaky tests, secret leakage prevention, diff-size/rule-tampering guards, and hard dollar budget enforcement.
8. **Target Repository Strategy & 6-Hour Run Protocol**
   - Concrete selection criteria (and candidate examples) for the forked real OSS repository, SonarQube Cloud setup for both repos, 15-minute pre-flight stress test & `Ctrl+C` crash drill protocol, authentic 6+ hour shift execution checklist, and `runs/` log format.
9. **Step-by-Step Implementation Plan**
   - Sequenced, dependency-ordered build phases mapped cleanly to the Dec 19–23 schedule, with concrete file paths, Tirion build-workflow checkpoints, unit tests, and SonarQube Quality Gate verification gates so implementation proceeds cleanly with zero ambiguity.

---

## 9. QUALITY BAR FOR YOUR RESPONSE

- **Depth over brevity:** Write as if a senior engineering team is going to build directly from these files without asking clarifying questions.
- **Concrete over abstract:** Include exact schemas, state transitions, CLI flags, file trees, risk-scoring formulas, and edge-case handling.
- **Judge-proof:** Constantly stress-test your own design against two questions:
  1. *"What happens if a judge kills the process right here?"*
  2. *"What happens if this runs unsupervised for 6 hours straight at 3:00 AM?"*

Begin your deep analysis now and create the planning folder and Markdown files in the root directory.
