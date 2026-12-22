import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  runReporterAgent,
  synthesizeExecutiveBriefWithOmega,
} from "./agents/reporter.js";
import { runScoutAgent } from "./agents/scout.js";
import { loadEnv, type LarkEnv } from "./config/env.js";
import type { DriftPillar } from "./config/policy.js";
import { loadLcovFile, resolveDefaultLcovPath } from "./engines/coverage-scanner.js";
import { SonarQubeClient } from "./engines/sonarqube-client.js";
import { GitHubPublisher } from "./git/github-publisher.js";
import {
  detectTestCommand,
  extractGitHubSlugFromUrl,
  getHeadCommitTimestampIso,
  inspectGitRepoMetadata,
  resolveRepoTarget,
  resolveSonarConfigForRepo,
} from "./git/repo-resolver.js";
import { startLarkHarness } from "./omega/harness.js";
import { LarkMemoryService } from "./omega/memory.js";
import { createOmegaModelBundle } from "./omega/models.js";
import { runAssessStage, runShiftPipeline } from "./omega/pipeline.js";
import {
  maskSlackWebhookUrl,
  notifyShiftCompletionViaSlack,
  sendSlackBotMessage,
  sendSlackWebhookMessage,
} from "./notify/slack.js";
import {
  maskPhoneNumber,
  notifyShiftCompletionViaWhatsApp,
  sendCallMeBotWhatsAppMessage,
} from "./notify/whatsapp.js";
import { renderMorningStandupHtml } from "./report/html-renderer.js";
import {
  buildGitHubPagesUrls,
  deployMorningReportToGitHubPages,
} from "./report/pages-deployer.js";
import {
  parseExcludedTaskIdsFromMarkdown,
  writeScoutIssuesMarkdown,
} from "./report/stage-markdown.js";
import { openStateDatabase, verifyDatabaseIntegrity } from "./state/db.js";
import { ShiftEventLogger } from "./state/event-log.js";
import { TokenBudgetLedger } from "./state/ledger.js";
import { StateRepository, type ShiftRow } from "./state/repository.js";
import { buildTirionRoutesFromEnv, HeadlessTirionRunner } from "./tirion/runner.js";

export type CliCommandName =
  | "doctor"
  | "shift:start"
  | "shift:resume"
  | "shift:status"
  | "report:render"
  | "report:deploy"
  | "report:notify"
  | "agent:scout"
  | "agent:assess"
  | "agent:fix"
  | "agent:report"
  | "nightshift"
  | "help";

export interface ParsedCliCommand {
  readonly command: CliCommandName;
  readonly flags: Record<string, string | boolean>;
}

const VALID_PILLARS = new Set<DriftPillar>(["quality", "coverage", "docs"]);

