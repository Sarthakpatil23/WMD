# 04 — Tirion, SonarQube Cloud & Drift Engines Deep Integration Spec

This document defines the exact binary contracts, CLI flags, REST/MCP queries, AST algorithms, and retry/circuit-breaker rules connecting **Headless Tirion (`v0.5.0.983`)**, **SonarQube Cloud**, **Pillar 2 Test Hardening**, and **Pillar 3 Code-to-Docs Drift**.

---

## 1. Headless Tirion CLI Invocation Contract (`tirion v0.5.0.983`)

Every Tirion execution is launched by Omega's `FixerAgent` through `harness.runGovernedCommand(...)` (recording an immutable governed command receipt in `.driftzero/omega/`).

### 1.1 Exact Command Template

```bash
tirion \
  -C "<worktreePath>" \
  --build-provider-profile "<providerProfile>" \
  --build-base-model "<baseModel>" \
  --mode build \
  --access auto \
  --prompt-permission-mode auto-approve-ask \
  --timeout 480 \
  --format jsonl \
  --result-file "<attemptDir>/tirion-result.json" \
  --output-last-message "<attemptDir>/tirion-last-message.md" \
  --prompt "@<attemptDir>/prompt.md"
```

### 1.2 Verified Flag Rationale (Empirically Checked on `tirion v0.5.0.983`)

| Flag | Purpose in DriftZero |
| :--- | :--- |
| `-C "<worktreePath>"` | Confines Tirion's working directory and workspace discovery strictly to the task's isolated Git worktree — `main` is never touched. |
| `--build-provider-profile` & `--build-base-model` | Deterministic 2-model routing per attempt: Attempt 1 uses `inferway` / `qwen/qwen4-35b-a3b-uncensored`; fallback uses `inferway` / `inferway/qwen3.8-27b-uncensored` or `google` / `gemini-3-flash-preview`. |
| `--mode build` | Enables code editing + shell test execution + live SonarQube Cloud MCP queries (`sonarqube` user MCP server with 19 tools is loaded automatically). |
| `--access auto` + `--prompt-permission-mode auto-approve-ask` | Prevents headless stalls on interactive approval prompts while remaining bounded by the worktree and timeout. |
| `--timeout 480` | 8-minute wall-clock cap per attempt. At 50% and 75% of the timeout, Tirion automatically warns the model to wrap up; on expiry it cleanly cancels and exits `143`. |
| `--format jsonl` | Streams real-time structured `PromptWireEvent` JSONL lines on `stdout`, piped straight into `.driftzero/logs/<taskId>-attempt-<n>.jsonl` for live heartbeat tracking and observability. |
| `--result-file <path>` | Writes the authoritative `result-json` aggregate (session ID, exit classification, turn count, input/output tokens, estimated cost) regardless of `--format jsonl`. |
| `--prompt "@<file>"` | Reads the prompt from disk (avoids shell escaping bugs and OS `ARG_MAX` limits on large diffs/failure logs). |

### 1.3 Exit Code Classification Matrix (Exact `tirion v0.5.0` Codes)

| Exit Code | Tirion Meaning | DriftZero Action |
| :---: | :--- | :--- |
| **`0`** | Turn completed cleanly | Parse `tirion-result.json` → record token/cost ledger → hand off worktree to `VerifierAgent` |
| **`1`** | Operation failed (tool/model error) | Inspect stderr & JSONL tail; if HTTP `402`/`429`/`503` → switch to fallback provider and retry; otherwise treat as failed attempt |
| **`2`** | CLI usage / invalid flag error | Non-retryable configuration bug → fail task immediately and log critical diagnostic |
| **`3`** | Missing profile / path / config | Non-retryable setup error → halt shift or fall back to secondary provider profile |
| **`75`** | Connection lost / provider unreachable after retries | Trigger **Provider Fallback** (`Inferway → Qwen3.8 → Gemini 3 Flash`) without burning the task's logic-retry count (up to 2 provider switches) |
| **`130`** | `SIGINT` received | Propagate graceful shift shutdown |
| **`143`** | `SIGTERM` or `--timeout` expired | Kill stray child processes in worktree, log `TIRION_TIMEOUT`, retry once with tightened scope or fallback model (e.g., faster `gemini-3-flash-preview`) |

### 1.4 Hosted SonarQube Cloud MCP Inside Tirion

Tirion is pre-configured with Sonar's official hosted MCP server:
- **Endpoint:** `https://api.sonarcloud.io/mcp` (Transport: `http`)
- **Auth:** Stored securely in Tirion's protected User credential store (`MCP_SONARQUBE_AUTHORIZATION`) — zero Docker required, zero tokens in prompts or git.
- **Verified Status:** `19 tools` advertised live (`tirion mcp show sonarqube --probe`).
- **Usage during Headless Runs:** Prompt templates explicitly instruct Tirion to query the `sonarqube` MCP tools when resolving complex Sonar rules (e.g., fetching rule explanations, issue flows, and secondary locations) rather than guessing rule semantics.

---

