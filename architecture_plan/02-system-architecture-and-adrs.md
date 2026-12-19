# 02 — System Architecture & Architectural Decision Records (ADRs)

This document defines DriftZero's end-to-end architecture, component boundaries, repository layout, and the formal Architectural Decision Records (ADRs) that govern every engineering trade-off.

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
    subgraph ControlPlane["DriftZero Overnight Control Plane (Node.js 22.24+ / TypeScript)"]
        CLI["CLI & Overnight Runner\n(src/cli.ts + systemd-inhibit)"]
        Harness["Omega Durable Harness\n(@future-agi/omega-sdk: defineHarness)\nMemory Event Log + Governed Commands"]
        StateDB[("SQLite WAL State Store\n(.driftzero/state.sqlite)\nShifts, Tasks, Attempts, Ledger, Events")]
        OmegaMem[("Omega Memory Store\n(@future-agi/omega-memory)\nVerified Fix Patterns + Failure Lessons")]
        Router["2-Model Provider Router\n(withModelFallbacks + withModelRateLimit)\nPrimary: Google Gemini 3 Flash / 3.5 Flash-Lite\nFallback: Inferway Qwen4 / Qwen3.8"]
        Budget["Hard Budget & Token Ledger\n(Per-Shift Cap + Per-Task Cap)"]
    end

    subgraph Agents["Omega Multi-Agent Pipeline (Sequential Durable Handoffs)"]
        Scout["1. Scout Agent\n(Deterministic Engines + Omega Triage)"]
        Risk["2. RiskAssessor Agent\n(Deterministic Blast-Radius Engine\n+ Tier 3 Escalation Writer)"]
        Fixer["3. Fixer Agent\n(Worktree Sandbox + Headless Tirion Runner)"]
        Verifier["4. Verifier Agent\n(Tests + Anti-Vacuous AST + SonarQube + Diff Hygiene)"]
        Publisher["5. Publisher Agent\n(Idempotent Push + PR / Draft PR / Escalation)"]
        Reporter["6. Reporter Agent\n(Incremental JSON + Standalone HTML Dashboard)"]
    end

    subgraph ExternalTools["External Systems & Isolated Execution"]
        Worktree["Isolated Git Worktree\n(.driftzero/worktrees/<task-id>)\nBranch: driftzero/<pillar>/<task-id>"]
        Tirion["Headless Tirion CLI (v0.5.0)\nBuild: Inferway qwen/qwen4-35b-a3b-uncensored\nFallback: Google gemini-3-flash-preview"]
        SonarMCP["SonarQube Cloud Hosted MCP\n(https://api.sonarcloud.io/mcp — 19 Tools)"]
        SonarAPI["SonarQube Cloud REST API + sonar-scanner\n(https://sonarcloud.io/api/*)"]
        GitHub["GitHub (Forked Target OSS Repo)\n(gh CLI / REST API — Never auto-merges)"]
    end

    CLI --> Harness
    Harness --> StateDB
    Harness --> OmegaMem
    Harness --> Budget
    Harness --> Agents

    Scout --> Risk
    Risk -- "Tier 1 (Green) / Tier 2 (Yellow)" --> Fixer
    Risk -- "Tier 3 (Red — Untouched)" --> Reporter
    Fixer --> Verifier
    Verifier -- "Fail & retries < 2" --> Fixer
    Verifier -- "Pass" --> Publisher
    Verifier -- "Fail & retries >= 2 (SKIPPED)" --> Reporter
    Publisher --> Reporter

    Scout -. "Query issues & coverage" .-> SonarAPI
    Fixer --> Worktree
    Fixer --> Tirion
    Tirion -. "Live MCP queries" .-> SonarMCP
    Tirion --> Worktree
    Verifier --> Worktree
    Verifier -. "Verify delta" .-> SonarAPI
    Publisher --> GitHub

    Agents -. "Omega LLM calls" .-> Router
    Router --> Budget
    Tirion -. "Usage JSON" .-> Budget
    Reporter --> Dash["runs/<shift-id>/morning-report.html\nruns/<shift-id>/shift-log.jsonl"]
