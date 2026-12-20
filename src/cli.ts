import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runReporterAgent } from "./agents/reporter.js";
import { loadEnv, type DriftZeroEnv } from "./config/env.js";
import { loadLcovFile, resolveDefaultLcovPath } from "./engines/coverage-scanner.js";
import { SonarQubeClient } from "./engines/sonarqube-client.js";
import { GitHubPublisher } from "./git/github-publisher.js";
import { startDriftZeroHarness } from "./omega/harness.js";
import { DriftZeroMemoryService } from "./omega/memory.js";
import { createOmegaModelBundle } from "./omega/models.js";
import { runShiftPipeline } from "./omega/pipeline.js";
import { renderMorningStandupHtml } from "./report/html-renderer.js";
import { openStateDatabase, verifyDatabaseIntegrity } from "./state/db.js";
import { ShiftEventLogger } from "./state/event-log.js";
import { TokenBudgetLedger } from "./state/ledger.js";
import { StateRepository } from "./state/repository.js";
import { HeadlessTirionRunner } from "./tirion/runner.js";

export interface ParsedCliCommand {
  readonly command: "doctor" | "shift:start" | "shift:resume" | "shift:status" | "report:render" | "help";
  readonly flags: Record<string, string | boolean>;
}

export function parseCliArgs(argv: ReadonlyArray<string>): ParsedCliCommand {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }

  const [first, second] = positionals;
  if (first === "doctor") {
    return { command: "doctor", flags };
  }
  if (first === "shift" && second === "start") {
    return { command: "shift:start", flags };
  }
  if (first === "shift" && second === "resume") {
    return { command: "shift:resume", flags };
  }
  if (first === "shift" && second === "status") {
    return { command: "shift:status", flags };
  }
  if (first === "report" && second === "render") {
    return { command: "report:render", flags };
  }
  return { command: "help", flags };
}

function getStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === "string" ? val : undefined;
}

function getNumberFlag(flags: Record<string, string | boolean>, name: string, fallback: number): number {
  const raw = getStringFlag(flags, name);
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function probeBinary(command: string, args: ReadonlyArray<string>): { ok: boolean; detail: string } {
  try {
    const out = execFileSync(command, [...args], { encoding: "utf8", timeout: 10_000 }).trim();
    return { ok: true, detail: out.split(/\r?\n/)[0] ?? "ok" };
  } catch (error: unknown) {
    return { ok: false, detail: error instanceof Error ? error.message.slice(0, 120) : "missing" };
  }
}

export function extractGitHubSlug(remoteUrl: string): string {
  const match = /github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i.exec(remoteUrl.trim());
  return match?.[1] ?? "unknown/repo";
}

export function detectGitMetadata(repoPath: string): {
  remoteUrl: string;
  defaultBranch: string;
  repoSlug: string;
} {
  let remoteUrl = "https://github.com/local/repo.git";
  let defaultBranch = "main";

  const gitDir = path.join(repoPath, ".git");
  const headPath = path.join(gitDir, "HEAD");
  if (fs.existsSync(headPath)) {
    const headRaw = fs.readFileSync(headPath, "utf8").trim();
    if (headRaw.startsWith("ref: refs/heads/")) {
      defaultBranch = headRaw.slice("ref: refs/heads/".length).trim() || "main";
    }
  }

  const configPath = path.join(gitDir, "config");
  if (fs.existsSync(configPath)) {
    const configLines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
    let inOriginSection = false;
    for (const line of configLines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("[")) {
        inOriginSection = trimmed === '[remote "origin"]';
        continue;
      }
      if (inOriginSection && trimmed.startsWith("url =")) {
        remoteUrl = trimmed.slice("url =".length).trim() || remoteUrl;
        break;
      }
    }
  }

  return { remoteUrl, defaultBranch, repoSlug: extractGitHubSlug(remoteUrl) };
}

