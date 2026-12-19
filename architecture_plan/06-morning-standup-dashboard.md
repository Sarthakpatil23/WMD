# 06 — Interactive Morning Standup Dashboard Specification (Bonus Prize Target: AirPods 5)

> **Design Philosophy:** An engineering manager or Staff/Principal engineer arriving at 8:00 AM does **not** want to read a 40,000-line JSONL log or hunt through 25 GitHub notifications. They want **one calm, high-signal, 90-second handover surface** that proves safety, shows verifiable before/after quality gains, sorts every action by risk, highlights what the AI *refused* to touch, and accounts for every token spent.

---

## 1. Deliverables & Atomic Generation Contract

Every shift produces **three** synced artifacts inside `runs/<shift-id>/` (updated atomically via `write .tmp → fsync → rename` after **every** task transition, crash recovery, and shift completion):

1. **`runs/<shift-id>/morning-report.html`** — Zero-server, zero-CDN, single-file interactive HTML/CSS/JS dashboard (opens directly via `file://` in any browser offline).
2. **`runs/<shift-id>/morning-report.json`** — Strict Zod-validated machine-readable data payload (also embedded inside `<script id="driftzero-data" type="application/json">` in the HTML).
3. **`runs/<shift-id>/summary.md`** — Clean GitHub-flavored Markdown executive summary so judges inspecting the repo on github.com get immediate before/after tables and clickable PR links without even downloading the HTML.

---

## 2. Exact JSON Report Schema (`src/report/schema.ts`)

```typescript
import { z } from "zod";

export const MetricSnapshotSchema = z.object({
  capturedAt: z.string().datetime(),
  qualityGateStatus: z.enum(["OK", "WARN", "ERROR", "NONE"]),
  bugs: z.number().int(),
  vulnerabilities: z.number().int(),
  codeSmells: z.number().int(),
  securityHotspots: z.number().int(),
  coveragePct: z.number(),
  uncoveredLines: z.number().int(),
  docDriftMismatches: z.number().int(),
});

export const DashboardTaskItemSchema = z.object({
  taskId: z.string(),
  pillar: z.enum(["quality", "coverage", "docs"]),
  title: z.string(),
  status: z.enum(["COMPLETED", "ESCALATED_RED", "SKIPPED_FAILED"]),
  riskScore: z.number().int().min(0).max(100),
  riskTier: z.enum(["TIER_1_GREEN", "TIER_2_YELLOW", "TIER_3_RED"]),
  riskFactors: z.array(z.object({ name: z.string(), points: z.number(), detail: z.string() })),
  targetFiles: z.array(z.string()),
  sonarRule: z.string().nullable(),
  sonarSeverity: z.string().nullable(),
  branchName: z.string().nullable(),
  prNumber: z.number().int().nullable(),
  prUrl: z.string().url().nullable(),
  prIsDraft: z.boolean(),
  diffStats: z.object({ insertions: z.number().int(), deletions: z.number().int() }).nullable(),
  verificationBadges: z.object({
    testsPassed: z.boolean(),
    sonarVerified: z.boolean(),
    coverageDeltaPct: z.number().nullable(),
    diffHygienePassed: z.boolean(),
    antiVacuousTestAuditPassed: z.boolean().nullable(),
  }),
  reviewerChecklist: z.array(z.string()),
  escalationAdvisory: z.object({
    summary: z.string(),
    rootCause: z.string(),
    blastRadius: z.string(),
    recommendedFixStrategy: z.array(z.string()),
    manualVerificationSteps: z.array(z.string()),
  }).nullable(),
  skipDiagnostics: z.array(z.string()),
  attempts: z.number().int(),
  durationMs: z.number().int(),
  providerModel: z.string().nullable(),
  tokensUsed: z.number().int(),
  estimatedCostUsd: z.number(),
  completedAt: z.string().datetime(),
});

export const TimelineEventSchema = z.object({
  eventId: z.number().int(),
  timestamp: z.string().datetime(),
  offsetMinutes: z.number(), // Minutes since shift start (for 0m–360m+ visual axis)
  eventType: z.enum([
    "SHIFT_STARTED",
    "SCOUT_COMPLETED",
    "HANDOFF",
    "PR_OPENED",
    "ESCALATED_RED",
    "TASK_SKIPPED",
    "PROVIDER_FALLBACK",
    "CRASH_RECOVERED",
    "BUDGET_CAP_REACHED",
    "SHIFT_ENDED",
  ]),
  agentName: z.string(),
  taskId: z.string().nullable(),
  headline: z.string(),
  details: z.record(z.unknown()),
});

export const MorningReportSchema = z.object({
  schemaVersion: z.literal("1.0"),
  generatedAt: z.string().datetime(),
  shift: z.object({
    shiftId: z.string().uuid(),
    repoName: z.string(),
    repoUrl: z.string().url(),
    sonarProjectUrl: z.string().url(),
    status: z.string(),
    startedAt: z.string().datetime(),
    endedAt: z.string().datetime().nullable(),
    durationMinutes: z.number(),
    crashRecoveryCount: z.number().int(),
    executiveBrief: z.string(),
  }),
  scorecard: z.object({
    before: MetricSnapshotSchema,
    after: MetricSnapshotSchema,
    deltas: z.object({
      issuesResolved: z.number().int(),
      hotspotsFlagged: z.number().int(),
      coverageDeltaPct: z.number(),
      docMismatchesFixed: z.number().int(),
      readyPrsOpened: z.number().int(),
      draftPrsOpened: z.number().int(),
      tasksSkipped: z.number().int(),
    }),
  }),
  economics: z.object({
    budgetCapUsd: z.number(),
    actualOutOfPocketUsd: z.number(),
    listPriceEquivalentUsd: z.number(),
    costPerVerifiedFixUsd: z.number(),
    totalInputTokens: z.number().int(),
    totalOutputTokens: z.number().int(),
    byPillar: z.record(z.object({ tasks: z.number().int(), tokens: z.number().int(), costUsd: z.number() })),
    byModel: z.record(z.object({ calls: z.number().int(), tokens: z.number().int(), costUsd: z.number(), fallbacks: z.number().int() })),
  }),
  queues: z.object({
    greenReadyPrs: z.array(DashboardTaskItemSchema),
    yellowDraftPrs: z.array(DashboardTaskItemSchema),
    redEscalations: z.array(DashboardTaskItemSchema),
    skippedBlocked: z.array(DashboardTaskItemSchema),
  }),
  timeline: z.array(TimelineEventSchema),
});
```

