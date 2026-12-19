# 01 — Executive Concept, Positioning & Judging Rubric Alignment

> **Project:** DriftZero — Trust-First Autonomous Repo Maintainer  
> **Event:** WeMakeDevs Night Shift Hackathon 2026 (Deadline: December 23, 2026, 11:59 PM IST)  
> **Core Promise:** *Zero quality drift, zero coverage drift, and zero documentation drift while you sleep — without reckless AI changes.*

---

## 1. The Engineering Problem DriftZero Solves

Modern engineering teams ship fast under product pressure, accumulating three invisible forms of **repository drift** that never get prioritized during daytime sprints:

1. **Quality & Security Drift:** Maintainability smells, subtle logic bugs, and unreviewed security hotspots pile up in SonarQube Cloud.
2. **Coverage & Regression Drift:** Newly shipped modules lack unit tests, causing coverage to erode and making future refactors dangerous.
3. **Code-to-Docs Drift:** CLI flags are renamed, environment variables are added, npm scripts change, and exported API signatures evolve — while `README.md` and `docs/` quietly become lies.

Senior engineers already have plenty of AI coding tools, yet **almost no real engineering team leaves an autonomous AI coding bot running unsupervised overnight**. Why? Because existing autonomous bots fail the **Trust Test**:
- They edit sensitive auth/payment/crypto code at 3:00 AM without permission.
- They open unverified PRs that break tests or introduce new lint/Sonar issues.
- They write vacuous tests (`expect(true).toBe(true)`) just to game coverage percentages.
- They lose state on crash, opening duplicate PRs or corrupting `main`.
- They burn runaway API bills on exploratory loops and wake engineers up to noisy PR spam.

**DriftZero** is architected from first principles to pass the one question Staff/Principal judges actually care about:
> *"Would a real engineering team actually leave this running overnight on a real repository?"*

---

## 2. Why DriftZero Outperforms Competing Hackathon Approaches

| Dimension | Generic SonarQube Auto-Fixer Bot | Event-Driven GitHub Issue Bot | **DriftZero (3-Pillar Trust-First Maintainer)** |
| :--- | :--- | :--- | :--- |
| **6-Hour Queue Authenticity** | Runs out of trivial lint fixes in 45 min or spams repetitive cosmetic diffs | Stalls at 2:00 AM unless issues are artificially seeded | Deep, deterministic, inexhaustible backlog across **3 real drift pillars** (SonarQube issues + uncovered files + code-to-docs mismatches) |
| **Engineering Signal-to-Noise** | Low — mixes safe smells with risky refactors indiscriminately | Low — high hallucination rate reproducing vague natural-language bug reports | High — deterministic **Blast-Radius Risk Tiering** routes Low→PR, Medium→Draft PR, High→**Intentionally Untouched Escalation** |
| **Verification Rigor** | Often opens PRs without proving tests pass or Sonar improved | Frequently breaks existing tests or adds regressions | **Closed Self-Verifying Gate**: zero PRs opened unless test suite passes, SonarQube verifies delta, test-quality AST audit passes, and diff-hygiene passes |
| **Crash Durability** | In-memory loop; `SIGKILL` causes duplicate PRs & dirty working tree | Re-processes open issues on restart | **Dual-layer durability**: Omega `defineHarness` durable receipts + SQLite WAL state machine + isolated Git worktree orphan reaper + idempotent remote PR checks |
| **Cost Predictability** | Unbounded multi-turn loops | Massive exploratory token burn | Deterministic zero-token discovery/verification + **2-Model BYOM routing** (Inferway Qwen4 free tier + Google Gemini 3 Flash) + hard dollar/token ledger cap |
| **Morning Handover UX** | Raw terminal logs or scattered PR list | GitHub notification flood | **Interactive Standalone Morning Standup Dashboard** (Green/Yellow/Red/Skipped tabs, Before/After scorecard, 6h crash-recovery timeline, Cost-per-Verified-Fix) |

---

## 3. Explicit Scope Boundaries (Non-Goals)