export function parseCliArgs(argv: ReadonlyArray<string>): ParsedCliCommand {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx > 2) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
        continue;
      }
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

  const [first, second, third] = positionals;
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
  if (first === "report" && second === "deploy") {
    return { command: "report:deploy", flags };
  }
  if ((first === "report" && second === "notify") || first === "notify") {
    return { command: "report:notify", flags };
  }
  if (first === "nightshift") {
    if (second && flags.target === undefined) {
      flags.target = second;
    }
    return { command: "nightshift", flags };
  }
  if (first === "agent" && second === "scout") {
    if (third && flags.target === undefined) {
      flags.target = third;
    }
    return { command: "agent:scout", flags };
  }
  if (first === "agent" && (second === "assess" || second === "asses")) {
    return { command: "agent:assess", flags };
  }
  if (first === "agent" && second === "fix") {
    if (third && /^\d+$/.test(third) && flags["max-tasks"] === undefined) {
      flags["max-tasks"] = third;
    }
    return { command: "agent:fix", flags };
  }
  if (first === "agent" && (second === "report" || second === "standup")) {
    return { command: "agent:report", flags };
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

function isDryRunFlag(flags: Record<string, string | boolean>): boolean {
  return Boolean(flags["dry-run-publish"] || flags["dry-run"]);
}

function getPillarFlag(flags: Record<string, string | boolean>): DriftPillar | undefined {
  const raw = getStringFlag(flags, "pillar")?.toLowerCase();
  if (!raw) {
    return undefined;
  }
  if (VALID_PILLARS.has(raw as DriftPillar)) {
    return raw as DriftPillar;
  }
  throw new Error(`Invalid --pillar '${raw}'. Expected one of: quality, coverage, docs.`);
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
  return extractGitHubSlugFromUrl(remoteUrl);
}

export function detectGitMetadata(repoPath: string): {
  remoteUrl: string;
  defaultBranch: string;
  repoSlug: string;
} {
  return inspectGitRepoMetadata(repoPath);
}

function createSonarClientIfEnabled(
  env: LarkEnv,
  sonarOrg: string,
  sonarProjectKey: string,
): SonarQubeClient | null {
  if (!env.sonarToken || sonarOrg === "local" || sonarProjectKey === "local") {
    return null;
  }
  return new SonarQubeClient({
    baseUrl: env.sonarBaseUrl,
    token: env.sonarToken,
    organization: sonarOrg,
    projectKey: sonarProjectKey,
  });
}

async function prepareSonarClientForTarget(options: {
  readonly env: LarkEnv;
  readonly flags: Record<string, string | boolean>;
  readonly repoPath: string;
  readonly repoSlug: string;
}): Promise<{
  readonly sonarClient: SonarQubeClient | null;
  readonly sonarOrg: string;
  readonly sonarProjectKey: string;
  readonly dashboardUrl: string | null;
  readonly status: "existing" | "created" | "failed" | "disabled";
  readonly scanned: boolean;
  readonly ceTaskStatus: string | null;
  readonly warnings: ReadonlyArray<string>;
}> {
  const disableSonar = Boolean(options.flags["no-sonar"]);
  const autoProvision = options.env.sonarAutoProvision && !disableSonar && !Boolean(options.flags["no-sonar-provision"]);

  const sonarCfg = resolveSonarConfigForRepo({
    repoPath: options.repoPath,
    repoSlug: options.repoSlug,
    flagProjectKey: getStringFlag(options.flags, "sonar-project"),
    flagOrg: getStringFlag(options.flags, "sonar-org"),
    envProjectKey: options.env.sonarProjectKey,
    envOrg: options.env.sonarOrg,
    envToken: options.env.sonarToken,
    autoProvision,
    disableSonar,
  });

  const warnings: string[] = [];
  if (sonarCfg.warning) {
    warnings.push(sonarCfg.warning);
  }

  if (!sonarCfg.enabled) {
    return {
      sonarClient: null,
      sonarOrg: sonarCfg.sonarOrg,
      sonarProjectKey: sonarCfg.sonarProjectKey,
      dashboardUrl: null,
      status: "disabled",
      scanned: false,
      ceTaskStatus: null,
      warnings,
    };
  }

  const initialClient = createSonarClientIfEnabled(
    options.env,
    sonarCfg.sonarOrg,
    sonarCfg.sonarProjectKey,
  );
  if (!initialClient) {
    return {
      sonarClient: null,
      sonarOrg: "local",
      sonarProjectKey: "local",
      dashboardUrl: null,
      status: "disabled",
      scanned: false,
      ceTaskStatus: null,
      warnings,
    };
  }

  const runScan: "auto" | "always" | "never" = options.flags["no-sonar-scan"]
    ? "never"
    : (options.flags["sonar-scan"] ? "always" : "auto");

  const prepared = await initialClient.ensureProjectAndScan({
    repoPath: options.repoPath,
    repoName: sonarCfg.repoName,
    candidateKeys: sonarCfg.candidateKeys,
    autoCreate: autoProvision,
    runScan,
    headCommitIso: getHeadCommitTimestampIso(options.repoPath),
    onProgress: (msg) => console.log(`[Sonar] ${msg}`),
  });

  warnings.push(...prepared.warnings);

  if (prepared.status === "failed") {
    return {
      sonarClient: null,
      sonarOrg: "local",
      sonarProjectKey: "local",
      dashboardUrl: null,
      status: "failed",
      scanned: false,
      ceTaskStatus: null,
      warnings,
    };
  }

  return {
    sonarClient: prepared.client,
    sonarOrg: prepared.organization,
    sonarProjectKey: prepared.projectKey,
    dashboardUrl: prepared.dashboardUrl,
    status: prepared.status,
    scanned: prepared.scanned,
    ceTaskStatus: prepared.ceTaskStatus,
    warnings,
  };
}

function createModelBundleIfConfigured(env: LarkEnv) {
  return env.googleApiKey || env.inferwayApiKeys.length > 0 || env.omegaCustomApiKey
    ? createOmegaModelBundle(env)
    : null;
}

function resolveShiftForStage(
  repository: StateRepository,
  requestedShiftId?: string,
): ShiftRow | undefined {
  return requestedShiftId
    ? repository.getShift(requestedShiftId)
    : repository.getLatestShift();
}

function runDoctor(env: LarkEnv): number {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [
    { name: "Node.js (>=22.18)", ok: true, detail: process.version },
    { name: "Tirion CLI", ...probeBinary("tirion", ["--version"]) },
    { name: "SonarScanner CLI", ...probeBinary("sonar-scanner", ["--version"]) },
    { name: "GitHub CLI (gh)", ...probeBinary("gh", ["--version"]) },
    { name: "Google AI Studio Key", ok: Boolean(env.googleApiKey), detail: env.googleApiKey ? "SET" : "MISSING" },
    {
      name: "Inferway API Keys",
      ok: env.inferwayApiKeys.length > 0,
      detail:
        env.inferwayApiKeys.length > 0
          ? `SET (${env.inferwayApiKeys.length} key${env.inferwayApiKeys.length === 1 ? "" : "s"} pooled)`
          : "MISSING",
    },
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

  const whatsappConfigured = Boolean(env.callMeBotPhone && env.callMeBotApiKey && env.whatsappNotifyEnabled);
  const whatsappIcon = whatsappConfigured ? "[OK]" : "[INFO]";
  const whatsappDetail = whatsappConfigured
    ? `SET (${maskPhoneNumber(env.callMeBotPhone!)})`
    : "OPTIONAL (set CALLMEBOT_PHONE + CALLMEBOT_API_KEY for WhatsApp updates)";
  console.log(`${whatsappIcon} ${"WhatsApp (CallMeBot)".padEnd(26)} ${whatsappDetail}`);

  const slackWebhookConfigured = Boolean(env.slackWebhookUrl && env.slackNotifyEnabled);
  const slackBotConfigured = Boolean(env.slackBotToken && env.slackChannelId && env.slackNotifyEnabled);
  const slackConfigured = slackWebhookConfigured || slackBotConfigured;
  const slackIcon = slackConfigured ? "[OK]" : "[INFO]";
  const slackDetail = slackWebhookConfigured
    ? `SET (${maskSlackWebhookUrl(env.slackWebhookUrl!)})`
    : slackBotConfigured
      ? `SET (bot API -> ${env.slackChannelId})`
      : "OPTIONAL (set SLACK_WEBHOOK_URL for Slack updates)";
  console.log(`${slackIcon} ${"Slack Notifications".padEnd(26)} ${slackDetail}`);

  const pagesConfigured = Boolean(env.pagesEnabled && env.pagesRepo);
  const pagesIcon = pagesConfigured ? "[OK]" : "[INFO]";
  const pagesDetail = pagesConfigured
    ? `SET (${env.pagesRepo} -> ${env.pagesBranch})`
    : "OPTIONAL (set LARK_PAGES_REPO=owner/repo to auto-deploy live reports)";
  console.log(`${pagesIcon} ${"GitHub Pages Deploy".padEnd(26)} ${pagesDetail}`);

  return checks.every((c) => c.ok) ? 0 : 1;
}

async function runAgentScoutCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const rawTarget = getStringFlag(flags, "target") ?? process.cwd();
  const resolved = await resolveRepoTarget({ rawTarget, stateDir: env.stateDir });
  const sonarPrep = await prepareSonarClientForTarget({
    env,
    flags,
    repoPath: resolved.repoPath,
    repoSlug: resolved.repoSlug,
  });

  const warnings = [...resolved.warnings, ...sonarPrep.warnings];

  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const repository = new StateRepository(db);
  const eventLogger = new ShiftEventLogger(db, env.runsDir);

  try {
    const requestedShiftId = getStringFlag(flags, "shift-id");
    const forceNewShift = Boolean(flags["new-shift"]);
    let shiftRow: ShiftRow | undefined;

    if (requestedShiftId) {
      shiftRow = repository.getShift(requestedShiftId);
      if (!shiftRow) {
        console.error(`Shift not found: ${requestedShiftId}`);
        return 1;
      }
    } else if (!forceNewShift) {
      const latestRunning = repository.getLatestRunningShift();
      if (latestRunning && path.resolve(latestRunning.repo_path) === path.resolve(resolved.repoPath)) {
        shiftRow = latestRunning;
      }
    }

    const sonarClient = sonarPrep.sonarClient;

    if (!shiftRow) {
      let baselineMetrics: Record<string, unknown> | undefined;
      if (sonarClient) {
        try {
          baselineMetrics = (await sonarClient.getProjectSnapshot()) as unknown as Record<string, unknown>;
        } catch {
          baselineMetrics = undefined;
        }
      }
      const durationMin = getNumberFlag(flags, "duration-min", 360);
      const budgetCapUsd = getNumberFlag(flags, "budget", env.maxBudgetUsd);
      shiftRow = repository.createShift({
        repoPath: resolved.repoPath,
        repoRemoteUrl: resolved.remoteUrl,
        defaultBranch: resolved.defaultBranch,
        sonarOrg: sonarPrep.sonarOrg,
        sonarProjectKey: sonarPrep.sonarProjectKey,
        budgetCapUsd,
        targetDurationSec: Math.round(durationMin * 60),
        baselineMetrics,
      });
    }

    if (sonarPrep.status === "created" || sonarPrep.scanned) {
      eventLogger.append({
        shiftId: shiftRow.shift_id,
        eventType: "SONAR_PROVISIONED",
        agentName: "ScoutAgent",
        payload: {
          organization: sonarPrep.sonarOrg,
          projectKey: sonarPrep.sonarProjectKey,
          status: sonarPrep.status,
          scanned: sonarPrep.scanned,
          ceTaskStatus: sonarPrep.ceTaskStatus,
          dashboardUrl: sonarPrep.dashboardUrl,
        },
      });
    }

    const lock = repository.acquireOrRecoverLock(shiftRow.shift_id, "shift_runner", process.pid);
    if (!lock.acquired) {
      console.error(
        `Another Lark process (PID ${lock.activeOwnerPid}) is currently running on shift ${shiftRow.shift_id}.`,
      );
      return 1;
    }

    try {
      const modelBundle = flags["no-ai"] ? null : createModelBundleIfConfigured(env);
      const maxTasksRaw = getStringFlag(flags, "max-tasks");
      const maxTasksPerCycle = maxTasksRaw ? Number(maxTasksRaw) : undefined;

      const scoutOut = await runScoutAgent({
        shiftId: shiftRow.shift_id,
        repoRoot: resolved.repoPath,
        sonarClient,
        modelBundle,
        repository,
        eventLogger,
        maxTasksPerCycle:
          maxTasksPerCycle && Number.isFinite(maxTasksPerCycle) && maxTasksPerCycle > 0
            ? maxTasksPerCycle
            : undefined,
        disableScoutCritic: Boolean(flags["no-ai"]),
      });

      const snapshot = repository.getShiftSnapshot(shiftRow.shift_id);
      const scoutMdPath = writeScoutIssuesMarkdown({
        shift: snapshot.shift,
        tasks: snapshot.tasks,
        runsRootDir: env.runsDir,
        falsePositivesDropped: scoutOut.falsePositivesDroppedCount,
        warnings,
      });

      console.log(`Shift:   ${shiftRow.shift_id}`);
      console.log(`Repo:    ${resolved.repoPath} (${resolved.sourceKind})`);
      const sonarModeLabel = sonarClient
        ? `${sonarPrep.status}${sonarPrep.scanned ? `, scanned (${sonarPrep.ceTaskStatus ?? "ok"})` : ""}`
        : "local-only";
      console.log(
        `Sonar:   ${sonarPrep.sonarOrg}/${sonarPrep.sonarProjectKey} (${sonarModeLabel})${sonarPrep.dashboardUrl ? ` -> ${sonarPrep.dashboardUrl}` : ""}`,
      );
      console.log(
        `Scouted: ${scoutOut.discoveredCount} issue(s) (${scoutOut.insertedCount} new, ${scoutOut.skippedDuplicates} duplicates) | quality=${scoutOut.countsByPillar.quality} coverage=${scoutOut.countsByPillar.coverage} docs=${scoutOut.countsByPillar.docs} | falsePositivesDropped=${scoutOut.falsePositivesDroppedCount}`,
      );
      for (const warning of warnings) {
        console.log(`Warning: ${warning}`);
      }
      console.log(`Report:  ${scoutMdPath}`);
      return 0;
    } finally {
      repository.releaseLock("shift_runner", process.pid);
    }
  } finally {
    db.close();
  }
}

async function runAgentAssessCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const repository = new StateRepository(db);
  const ledger = new TokenBudgetLedger(db);
  const eventLogger = new ShiftEventLogger(db, env.runsDir);

  try {
    const shiftRow = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));
    if (!shiftRow) {
      console.error("No scouted shift found in SQLite. Run `/scout <repo>` first.");
      return 1;
    }

    const lock = repository.acquireOrRecoverLock(shiftRow.shift_id, "shift_runner", process.pid);
    if (!lock.acquired) {
      console.error(
        `Another Lark process (PID ${lock.activeOwnerPid}) is currently running on shift ${shiftRow.shift_id}.`,
      );
      return 1;
    }

    const harness = await startLarkHarness(env.stateDir, shiftRow.sonar_project_key);
    try {
      const modelBundle = flags["no-ai"] ? null : createModelBundleIfConfigured(env);
      const excludedTaskIds = parseExcludedTaskIdsFromMarkdown(env.runsDir, shiftRow.shift_id);

      const assessOut = await runAssessStage({
        shiftId: shiftRow.shift_id,
        repoRoot: shiftRow.repo_path,
        runsRootDir: env.runsDir,
        repository,
        eventLogger,
        ledger,
        harness,
        modelBundle,
        excludedTaskIds,
      });

      const snapshot = repository.getShiftSnapshot(shiftRow.shift_id);
      const totalGreen = snapshot.tasks.filter((t) => t.risk_tier === "TIER_1_GREEN").length;
      const totalYellow = snapshot.tasks.filter((t) => t.risk_tier === "TIER_2_YELLOW").length;
      const totalRed = snapshot.tasks.filter((t) => t.risk_tier === "TIER_3_RED").length;

      console.log(`Shift:      ${shiftRow.shift_id}`);
      console.log(`Repo:       ${shiftRow.repo_path}`);
      console.log(
        `Assessed:   ${assessOut.assessedCount} newly scored | Totals: green=${totalGreen} yellow=${totalYellow} red=${totalRed} (untouched)`,
      );
      console.log(`Assessment: ${assessOut.assessmentMarkdownPath}`);
      return 0;
    } finally {
      await harness.stop();
      repository.releaseLock("shift_runner", process.pid);
    }
  } finally {
    db.close();
  }
}