function runDoctor(env: DriftZeroEnv): number {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [
    { name: "Node.js (>=22.18)", ok: true, detail: process.version },
    { name: "Tirion CLI", ...probeBinary("tirion", ["--version"]) },
    { name: "SonarScanner CLI", ...probeBinary("sonar-scanner", ["--version"]) },
    { name: "GitHub CLI (gh)", ...probeBinary("gh", ["--version"]) },
    { name: "Google AI Studio Key", ok: Boolean(env.googleApiKey), detail: env.googleApiKey ? "SET" : "MISSING" },
    { name: "Inferway API Key", ok: Boolean(env.inferwayApiKey), detail: env.inferwayApiKey ? "SET" : "MISSING" },
    {
      name: "SonarQube Cloud Config",
      ok: Boolean(env.sonarToken && env.sonarOrg && env.sonarProjectKey),
      detail: env.sonarOrg ? `${env.sonarOrg}/${env.sonarProjectKey ?? ""}` : "INCOMPLETE",
    },
    { name: "GitHub Token", ok: Boolean(env.githubToken), detail: env.githubToken ? "SET" : "MISSING" },
  ];

  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const integrityOk = verifyDatabaseIntegrity(db);
  db.close();
  checks.push({ name: "SQLite WAL Integrity", ok: integrityOk, detail: dbPath });

  for (const check of checks) {
    const icon = check.ok ? "[OK]" : "[FAIL]";
    console.log(`${icon} ${check.name.padEnd(26)} ${check.detail}`);
  }

  return checks.every((c) => c.ok) ? 0 : 1;
}

