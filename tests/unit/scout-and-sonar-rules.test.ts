import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { afterEach, describe, expect, it } from "vitest";
import { filterDocMismatchesWithScoutCritic, runScoutAgent } from "../../src/agents/scout.js";
import type { DocDriftMismatch } from "../../src/engines/doc-drift-analyzer.js";
import { SonarQubeClient } from "../../src/engines/sonarqube-client.js";
import { extractRunOutputText, parseJsonObjectFromText } from "../../src/omega/json-utils.js";
import type { OmegaModelBundle } from "../../src/omega/models.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { StateRepository } from "../../src/state/repository.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockModelBundle(replyText: string): OmegaModelBundle {
  const provider: ModelProvider = {
    id: "omega-fast",
    supports: ["text"],
    async generate() {
      return {
        content: replyText,
        usage: { inputTokens: 120, outputTokens: 45, totalTokens: 165 },
      };
    },
  };
  return {
    primaryId: "omega-fast",
    fastId: "omega-fast",
    providers: [provider],
    configuredRoutes: [{ id: "omega-fast", model: "mock-fast", baseUrl: "http://mock" }],
  };
}

describe("U1: SonarQube Rule Enrichment & Omega ScoutCritic", () => {
  it("fetches, strips HTML, and caches SonarQube rule details", async () => {
    let fetchCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      fetchCalls += 1;
      const url = String(input);
      expect(url).toContain("/api/rules/show");
      return new Response(
        JSON.stringify({
          rule: {
            key: "typescript:S1854",
            name: "Unused assignments should be removed",
            severity: "MAJOR",
            type: "CODE_SMELL",
            lang: "ts",
            htmlDesc: "<p>A dead store happens when a local variable is assigned a value that is not read.</p>",
            sysTags: ["cwe", "unused"],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const client = new SonarQubeClient({
      token: "test-token",
      organization: "test-org",
      projectKey: "test-proj",
      fetchImpl: mockFetch,
    });

    const first = await client.getRuleDetails("typescript:S1854");
    const second = await client.getRuleDetails("typescript:S1854");

    expect(fetchCalls).toBe(1);
    expect(first?.name).toBe("Unused assignments should be removed");
    expect(first?.summaryMarkdown).toContain("dead store happens");
    expect(second).toEqual(first);
  });

  it("drops false-positive doc drift candidates via Omega ScoutCritic and logs FALSE_POSITIVE_DROPPED", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u1-critic-"));
    tempDirs.push(dir);
    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));

      const candidates: DocDriftMismatch[] = [
        {
          dedupeKey: "k1",
          kind: "STALE_EXPORT_REFERENCE",
          symbol: "FakeTutorialDecorator",
          docFile: "README.md",
          docLine: 12,
          docSnippet: "import { FakeTutorialDecorator } from './FakeTutorialDecorator';",
          docContext: "11: // Create your own decorator\n12: import { FakeTutorialDecorator } from './FakeTutorialDecorator';",
          codeFile: null,
          codeLine: null,
          codeSnippet: "Exported symbols: validate",
          message: "Not exported",
        },
        {
          dedupeKey: "k2",
          kind: "STALE_NPM_SCRIPT",
          symbol: "lint:old",
          docFile: "README.md",
          docLine: 24,
          docSnippet: "npm run lint:old",
          docContext: "24: Run `npm run lint:old` to lint.",
          codeFile: "package.json",
          codeLine: null,
          codeSnippet: "Available scripts: build, test",
          message: "Missing script",
        },
      ];

      const bundle = createMockModelBundle(
        JSON.stringify({
          decisions: [
            { index: 0, valid: false, reason: "Tutorial custom decorator example" },
            { index: 1, valid: true, reason: "References non-existent package.json script" },
          ],
        }),
      );

      const res = await filterDocMismatchesWithScoutCritic({
        shiftId: shift.shift_id,
        mismatches: candidates,
        modelBundle: bundle,
        eventLogger,
      });

      expect(res.verified).toHaveLength(1);
      expect(res.verified[0]?.symbol).toBe("lint:old");
      expect(res.dropped).toHaveLength(1);
      expect(res.dropped[0]?.mismatch.symbol).toBe("FakeTutorialDecorator");

      const events = eventLogger.listEvents(shift.shift_id);
      expect(events.some((e) => e.eventType === "FALSE_POSITIVE_DROPPED")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("enriches Sonar issues with ruleName & ruleSummary and interleaves all 3 pillars", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u1-scout-"));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo-lib", scripts: { test: "vitest" } }),
    );
    fs.writeFileSync(path.join(dir, "src/math.ts"), "export function add(a: number, b: number) { return a + b; }\n");
    fs.writeFileSync(path.join(dir, "README.md"), "# Demo\nRun `npm run old-script`.\n");

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/demo.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "demo",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));

      const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.includes("/api/issues/search")) {
          return new Response(
            JSON.stringify({
              issues: [
                {
                  key: "ISSUE-1",
                  rule: "typescript:S1854",
                  severity: "MAJOR",
                  type: "BUG",
                  component: "demo:src/math.ts",
                  line: 1,
                  message: "Remove useless assignment",
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/hotspots/search")) {
          return new Response(JSON.stringify({ hotspots: [] }), { status: 200 });
        }
        if (url.includes("/api/measures/component_tree")) {
          return new Response(
            JSON.stringify({
              components: [
                {
                  key: "demo:src/math.ts",
                  path: "src/math.ts",
                  measures: [
                    { metric: "coverage", value: "20" },
                    { metric: "uncovered_lines", value: "12" },
                    { metric: "ncloc", value: "20" },
                  ],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/api/rules/show")) {
          return new Response(
            JSON.stringify({
              rule: {
                key: "typescript:S1854",
                name: "Unused assignments should be removed",
                severity: "MAJOR",
                type: "BUG",
                mdDesc: "Avoid dead stores.",
              },
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      };

      const sonarClient = new SonarQubeClient({
        token: "t",
        organization: "org",
        projectKey: "demo",
        fetchImpl: mockFetch,
      });

      const bundle = createMockModelBundle(
        JSON.stringify({ decisions: [{ index: 0, valid: true, reason: "Missing npm script" }] }),
      );

      const out = await runScoutAgent({
        shiftId: shift.shift_id,
        repoRoot: dir,
        sonarClient,
        modelBundle: bundle,
        repository: repo,
        eventLogger,
      });

      expect(out.discoveredCount).toBe(3);
      expect(out.countsByPillar).toEqual({ quality: 1, coverage: 1, docs: 1 });
      expect(out.falsePositivesDroppedCount).toBe(0);

      const tasks = repo.getShiftSnapshot(shift.shift_id).tasks;
      const qualityTask = tasks.find((t) => t.pillar === "quality");
      const evidence = JSON.parse(qualityTask?.evidence_json ?? "{}") as Record<string, unknown>;
      expect(evidence.ruleName).toBe("Unused assignments should be removed");
      expect(evidence.ruleSummary).toContain("Avoid dead stores");
    } finally {
      db.close();
    }
  });

  it("extracts text from ContentPart[] and parses fenced JSON objects with escaped quotes", () => {
    expect(extractRunOutputText(["hello", { text: "world" }, { ignored: true }])).toBe("hello\nworld\n");
    expect(extractRunOutputText(null)).toBe("");

    const fenced = 'Here is the JSON:\n```json\n{"ok":true,"note":"escaped \\"quote\\" {brace}"}\n```\nDone.';
    expect(parseJsonObjectFromText<{ ok: boolean; note: string }>(fenced)).toEqual({
      ok: true,
      note: 'escaped "quote" {brace}',
    });
    expect(parseJsonObjectFromText("no json here")).toBeNull();
    expect(parseJsonObjectFromText("   ")).toBeNull();
  });
});