async function runAgentFixCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const repository = new StateRepository(db);
  const ledger = new TokenBudgetLedger(db);
  const eventLogger = new ShiftEventLogger(db, env.runsDir);
  const memory = new LarkMemoryService(env.stateDir);
  const publisher = new GitHubPublisher();

  const abortController = new AbortController();
  const handleSignal = (): void => {
    abortController.abort();
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);

  try {
    const shiftRow = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));
    if (!shiftRow) {
      console.error("No scouted shift found in SQLite. Run `/scout <repo>` first.");
      return 1;
    }

    if (!fs.existsSync(path.join(shiftRow.repo_path, ".git"))) {
      console.error(
        `Cannot run /fix: '${shiftRow.repo_path}' is not a git repository (.git missing). Worktree isolation requires a git repository.`,
      );
      return 1;
    }

    const pillarFilter = getPillarFlag(flags);
    const taskIdFilter = getStringFlag(flags, "task-id");
    if (taskIdFilter) {
      const targetTask = repository.getTask(taskIdFilter);
      if (!targetTask || targetTask.shift_id !== shiftRow.shift_id) {
        console.error(`Task '${taskIdFilter}' not found in shift ${shiftRow.shift_id}.`);
        return 1;
      }
      if (targetTask.status === "ESCALATED_RED" || targetTask.risk_tier === "TIER_3_RED") {
        console.error(
          `Refusing to auto-fix '${taskIdFilter}': classified as TIER_3_RED (intentionally untouched by policy). See assessment.md for the Security Architect advisory.`,
        );
        return 1;
      }
      if (targetTask.status !== "PENDING") {
        console.log(`Task '${taskIdFilter}' is already in status=${targetTask.status}. Nothing to fix.`);
        return 0;
      }
    }

    const excludedTaskIds = parseExcludedTaskIdsFromMarkdown(env.runsDir, shiftRow.shift_id);
    const pendingActionable = repository.listPendingTasks(shiftRow.shift_id).filter((t) => {
      if (excludedTaskIds.has(t.task_id)) return false;
      if (pillarFilter && t.pillar !== pillarFilter) return false;
      if (taskIdFilter && t.task_id !== taskIdFilter) return false;
      return true;
    });

    if (pendingActionable.length === 0 && repository.getInFlightTasks(shiftRow.shift_id).length === 0) {
      console.log(
        `No pending actionable tasks to fix in shift ${shiftRow.shift_id} (excluded via Markdown: ${excludedTaskIds.size}).`,
      );
      console.log(`Run /scout <repo> to discover new issues or /standup to view the report.`);
      return 0;
    }

    if (
      fs.existsSync(path.join(shiftRow.repo_path, "package.json")) &&
      !fs.existsSync(path.join(shiftRow.repo_path, "node_modules"))
    ) {
      console.log(
        `Warning: ${shiftRow.repo_path} has package.json but no node_modules; test verification may fail until dependencies are installed.`,
      );
    }

    const gitMeta = detectGitMetadata(shiftRow.repo_path);
    const dryRunPublish = isDryRunFlag(flags);
    const maxTasksRaw = getStringFlag(flags, "max-tasks");
    const maxTasksToProcess = maxTasksRaw ? Number(maxTasksRaw) : undefined;
    const testCommand = getStringFlag(flags, "test-cmd") ?? detectTestCommand(shiftRow.repo_path).detectedTestCommand;
    const sonarClient = createSonarClientIfEnabled(env, shiftRow.sonar_org, shiftRow.sonar_project_key);

    if (shiftRow.status !== "RUNNING") {
      repository.updateShiftStatus(shiftRow.shift_id, "RUNNING");
    }

    const harness = await startLarkHarness(env.stateDir, shiftRow.sonar_project_key);
    const modelBundle = createModelBundleIfConfigured(env);
    const tirionRunner = new HeadlessTirionRunner({
      routes: buildTirionRoutesFromEnv(env),
      executor: harness.createTirionExecutor(),
    });
    const baselineCoverage = loadLcovFile(resolveDefaultLcovPath(shiftRow.repo_path), shiftRow.repo_path);

    try {
      const result = await runShiftPipeline({
        shiftId: shiftRow.shift_id,
        repoRoot: shiftRow.repo_path,
        repoSlug: gitMeta.repoSlug,
        repoKey: shiftRow.sonar_project_key,
        baseBranch: shiftRow.default_branch,
        stateDir: env.stateDir,
        runsRootDir: env.runsDir,
        testCommand,
        tirionTimeoutSec: env.tirionTaskTimeoutSec,
        maxTaskTokens: env.maxTaskTokens,
        targetDurationSec: shiftRow.target_duration_sec,
        maxTasksToProcess:
          maxTasksToProcess && Number.isFinite(maxTasksToProcess) && maxTasksToProcess > 0
            ? maxTasksToProcess
            : undefined,
        dryRunPublish,
        skipInitialScout: true,
        autoAssessPending: true,
        keepShiftRunningOnLimit: true,
        ignoreShiftStartClock: true,
        pillarFilter,
        taskIdFilter,
        excludedTaskIds,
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

      if (result.autoAssessedCount > 0) {
        console.log(
          `Auto-Assessed ${result.autoAssessedCount} unassessed task(s) before fixing -> ${result.assessmentMarkdownPath ?? ""}`,
        );
      }
      console.log(
        `Shift ${result.shiftId} | status=${result.finalStatus} | fixedThisRun=${result.tasksFixed} | dryRun=${dryRunPublish} | green=${result.report.counts.greenReadyPrs} yellow=${result.report.counts.yellowDraftPrs} red=${result.report.counts.redEscalations} skipped=${result.report.counts.skippedBlocked} remaining=${result.report.counts.pendingRemaining}`,
      );
      if (result.assessmentMarkdownPath) {
        console.log(`Assessment: ${result.assessmentMarkdownPath}`);
      }
      const dashboardPath = path.resolve(env.runsDir, result.shiftId, "morning-report.html");
      if (result.latestCheckpointId) {
        console.log(
          `Checkpoint: ${result.latestCheckpointId} (${result.checkpointsWritten} saved via Omega)`,
        );
      }
      if (result.finalStatus !== "RUNNING") {
        console.log(`Dashboard:  ${dashboardPath}`);
      }

      let reportUrl: string | undefined;
      if (
        result.finalStatus !== "RUNNING" &&
        !flags["no-deploy"] &&
        env.pagesEnabled &&
        env.pagesRepo &&
        fs.existsSync(dashboardPath)
      ) {
        const dep = await deployMorningReportToGitHubPages({
          shiftId: result.shiftId,
          htmlPath: dashboardPath,
          repoSlug: env.pagesRepo,
          branch: env.pagesBranch,
          waitUntilLive: !flags["no-wait"],
          eventLogger,
        });
        if (dep.ok) {
          reportUrl = dep.reportUrl;
          console.log(`Live URL:   ${dep.reportUrl}${dep.liveVerified ? " (live)" : " (propagating)"}`);
        } else {
          console.warn(`Pages:      deploy failed (${dep.error ?? "unknown error"})`);
        }
      }

      if (result.finalStatus !== "RUNNING" && !flags["no-notify"]) {
        const slackRes = await notifyShiftCompletionViaSlack({
          payload: result.report,
          env,
          eventLogger,
          dashboardPath,
          reportUrl,
          dryRun: false,
        });
        if (slackRes.status === "sent") {
          console.log(`Slack:      sent (${slackRes.transport ?? "webhook"})`);
        } else if (slackRes.status === "failed") {
          console.warn(`Slack:      delivery failed (${slackRes.reason ?? "unknown error"})`);
        }

        const notifyRes = await notifyShiftCompletionViaWhatsApp({
          payload: result.report,
          env,
          eventLogger,
          dashboardPath,
          reportUrl,
          dryRun: false,
        });
        if (notifyRes.status === "sent") {
          console.log(`WhatsApp:   sent via CallMeBot (${notifyRes.maskedPhone ?? "configured"})`);
        } else if (notifyRes.status === "failed") {
          console.warn(`WhatsApp:   delivery failed (${notifyRes.reason ?? "unknown error"})`);
        }
      }
      return 0;
    } finally {
      await harness.stop();
    }
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    db.close();
  }
}