```

---

## 2. Single-Task Data Flow Across the Three Drift Pillars

Every discovered task — whether from Pillar 1 (Quality/Security), Pillar 2 (Coverage), or Pillar 3 (Doc Drift) — normalizes into a single canonical `DriftTask` record and travels through the **exact same checkpointed pipeline**:

```mermaid
flowchart LR
    P1["Pillar 1: SonarQube\nBugs, Smells, Hotspots"] --> Norm["Canonical DriftTask\n+ SHA-256 Dedupe Key"]
    P2["Pillar 2: Coverage\nUncovered Files/Lines"] --> Norm
    P3["Pillar 3: Doc Drift\nAST/CLI/Env vs Docs"] --> Norm

    Norm --> Score["Blast-Radius Risk Engine\n(0–100 Deterministic Score)"]
    Score -- "Score 0–34 (Tier 1 Green)" --> WT["Create Git Worktree"]
    Score -- "Score 35–69 (Tier 2 Yellow)" --> WT
    Score -- "Score 70–100 / Hotspot (Tier 3 Red)" --> Esc["No Code Edit\nGenerate Human Advisory"]

    WT --> Tir["Headless Tirion Execution\n(Bounded Timeout + Diff Guard)"]
    Tir --> Gate{"Closed Verification Gate\n1. Clean Exit\n2. Tests Pass\n3. Coverage/Sonar Delta\n4. Diff Hygiene"}
    Gate -- "PASS" --> Pub["Idempotent Push & PR\n(Green: Ready PR | Yellow: Draft PR)"]
    Gate -- "FAIL (attempt < 2)" --> Retry["Inject Structured Failure\nFeedback → Retry"]
    Retry --> Tir
    Gate -- "FAIL (attempt == 2)" --> Skip["Discard Worktree\nMark SKIPPED_FAILED"]

    Pub --> Rep["Atomic Incremental\nMorning Report Update"]
    Skip --> Rep
    Esc --> Rep
```

---

## 3. Two-Model BYOM Provider Routing Architecture

DriftZero separates **control-plane reasoning (Omega)** from **multi-turn repository editing (Headless Tirion)** across two verified zero-cost providers, eliminating single-provider quota bottlenecks while staying 100% env-var portable for judges:

```mermaid
flowchart LR
    subgraph OmegaPlane["Omega Control Plane (Orchestration, Advisories, Summaries)"]
        O1["Primary: Google AI Studio\ngemini-3-flash-preview\n(1M ctx, ~3.1s, tools+reasoning)"]
        O2["Fast/Utility: Google AI Studio\ngemini-3.5-flash-lite\n(1M ctx, ~2.8s, JSON/triage)"]
        O3["Fallback on 429/503: Inferway\ninferway/qwen3.8-27b-uncensored\n(256K ctx, free lane)"]
        O1 -. "429 / 503" .-> O2
        O2 -. "429 / 503" .-> O3
    end

    subgraph TirionPlane["Headless Tirion Execution Plane (Code, Tests, Docs)"]
        T1["Primary Build: Inferway\nqwen/qwen4-35b-a3b-uncensored\n(1M ctx, 2M free tok-eq/day,\nresets 00:00 UTC / 5:30 AM IST)"]
        T2["Secondary Build: Inferway\ninferway/qwen3.8-27b-uncensored\n(256K ctx, verified tools)"]
        T3["Cross-Provider Fallback: Google\ngemini-3-flash-preview\n(1M ctx, fast tool calls)"]
        T1 -. "402 / 429 / timeout" .-> T2
        T2 -. "402 / 429 / timeout" .-> T3
    end