---

## 3. Standalone Interactive UI Layout & Information Architecture

Designed with a crisp, dark-mode SRE / Linear-inspired engineering aesthetic (high contrast, monospace metrics, zero clutter, responsive desktop + mobile layout, keyboard shortcuts `1`/`2`/`3`/`4` to switch risk tabs):

```text
+----------------------------------------------------------------------------------+
| DRIFTZERO  |  Morning Standup Dashboard     [SHIFT: 6h 14m]  [STATUS: COMPLETED] |
| Target: github.com/<user>/<repo>   |  SonarQube Quality Gate: PASS (Unmodified)  |
| Executive Brief: "Resolved 18 quality issues, added +7.4% coverage across 9      |
| files, fixed 6 doc-drift mismatches, and safely escalated 4 security hotspots."  |
+----------------------------------------------------------------------------------+
| [ EXECUTIVE BEFORE -> AFTER SCORECARD ]                                          |
|  +-----------------+ +-----------------+ +-----------------+ +-----------------+ |
|  | Sonar Issues    | | Test Coverage   | | Doc Drift       | | Crash Recovery  | |
|  |  47 -> 29 (-18) | | 58.2% -> 65.6%  | |   8 -> 2 (-6)   | |  1 SIGKILL      | |
|  |  Quality Gate OK| |   +7.4% delta   | | 100% verified   | |  0 dup PRs      | |
|  +-----------------+ +-----------------+ +-----------------+ +-----------------+ |
+----------------------------------------------------------------------------------+
| [ ACTIONABLE MORNING REVIEW QUEUE ]    Filter: [All Pillars | Quality | Cov | Doc]|
|  (1) GREEN: Ready to Merge (14)   (2) YELLOW: Draft PRs (6)                      |
|  (3) RED: Untouched Escalations (4)   (4) SKIPPED / BLOCKED (3)                  |
| -------------------------------------------------------------------------------- |
|  Each Card Shows:                                                                |
|   * Pillar pill + Task ID + Risk Score badge (e.g. "Risk 18/100 - Tier 1 Green") |
|   * Direct GitHub PR button ("Open PR #42 ->") + diff stats (+48 / -12)          |
|   * Verification Strip: [Tests OK] [Sonar OK] [Diff Hygiene OK] [Anti-Vacuous OK]|
|   * Expandable Drawer: Blast-Radius score breakdown, Reviewer Checklist (Yellow),|
|     Full Root-Cause & Remediation Strategy (Red), or Exact Failure Logs (Skipped)|
+----------------------------------------------------------------------------------+
| [ 6+ HOUR INTERACTIVE SHIFT RECEIPT & TIMELINE ]                                 |
|  00:00 -------●---------●-------⚡CRASH_RECOVERED-------●--------------- 06:14   |
|  [Filter: All Events | PRs | Handoffs | Fallbacks | Crash Recovery]              |
|  * Click any event dot or row to inspect exact agent handoff, duration, model    |
|  * Red lightning pins highlight exact SIGKILL crash + zero-dup recovery proof    |
+----------------------------------------------------------------------------------+
| [ COST-PER-VERIFIED-FIX & MODEL ROUTING LEDGER ]                                 |
|  * Out-of-Pocket Spend: $0.00 (Free Tier) | List-Price Equiv: $1.84 / $5.00 Cap  |
|  * Cost per Verified Fix: $0.09 equiv ($0.00 actual)                             |
|  * Inline SVG Horizontal Bar Charts: Token & Cost Breakdown by Pillar & Model    |
|  * Provider Fallback Counter (e.g. Inferway -> Gemini 3 Flash: 2 clean fallbacks)|
+----------------------------------------------------------------------------------+
```

