import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { countFileCallers, scoreTaskRisk } from "../../src/engines/risk-engine.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Blast-Radius Risk Engine", () => {
  it("routes safe docs, coverage, and isolated minor code smells to TIER_1_GREEN", () => {
    const docRisk = scoreTaskRisk({
      pillar: "docs",
      targetFiles: ["README.md"],
    });
    expect(docRisk.tier).toBe("TIER_1_GREEN");
    expect(docRisk.score).toBe(5);
    expect(docRisk.maxDiffLines).toBe(150);

    const smellRisk = scoreTaskRisk({
      pillar: "quality",
      targetFiles: ["src/formatters/date.ts"],
      sonarType: "CODE_SMELL",
      sonarSeverity: "MAJOR",
      callerCount: 2,
    });
    expect(smellRisk.score).toBe(30);
    expect(smellRisk.tier).toBe("TIER_1_GREEN");
    expect(smellRisk.allowedPaths).toEqual(["src/formatters/date.ts"]);
  });

  it("routes logic bugs and multi-file edits to TIER_2_YELLOW", () => {
    const bugRisk = scoreTaskRisk({
      pillar: "quality",
      targetFiles: ["src/parser/query.ts"],
      sonarType: "BUG",
      sonarSeverity: "MAJOR",
      callerCount: 5,
    });
    // 35 (bug) + 15 (MAJOR) + 15 (4-10 callers) = 65 -> TIER_2_YELLOW
    expect(bugRisk.score).toBe(65);
    expect(bugRisk.tier).toBe("TIER_2_YELLOW");
    expect(bugRisk.maxDiffLines).toBe(250);
  });

  it("enforces hard redlines (score 100, TIER_3_RED, maxDiffLines 0) for hotspots and auth/billing/config paths", () => {
    const hotspot = scoreTaskRisk({
      pillar: "quality",
      targetFiles: ["src/utils/hash.ts"],
      sonarType: "SECURITY_HOTSPOT",
      sonarSeverity: "CRITICAL",
    });
    expect(hotspot.score).toBe(100);
    expect(hotspot.tier).toBe("TIER_3_RED");
    expect(hotspot.maxDiffLines).toBe(0);
    expect(hotspot.allowedPaths).toEqual([]);
    expect(hotspot.hardRedlineReason).toContain("SECURITY_HOTSPOT");

    const authEdit = scoreTaskRisk({
      pillar: "quality",
      targetFiles: ["src/auth/jwt-verifier.ts"],
      sonarType: "CODE_SMELL",
      sonarSeverity: "MINOR",
    });
    expect(authEdit.tier).toBe("TIER_3_RED");
    expect(authEdit.hardRedlineReason).toContain("src/auth/jwt-verifier.ts");

    const sonarCfg = scoreTaskRisk({
      pillar: "docs",
      targetFiles: ["sonar-project.properties"],
    });
    expect(sonarCfg.tier).toBe("TIER_3_RED");
  });

  it("escalates to TIER_3_RED when cumulative blast radius + prior failure penalty reaches >= 70", () => {
    const risky = scoreTaskRisk({
      pillar: "quality",
      targetFiles: ["src/core/shared.ts"],
      sonarType: "BUG",
      sonarSeverity: "CRITICAL",
      callerCount: 14,
      priorFailuresOnTarget: 1,
    });
    expect(risky.score).toBe(100);
    expect(risky.tier).toBe("TIER_3_RED");
  });

  it("counts direct relative ESM/CJS callers accurately", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-callers-"));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "src/utils"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/utils/math.ts"), "export const add = (a: number, b: number) => a + b;\n");
    fs.writeFileSync(path.join(root, "src/a.ts"), 'import { add } from "./utils/math.js";\nexport const x = add(1, 2);\n');
    fs.writeFileSync(path.join(root, "src/b.ts"), 'const { add } = require("./utils/math");\nmodule.exports = add(2, 3);\n');
    fs.writeFileSync(path.join(root, "src/c.ts"), 'export const unrelated = 42;\n');

    expect(countFileCallers(root, "src/utils/math.ts")).toBe(2);
  });
});
