import { describe, expect, it } from "vitest";
import type { MorningReportPayload } from "../../src/agents/reporter.js";
import { renderMorningStandupHtml } from "../../src/report/html-renderer.js";
import { MorningReportSchema } from "../../src/report/schema.js";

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
    attempts: [],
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
  it("validates payload schema and renders standalone offline HTML with zero external CDNs", () => {
    const report = buildFixtureReport();
    expect(() => MorningReportSchema.parse(report)).not.toThrow();

    const html = renderMorningStandupHtml(report);

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("DRIFTZERO · Morning Standup Dashboard");
    expect(html).toContain("DURATION: 6h 20m");
    expect(html).toContain("CRASH RECOVERIES: 1");
    expect(html).toContain("Green · Ready to Merge (1)");
    expect(html).toContain("Yellow · Draft PRs (1)");
    expect(html).toContain("Red · Untouched Escalations (1)");
    expect(html).toContain("Skipped / Blocked (1)");
    expect(html).toContain("CRASH_RECOVERED @ 75m");
    expect(html).toContain("Cost / Verified Fix: $0.2100");
    expect(html).toContain("qwen/qwen4-35b-a3b-uncensored");
    expect(html).toContain("gemini-3-flash-preview");

    // Zero external script or stylesheet CDNs (100% offline standalone)
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);

    // XSS safety: embedded JSON must escape </script> so attacker title cannot break script tag
    expect(html).not.toContain("</script><script>alert(1)</script>");
    expect(html).toContain("\\u003c/script\\u003e");
  });
});
