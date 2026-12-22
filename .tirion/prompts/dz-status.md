---
description: Show Lark active shift status, PR counts, Red escalations, and remaining pending queue
argument-hint: [--shift-id <uuid>]
---
Check the current Lark shift status and queue progress from SQLite.

User arguments (may be empty):
`{ARGUMENTS}`

Instructions:
1. Run `npx tsx src/cli.ts shift status {ARGUMENTS}` from the Lark repository root (if `{ARGUMENTS}` is empty, run `npx tsx src/cli.ts shift status`).
2. Output the exact status summary cleanly without making any edits.
