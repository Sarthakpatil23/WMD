import fs from "node:fs";
import path from "node:path";
import type { DriftPillar } from "../config/policy.js";

export interface SurgicalContextPack {
  readonly targetCodeSlice: string | null;
  readonly targetCodeFile: string | null;
  readonly sonarRuleGuidance: string | null;
  readonly testConventionSample: string | null;
  readonly testConventionFile: string | null;
  readonly uncoveredLineSummary: string | null;
  readonly docGroundTruthBlock: string | null;
  readonly fastTargetedTestCommand: string;
  readonly estimatedChars: number;
}

export interface ContextPackInput {
  readonly repoRoot: string;
  readonly pillar: DriftPillar;
  readonly targetFiles: ReadonlyArray<string>;
  readonly evidence: Record<string, unknown>;
  readonly fullTestCommand: string;
}

const SKIP_SCAN_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".lark", ".driftzero", "runs"]);

/**
 * Safely reads a line-numbered code slice from inside repoRoot.
 * Prevents path traversal outside repoRoot and hard-caps size for prompt efficiency.
 */
export function readNumberedCodeSlice(
  repoRoot: string,
  relPath: string,
  centerLine: number | null,
  radius = 45,
  maxChars = 6000,
): string | null {
  const resolvedRoot = path.resolve(repoRoot);
  const fullPath = path.resolve(resolvedRoot, relPath);
  if (!fullPath.startsWith(resolvedRoot) || !fs.existsSync(fullPath)) {
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }

  const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
  const totalLines = lines.length;
  let startIdx = 0;
  let endIdx = totalLines - 1;

  if (totalLines > 180) {
    if (centerLine && centerLine > 0) {
      startIdx = Math.max(0, centerLine - 1 - radius);
      endIdx = Math.min(totalLines - 1, centerLine - 1 + radius);
    } else {
      startIdx = 0;
      endIdx = Math.min(totalLines - 1, 139);
    }
  }

  const header = `// File: ${relPath} (lines ${startIdx + 1}-${endIdx + 1} of ${totalLines})`;
  const out: string[] = [header];
  let totalChars = header.length;

  for (let i = startIdx; i <= endIdx; i += 1) {
    const formatted = `${String(i + 1).padStart(4, " ")} | ${lines[i] ?? ""}`;
    if (totalChars + formatted.length + 1 > maxChars) {
      out.push("... [truncated for prompt budget]");
      break;
    }
    out.push(formatted);
    totalChars += formatted.length + 1;
  }

  return out.join("\n");
}

function findTestFiles(rootDir: string, limit = 40): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    if (found.length >= limit || !fs.existsSync(dir)) {
      return;
    }
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (found.length >= limit) {
        return;
      }
      if (SKIP_SCAN_DIRS.has(entry.name)) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        found.push(full);
      }
    }
  };
  walk(rootDir);
  return found;
}

function findMatchingTestFile(repoRoot: string, targetFile: string, existingTests: ReadonlyArray<string>): string | null {
  const baseName = path.basename(targetFile).replace(/\.[cm]?[jt]sx?$/, "").toLowerCase();
  for (const full of existingTests) {
    const rel = path.relative(repoRoot, full).replaceAll("\\", "/");
    if (path.basename(rel).toLowerCase().includes(baseName)) {
      return rel;
    }
  }
  return null;
}

