# Lark Risk Assessment & Execution Queue — `8e7e1836-7087-46f3-8d33-65d2c29ca26f`

- **Updated:** 2026-12-22T14:56:36.274Z
- **Target Repo:** `/home/sarthak/WMD/.driftzero/repos/Sarthakpatil23__Odoo-Hackathon`
- **Total Tasks:** 53
- **Execution Order:** Tier 1 Green (Ready PR) -> Tier 2 Yellow (Draft PR). Tier 3 Red is **NEVER modified**.

## Distribution by Risk Tier
| Risk Tier | Count | Pending | Completed | Skipped/Failed | Action Policy |
| :--- | :---: | :---: | :---: | :---: | :--- |
| Tier 1 — Green | 42 | 0 | 29 | 13 | Auto-fix -> 5-stage verify -> Ready PR |
| Tier 2 — Yellow | 6 | 0 | 6 | 0 | Auto-fix -> 5-stage verify -> Draft PR |
| Tier 3 — Red | 5 | 0 | 0 | 0 | **Untouched** -> Security Architect Escalation |
| Unassessed | 0 | 0 | 0 | 0 | Run `/assess` (auto-runs before `/fix`) |

> **Tip:** Uncheck any Green/Yellow item (`[x]` -> `[ ]`) if you want `/fix` to skip it.

