# 08 — Target Repository Strategy & 6-Hour Overnight Run Protocol

This document specifies how to pick and prepare the **forked real open-source target repository**, configure dual SonarQube Cloud projects, execute the **15-minute pre-flight + `SIGKILL` crash drill**, and run an **authentic, judge-verifiable 6+ hour unattended overnight shift**.

---

## 1. Target Open-Source Repository Selection Criteria

Per [spec2.md](file:///home/sarthak/WMD/spec2.md#L96-L97), running on a trivial toy repo is an immediate disqualification risk. The ideal target repository satisfies **all 7 criteria**:

| Criterion | Concrete Target | Why It Matters |
| :--- | :--- | :--- |
| **Language & Runtime** | **TypeScript / Node.js** (matches our `Node 22.24` + `npm` + TS AST engines cleanly) | Zero extra compilers/Docker needed; Pillar 2 AST test audit & Pillar 3 TS doc-drift analyzer work at 100% precision |
| **Repository Size** | **5,000 – 35,000 LOC** (medium-sized real OSS project, 40–180 source files) | Large enough for a rich 6-hour backlog across all 3 pillars; small enough that `npm test` and `sonar-scanner` stay fast |
| **Fast Local Test Suite** | `npm test` runs cleanly in **< 30 seconds** with **0 pre-existing failures** and supports `lcov` coverage | Every task runs tests 1–2 times inside Verifier; slow 5-min test suites waste shift time |
| **Real SonarQube Backlog** | **>= 30 open SonarQube issues** (mix of code smells, bugs, and ideally **2+ Security Hotspots** for Tier 3 Red escalations!) | Guarantees authentic Pillar 1 fixes + genuine Red Tab escalations |
| **Real Coverage Gaps** | Baseline coverage **30% – 75%** with **>= 15 uncovered files** (`uncovered_lines >= 15`) | Guarantees authentic Pillar 2 unit tests with visible coverage delta |
| **Real Documentation Surface** | Substantive `README.md` + `docs/` with CLI flags, env vars, npm scripts, or exported API docs | Guarantees authentic Pillar 3 deterministic code-to-docs drift findings |
| **Permissive License** | MIT / Apache-2.0 / ISC | Clean public fork under `Sarthakpatil23/<target-repo>` |

### Candidate Shortlist to Evaluate & Fork (Dec 20 Morning)
1. **Option A — Real OSS CLI / Developer Tool (TypeScript + Vitest/Jest):** e.g., a mature Node/TS CLI utility, markdown/static-site tool, OpenAPI/JSON schema tool, or HTTP/API mock server (10K–25K LOC, fast unit tests, rich CLI flags + README docs).
2. **Option B — Real OSS Backend/Fintech/API Service (TypeScript + Express/Fastify):** e.g., a medium-sized TS API service with env vars, config schemas, route handlers, auth middleware (great natural Tier 3 Red boundary!), and partial test coverage.
3. **Pre-Fork 5-Minute Verification Checklist (Run Before Committing to Target):**
   ```bash
   gh repo fork <upstream-owner>/<repo> --clone=false
   git clone https://github.com/Sarthakpatil23/<repo>.git /home/sarthak/driftzero-target
   cd /home/sarthak/driftzero-target
   npm ci && npm test          # Must exit 0 in < 30s
   ```
   Then import `Sarthakpatil23/<repo>` into your existing SonarQube Cloud org **`sarthakpatil23`** (same 2 clicks you already did!) and run **one baseline `sonar-scanner` pass** to verify it has >= 25 real issues, uncovered files, and hotspots.

---

## 2. Dual SonarQube Cloud Configuration

| Project | SonarQube Cloud Org | Project Key | Purpose |
| :--- | :--- | :--- | :--- |
| **DriftZero (Our Submission Repo)** | `sarthakpatil23` | `Sarthakpatil23_WMD` *(already imported!)* | Mandatory **PASS** on unmodified SonarQube Cloud Quality Gate on `main` (25-pt Sonar rubric + Rule 4) |
| **Forked Target OSS Repo** | `sarthakpatil23` | `Sarthakpatil23_<target>` | Overnight target for Scout discovery, before/after scorecard, and verified PR fixes |

Both projects share your already-verified `SONAR_TOKEN` and hosted SonarQube Cloud MCP (`https://api.sonarcloud.io/mcp`, 19 tools live in Tirion).

---

## 3. 15-Minute Pre-Flight Stress Test & `SIGKILL` Pull-the-Plug Drill (`scripts/crash-drill.sh`)

**NEVER** launch a 6-hour overnight shift without passing a full 15-minute live dress rehearsal first! Execute this drill on **Dec 21 daytime**:

1. **Baseline Verification:** Run `driftzero shift start --target /home/sarthak/driftzero-target --duration-min 15 --budget 1.00`.
2. **Observe Task #1 Complete:** Verify Task #1 transitions `PENDING → ASSESSING → WORKTREE_READY → FIXING → VERIFYING → PUBLISHING → COMPLETED`, opens a real PR on the forked target repo, prunes its worktree, and renders `morning-report.html`.
3. **Execute Real Mid-Task `SIGKILL` (Pull-the-Plug):** Wait until Task #2 enters `FIXING` (headless Tirion actively editing inside `.driftzero/worktrees/<task-2>`), then kill the process abruptly:
   ```bash
   kill -9 $(cat .driftzero/runner.pid)
   ```
4. **Inspect Post-Crash State:**
   - Confirm target repo `main` is 100% clean (`git status` empty).
   - Confirm `.driftzero/state.sqlite` opens cleanly without corruption (`PRAGMA integrity_check` → `ok`).
5. **Restart & Verify Recovery:**
   ```bash
   driftzero shift resume
   ```
   **Mandatory Pass Criteria (ALL must hold):**
   - [ ] Startup detects dead PID, prunes Task #2's orphaned worktree, and logs a visible `CRASH_RECOVERED` event.
   - [ ] Task #1 is **NOT** repeated and **NO** duplicate PR is opened for Task #1.
   - [ ] Task #2 resumes cleanly from a fresh worktree and completes (or skips after 2 bounded attempts).
   - [ ] `morning-report.html` displays the `CRASH_RECOVERED` pin on the timeline and opens cleanly in the browser.
6. **Second Crash Drill (Mid-`PUBLISHING`):** Repeat once more by killing right after PR creation (or via automated integration test in `tests/integration/crash-recovery.test.ts`) to prove `gh pr list --head <branch>` prevents duplicate PRs even if killed *between* `gh pr create` and SQLite commit.

---

## 4. Authentic 6+ Hour Overnight Run Protocol (Targeting Dec 21 Night; Dec 22 Buffer)

### 4.1 Optimal Start Time Window (Exploiting Inferway's 00:00 UTC Reset)
- **Recommended Start Time:** **11:30 PM – 12:30 AM IST** (Dec 21 night).
- **Why:** Runs continuously for **6h 15m – 6h 30m** (finishing ~6:00 AM – 7:00 AM IST, comfortably above the 6.0-hour minimum!). Crucially, it crosses **00:00 UTC (5:30 AM IST)** when Inferway resets its **2,000,000 free token-equivalents/day** allowance — giving up to **4,000,000 free coding tokens** across one continuous shift, backed seamlessly by Google AI Studio (`gemini-3-flash-preview` / `gemini-3.5-flash-lite`)!

### 4.2 Pre-Launch Linux Checklist
- [ ] Laptop plugged into AC power; disable auto-suspend in GNOME/KDE power settings.
- [ ] Verify `git status` clean in both `/home/sarthak/WMD` and `/home/sarthak/driftzero-target`.
- [ ] Verify network & auth health via `driftzero doctor` (checks Node 22.18+, `tirion --version`, `tirion mcp show sonarqube --probe`, `sonar-scanner`, `gh auth status`, Google AI Studio ping, Inferway ping, SonarQube API ping).
- [ ] Launch via `scripts/run-overnight.sh` which wraps the process in `systemd-inhibit`:
  ```bash
  systemd-inhibit \
    --what=sleep:idle:handle-lid-switch \
    --who="DriftZero" \
    --why="WeMakeDevs Night Shift 2026 — 6+ hour autonomous maintenance run" \
    npx tsx src/cli.ts shift start \
      --target /home/sarthak/driftzero-target \
      --sonar-project Sarthakpatil23_<target> \
      --duration-min 375 \
      --budget 5.00
  ```
- [ ] **Optional Real Crash Proof Inside the 6-Hour Shift:** At ~hour 1 (or during the recorded demo segment), perform one real `SIGKILL` + immediate `driftzero shift resume` so the committed `runs/<shift-id>/` log contains genuine, timestamped proof of pull-the-plug recovery!

---

## 5. Committed `runs/` Directory Format & Judge Reproducibility

Per Rule 2 of [spec2.md](file:///home/sarthak/WMD/spec2.md#L80-L83), the authentic 6+ hour execution artifacts are committed directly into the repository under `runs/<shift-id>/`:

```text
runs/
└── 2026-12-21T18-00Z-shift-<short-id>/
    ├── shift-log.jsonl          # Authentic chronological UTC event stream (redacted of any secrets)
    ├── morning-report.json      # Structured final report payload (exact schema in Doc 06)
    ├── morning-report.html      # Standalone interactive Morning Standup Dashboard
    └── summary.md               # Executive Markdown receipt with clickable GitHub PR links
```

### Judge Reproducibility Guarantee (For Finalist Pull-the-Plug Testing)
Our `README.md` provides a **3-step reproduction guide** so any judge can run DriftZero and test `SIGKILL` recovery on their own laptop in under 5 minutes:
1. `git clone https://github.com/Sarthakpatil23/WMD.git && cd WMD && npm ci`
2. Copy `.env.example` → `.env`, plug in any OpenAI-compatible or Gemini API key + `SONAR_TOKEN` + `GITHUB_TOKEN` (or run `--dry-run-publish` if they don't want PRs opened on GitHub).
3. Run `npm run dev -- shift start --target <repo-path> --duration-min 15`, hit `kill -9` / `Ctrl+C` mid-task, then run `npm run dev -- shift resume` and inspect `runs/<shift-id>/morning-report.html`.
