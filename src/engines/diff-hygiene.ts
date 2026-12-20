import {
  FORBIDDEN_SUPPRESSION_PATTERNS,
  isProtectedConfigPath,
  SECRET_PATTERNS,
} from "../config/policy.js";

export interface DiffViolation {
  readonly code:
    | "EMPTY_DIFF"
    | "OUT_OF_SCOPE_FILE"
    | "PROTECTED_CONFIG_EDIT"
    | "DIFF_SIZE_EXCEEDED"
    | "RULE_TAMPERING"
    | "SECRET_LEAKAGE";
  readonly filePath: string | null;
  readonly lineNumber: number | null;
  readonly message: string;
}

export interface DiffHygieneInput {
  readonly unifiedDiff: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly allowedPaths: ReadonlyArray<string>;
  readonly maxDiffLines: number;
}

export interface DiffHygieneReport {
  readonly passed: boolean;
  readonly insertions: number;
  readonly deletions: number;
  readonly changedFiles: ReadonlyArray<string>;
  readonly violations: ReadonlyArray<DiffViolation>;
}

function normalizePath(filePath: string): string {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

function globToRegExp(glob: string): RegExp {
  const normalized = normalizePath(glob);
  const escaped = normalized.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const withWildcards = escaped.replace(/\*\*\/|\*\*|\*/g, (token) => {
    if (token === "**/") {
      return "(?:.*/)?";
    }
    if (token === "**") {
      return ".*";
    }
    return "[^/]*";
  });
  return new RegExp(`^${withWildcards}$`);
}

export function isPathAllowed(filePath: string, allowedPaths: ReadonlyArray<string>): boolean {
  const normalized = normalizePath(filePath);
  return allowedPaths.some((pattern) => {
    const cleanPattern = normalizePath(pattern);
    if (cleanPattern === normalized) {
      return true;
    }
    return globToRegExp(cleanPattern).test(normalized);
  });
}

function scanAddedLine(
  filePath: string | null,
  lineNumber: number,
  addedLine: string,
  violations: DiffViolation[],
): void {
  for (const pattern of FORBIDDEN_SUPPRESSION_PATTERNS) {
    if (pattern.regex.test(addedLine)) {
      violations.push({
        code: "RULE_TAMPERING",
        filePath,
        lineNumber,
        message: `Forbidden rule-weakening pattern '${pattern.name}' detected in added line`,
      });
    }
  }

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(addedLine)) {
      violations.push({
        code: "SECRET_LEAKAGE",
        filePath,
        lineNumber,
        message: `Potential secret leakage ('${pattern.name}') detected in added line`,
      });
    }
  }
}

export function auditDiffHygiene(input: DiffHygieneInput): DiffHygieneReport {
  const normalizedChanged = input.changedFiles.map(normalizePath);
  const violations: DiffViolation[] = [];

  if (normalizedChanged.length === 0 || input.unifiedDiff.trim().length === 0) {
    violations.push({
      code: "EMPTY_DIFF",
      filePath: null,
      lineNumber: null,
      message: "Worktree produced an empty diff with zero changes",
    });
    return {
      passed: false,
      insertions: 0,
      deletions: 0,
      changedFiles: normalizedChanged,
      violations,
    };
  }

  for (const filePath of normalizedChanged) {
    if (isProtectedConfigPath(filePath)) {
      violations.push({
        code: "PROTECTED_CONFIG_EDIT",
        filePath,
        lineNumber: null,
        message: `Protected configuration/quality-gate file '${filePath}' may not be modified autonomously`,
      });
    }

    if (input.allowedPaths.length > 0 && !isPathAllowed(filePath, input.allowedPaths)) {
      violations.push({
        code: "OUT_OF_SCOPE_FILE",
        filePath,
        lineNumber: null,
        message: `File '${filePath}' is outside the task's allowed scope`,
      });
    }
  }

  let insertions = 0;
  let deletions = 0;
  let currentFile: string | null = null;
  let currentNewLine = 0;

  for (const line of input.unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) {
      currentFile = normalizePath(line.slice(6));
      continue;
    }
    if (line.startsWith("@@ ")) {
      const hunkMatch = /\+(\d+)/.exec(line);
      currentNewLine = hunkMatch ? Number(hunkMatch[1]) : 1;
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) {
      insertions += 1;
      scanAddedLine(currentFile, currentNewLine, line.slice(1), violations);
      currentNewLine += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    } else if (!line.startsWith("\\")) {
      currentNewLine += 1;
    }
  }

  const totalChangedLines = insertions + deletions;
  if (totalChangedLines > input.maxDiffLines) {
    violations.push({
      code: "DIFF_SIZE_EXCEEDED",
      filePath: null,
      lineNumber: null,
      message: `Diff size (${totalChangedLines} lines) exceeds tier budget (${input.maxDiffLines} lines)`,
    });
  }

  return {
    passed: violations.length === 0,
    insertions,
    deletions,
    changedFiles: normalizedChanged,
    violations,
  };
}
