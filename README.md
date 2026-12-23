# Lark — Trust-First Autonomous Overnight Repository Maintainer

> Eliminate quality drift, test coverage drift, and documentation drift while your team sleeps — without ever touching `main`, auto-merging, or leaking secrets.

![Lark — Overnight Repo Maintainer Architecture](./assets/lark-architecture.png)

- **Live Morning Report:** https://sarthakpatil23.github.io/WMD/reports/8e7e1836-7087-46f3-8d33-65d2c29ca26f/
- **Shift Artifacts & Structured Logs:** [`runs/8e7e1836-7087-46f3-8d33-65d2c29ca26f/`](./runs/8e7e1836-7087-46f3-8d33-65d2c29ca26f/)

---

## Overnight Shift Results

Verified SonarQube Cloud before/after results from an autonomous overnight shift on `Sarthakpatil23_Odoo-Hackathon` (`093efed` → `46bb40a`) — cutting Bugs and Code Smells by **77.6%** while leaving all 4 security vulnerabilities untouched and escalated as `TIER_3_RED`:

![Before → After Results (Sarthakpatil23_Odoo-Hackathon)](./assets/before-after-results.png)

---

## What the Agents Do

Lark runs a durable pipeline of **6 specialist agents** plus a **CrashRecovery** worker. Every code edit happens in an isolated Git worktree (`lark/<pillar>/<taskId>`), passes a 5-stage verification gate, and opens a GitHub PR for human review.

| Agent | Responsibility |
| :--- | :--- |
| **ScoutAgent** (`src/agents/scout.ts`) | Discovers issues across 3 pillars — **SonarQube Cloud** quality/security findings, **LCOV / Sonar** test coverage gaps, and **TypeScript AST** code-to-docs drift — then filters false positives with `ScoutCritic`. |
| **RiskAssessorAgent** (`src/agents/risk-assessor.ts`) | Scores blast radius (`0–100`) and classifies every task before any file is touched: **Green** (Ready PR, ≤150 lines), **Yellow** (Draft PR, ≤250 lines), or **Red** (security/sensitive paths — **never modified**; writes a human remediation brief instead). |
| **FixerAgent** (`src/agents/fixer.ts`) | Prepares an isolated Git worktree, recalls verified lessons from Omega Memory, packs surgical code/rule context, and runs **Headless Tirion** to apply the fix with automatic multi-key failover. |
| **VerifierAgent** (`src/agents/verifier.ts`) | Fail-closed 5-stage gate: (1) clean exit, (2) diff hygiene (scope, line cap, zero rule suppressions, zero secret leaks), (3) full test suite pass, (4) pillar-specific proof (AST anti-vacuous test audit / doc-drift recheck), and (5) cross-model **AdversarialCodeCritic** review (`>= 7/10`). |
| **PublisherAgent** (`src/agents/publisher.ts`) | Authors a clean PR title/description grounded in the verified diff, commits inside the worktree, pushes idempotently via `gh`, opens Ready (Green) or Draft (Yellow) PRs, and cleans up the worktree. |
| **ReporterAgent** (`src/agents/reporter.ts`) | Generates the standalone **Morning Report** (`morning-report.html`, `morning-report.json`, `summary.md`) with PR links, security escalations, pull-the-plug recovery telemetry, and optional GitHub Pages / Slack / WhatsApp delivery. |
| **CrashRecovery** (`src/omega/recovery.ts`) | Deterministic `SIGKILL` pull-the-plug recovery on startup: reaps orphan processes, repairs truncated JSONL logs, prunes stale worktrees, reconciles existing PRs, and requeues interrupted tasks with zero duplicate PRs. |

---

## AI Tools Used (Besides Tirion)

- **Antigravity** — AI coding assistant used during development, debugging, architecture refinement, and report/UI authoring.
- **Future AGI Omega** (`@future-agi/omega-core`, `omega-sdk`, `omega-memory`) — Multi-agent orchestration, durable shift checkpoints, governed tool execution, and verified cross-task memory.
- **Google Gemini** (`gemini-3-flash-preview`, `gemini-3.5-flash-lite`) — Powers the cross-model `AdversarialCodeCritic` reviewer, `ScoutCritic` false-positive filter, Red-tier security advisories, PR narratives, and morning brief synthesis.
- **Inferway** (`qwen/qwen4-35b-a3b-uncensored`, `qwen3-8-27b-uncensored`) — Primary coding model pool invoked via Headless Tirion with automatic key-slot rotation on rate limits.

