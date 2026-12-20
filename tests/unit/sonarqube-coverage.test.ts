import { describe, expect, it } from "vitest";
import {
  computeCoverageDelta,
  parseLcovContent,
  selectCoverageCandidatesFromLcov,
  selectCoverageCandidatesFromSonar,
} from "../../src/engines/coverage-scanner.js";
import { SonarQubeClient } from "../../src/engines/sonarqube-client.js";

function createMockFetch(routes: Record<string, unknown>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const body = routes[url.pathname];
    if (body === undefined) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

describe("SonarQubeClient & CoverageScanner", () => {
  it("parses project snapshot, issues, hotspots, coverage tree, and CE tasks via REST API", async () => {
    const client = new SonarQubeClient({
      token: "test-token",
      organization: "sarthakpatil23",
      projectKey: "Sarthakpatil23_target",
      fetchImpl: createMockFetch({
        "/api/qualitygates/project_status": { projectStatus: { status: "OK" } },
        "/api/measures/component": {
          component: {
            measures: [
              { metric: "bugs", value: "3" },
              { metric: "vulnerabilities", value: "0" },
              { metric: "code_smells", value: "14" },
              { metric: "security_hotspots", value: "2" },
              { metric: "coverage", value: "61.5" },
              { metric: "uncovered_lines", value: "120" },
              { metric: "ncloc", value: "2400" },
            ],
          },
        },
        "/api/issues/search": {
          issues: [
            {
              key: "AX-1",
              rule: "typescript:S3776",
              severity: "MAJOR",
              type: "CODE_SMELL",
              component: "Sarthakpatil23_target:src/parser.ts",
              line: 42,
              message: "Refactor this function to reduce its Cognitive Complexity",
              effort: "15min",
            },
          ],
        },
        "/api/hotspots/search": {
          hotspots: [
            {
              key: "HS-1",
              securityCategory: "weak-cryptography",
              vulnerabilityProbability: "HIGH",
              component: "Sarthakpatil23_target:src/auth/hash.ts",
              line: 12,
              message: "Make sure this weak hash algorithm is not used",
              status: "TO_REVIEW",
            },
          ],
        },
        "/api/measures/component_tree": {
          components: [
            {
              key: "Sarthakpatil23_target:src/utils/big.ts",
              path: "src/utils/big.ts",
              measures: [
                { metric: "coverage", value: "20.0" },
                { metric: "uncovered_lines", value: "40" },
                { metric: "uncovered_conditions", value: "8" },
                { metric: "ncloc", value: "50" },
              ],
            },
            {
              key: "Sarthakpatil23_target:src/types.d.ts",
              path: "src/types.d.ts",
              measures: [
                { metric: "coverage", value: "0" },
                { metric: "uncovered_lines", value: "30" },
                { metric: "ncloc", value: "30" },
              ],
            },
          ],
        },
        "/api/ce/task": {
          task: { status: "SUCCESS", analysisId: "AN-99" },
        },
      }),
    });

    const snapshot = await client.getProjectSnapshot();
    expect(snapshot.qualityGateStatus).toBe("OK");
    expect(snapshot.bugs).toBe(3);
    expect(snapshot.coveragePct).toBe(61.5);

    const issues = await client.searchOpenIssues();
    expect(issues).toHaveLength(1);
    expect(issues[0]?.filePath).toBe("src/parser.ts");

    const hotspots = await client.searchOpenHotspots();
    expect(hotspots).toHaveLength(1);
    expect(hotspots[0]?.filePath).toBe("src/auth/hash.ts");

    const tree = await client.getUncoveredFiles();
    const candidates = selectCoverageCandidatesFromSonar(tree);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.filePath).toBe("src/utils/big.ts");

    const ce = await client.pollCeTask("CE-1", { pollIntervalMs: 1 });
    expect(ce).toEqual({ status: "SUCCESS", analysisId: "AN-99" });
  });

  it("parses LCOV records, filters candidates, and computes strict deltas", () => {
    const lcovBefore = [
      "SF:/repo/src/calc.ts",
      ...Array.from({ length: 20 }, (_, i) => `DA:${i + 1},${i < 5 ? 1 : 0}`),
      "end_of_record",
    ].join("\n");
    const lcovAfter = [
      "SF:/repo/src/calc.ts",
      ...Array.from({ length: 20 }, (_, i) => `DA:${i + 1},${i < 15 ? 1 : 0}`),
      "end_of_record",
    ].join("\n");

    const beforeMap = parseLcovContent(lcovBefore, "/repo");
    const afterMap = parseLcovContent(lcovAfter, "/repo");

    const candidates = selectCoverageCandidatesFromLcov(beforeMap);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.uncoveredLineCount).toBe(15);

    const delta = computeCoverageDelta(beforeMap, afterMap, "src/calc.ts");
    expect(delta.beforePct).toBe(25);
    expect(delta.afterPct).toBe(75);
    expect(delta.deltaPct).toBe(50);
    expect(delta.improved).toBe(true);
  });
});