```

---

## 4. Exact Repository Directory Structure

```text
/home/sarthak/WMD/
├── .env                          # GITIGNORED local secrets & provider config
├── .env.example                  # Committed zero-secret template for judges
├── .gitignore                    # Ignores .env, node_modules, dist, .driftzero, *.sqlite
├── LICENSE                       # MIT License (Rule 5)
├── README.md                     # Reproducible setup, architecture overview, pull-the-plug guide
├── package.json                  # ESM, Node >= 22.18.0, @future-agi/omega-*@1.5.0
├── package-lock.json
├── tsconfig.json                 # Strict TypeScript (ES2023 / NodeNext)
├── vitest.config.ts              # Vitest + v8 lcov coverage -> coverage/lcov.info
├── sonar-project.properties      # SonarQube Cloud config (sarthakpatil23 / Sarthakpatil23_WMD)
├── spec2.md                      # Master hackathon specification
├── architecture_plan/            # Modular Principal-Architect blueprint (this folder)
│   ├── README.md
│   ├── 01-executive-concept-and-rubric.md
│   ├── 02-system-architecture-and-adrs.md
│   ├── 03-agent-topology-handoffs-and-memory.md
│   ├── 04-tirion-sonarqube-and-drift-engines.md
│   ├── 05-durability-idempotency-and-recovery.md
│   ├── 06-morning-standup-dashboard.md
│   ├── 07-failure-modes-guardrails-and-cost-control.md
│   ├── 08-target-repo-and-6-hour-run-protocol.md
│   └── 09-implementation-blueprint.md
├── scripts/
│   ├── run-overnight.sh          # systemd-inhibit wrapper + graceful SIGINT/SIGTERM handling
│   └── crash-drill.sh            # Automated 15-min pull-the-plug SIGKILL verification script
├── src/
│   ├── cli.ts                    # CLI entrypoint: shift start | resume | status | report | drill
│   ├── config/
│   │   ├── env.ts                # Zod-validated env loader (supports judge BYOK overrides)
│   │   └── policy.ts             # Risk-tier paths, diff caps, forbidden patterns, pricing table
│   ├── state/
│   │   ├── db.ts                 # SQLite WAL connection, pragmas, schema migrations
│   │   ├── repository.ts         # Atomic CRUD & transactional state transitions
│   │   ├── ledger.ts             # Real-time token & USD budget enforcement engine
│   │   └── event-log.ts          # Append-only JSONL shift logger (runs/<shift-id>/shift-log.jsonl)
│   ├── omega/
│   │   ├── harness.ts            # @future-agi/omega-sdk defineHarness + memory views
│   │   ├── models.ts             # chatCompletionsModel + withModelFallbacks + rate limits
│   │   ├── memory.ts             # @future-agi/omega-memory SqliteMemoryStore & verified lessons
│   │   └── pipeline.ts           # Main durable shift loop + agent handoff coordinator
│   ├── agents/
│   │   ├── scout.ts              # Agent 1: Deterministic discovery + Omega prioritization
│   │   ├── risk-assessor.ts      # Agent 2: Deterministic Blast-Radius + Tier 3 advisory writer
│   │   ├── fixer.ts              # Agent 3: Worktree sandbox + Headless Tirion orchestrator
│   │   ├── verifier.ts           # Agent 4: Closed 4-stage verification gate
│   │   ├── publisher.ts          # Agent 5: Idempotent git push + PR / Draft PR publisher
│   │   └── reporter.ts           # Agent 6: Incremental JSON + HTML Morning Standup generator
│   ├── engines/
│   │   ├── sonarqube-client.ts   # SonarQube Cloud REST API client + scanner runner
│   │   ├── coverage-scanner.ts   # Uncovered file/branch extractor + coverage delta calculator
│   │   ├── doc-drift-analyzer.ts # Deterministic AST/CLI/script/env vs Markdown drift engine
│   │   ├── risk-engine.ts        # Pure deterministic 0–100 blast-radius scorer
│   │   ├── test-quality-audit.ts # Anti-vacuous test AST validator (assertions, skips, mocks)
│   │   └── diff-hygiene.ts       # Secret scanner, diff-size cap, rule-tampering detector
│   ├── git/
│   │   ├── worktree-manager.ts   # Isolated worktree creation, cleanup, orphan reaper
│   │   └── github-publisher.ts   # Idempotent remote branch/PR check & creation via gh/REST
│   ├── tirion/
│   │   ├── runner.ts             # Headless Tirion subprocess via harness.runGovernedCommand
│   │   ├── prompt-builder.ts     # Pillar-specific constrained prompts + retry feedback injector
│   │   └── parser.ts             # Parses --format jsonl stream, --result-file, exit codes
│   └── report/
│       ├── schema.ts             # Zod schema for morning-report.json
│       └── html-renderer.ts      # Zero-dependency single-file HTML/CSS/JS dashboard renderer
├── tests/
│   ├── unit/                     # Deterministic unit tests for every engine, state machine, guard
│   └── integration/              # Simulated SIGKILL crash-recovery & worktree idempotency tests
└── runs/                         # Committed authentic 6+ hour shift artifacts (Rule 2)
    └── <shift-id>/
        ├── shift-log.jsonl       # Authentic chronological event stream
        ├── morning-report.json   # Structured final report payload
        ├── morning-report.html   # Standalone interactive Morning Standup Dashboard
        └── summary.md            # Human-readable GitHub-renderable executive receipt