Protecting **6-hour authenticity**, **judge reproducibility**, and our **Dec 19–23 build schedule** requires ruthless scope discipline. DriftZero explicitly **excludes**:

- **No GitHub Issue Triage / Reproduction:** Natural-language issues are flaky overnight, create empty queues on forked repos without artificial seeding, and burn unpredictable exploratory tokens.
- **No Auto-Merging PRs:** Humans retain 100% merge authority. DriftZero prepares verified PRs and structured advisories — never pushes to `main` or calls `gh pr merge`.
- **No Autonomous Edits to High-Risk Domains:** Files matching sensitive paths (`auth`, `crypto`, `security`, `billing`, `payment`, `migrations`, `infra`, `.github/workflows`, `sonar-project.properties`) or SonarQube Security Hotspots are **strictly Tier 3 (Red)** — DriftZero refuses to modify them and produces a structured human remediation brief instead.

---

## 4. Point-by-Point Alignment Against the 100-Point Rubric & Bonus Prizes

### 4.1 Core 100-Point Judging Rubric

| Rubric Category | Weight | Judge | How DriftZero Maximizes Every Point |
| :--- | :---: | :--- | :--- |
| **1. Tirion & SonarQube Integration** | **25 pts** | Sonar | - **Built with Tirion:** DriftZero's own source code is built iteratively using Tirion CLI.<br>- **Live SonarQube Cloud MCP:** Tirion is connected directly to Sonar's hosted MCP (`https://api.sonarcloud.io/mcp`, 19 live tools verified) with zero Docker overhead.<br>- **Real Issues Resolved:** Overnight shift pulls real bugs, code smells, security hotspots, and uncovered files from SonarQube Cloud on a forked medium-sized OSS repo, fixes safe/medium items via headless Tirion, and proves resolution via `sonar-scanner` + SonarQube Cloud API.<br>- **Clean Quality Gate:** DriftZero's own `main` branch (`Sarthakpatil23_WMD`) passes the unmodified SonarQube Cloud Quality Gate with `0` npm vulnerabilities and high Vitest `lcov` coverage. |
| **2. Omega Runtime & Durability** | **25 pts** | Future AGI | - **Official `@future-agi/*@1.5.0` Stack:** Built natively on `@future-agi/omega-core`, `@future-agi/omega-sdk` (`defineHarness`, `runGovernedCommand`, `agent`, `tool`, `runAgent`), and `@future-agi/omega-memory` (`SqliteMemoryStore`, `defineMemoryView({ includeUnverified: false })`, hash-chained `memory/events.jsonl`).<br>- **Distinct Scoped Agents:** 6 cleanly bounded roles (`Scout`, `RiskAssessor`, `Fixer`, `Verifier`, `Publisher`, `Reporter`) with typed Zod handoff contracts and verified handoff receipts.<br>- **Bulletproof Pull-the-Plug Recovery:** SQLite WAL transactional state machine + Omega harness event log + Git worktree orphan reaper + idempotent GitHub branch/PR reconciliation guarantee zero duplicated work, zero duplicate PRs, and zero corrupted git state on `SIGKILL` at *any* millisecond.<br>- **Authentic 6+ Hour Log:** Real continuous overnight execution persisted in structured JSONL + readable summary committed under `runs/`. |
| **3. Synergy Between Both Tools** | **20 pts** | Joint | - Targets the **Winning Tier** (far beyond "built with Tirion, runs on Omega"):<br>- Omega's `Fixer` agent executes **headless Tirion** (`tirion --prompt ... --format jsonl --result-file ... --timeout ...`) as a governed command (`harness.runGovernedCommand`) inside isolated Git worktrees.<br>- Tirion consumes live SonarQube MCP context during edits; Omega's `Verifier` gates every Tirion output on tests + SonarQube verification + diff hygiene; Omega's `memory` promotes verified fix patterns across the 6-hour shift so later Tirion prompts avoid repeating failed strategies. |
| **4. Real-World Engineering Value & Trust** | **20 pts** | WeMakeDevs | - **Blast-Radius Risk Tiering (Green / Yellow / Red):** Proves restraint by refusing to touch Tier 3 security/auth/hotspot items.<br>- **Anti-Vacuous Test Auditor:** Rejects tautological tests, `.skip`/`.only`, or zero-coverage-delta tests.<br>- **Rule-Tampering Guard:** Automatically rejects any diff adding `NOSONAR`, `eslint-disable`, `@ts-ignore`, or altering lint/Sonar/CI configs.<br>- **Zero-Secret Guard:** Scans every diff before pushing.<br>- **Hard Budget & Rate-Limit Resilience:** Automatic 2-model fallback (`Inferway Qwen4 → Google Gemini 3 Flash`) with hard dollar/token ceiling and transparent `SKIPPED/FAILED` reporting. |
| **5. Demo Video** | **10 pts** | Panel | - Tight ≤3-minute script showing: (1) Tirion building & running with SonarQube MCP, (2) Live Omega agent pipeline handoffs, (3) Real mid-task `SIGKILL` crash & clean zero-duplication recovery, (4) Interactive Morning Standup Dashboard & real merged-ready GitHub PRs + green SonarQube Quality Gate. |