## 2. SonarQube Cloud REST API & Scanner Integration (`src/engines/sonarqube-client.ts`)

While Tirion uses SonarQube MCP interactively during edits, Omega's `ScoutAgent` and `VerifierAgent` query the **SonarQube Cloud REST API** directly (deterministic, 0 LLM tokens, exact JSON pagination):

### 2.1 Discovery Queries (Used by `ScoutAgent`)

| Data Needed | SonarQube Cloud Endpoint (`https://sonarcloud.io`) | Key Query Parameters |
| :--- | :--- | :--- |
| **Baseline Quality Gate & KPIs** | `GET /api/qualitygates/project_status` & `GET /api/measures/component` | `projectKey`, `metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage,line_coverage,branch_coverage,ncloc,duplicated_lines_density` |
| **Pillar 1 — Bugs & Code Smells** | `GET /api/issues/search` | `componentKeys=<projectKey>&resolved=false&types=BUG,CODE_SMELL&s=SEVERITY&asc=false&ps=100` |
| **Pillar 1 — Security Hotspots (Tier 3 Red)** | `GET /api/hotspots/search` | `projectKey=<projectKey>&status=TO_REVIEW&ps=100` |
| **Pillar 2 — Uncovered Files** | `GET /api/measures/component_tree` | `component=<projectKey>&qualifiers=FIL&metricKeys=coverage,uncovered_lines,uncovered_conditions,ncloc&s=metric&metricSort=uncovered_lines&asc=false&ps=100` |

### 2.2 Verification Scans (Used by `VerifierAgent` & Shift Baseline/Final)

- **Baseline Snapshot (Shift Start):** Queries SonarQube Cloud for `baselineMetrics` and stores them in `shifts.baseline_metrics_json`. If the forked target repo has never been scanned yet, DriftZero runs `sonar-scanner` once at shift start and polls `/api/ce/task?id=<ceTaskId>` until `status === "SUCCESS"`.
- **Per-Task Verification:**
  - Every Pillar 1 & Pillar 2 task runs the target repo's fast local test + coverage + lint/typecheck suite inside the isolated worktree first (~5–30s).
  - For Pillar 1 tasks that pass local verification, `VerifierAgent` verifies the targeted Sonar rule locally (and runs a branch scan via `sonar-scanner -Dsonar.branch.name=<branch>` when supported by the org plan, or periodic batch scan on the verified PR branch / SonarQube MCP rule check) so **zero regressions** ever slip through.
- **Final Snapshot (Shift End):** Re-queries `/api/measures/component` and `/api/qualitygates/project_status` to populate the exact **Before vs. After Executive Scorecard** in the Morning Standup Dashboard.

---

## 3. Pillar 2 — Coverage Hardening & Anti-Vacuous Test Auditor (`src/engines/test-quality-audit.ts`)

Autonomous AI agents famously cheat coverage metrics by generating tautological tests (`expect(true).toBe(true)`), mocking away the function under test, or skipping broken assertions. DriftZero prevents this with a **deterministic TypeScript AST Test Auditor**:

### 3.1 Candidate Selection (`coverage-scanner.ts`)
Selects files from SonarQube's `component_tree` (or local `coverage/coverage-summary.json`) where:
- `ncloc >= 20` (skip trivial 3-line barrel `index.ts` re-exports)
- `uncovered_lines >= 10` and `coverage < 80%`
- Not a generated file (`*.d.ts`, `dist/`, `migrations/`) and not already attempted this shift.

### 3.2 Mandatory 5-Point Anti-Vacuous Test Audit (Runs in `VerifierAgent`)
Every newly added or modified test file (`*.test.ts`, `*.spec.ts`, `*.test.js`, `*.spec.js`) is parsed with the TypeScript Compiler API (`ts.createSourceFile`) and **rejected** if *any* check fails:

1. **Real Target Import Check:** The test file MUST contain an `import` / `require` referencing the target source file (or its barrel export).
2. **Minimum Meaningful Assertions:** Every `it(...)` / `test(...)` block MUST contain at least one `expect(...)` or `assert.*(...)` call — empty test bodies or execution-only smoke tests with zero assertions are **rejected**.
3. **Zero Tautological Assertions:** Rejects literal-to-literal assertions where both actual and expected are constants/literals (e.g., `expect(true).toBe(true)`, `expect(1).toEqual(1)`, `expect("a").toBe("a")`, `expect(fn).toBeDefined()` as the *only* assertion in a test).
4. **Zero Skipped / Focused Tests:** Rejects `.skip(`, `.only(`, `.todo(`, `xit(`, `xdescribe(`, `fit(`, `fdescribe(`.
5. **Measurable Coverage Delta Gate:** Runs the target repo's coverage command before and after the change (using baseline coverage cache from shift start) and asserts:
   ```text
   afterFileLineCoverage > beforeFileLineCoverage   (strict positive delta, >= +1 covered line)
   AND totalTestsPassed > baselineTestsPassed       (actually added & executed new tests)
   AND totalTestsFailed === 0
   ```

---

