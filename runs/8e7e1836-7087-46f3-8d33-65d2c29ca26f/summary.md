# Lark Morning Standup Receipt — Shift `8e7e1836-7087-46f3-8d33-65d2c29ca26f`

- **Status:** `QUEUE_EXHAUSTED`
- **Duration:** 1405.2 minutes
- **Crash Recoveries (`SIGKILL`):** 3
- **Out-of-Pocket Spend:** $0.0000 (List-price equiv: $0.7543 / $5.00 cap)
- **Cost per Verified Fix (Equiv):** $0.0216
- **False Positives Filtered:** 1
- **Cross-Model Critic Avg Score:** 7.8/10 (16 vetoed)

> Lark completed 35 verified maintenance PR(s) (29 Ready, 6 Draft), safely escalated 5 high-risk finding(s) without touching code, and cleanly skipped 13 task(s) after bounded retries. Crash recoveries: 3. Out-of-pocket spend: $0.0000 (list-price equiv: $0.7543). Cross-model Critic avg: 7.8/10 (16 vetoed). Filtered 1 false-positive doc candidate(s).

## Morning Review Queue Summary
| Risk Queue | Count |
| :--- | :---: |
| Green — Ready to Merge PRs | 29 |
| Yellow — Draft PRs (Needs Eyes) | 6 |
| Red — Intentionally Untouched Escalations | 5 |
| Skipped / Blocked (Failed Gate) | 13 |

## Verified Pull Requests
- [DRAFT] `dz-q-8e7e18-f563685c` (quality) — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e [PR #30](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/30)
- [DRAFT] `dz-q-8e7e18-32024215` (quality) — BUG: This conditional operation returns the same value whether the condition is "true" or "false". [PR #31](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/31)
- [DRAFT] `dz-q-8e7e18-5f4235f9` (quality) — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e [PR #32](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/32)
- [DRAFT] `dz-q-8e7e18-0e62d13d` (quality) — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e [PR #33](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/33)
- [DRAFT] `dz-q-8e7e18-ebd7ea3f` (quality) — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e [PR #34](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/34)
- [DRAFT] `dz-q-8e7e18-42a67db4` (quality) — BUG: Promises must be awaited, end with a call to .catch, end with a call to .then with a rejection handler or be e [PR #35](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/35)
- [READY] `dz-q-8e7e18-dd536e4e` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #1](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/1)
- [READY] `dz-q-8e7e18-a7038925` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #2](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/2)
- [READY] `dz-q-8e7e18-d69cacc1` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #3](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/3)
- [READY] `dz-q-8e7e18-4657835b` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #4](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/4)
- [READY] `dz-q-8e7e18-2cf458ce` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #5](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/5)
- [READY] `dz-q-8e7e18-d6408dc9` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #6](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/6)
- [READY] `dz-q-8e7e18-37b6293e` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #7](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/7)
- [READY] `dz-q-8e7e18-c582a78d` (quality) — CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users. [PR #8](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/8)
- [READY] `dz-q-8e7e18-cb2f8480` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #9](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/9)
- [READY] `dz-q-8e7e18-578f4d94` (quality) — CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users. [PR #10](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/10)
- [READY] `dz-q-8e7e18-f88ff59a` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #11](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/11)
- [READY] `dz-q-8e7e18-81f570e0` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #12](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/12)
- [READY] `dz-q-8e7e18-6f584f3b` (quality) — CODE_SMELL: Remove this "autoFocus" attribute, as it can reduce usability and accessibility for users. [PR #13](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/13)
- [READY] `dz-q-8e7e18-0a79c2b1` (quality) — CODE_SMELL: Elements with the 'row' interactive role must be focusable. [PR #14](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/14)
- [READY] `dz-q-8e7e18-0737d7fb` (quality) — CODE_SMELL: Elements with the 'grid' interactive role must be focusable. [PR #15](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/15)
- [READY] `dz-q-8e7e18-3d09b1d9` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #16](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/16)
- [READY] `dz-q-8e7e18-94f7e3aa` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #17](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/17)
- [READY] `dz-q-8e7e18-81094cab` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #18](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/18)
- [READY] `dz-q-8e7e18-a8201046` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #19](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/19)
- [READY] `dz-q-8e7e18-eace4638` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #20](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/20)
- [READY] `dz-q-8e7e18-bc94074c` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #21](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/21)
- [READY] `dz-q-8e7e18-72e37878` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #22](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/22)
- [READY] `dz-q-8e7e18-18e60a85` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #23](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/23)
- [READY] `dz-q-8e7e18-8be9d662` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #24](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/24)
- [READY] `dz-q-8e7e18-9ecb7a75` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #25](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/25)
- [READY] `dz-q-8e7e18-9a339418` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #26](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/26)
- [READY] `dz-q-8e7e18-bd959820` (quality) — CODE_SMELL: A form label must be associated with a control. [PR #27](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/27)
- [READY] `dz-q-8e7e18-2c33a82c` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #28](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/28)
- [READY] `dz-q-8e7e18-1ac1456c` (quality) — CODE_SMELL: Avoid non-native interactive elements. If using native HTML is not possible, add an appropriate role and suppo [PR #29](https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/29)