### 4.2 Bonus Prize Optimization

| Bonus Prize | Award | DriftZero Strategy |
| :--- | :--- | :--- |
| **Best Morning Report** | **AirPods 5** (per member) | Standalone single-file interactive HTML **Morning Standup Dashboard** (`morning-report.html`) requiring zero server or internet: executive Before/After scorecard, Green/Yellow/Red/Skipped review tabs with clickable GitHub PR links, interactive 6-hour chronological shift timeline with highlighted `CRASH_RECOVERED` pins, and exact **Cost-per-Verified-Fix** ledger. |
| **Best Social Media Post** | **Keychron Mechanical Keyboard** | Visual thread on X + LinkedIn featuring the Morning Standup Dashboard screenshot, real Before/After SonarQube metrics, the live `SIGKILL` recovery clip, and tagging `@SonarSource`, `@FutureAGI_`, and `@WeMakeDevs`. |
| **GitHub Star Raffle** | **Apple HomeView** | Star the official Future AGI Omega repository on GitHub before submission closes. |

---

## 5. Disqualification Trap Audit (Zero-Tolerance Checklist)

Every architectural decision is explicitly guarded against the 6 non-negotiable disqualification rules in [spec2.md](file:///home/sarthak/WMD/spec2.md#L75-L98):

| Disqualification Trap | Structural Prevention Built Into Architecture |
| :--- | :--- |
| **1. Single-tool usage** | Both `@future-agi/omega-*` (orchestration, memory, harness) and `tirion` (project build + headless overnight execution with SonarQube MCP) are load-bearing core components. |
| **2. Faked logs / artificial `sleep()`** | Zero synthetic sleeps. Backoff occurs *only* on genuine HTTP `429`/`503` responses (logged with exact HTTP status & `Retry-After`). Every event carries wall-clock UTC timestamps, real git SHAs, real Vitest/test output digests, real Tirion session IDs, and real SonarQube task IDs. |
| **3. Failed judge pull-the-plug test** | Dedicated `SIGKILL` recovery engine runs on every startup before claiming new work; `.env.example` + 3-command setup lets judges drop in *any* OpenAI-compatible or Gemini key and kill/restart mid-task reliably. |
| **4. Weakened SonarQube Quality Gate** | Unmodified SonarQube Cloud default ("Sonar way") Quality Gate on `Sarthakpatil23_WMD`; diff-hygiene gate blocks any PR touching `sonar-project.properties` or adding `NOSONAR` suppressions. |
| **5. Committed secrets or poor hygiene** | `.gitignore` strictly excludes `.env`, SQLite DBs, and temporary worktrees; pre-push diff scanner checks for secret patterns (`sk-`, `gho_`, `sqp_`, `inferway_live_`, `AQ.`, high-entropy tokens); MIT `LICENSE` + reproducible `README.md`. |
| **6. Trivial toy target repo** | Target is a forked real, medium-sized open-source TypeScript/Node.js repository with authentic SonarQube issues, uncovered modules, and real documentation drift. |
