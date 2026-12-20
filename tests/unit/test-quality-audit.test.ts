import { describe, expect, it } from "vitest";
import { parseLcovContent } from "../../src/engines/coverage-scanner.js";
import { auditTestSourceCode, evaluateCoverageGate } from "../../src/engines/test-quality-audit.js";

describe("Anti-Vacuous Test AST Auditor", () => {
  it("accepts a real unit test that imports the target module and makes behavioral assertions", () => {
    const goodTest = `
      import { describe, expect, it } from "vitest";
      import { formatCurrency } from "../../src/utils/currency.js";

      describe("formatCurrency", () => {
        it("formats USD values with two decimals", () => {
          expect(formatCurrency(12.5, "USD")).toBe("$12.50");
          expect(formatCurrency(0, "USD")).toBe("$0.00");
        });
      });
    `;

    const result = auditTestSourceCode(goodTest, "tests/unit/currency.test.ts", "src/utils/currency.ts");
    expect(result.passed).toBe(true);
    expect(result.importsTarget).toBe(true);
    expect(result.testCount).toBe(1);
    expect(result.meaningfulAssertionCount).toBe(2);
    expect(result.violations).toHaveLength(0);
  });

  it("rejects tautological tests, empty tests, weak-only assertions, skipped tests, and missing target imports", () => {
    const badTest = `
      import { describe, expect, it } from "vitest";

      describe("vacuous suite", () => {
        it("cheats with literal tautology", () => {
          expect(true).toBe(true);
        });

        it("has only weak existence check", () => {
          const fn = () => 1;
          expect(fn).toBeDefined();
        });

        it.skip("skips broken test", () => {
          expect(1 + 1).toBe(2);
        });
      });
    `;

    const result = auditTestSourceCode(badTest, "tests/unit/bad.test.ts", "src/utils/currency.ts");
    expect(result.passed).toBe(false);
    const codes = new Set(result.violations.map((v) => v.code));
    expect(codes.has("MISSING_TARGET_IMPORT")).toBe(true);
    expect(codes.has("TAUTOLOGICAL_ASSERTION")).toBe(true);
    expect(codes.has("EMPTY_OR_ASSERTIONLESS_TEST")).toBe(true);
    expect(codes.has("SKIPPED_OR_FOCUSED_TEST")).toBe(true);
  });

  it("enforces strict positive coverage delta and zero failing tests in evaluateCoverageGate", () => {
    const before = parseLcovContent(
      ["SF:src/math.ts", "DA:1,1", "DA:2,0", "DA:3,0", "DA:4,0", "end_of_record"].join("\n"),
    );
    const afterImproved = parseLcovContent(
      ["SF:src/math.ts", "DA:1,1", "DA:2,1", "DA:3,1", "DA:4,0", "end_of_record"].join("\n"),
    );

    const passGate = evaluateCoverageGate({
      beforeCoverage: before,
      afterCoverage: afterImproved,
      targetFilePath: "src/math.ts",
      baselineTestsPassed: 10,
      afterTestsPassed: 13,
      afterTestsFailed: 0,
    });
    expect(passGate.passed).toBe(true);
    expect(passGate.deltaPct).toBe(50);

    const flatGate = evaluateCoverageGate({
      beforeCoverage: before,
      afterCoverage: before,
      targetFilePath: "src/math.ts",
      baselineTestsPassed: 10,
      afterTestsPassed: 10,
      afterTestsFailed: 1,
    });
    expect(flatGate.passed).toBe(false);
    expect(flatGate.reasons).toHaveLength(3);
  });
});
