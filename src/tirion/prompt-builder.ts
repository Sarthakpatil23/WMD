import type { DriftPillar, RiskTier } from "../config/policy.js";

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
  readonly verifiedMemoryLessons?: ReadonlyArray<string>;
  readonly attemptNumber: number;
  readonly priorFailureDiagnostics?: ReadonlyArray<string>;
}

function buildPillarInstructions(input: TirionPromptInput): string {
  if (input.pillar === "quality") {
    return [
      "Fix the flagged SonarQube quality issue cleanly without changing unrelated behavior.",
      input.sonarRule
        ? `Target SonarQube rule: \`${input.sonarRule}\` (severity: ${input.sonarSeverity ?? "UNKNOWN"}).`
        : "Resolve the targeted static analysis issue cleanly.",
      "You have the `sonarqube` MCP server available if you need rule details or issue context.",
    ].join("\n");
  }

  if (input.pillar === "coverage") {
    return [
      "Write real, meaningful unit tests targeting uncovered execution paths and edge cases in the target file.",
      "Every test MUST import and exercise the real target module with concrete behavioral assertions.",
      "Do NOT write vacuous/tautological assertions (e.g., `expect(true).toBe(true)`, `expect(fn).toBeDefined()` alone) or skipped tests.",
    ].join("\n");
  }

  return [
    "Reconcile the exact code-to-docs drift mismatch flagged in the evidence below.",
    "Update ONLY the inaccurate documentation entries so they match the verified source code ground truth.",
    "Do NOT invent claims, do NOT break relative Markdown links, and do NOT modify source code files.",
  ].join("\n");
}

export function buildTirionPrompt(input: TirionPromptInput): string {
  const sections: string[] = [];

  // 1. Task Objective & Exact Evidence
  sections.push(
    `# DriftZero Headless Task: ${input.taskId}`,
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

  // 2. Hard Scope Boundaries
  sections.push(
    "",
    "## 2. Hard Scope Boundaries (Enforced by Automated Verifier)",
    `- **ALLOWED FILES / GLOBS:** ${input.allowedPaths.join(", ")}`,
    `- **MAX DIFF SIZE:** ${input.maxDiffLines} total changed lines (insertions + deletions)`,
    "- **FORBIDDEN ACTIONS:**",
    "  - Do NOT add `NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`, or `v8/istanbul ignore`.",
    "  - Do NOT add `.skip`, `.only`, `.todo`, `xit`, `xdescribe`, `fit`, or `fdescribe`.",
    "  - Do NOT edit `package.json`, `package-lock.json`, `tsconfig.json`, `sonar-project.properties`, `.github/workflows/*`, or `.env*`.",
    "  - Do NOT run `git commit` or `git push` — leave clean verified edits in the worktree for DriftZero's Verifier and Publisher.",
  );

  // 3. Verified Institutional Memory
  if (input.verifiedMemoryLessons && input.verifiedMemoryLessons.length > 0) {
    sections.push("", "## 3. Verified Repository Conventions & Lessons");
    for (const lesson of input.verifiedMemoryLessons.slice(0, 5)) {
      sections.push(`- ${lesson}`);
    }
  }

  // 4. Attempt 2 Structured Failure Feedback
  if (input.attemptNumber > 1 && input.priorFailureDiagnostics && input.priorFailureDiagnostics.length > 0) {
    sections.push(
      "",
      `## 4. Attempt ${input.attemptNumber} — Mandatory Fixes for Previous Verification Failure`,
      "Your previous attempt failed DriftZero's automated verification gate for the exact reasons below. Fix every item:",
    );
    for (const diag of input.priorFailureDiagnostics.slice(0, 10)) {
      sections.push(`- ${diag}`);
    }
  }

  // 5. Required Final Action
  sections.push(
    "",
    "## 5. Required Verification & Final Output",
    `1. Before finishing, run \`${input.testCommand}\` in this worktree and confirm all tests pass.`,
    "2. Keep your changes minimal, clean, and strictly within the allowed files.",
    "3. End with a concise 3-line summary stating: (a) what changed, (b) how tests were verified, (c) any caveats for reviewers.",
  );

  return `${sections.join("\n")}\n`;
}
