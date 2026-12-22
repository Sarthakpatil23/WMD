import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import {
  runReporterAgent,
  synthesizeExecutiveBriefWithOmega,
  type MorningReportPayload,
} from "../../src/agents/reporter.js";
import type { OmegaModelBundle } from "../../src/omega/models.js";
import {
  loadMorningReportTemplate,
  renderMorningStandupHtml,
  resolveMorningReportTemplatePath,
} from "../../src/report/html-renderer.js";
import { MorningReportSchema } from "../../src/report/schema.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { StateRepository } from "../../src/state/repository.js";

function buildFixtureReport(): MorningReportPayload {
  return {
    schemaVersion: "1.0",
    generatedAt: "2026-12-22T01:00:00.000Z",
    shift: {
      shiftId: "11111111-2222-4333-8444-555555555555",
      repoPath: "/home/sarthak/driftzero-target",
      repoRemoteUrl: "https://github.com/Sarthakpatil23/sample-target.git",
      sonarOrg: "sarthakpatil23",
      sonarProjectKey: "Sarthakpatil23_sample-target",
      status: "COMPLETED",
      startedAt: "2026-12-21T18:30:00.000Z",
      endedAt: "2026-12-22T00:50:00.000Z",
      durationMinutes: 380,
      crashRecoveryCount: 1,
      executiveBrief:
        "Resolved 14 quality smells, hardened coverage across 6 files, reconciled 4 doc mismatches, and safely escalated 2 security hotspots.",
    },
    counts: {
      totalTasks: 4,
      greenReadyPrs: 1,
      yellowDraftPrs: 1,
      redEscalations: 1,
      skippedBlocked: 1,
      pendingRemaining: 0,
    },
    telemetry: {
      falsePositivesDropped: 3,
      criticApprovals: 2,
      criticVetoes: 1,
      averageCriticScore: 8.8,
      memoryPromotions: 2,
      crewStats: [
        {
          agentName: "ScoutAgent",
          role: "Discovery & False-Positive Critic",
          runs: 1,
          passes: 4,
          vetoesOrFailures: 3,
          fallbacks: 0,
          tokens: 1200,
          avgLatencyMs: 650,
        },
        {
          agentName: "VerifierAgent",
          role: "5-Stage Gate + Cross-Model Critic",
          runs: 3,
          passes: 2,
          vetoesOrFailures: 1,
          fallbacks: 0,
          tokens: 3400,
          avgLatencyMs: 1120,
        },
      ],
    },
    baselineMetrics: {
      qualityGateStatus: "OK",
      bugs: 4,
      codeSmells: 22,
      coveragePct: 58.2,
    },
    finalMetrics: {
      qualityGateStatus: "OK",
      bugs: 2,
      codeSmells: 10,
      coveragePct: 65.6,
    },
    economics: {
      budgetCapUsd: 5.0,
      actualOutOfPocketUsd: 0,
      listPriceEquivalentUsd: 0.42,
      costPerVerifiedFixUsd: 0.21,
      totalInputTokens: 640_000,
      totalOutputTokens: 38_000,
      byPillar: {
        quality: { tasks: 2, tokens: 350_000, costUsd: 0.22 },
        coverage: { tasks: 1, tokens: 210_000, costUsd: 0.14 },
        docs: { tasks: 1, tokens: 118_000, costUsd: 0.06 },
      },
      byModel: {
        "qwen/qwen4-35b-a3b-uncensored": { calls: 12, tokens: 560_000, costUsd: 0.34, fallbacks: 0 },
        "gemini-3-flash-preview": { calls: 6, tokens: 118_000, costUsd: 0.08, fallbacks: 1 },
      },
    },
    tasks: [
      {
        task_id: "dz-q-0001",
        shift_id: "11111111-2222-4333-8444-555555555555",
        dedupe_key: "a".repeat(64),
        pillar: "quality",
        title: "Refactor complex parser </script><script>alert(1)</script>",
        status: "COMPLETED",
        risk_score: 20,
        risk_tier: "TIER_1_GREEN",
        risk_factors_json: null,
        target_files_json: JSON.stringify(["src/parser.ts"]),
        allowed_paths_json: JSON.stringify(["src/parser.ts"]),
        max_diff_lines: 150,
        sonar_key: "AX-1",
        sonar_rule: "typescript:S3776",
        sonar_severity: "MAJOR",
        sonar_type: "CODE_SMELL",
        evidence_json: "{}",
        priority_score: 80,
        attempt_count: 1,
        max_attempts: 2,
        branch_name: "driftzero/quality/dz-q-0001",
        worktree_path: null,
        commit_sha: "abc123",
        pr_number: 42,
        pr_url: "https://github.com/Sarthakpatil23/sample-target/pull/42",
        pr_is_draft: 0,
        escalation_json: null,
        last_error: null,
        created_at: "2026-12-21T18:35:00.000Z",
        updated_at: "2026-12-21T18:45:00.000Z",
        completed_at: "2026-12-21T18:45:00.000Z",
      },
    ],
    attempts: [
      {
        attempt_id: "att-1",
        task_id: "dz-q-0001",
        shift_id: "11111111-2222-4333-8444-555555555555",
        attempt_number: 1,
        provider_used: "inferway",
        model_used: "qwen/qwen4-35b-a3b-uncensored",
        tirion_session_id: "sess-1",
        exit_code: 0,
        duration_ms: 42000,
        input_tokens: 18000,
        output_tokens: 900,
        estimated_cost_usd: 0.01,
        diff_insertions: 6,
        diff_deletions: 2,
        verdict_passed: 1,
        failed_stage: null,
        diagnostics_json: null,
        critic_score: 9,
        critic_verdict: "Clean cognitive complexity reduction with preserved behavior.",
        diff_text: "--- a/src/parser.ts\n+++ b/src/parser.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n",
        started_at: "2026-12-21T18:36:00.000Z",
        ended_at: "2026-12-21T18:37:00.000Z",
      },
    ],
    timeline: [
      {
        eventId: 1,
        timestamp: "2026-12-21T18:30:00.000Z",
        offsetMinutes: 0,
        eventType: "SHIFT_STARTED",
        agentName: "Pipeline",
        taskId: null,
        payload: {},
      },
      {
        eventId: 2,
        timestamp: "2026-12-21T19:45:00.000Z",
        offsetMinutes: 75,
        eventType: "CRASH_RECOVERED",
        agentName: "CrashRecovery",
        taskId: "dz-q-0001",
        payload: { previousPid: 4412, worktreesPruned: 1 },
      },
      {
        eventId: 3,
        timestamp: "2026-12-21T20:05:00.000Z",
        offsetMinutes: 95,
        eventType: "PR_OPENED",
        agentName: "PublisherAgent",
        taskId: "dz-q-0001",
        payload: { prNumber: 42 },
      },
    ],
  };
}