```

---

## 5. Architectural Decision Records (ADRs)

### ADR-001: Node.js 22.24+ TypeScript (ESM) Runtime
- **Decision:** Build the entire DriftZero control plane in strict TypeScript (`ES2023`, `NodeNext` ESM) targeting Node.js `>=22.18.0` (verified locally on `v22.24.0`).
- **Rationale:** Official `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` (`v1.5.0`) hard-require Node `>=22.18.0`. TypeScript also gives us direct access to the TypeScript Compiler API / AST parsing for Pillar 3 (Code-to-Docs Drift) and Pillar 2 (Anti-Vacuous Test Auditor) without spawning secondary language runtimes.
- **Trade-off:** Requires strict ESM `.js` import specifiers or `tsx` execution; mitigated by clean `tsconfig.json` (`NodeNext`) and `npm run build` / `npm run typecheck` CI checks.

### ADR-002: Dual-Layer Durability (SQLite WAL + Omega `defineHarness`)
- **Decision:** Persist all operational task/shift state in **SQLite in WAL mode (`better-sqlite3`, `synchronous=FULL`)** alongside **Omega's native `defineHarness`** durable runtime (`.driftzero/omega/` storing hash-chained `memory/events.jsonl`, `promotion/decisions.jsonl`, and governed command receipts).
- **Rationale:** SQLite WAL gives ACID single-statement atomicity, zero corruption on abrupt `SIGKILL`, fast relational queries for the Morning Report, and simple inspection by judges (`SELECT * FROM tasks`). Pairing it with Omega's `defineHarness` leverages Future AGI's native durable harness, governed execution receipts, and verified memory views instead of reinventing them.
- **Trade-off:** Two local files/directories under `.driftzero/`; reconciled cleanly by making SQLite the authoritative task-queue state machine and Omega Harness the authoritative agent-execution, governed-command, and verified-memory log, cross-referenced via `shift_id` and `task_id`.

### ADR-003: Zero-Cost 2-Model BYOM Stack with Cross-Provider Fallback
- **Decision:** Route **Headless Tirion** primarily to **Inferway (`qwen/qwen4-35b-a3b-uncensored`, 1M ctx, 2M free token-equivalents/day)** with secondary **`inferway/qwen3.8-27b-uncensored`** and cross-provider fallback to **Google AI Studio (`gemini-3-flash-preview`)**; route **Omega agents** primarily to **Google AI Studio (`gemini-3-flash-preview` & `gemini-3.5-flash-lite`)** with fallback to **Inferway**.
- **Rationale:** Empirically live-tested on this machine: Inferway Qwen4 completes in ~1–13s with verified tool calling and resets at **00:00 UTC (5:30 AM IST)** — meaning an overnight shift starting around 11:30 PM–1:00 AM IST naturally crosses the reset boundary for up to **4M free tokens**. Meanwhile, Gemini 3 Flash responds in ~3.1s with 1M context and rock-solid structured output. Keeping every endpoint/key in `.env` allows judges to substitute *any* paid or free OpenAI-compatible/Gemini key in 10 seconds.
- **Trade-off:** Inferway's free admission lane can queue requests for 5–20s; mitigated by generous timeouts (`LLM_REQUEST_TIMEOUT_MS=120000`, `TIRION_TASK_TIMEOUT_SEC=480`) and automatic `402`/`429`/timeout fallback.

### ADR-004: Deterministic-First Discovery & Verification (Zero-Token Guardrails)
- **Decision:** Keep SonarQube fetching, coverage extraction, code-to-docs ground-truth extraction, blast-radius risk scoring, test execution, anti-vacuous test auditing, and diff-hygiene checks **100% deterministic TypeScript** — reserving LLMs strictly for triage prioritization, Tier 3 advisory prose, Tirion code/test/doc editing, and Morning Report synthesis.
- **Rationale:** Deterministic engines consume **0 tokens**, never hallucinate file paths or coverage numbers, produce reproducible outputs for judges, and ensure a 6-hour shift runs smoothly inside free-tier token quotas.
- **Trade-off:** Pillar 3 doc-drift flags concrete structural mismatches (CLI flags, env vars, npm scripts, exported symbols) rather than subjective prose style — which is actually *preferable* because senior engineers reject subjective AI doc rewrites.

### ADR-005: Isolated Git Worktrees Per Task
- **Decision:** Execute every Tier 1 and Tier 2 task inside an ephemeral Git worktree at `.driftzero/worktrees/<task-id>` checked out on a deterministic branch `driftzero/<pillar>/<task-id>` from the target repo's clean default branch.
- **Rationale:** `main` in the target repository is **never** modified or dirtied. If `SIGKILL` strikes mid-edit, the main checkout remains 100% pristine and the startup orphan reaper safely removes abandoned worktrees via `git worktree remove --force` + `git worktree prune`.
- **Trade-off:** Each worktree needs `node_modules` available for running tests; solved cleanly by symlinking or reusing the target repo's read-only `node_modules` (or running `npm ci --prefer-offline` only if `package-lock.json` differs, which DriftZero forbids modifying).

### ADR-006: Hosted SonarQube Cloud MCP (Zero Docker)
- **Decision:** Connect Tirion directly to SonarQube Cloud's official hosted MCP endpoint (`https://api.sonarcloud.io/mcp`, already verified live with 19 tools) rather than running a containerized local MCP server.
- **Rationale:** Zero Docker dependency makes the setup dramatically easier for judges to reproduce on any laptop/CI environment, avoids container lifecycle failures during crash drills, and uses Tirion's protected User credential store (`MCP_SONARQUBE_AUTHORIZATION`).
- **Trade-off:** Requires internet access to `api.sonarcloud.io` (already required for SonarQube Cloud scanning and GitHub PR publishing).

