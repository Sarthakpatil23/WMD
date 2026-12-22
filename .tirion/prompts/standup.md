---
description: Generate the Lark Morning Standup HTML Dashboard, summary.md, and Omega Executive Brief
argument-hint: [--shift-id <uuid>] [--no-ai] [--notify]
---
Run Lark's ReporterAgent + Omega StandupSynthesizer to generate the Morning Standup Dashboard (`morning-report.html`), `summary.md`, and `morning-report.json`.

User arguments (may be empty):
`{ARGUMENTS}`

Instructions:
1. Do NOT fabricate metrics or write reports manually. Execute Lark's real ReporterAgent from the Lark repository root using the shell tool (it automatically populates the minimal interactive dashboard template at `src/report/templates/morning-report.template.html` with live shift telemetry):
   `npx tsx src/cli.ts agent report {ARGUMENTS}`
   (If `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts agent report`)
2. Present the synthesized Executive Brief, PR/Escalation counts, crash recovery count, and exact paths to `summary.md` and `morning-report.html`.
