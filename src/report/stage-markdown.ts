import fs from "node:fs";
import path from "node:path";
import type { EscalationAdvisory } from "../agents/risk-assessor.js";
import { writeFileAtomically } from "../agents/reporter.js";
import type { DriftPillar } from "../config/policy.js";
import type { ShiftRow, TaskRow } from "../state/repository.js";

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function escapeInlineMd(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function formatStatusBadge(task: TaskRow): string {
  if (task.status === "COMPLETED") {
    const pr = task.pr_number ? ` PR #${task.pr_number}` : "";
    const kind = task.pr_is_draft ? "DRAFT" : "READY";
    return `**[COMPLETED ${kind}${pr}]**`;
  }
  if (task.status === "ESCALATED_RED") {
    return "**[ESCALATED RED — UNTOUCHED]**";
  }
  if (task.status === "SKIPPED_FAILED") {
    return "**[SKIPPED / FAILED]**";
  }
  if (task.status === "PENDING") {
    return "**[PENDING]**";
  }
  return `**[${task.status}]**`;
}

function buildEvidenceSummary(task: TaskRow): string {
  const ev = safeParseJson<Record<string, unknown>>(task.evidence_json, {});
  if (task.pillar === "quality") {
    const parts: string[] = [];
    if (task.sonar_rule) parts.push(`rule \`${task.sonar_rule}\``);
    if (task.sonar_severity) parts.push(`severity \`${task.sonar_severity}\``);
    if (typeof ev.line === "number") parts.push(`line ${ev.line}`);
    if (typeof ev.ruleName === "string" && ev.ruleName.length > 0) parts.push(ev.ruleName);
    return parts.join(" · ") || "SonarQube static analysis issue";
  }
  if (task.pillar === "coverage") {
    const cov = typeof ev.lineCoveragePct === "number" ? `${ev.lineCoveragePct}% cov` : "low coverage";
    const uncovered =
      typeof ev.uncoveredLineCount === "number" ? `${ev.uncoveredLineCount} uncovered lines` : "uncovered paths";
    return `${cov} · ${uncovered}`;
  }
  const kind = typeof ev.kind === "string" ? ev.kind : "doc-drift";
  const symbol = typeof ev.symbol === "string" ? `\`${ev.symbol}\`` : "";
  const docLine = typeof ev.docLine === "number" ? `line ${ev.docLine}` : "";
  return [kind, symbol, docLine].filter(Boolean).join(" · ") || "Code-to-docs mismatch";
}

export interface ScoutMarkdownInput {
  readonly shift: ShiftRow;
  readonly tasks: ReadonlyArray<TaskRow>;
  readonly runsRootDir: string;
  readonly falsePositivesDropped?: number;
  readonly warnings?: ReadonlyArray<string>;
}

export function writeScoutIssuesMarkdown(input: ScoutMarkdownInput): string {
  const filePath = path.join(input.runsRootDir, input.shift.shift_id, "scout-issues.md");
  const byPillar: Record<DriftPillar, TaskRow[]> = {
    quality: [],
    coverage: [],
    docs: [],
  };

  for (const task of input.tasks) {
    byPillar[task.pillar].push(task);
  }

  const lines: string[] = [
    `# Lark Scout Report — \`${input.shift.shift_id}\``,
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Target Repo:** \`${input.shift.repo_path}\``,
    `- **Remote:** ${input.shift.repo_remote_url} (branch \`${input.shift.default_branch}\`)`,
    `- **SonarQube Project:** \`${input.shift.sonar_org}/${input.shift.sonar_project_key}\``,
    `- **Total Scouted Issues:** ${input.tasks.length} (Quality: ${byPillar.quality.length}, Coverage: ${byPillar.coverage.length}, Docs: ${byPillar.docs.length})`,
    `- **False Positives Filtered by ScoutCritic:** ${input.falsePositivesDropped ?? 0}`,
  ];

  if (input.warnings && input.warnings.length > 0) {
    lines.push("", "## Environment & Pre-Flight Notes");
    for (const warning of input.warnings) {
      lines.push(`- **Note:** ${warning}`);
    }
  }

  lines.push(
    "",
    "> **Tip:** Uncheck any box (`[x]` -> `[ ]`) if you want `/fix` to skip that issue. Run `/assess` next to score blast-radius & categorize issues into Green / Yellow / Red, or run `/fix` directly (it will auto-run `/assess` first).",
    "",
    "## Summary by Pillar",
    "| Pillar | Discovered | Pending | Assessed |",
    "| :--- | :---: | :---: | :---: |",
    `| Quality (SonarQube Bugs / Smells / Hotspots) | ${byPillar.quality.length} | ${byPillar.quality.filter((t) => t.status === "PENDING").length} | ${byPillar.quality.filter((t) => t.risk_tier !== null).length} |`,
    `| Coverage (Uncovered Files) | ${byPillar.coverage.length} | ${byPillar.coverage.filter((t) => t.status === "PENDING").length} | ${byPillar.coverage.filter((t) => t.risk_tier !== null).length} |`,
    `| Docs (Code-to-Docs Drift) | ${byPillar.docs.length} | ${byPillar.docs.filter((t) => t.status === "PENDING").length} | ${byPillar.docs.filter((t) => t.risk_tier !== null).length} |`,
  );

  const pillarTitles: ReadonlyArray<{ pillar: DriftPillar; heading: string }> = [
    { pillar: "quality", heading: "## Pillar 1: Quality & Static Analysis" },
    { pillar: "coverage", heading: "## Pillar 2: Test Coverage Gaps" },
    { pillar: "docs", heading: "## Pillar 3: Code-to-Docs Drift" },
  ];

  for (const { pillar, heading } of pillarTitles) {
    const items = byPillar[pillar];
    lines.push("", heading);
    if (items.length === 0) {
      lines.push("_No issues discovered in this pillar._");
      continue;
    }

    for (const task of items) {
      const files = safeParseJson<string[]>(task.target_files_json, []);
      const tierTag = task.risk_tier ? ` · \`${task.risk_tier}\`` : "";
      lines.push(
        `- [x] \`${task.task_id}\` ${formatStatusBadge(task)} **${escapeInlineMd(task.title)}** (priority ${task.priority_score}${tierTag})`,
      );
      lines.push(`  - **Files:** ${files.map((f) => `\`${f}\``).join(", ") || "N/A"}`);
      lines.push(`  - **Evidence:** ${buildEvidenceSummary(task)}`);
    }
  }

  lines.push(
    "",
    "## Next Commands (in Tirion)",
    "- `/assess` — Score blast radius & sort every issue into Green / Yellow / Red",
    "- `/fix` — Auto-assess (if needed), then fix, verify (5-stage gate + Adversarial Critic), and open PRs",
    "- `/fix --dry-run` — Fix & verify locally without pushing branches or opening GitHub PRs",
    "- `/standup` — Generate the Morning Standup HTML Dashboard & summary",
  );

  writeFileAtomically(filePath, `${lines.join("\n")}\n`);
  return filePath;
}

export interface AssessmentMarkdownInput {
  readonly shift: ShiftRow;
  readonly tasks: ReadonlyArray<TaskRow>;
  readonly runsRootDir: string;
  readonly excludedTaskIds?: ReadonlySet<string>;
}

export function writeAssessmentMarkdown(input: AssessmentMarkdownInput): string {
  const filePath = path.join(input.runsRootDir, input.shift.shift_id, "assessment.md");
  const excluded = input.excludedTaskIds ?? new Set<string>();

  const green = input.tasks
    .filter((t) => t.risk_tier === "TIER_1_GREEN")
    .sort((a, b) => b.priority_score - a.priority_score);
  const yellow = input.tasks
    .filter((t) => t.risk_tier === "TIER_2_YELLOW")
    .sort((a, b) => b.priority_score - a.priority_score);
  const red = input.tasks
    .filter((t) => t.risk_tier === "TIER_3_RED")
    .sort((a, b) => (b.risk_score ?? 100) - (a.risk_score ?? 100));
  const unassessed = input.tasks.filter((t) => t.risk_tier === null);

  const lines: string[] = [
    `# Lark Risk Assessment & Execution Queue — \`${input.shift.shift_id}\``,
    "",
    `- **Updated:** ${new Date().toISOString()}`,
    `- **Target Repo:** \`${input.shift.repo_path}\``,
    `- **Total Tasks:** ${input.tasks.length}`,
    `- **Execution Order:** Tier 1 Green (Ready PR) -> Tier 2 Yellow (Draft PR). Tier 3 Red is **NEVER modified**.`,
    "",
    "## Distribution by Risk Tier",
    "| Risk Tier | Count | Pending | Completed | Skipped/Failed | Action Policy |",
    "| :--- | :---: | :---: | :---: | :---: | :--- |",
    `| Tier 1 — Green | ${green.length} | ${green.filter((t) => t.status === "PENDING").length} | ${green.filter((t) => t.status === "COMPLETED").length} | ${green.filter((t) => t.status === "SKIPPED_FAILED").length} | Auto-fix -> 5-stage verify -> Ready PR |`,
    `| Tier 2 — Yellow | ${yellow.length} | ${yellow.filter((t) => t.status === "PENDING").length} | ${yellow.filter((t) => t.status === "COMPLETED").length} | ${yellow.filter((t) => t.status === "SKIPPED_FAILED").length} | Auto-fix -> 5-stage verify -> Draft PR |`,
    `| Tier 3 — Red | ${red.length} | 0 | 0 | 0 | **Untouched** -> Security Architect Escalation |`,
    `| Unassessed | ${unassessed.length} | ${unassessed.filter((t) => t.status === "PENDING").length} | 0 | 0 | Run \`/assess\` (auto-runs before \`/fix\`) |`,
    "",
    "> **Tip:** Uncheck any Green/Yellow item (`[x]` -> `[ ]`) if you want `/fix` to skip it.",
  ];

  const renderActionableSection = (heading: string, items: ReadonlyArray<TaskRow>): void => {
    lines.push("", heading);
    if (items.length === 0) {
      lines.push("_None in this tier._");
      return;
    }

    for (const task of items) {
      const files = safeParseJson<string[]>(task.target_files_json, []);
      const allowed = safeParseJson<string[]>(task.allowed_paths_json, files);
      const factors = safeParseJson<Array<{ code?: string; weight?: number; reason?: string }>>(
        task.risk_factors_json,
        [],
      );
      const checked = excluded.has(task.task_id) ? " " : "x";
      const prNote = task.pr_url ? ` — [PR #${task.pr_number ?? ""}](${task.pr_url})` : "";
      lines.push(
        `- [${checked}] \`${task.task_id}\` ${formatStatusBadge(task)} (${task.pillar}, risk ${task.risk_score ?? "?"}/100, priority ${task.priority_score}) — **${escapeInlineMd(task.title)}**${prNote}`,
      );
      lines.push(
        `  - **Files:** ${files.map((f) => `\`${f}\``).join(", ") || "N/A"} | **Max Diff:** ${task.max_diff_lines ?? 150} lines | **Allowed:** ${allowed.map((p) => `\`${p}\``).join(", ")}`,
      );
      if (factors.length > 0) {
        lines.push(
          `  - **Risk Factors:** ${factors.map((f) => `${f.code ?? "FACTOR"} (+${f.weight ?? 0}): ${f.reason ?? ""}`).join("; ")}`,
        );
      }
      if (task.last_error) {
        lines.push(`  - **Last Note / Error:** ${escapeInlineMd(task.last_error.slice(0, 260))}`);
      }
    }
  };

  renderActionableSection("## Tier 1 — Green (Safe Auto-Fix -> Ready to Merge PR)", green);
  renderActionableSection("## Tier 2 — Yellow (Medium Blast-Radius -> Draft PR)", yellow);

  lines.push("", "## Tier 3 — Red (Intentionally Untouched — Human Escalations)");
  if (red.length === 0) {
    lines.push("_No Tier 3 Red escalations._");
  } else {
    for (const task of red) {
      const files = safeParseJson<string[]>(task.target_files_json, []);
      const advisory = safeParseJson<Partial<EscalationAdvisory> | null>(task.escalation_json, null);
      lines.push(
        `### \`${task.task_id}\` — ${escapeInlineMd(task.title)} (risk ${task.risk_score ?? 100}/100)`,
      );
      lines.push(`- **Files:** ${files.map((f) => `\`${f}\``).join(", ") || "N/A"}`);
      if (advisory?.cweOrCategory) {
        lines.push(`- **Category / CWE:** \`${advisory.cweOrCategory}\``);
      }
      lines.push(`- **Root Cause:** ${advisory?.rootCause ?? "Hard redline / high blast radius"}`);
      if (advisory?.blastRadius) {
        lines.push(`- **Blast Radius:** ${advisory.blastRadius}`);
      }
      if (Array.isArray(advisory?.recommendedFixStrategy) && advisory.recommendedFixStrategy.length > 0) {
        lines.push("- **Recommended Fix Strategy:**");
        for (const step of advisory.recommendedFixStrategy) {
          lines.push(`  1. ${step}`);
        }
      }
      if (advisory?.suggestedPatchHint) {
        lines.push("- **Suggested Safe Pattern:**");
        lines.push("```ts", advisory.suggestedPatchHint, "```");
      }
      if (Array.isArray(advisory?.manualVerificationSteps) && advisory.manualVerificationSteps.length > 0) {
        lines.push("- **Manual Verification:**");
        for (const check of advisory.manualVerificationSteps) {
          lines.push(`  - ${check}`);
        }
      }
    }
  }

  if (unassessed.length > 0) {
    lines.push("", "## Unassessed Tasks (Pending `/assess`)");
    for (const task of unassessed) {
      lines.push(`- [x] \`${task.task_id}\` (${task.pillar}) — ${escapeInlineMd(task.title)}`);
    }
  }

  lines.push(
    "",
    "## Next Commands (in Tirion)",
    "- `/fix` — Process pending Green -> Yellow tasks one by one (Verify + Adversarial Critic + PR)",
    "- `/fix --dry-run` — Process & verify locally without opening GitHub PRs",
    "- `/standup` — Render the Morning Standup Dashboard (`morning-report.html`)",
  );

  writeFileAtomically(filePath, `${lines.join("\n")}\n`);
  return filePath;
}