### ADR-007: Standalone Single-File HTML Morning Standup Dashboard
- **Decision:** Generate `morning-report.html` as a self-contained single HTML file with inline CSS, inline vanilla JS, and embedded JSON payload — zero external CDN links, zero build server required.
- **Rationale:** Judges can double-click `runs/<shift-id>/morning-report.html` directly from the cloned repo or open it in any browser offline and immediately explore tabs, filters, timelines, and cost charts. Incremental atomic regeneration (write `.tmp` → `fsync` → `rename`) ensures the dashboard is always valid even right after `SIGKILL`.
- **Trade-off:** Slightly larger HTML file (~60–150 KB); negligible for Git and instantaneous to load locally.

### ADR-008: Closed 4-Stage Self-Verifying Gate (No Unverified PRs)
- **Decision:** A task can transition to `VERIFIED` (and open a PR) **only** if all 4 independent checks pass: (1) clean Tirion exit within timeout, (2) full target test suite green, (3) pillar-specific objective verification (SonarQube issue resolved / coverage increased + anti-vacuous test audit passed / doc syntax & symbol ground-truth matched), and (4) diff-hygiene gate (diff size cap, no unrelated files, no secret leakage, no rule/lint/Sonar tampering).
- **Rationale:** Directly answers WeMakeDevs' core judging question ("Would a real engineering team leave this running overnight?"). Failed tasks are bounded to max 2 retries with structured failure feedback and cleanly reported in the **Skipped / Blocked** tab.
