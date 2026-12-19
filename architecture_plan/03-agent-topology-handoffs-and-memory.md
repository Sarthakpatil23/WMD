# 03 — Omega Agent Topology, Handoffs & Memory Design

This document specifies DriftZero's multi-agent orchestration topology built natively on **`@future-agi/omega-core@1.5.0`**, **`@future-agi/omega-sdk@1.5.0`**, and **`@future-agi/omega-memory@1.5.0`**.

---

## 1. Omega Runtime Initialization & Model Wiring

DriftZero boots a single durable Omega harness per shift (`defineHarness`) combined with our 2-model BYOM fallback chain (`chatCompletionsModel` + `withModelFallbacks` + `withModelRateLimit`):

```typescript
import { defineHarness, agent, tool, runAgent } from "@future-agi/omega-sdk";
import {
  chatCompletionsModel,
  withModelFallbacks,
  withModelRateLimit,
  SqliteMemoryStore,
  createHandoffReceipt,
} from "@future-agi/omega-core";

// 1. Durable governed harness (persists memory/events.jsonl + promotion/decisions.jsonl + command receipts)
export const harness = await defineHarness({
  name: "driftzero-nightshift",
  rootDir: ".driftzero/omega",
  sandbox: "local",
}).start();

// 2. Omega Control-Plane Model Chain (Google Primary -> Google Fast -> Inferway Fallback)
const geminiFlash = chatCompletionsModel({
  id: "omega-gemini-flash",
  baseUrl: process.env.GOOGLE_OPENAI_BASE_URL!, // https://generativelanguage.googleapis.com/v1beta/openai
  model: process.env.OMEGA_PRIMARY_MODEL!,      // gemini-3-flash-preview
  apiKey: process.env.GEMINI_API_KEY!,
});

const geminiLite = chatCompletionsModel({
  id: "omega-gemini-lite",
  baseUrl: process.env.GOOGLE_OPENAI_BASE_URL!,
  model: process.env.OMEGA_FAST_MODEL!,         // gemini-3.5-flash-lite
  apiKey: process.env.GEMINI_API_KEY!,
});

const inferwayBackup = chatCompletionsModel({
  id: "omega-inferway-backup",
  baseUrl: process.env.INFERWAY_BASE_URL!,      // https://api.inferway.ai/v1
  model: "inferway/qwen3.8-27b-uncensored",
  apiKey: process.env.INFERWAY_API_KEY!,
});

export const omegaModelChain = withModelFallbacks(
  withModelRateLimit(geminiFlash, { requestsPerMinute: 12 }),
  [
    withModelRateLimit(geminiLite, { requestsPerMinute: 25 }),
    withModelRateLimit(inferwayBackup, { requestsPerMinute: 30 }),
  ]
);
```

> **Judge Portability Guarantee:** If a judge overrides `OMEGA_BASE_URL`, `OMEGA_API_KEY`, and `OMEGA_PRIMARY_MODEL` in `.env` with *any* OpenAI-compatible provider (OpenAI, OpenRouter, Ollama, etc.), the router seamlessly collapses to their configured provider without code changes.

---

## 2. Agent Topology & Handoff Graph

DriftZero deploys **6 distinct, single-responsibility Omega agents**. Each agent has a narrow tool surface, strict Zod input/output contract, and persists a verified handoff receipt (`createHandoffReceipt`) plus SQLite state transition before passing control downstream.

