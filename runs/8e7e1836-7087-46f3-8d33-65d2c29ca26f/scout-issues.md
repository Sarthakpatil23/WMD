# DriftZero Scout Report — `8e7e1836-7087-46f3-8d33-65d2c29ca26f`

- **Generated:** 2026-12-21T15:31:19.738Z
- **Target Repo:** `/home/sarthak/WMD/.driftzero/repos/Sarthakpatil23__Odoo-Hackathon`
- **Remote:** https://github.com/Sarthakpatil23/Odoo-Hackathon.git (branch `main`)
- **SonarQube Project:** `sarthakpatil23/Sarthakpatil23_Odoo-Hackathon`
- **Total Scouted Issues:** 53 (Quality: 53, Coverage: 0, Docs: 0)
- **False Positives Filtered by ScoutCritic:** 1

> **Tip:** Uncheck any box (`[x]` -> `[ ]`) if you want `/fix` to skip that issue. Run `/assess` next to score blast-radius & categorize issues into Green / Yellow / Red, or run `/fix` directly (it will auto-run `/assess` first).

## Summary by Pillar
| Pillar | Discovered | Pending | Assessed |
| :--- | :---: | :---: | :---: |
| Quality (SonarQube Bugs / Smells / Hotspots) | 53 | 53 | 0 |
| Coverage (Uncovered Files) | 0 | 0 | 0 |
| Docs (Code-to-Docs Drift) | 0 | 0 | 0 |

## Pillar 1: Quality & Static Analysis
- [x] `dz-q-8e7e18-f563685c` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/pages/Notifications.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 223 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-32024215` **[PENDING]** **BUG: This conditional operation returns the same value whether the condition is "true" or "false".** (priority 92)
  - **Files:** `client/src/pages/Audits.jsx`
  - **Evidence:** rule `javascript:S3923` · severity `MAJOR` · line 808 · All branches in a conditional structure should not have exactly the same implementation
- [x] `dz-q-8e7e18-5f4235f9` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/pages/Dashboard.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 174 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-0e62d13d` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 1013 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-ebd7ea3f` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 660 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-42a67db4` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 324 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-75562e68` **[PENDING]** **BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e** (priority 92)
  - **Files:** `client/src/context/AuthContext.jsx`
  - **Evidence:** rule `javascript:S9383` · severity `MAJOR` · line 45 · Promises should not be left unhandled
- [x] `dz-q-8e7e18-198594cb` **[PENDING]** **VULNERABILITY: Make sure that enabling CORS is safe here.** (priority 92)
  - **Files:** `server/index.js`
  - **Evidence:** rule `javascript:S5122` · severity `MAJOR` · line 12 · Cross-Origin Resource Sharing (CORS) policy should be restricted to trusted origins
- [x] `dz-q-8e7e18-1e0f4cc1` **[PENDING]** **VULNERABILITY: Browser Storage Poisoning via unsanitized user input** (priority 92)
  - **Files:** `client/src/context/AuthContext.jsx`
  - **Evidence:** rule `jssecurity:S8475` · severity `MINOR` · line 53 · Browser storage should not be poisoned
- [x] `dz-q-8e7e18-290d24f7` **[PENDING]** **VULNERABILITY: Browser Storage Poisoning via unsanitized user input** (priority 92)
  - **Files:** `client/src/context/AuthContext.jsx`
  - **Evidence:** rule `jssecurity:S8475` · severity `MINOR` · line 54 · Browser storage should not be poisoned
- [x] `dz-q-8e7e18-91f9a1b8` **[PENDING]** **VULNERABILITY: This framework implicitly discloses version information by default. Make sure it is safe here.** (priority 92)
  - **Files:** `server/index.js`
  - **Evidence:** rule `javascript:S5689` · severity `MINOR` · line 8 · Web application technologies should not disclose version information
- [x] `dz-q-8e7e18-87cb5caa` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/layouts/AppLayout.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 195 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-63cf9d2a` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Reports.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 537 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-fcb9951d` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Reports.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 527 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-dd536e4e` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Reports.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 491 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-a7038925` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Reports.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 481 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-8da4fc24` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Audits.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 297 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-c1a973b1` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Audits.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 285 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-41f675b4` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Audits.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 276 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-d2bf4904` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Audits.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 264 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-d69cacc1` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Allocations.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 863 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-5d583f4e` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 597 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-4657835b` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 527 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-2cf458ce` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 496 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-d6408dc9` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 486 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-37b6293e` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 415 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-c582a78d` **[PENDING]** **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S9379` · severity `MAJOR` · line 377 · DOM elements should not use the "autofocus" attribute
- [x] `dz-q-8e7e18-cb2f8480` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 375 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-578f4d94` **[PENDING]** **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S9379` · severity `MAJOR` · line 336 · DOM elements should not use the "autofocus" attribute
- [x] `dz-q-8e7e18-f88ff59a` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 334 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-81f570e0` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Maintenance.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 288 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-6f584f3b` **[PENDING]** **CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users.** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S9379` · severity `MAJOR` · line 1014 · DOM elements should not use the "autofocus" attribute
- [x] `dz-q-8e7e18-d6e80661` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 977 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-2209717c` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 975 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-0a79c2b1` **[PENDING]** **CODE_SMELL: Elements with the 'row' interactive role must be focusable.** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6852` · severity `MAJOR` · line 838 · Elements with an interactive role should support focus
- [x] `dz-q-8e7e18-0737d7fb` **[PENDING]** **CODE_SMELL: Elements with the 'grid' interactive role must be focusable.** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6852` · severity `MAJOR` · line 813 · Elements with an interactive role should support focus
- [x] `dz-q-8e7e18-3d09b1d9` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 740 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-94f7e3aa` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 715 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-81094cab` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 201 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-a8201046` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 121 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-5044575e` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 119 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-5e4f7b47` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Bookings.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 686 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-eace4638` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 194 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-bc94074c` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 181 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-72e37878` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 169 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-18e60a85` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 550 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-8be9d662` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 244 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-9ecb7a75` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 233 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-9a339418` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 217 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-bd959820` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/pages/Assets.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 206 · Label elements should have a text label and an associated control
- [x] `dz-q-8e7e18-2c33a82c` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/components/shared/NotificationRow.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 74 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-1ac1456c` **[PENDING]** **CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo** (priority 86)
  - **Files:** `client/src/components/Modal.jsx`
  - **Evidence:** rule `javascript:S6848` · severity `MAJOR` · line 35 · Non-interactive DOM elements should not have an interactive handler
- [x] `dz-q-8e7e18-8207a14d` **[PENDING]** **CODE_SMELL: A form label must be associated with a control.** (priority 86)
  - **Files:** `client/src/components/ui/label.jsx`
  - **Evidence:** rule `javascript:S6853` · severity `MAJOR` · line 5 · Label elements should have a text label and an associated control

## Pillar 2: Test Coverage Gaps
_No issues discovered in this pillar._

## Pillar 3: Code-to-Docs Drift
_No issues discovered in this pillar._

## Next Commands (in Tirion)
- `/assess` — Score blast radius & sort every issue into Green / Yellow / Red
- `/fix` — Auto-assess (if needed), then fix, verify (5-stage gate + Adversarial Critic), and open PRs
- `/fix --dry-run` — Fix & verify locally without pushing branches or opening GitHub PRs
- `/standup` — Generate the Morning Standup HTML Dashboard & summary