async function runAgentReportCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const db = openStateDatabase(path.resolve(env.stateDir, "state.sqlite"));
  try {
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, env.runsDir);
    const shift = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));

    if (!shift) {
      console.error("No shifts recorded in SQLite yet. Run `/scout <repo>` or `/nightshift <repo>` first.");
      return 1;
    }

    const modelBundle = flags["no-ai"] ? null : createModelBundleIfConfigured(env);
    const executiveBriefOverride = await synthesizeExecutiveBriefWithOmega({
      shiftId: shift.shift_id,
      repository,
      ledger,
      eventLogger,
      modelBundle,
    });

    const { payload, artifacts } = runReporterAgent({
      shiftId: shift.shift_id,
      runsRootDir: env.runsDir,
      repository,
      ledger,
      eventLogger,
      htmlRenderer: renderMorningStandupHtml,
      executiveBriefOverride,
    });

    console.log(
      `Shift ${payload.shift.shiftId} | status=${payload.shift.status} | green=${payload.counts.greenReadyPrs} yellow=${payload.counts.yellowDraftPrs} red=${payload.counts.redEscalations} skipped=${payload.counts.skippedBlocked} pending=${payload.counts.pendingRemaining} | crashes=${payload.shift.crashRecoveryCount}`,
    );
    console.log(`Brief:     ${payload.shift.executiveBrief}`);
    console.log(`Summary:   ${artifacts.markdownPath}`);
    if (artifacts.htmlPath) {
      console.log(`Dashboard: ${artifacts.htmlPath}`);
    }

    let reportUrl: string | undefined;
    const shouldDeploy =
      Boolean(artifacts.htmlPath) &&
      !flags["no-deploy"] &&
      Boolean(flags.deploy || (flags.notify && env.pagesEnabled && env.pagesRepo));
    if (shouldDeploy && artifacts.htmlPath) {
      const repoSlug = resolvePagesRepoSlug(flags, env);
      if (repoSlug) {
        if (isDryRunFlag(flags)) {
          reportUrl = buildGitHubPagesUrls(repoSlug, payload.shift.shiftId).reportUrl;
        } else {
          const dep = await deployMorningReportToGitHubPages({
            shiftId: payload.shift.shiftId,
            htmlPath: artifacts.htmlPath,
            repoSlug,
            branch: env.pagesBranch,
            waitUntilLive: !flags["no-wait"],
            eventLogger,
          });
          if (dep.ok) {
            reportUrl = dep.reportUrl;
            console.log(`Live URL:  ${dep.reportUrl}${dep.liveVerified ? " (live)" : " (propagating)"}`);
          } else {
            console.warn(`Pages:     deploy failed (${dep.error ?? "unknown error"})`);
          }
        }
      }
    }

    if (flags.notify) {
      const channel = (getStringFlag(flags, "channel") ?? "all").toLowerCase();
      const dryRun = isDryRunFlag(flags);
      if (channel === "all" || channel === "slack") {
        const slackRes = await notifyShiftCompletionViaSlack({
          payload,
          env,
          eventLogger,
          dashboardPath: artifacts.htmlPath ?? undefined,
          reportUrl,
          force: true,
          dryRun,
        });
        if (slackRes.status === "sent") {
          console.log(`Slack:     sent (${slackRes.transport ?? "webhook"})`);
        } else if (slackRes.status === "dry_run") {
          console.log("Slack:     [dry-run preview]\n" + slackRes.fallbackText);
        } else if (channel === "slack" || slackRes.status === "failed") {
          console.log(`Slack:     ${slackRes.status} (${slackRes.reason ?? ""})`);
        }
      }
      if (channel === "all" || channel === "whatsapp") {
        const notifyRes = await notifyShiftCompletionViaWhatsApp({
          payload,
          env,
          eventLogger,
          dashboardPath: artifacts.htmlPath ?? undefined,
          reportUrl,
          force: true,
          dryRun,
        });
        if (notifyRes.status === "sent") {
          console.log(`WhatsApp:  sent via CallMeBot (${notifyRes.maskedPhone ?? "configured"})`);
        } else if (notifyRes.status === "dry_run") {
          console.log("WhatsApp:  [dry-run preview]\n" + notifyRes.message);
        } else if (channel === "whatsapp" || notifyRes.status === "failed") {
          console.log(`WhatsApp:  ${notifyRes.status} (${notifyRes.reason ?? ""})`);
        }
      }
    }
    return 0;
  } finally {
    db.close();
  }
}

