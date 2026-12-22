---
description: Auto-assess (if needed), then fix, verify (5-stage gate + Adversarial Critic), and open PRs for pending Green -> Yellow issues
argument-hint: [max-tasks] [--dry-run] [--pillar quality|coverage|docs] [--task-id <id>]
---
Run Lark's FixerAgent -> VerifierAgent (5-stage gate + Cross-Model Adversarial Critic) -> PublisherAgent loop on the active shift. If any scouted tasks are still unassessed, Lark will automatically run `/assess` first.

User arguments (may be empty):
`{ARGUMENTS}`

Instructions:
1. Do NOT edit target repository files directly in this outer Tirion session — all fixes MUST run inside Lark's isolated git worktrees and automated verification gates.
2. Execute Lark's real Fixer pipeline from the Lark repository root using the shell tool **outside the read-only OS shell sandbox** (request unsandboxed execution, because Lark spawns nested headless `tirion` workers that require write access to `~/.tirion/workspaces`):
   `npx tsx src/cli.ts agent fix {ARGUMENTS}`
   (If `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts agent fix`)
3. Wait for the command to finish (do not cancel prematurely; each task runs headless Tirion, full tests, and the cross-model critic).
4. Summarize the outcome clearly:
   - Whether `/assess` auto-triggered first
   - Tasks fixed this run, Ready PRs (Green), Draft PRs (Yellow), Red escalations (untouched), Skipped/Failed, and Remaining pending
   - Exact paths to updated `assessment.md` and `morning-report.html`
   - Next step hint: `/standup` to synthesize the final Morning Standup Executive Brief & Dashboard