---

## How to Run

### Prerequisites

- **Node.js `>= 22.18.0`**
- **Tirion CLI** (`tirion`) configured with your provider profile(s)
- **GitHub CLI** (`gh`) authenticated (`GITHUB_TOKEN`)
- **SonarScanner CLI** (`sonar-scanner`) + SonarQube Cloud credentials (`SONAR_TOKEN`, `SONAR_ORG`)

### Setup

```bash
npm install
cp .env.example .env      # Fill in your API keys (never commit .env)
npm run dev -- doctor     # Verify binaries, keys, SonarCloud, and SQLite WAL
npm run typecheck && npm run build && npm test
```

### Run an Autonomous Night Shift

```bash
# Dry-run on any GitHub repository or local path (3 tasks, no remote push)
npm run dev -- nightshift https://github.com/owner/repo --max-tasks 3 --dry-run

# Full unattended overnight shift (e.g., 6+ hours, $5 budget cap)
npm run dev -- nightshift https://github.com/owner/repo --duration-min 375 --budget 5.00

# Resume an interrupted shift (pull-the-plug recovery)
npm run dev -- shift resume
```

### Run Modular Agent Stages

```bash
npm run dev -- agent scout https://github.com/owner/repo   # Discover & filter issues
npm run dev -- agent assess                                # Score blast radius & quarantine Red items
npm run dev -- agent fix 5                                 # Fix, verify & open up to 5 PRs
npm run dev -- agent report --notify                       # Render Morning Report & notify
npm run dev -- report deploy --repo owner/repo             # Publish live HTML report to GitHub Pages
```

### Tirion Slash Commands (`.tirion/prompts/`)

Inside **Tirion CLI** or **Tirion Desktop**, run any stage directly with these custom `/` commands:

| Command | Arguments | Use |
| :--- | :--- | :--- |
| `/scout` | `<repo-url-or-path> [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--new-shift]` | Auto-provisions/scans the repo on SonarQube Cloud, runs `ScoutAgent` + `ScoutCritic`, and writes `scout-issues.md`. |
| `/assess` | `[--shift-id <uuid>]` | Scores blast radius (`Green` / `Yellow` / `Red`), quarantines Red security items untouched with advisories, and writes `assessment.md`. |
| `/fix` | `[max-tasks] [--dry-run] [--pillar quality\|coverage\|docs] [--task-id <id>]` | Auto-assesses if needed, then runs `Fixer → 5-Stage Verifier (+ Critic) → Publisher` in isolated worktrees to open verified PRs. |
| `/standup` | `[--shift-id <uuid>] [--no-ai] [--notify]` | Runs `ReporterAgent` + `StandupSynthesizer` to generate `morning-report.html`, `morning-report.json`, and `summary.md`. |
| `/nightshift` | `<repo-url-or-path> [--duration-min 375] [--budget 5.00] [--max-tasks <n>] [--dry-run]` | Runs the full end-to-end unattended Night Shift (`Scout → Assess → Fix → Verify → Publish → Morning Report`) with `SIGKILL` crash recovery. |
| `/dz-status` | `[--shift-id <uuid>]` | Shows active shift status, PR counts, Red escalations, and remaining pending queue from SQLite. |

### Operational Scripts

- **`scripts/run-overnight.sh`** — Runs `doctor` and launches a 6+ hour (`375m`) unattended shift wrapped in `systemd-inhibit` so the host stays awake.
- **`scripts/crash-drill.sh`** — Pull-the-plug (`kill -9`) drill that kills a live shift mid-task, verifies `main` is untouched, resumes, and confirms `CRASH_RECOVERED` with zero duplicate PRs.

---

## Environment Variables

See [`.env.example`](./.env.example) for the full template. Core variables:

- **Models:** `GEMINI_API_KEY` (or `GOOGLE_API_KEY`), `INFERWAY_API_KEY` / `INFERWAY_API_KEYS`
- **Repository & Sonar:** `GITHUB_TOKEN`, `SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`
- **Guardrails:** `LARK_MAX_BUDGET_USD` (default `5.00`), `TIRION_TASK_TIMEOUT_SEC` (default `480`)
- **Optional Hosting & Alerts:** `LARK_PAGES_REPO`, `SLACK_WEBHOOK_URL`, `CALLMEBOT_PHONE` / `CALLMEBOT_API_KEY`

---

## License

MIT