function detectTestRunnerKind(repoRoot: string, fullTestCommand: string): "vitest" | "jest" | "unknown" {
  const lowerCmd = fullTestCommand.toLowerCase();
  if (lowerCmd.includes("vitest")) {
    return "vitest";
  }
  if (lowerCmd.includes("jest")) {
    return "jest";
  }

  const pkgPath = path.join(repoRoot, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
        devDependencies?: Record<string, string>;
        dependencies?: Record<string, string>;
      };
      const testScript = (pkg.scripts?.test ?? "").toLowerCase();
      if (testScript.includes("vitest") || pkg.devDependencies?.vitest || pkg.dependencies?.vitest) {
        return "vitest";
      }
      if (testScript.includes("jest") || pkg.devDependencies?.jest || pkg.dependencies?.jest) {
        return "jest";
      }
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

function selectFastTestCommand(
  repoRoot: string,
  pillar: DriftPillar,
  targetFile: string | null,
  matchedTestFile: string | null,
  fullTestCommand: string,
): string {
  if (pillar === "docs") {
    return `Docs-only edit: verify Markdown syntax & relative links locally; Lark Verifier will run the full regression suite (\`${fullTestCommand}\`) right after.`;
  }

  const runner = detectTestRunnerKind(repoRoot, fullTestCommand);
  if (matchedTestFile) {
    if (runner === "vitest") {
      return `npx vitest run ${matchedTestFile}`;
    }
    if (runner === "jest") {
      return `npx jest ${matchedTestFile} --runInBand`;
    }
  }

  if (pillar === "coverage" && targetFile) {
    const base = path.basename(targetFile).replace(/\.[cm]?[jt]sx?$/, "");
    if (runner === "vitest") {
      return `npx vitest run <your-new-or-updated-test-file-for-${base}>`;
    }
    if (runner === "jest") {
      return `npx jest <your-new-or-updated-test-file-for-${base}> --runInBand`;
    }
  }

  return fullTestCommand;
}

function buildSonarRuleGuidance(evidence: Record<string, unknown>): string | null {
  const rule = typeof evidence.rule === "string" ? evidence.rule : null;
  const ruleName = typeof evidence.ruleName === "string" ? evidence.ruleName : null;
  const ruleSummary = typeof evidence.ruleSummary === "string" ? evidence.ruleSummary : null;
  const message = typeof evidence.message === "string" ? evidence.message : null;

  if (!rule && !ruleName && !ruleSummary) {
    return null;
  }

  const lines: string[] = [];
  if (rule || ruleName) {
    lines.push(`- **Rule:** \`${rule ?? "unknown"}\`${ruleName ? ` — ${ruleName}` : ""}`);
  }
  if (message) {
    lines.push(`- **Flagged Message:** ${message}`);
  }
  if (ruleSummary) {
    lines.push(`- **Remediation Guidance:** ${ruleSummary.slice(0, 1000)}`);
  }
  return lines.join("\n");
}

function buildUncoveredSummary(evidence: Record<string, unknown>): string | null {
  const cov = typeof evidence.lineCoveragePct === "number" ? evidence.lineCoveragePct : null;
  const count = typeof evidence.uncoveredLineCount === "number" ? evidence.uncoveredLineCount : null;
  const lineNums = Array.isArray(evidence.uncoveredLineNumbers)
    ? evidence.uncoveredLineNumbers.filter((n): n is number => typeof n === "number")
    : [];

  if (cov === null && count === null && lineNums.length === 0) {
    return null;
  }

  const parts: string[] = [];
  if (cov !== null) {
    parts.push(`Current line coverage: ${cov}%`);
  }
  if (count !== null) {
    parts.push(`Uncovered lines: ${count}`);
  }
  if (lineNums.length > 0) {
    parts.push(`Priority uncovered line numbers: ${lineNums.slice(0, 30).join(", ")}`);
  }
  return parts.join(" | ");
}

function buildDocGroundTruth(
  repoRoot: string,
  primaryTarget: string | null,
  evidence: Record<string, unknown>,
): string | null {
  const docContext = typeof evidence.docContext === "string" ? evidence.docContext : null;
  const codeFile = typeof evidence.codeFile === "string" ? evidence.codeFile : null;
  const codeLine = typeof evidence.codeLine === "number" ? evidence.codeLine : null;
  const codeSnippet = typeof evidence.codeSnippet === "string" ? evidence.codeSnippet : null;

  const blocks: string[] = [];
  if (docContext) {
    blocks.push("### Documentation Context (±15 lines)\n```markdown\n" + docContext.slice(0, 1800) + "\n```");
  } else if (primaryTarget) {
    const docLine = typeof evidence.docLine === "number" ? evidence.docLine : null;
    const slice = readNumberedCodeSlice(repoRoot, primaryTarget, docLine, 25, 2200);
    if (slice) {
      blocks.push("### Documentation Context\n```markdown\n" + slice + "\n```");
    }
  }

  if (codeFile) {
    const codeSlice = readNumberedCodeSlice(repoRoot, codeFile, codeLine, 12, 1200);
    if (codeSlice) {
      blocks.push("### Verified Source Code Ground Truth\n```ts\n" + codeSlice + "\n```");
    }
  } else if (codeSnippet) {
    blocks.push(`### Verified Code Ground Truth\n\`${codeSnippet}\``);
  }

  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

/**
 * Deterministically pre-packs target source slices, SonarQube rule guidance,
 * existing test conventions, and a fast targeted test command so Headless Tirion
 * solves tasks in 2-4 turns instead of burning 10+ turns grepping blindly.
 */
export function buildSurgicalContextPack(input: ContextPackInput): SurgicalContextPack {
  const primaryTarget = input.targetFiles[0] ?? null;
  const evidenceLine =
    typeof input.evidence.line === "number"
      ? input.evidence.line
      : (typeof input.evidence.docLine === "number" ? input.evidence.docLine : null);

  const targetCodeSlice = primaryTarget
    ? readNumberedCodeSlice(input.repoRoot, primaryTarget, evidenceLine, 45, 5800)
    : null;

  const sonarRuleGuidance = input.pillar === "quality" ? buildSonarRuleGuidance(input.evidence) : null;
  const uncoveredLineSummary = input.pillar === "coverage" ? buildUncoveredSummary(input.evidence) : null;
  const docGroundTruthBlock =
    input.pillar === "docs" ? buildDocGroundTruth(input.repoRoot, primaryTarget, input.evidence) : null;

  const existingTests = input.pillar === "docs" ? [] : findTestFiles(input.repoRoot);
  const matchedTestFile = primaryTarget ? findMatchingTestFile(input.repoRoot, primaryTarget, existingTests) : null;

  let testConventionFile: string | null = null;
  let testConventionSample: string | null = null;
  if (input.pillar === "coverage" && existingTests.length > 0) {
    const chosenFull = matchedTestFile
      ? path.join(input.repoRoot, matchedTestFile)
      : existingTests[0]!;
    testConventionFile = path.relative(input.repoRoot, chosenFull).replaceAll("\\", "/");
    testConventionSample = readNumberedCodeSlice(input.repoRoot, testConventionFile, 1, 60, 2400);
  }

  const fastTargetedTestCommand = selectFastTestCommand(
    input.repoRoot,
    input.pillar,
    primaryTarget,
    matchedTestFile,
    input.fullTestCommand,
  );

  const estimatedChars =
    (targetCodeSlice?.length ?? 0) +
    (sonarRuleGuidance?.length ?? 0) +
    (testConventionSample?.length ?? 0) +
    (uncoveredLineSummary?.length ?? 0) +
    (docGroundTruthBlock?.length ?? 0);

  return {
    targetCodeSlice,
    targetCodeFile: primaryTarget,
    sonarRuleGuidance,
    testConventionSample,
    testConventionFile,
    uncoveredLineSummary,
    docGroundTruthBlock,
    fastTargetedTestCommand,
    estimatedChars,
  };
}
