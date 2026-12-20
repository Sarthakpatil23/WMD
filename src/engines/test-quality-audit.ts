import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { computeCoverageDelta, type FileCoverageRecord } from "./coverage-scanner.js";

export interface TestQualityViolation {
  readonly code:
    | "MISSING_TARGET_IMPORT"
    | "NO_TESTS_FOUND"
    | "EMPTY_OR_ASSERTIONLESS_TEST"
    | "TAUTOLOGICAL_ASSERTION"
    | "SKIPPED_OR_FOCUSED_TEST";
  readonly line: number | null;
  readonly message: string;
}

export interface TestQualityAuditResult {
  readonly passed: boolean;
  readonly testFilePath: string;
  readonly testCount: number;
  readonly meaningfulAssertionCount: number;
  readonly importsTarget: boolean;
  readonly violations: ReadonlyArray<TestQualityViolation>;
}

const TEST_CALL_NAMES = new Set(["it", "test"]);
const SKIP_OR_ONLY_NAMES = new Set(["xit", "xdescribe", "fit", "fdescribe"]);
const SKIP_OR_ONLY_PROPS = new Set(["skip", "only", "todo"]);
const WEAK_EXISTENCE_MATCHERS = new Set(["toBeDefined", "toBeTruthy", "toBeTypeOf"]);

function isLiteralExpression(node: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === "undefined")
  );
}