async function runShiftCommand(
  mode: "start" | "resume",
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const dbPath = path.resolve(env.stateDir, "state.sqlite");
  const db = openStateDatabase(dbPath);
  const repository = new StateRepository(db);
  const ledger = new TokenBudgetLedger(db);
  const eventLogger = new ShiftEventLogger(db, env.runsDir);
  const memory = new LarkMemoryService(env.stateDir);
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

    let targetRepoPath: string;
    let gitMeta: { remoteUrl: string; defaultBranch: string; repoSlug: string };
    let sonarProjectKey: string;
    let sonarOrg: string;
    let sonarClient: SonarQubeClient | null = null;
    let sonarDashboardUrl: string | null = null;
    let sonarProvisionMeta: {
      readonly status: "existing" | "created" | "failed" | "disabled";
      readonly scanned: boolean;
      readonly ceTaskStatus: string | null;
    } | null = null;
    const warnings: string[] = [];

    if (shiftRow) {
      targetRepoPath = path.resolve(getStringFlag(flags, "target") ?? shiftRow.repo_path);
      gitMeta = detectGitMetadata(targetRepoPath);
      sonarProjectKey =
        getStringFlag(flags, "sonar-project") ?? shiftRow.sonar_project_key ?? env.sonarProjectKey ?? "local";
      sonarOrg = getStringFlag(flags, "sonar-org") ?? shiftRow.sonar_org ?? env.sonarOrg ?? "local";
      sonarClient = flags["no-sonar"] ? null : createSonarClientIfEnabled(env, sonarOrg, sonarProjectKey);
      sonarDashboardUrl = sonarClient?.getDashboardUrl() ?? null;
    } else {
      const rawTarget = getStringFlag(flags, "target") ?? process.cwd();
      const resolved = await resolveRepoTarget({ rawTarget, stateDir: env.stateDir });
      targetRepoPath = resolved.repoPath;
      gitMeta = {
        remoteUrl: resolved.remoteUrl,
        defaultBranch: resolved.defaultBranch,
        repoSlug: resolved.repoSlug,
      };
      warnings.push(...resolved.warnings);

      const sonarPrep = await prepareSonarClientForTarget({
        env,
        flags,
        repoPath: resolved.repoPath,
        repoSlug: resolved.repoSlug,
      });
      sonarProjectKey = sonarPrep.sonarProjectKey;
      sonarOrg = sonarPrep.sonarOrg;
      sonarClient = sonarPrep.sonarClient;
      sonarDashboardUrl = sonarPrep.dashboardUrl;
      sonarProvisionMeta = {
        status: sonarPrep.status,
        scanned: sonarPrep.scanned,
        ceTaskStatus: sonarPrep.ceTaskStatus,
      };
      warnings.push(...sonarPrep.warnings);
    }

    if (!fs.existsSync(path.join(targetRepoPath, ".git"))) {
      console.error(
        `Target '${targetRepoPath}' is not a git repository (.git missing). Worktree isolation requires a git repository.`,
      );
      return 1;
    }

    const durationMin = getNumberFlag(flags, "duration-min", 360);
    const budgetCapUsd = getNumberFlag(flags, "budget", env.maxBudgetUsd);
    const maxTasksRaw = getStringFlag(flags, "max-tasks");
    const maxTasksToProcess = maxTasksRaw ? Number(maxTasksRaw) : undefined;
    const dryRunPublish = isDryRunFlag(flags);
    const testCommand = getStringFlag(flags, "test-cmd") ?? detectTestCommand(targetRepoPath).detectedTestCommand;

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

      if (sonarProvisionMeta && (sonarProvisionMeta.status === "created" || sonarProvisionMeta.scanned)) {
        eventLogger.append({
          shiftId: shiftRow.shift_id,
          eventType: "SONAR_PROVISIONED",
          agentName: "ScoutAgent",
          payload: {
            organization: sonarOrg,
            projectKey: sonarProjectKey,
            status: sonarProvisionMeta.status,
            scanned: sonarProvisionMeta.scanned,
            ceTaskStatus: sonarProvisionMeta.ceTaskStatus,
            dashboardUrl: sonarDashboardUrl,
          },
        });
      }
    }

    const harness = await startLarkHarness(env.stateDir, sonarProjectKey);
    const modelBundle = createModelBundleIfConfigured(env);

    const tirionRunner = new HeadlessTirionRunner({
      routes: buildTirionRoutesFromEnv(env),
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
        maxTasksToProcess:
          maxTasksToProcess && Number.isFinite(maxTasksToProcess) && maxTasksToProcess > 0
            ? maxTasksToProcess
            : undefined,
        dryRunPublish,
        autoAssessPending: true,
        warnings,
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
      if (sonarDashboardUrl) {
        console.log(`SonarCloud: ${sonarDashboardUrl}`);
      }
      if (result.scoutMarkdownPath) {
        console.log(`Scout MD:   ${result.scoutMarkdownPath}`);
      }
      if (result.assessmentMarkdownPath) {
        console.log(`Assessment: ${result.assessmentMarkdownPath}`);
      }
      const dashboardPath = path.resolve(env.runsDir, result.shiftId, "morning-report.html");
      if (result.latestCheckpointId) {
        console.log(
          `Checkpoint: ${result.latestCheckpointId} (${result.checkpointsWritten} saved via Omega)`,
        );
      }
      if (result.finalStatus !== "RUNNING") {
        console.log(`Dashboard:  ${dashboardPath}`);
      }

      let reportUrl: string | undefined;
      if (
        result.finalStatus !== "RUNNING" &&
        !flags["no-deploy"] &&
        env.pagesEnabled &&
        env.pagesRepo &&
        fs.existsSync(dashboardPath)
      ) {
        const dep = await deployMorningReportToGitHubPages({
          shiftId: result.shiftId,
          htmlPath: dashboardPath,
          repoSlug: env.pagesRepo,
          branch: env.pagesBranch,
          waitUntilLive: !flags["no-wait"],
          eventLogger,
        });
        if (dep.ok) {
          reportUrl = dep.reportUrl;
          console.log(`Live URL:   ${dep.reportUrl}${dep.liveVerified ? " (live)" : " (propagating)"}`);
        } else {
          console.warn(`Pages:      deploy failed (${dep.error ?? "unknown error"})`);
        }
      }

      if (result.finalStatus !== "RUNNING" && !flags["no-notify"]) {
        const slackRes = await notifyShiftCompletionViaSlack({
          payload: result.report,
          env,
          eventLogger,
          dashboardPath,
          reportUrl,
          dryRun: false,
        });
        if (slackRes.status === "sent") {
          console.log(`Slack:      sent (${slackRes.transport ?? "webhook"})`);
        } else if (slackRes.status === "failed") {
          console.warn(`Slack:      delivery failed (${slackRes.reason ?? "unknown error"})`);
        }

        const notifyRes = await notifyShiftCompletionViaWhatsApp({
          payload: result.report,
          env,
          eventLogger,
          dashboardPath,
          reportUrl,
          dryRun: false,
        });
        if (notifyRes.status === "sent") {
          console.log(`WhatsApp:   sent via CallMeBot (${notifyRes.maskedPhone ?? "configured"})`);
        } else if (notifyRes.status === "failed") {
          console.warn(`WhatsApp:   delivery failed (${notifyRes.reason ?? "unknown error"})`);
        }
      }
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
  env: LarkEnv,
): number {
  const db = openStateDatabase(path.resolve(env.stateDir, "state.sqlite"));
  try {
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, env.runsDir);
    const shift = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));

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
      `Shift ${payload.shift.shiftId} | status=${payload.shift.status} | green=${payload.counts.greenReadyPrs} yellow=${payload.counts.yellowDraftPrs} red=${payload.counts.redEscalations} skipped=${payload.counts.skippedBlocked} pending=${payload.counts.pendingRemaining} | crashes=${payload.shift.crashRecoveryCount}`,
    );
    if (mode === "render" && artifacts.htmlPath) {
      console.log(`Rendered: ${artifacts.htmlPath}`);
    }
    return 0;
  } finally {
    db.close();
  }
}

