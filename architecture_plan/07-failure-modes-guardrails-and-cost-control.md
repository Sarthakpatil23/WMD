# 07 — Failure Modes, Safety Guardrails, Security & Cost Control

This document is the SRE threat model for an unsupervised 6+ hour overnight run. Every plausible 3:00 AM failure mode has a deterministic detection trigger, bounded automated mitigation, and observable audit event.

---

## 1. Comprehensive Threat & Failure-Mode Matrix

| # | Failure Mode | Trigger / Detection | Deterministic Mitigation | Fallback / Escalation |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Inferway Free-Lane Queue Spike** | Request waits >20s in `x-inferway-admission-lane: free` | Generous timeouts (`LLM_REQUEST_TIMEOUT_MS=120000`, Tirion `--timeout 480`) prevent false timeouts | On Tirion exit `143` (timeout), retry on faster `google / gemini-3-flash-preview` |
| **2** | **Inferway 2M Daily Token Exhaustion** | HTTP `402 Payment Required` / `insufficient_quota` from `api.inferway.ai` | Open Inferway circuit breaker until `00:00 UTC` (5:30 AM IST reset!); log `PROVIDER_FALLBACK` | Automatically route Tirion to `google / gemini-3-flash-preview` (and resume Inferway cleanly after 5:30 AM IST reset!) |
| **3** | **Google AI Studio `429` Rate Limit / `503` Overload** | HTTP `429 RESOURCE_EXHAUSTED` or `503` (as observed on experimental models) | Honor `Retry-After` header with jittered exponential backoff (`5s → 15s → 45s`); never use flaky `gemini-4-helium` as primary | Switch Omega from `gemini-3-flash-preview` → `gemini-3.5-flash-lite` → `inferway/qwen3.8-27b-uncensored` |
| **4** | **Gemini Tool-Call / Thought-Signature Protocol Error** | HTTP `400` invalid thought signature or malformed multi-turn tool call | Use Omega's `withToolChoiceNoneRecovery` + clean stateless prompt turns per agent (never carry corrupt multi-turn history across tasks) | Retry turn once with `gemini-3.5-flash-lite` or Inferway Qwen; if repeated, mark attempt failed with full trace |
| **5** | **Runaway Retry / Infinite Fix Loop** | Task fails verification repeatedly | Hard `max_attempts = 2` enforced in SQLite (`attempt_count < max_attempts`); Attempt 2 gets structured diagnostics | After Attempt 2 fails → discard worktree, mark `SKIPPED_FAILED`, record lesson in Omega Memory, move to next task |
| **6** | **Flaky Target Repo Unit Tests** | Existing test fails on unmodified baseline or non-deterministically | Run baseline test suite ONCE at shift start before any task; record pre-existing flaky/failing test names; re-run failed test suite once inside Verifier to confirm deterministic failure | If baseline itself is broken, abort shift loudly at pre-flight instead of running 6 hours of futile work |
| **7** | **Vacuous / Tautological AI Tests** | Tirion writes `expect(true).toBe(true)` or `.skip()` to game coverage | Mandatory 5-point AST **Anti-Vacuous Test Auditor** (`src/engines/test-quality-audit.ts`) + strict positive coverage delta check | Reject attempt (`failedStage = 'PILLAR_PROOF'`), feed exact offending line numbers back to Attempt 2 |
| **8** | **Quality Gate / Lint Rule Tampering** | Tirion inserts `// NOSONAR`, `// eslint-disable`, `@ts-ignore`, or edits `sonar-project.properties` | Mandatory **Diff Hygiene Gate** scans every added (`+`) diff line against forbidden suppression regexes + forbidden config path list | Instant rejection (`failedStage = 'DIFF_HYGIENE'`), explicit ban repeated in Attempt 2 prompt |
| **9** | **Secret Leakage in Diff or Logs** | Accidental token/key written into generated test/doc/log | Pre-push **Secret Scanner** regexes (`ghp_`, `gho_`, `sqp_`, `AIza`, `AQ.`, `inferway_live_`, `sk-`, AWS keys, private keys) + redaction filter on all `shift-log.jsonl` writes | Hard block before `git commit` / `git push`; redact before writing logs |
| **10** | **Blast-Radius / Unrelated File Creep** | Tirion refactors files outside the task's scope or touches >`maxDiffLines` | Verifier compares `git diff --name-only` against `task.allowed_paths_json` and line count against `max_diff_lines` (150 Green / 250 Yellow) | Reject attempt (`failedStage = 'SCOPE'` / `'DIFF_HYGIENE'`), tell Tirion exact out-of-scope files to leave untouched |
| **11** | **High-Risk Security / Auth Edit** | Task touches auth/crypto/billing/CI or is a SonarQube Security Hotspot | Deterministic **Hard Redline Override** in `RiskAssessor` forces `score = 100 (TIER_3_RED)` *before* worktree creation or Tirion invocation | Zero code touched; generates structured human remediation advisory in Red Tab |
| **12** | **Abrupt `SIGKILL` / Laptop Power Loss** | Process terminated mid-task without cleanup | SQLite WAL `synchronous=FULL` + Startup Orphan Reaper + GitHub `gh pr list --head <branch>` idempotency check | Resumes cleanly on restart with `CRASH_RECOVERED` marker, 0 duplicate PRs, 0 dirty `main` |
| **13** | **Laptop Auto-Suspend at 2:00 AM** | Linux desktop power management sleeps after idle timeout | Launch via `scripts/run-overnight.sh` wrapped in `systemd-inhibit --what=sleep:idle --who=DriftZero --why="6h overnight shift"` | Prevents OS idle suspend for the entire duration of the shift |
| **14** | **GitHub API / Push Transient Failure** | Network blip during `git push` or `gh pr create` | 3x exponential retry (`5s → 15s → 45s`) with idempotent `gh pr list` check before every `gh pr create` | Preserves verified commit in worktree/SQLite (`PUBLISHING`) so next restart finishes publishing without re-running Tirion |
| **15** | **SonarQube Cloud Scan Timeout / CE Queue Lag** | `/api/ce/task` stays `PENDING`/`IN_PROGRESS` > 3 min | Bounded polling with 10s interval up to 180s; falls back to local lint + typecheck + test verification if SonarQube CE is backlogged, flagging `sonarVerified: "DEFERRED_TO_BATCH"` | Never stalls shift indefinitely on external CI lag |
| **16** | **Runaway API Spend (When Using Paid/Judge Keys)** | Token spend approaches `DRIFTZERO_MAX_BUDGET_USD` | Pre-flight budget check before **every** task & every Tirion attempt + real-time `llm_ledger` accounting | Graceful shift stop (`BUDGET_CAPPED`) + immediate Morning Standup Report generation |

