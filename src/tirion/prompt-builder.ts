import type { DriftPillar, RiskTier } from "../config/policy.js";
import type { SurgicalContextPack } from "./context-packer.js";

export interface TirionPromptInput {
  readonly taskId: string;
  readonly pillar: DriftPillar;
  readonly riskTier: RiskTier;
  readonly title: string;
  readonly targetFiles: ReadonlyArray<string>;
  readonly allowedPaths: ReadonlyArray<string>;
  readonly maxDiffLines: number;
  readonly sonarRule?: string | null;
  readonly sonarSeverity?: string | null;
  readonly evidence: Record<string, unknown>;
  readonly testCommand: string;
  readonly contextPack?: SurgicalContextPack | null;
  readonly verifiedMemoryLessons?: ReadonlyArray<string>;
  readonly attemptNumber: number;
  readonly priorFailureDiagnostics?: ReadonlyArray<string>;
  readonly priorAttemptDiffExcerpt?: string | null;
}

function buildPillarInstructions(input: TirionPromptInput): string {
  if (input.pillar === "quality") {
    return [
      "Fix the flagged SonarQube quality issue cleanly without changing unrelated behavior.",
      input.sonarRule
        ? `Target SonarQube rule: \`${input.sonarRule}\` (severity: ${input.sonarSeverity ?? "UNKNOWN"}).`
        : "Resolve the targeted static analysis issue cleanly.",
      "You have the `sonarqube` MCP server available if you need additional rule context.",
    ].join("\n");
  }

  if (input.pillar === "coverage") {
    return [
      "Write real, meaningful unit tests targeting uncovered execution paths and edge cases in the target file.",
      "Every test MUST import and exercise the real target module with concrete behavioral assertions.",
      "Match the repository's existing test framework, imports, and style shown in the Pre-Loaded Context Pack.",
      "Do NOT write vacuous/tautological assertions (e.g., `expect(true).toBe(true)`, `expect(fn).toBeDefined()` alone) or skipped tests.",
    ].join("\n");
  }

  return [
    "Reconcile the exact code-to-docs drift mismatch flagged in the evidence below.",
    "Update ONLY the inaccurate documentation entries so they match the verified source code ground truth.",
    "Do NOT invent claims, do NOT remove valid tutorial examples, do NOT break relative Markdown links, and do NOT modify source code files.",
  ].join("\n");
}

function buildContextPackSection(pack: SurgicalContextPack): string[] {
  const lines: string[] = [
    "",
    "## 2. Pre-Loaded Surgical Context Pack (Do NOT Waste Turns Re-Searching These Files)",
  ];

  if (pack.sonarRuleGuidance) {
    lines.push("", "### SonarQube Rule Guidance", pack.sonarRuleGuidance);
  }

  if (pack.uncoveredLineSummary) {
    lines.push("", "### Coverage Target", pack.uncoveredLineSummary);
  }

  if (pack.docGroundTruthBlock) {
    lines.push("", pack.docGroundTruthBlock);
  } else if (pack.targetCodeSlice) {
    lines.push(
      "",
      `### Target File Slice (\`${pack.targetCodeFile ?? "target"}\`)`,
      "```",
      pack.targetCodeSlice,
      "```",
    );
  }

  if (pack.testConventionSample) {
    lines.push(
      "",
      `### Existing Test Style Sample (\`${pack.testConventionFile ?? "test"}\`)`,
      "```ts",
      pack.testConventionSample,
      "```",
    );
  }

  return lines;
}

export function buildTirionPrompt(input: TirionPromptInput): string {
  const sections: string[] = [];

  // 1. Task Objective & Exact Evidence
  sections.push(
    `# Lark Headless Task: ${input.taskId}`,
    "",
    "## 1. Objective & Evidence",
    `- **Pillar:** ${input.pillar}`,
    `- **Risk Tier:** ${input.riskTier}`,
    `- **Title:** ${input.title}`,
    `- **Target Files:** ${input.targetFiles.join(", ")}`,
    "",
    buildPillarInstructions(input),
    "",
    "### Ground-Truth Evidence",
    "```json",
    JSON.stringify(input.evidence, null, 2),
    "```",
  );

  // 2. Pre-Loaded Surgical Context Pack
  if (input.contextPack) {
    sections.push(...buildContextPackSection(input.contextPack));
  }

  // 3. Hard Scope Boundaries
  sections.push(
    "",
    "## 3. Hard Scope Boundaries (Enforced by Automated Verifier + Adversarial Critic)",
    `- **ALLOWED FILES / GLOBS:** ${input.allowedPaths.join(", ")}`,
    `- **MAX DIFF SIZE:** ${input.maxDiffLines} total changed lines (insertions + deletions)`,
    "- **FORBIDDEN ACTIONS:**",
    "  - Do NOT add `NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, or `v8/istanbul ignore`.",
    "  - Do NOT add `.skip`, `.only`, `.todo`, `xit`, `xdescribe`, `fit`, or `fdescribe`.",
    "  - Do NOT edit `package.json`, `package-lock.json`, `tsconfig.json`, `sonar-project.properties`, `.github/workflows/*`, or `.env*`.",
    "  - Do NOT run `git commit` or `git push` — leave clean verified edits in the worktree.",
  );

  // 4. Verified Institutional Memory
  if (input.verifiedMemoryLessons && input.verifiedMemoryLessons.length > 0) {
    sections.push("", "## 4. Verified Repository Conventions & Lessons");
    for (const lesson of input.verifiedMemoryLessons.slice(0, 5)) {
      sections.push(`- ${lesson}`);
    }
  }

  // 5. Attempt 2 Structured Failure / Critic Feedback
  if (input.attemptNumber > 1 && input.priorFailureDiagnostics && input.priorFailureDiagnostics.length > 0) {
    sections.push(
      "",
      `## 5. Attempt ${input.attemptNumber} — Mandatory Fixes for Previous Verification / Critic Rejection`,
      "Your previous attempt failed Lark's automated verification or Staff-Engineer Adversarial Critic for these exact reasons. Fix every item:",
    );
    for (const diag of input.priorFailureDiagnostics.slice(0, 10)) {
      sections.push(`- ${diag}`);
    }
    if (input.priorAttemptDiffExcerpt && input.priorAttemptDiffExcerpt.trim().length > 0) {
      sections.push(
        "",
        "### Previous Attempt Diff Excerpt (Do NOT Repeat the Same Defect)",
        "```diff",
        input.priorAttemptDiffExcerpt.slice(0, 2_500),
        "```",
      );
    }
  }

  // 6. Fast Verification & Clean Output
  const fastCmd = input.contextPack?.fastTargetedTestCommand ?? input.testCommand;
  sections.push(
    "",
    "## 6. Fast Verification & Final Output",
    input.pillar === "docs"
      ? `1. ${fastCmd}`
      : `1. Run fast targeted verification: \`${fastCmd}\` (Lark's Verifier will run the full regression suite \`${input.testCommand}\` automatically right after you finish).`,
    "2. Keep your changes surgical, minimal, and idiomatic — a cross-model Adversarial Critic will review your exact unified diff.",
    "3. End with a concise 2-sentence engineering summary of the exact code change and verification result (do NOT discuss git commit rules).",
  );

  return `${sections.join("\n")}\n`;
}
