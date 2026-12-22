---
description: Run the complete autonomous Lark Night Shift (Auto-Provision SonarCloud -> Scout -> Assess -> Fix -> Verify -> Publish -> Morning Standup Dashboard)
argument-hint: <repo-url-or-path> [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--duration-min 375] [--budget 5.00] [--max-tasks <n>] [--dry-run]
---
Run Lark's full autonomous end-to-end Night Shift pipeline (Auto-Provision & Scan on SonarQube Cloud if not already connected -> ScoutAgent -> RiskAssessorAgent -> FixerAgent -> 5-stage VerifierAgent + Adversarial Critic -> PublisherAgent -> ReporterAgent) with full SQLite WAL + SIGKILL crash recovery.

User arguments (may be empty — default to current directory if omitted):
`{ARGUMENTS}`

Instructions:
1. Do NOT edit target repository files directly in this outer Tirion session. Delegate 100% of execution to Lark's durable Omega pipeline from the Lark repository root using the shell tool **outside the read-only OS shell sandbox** (request unsandboxed execution, because Lark spawns nested headless `tirion` workers that require write access to `~/.tirion/workspaces`):
   `npx tsx src/cli.ts nightshift {ARGUMENTS}`
   (If `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts nightshift .`)
2. Wait for the pipeline to finish and report:
   - Shift ID, final status, tasks processed, and crash recovery count
   - SonarCloud project dashboard URL (if provisioned/connected)
   - Paths to `scout-issues.md`, `assessment.md`, `summary.md`, and `morning-report.html`
