import { describe, expect, it } from "vitest";
import { auditDiffHygiene, isPathAllowed } from "../../src/engines/diff-hygiene.js";

describe("Diff Hygiene & Rule-Tampering Gate", () => {
  it("passes clean, bounded, in-scope diffs", () => {
    const diff = [
      "diff --git a/src/utils/format.ts b/src/utils/format.ts",
      "--- a/src/utils/format.ts",
      "+++ b/src/utils/format.ts",
      "@@ -10,2 +10,3 @@",
      "-export function trimText(v: string) { return v; }",
      "+export function trimText(v: string): string {",
      "+  return v.trim();",
      "+}",
    ].join("\n");

    const report = auditDiffHygiene({
      unifiedDiff: diff,
      changedFiles: ["src/utils/format.ts"],
      allowedPaths: ["src/utils/format.ts"],
      maxDiffLines: 150,
    });

    expect(report.passed).toBe(true);
    expect(report.insertions).toBe(3);
    expect(report.deletions).toBe(1);
    expect(report.violations).toHaveLength(0);
  });

  it("blocks NOSONAR, eslint-disable, @ts-ignore, skipped tests, and secret tokens", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,0 +1,5 @@",
      "+// NOSONAR",
      "+// eslint-disable-next-line no-console",
      "+// @ts-ignore",
      "+it.skip('broken', () => {});",
      `+const leaked = '${"gho_"}ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';`,
    ].join("\n");

    const report = auditDiffHygiene({
      unifiedDiff: diff,
      changedFiles: ["src/a.ts"],
      allowedPaths: ["src/a.ts"],
      maxDiffLines: 150,
    });

    expect(report.passed).toBe(false);
    const codes = report.violations.map((v) => v.code);
    expect(codes.filter((c) => c === "RULE_TAMPERING")).toHaveLength(4);
    expect(codes.filter((c) => c === "SECRET_LEAKAGE")).toHaveLength(1);
  });

  it("blocks protected config edits, out-of-scope files, empty diffs, and oversized diffs", () => {
    const empty = auditDiffHygiene({
      unifiedDiff: "",
      changedFiles: [],
      allowedPaths: ["src/a.ts"],
      maxDiffLines: 150,
    });
    expect(empty.passed).toBe(false);
    expect(empty.violations[0]?.code).toBe("EMPTY_DIFF");

    const badDiff = [
      "+++ b/sonar-project.properties",
      "@@ -1,0 +1,4 @@",
      "+line1",
      "+line2",
      "+line3",
      "+line4",
    ].join("\n");

    const report = auditDiffHygiene({
      unifiedDiff: badDiff,
      changedFiles: ["sonar-project.properties", "src/unrelated.ts"],
      allowedPaths: ["src/target.ts"],
      maxDiffLines: 3,
    });

    expect(report.passed).toBe(false);
    const codes = new Set(report.violations.map((v) => v.code));
    expect(codes.has("PROTECTED_CONFIG_EDIT")).toBe(true);
    expect(codes.has("OUT_OF_SCOPE_FILE")).toBe(true);
    expect(codes.has("DIFF_SIZE_EXCEEDED")).toBe(true);
  });

  it("matches glob patterns accurately for coverage and doc allowed paths", () => {
    expect(isPathAllowed("tests/unit/math.test.ts", ["src/math.ts", "tests/**", "**/*.test.*"])).toBe(true);
    expect(isPathAllowed("src/other.ts", ["src/math.ts", "tests/**", "**/*.test.*"])).toBe(false);
  });
});
