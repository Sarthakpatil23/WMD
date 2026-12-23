import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { redactSecrets } from "../config/policy.js";
import type { ShiftEventLogger } from "../state/event-log.js";

const execFileAsync = promisify(execFile);

export type PagesCommandExecutor = (
  command: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; timeoutMs?: number },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: PagesCommandExecutor = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, [...args], {
    cwd: options.cwd,
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout, stderr };
};

export interface DeployMorningReportInput {
  readonly shiftId: string;
  readonly htmlPath: string;
  readonly repoSlug: string;
  readonly branch?: string;
  readonly remoteUrl?: string;
  readonly waitUntilLive?: boolean;
  readonly maxWaitMs?: number;
  readonly pollIntervalMs?: number;
  readonly eventLogger?: ShiftEventLogger;
  readonly exec?: PagesCommandExecutor;
  readonly fetchImpl?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface DeployMorningReportResult {
  readonly ok: boolean;
  readonly repoSlug: string;
  readonly branch: string;
  readonly reportUrl: string;
  readonly latestUrl: string;
  readonly pagesEnabledNow: boolean;
  readonly liveVerified: boolean;
  readonly commitSha: string | null;
  readonly error?: string;
}

function trimSlashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 47) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(start, end);
}

/**
 * Computes deterministic GitHub Pages HTTPS URLs for an owner/repo slug and shiftId.
 */
export function buildGitHubPagesUrls(
  repoSlug: string,
  shiftId: string,
): { readonly baseUrl: string; readonly reportUrl: string; readonly latestUrl: string } {
  const cleaned = trimSlashes(repoSlug.trim());
  const [owner = "", repo = ""] = cleaned.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub repo slug '${repoSlug}'. Expected 'owner/repo'.`);
  }
  const ownerLower = owner.toLowerCase();
  const isUserSite = repo.toLowerCase() === `${ownerLower}.github.io`;
  const baseUrl = isUserSite
    ? `https://${ownerLower}.github.io`
    : `https://${ownerLower}.github.io/${repo}`;

  const safeShift = shiftId.trim().replace(/[^a-zA-Z0-9._-]/g, "-");
  return {
    baseUrl,
    reportUrl: `${baseUrl}/reports/${safeShift}/`,
    latestUrl: `${baseUrl}/`,
  };
}

/**
 * Ensures GitHub Pages is configured to serve from the given branch (`/`) via `gh api`.
 * Safe and idempotent if Pages is already enabled.
 */
export async function ensureGitHubPagesEnabled(input: {
  readonly repoSlug: string;
  readonly branch: string;
  readonly cwd: string;
  readonly exec?: PagesCommandExecutor;
}): Promise<{ readonly enabledNow: boolean; readonly htmlUrl: string | null }> {
  const exec = input.exec ?? defaultExec;

  try {
    const existing = await exec("gh", ["api", `repos/${input.repoSlug}/pages`], {
      cwd: input.cwd,
      timeoutMs: 20_000,
    });
    const parsed = JSON.parse(existing.stdout || "{}") as { html_url?: string };
    return { enabledNow: false, htmlUrl: parsed.html_url ?? null };
  } catch {
    // Pages not enabled yet (404) — enable it on the gh-pages branch
  }

  try {
    const created = await exec(
      "gh",
      [
        "api",
        "-X",
        "POST",
        `repos/${input.repoSlug}/pages`,
        "-f",
        `source[branch]=${input.branch}`,
        "-f",
        "source[path]=/",
      ],
      { cwd: input.cwd, timeoutMs: 20_000 },
    );
    const parsed = JSON.parse(created.stdout || "{}") as { html_url?: string };
    return { enabledNow: true, htmlUrl: parsed.html_url ?? null };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("409") || msg.toLowerCase().includes("already exists")) {
      return { enabledNow: false, htmlUrl: null };
    }
    throw error;
  }
}

async function pollUrlUntilLive(input: {
  readonly url: string;
  readonly maxWaitMs: number;
  readonly pollIntervalMs: number;
  readonly fetchImpl: typeof fetch;
  readonly sleep: (ms: number) => Promise<void>;
}): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, input.maxWaitMs);
  while (Date.now() <= deadline) {
    try {
      const res = await input.fetchImpl(input.url, {
        method: "GET",
        headers: { "Cache-Control": "no-cache" },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        return true;
      }
    } catch {
      // Still propagating on GitHub Pages CDN
    }
    if (Date.now() + input.pollIntervalMs > deadline) {
      break;
    }
    await input.sleep(input.pollIntervalMs);
  }
  return false;
}

/**
 * Publishes a standalone `morning-report.html` to an isolated `gh-pages` branch
 * in a temporary checkout (never touching `main` or the user's working tree),
 * auto-enables GitHub Pages if needed, and optionally waits until HTTP 200.
 */
