---
description: Assess all scouted issues with Lark RiskAssessorAgent (Green/Yellow/Red + Security Architect advisories) and write assessment.md
argument-hint: [--shift-id <uuid>]
---
Run Lark's RiskAssessorAgent on all unassessed issues in the active shift and write the categorized `assessment.md` execution queue.

User arguments (may be empty):
`{ARGUMENTS}`

Instructions:
1. Do NOT manually score or categorize issues yourself. Execute Lark's real RiskAssessorAgent from the Lark repository root using the shell tool:
   `npx tsx src/cli.ts agent assess {ARGUMENTS}`
   (If `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts agent assess`)
2. Never modify any repository source files in this session.
3. After the command finishes, read the distribution table and Tier 3 Red summary from the generated `assessment.md` path and present:
   - Shift ID & risk-tier breakdown (Tier 1 Green, Tier 2 Yellow, Tier 3 Red untouched)
   - Key Tier 3 Red security escalations (if any)
   - The exact path to `assessment.md` (mentioning the user can uncheck `[x]` -> `[ ]` on any item to skip it)
   - Next step hint: `/fix` or `/fix --dry-run`