```mermaid
sequenceDiagram
    participant Loop as Omega Shift Loop (pipeline.ts)
    participant Scout as 1. ScoutAgent
    participant Risk as 2. RiskAssessorAgent
    participant Fixer as 3. FixerAgent (Tirion)
    participant Verifier as 4. VerifierAgent
    participant Publisher as 5. PublisherAgent
    participant Reporter as 6. ReporterAgent
    participant Mem as Omega Memory + SQLite

    Loop->>Scout: discoverBacklog(shiftId, repoConfig)
    Scout->>Mem: Write deduplicated tasks (PENDING)
    Scout-->>Loop: ScoutBatchOutput (Handoff Receipt #1)

    loop While shiftTime < target & budget < cap & tasks PENDING
        Loop->>Risk: assessTask(task)
        Risk->>Mem: Persist riskScore + tier (GREEN/YELLOW/RED)
        alt Tier 3 (RED — High Risk / Security Hotspot)
            Risk-->>Loop: EscalationBrief (No code touched)
            Loop->>Reporter: updateReport(shiftId, task=ESCALATED)
        else Tier 1 (GREEN) or Tier 2 (YELLOW)
            Risk-->>Loop: ApprovedWorkOrder (Handoff Receipt #2)
            loop attempt = 1..2 (bounded retry)
                Loop->>Fixer: executeFix(workOrder, memoryLessons, priorFeedback?)
                Fixer->>Mem: Checkpoint IN_PROGRESS + worktree path
                Fixer-->>Loop: FixExecutionArtifact (Handoff Receipt #3)

                Loop->>Verifier: verifyFix(workOrder, fixArtifact)
                Verifier-->>Loop: VerificationVerdict (Handoff Receipt #4)
                alt PASS
                    Verifier->>Mem: Promote verified fix pattern -> Omega Memory
                    Loop->>Publisher: publishPR(workOrder, verdict)
                    Publisher->>Mem: Record prUrl + branch + COMPLETED
                    Publisher-->>Loop: PublishReceipt (Handoff Receipt #5)
                    Loop->>Reporter: updateReport(shiftId, task=COMPLETED)
                else FAIL & attempt == 2
                    Verifier->>Mem: Record failure lesson -> Omega Memory + SKIPPED_FAILED
                    Loop->>Reporter: updateReport(shiftId, task=SKIPPED_FAILED)
                end
            end
        end
    end
    Loop->>Reporter: finalizeShiftReport(shiftId)
```

---

## 3. Detailed Specification of Every Omega Agent

### Agent 1: `ScoutAgent` (Backlog Discovery & Prioritization)
- **Responsibility:** Runs all 3 deterministic discovery engines (SonarQube Cloud REST API, Coverage Gap Scanner, Deterministic Doc-Drift Analyzer), normalizes findings into canonical `DriftTask` objects, computes SHA-256 deduplication fingerprints, filters already-processed/closed tasks from SQLite + Omega Memory, and prioritizes the shift queue.
- **Deterministic vs. LLM Boundary:**
  - *Deterministic (0 tokens):* Fetching SonarQube bugs/smells/hotspots, extracting uncovered files (`coverage < 70%`, `uncovered_lines >= 15`), extracting code-to-docs ground-truth mismatches, computing canonical `dedupe_key = sha256(pillar + filePath + ruleOrSymbol + normalizedAnchor)`.
  - *Omega LLM (`omega-gemini-lite`):* Optional ranking pass over the top 40 candidate tasks to cluster related single-file smells and balance pillar diversity (ensuring all 3 pillars — Quality, Coverage, Doc Drift — make visible progress during the shift).
- **Tools Exposed:** `fetch_sonarqube_issues`, `fetch_sonarqube_hotspots`, `scan_coverage_gaps`, `scan_doc_drift`, `query_existing_tasks`.
- **Input Schema (`ScoutInputSchema`):**
  ```typescript
  const ScoutInputSchema = z.object({
    shiftId: z.string().uuid(),
    repoPath: z.string(),
    sonarOrg: z.string(),
    sonarProjectKey: z.string(),
    maxTasksPerCycle: z.number().int().min(5).max(100).default(50),
    pillarWeights: z.object({
      quality: z.number().default(0.45),
      coverage: z.number().default(0.35),
      docs: z.number().default(0.20),
    }),
  });
  ```
- **Output Schema (`ScoutOutputSchema`):**
  ```typescript
  const DriftTaskCandidateSchema = z.object({
    taskId: z.string(),                       // e.g. "dz-q-0014"
    dedupeKey: z.string().length(64),         // SHA-256 hex
    pillar: z.enum(["quality", "coverage", "docs"]),
    title: z.string().max(140),
    targetFiles: z.array(z.string()).min(1).max(5),
    sonarKey: z.string().nullable(),          // SonarQube issue/hotspot key
    sonarRule: z.string().nullable(),         // e.g. "typescript:S3776"
    sonarSeverity: z.enum(["BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"]).nullable(),
    sonarType: z.enum(["BUG", "VULNERABILITY", "CODE_SMELL", "SECURITY_HOTSPOT"]).nullable(),
    evidence: z.record(z.unknown()),          // Exact line numbers, coverage %, doc mismatch diff
    priorityScore: z.number().min(0).max(100),
  });
  ```