export async function deployMorningReportToGitHubPages(
  input: DeployMorningReportInput,
): Promise<DeployMorningReportResult> {
  const branch = input.branch?.trim() || "gh-pages";
  const exec = input.exec ?? defaultExec;
  const fetchImpl = input.fetchImpl ?? fetch;
  const sleep = input.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const urls = buildGitHubPagesUrls(input.repoSlug, input.shiftId);
  if (!fs.existsSync(input.htmlPath)) {
    return {
      ok: false,
      repoSlug: input.repoSlug,
      branch,
      reportUrl: urls.reportUrl,
      latestUrl: urls.latestUrl,
      pagesEnabledNow: false,
      liveVerified: false,
      commitSha: null,
      error: `Morning report HTML file not found at '${input.htmlPath}'.`,
    };
  }

  const htmlContent = fs.readFileSync(input.htmlPath, "utf8");
  const remoteUrl = input.remoteUrl?.trim() || `https://github.com/${input.repoSlug}.git`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-gh-pages-"));

  try {
    let clonedExistingBranch = false;
    try {
      await exec(
        "git",
        ["clone", "--depth", "1", "--branch", branch, "--single-branch", remoteUrl, tmpDir],
        { cwd: os.tmpdir(), timeoutMs: 45_000 },
      );
      clonedExistingBranch = true;
    } catch {
      // Remote gh-pages branch doesn't exist yet — initialize a clean orphan branch
      await exec("git", ["init", "-b", branch], { cwd: tmpDir });
      await exec("git", ["remote", "add", "origin", remoteUrl], { cwd: tmpDir });
    }

    const safeShift = input.shiftId.trim().replace(/[^a-zA-Z0-9._-]/g, "-");
    const shiftReportDir = path.join(tmpDir, "reports", safeShift);
    fs.mkdirSync(shiftReportDir, { recursive: true });
    fs.writeFileSync(path.join(shiftReportDir, "index.html"), htmlContent, "utf8");
    fs.writeFileSync(path.join(tmpDir, "index.html"), htmlContent, "utf8");
    fs.writeFileSync(path.join(tmpDir, ".nojekyll"), "", "utf8");

    await exec("git", ["add", "-A"], { cwd: tmpDir });

    const statusOut = await exec("git", ["status", "--porcelain"], { cwd: tmpDir });
    let commitSha: string | null = null;

    if (statusOut.stdout.trim().length > 0 || !clonedExistingBranch) {
      const hasGitName = await exec("git", ["config", "user.name"], { cwd: tmpDir }).then(
        (res) => res.stdout.trim().length > 0,
        () => false,
      );
      const hasGitEmail = await exec("git", ["config", "user.email"], { cwd: tmpDir }).then(
        (res) => res.stdout.trim().length > 0,
        () => false,
      );
      const identityArgs: string[] = [];
      if (!hasGitName) {
        identityArgs.push("-c", "user.name=Lark Bot");
      }
      if (!hasGitEmail) {
        // Use RFC 2606 .invalid domain so GitHub never attributes fallback commits to an unrelated @lark user
        identityArgs.push("-c", "user.email=lark-bot@localhost.invalid");
      }

      await exec(
        "git",
        [
          ...identityArgs,
          "commit",
          "--no-verify",
          "-m",
          `Deploy Lark morning report (${safeShift.slice(0, 8)})`,
        ],
        { cwd: tmpDir },
      );
      const rev = await exec("git", ["rev-parse", "HEAD"], { cwd: tmpDir });
      commitSha = rev.stdout.trim() || null;

      await exec("git", ["push", "-u", "origin", branch], { cwd: tmpDir, timeoutMs: 45_000 });
    } else {
      const rev = await exec("git", ["rev-parse", "HEAD"], { cwd: tmpDir });
      commitSha = rev.stdout.trim() || null;
    }

    let pagesEnabledNow = false;
    try {
      const pagesRes = await ensureGitHubPagesEnabled({
        repoSlug: input.repoSlug,
        branch,
        cwd: tmpDir,
        exec,
      });
      pagesEnabledNow = pagesRes.enabledNow;
    } catch {
      // Non-fatal if gh CLI isn't available or Pages is managed via GitHub UI
    }

    const liveVerified =
      input.waitUntilLive === false
        ? false
        : await pollUrlUntilLive({
            url: urls.reportUrl,
            maxWaitMs: input.maxWaitMs ?? 75_000,
            pollIntervalMs: input.pollIntervalMs ?? 3_000,
            fetchImpl,
            sleep,
          });

    input.eventLogger?.append({
      shiftId: input.shiftId,
      eventType: "REPORT_DEPLOYED",
      agentName: "ReporterAgent",
      payload: {
        provider: "github-pages",
        repoSlug: input.repoSlug,
        branch,
        reportUrl: urls.reportUrl,
        latestUrl: urls.latestUrl,
        liveVerified,
        commitSha,
      },
    });

    return {
      ok: true,
      repoSlug: input.repoSlug,
      branch,
      reportUrl: urls.reportUrl,
      latestUrl: urls.latestUrl,
      pagesEnabledNow,
      liveVerified,
      commitSha,
    };
  } catch (error: unknown) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const safeError = redactSecrets(rawMsg).slice(0, 300);

    input.eventLogger?.append({
      shiftId: input.shiftId,
      eventType: "REPORT_DEPLOY_FAILED",
      agentName: "ReporterAgent",
      payload: {
        provider: "github-pages",
        repoSlug: input.repoSlug,
        branch,
        error: safeError,
      },
    });

    return {
      ok: false,
      repoSlug: input.repoSlug,
      branch,
      reportUrl: urls.reportUrl,
      latestUrl: urls.latestUrl,
      pagesEnabledNow: false,
      liveVerified: false,
      commitSha: null,
      error: safeError,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