## 4. Pillar 3 — Deterministic Code-to-Docs Drift Analyzer (`src/engines/doc-drift-analyzer.ts`)

Instead of asking an LLM to "review the README for vibes," DriftZero deterministically extracts **verifiable ground truth** from the codebase and cross-checks it against `README.md` and `docs/**/*.md`:

### 4.1 Four Deterministic Ground-Truth Extractors (0 LLM Tokens)

| Extractor | Ground Truth Source in Code | Markdown Surface Checked | Concrete Drift Flagged |
| :--- | :--- | :--- | :--- |
| **1. NPM Scripts Extractor** | `package.json` → `scripts` keys | Backticked `npm run <script>`, `yarn <script>`, `pnpm <script>` in `README.md` & `docs/` | **Stale/Removed Script:** Doc references `npm run lint:fix` which no longer exists in `package.json`; or core script (`test`, `build`) undocumented |
| **2. Env Var Extractor** | Regex + AST scan of `process.env.FOO` / `process.env["FOO"]` / `import.meta.env.FOO` / Zod env schemas across `src/` | Uppercase `ENV_VAR` tokens in `README.md`, `docs/`, and `.env.example` | **Missing / Renamed Env Var:** Code requires `process.env.API_TIMEOUT` but it is absent from `.env.example` & docs; or doc documents a deleted env var |
| **3. CLI Flag & Subcommand Extractor** | AST / parser scan of Commander (`program.option`, `.command`), Yargs, or `process.argv` flag definitions | `--flag` / `-f` tokens inside CLI usage sections and fenced bash blocks in docs | **Renamed/Ghost CLI Flag:** Doc shows `--dry` while code defines `--dry-run`, or omits a real flag |
| **4. Exported API Signature Extractor** | TypeScript Compiler API scan of `export function`, `export class`, `export interface`, `export const` in public entrypoints (`src/index.ts`, etc.) | Fenced `ts`/`js` code examples and API tables in `README.md` & `docs/` | **Stale Export / Signature Mismatch:** Doc calls `createClient(url, key)` with 2 positional args when exported signature changed to `createClient(options: ClientOptions)` or symbol was renamed |

### 4.2 High-Precision Filtering (Zero False-Positive Spam)
- Ignores standard POSIX/Node globals (`NODE_ENV`, `PATH`, `HOME`, `CI`, `DEBUG`, `PORT`, `PWD`, `USER`) unless explicitly parsed in app config.
- Every flagged `DocDriftMismatch` MUST include **both** exact code evidence (`codeFile:line` + snippet) and exact doc evidence (`docFile:line` + snippet).
- **Verification Gate for Pillar 3:** After Tirion edits the doc file:
  1. Re-run `DocDriftAnalyzer` in the worktree → the specific `dedupeKey` mismatch MUST disappear and **0 new mismatches** may appear.
  2. Validate all relative file links `[text](./path)` in modified Markdown files resolve to existing files in the repo.
  3. Confirm only `*.md` / `.env.example` files were modified (zero unintended source-code changes).

---

## 5. Prompt Contract & Bounded Retry / Circuit Breaker

### 5.1 Constrained Headless Tirion Prompt Structure
Every prompt written to `<attemptDir>/prompt.md` follows a strict 5-section contract:
1. **Task Objective & Exact Evidence:** Single task ID, pillar, exact file paths, line numbers, Sonar rule/message OR uncovered line ranges OR exact code-vs-doc mismatch.
2. **Hard Scope Boundaries:** Explicit `ALLOWED FILES` list, `MAX DIFF LINES` budget, and explicit `FORBIDDEN ACTIONS` (no `NOSONAR`, no `eslint-disable`, no `.skip`, no touching `package.json`/configs/unrelated files, no `git push`).
3. **Verified Institutional Memory:** Up to 5 promoted `repo_convention` / `failure_lesson` entries from `@future-agi/omega-memory`.
4. **Attempt 2 Structured Failure Feedback (Retry Only):** Exact failing stage (`DIFF_HYGIENE` / `TESTS` / `PILLAR_PROOF`), truncated test failure stack trace, and exact lines that violated the gate on Attempt 1.
5. **Required Final Action:** Run the target repo's test command inside the worktree before exiting and print a concise 3-line summary of what changed and how it was verified.

### 5.2 Bounded Retry & Circuit Breaker Rules
- **Per-Task Logic Retries:** Strictly `max 2 attempts` (`attempt 1` → fail with diagnostics → `attempt 2` → fail → mark `SKIPPED_FAILED`, discard worktree, move on). Never infinite loops.
- **Provider Circuit Breaker:** Tracks consecutive transport/quota failures (`402`, `429`, `503`, exit `75`) per provider:
  - **3 consecutive failures** on Provider A → open Provider A circuit for **15 minutes** (or until `00:00 UTC` if `402` daily quota exhausted on Inferway) and automatically route all traffic to Provider B.
  - **All providers open simultaneously** → apply exponential backoff (`30s → 60s → 120s → 300s`, max 5 probes); if still unreachable, transition shift cleanly to `CIRCUIT_OPEN` and generate the Morning Report.
