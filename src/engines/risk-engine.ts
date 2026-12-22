import fs from "node:fs";
import path from "node:path";
import {
  isSensitiveRedlinePath,
  RISK_TIER_THRESHOLDS,
  TIER_DIFF_CAPS,
  type DriftPillar,
  type RiskTier,
} from "../config/policy.js";
import type { SonarIssueType, SonarSeverity } from "./sonarqube-client.js";

export interface RiskFactor {
  readonly name: string;
  readonly points: number;
  readonly detail: string;
}

export interface RiskScoringInput {
  readonly pillar: DriftPillar;
  readonly targetFiles: ReadonlyArray<string>;
  readonly sonarType?: SonarIssueType | null;
  readonly sonarSeverity?: SonarSeverity | null;
  readonly callerCount?: number;
  readonly priorFailuresOnTarget?: number;
}

export interface RiskScoreResult {
  readonly score: number;
  readonly tier: RiskTier;
  readonly hardRedlineReason: string | null;
  readonly factors: ReadonlyArray<RiskFactor>;
  readonly allowedPaths: ReadonlyArray<string>;
  readonly maxDiffLines: number;
}

const SOURCE_FILE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_SCAN_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".lark", ".driftzero"]);

function computePillarBasePoints(pillar: DriftPillar, sonarType?: SonarIssueType | null): RiskFactor {
  if (pillar === "docs") {
    return { name: "pillar_base", points: 5, detail: "Documentation reconciliation task" };
  }
  if (pillar === "coverage") {
    return { name: "pillar_base", points: 10, detail: "Isolated unit test coverage hardening" };
  }
  if (sonarType === "BUG") {
    return { name: "pillar_base", points: 35, detail: "Logic bug remediation" };
  }
  return { name: "pillar_base", points: 15, detail: "Code smell / maintainability remediation" };
}

function computeSeverityPoints(severity?: SonarSeverity | null): RiskFactor | null {
  if (!severity) {
    return null;
  }
  const table: Record<SonarSeverity, number> = {
    INFO: 5,
    MINOR: 5,
    MAJOR: 15,
    CRITICAL: 25,
    BLOCKER: 35,
  };
  return {
    name: "sonar_severity",
    points: table[severity],
    detail: `SonarQube severity: ${severity}`,
  };
}

function computeBlastRadiusPoints(fileCount: number, callerCount: number): RiskFactor {
  if (fileCount > 3) {
    return { name: "file_spread", points: 40, detail: `${fileCount} target files (>3)` };
  }
  if (fileCount >= 2) {
    return { name: "file_spread", points: 20, detail: `${fileCount} target files (multi-file)` };
  }
  if (callerCount > 10) {
    return { name: "fan_in", points: 30, detail: `Core shared module with ${callerCount} callers` };
  }
  if (callerCount >= 4) {
    return { name: "fan_in", points: 15, detail: `Shared module with ${callerCount} callers` };
  }
  return { name: "fan_in", points: 0, detail: `Isolated file (${callerCount} callers)` };
}

function tierFromScore(score: number): RiskTier {
  if (score <= RISK_TIER_THRESHOLDS.greenMax) {
    return "TIER_1_GREEN";
  }
  if (score <= RISK_TIER_THRESHOLDS.yellowMax) {
    return "TIER_2_YELLOW";
  }
  return "TIER_3_RED";
}