function resolvePagesRepoSlug(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): string | undefined {
  const fromFlag = getStringFlag(flags, "repo");
  if (fromFlag && fromFlag.includes("/")) {
    return fromFlag.trim();
  }
  if (env.pagesRepo && env.pagesRepo.includes("/")) {
    return env.pagesRepo.trim();
  }
  try {
    const meta = detectGitMetadata(process.cwd());
    if (meta.repoSlug && meta.repoSlug.includes("/")) {
      return meta.repoSlug;
    }
  } catch {
    // Not in a git repo with a GitHub origin
  }
  return undefined;
}

async function runReportDeployCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const repoSlug = resolvePagesRepoSlug(flags, env);
  if (!repoSlug) {
    console.error("Could not determine GitHub Pages repo. Pass --repo owner/repo or set LARK_PAGES_REPO in .env.");
    return 1;
  }

  const db = openStateDatabase(path.resolve(env.stateDir, "state.sqlite"));
  try {
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, env.runsDir);
    const shift = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));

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
      htmlRenderer: renderMorningStandupHtml,
    });

    if (!artifacts.htmlPath) {
      console.error("Failed to render morning-report.html before deploy.");
      return 1;
    }

    const dep = await deployMorningReportToGitHubPages({
      shiftId: payload.shift.shiftId,
      htmlPath: artifacts.htmlPath,
      repoSlug,
      branch: env.pagesBranch,
      waitUntilLive: !flags["no-wait"],
      eventLogger,
    });

    if (!dep.ok) {
      console.error(`GitHub Pages deploy failed: ${dep.error ?? "unknown error"}`);
      return 1;
    }

    console.log(`Deployed:   ${dep.reportUrl}${dep.liveVerified ? " (live)" : " (propagating)"}`);
    console.log(`Latest URL: ${dep.latestUrl}`);
    if (dep.pagesEnabledNow) {
      console.log(`Pages:      enabled on ${dep.repoSlug} (${dep.branch})`);
    }

    if (flags.notify) {
      const slackRes = await notifyShiftCompletionViaSlack({
        payload,
        env,
        eventLogger,
        dashboardPath: artifacts.htmlPath,
        reportUrl: dep.reportUrl,
        force: true,
      });
      if (slackRes.status === "sent") {
        console.log(`Slack:      sent (${slackRes.transport ?? "webhook"}) with live report link`);
      } else if (slackRes.status === "failed") {
        console.warn(`Slack:      delivery failed (${slackRes.reason ?? "unknown error"})`);
      }
    }

    return 0;
  } finally {
    db.close();
  }
}

