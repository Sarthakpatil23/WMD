---
description: Scout a repository (GitHub URL or local path) via Lark ScoutAgent + Auto-Provisioned SonarQube Cloud + Omega ScoutCritic and write scout-issues.md
argument-hint: <repo-url-or-path> [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--new-shift]
---
Run Lark's ScoutAgent on the target repository (automatically provisioning and scanning it on SonarQube Cloud under `SONAR_ORG` when `SONAR_TOKEN` is configured) and generate the structured `scout-issues.md` backlog.

User arguments (may be empty — default to current directory if omitted):
`{ARGUMENTS}`

Instructions:
1. Do NOT manually scan files or invent issues yourself. Execute Lark's real ScoutAgent pipeline from the Lark repository root using the shell tool:
   `npx tsx src/cli.ts agent scout {ARGUMENTS}`
   (If `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts agent scout .`)
2. Never edit any repository files in this session.
3. After the command finishes, read the top summary section of the generated `scout-issues.md` path printed by the command and present:
   - Shift ID, target repository path, and SonarCloud project URL (if connected/provisioned)
   - Counts by pillar (Quality, Coverage, Docs) and false positives dropped by ScoutCritic
   - Any environment warnings (e.g., missing `node_modules` or scanner note)
   - The exact clickable path to `scout-issues.md`
   - Next step hint: `/assess`, `/fix`, or `/fix --dry-run`
