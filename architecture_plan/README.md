# DriftZero — Architecture Plan & Implementation Blueprint

> **Project:** DriftZero — Trust-First Autonomous Repo Maintainer  
> **Event:** WeMakeDevs Night Shift Hackathon 2026 (Deadline: Dec 23, 2026, 11:59 PM IST)  
> **Repository:** `Sarthakpatil23/WMD` (SonarQube Cloud: `sarthakpatil23` / `Sarthakpatil23_WMD`)  
> **Source Directive:** [spec2.md](../spec2.md)

---

## Navigation Index

| # | Document | Scope & Key Contents |
| :-: | :--- | :--- |
| **01** | [01-executive-concept-and-rubric.md](./01-executive-concept-and-rubric.md) | Locked 3-pillar + trust-first positioning, competitive comparison, 100-point rubric & bonus prize mapping, 6 disqualification trap guards |
| **02** | [02-system-architecture-and-adrs.md](./02-system-architecture-and-adrs.md) | Full Mermaid architecture, single-task pipeline & 2-model routing diagrams, exact repository tree, and 8 formal ADRs |
| **03** | [03-agent-topology-handoffs-and-memory.md](./03-agent-topology-handoffs-and-memory.md) | 6 Omega agents (`Scout`, `RiskAssessor`, `Fixer`, `Verifier`, `Publisher`, `Reporter`), exact `@future-agi/omega-*@1.5.0` wiring, Zod schemas, Blast-Radius formula, trust-gated `@future-agi/omega-memory` |
| **04** | [04-tirion-sonarqube-and-drift-engines.md](./04-tirion-sonarqube-and-drift-engines.md) | Verified `tirion v0.5.0.983` headless CLI contract & exit codes, hosted SonarQube Cloud MCP (`19 tools`), SonarQube REST API, Pillar 2 Anti-Vacuous Test AST Auditor, Pillar 3 Deterministic Doc-Drift Analyzer |
| **05** | [05-durability-idempotency-and-recovery.md](./05-durability-idempotency-and-recovery.md) | Shift/task finite state machine, full SQLite WAL DDL, atomic write protocol, Git worktree orphan reaper, idempotent PR reconciliation, millisecond-by-millisecond `SIGKILL` recovery proof |
| **06** | [06-morning-standup-dashboard.md](./06-morning-standup-dashboard.md) | Bonus Prize (AirPods 5) specification: strict Zod `morning-report.json` schema, zero-server single-file HTML/CSS/JS layout, Green/Yellow/Red/Skipped tabs, 6h timeline, Cost-per-Verified-Fix formulas |
| **07** | [07-failure-modes-guardrails-and-cost-control.md](./07-failure-modes-guardrails-and-cost-control.md) | 16-row SRE threat & failure matrix, forbidden rule-tampering & secret regexes, 6-hour IST free-tier token math (crossing Inferway's 5:30 AM IST reset), hard USD budget cap |
| **08** | [08-target-repo-and-6-hour-run-protocol.md](./08-target-repo-and-6-hour-run-protocol.md) | Forked OSS repo criteria & checklist, dual SonarQube Cloud setup, 15-min pre-flight & `kill -9` drill, authentic 6+ hour `systemd-inhibit` runbook, `runs/` committed format & judge guide |
| **09** | [09-implementation-blueprint.md](./09-implementation-blueprint.md) | Dependency-ordered build phases mapped to Dec 19–23, Tirion build checkpoints, Vitest & SonarQube Quality Gate milestones, ≤3-minute demo video shot list |

---

## Verified Local Environment Snapshot (Ready for Phase 1 Build)

| Component | Verified Status |
| :--- | :--- |
| **Node.js / npm** | `v22.24.0` / `10.9.9` (exceeds Omega's `22.18+` hard requirement) |
| **Omega SDK Suite** | `@future-agi/omega-core@1.5.0`, `@future-agi/omega-sdk@1.5.0`, `@future-agi/omega-memory@1.5.0` installed (`0` npm audit vulnerabilities) |
| **Tirion CLI** | `v0.5.0.983` installed & live-tested against both configured providers |
| **2-Model BYOM Stack** | **Inferway** (`qwen/qwen4-35b-a3b-uncensored` + `inferway/qwen3.8-27b-uncensored`, 2M free tok-eq/day resetting 5:30 AM IST) + **Google AI Studio** (`gemini-3-flash-preview` + `gemini-3.5-flash-lite`) |
| **SonarQube Cloud + MCP** | Org `sarthakpatil23`, project `Sarthakpatil23_WMD`, `sonar-scanner` installed, hosted MCP (`https://api.sonarcloud.io/mcp`) live-verified with **19 tools** (zero Docker) |
| **GitHub Auth** | `gh 2.67.0` authenticated as `Sarthakpatil23`; `.env` populated & verified gitignored |