async function runReportNotifyCommand(
  flags: Record<string, string | boolean>,
  env: LarkEnv,
): Promise<number> {
  const customText = getStringFlag(flags, "text");
  const dryRun = isDryRunFlag(flags);
  const channel = (getStringFlag(flags, "channel") ?? "all").toLowerCase();
  if (!["all", "slack", "whatsapp"].includes(channel)) {
    console.error(`Invalid --channel '${channel}'. Expected one of: all, slack, whatsapp.`);
    return 1;
  }

  const wantsSlack = channel === "all" || channel === "slack";
  const wantsWhatsApp = channel === "all" || channel === "whatsapp";
  const slackConfigured = Boolean(
    env.slackNotifyEnabled && (env.slackWebhookUrl || (env.slackBotToken && env.slackChannelId)),
  );
  const whatsappConfigured = Boolean(
    env.whatsappNotifyEnabled && env.callMeBotPhone && env.callMeBotApiKey,
  );

  if (customText) {
    if (dryRun) {
      if (wantsSlack) console.log("[Slack dry-run]\n" + customText);
      if (wantsWhatsApp) console.log("[WhatsApp dry-run]\n" + customText);
      return 0;
    }

    let sentAny = false;
    let hadFailure = false;

    if (wantsSlack && (channel === "slack" || slackConfigured)) {
      if (!slackConfigured) {
        console.error(
          "Missing Slack credentials. Set SLACK_WEBHOOK_URL (or SLACK_BOT_TOKEN + SLACK_CHANNEL_ID) in .env.",
        );
        hadFailure = true;
      } else {
        const res = env.slackWebhookUrl
          ? await sendSlackWebhookMessage({
              webhookUrl: env.slackWebhookUrl,
              payload: { text: customText, blocks: [{ type: "section", text: { type: "mrkdwn", text: customText } }] },
            })
          : await sendSlackBotMessage({
              botToken: env.slackBotToken!,
              channelId: env.slackChannelId!,
              payload: { text: customText, blocks: [{ type: "section", text: { type: "mrkdwn", text: customText } }] },
            });
        if (!res.ok) {
          console.error(`Slack send failed: ${res.error ?? "unknown error"}`);
          hadFailure = true;
        } else {
          console.log(`Slack: sent (${res.transport})`);
          sentAny = true;
        }
      }
    }

    if (wantsWhatsApp && (channel === "whatsapp" || whatsappConfigured)) {
      if (!whatsappConfigured) {
        console.error("Missing CallMeBot credentials. Set CALLMEBOT_PHONE and CALLMEBOT_API_KEY in .env.");
        hadFailure = true;
      } else {
        const res = await sendCallMeBotWhatsAppMessage({
          phone: env.callMeBotPhone!,
          apiKey: env.callMeBotApiKey!,
          baseUrl: env.callMeBotBaseUrl,
          text: customText,
        });
        if (!res.ok) {
          console.error(`WhatsApp send failed: ${res.error ?? "unknown error"}`);
          hadFailure = true;
        } else {
          console.log(`WhatsApp: sent via CallMeBot (${maskPhoneNumber(env.callMeBotPhone!)})`);
          sentAny = true;
        }
      }
    }

    if (!sentAny && !hadFailure) {
      console.error(
        "No notification channel configured. Set SLACK_WEBHOOK_URL or CALLMEBOT_PHONE + CALLMEBOT_API_KEY in .env.",
      );
      return 1;
    }
    return hadFailure ? 1 : 0;
  }

  const db = openStateDatabase(path.resolve(env.stateDir, "state.sqlite"));
  try {
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, env.runsDir);
    const shift = resolveShiftForStage(repository, getStringFlag(flags, "shift-id"));

    if (!shift) {
      console.error('No shifts recorded in SQLite yet. Pass --text "Hello" to send a test ping.');
      return 1;
    }

    const { payload, artifacts } = runReporterAgent({
      shiftId: shift.shift_id,
      runsRootDir: env.runsDir,
      repository,
      ledger,
      eventLogger,
      htmlRenderer: renderMorningStandupHtml,
    });

    let reportUrl = getStringFlag(flags, "report-url");
    const shouldDeploy =
      !reportUrl &&
      Boolean(artifacts.htmlPath) &&
      !flags["no-deploy"] &&
      Boolean(flags.deploy || (env.pagesEnabled && env.pagesRepo));
    if (shouldDeploy && artifacts.htmlPath) {
      const repoSlug = resolvePagesRepoSlug(flags, env);
      if (repoSlug) {
        if (dryRun) {
          reportUrl = buildGitHubPagesUrls(repoSlug, payload.shift.shiftId).reportUrl;
        } else {
          const dep = await deployMorningReportToGitHubPages({
            shiftId: payload.shift.shiftId,
            htmlPath: artifacts.htmlPath,
            repoSlug,
            branch: env.pagesBranch,
            waitUntilLive: !flags["no-wait"],
            eventLogger,
          });
          if (dep.ok) {
            reportUrl = dep.reportUrl;
            console.log(`Live URL: ${dep.reportUrl}${dep.liveVerified ? " (live)" : " (propagating)"}`);
          } else {
            console.warn(`Pages: deploy failed (${dep.error ?? "unknown error"})`);
          }
        }
      }
    }

    if (dryRun) {
      if (wantsSlack) {
        const slackPreview = await notifyShiftCompletionViaSlack({
          payload,
          env,
          dashboardPath: artifacts.htmlPath ?? undefined,
          reportUrl,
          dryRun: true,
        });
        console.log("[Slack dry-run]\n" + slackPreview.fallbackText + "\n" + JSON.stringify(slackPreview.messagePayload.blocks, null, 2));
      }
      if (wantsWhatsApp) {
        const waPreview = await notifyShiftCompletionViaWhatsApp({
          payload,
          env,
          dashboardPath: artifacts.htmlPath ?? undefined,
          reportUrl,
          dryRun: true,
        });
        console.log("[WhatsApp dry-run]\n" + waPreview.message);
      }
      return 0;
    }

    let sentAny = false;
    let hadFailure = false;

    if (wantsSlack && (channel === "slack" || slackConfigured)) {
      const slackRes = await notifyShiftCompletionViaSlack({
        payload,
        env,
        eventLogger,
        dashboardPath: artifacts.htmlPath ?? undefined,
        reportUrl,
        force: true,
      });
      if (slackRes.status === "sent") {
        console.log(`Slack: sent (${slackRes.transport ?? "webhook"}) for shift ${payload.shift.shiftId.slice(0, 8)}`);
        sentAny = true;
      } else {
        console.error(`Slack: ${slackRes.status} — ${slackRes.reason ?? "unknown error"}`);
        hadFailure = true;
      }
    }

    if (wantsWhatsApp && (channel === "whatsapp" || whatsappConfigured)) {
      const waRes = await notifyShiftCompletionViaWhatsApp({
        payload,
        env,
        eventLogger,
        dashboardPath: artifacts.htmlPath ?? undefined,
        reportUrl,
        force: true,
      });
      if (waRes.status === "sent") {
        console.log(`WhatsApp: sent via CallMeBot (${waRes.maskedPhone ?? "configured"}) for shift ${payload.shift.shiftId.slice(0, 8)}`);
        sentAny = true;
      } else {
        console.error(`WhatsApp: ${waRes.status} — ${waRes.reason ?? "unknown error"}`);
        hadFailure = true;
      }
    }

    if (!sentAny && !hadFailure) {
      console.error(
        "No notification channel configured. Set SLACK_WEBHOOK_URL or CALLMEBOT_PHONE + CALLMEBOT_API_KEY in .env.",
      );
      return 1;
    }
    return hadFailure ? 1 : 0;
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
  if (parsed.command === "agent:scout") {
    return runAgentScoutCommand(parsed.flags, env);
  }
  if (parsed.command === "agent:assess") {
    return runAgentAssessCommand(parsed.flags, env);
  }
  if (parsed.command === "agent:fix") {
    return runAgentFixCommand(parsed.flags, env);
  }
  if (parsed.command === "agent:report") {
    return runAgentReportCommand(parsed.flags, env);
  }
  if (parsed.command === "nightshift" || parsed.command === "shift:start") {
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
  if (parsed.command === "report:deploy") {
    return runReportDeployCommand(parsed.flags, env);
  }
  if (parsed.command === "report:notify") {
    return runReportNotifyCommand(parsed.flags, env);
  }

  console.log(
    [
      "Lark — Trust-First Autonomous Repo Maintainer",
      "",
      "Modular Agent Commands (also exposed as Tirion slash commands in .tirion/prompts/):",
      "  npm run dev -- agent scout [repoUrlOrPath] [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--new-shift]",
      "  npm run dev -- agent assess [--shift-id <uuid>]",
      "  npm run dev -- agent fix [maxTasks] [--dry-run] [--pillar quality|coverage|docs] [--task-id <id>]",
      "  npm run dev -- agent report [--shift-id <uuid>]",
      "  npm run dev -- nightshift [repoUrlOrPath] [--sonar-project <key>] [--sonar-scan] [--no-sonar] [--duration-min 375] [--budget 5.00] [--dry-run]",
      "",
      "Shift Management:",
      "  npm run dev -- doctor",
      "  npm run dev -- shift start --target <repoPath> [--sonar-project <key>] [--duration-min 375] [--budget 5.00] [--dry-run-publish]",
      "  npm run dev -- shift resume [--shift-id <uuid>] [--dry-run-publish]",
      "  npm run dev -- shift status [--shift-id <uuid>]",
      "  npm run dev -- report render [--shift-id <uuid>]",
      "  npm run dev -- report deploy [--shift-id <uuid>] [--repo owner/repo] [--notify]",
      "  npm run dev -- report notify [--channel slack|whatsapp|all] [--shift-id <uuid>] [--text \"...\"] [--dry-run]",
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