describe("Morning Standup Dashboard HTML Renderer & Schema", () => {
  it("loads the standalone editable HTML template with data hydration markers", () => {
    const templatePath = resolveMorningReportTemplatePath();
    expect(fs.existsSync(templatePath)).toBe(true);
    const template = loadMorningReportTemplate();
    expect(template).toContain("<!-- LARK:DATA:START -->");
    expect(template).toContain("<!-- LARK:DATA:END -->");
    expect(template).toContain('id="lark-data"');
    expect(template).not.toMatch(/<script[^>]+src=/i);
    expect(template).not.toMatch(/<link[^>]+href=["']https?:/i);
  });

  it("validates payload schema and renders standalone offline HTML with zero external CDNs", () => {
    const report = buildFixtureReport();
    expect(() => MorningReportSchema.parse(report)).not.toThrow();

    const html = renderMorningStandupHtml(report);

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<title>Lark · Morning Report (11111111)</title>");
    expect(html).toContain("6h 20m");
    expect(html).toContain("Ready PRs: 1, Draft PRs: 1, Escalated: 1.");
    expect(html).not.toContain("skipped-disclosure");
    expect(html).not.toContain("\u2014");
    expect(html).toContain('id="lark-data"');
    expect(html).toContain('id="hero-headline"');
    expect(html).toContain('id="attention-section"');
    expect(html).toContain('id="ready-section"');
    expect(html).toContain('data-ready-view="grouped"');
    expect(html).toContain('data-hood-tab="models"');
    expect(html).toContain('data-hood-tab="agents"');
    expect(html).toContain('data-hood-tab="health"');
    expect(html).toContain('data-hood-tab="timeline"');
    expect(html).toContain("qwen/qwen4-35b-a3b-uncensored");
    expect(html).toContain("gemini-3-flash-preview");

    // Zero external script or stylesheet CDNs (100% offline standalone)
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);

    // XSS safety: embedded JSON must escape </script> so attacker title cannot break script tag
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script\\u003e");

    // Embedded payload integrity for client hydration (crew, critic, timeline) — raw diffs omitted (linked on GitHub PR)
    expect(html).toContain("ScoutAgent");
    expect(html).toContain("VerifierAgent");
    expect(html).toContain("CRASH_RECOVERED");
    expect(html).toContain("Clean cognitive complexity reduction");
    expect(html).not.toContain("--- a/src/parser.ts");
    expect(html).not.toContain("Verified diff");
  });

  it("synthesizes executive standup brief via Omega StandupSynthesizer and populates crew telemetry", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-u5-rep-"));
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
      const ledger = new TokenBudgetLedger(db);
      eventLogger.append({
        shiftId: shift.shift_id,
        eventType: "FALSE_POSITIVE_DROPPED",
        agentName: "ScoutAgent",
        payload: { symbol: "TutorialImport" },
      });

      const mockProvider: ModelProvider = {
        id: "omega-fast",
        supports: ["text"],
        async generate() {
          return {
            content:
              "Shipped 2 verified PRs averaging 9/10 Critic score while filtering 1 false positive. Review Yellow PR #4 first. Zero out-of-pocket spend across 1 crash recovery.",
            usage: { inputTokens: 210, outputTokens: 38, totalTokens: 248 },
          };
        },
      };
      const bundle: OmegaModelBundle = {
        primaryId: "omega-fast",
        fastId: "omega-fast",
        providers: [mockProvider],
        configuredRoutes: [{ id: "omega-fast", model: "gemini-3.5-flash-lite", baseUrl: "http://mock" }],
      };

      const brief = await synthesizeExecutiveBriefWithOmega({
        shiftId: shift.shift_id,
        repository: repo,
        ledger,
        eventLogger,
        modelBundle: bundle,
      });
      expect(brief).toContain("Shipped 2 verified PRs");

      const report = runReporterAgent({
        shiftId: shift.shift_id,
        runsRootDir: path.join(dir, "runs"),
        repository: repo,
        ledger,
        eventLogger,
        htmlRenderer: renderMorningStandupHtml,
        executiveBriefOverride: brief,
      });
      expect(report.payload.telemetry?.falsePositivesDropped).toBe(1);
      expect(report.payload.telemetry?.crewStats.length).toBe(7);
      expect(report.artifacts.htmlPath).not.toBeNull();
      expect(fs.existsSync(report.artifacts.htmlPath!)).toBe(true);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
