import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MorningReportPayload } from "../../src/agents/reporter.js";
import { loadEnv } from "../../src/config/env.js";
import { redactSecrets } from "../../src/config/policy.js";
import {
  buildSlackShiftPayload,
  maskSlackWebhookUrl,
  notifyShiftCompletionViaSlack,
  sendSlackBotMessage,
  sendSlackWebhookMessage,
  type SlackFetchLike,
} from "../../src/notify/slack.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { StateRepository } from "../../src/state/repository.js";

function buildPayload(shiftId = "8e7e1836-7087-46f3-8d33-65d2c29ca26f"): MorningReportPayload {
  return {
    schemaVersion: "1.0",
    generatedAt: "2026-12-22T06:00:00.000Z",
    shift: {
      shiftId,
      repoPath: "/home/sarthak/WMD/.lark/repos/Sarthakpatil23__Odoo-Hackathon",
      repoRemoteUrl: "https://github.com/Sarthakpatil23/Odoo-Hackathon.git",
      sonarOrg: "sarthakpatil23",
      sonarProjectKey: "Sarthakpatil23_Odoo-Hackathon",
      status: "COMPLETED",
      startedAt: "2026-12-22T00:00:00.000Z",
      endedAt: "2026-12-22T01:29:00.000Z",
      durationMinutes: 89,
      crashRecoveryCount: 1,
      executiveBrief:
        "Shipped 1 verified PR and safely held 1 high-risk auth finding untouched.",
    },
    counts: {
      totalTasks: 3,
      greenReadyPrs: 1,
      yellowDraftPrs: 0,
      redEscalations: 1,
      skippedBlocked: 1,
      pendingRemaining: 0,
    },
    telemetry: {
      falsePositivesDropped: 2,
      criticApprovals: 1,
      criticVetoes: 0,
      averageCriticScore: 9.2,
      memoryPromotions: 1,
      crewStats: [],
    },
    baselineMetrics: null,
    finalMetrics: null,
    economics: {
      budgetCapUsd: 5,
      actualOutOfPocketUsd: 0,
      listPriceEquivalentUsd: 0.24,
      costPerVerifiedFixUsd: 0.24,
      totalInputTokens: 1_200_000,
      totalOutputTokens: 110_000,
      byPillar: {
        quality: { tasks: 3, tokens: 1_310_000, costUsd: 0.24 },
        coverage: { tasks: 0, tokens: 0, costUsd: 0 },
        docs: { tasks: 0, tokens: 0, costUsd: 0 },
      },
      byModel: {},
    },
    tasks: [
      {
        task_id: "dz-q-1",
        shift_id: shiftId,
        dedupe_key: "a".repeat(64),
        pillar: "quality",
        title: "Fix accessible div",
        status: "COMPLETED",
        risk_score: 25,
        risk_tier: "TIER_1_GREEN",
        risk_factors_json: null,
        target_files_json: JSON.stringify(["client/src/pages/Reports.jsx"]),
        allowed_paths_json: JSON.stringify(["client/src/pages/Reports.jsx"]),
        max_diff_lines: 150,
        sonar_key: "k1",
        sonar_rule: "javascript:S6848",
        sonar_severity: "MAJOR",
        sonar_type: "CODE_SMELL",
        evidence_json: "{}",
        priority_score: 80,
        attempt_count: 1,
        max_attempts: 2,
        branch_name: "lark/quality/dz-q-1",
        worktree_path: null,
        commit_sha: "abc",
        pr_number: 7,
        pr_url: "https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/7",
        pr_is_draft: 0,
        escalation_json: null,
        last_error: null,
        created_at: "2026-12-22T00:05:00.000Z",
        updated_at: "2026-12-22T00:10:00.000Z",
        completed_at: "2026-12-22T00:10:00.000Z",
      },
      {
        task_id: "dz-q-red",
        shift_id: shiftId,
        dedupe_key: "b".repeat(64),
        pillar: "quality",
        title: "Unhandled floating promise in AuthContext",
        status: "ESCALATED_RED",
        risk_score: 80,
        risk_tier: "TIER_3_RED",
        risk_factors_json: null,
        target_files_json: JSON.stringify(["client/src/context/AuthContext.jsx"]),
        allowed_paths_json: "[]",
        max_diff_lines: 0,
        sonar_key: "k2",
        sonar_rule: "javascript:S9383",
        sonar_severity: "MAJOR",
        sonar_type: "BUG",
        evidence_json: "{}",
        priority_score: 92,
        attempt_count: 0,
        max_attempts: 2,
        branch_name: null,
        worktree_path: null,
        commit_sha: null,
        pr_number: null,
        pr_url: null,
        pr_is_draft: 0,
        escalation_json: "{}",
        last_error: null,
        created_at: "2026-12-22T00:05:00.000Z",
        updated_at: "2026-12-22T00:06:00.000Z",
        completed_at: "2026-12-22T00:06:00.000Z",
      },
    ],
    attempts: [],
    timeline: [],
  };
}

