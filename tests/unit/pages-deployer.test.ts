import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../../src/cli.js";
import { loadEnv } from "../../src/config/env.js";
import { buildSlackShiftPayload } from "../../src/notify/slack.js";
import {
  buildGitHubPagesUrls,
  deployMorningReportToGitHubPages,
  ensureGitHubPagesEnabled,
  type PagesCommandExecutor,
} from "../../src/report/pages-deployer.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { StateRepository } from "../../src/state/repository.js";

describe("GitHub Pages Live Report Deployer", () => {
  it("computes deterministic GitHub Pages URLs for project and user sites", () => {
    const proj = buildGitHubPagesUrls("Sarthakpatil23/WMD", "8e7e1836-7087-46f3-8d33-65d2c29ca26f");
    expect(proj.baseUrl).toBe("https://sarthakpatil23.github.io/WMD");
    expect(proj.reportUrl).toBe(
      "https://sarthakpatil23.github.io/WMD/reports/8e7e1836-7087-46f3-8d33-65d2c29ca26f/",
    );
    expect(proj.latestUrl).toBe("https://sarthakpatil23.github.io/WMD/");

    const userSite = buildGitHubPagesUrls("Sarthakpatil23/Sarthakpatil23.github.io", "abc123");
    expect(userSite.baseUrl).toBe("https://sarthakpatil23.github.io");
    expect(userSite.reportUrl).toBe("https://sarthakpatil23.github.io/reports/abc123/");
  });

  it("parses CLI report deploy command and LARK_PAGES_* env vars", () => {
    expect(parseCliArgs(["report", "deploy", "--notify"])).toEqual({
      command: "report:deploy",
      flags: { notify: true },
    });

    const env = loadEnv({
      source: {
        LARK_PAGES_REPO: "Sarthakpatil23/WMD",
      },
    });
    expect(env.pagesEnabled).toBe(true);
    expect(env.pagesRepo).toBe("Sarthakpatil23/WMD");
    expect(env.pagesBranch).toBe("gh-pages");
  });

  it("publishes report HTML to an isolated bare remote gh-pages branch, polls live, and logs REPORT_DEPLOYED", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-pages-test-"));
    const bareRemote = path.join(dir, "remote.git");
    const htmlPath = path.join(dir, "morning-report.html");
    fs.writeFileSync(htmlPath, "<!DOCTYPE html><html><body>Lark Test Report</body></html>", "utf8");
    execFileSync("git", ["init", "--bare", bareRemote]);

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/WMD.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "proj",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));

      const ghCalls: string[][] = [];
      const customExec: PagesCommandExecutor = async (command, args, options) => {
        if (command === "gh") {
          ghCalls.push([...args]);
          if (args.includes("-X") && args.includes("POST")) {
            return { stdout: JSON.stringify({ html_url: "https://sarthakpatil23.github.io/WMD/" }), stderr: "" };
          }
          throw new Error("HTTP 404 Not Found");
        }
        const out = execFileSync(command, [...args], { cwd: options.cwd, encoding: "utf8" });
        return { stdout: out, stderr: "" };
      };

      let pollAttempts = 0;
      const mockFetch: typeof fetch = async () => {
        pollAttempts += 1;
        return new Response("ok", { status: pollAttempts >= 2 ? 200 : 404 });
      };

      const res = await deployMorningReportToGitHubPages({
        shiftId: shift.shift_id,
        htmlPath,
        repoSlug: "Sarthakpatil23/WMD",
        remoteUrl: bareRemote,
        waitUntilLive: true,
        maxWaitMs: 5_000,
        pollIntervalMs: 10,
        eventLogger,
        exec: customExec,
        fetchImpl: mockFetch,
        sleep: async () => {},
      });

      expect(res.ok).toBe(true);
      expect(res.pagesEnabledNow).toBe(true);
      expect(res.liveVerified).toBe(true);
      expect(pollAttempts).toBe(2);
      expect(res.commitSha).not.toBeNull();
      expect(ghCalls.some((a) => a.includes("POST"))).toBe(true);

      // Verify files actually pushed to gh-pages in bare remote
      const tree = execFileSync("git", ["--git-dir", bareRemote, "ls-tree", "-r", "--name-only", "gh-pages"], {
        encoding: "utf8",
      });
      expect(tree).toContain("index.html");
      expect(tree).toContain(".nojekyll");
      expect(tree).toContain(`reports/${shift.shift_id}/index.html`);

      // Never attribute Pages deploy commits to @lark (lark@users.noreply.github.com)
      const commitEmail = execFileSync(
        "git",
        ["--git-dir", bareRemote, "log", "-1", "--format=%ae", "gh-pages"],
        { encoding: "utf8" },
      ).trim();
      expect(commitEmail).not.toBe("lark@users.noreply.github.com");

      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "REPORT_DEPLOYED")).toBe(true);

      // Verify Slack Block Kit attaches primary CTA button when reportUrl is passed
      const slackPayload = buildSlackShiftPayload(
        {
          schemaVersion: "1.0",
          generatedAt: new Date().toISOString(),
          shift: {
            shiftId: shift.shift_id,
            repoPath: dir,
            repoRemoteUrl: "https://github.com/Sarthakpatil23/Odoo-Hackathon.git",
            sonarOrg: "org",
            sonarProjectKey: "proj",
            status: "COMPLETED",
            startedAt: new Date().toISOString(),
            endedAt: new Date().toISOString(),
            durationMinutes: 10,
            crashRecoveryCount: 0,
            executiveBrief: "All checks green.",
          },
          counts: {
            totalTasks: 1,
            greenReadyPrs: 1,
            yellowDraftPrs: 0,
            redEscalations: 0,
            skippedBlocked: 0,
            pendingRemaining: 0,
          },
          baselineMetrics: null,
          finalMetrics: null,
          economics: {
            budgetCapUsd: 5,
            actualOutOfPocketUsd: 0,
            listPriceEquivalentUsd: 0.01,
            costPerVerifiedFixUsd: 0.01,
            totalInputTokens: 1000,
            totalOutputTokens: 200,
            byPillar: {
              quality: { tasks: 1, tokens: 1200, costUsd: 0.01 },
              coverage: { tasks: 0, tokens: 0, costUsd: 0 },
              docs: { tasks: 0, tokens: 0, costUsd: 0 },
            },
            byModel: {},
          },
          tasks: [],
          attempts: [],
          timeline: [],
        },
        { reportUrl: res.reportUrl, dashboardPath: htmlPath },
      );

      const actionBlock = slackPayload.blocks.find((b) => b.type === "actions") as
        | { elements: Array<{ url: string; text: { text: string } }> }
        | undefined;
      expect(actionBlock).toBeDefined();
      expect(actionBlock!.elements[0]!.url).toBe(res.reportUrl);
      expect(actionBlock!.elements[0]!.text.text).toContain("Open Morning Briefing");
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates repo slugs, missing HTML files, and handles ensureGitHubPagesEnabled responses", async () => {
    expect(() => buildGitHubPagesUrls("invalid-slug", "shift-1")).toThrow(/Invalid GitHub repo slug/);
    expect(buildGitHubPagesUrls("/Owner/Repo/", "shift-1").baseUrl).toBe("https://owner.github.io/Repo");

    const missing = await deployMorningReportToGitHubPages({
      shiftId: "shift-missing",
      htmlPath: path.join(os.tmpdir(), "nonexistent-lark-report-999999.html"),
      repoSlug: "Sarthakpatil23/WMD",
    });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("not found");

    const alreadyEnabled = await ensureGitHubPagesEnabled({
      repoSlug: "Sarthakpatil23/WMD",
      branch: "gh-pages",
      cwd: os.tmpdir(),
      exec: async () => ({
        stdout: JSON.stringify({ html_url: "https://sarthakpatil23.github.io/WMD/" }),
        stderr: "",
      }),
    });
    expect(alreadyEnabled).toEqual({
      enabledNow: false,
      htmlUrl: "https://sarthakpatil23.github.io/WMD/",
    });

    const conflict409 = await ensureGitHubPagesEnabled({
      repoSlug: "Sarthakpatil23/WMD",
      branch: "gh-pages",
      cwd: os.tmpdir(),
      exec: async (_cmd, args) => {
        if (args.includes("POST")) {
          throw new Error("HTTP 409: Pages already exists");
        }
        throw new Error("HTTP 404");
      },
    });
    expect(conflict409).toEqual({ enabledNow: false, htmlUrl: null });

    await expect(
      ensureGitHubPagesEnabled({
        repoSlug: "Sarthakpatil23/WMD",
        branch: "gh-pages",
        cwd: os.tmpdir(),
        exec: async () => {
          throw new Error("HTTP 500 Internal Server Error");
        },
      }),
    ).rejects.toThrow("HTTP 500");
  });

  it("handles unchanged redeploys, waitUntilLive=false, poll timeout, and redacted failure logging", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-pages-redeploy-"));
    const bareRemote = path.join(dir, "remote.git");
    const htmlPath = path.join(dir, "morning-report.html");
    fs.writeFileSync(htmlPath, "<!DOCTYPE html><html><body>Same Report</body></html>", "utf8");
    execFileSync("git", ["init", "--bare", bareRemote]);

    const db = openStateDatabase(":memory:");
    try {
      const repo = new StateRepository(db);
      const shift = repo.createShift({
        repoPath: dir,
        repoRemoteUrl: "https://github.com/Sarthakpatil23/WMD.git",
        defaultBranch: "main",
        sonarOrg: "org",
        sonarProjectKey: "proj",
        budgetCapUsd: 5,
      });
      const eventLogger = new ShiftEventLogger(db, path.join(dir, "runs"));

      const localExec: PagesCommandExecutor = async (command, args, options) => {
        if (command === "gh") {
          throw new Error("gh unavailable");
        }
        // Simulate missing git user config on first commit to exercise fallback identity args
        if (command === "git" && args[0] === "config") {
          throw new Error("not set");
        }
        const out = execFileSync(command, [...args], { cwd: options.cwd, encoding: "utf8" });
        return { stdout: out, stderr: "" };
      };

      // First deploy with waitUntilLive: false
      const first = await deployMorningReportToGitHubPages({
        shiftId: shift.shift_id,
        htmlPath,
        repoSlug: "Sarthakpatil23/WMD",
        remoteUrl: bareRemote,
        waitUntilLive: false,
        exec: localExec,
      });
      expect(first.ok).toBe(true);
      expect(first.liveVerified).toBe(false);
      expect(first.commitSha).not.toBeNull();

      // Second deploy with identical HTML clones existing gh-pages and hits no-op commit path + poll timeout
      const second = await deployMorningReportToGitHubPages({
        shiftId: shift.shift_id,
        htmlPath,
        repoSlug: "Sarthakpatil23/WMD",
        remoteUrl: bareRemote,
        waitUntilLive: true,
        maxWaitMs: 0,
        pollIntervalMs: 5,
        exec: localExec,
        fetchImpl: async () => {
          throw new Error("network down");
        },
        sleep: async () => {},
      });
      expect(second.ok).toBe(true);
      expect(second.liveVerified).toBe(false);
      expect(second.commitSha).toBe(first.commitSha);

      // Failure path redacts secrets and logs REPORT_DEPLOY_FAILED
      const failed = await deployMorningReportToGitHubPages({
        shiftId: shift.shift_id,
        htmlPath,
        repoSlug: "Sarthakpatil23/WMD",
        remoteUrl: bareRemote,
        eventLogger,
        exec: async () => {
          throw new Error("push failed with ghp_1234567890abcdefghijklmnopqrstuvwxyz1234");
        },
      });
      expect(failed.ok).toBe(false);
      expect(failed.error).not.toContain("ghp_1234567890");
      expect(eventLogger.listEvents(shift.shift_id).some((e) => e.eventType === "REPORT_DEPLOY_FAILED")).toBe(true);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