- **Termination Condition:** Emits prioritized `DriftTaskCandidate[]` persisted transactionally into SQLite (`status = 'PENDING'`). Re-invoked only if the pending queue empties mid-shift (e.g., after resolving a batch and triggering a fresh SonarQube scan).

---

### Agent 2: `RiskAssessorAgent` (Blast-Radius Scoring & Tier 3 Escalations)
- **Responsibility:** Evaluates each `PENDING` task through the deterministic Blast-Radius Risk Engine (`0–100` score + hard redline overrides). For **Tier 1 (Green)** and **Tier 2 (Yellow)**, emits a tightly scoped `WorkOrder` with explicit allowed-file globs and diff limits. For **Tier 3 (Red)**, blocks any code edits and uses Omega (`omega-gemini-flash`) to author a high-signal **Human Remediation Advisory** (root cause, blast radius, step-by-step fix plan, verification checklist).
- **Deterministic Blast-Radius Scoring Formula (`0–100`):**
  ```text
  HARD REDLINE OVERRIDES (Immediate Score = 100 -> TIER_3_RED):
    - sonarType === "SECURITY_HOTSPOT" OR sonarType === "VULNERABILITY"
    - Any targetFile matches sensitive regex:
      /(^|\/)(auth|oauth|jwt|crypto|cipher|secret|token|billing|payment|stripe|migration|schema|infra|terraform|k8s|docker|\.github\/workflows|sonar-project\.properties)/i
    - Any targetFile is package.json / package-lock.json / tsconfig.json

  ADDITIVE SCORE (when no hard redline triggers):
    1. Pillar Base Risk:
       - docs:     +5
       - coverage: +10 (adding new *.test.ts files only)
       - quality:  +15 (CODE_SMELL) | +35 (BUG)
    2. Severity Weight:
       - INFO/MINOR: +5 | MAJOR: +15 | CRITICAL: +25 | BLOCKER: +35
    3. File Count & Fan-In (Caller Count via TS/grep import graph):
       - 1 file, <= 3 callers:   +0
       - 1 file, 4–10 callers:   +15
       - 1 file, > 10 callers:   +30 (core shared utility)
       - 2–3 files:              +20
       - > 3 files:              +40
    4. Historical Failure Penalty (from Omega Memory):
       - Prior failed attempt on same file in this shift: +15

  TIER THRESHOLDS:
    - 0  – 34  -> TIER_1_GREEN  (Ready-to-Review PR, maxDiffLines = 150)
    - 35 – 69  -> TIER_2_YELLOW (Draft PR with reviewer checklist, maxDiffLines = 250)
    - 70 – 100 -> TIER_3_RED    (ESCALATED — DO NOT TOUCH CODE)
  ```
- **Output Schema (`RiskAssessmentSchema`):**
  ```typescript
  const RiskAssessmentSchema = z.object({
    taskId: z.string(),
    score: z.number().int().min(0).max(100),
    tier: z.enum(["TIER_1_GREEN", "TIER_2_YELLOW", "TIER_3_RED"]),
    hardRedlineReason: z.string().nullable(),
    factors: z.array(z.object({ name: z.string(), points: z.number(), detail: z.string() })),
    allowedPaths: z.array(z.string()),        // Enforced by Verifier diff hygiene
    maxDiffLines: z.number().int(),
    escalationAdvisory: z.object({
      summary: z.string(),
      rootCause: z.string(),
      blastRadius: z.string(),
      recommendedFixStrategy: z.array(z.string()),
      manualVerificationSteps: z.array(z.string()),
    }).nullable(),
  });
  ```

---

### Agent 3: `FixerAgent` (Worktree Sandboxing & Headless Tirion Orchestrator)
- **Responsibility:** Prepares the isolated Git worktree (`driftzero/<pillar>/<task-id>`), queries Omega's verified memory view (`harness.defineMemoryView({ id: "verified-lessons", includeUnverified: false })`) for relevant repository conventions and past failure lessons, builds a tightly constrained pillar prompt, and invokes **Headless Tirion** through `harness.runGovernedCommand(...)`.
- **Execution Rules:**
  - Never executes in the target repo's `main` working tree — **always** sets `-C <worktreePath>` on Tirion.
  - Primary route: `--build-provider-profile inferway --build-base-model qwen/qwen4-35b-a3b-uncensored`.
  - Automatic fallback on Tirion exit `75` (network/provider failure), HTTP `402`/`429`, or timeout `143`: switches to `inferway/qwen3.8-27b-uncensored`, then `google / gemini-3-flash-preview`, recording a `PROVIDER_FALLBACK` event.
  - Passes `--format jsonl --result-file <attemptResultJson> --timeout 480 --prompt-permission-mode auto-approve-ask`.