/**
 * Parses unchecked task checkboxes (`- [ ] \`dz-...\``) from `assessment.md` (preferred)
 * or `scout-issues.md` so users can opt out of specific issues directly in Markdown before `/fix`.
 */
export function parseExcludedTaskIdsFromMarkdown(
  runsRootDir: string,
  shiftId: string,
): ReadonlySet<string> {
  const shiftDir = path.join(runsRootDir, shiftId);
  const candidates = [
    path.join(shiftDir, "assessment.md"),
    path.join(shiftDir, "scout-issues.md"),
  ];

  const excluded = new Set<string>();
  const uncheckedPattern = /^\s*-\s*\[\s\]\s*`([a-z0-9-]+)`/i;
  const checkedPattern = /^\s*-\s*\[[xX]\]\s*`([a-z0-9-]+)`/i;

  // Read scout-issues.md first, then let assessment.md override if both exist
  for (const filePath of [...candidates].reverse()) {
    if (!fs.existsSync(filePath)) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const unchecked = uncheckedPattern.exec(line);
      if (unchecked?.[1]) {
        excluded.add(unchecked[1]);
        continue;
      }
      const checked = checkedPattern.exec(line);
      if (checked?.[1]) {
        excluded.delete(checked[1]);
      }
    }
  }

  return excluded;
}