function getLineNumber(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function checkTargetImport(
  sourceFile: ts.SourceFile,
  testFilePath: string,
  targetSourcePath: string,
): boolean {
  const targetStem = path.basename(targetSourcePath, path.extname(targetSourcePath)).toLowerCase();
  const normalizedTarget = targetSourcePath.replaceAll("\\", "/").replace(/\.[cm]?[jt]sx?$/, "");
  const testDir = path.dirname(testFilePath);

  let found = false;
  const checkSpecifier = (rawSpecifier: string): void => {
    const clean = rawSpecifier.replace(/\.[cm]?[jt]sx?$/, "");
    if (path.basename(clean).toLowerCase() === targetStem) {
      found = true;
      return;
    }
    if (clean.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(testDir.replaceAll("\\", "/"), clean));
      if (resolved === normalizedTarget || `${resolved}/index` === normalizedTarget) {
        found = true;
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    ) {
      checkSpecifier(node.arguments[0]!.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

interface TestBodyMetrics {
  totalAssertions: number;
  meaningfulAssertions: number;
  tautologicalLines: number[];
}

function inspectExpectCall(call: ts.CallExpression): { isTautology: boolean; isWeakOnly: boolean } {
  const propAccess = call.expression;
  if (!ts.isPropertyAccessExpression(propAccess)) {
    return { isTautology: false, isWeakOnly: false };
  }

  const matcherName = propAccess.name.text;
  let inner: ts.Expression = propAccess.expression;
  // Unwrap .not / .resolves / .rejects chains
  while (ts.isPropertyAccessExpression(inner)) {
    inner = inner.expression;
  }

  if (!ts.isCallExpression(inner) || !ts.isIdentifier(inner.expression) || inner.expression.text !== "expect") {
    return { isTautology: false, isWeakOnly: false };
  }

  const actualArg = inner.arguments[0];
  const expectedArg = call.arguments[0];

  if (actualArg && isLiteralExpression(actualArg) && (!expectedArg || isLiteralExpression(expectedArg))) {
    return { isTautology: true, isWeakOnly: false };
  }

  if (WEAK_EXISTENCE_MATCHERS.has(matcherName)) {
    return { isTautology: false, isWeakOnly: true };
  }

  return { isTautology: false, isWeakOnly: false };
}

function inspectTestCallback(sourceFile: ts.SourceFile, callbackNode: ts.Node): TestBodyMetrics {
  const metrics: TestBodyMetrics = {
    totalAssertions: 0,
    meaningfulAssertions: 0,
    tautologicalLines: [],
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // Check assert.*(...)
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "assert"
      ) {
        metrics.totalAssertions += 1;
        metrics.meaningfulAssertions += 1;
      } else if (ts.isPropertyAccessExpression(node.expression)) {
        // Check expect(...).matcher(...)
        let root: ts.Expression = node.expression.expression;
        while (ts.isPropertyAccessExpression(root)) {
          root = root.expression;
        }
        if (ts.isCallExpression(root) && ts.isIdentifier(root.expression) && root.expression.text === "expect") {
          metrics.totalAssertions += 1;
          const result = inspectExpectCall(node);
          if (result.isTautology) {
            metrics.tautologicalLines.push(getLineNumber(sourceFile, node));
          } else if (!result.isWeakOnly) {
            metrics.meaningfulAssertions += 1;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(callbackNode);
  return metrics;
}

export function auditTestSourceCode(
  sourceText: string,
  testFilePath: string,
  targetSourcePath: string,
): TestQualityAuditResult {
  const sourceFile = ts.createSourceFile(
    testFilePath,
    sourceText,
    ts.ScriptTarget.ES2023,
    true,
    testFilePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const violations: TestQualityViolation[] = [];
  const importsTarget = checkTargetImport(sourceFile, testFilePath, targetSourcePath);
  if (!importsTarget) {
    violations.push({
      code: "MISSING_TARGET_IMPORT",
      line: 1,
      message: `Test file '${testFilePath}' does not import target module '${targetSourcePath}'`,
    });
  }

  let testCount = 0;
  let meaningfulAssertionCount = 0;

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;

      // Detect xit / xdescribe / fit / fdescribe
      if (ts.isIdentifier(expr) && SKIP_OR_ONLY_NAMES.has(expr.text)) {
        violations.push({
          code: "SKIPPED_OR_FOCUSED_TEST",
          line: getLineNumber(sourceFile, node),
          message: `Forbidden skipped/focused test call '${expr.text}'`,
        });
      }

      // Detect it.skip / test.only / describe.todo
      if (
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        (TEST_CALL_NAMES.has(expr.expression.text) || expr.expression.text === "describe") &&
        SKIP_OR_ONLY_PROPS.has(expr.name.text)
      ) {
        violations.push({
          code: "SKIPPED_OR_FOCUSED_TEST",
          line: getLineNumber(sourceFile, node),
          message: `Forbidden '${expr.expression.text}.${expr.name.text}' call`,
        });
      }

      // Inspect it("...", () => { ... }) / test("...", () => { ... })
      if (ts.isIdentifier(expr) && TEST_CALL_NAMES.has(expr.text)) {
        testCount += 1;
        const callback = node.arguments[1];
        if (!callback) {
          violations.push({
            code: "EMPTY_OR_ASSERTIONLESS_TEST",
            line: getLineNumber(sourceFile, node),
            message: "Test declaration is missing a test callback body",
          });
        } else {
          const bodyMetrics = inspectTestCallback(sourceFile, callback);
          meaningfulAssertionCount += bodyMetrics.meaningfulAssertions;

          for (const line of bodyMetrics.tautologicalLines) {
            violations.push({
              code: "TAUTOLOGICAL_ASSERTION",
              line,
              message: "Tautological literal-to-literal assertion detected (e.g., expect(true).toBe(true))",
            });
          }

          if (bodyMetrics.totalAssertions === 0 || bodyMetrics.meaningfulAssertions === 0) {
            violations.push({
              code: "EMPTY_OR_ASSERTIONLESS_TEST",
              line: getLineNumber(sourceFile, node),
              message:
                "Test block has no meaningful behavioral assertion (empty or weak existence-only assertion)",
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (testCount === 0) {
    violations.push({
      code: "NO_TESTS_FOUND",
      line: null,
      message: `No executable it()/test() blocks found in '${testFilePath}'`,
    });
  }

  return {
    passed: violations.length === 0,
    testFilePath,
    testCount,
    meaningfulAssertionCount,
    importsTarget,
    violations,
  };
}

export function auditTestFile(testFilePath: string, targetSourcePath: string): TestQualityAuditResult {
  const sourceText = fs.readFileSync(testFilePath, "utf8");
  return auditTestSourceCode(sourceText, testFilePath, targetSourcePath);
}

export interface CoverageGateEvaluation {
  readonly passed: boolean;
  readonly deltaPct: number;
  readonly reasons: ReadonlyArray<string>;
}

export function evaluateCoverageGate(input: {
  readonly beforeCoverage: ReadonlyMap<string, FileCoverageRecord>;
  readonly afterCoverage: ReadonlyMap<string, FileCoverageRecord>;
  readonly targetFilePath: string;
  readonly baselineTestsPassed: number;
  readonly afterTestsPassed: number;
  readonly afterTestsFailed: number;
}): CoverageGateEvaluation {
  const reasons: string[] = [];
  const delta = computeCoverageDelta(input.beforeCoverage, input.afterCoverage, input.targetFilePath);

  if (input.afterTestsFailed > 0) {
    reasons.push(`Test suite has ${input.afterTestsFailed} failing test(s)`);
  }
  if (input.afterTestsPassed <= input.baselineTestsPassed) {
    reasons.push(
      `Expected new passing tests (before=${input.baselineTestsPassed}, after=${input.afterTestsPassed})`,
    );
  }
  if (!delta.improved) {
    reasons.push(
      `Line coverage on '${delta.filePath}' did not strictly increase (${delta.beforePct}% -> ${delta.afterPct}%)`,
    );
  }

  return {
    passed: reasons.length === 0,
    deltaPct: delta.deltaPct,
    reasons,
  };
}