function deriveAllowedPaths(pillar: DriftPillar, targetFiles: ReadonlyArray<string>): ReadonlyArray<string> {
  const normalized = targetFiles.map((f) => f.replaceAll("\\", "/").replace(/^\.\//, ""));
  if (pillar === "coverage") {
    return [...normalized, "tests/**", "**/*.test.*", "**/*.spec.*"];
  }
  if (pillar === "docs") {
    return [...normalized, "README.md", "docs/**", ".env.example"];
  }
  return normalized;
}

export function scoreTaskRisk(input: RiskScoringInput): RiskScoreResult {
  if (input.sonarType === "SECURITY_HOTSPOT" || input.sonarType === "VULNERABILITY") {
    const reason = `Hard redline: SonarQube ${input.sonarType} requires human security review`;
    return {
      score: RISK_TIER_THRESHOLDS.maxScore,
      tier: "TIER_3_RED",
      hardRedlineReason: reason,
      factors: [{ name: "hard_redline_security", points: 100, detail: reason }],
      allowedPaths: [],
      maxDiffLines: TIER_DIFF_CAPS.TIER_3_RED,
    };
  }

  const sensitiveFile = input.targetFiles.find((file) => isSensitiveRedlinePath(file));
  if (sensitiveFile) {
    const reason = `Hard redline: target file '${sensitiveFile}' matches sensitive/protected domain`;
    return {
      score: RISK_TIER_THRESHOLDS.maxScore,
      tier: "TIER_3_RED",
      hardRedlineReason: reason,
      factors: [{ name: "hard_redline_path", points: 100, detail: reason }],
      allowedPaths: [],
      maxDiffLines: TIER_DIFF_CAPS.TIER_3_RED,
    };
  }

  const factors: RiskFactor[] = [computePillarBasePoints(input.pillar, input.sonarType)];

  const severityFactor = computeSeverityPoints(input.sonarSeverity);
  if (severityFactor) {
    factors.push(severityFactor);
  }

  factors.push(computeBlastRadiusPoints(input.targetFiles.length, input.callerCount ?? 0));

  const priorFailures = input.priorFailuresOnTarget ?? 0;
  if (priorFailures > 0) {
    factors.push({
      name: "historical_failure_penalty",
      points: 15,
      detail: `${priorFailures} prior failed attempt(s) on target in this shift`,
    });
  }

  const rawScore = factors.reduce((sum, factor) => sum + factor.points, 0);
  const score = Math.min(RISK_TIER_THRESHOLDS.maxScore, Math.max(0, rawScore));
  const tier = tierFromScore(score);

  return {
    score,
    tier,
    hardRedlineReason: null,
    factors,
    allowedPaths: tier === "TIER_3_RED" ? [] : deriveAllowedPaths(input.pillar, input.targetFiles),
    maxDiffLines: TIER_DIFF_CAPS[tier],
  };
}

function collectSourceFiles(rootDir: string, acc: string[]): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORED_SCAN_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, acc);
    } else if (SOURCE_FILE_EXTENSIONS.has(path.extname(entry.name))) {
      acc.push(fullPath);
    }
  }
}

/**
 * Deterministically counts how many source files import a given target file.
 */
export function countFileCallers(repoRoot: string, targetRelativePath: string): number {
  const normalizedTarget = targetRelativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  const baseStem = path.basename(normalizedTarget, path.extname(normalizedTarget));
  if (!baseStem || baseStem === "index") {
    const parentDir = path.basename(path.dirname(normalizedTarget));
    if (!parentDir || parentDir === ".") {
      return 0;
    }
  }

  const targetFullPath = path.resolve(repoRoot, normalizedTarget);
  const allFiles: string[] = [];
  collectSourceFiles(repoRoot, allFiles);

  const importPattern = /(?:from\s+["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\))/g;
  let callers = 0;

  for (const filePath of allFiles) {
    if (filePath === targetFullPath) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8");
    const fileDir = path.dirname(filePath);
    let matchedFile = false;

    for (const match of content.matchAll(importPattern)) {
      const specifier = match[1] ?? match[2];
      if (!specifier || !specifier.startsWith(".")) {
        continue;
      }
      const cleaned = specifier.replace(/\.[cm]?[jt]sx?$/, "");
      const resolvedBase = path.resolve(fileDir, cleaned);
      const targetWithoutExt = targetFullPath.replace(/\.[cm]?[jt]sx?$/, "");
      if (
        resolvedBase === targetWithoutExt ||
        path.join(resolvedBase, "index") === targetWithoutExt
      ) {
        matchedFile = true;
        break;
      }
    }

    if (matchedFile) {
      callers += 1;
    }
  }

  return callers;
}