---

## 4. Exact KPI Formulas (Zero Ambiguity)

1. **`issuesResolved`** = `count(tasks where pillar === 'quality' && status === 'COMPLETED')` (cross-checked against `before.bugs + before.codeSmells - (after.bugs + after.codeSmells)`).
2. **`coverageDeltaPct`** = `Number((after.coveragePct - before.coveragePct).toFixed(2))`.
3. **`costPerVerifiedFixUsd`** = `verifiedFixes > 0 ? Number((listPriceEquivalentUsd / verifiedFixes).toFixed(4)) : 0` (displayed alongside `actualOutOfPocketUsd` so judges see both real free-tier economics and enterprise equivalent cost).
4. **`signalToNoiseRatioPct`** = `Number(((readyPrs + draftPrs + redEscalations) / totalProcessedTasks * 100).toFixed(1))`.
5. **Interactive Verification Proof Export:** Includes a one-click **"Copy Standup Summary (Markdown)"** button (uses `navigator.clipboard.writeText` with fallback) so an engineering lead can paste the overnight receipt straight into Slack/Linear/Teams in 1 click!

---

## 5. Incremental Regeneration & Offline Reliability

- **Zero External Assets:** No Google Fonts, no Chart.js CDN, no Tailwind CDN. All styling uses clean system UI + monospace font stacks (`Inter, system-ui, sans-serif` / `JetBrains Mono, ui-monospace, monospace`) and lightweight **inline SVG** charts rendered deterministically by `src/report/html-renderer.ts`.
- **XSS-Safe Embedding:** All user/repo text embedded into `<script id="driftzero-data">` escapes `</script>` (`<\/script>`) and renders DOM nodes using `textContent` / safe DOM builders (never raw `innerHTML` with untrusted repo strings).
- **Live Monitoring During the 6-Hour Shift:** Because `morning-report.html` updates atomically after every single task, you can refresh the local file in your browser at any point during the 15-minute test or 6-hour shift to watch the live scorecard and timeline build in real time.