## Tier 1 — Green (Safe Auto-Fix -> Ready to Merge PR)
- [x] `dz-q-8e7e18-63cf9d2a` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 1086) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Reports.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Reports.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** [CRITIC 4/10] Changing 'div' to 'button' shifts the display property from block to inline-block. Without 'w-full', the 'hover:bg-white/5' background will no longer span the full width of the Popover, breaking the UI layout. \| [CRITIC 4/10] Nesting interactive
- [x] `dz-q-8e7e18-d6e80661` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 1086) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** [CRITIC 4/10] The backdrop container (line 975) also has an interactive `onClick` handler but remains a non-interactive `div` without a role or keyboard support, leaving an identical S6848 violation unaddressed. \| [CRITIC 4/10] The PR fails to implement keyboa
- [x] `dz-q-8e7e18-dd536e4e` **[COMPLETED READY PR #1]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #1](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/1)
  - **Files:** `client/src/pages/Reports.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Reports.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-a7038925` **[COMPLETED READY PR #2]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #2](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/2)
  - **Files:** `client/src/pages/Reports.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Reports.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-d69cacc1` **[COMPLETED READY PR #3]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #3](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/3)
  - **Files:** `client/src/pages/Allocations.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Allocations.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-4657835b` **[COMPLETED READY PR #4]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #4](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/4)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-2cf458ce` **[COMPLETED READY PR #5]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #5](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/5)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-d6408dc9` **[COMPLETED READY PR #6]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #6](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/6)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-37b6293e` **[COMPLETED READY PR #7]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #7](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/7)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-c582a78d` **[COMPLETED READY PR #8]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** — [PR #8](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/8)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-cb2f8480` **[COMPLETED READY PR #9]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #9](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/9)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-578f4d94` **[COMPLETED READY PR #10]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** — [PR #10](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/10)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-f88ff59a` **[COMPLETED READY PR #11]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #11](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/11)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-81f570e0` **[COMPLETED READY PR #12]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #12](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/12)
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-6f584f3b` **[COMPLETED READY PR #13]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** — [PR #13](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/13)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-0a79c2b1` **[COMPLETED READY PR #14]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Elements with the 'row' interactive role must be focusable.** — [PR #14](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/14)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-0737d7fb` **[COMPLETED READY PR #15]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Elements with the 'grid' interactive role must be focusable.** — [PR #15](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/15)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-3d09b1d9` **[COMPLETED READY PR #16]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #16](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/16)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-94f7e3aa` **[COMPLETED READY PR #17]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #17](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/17)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-81094cab` **[COMPLETED READY PR #18]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #18](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/18)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-a8201046` **[COMPLETED READY PR #19]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #19](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/19)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-eace4638` **[COMPLETED READY PR #20]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #20](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/20)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-bc94074c` **[COMPLETED READY PR #21]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #21](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/21)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-72e37878` **[COMPLETED READY PR #22]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #22](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/22)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-18e60a85` **[COMPLETED READY PR #23]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #23](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/23)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-8be9d662` **[COMPLETED READY PR #24]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #24](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/24)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-9ecb7a75` **[COMPLETED READY PR #25]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #25](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/25)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-9a339418` **[COMPLETED READY PR #26]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #26](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/26)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-bd959820` **[COMPLETED READY PR #27]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.** — [PR #27](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/27)
  - **Files:** `client/src/pages/Assets.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Assets.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-2c33a82c` **[COMPLETED READY PR #28]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #28](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/28)
  - **Files:** `client/src/components/shared/NotificationRow.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/components/shared/NotificationRow.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-1ac1456c` **[COMPLETED READY PR #29]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** — [PR #29](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/29)
  - **Files:** `client/src/components/Modal.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/components/Modal.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-87cb5caa` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/layouts/AppLayout.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/layouts/AppLayout.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (237518 / 180000 tokens)
- [x] `dz-q-8e7e18-fcb9951d` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Reports.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Reports.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (270060 / 180000 tokens)
- [x] `dz-q-8e7e18-8da4fc24` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.**
  - **Files:** `client/src/pages/Audits.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Audits.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (234355 / 180000 tokens)
- [x] `dz-q-8e7e18-c1a973b1` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.**
  - **Files:** `client/src/pages/Audits.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Audits.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (243895 / 180000 tokens)
- [x] `dz-q-8e7e18-41f675b4` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.**
  - **Files:** `client/src/pages/Audits.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Audits.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (259769 / 180000 tokens)
- [x] `dz-q-8e7e18-d2bf4904` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.**
  - **Files:** `client/src/pages/Audits.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Audits.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (302367 / 180000 tokens)
- [x] `dz-q-8e7e18-5d583f4e` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Maintenance.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Maintenance.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** [CRITIC 3/10] Removal of `e.stopPropagation()` on the wrapper div allows click events from the StatusDot and the surrounding container area to bubble up to the parent TicketCard, breaking event isolation. \| [CRITIC 3/10] The fix ignores the rule's recommended
- [x] `dz-q-8e7e18-2209717c` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (463132 / 180000 tokens)
- [x] `dz-q-8e7e18-5044575e` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (220812 / 180000 tokens)
- [x] `dz-q-8e7e18-5e4f7b47` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo**
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (454544 / 180000 tokens)
- [x] `dz-q-8e7e18-8207a14d` **[SKIPPED / FAILED]** (quality, risk 30/100, priority 86) — **CODE_SMELL: A form label must be associated with a control.**
  - **Files:** `client/src/components/ui/label.jsx` | **Max Diff:** 150 lines | **Allowed:** `client/src/components/ui/label.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
  - **Last Note / Error:** Per-task token ceiling reached (232187 / 180000 tokens)

## Tier 2 — Yellow (Medium Blast-Radius -> Draft PR)
- [x] `dz-q-8e7e18-f563685c` **[COMPLETED DRAFT PR #30]** (quality, risk 50/100, priority 92) — **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** — [PR #30](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/30)
  - **Files:** `client/src/pages/Notifications.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Notifications.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-32024215` **[COMPLETED DRAFT PR #31]** (quality, risk 50/100, priority 92) — **BUG: This conditional operation returns the same value whether the condition is "true" or "false".** — [PR #31](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/31)
  - **Files:** `client/src/pages/Audits.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Audits.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-5f4235f9` **[COMPLETED DRAFT PR #32]** (quality, risk 50/100, priority 92) — **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** — [PR #32](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/32)
  - **Files:** `client/src/pages/Dashboard.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Dashboard.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-0e62d13d` **[COMPLETED DRAFT PR #33]** (quality, risk 50/100, priority 92) — **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** — [PR #33](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/33)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-ebd7ea3f` **[COMPLETED DRAFT PR #34]** (quality, risk 50/100, priority 92) — **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** — [PR #34](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/34)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 
- [x] `dz-q-8e7e18-42a67db4` **[COMPLETED DRAFT PR #35]** (quality, risk 50/100, priority 92) — **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** — [PR #35](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/35)
  - **Files:** `client/src/pages/Bookings.jsx` | **Max Diff:** 250 lines | **Allowed:** `client/src/pages/Bookings.jsx`
  - **Risk Factors:** FACTOR (+0): ; FACTOR (+0): ; FACTOR (+0): 

## Tier 3 — Red (Intentionally Untouched — Human Escalations)
### `dz-q-8e7e18-198594cb` — VULNERABILITY: Make sure that enabling CORS is safe here. (risk 100/100)
- **Files:** `server/index.js`
- **Category / CWE:** `CWE-346: Origin Validation Error (Sonar Rule javascript:S5122)`
- **Root Cause:** Line 12 initializes `app.use(cors())` without an explicit whitelist of allowed origins, defaulting to `Access-Control-Allow-Origin: *`.
- **Blast Radius:** High. Any malicious website visited by an authenticated user can execute cross-origin requests and read sensitive corporate assets, departments, and employee data.
- **Recommended Fix Strategy:**
  1. Define a secure whitelist array of trusted frontend domains using environment variables.
  1. Configure the `cors` middleware with an `origin` validation function that checks incoming requests against the whitelist.
  1. Explicitly set permitted HTTP methods and headers if required by the application.
- **Suggested Safe Pattern:**
```ts
const allowedOrigins = process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : ['http://localhost:3000'];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true
}));
```
- **Manual Verification:**
  - Send a test request with an unauthorized Origin header (e.g., `Origin: https://evil.com`) and verify that the response omits the Access-Control-Allow-Origin header.
  - Send a request with an authorized origin in the allow-list and verify proper CORS response headers are returned.
### `dz-q-8e7e18-1e0f4cc1` — VULNERABILITY: Browser Storage Poisoning via unsanitized user input (risk 100/100)
- **Files:** `client/src/context/AuthContext.jsx`
- **Category / CWE:** `CWE-20: Improper Input Validation / CWE-501: Trust Boundary Violation`
- **Root Cause:** The application blindly persists arbitrary objects and tokens passed to login() and session restoration logic into localStorage without verifying their structural integrity or expected schema.
- **Blast Radius:** Compromised or maliciously crafted objects stored in localStorage could lead to UI state corruption, unexpected privilege escalation behaviors within the client, or XSS vectors if untrusted fields are rendered directly.
- **Recommended Fix Strategy:**
  1. Define a strict validation schema (e.g., checking required keys and data types for user objects) before writing to localStorage.
  1. Sanitize or validate token formats (e.g., verifying basic JWT structure) prior to assignment.
  1. Wrap localStorage write operations in safe utility functions that reject malformed inputs.
- **Suggested Safe Pattern:**
```ts
function isValidUser(user) {
  return user && typeof user.id === 'string' && typeof user.role === 'string';
}
// In login():
if (!isValidUser(newUser)) { throw new Error('Invalid user payload'); }
localStorage.setItem('user', JSON.stringify(newUser));
```
- **Manual Verification:**
  - Inspect browser Application > Local Storage during login to verify stored user objects match the expected schema.
  - Attempt to pass malformed or unexpected properties during login and confirm they are rejected or sanitized.
### `dz-q-8e7e18-290d24f7` — VULNERABILITY: Browser Storage Poisoning via unsanitized user input (risk 100/100)
- **Files:** `client/src/context/AuthContext.jsx`
- **Category / CWE:** `CWE-20: Improper Input Validation / CWE-79`
- **Root Cause:** Directly persisting untrusted user object data into localStorage without structural or type validation, allowing potential client-side state manipulation.
- **Blast Radius:** Compromised client-side session state, potential privilege escalation or UI spoofing if malicious user object properties are persisted and trusted across reloads.
- **Recommended Fix Strategy:**
  1. Define a strict validation schema or allowlist for properties permitted within the user object before storing.
  1. Sanitize or validate incoming user object structure inside the login and session restoration flow.
  1. Avoid storing sensitive authorization roles or raw user objects directly when they can be securely fetched from verified backend endpoints.
- **Suggested Safe Pattern:**
```ts
const ALLOWED_USER_KEYS = ['id', 'username', 'email', 'role'];
function sanitizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  const sanitized = {};
  for (const key of ALLOWED_USER_KEYS) {
    if (user[key] !== undefined) sanitized[key] = user[key];
  }
  return sanitized;
}
```
- **Manual Verification:**
  - Inspect localStorage after authentication to verify only expected schema properties are persisted.
  - Attempt injecting extraneous properties into the user object during login and confirm they are stripped before storage.
### `dz-q-8e7e18-91f9a1b8` — VULNERABILITY: This framework implicitly discloses version information by default. Make sure it is safe here. (risk 100/100)
- **Files:** `server/index.js`
- **Category / CWE:** `CWE-200: Exposure of Sensitive Information to an Unauthorized Actor`
- **Root Cause:** The Express application instance was initialized in server/index.js without explicitly disabling the default 'X-Powered-By' header.
- **Blast Radius:** Low severity information disclosure affecting all HTTP responses returned by the Express server.
- **Recommended Fix Strategy:**
  1. Import or configure security headers middleware such as helmet or explicitly disable the header in Express.
  1. Add app.disable('x-powered-by') immediately following the Express application initialization in server/index.js.
  1. Verify that subsequent HTTP responses no longer include the X-Powered-By header.
- **Suggested Safe Pattern:**
```ts
const app = express();
app.disable('x-powered-by');
```
- **Manual Verification:**
  - Run curl -I http://localhost:5000/api/health and check that the 'x-powered-by' header is absent.
  - Ensure automated vulnerability scanners no longer flag rule javascript:S5689 on server/index.js.
### `dz-q-8e7e18-75562e68` — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e (risk 80/100)
- **Files:** `client/src/context/AuthContext.jsx`
- **Category / CWE:** `CWE-703: Improper Check or Handling of Exceptional Conditions`
- **Root Cause:** An asynchronous IIFE/function (`restoreSession`) returning a Promise is invoked inside a `useEffect` callback without being awaited, caught, or explicitly ignored via `void`, leaving potential rejections unhandled by the runtime.
- **Blast Radius:** App-wide client authentication initialization; unhandled rejections during session restoration could lead to uncaught runtime exceptions or suppressed startup failures.
- **Recommended Fix Strategy:**
  1. Prefix the `restoreSession()` call inside `useEffect` with the `void` operator to explicitly signal intentional floating promise execution.
  1. Alternatively, chain `.catch()` onto `restoreSession()` or convert the async logic into an immediately invoked async function expression (IIFE) with internal error catching.
  1. Run linter/Sonar checks to verify rule compliance on `AuthContext.jsx`.
- **Suggested Safe Pattern:**
```ts
    // Prefix with void operator to explicitly mark the promise as ignored
    void restoreSession();
```
- **Manual Verification:**
  - Run `npm run lint` or the Sonar scanner locally to verify rule `javascript:S9383` is resolved.
  - Verify application startup and session restoration still behave correctly when localStorage contains valid or invalid tokens.

## Next Commands (in Tirion)
- `/fix` — Process pending Green -> Yellow tasks one by one (Verify + Adversarial Critic + PR)
- `/fix --dry-run` — Process & verify locally without opening GitHub PRs
- `/standup` — Render the Morning Standup Dashboard (`morning-report.html`)