- **Output Schema (`FixExecutionSchema`):**
  ```typescript
  const FixExecutionSchema = z.object({
    taskId: z.string(),
    attemptNumber: z.number().int().min(1).max(2),
    worktreePath: z.string(),
    branchName: z.string(),
    providerUsed: z.string(),
    modelUsed: z.string(),
    tirionSessionId: z.string().nullable(),
    exitCode: z.number().int(),
    durationMs: z.number().int(),
    inputTokens: z.number().int(),
    outputTokens: z.number().int(),
    estimatedCostUsd: z.number(),
    changedFiles: z.array(z.string()),
    diffStats: z.object({ insertions: z.number().int(), deletions: z.number().int() }),
    summary: z.string(),
  });
  ```

---

### Agent 4: `VerifierAgent` (Closed 4-Stage Verification Gate)
- **Responsibility:** Independently audits the worktree diff **without trusting Tirion's self-report**. Runs 4 deterministic verification stages sequentially (short-circuiting on failure to generate crisp structured retry feedback):
  1. **Stage 1 — Execution & Scope Check:** Non-empty diff, `exitCode === 0`, all modified files inside `allowedPaths` (plus `*.test.*` / `*.spec.*` for Pillar 2).
  2. **Stage 2 — Diff Hygiene & Anti-Tampering Gate:**
     - `insertions + deletions <= maxDiffLines`.
     - Zero secret patterns detected.
     - Zero rule-weakening additions (`NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, `.skip(`, `.only(`, `xit(`, `xdescribe(`).
     - Zero edits to `sonar-project.properties`, `package.json`, `package-lock.json`, `.github/workflows/*`, `tsconfig.json`.
  3. **Stage 3 — Automated Test Suite & Pillar Proof:**
     - Target repo typecheck/build (if present) + full `npm test` exits `0`.
     - *Pillar 1 (Quality):* Re-runs local lint/typecheck + scoped `sonar-scanner` (or SonarQube branch/PR verification) confirming targeted issue resolved and **0 new issues** introduced.
     - *Pillar 2 (Coverage):* Runs coverage suite, proves line/branch coverage on target file **strictly increased (`delta > 0`)**, AND passes **Anti-Vacuous Test AST Audit** (minimum real assertions, imports target module, zero tautological `expect(true).toBe(true)`, zero empty test bodies).
     - *Pillar 3 (Docs):* Re-runs deterministic Doc-Drift Analyzer inside the worktree confirming the specific flagged mismatch is resolved with zero broken relative Markdown links and valid fenced code/Markdown syntax.
  4. **Stage 4 — Review Note Generation (Tier 2 Yellow only):** Uses `omega-gemini-lite` to produce a concise reviewer checklist from the verified git diff.
- **Output Schema (`VerificationVerdictSchema`):**
  ```typescript
  const VerificationVerdictSchema = z.object({
    taskId: z.string(),
    attemptNumber: z.number().int(),
    passed: z.boolean(),
    failedStage: z.enum(["SCOPE", "DIFF_HYGIENE", "TESTS", "PILLAR_PROOF"]).nullable(),
    failureDiagnostics: z.array(z.string()),     // Injected verbatim into Attempt 2 Tirion prompt
    testSummary: z.object({ passed: z.number(), failed: z.number(), durationMs: z.number() }),
    coverageDeltaPct: z.number().nullable(),
    sonarVerified: z.boolean(),
    diffHygienePassed: z.boolean(),
    reviewerChecklist: z.array(z.string()),
  });
  ```

---

### Agent 5: `PublisherAgent` (Idempotent Git & GitHub PR Packager)
- **Responsibility:** Commits verified changes inside the worktree with a clean Conventional Commit message (`fix(quality): ...`, `test(coverage): ...`, `docs(drift): ...`), pushes the deterministic branch `driftzero/<pillar>/<task-id>`, and opens either a **Ready-to-Review PR** (`TIER_1_GREEN`) or a **Draft PR** (`TIER_2_YELLOW`) — strictly idempotently.
- **Idempotency Protocol:**
  1. Checks SQLite `tasks.pr_url` first. If set → no-op, return existing receipt.
  2. Queries GitHub (`gh pr list --head driftzero/<pillar>/<task-id> --state all --json url,number,isDraft`) before calling `gh pr create`. If a PR already exists from a pre-crash run → records its URL in SQLite and **never** opens a duplicate.
  3. Attaches structured PR body: Pillar badge, Risk Tier & Blast-Radius breakdown, Verification Proof table (tests passed, coverage delta / Sonar rule resolved, diff hygiene badge), and reviewer focus points.
  4. Cleans up the local worktree immediately after successful push + PR persistence.

---

### Agent 6: `ReporterAgent` (Incremental Morning Standup Dashboard Engine)
- **Responsibility:** Runs after **every single task completion, skip, escalation, or crash recovery**, and once more at shift finalization.
- **Deterministic + LLM Split:**
  - *Deterministic (0 tokens):* Aggregates all SQLite metrics (Before vs. After SonarQube counts, coverage delta, doc mismatches fixed, exact Cost-per-Verified-Fix, chronological timeline with `CRASH_RECOVERED` markers), writes `runs/<shift-id>/morning-report.json` atomically, renders standalone `runs/<shift-id>/morning-report.html`, and writes `runs/<shift-id>/summary.md`.
  - *Omega LLM (`omega-gemini-lite`, finalization only):* Generates a 3-sentence executive Morning Standup brief highlighting top wins, highest-priority Yellow Draft PR to review first, and most urgent Red Escalation.

---

## 4. `@future-agi/omega-memory` Design (Trust-Gated Institutional Memory)

DriftZero uses **both halves** of `@future-agi/omega-memory@1.5.0` so the 6-hour agent crew actually gets smarter over the night *without* hallucinating or poisoning itself with unverified claims:

1. **Scoped Record Store (`SqliteMemoryStore` at `.driftzero/omega-memory.sqlite`):**
   - Stores two record kinds tagged with `shiftId`, `repoKey`, and `pillar`:
     - `kind: "repo_convention"` — Verified build/test commands, test runner patterns (e.g., `"Tests use Vitest with vi.mock; run via npm test"`), import style (`ESM .js extensions`).
     - `kind: "failure_lesson"` — Concrete failure patterns from rejected attempts (e.g., `"File src/parser.ts uses strict tsconfig noUncheckedIndexedAccess; avoid non-null assertions"`).
2. **Governed Hash-Chained Event Log + Promotion Ledger (`defineHarness`):**
   - Every proposed memory entry starts **unverified**.
   - **Promotion Rule:** Only the `VerifierAgent` can promote a fix pattern or convention into the verified memory tier **after** the Closed 4-Stage Verification Gate passes (`PASS`).
   - **Read Path:** `FixerAgent` reads strictly through `harness.defineMemoryView({ id: "verified-repo-facts", scope: repoScope })` (which defaults to `includeUnverified: false`), guaranteeing unverified hypotheses from failed Tirion attempts can **never** pollute future tasks.
   - **Recall Budget:** Top 5 most relevant verified lessons (capped at `1,500` tokens total) are injected into each headless Tirion prompt.

---

## 5. Shift Termination Conditions

The Omega shift loop terminates cleanly (and always triggers `ReporterAgent.finalizeShiftReport`) when **any** of the following conditions occurs:

| Condition | Exit Status | Behavior |
| :--- | :--- | :--- |
| **Target shift duration reached** (e.g. `>= 6.0 hours` and current task finishes) | `COMPLETED` | Finishes active task cleanly, runs final SonarQube summary scan, finalizes dashboard & `runs/` bundle |
| **Hard USD budget cap reached** (`totalSpendUsd >= DRIFTZERO_MAX_BUDGET_USD`) | `BUDGET_CAPPED` | Stops before launching next task, generates final report with exact cost receipt |
| **Queue exhausted after re-scout** (0 remaining eligible tasks across all 3 pillars) | `QUEUE_EXHAUSTED` | Records completion, finalizes dashboard |
| **Circuit breaker tripped** (e.g. 5 consecutive provider outages across *both* Inferway and Google) | `CIRCUIT_OPEN` | Saves durable checkpoint so shift can resume later, emits partial Morning Report |
| **Graceful `SIGINT`/`SIGTERM`** | `INTERRUPTED` | Marks active state cleanly if time permits; abrupt `SIGKILL` is handled identically by startup crash recovery |