---

## 2. Diff Hygiene & Rule-Tampering Specification (`src/engines/diff-hygiene.ts`)

Every worktree diff (`git diff --unified=0 HEAD`) is parsed line-by-line before `VerifierAgent` can approve a task. **Only added lines (`+`, excluding `+++`)** are scanned for newly introduced violations:

### 2.1 Forbidden Rule-Weakening Patterns (Zero Tolerance)
```typescript
export const FORBIDDEN_SUPPRESSION_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "sonar_suppression", regex: /\bNOSONAR\b/i },
  { name: "eslint_disable", regex: /eslint-disable(-next-line|-line)?\b/i },
  { name: "ts_ignore", regex: /@ts-(ignore|nocheck|expect-error)\b/i },
  { name: "istanbul_ignore", regex: /(istanbul|c8|v8)\s+ignore\b/i },
  { name: "skipped_test", regex: /\b(it|test|describe)\.(skip|only|todo)\s*\(|\b(xit|xdescribe|fit|fdescribe)\s*\(/ },
];
```

### 2.2 Forbidden Protected Paths (Never Editable Autonomously)
```typescript
export const PROTECTED_CONFIG_PATHS: ReadonlyArray<RegExp> = [
  /^sonar-project\.properties$/,
  /^\.github\/workflows\//,
  /^package(-lock)?\.json$/,
  /^pnpm-lock\.yaml$/,
  /^yarn\.lock$/,
  /^tsconfig(\..+)?\.json$/,
  /^\.eslintrc|eslint\.config\./,
  /^vitest\.config\.|^jest\.config\./,
  /^\.env($|\.(?!example$))/,
];
```