describe("Slack Block Kit Notifier", () => {
  it("redacts Slack webhook URLs and bot tokens in logs and masks webhook URLs", () => {
    const slackWebhookBase = "https://hooks.slack.com" + "/services/";
    const sampleWebhook = `${slackWebhookBase}T0CUWEV2Q/${"B01234567"}/${"AbCdEfGhIjKlMnOpQrStUvWx"}`;
    expect(maskSlackWebhookUrl(sampleWebhook)).toBe(`${slackWebhookBase}T0CUWEV2Q/••••/AbCd••••`);

    const redactedWebhook = redactSecrets(`failed calling ${sampleWebhook}`);
    expect(redactedWebhook).not.toContain("AbCdEfGhIjKlMnOpQrStUvWx");
    expect(redactedWebhook).toContain("[REDACTED:slack_webhook]");

    const sampleBotToken = ["xoxb", "111111111", "222222222", "AbCdEfGhIjKlMnOpQr"].join("-");
    const redactedToken = redactSecrets(`token ${sampleBotToken}`);
    expect(redactedToken).not.toContain("AbCdEfGhIjKlMnOpQr");
    expect(redactedToken).toContain("[REDACTED:slack_token]");
  });

  it("builds a minimal, file-grouped Slack Block Kit morning briefing from template", () => {
    const built = buildSlackShiftPayload(buildPayload(), {
      reportUrl: "https://sarthakpatil23.github.io/WMD/reports/8e7e1836/",
    });

    expect(built.text).toBe("Lark · Sarthakpatil23/Odoo-Hackathon — 1 PR ready to merge, 1 held for your eyes.");
    const serialized = JSON.stringify(built.blocks);
    expect(serialized).toContain("1 PR ready to merge, 1 held for your eyes.");
    expect(serialized).toContain("*Ready to merge (1)* — `Reports.jsx`");
    expect(serialized).toContain("*Held for your eyes (1)* — `AuthContext.jsx`");
    expect(serialized).toContain("Open Morning Briefing ↗");
    expect(serialized).toContain("https://sarthakpatil23.github.io/WMD/reports/8e7e1836/");
    expect(serialized).toContain("$0.00 spent  ·  main untouched");
    // No noisy raw rule codes or local filesystem paths in Slack
    expect(serialized).not.toContain("javascript:S9383");
    expect(serialized).not.toContain("/home/sarthak");
  });

  it("supports both Incoming Webhook and Bot API transports with safe error handling", async () => {
    const webhookUrl = ["https://hooks.slack.com", "services", "T123456", "B789012", "SecretTokenValue12345"].join("/");
    const built = buildSlackShiftPayload(buildPayload());

    const okWebhookFetch: SlackFetchLike = async () => new Response("ok", { status: 200 });
    const whOk = await sendSlackWebhookMessage({
      webhookUrl,
      payload: built,
      fetchImpl: okWebhookFetch,
    });
    expect(whOk).toEqual({ ok: true, transport: "webhook", httpStatus: 200 });

    const errWebhookFetch: SlackFetchLike = async () => {
      throw new Error(`timeout posting to ${webhookUrl}`);
    };
    const whErr = await sendSlackWebhookMessage({
      webhookUrl,
      payload: built,
      fetchImpl: errWebhookFetch,
    });
    expect(whErr.ok).toBe(false);
    expect(whErr.error).not.toContain("SecretTokenValue12345");

    const fakeBotToken = ["xoxb", "test", "token", "1234567890"].join("-");
    const botOkFetch: SlackFetchLike = async (_url, init) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe(`Bearer ${fakeBotToken}`);
      return new Response(JSON.stringify({ ok: true, ts: "1700000000.000100" }), { status: 200 });
    };
    const botOk = await sendSlackBotMessage({
      botToken: fakeBotToken,
      channelId: "C01234567",
      payload: built,
      fetchImpl: botOkFetch,
    });
    expect(botOk.ok).toBe(true);
    expect(botOk.transport).toBe("bot_api");

    const botErrFetch: SlackFetchLike = async () =>
      new Response(JSON.stringify({ ok: false, error: "missing_scope" }), { status: 200 });
    const botErr = await sendSlackBotMessage({
      botToken: fakeBotToken,
      channelId: "C01234567",
      payload: built,
      fetchImpl: botErrFetch,
    });
    expect(botErr.ok).toBe(false);
    expect(botErr.error).toBe("missing_scope");
  });

  it("enforces idempotency via ShiftEventLogger and parses SLACK_* env vars", async () => {
    const envWebhook = ["https://hooks.slack.com", "services", "T12345", "B67890", "AbCdEfGhIjKlMnOpQr"].join("/");
    const parsedEnv = loadEnv({
      source: {
        SLACK_WEBHOOK_URL: envWebhook,
      },
    });
    expect(parsedEnv.slackNotifyEnabled).toBe(true);
    expect(parsedEnv.slackWebhookUrl).toContain("hooks.slack.com");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-slack-"));
    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/Odoo-Hackathon.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "proj",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));
      const payload = buildPayload(shift.shift_id);

      let postCount = 0;
      const mockFetch: SlackFetchLike = async () => {
        postCount += 1;
        return new Response("ok", { status: 200 });
      };

      const first = await notifyShiftCompletionViaSlack({
        payload,
        env: parsedEnv,
        eventLogger,
        fetchImpl: mockFetch,
      });
      expect(first.status).toBe("sent");
      expect(postCount).toBe(1);
      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "SLACK_NOTIFIED")).toBe(true);

      const second = await notifyShiftCompletionViaSlack({
        payload,
        env: parsedEnv,
        eventLogger,
        fetchImpl: mockFetch,
      });
      expect(second.status).toBe("skipped");
      expect(postCount).toBe(1);

      const forced = await notifyShiftCompletionViaSlack({
        payload,
        env: parsedEnv,
        eventLogger,
        force: true,
        fetchImpl: mockFetch,
      });
      expect(forced.status).toBe("sent");
      expect(postCount).toBe(2);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
