import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MorningReportPayload } from "../../src/agents/reporter.js";
import { parseCliArgs } from "../../src/cli.js";
import { loadEnv } from "../../src/config/env.js";
import { redactSecrets } from "../../src/config/policy.js";
import {
  formatWhatsAppShiftSummary,
  maskPhoneNumber,
  normalizeWhatsAppPhone,
  notifyShiftCompletionViaWhatsApp,
  sendCallMeBotWhatsAppMessage,
  type FetchLike,
} from "../../src/notify/whatsapp.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { StateRepository } from "../../src/state/repository.js";

function buildSamplePayload(shiftId = "8e7e1836-7087-46f3-8d33-65d2c29ca26f"): MorningReportPayload {
  return {
    schemaVersion: "1.0",
    generatedAt: "2026-12-22T06:00:00.000Z",
    shift: {
      shiftId,
      repoPath: "/home/sarthak/WMD/.driftzero/repos/Sarthakpatil23__Odoo-Hackathon",
      repoRemoteUrl: "https://github.com/Sarthakpatil23/Odoo-Hackathon.git",
      sonarOrg: "sarthakpatil23",
      sonarProjectKey: "Sarthakpatil23_Odoo-Hackathon",
      status: "COMPLETED",
      startedAt: "2026-12-22T00:00:00.000Z",
      endedAt: "2026-12-22T01:29:00.000Z",
      durationMinutes: 89,
      crashRecoveryCount: 1,
      executiveBrief:
        "Shipped 2 verified PRs averaging 9.0/10 critic score and safely escalated 1 auth floating promise.",
    },
    counts: {
      totalTasks: 5,
      greenReadyPrs: 2,
      yellowDraftPrs: 0,
      redEscalations: 1,
      skippedBlocked: 2,
      pendingRemaining: 0,
    },
    telemetry: {
      falsePositivesDropped: 1,
      criticApprovals: 2,
      criticVetoes: 1,
      averageCriticScore: 9.0,
      memoryPromotions: 2,
      crewStats: [],
    },
    baselineMetrics: null,
    finalMetrics: null,
    economics: {
      budgetCapUsd: 5,
      actualOutOfPocketUsd: 0,
      listPriceEquivalentUsd: 0.3752,
      costPerVerifiedFixUsd: 0.1876,
      totalInputTokens: 3_598_123,
      totalOutputTokens: 335_523,
      byPillar: {
        quality: { tasks: 5, tokens: 3_933_646, costUsd: 0.3752 },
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
        branch_name: "driftzero/quality/dz-q-1",
        worktree_path: null,
        commit_sha: "abc",
        pr_number: 1,
        pr_url: "https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/1",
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

describe("CallMeBot WhatsApp Notifier", () => {
  it("normalizes and masks international phone numbers and redacts apikeys", () => {
    expect(normalizeWhatsAppPhone(" +91 98765-43210 ")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("00919876543210")).toBe("+919876543210");
    expect(normalizeWhatsAppPhone("919876543210")).toBe("+919876543210");
    expect(maskPhoneNumber("+919876543210")).toBe("+91••••3210");

    const redacted = redactSecrets(
      "https://api.callmebot.com/whatsapp.php?phone=%2B919876543210&apikey=secret12345&text=hi",
    );
    expect(redacted).not.toContain("secret12345");
    expect(redacted).toContain("[REDACTED:callmebot_apikey]");
  });

  it("formats a concise WhatsApp summary with PR links, red escalations, and cost", () => {
    const payload = buildSamplePayload();
    const msg = formatWhatsAppShiftSummary(payload, {
      dashboardPath: "runs/8e7e1836/morning-report.html",
    });

    expect(msg).toContain("*Lark Morning Standup* · Sarthakpatil23/Odoo-Hackathon");
    expect(msg).toContain("1h 29m · 1 crash recovered");
    expect(msg).toContain("• *Ready PRs:* 2 (avg critic 9.0/10)");
    expect(msg).toContain("• *Escalated (untouched):* 1");
    expect(msg).toContain("$0.00 actual ($0.38 est · 3.93M tok)");
    expect(msg).toContain("Reports.jsx: #1 https://github.com/Sarthakpatil23/Odoo-Hackathon/pull/1");
    expect(msg).toContain("AuthContext.jsx (javascript:S9383)");
    expect(msg).toContain("Dashboard: runs/8e7e1836/morning-report.html");
  });

  it("sends properly encoded GET request to CallMeBot and detects body-level errors", async () => {
    const calls: string[] = [];
    const okFetch: FetchLike = async (url) => {
      calls.push(String(url));
      return new Response("<p>Message queued. You will receive it in a few seconds.</p>", {
        status: 200,
      });
    };

    const okRes = await sendCallMeBotWhatsAppMessage({
      phone: "+91 98765 43210",
      apiKey: "998877",
      text: "Hello *Lark*",
      fetchImpl: okFetch,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.httpStatus).toBe(200);
    expect(calls).toHaveLength(1);
    const parsedUrl = new URL(calls[0]!);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe("https://api.callmebot.com/whatsapp.php");
    expect(parsedUrl.searchParams.get("phone")).toBe("+919876543210");
    expect(parsedUrl.searchParams.get("apikey")).toBe("998877");
    expect(parsedUrl.searchParams.get("text")).toBe("Hello *Lark*");

    const badKeyFetch: FetchLike = async () =>
      new Response("APIKey is invalid. Please check your key.", { status: 200 });
    const badRes = await sendCallMeBotWhatsAppMessage({
      phone: "+919876543210",
      apiKey: "wrong",
      text: "ping",
      fetchImpl: badKeyFetch,
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.error).toContain("APIKey is invalid");

    const throwFetch: FetchLike = async () => {
      throw new Error("network failed on https://api.callmebot.com/whatsapp.php?apikey=supersecret99&phone=+1");
    };
    const errRes = await sendCallMeBotWhatsAppMessage({
      phone: "+919876543210",
      apiKey: "supersecret99",
      text: "ping",
      fetchImpl: throwFetch,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).not.toContain("supersecret99");
    expect(errRes.error).toContain("apikey=[REDACTED]");
  });

  it("enforces idempotency via ShiftEventLogger, supports dry-run, and parses CLI/env", async () => {
    expect(parseCliArgs(["report", "notify", "--dry-run"])).toEqual({
      command: "report:notify",
      flags: { "dry-run": true },
    });

    const parsedEnv = loadEnv({
      source: {
        CALLMEBOT_PHONE: "+919876543210",
        CALLMEBOT_API_KEY: "123456",
      },
    });
    expect(parsedEnv.whatsappNotifyEnabled).toBe(true);
    expect(parsedEnv.callMeBotPhone).toBe("+919876543210");

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-wa-"));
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
      const payload = buildSamplePayload(shift.shift_id);

      let sendCount = 0;
      const mockFetch: FetchLike = async () => {
        sendCount += 1;
        return new Response("Message queued", { status: 200 });
      };

      // Dry-run never calls network
      const dry = await notifyShiftCompletionViaWhatsApp({
        payload,
        env: parsedEnv,
        eventLogger,
        dryRun: true,
        fetchImpl: mockFetch,
      });
      expect(dry.status).toBe("dry_run");
      expect(sendCount).toBe(0);

      // First send succeeds and records WHATSAPP_NOTIFIED
      const first = await notifyShiftCompletionViaWhatsApp({
        payload,
        env: parsedEnv,
        eventLogger,
        fetchImpl: mockFetch,
      });
      expect(first.status).toBe("sent");
      expect(sendCount).toBe(1);
      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "WHATSAPP_NOTIFIED")).toBe(true);

      // Second send without force is skipped (idempotent)
      const second = await notifyShiftCompletionViaWhatsApp({
        payload,
        env: parsedEnv,
        eventLogger,
        fetchImpl: mockFetch,
      });
      expect(second.status).toBe("skipped");
      expect(sendCount).toBe(1);

      // With force: true, resends
      const forced = await notifyShiftCompletionViaWhatsApp({
        payload,
        env: parsedEnv,
        eventLogger,
        force: true,
        fetchImpl: mockFetch,
      });
      expect(forced.status).toBe("sent");
      expect(sendCount).toBe(2);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