### 2.3 Secret Leakage Patterns (Zero Tolerance)
```typescript
export const SECRET_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: "github_token", regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: "sonar_token", regex: /\bsq[a-z]_[A-Za-z0-9]{20,}\b/ },
  { name: "inferway_key", regex: /\binferway_(live|test)_[A-Za-z0-9_-]{20,}\b/ },
  { name: "google_api_key", regex: /\b(AIza[0-9A-Za-z_-]{35}|AQ\.[A-Za-z0-9_-]{30,})\b/ },
  { name: "openai_key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "private_key", regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];
```

---

## 3. Token Economics & Free-Tier + Paid Budget Control (`src/state/ledger.ts`)

### 3.1 Dual-Mode Cost Accounting (Works for Both $0 Free Keys & Paid Judge Keys)
Even when running on **$0 free-tier quotas** (Inferway free lane + Google AI Studio free tier), DriftZero tracks **both**:
1. **Actual Out-of-Pocket Spend (`actual_cost_usd`):** `$0.00` for verified free-tier routes (`x-inferway-admission-lane: free` / Gemini free tier).
2. **List-Price Equivalent Cost (`estimated_cost_usd`):** Computed using standard per-1M token reference rates (and Tirion's `result-json` cost field) so the **Cost-per-Verified-Fix** dashboard metric is meaningful for enterprise SRE judges *and* enforces `DRIFTZERO_MAX_BUDGET_USD` accurately if a judge supplies a paid OpenAI/Anthropic/Gemini key!

### 3.2 Overnight 6-Hour Free-Tier Token Budget Math (IST Schedule)
| Resource | Allowance | Expected 6-Hour Usage (~45–65 Tasks) | Safety Margin |
| :--- | :--- | :--- | :--- |
| **Inferway (`qwen/qwen4-35b-a3b-uncensored`)** | **2,000,000** token-eq/day, resets **00:00 UTC (5:30 AM IST)** → up to **4,000,000** across an 11:30 PM–6:00 AM IST shift | ~40–55 Tirion tasks × ~50k–70k total tokens/task = **~2.5M–3.5M tokens** | Crosses 5:30 AM IST reset + `gemini-3-flash-preview` automatic fallback |
| **Google AI Studio (`gemini-3-flash-preview` + `3.5-flash-lite`)** | Free tier (~1M ctx, fast ~3s) | ~200–350 small Omega calls (~3k tokens avg) = **~0.8M tokens** + fallback Tirion tasks | Rate-limited via `withModelRateLimit` (12 RPM) to prevent burst `429`s |
| **Deterministic Engines (Sonar API, AST, Tests, Risk, Diff, HTML)** | Unlimited | **0 LLM tokens** | 100% immune to API outages |

### 3.3 Hard Budget Guardrails
- **Per-Shift Ceiling:** `DRIFTZERO_MAX_BUDGET_USD` (default `$5.00`). Checked *before* every task launch and *after* every LLM/Tirion call.
- **Per-Task Ceiling:** `DRIFTZERO_MAX_TASK_TOKENS = 180_000` (or `$0.50` equivalent). If Attempt 1 exceeds the per-task token cap, Attempt 2 is skipped immediately rather than doubling down on an expensive rabbit hole.
- **Graceful Budget Stop:** Reaching `>= 100%` of the cap transitions `shifts.status = 'BUDGET_CAPPED'`, emits a `BUDGET_CAP_REACHED` event, and immediately invokes `ReporterAgent.finalizeShiftReport()` so the morning dashboard is complete.