async function runShiftCommand(
  mode: "start" | "resume",
  flags: Record<string, string | boolean>,
  env: DriftZeroEnv,
): Promise<number> {
  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const repository = new StateRepository(db);
  const ledger = new TokenBudgetLedger(db);
  const eventLogger = new ShiftEventLogger(db, env.runsDir);
  const memory = new DriftZeroMemoryService(env.stateDir);
  const publisher = new GitHubPublisher();

  const pidPath = path.resolve(env.stateDir, "runner.pid");
  fs.mkdirSync(path.dirname(pidPath), { recursive: true });
  fs.writeFileSync(pidPath, `${process.pid}\n`, "utf8");

  const abortController = new AbortController();
  const handleSignal = (): void => {
    abortController.abort();
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    const requestedShiftId = getStringFlag(flags, "shift-id");
    let shiftRow =
      mode === "resume"
        ? (requestedShiftId ? repository.getShift(requestedShiftId) : repository.getLatestRunningShift())
        : undefined;

    if (mode === "resume" && !shiftRow) {
      console.error("No resumable RUNNING shift found in SQLite.");
      return 1;
    }

    const targetRepoPath = path.resolve(
      getStringFlag(flags, "target") ?? shiftRow?.repo_path ?? process.cwd(),
    );
    const gitMeta = detectGitMetadata(targetRepoPath);
    const sonarProjectKey =
      getStringFlag(flags, "sonar-project") ?? shiftRow?.sonar_project_key ?? env.sonarProjectKey ?? "local";
    const sonarOrg = getStringFlag(flags, "sonar-org") ?? shiftRow?.sonar_org ?? env.sonarOrg ?? "local";
    const durationMin = getNumberFlag(flags, "duration-min", 360);
    const budgetCapUsd = getNumberFlag(flags, "budget", env.maxBudgetUsd);
    const maxTasksRaw = getStringFlag(flags, "max-tasks");
    const maxTasksToProcess = maxTasksRaw ? Number(maxTasksRaw) : undefined;
    const dryRunPublish = Boolean(flags["dry-run-publish"]);
    const testCommand = getStringFlag(flags, "test-cmd") ?? "npm test";

    const sonarClient =
      env.sonarToken && sonarOrg !== "local" && sonarProjectKey !== "local"
        ? new SonarQubeClient({
            baseUrl: env.sonarBaseUrl,
            token: env.sonarToken,
            organization: sonarOrg,
            projectKey: sonarProjectKey,
          })
        : null;

    if (!shiftRow) {
      let baselineMetrics: Record<string, unknown> | undefined;
      if (sonarClient) {
        try {
          baselineMetrics = (await sonarClient.getProjectSnapshot()) as unknown as Record<string, unknown>;
        } catch {
          baselineMetrics = undefined;
        }
      }
      shiftRow = repository.createShift({
        repoPath: targetRepoPath,
        repoRemoteUrl: gitMeta.remoteUrl,
        defaultBranch: gitMeta.defaultBranch,
        sonarOrg,
        sonarProjectKey,
        budgetCapUsd,
        targetDurationSec: Math.round(durationMin * 60),
        baselineMetrics,
      });
    }

    const harness = await startDriftZeroHarness(env.stateDir, sonarProjectKey);
    const modelBundle =
      env.googleApiKey || env.inferwayApiKey || env.omegaCustomApiKey
        ? createOmegaModelBundle(env)
        : null;

    const tirionRunner = new HeadlessTirionRunner({
      executor: harness.createTirionExecutor(),
    });

    const baselineCoverage = loadLcovFile(resolveDefaultLcovPath(targetRepoPath), targetRepoPath);

    try {
      const result = await runShiftPipeline({
        shiftId: shiftRow.shift_id,
        repoRoot: targetRepoPath,
        repoSlug: gitMeta.repoSlug,
        repoKey: sonarProjectKey,
        baseBranch: shiftRow.default_branch,
        stateDir: env.stateDir,
        runsRootDir: env.runsDir,
        testCommand,
        tirionTimeoutSec: env.tirionTaskTimeoutSec,
        maxTaskTokens: env.maxTaskTokens,
        targetDurationSec: shiftRow.target_duration_sec,
        maxTasksToProcess,
        dryRunPublish,
        baselineCoverage,
        repository,
        ledger,
        eventLogger,
        harness,
        memory,
        modelBundle,
        sonarClient,
        tirionRunner,
        publisher,
        htmlRenderer: renderMorningStandupHtml,
        abortSignal: abortController.signal,
      });

      console.log(
        `Shift ${result.shiftId} ended with status=${result.finalStatus} (tasksProcessed=${result.tasksProcessed}, crashRecoveries=${result.recovery.crashRecoveryCount})`,
      );
      console.log(`Dashboard: ${path.resolve(env.runsDir, result.shiftId, "morning-report.html")}`);
      return 0;
    } finally {
      await harness.stop();
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    if (fs.existsSync(pidPath)) {
      fs.rmSync(pidPath, { force: true });
    }
    db.close();
  }
}

function runStatusOrRender(
  mode: "status" | "render",
  flags: Record<string, string | boolean>,
  env: DriftZeroEnv,
): number {
  const db = openStateDatabase(path.resolve(env.stateDir, "state.sqlite"));
  try {
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, env.runsDir);
    const requestedId = getStringFlag(flags, "shift-id");
    const shift = requestedId
      ? repository.getShift(requestedId)
      : (db.prepare("SELECT * FROM shifts ORDER BY started_at DESC LIMIT 1").get() as
          | { shift_id: string }
          | undefined);

    if (!shift) {
      console.error("No shifts recorded in SQLite yet.");
      return 1;
    }

    const { payload, artifacts } = runReporterAgent({
      shiftId: shift.shift_id,
      runsRootDir: env.runsDir,
      repository,
      ledger,
      eventLogger,
      htmlRenderer: mode === "render" ? renderMorningStandupHtml : undefined,
    });

    console.log(
      `Shift ${payload.shift.shiftId} | status=${payload.shift.status} | green=${payload.counts.greenReadyPrs} yellow=${payload.counts.yellowDraftPrs} red=${payload.counts.redEscalations} skipped=${payload.counts.skippedBlocked} | crashes=${payload.shift.crashRecoveryCount}`,
    );
    if (mode === "render" && artifacts.htmlPath) {
      console.log(`Rendered: ${artifacts.htmlPath}`);
    }
    return 0;
  } finally {
    db.close();
  }
}

export async function runCli(argv: ReadonlyArray<string>): Promise<number> {
  const parsed = parseCliArgs(argv);
  const env = loadEnv();

  if (parsed.command === "doctor") {
    return runDoctor(env);
  }
  if (parsed.command === "shift:start") {
    return runShiftCommand("start", parsed.flags, env);
  }
  if (parsed.command === "shift:resume") {
    return runShiftCommand("resume", parsed.flags, env);
  }
  if (parsed.command === "shift:status") {
    return runStatusOrRender("status", parsed.flags, env);
  }
  if (parsed.command === "report:render") {
    return runStatusOrRender("render", parsed.flags, env);
  }

  console.log(
    [
      "DriftZero — Trust-First Autonomous Repo Maintainer",
      "",
      "Usage:",
      "  npm run dev -- doctor",
      "  npm run dev -- shift start --target <repoPath> [--sonar-project <key>] [--duration-min 375] [--budget 5.00] [--dry-run-publish]",
      "  npm run dev -- shift resume [--shift-id <uuid>] [--dry-run-publish]",
      "  npm run dev -- shift status [--shift-id <uuid>]",
      "  npm run dev -- report render [--shift-id <uuid>]",
    ].join("\n"),
  );
  return 0;
}

const isDirectEntry =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
