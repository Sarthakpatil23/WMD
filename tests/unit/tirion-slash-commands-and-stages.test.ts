import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCliArgs, runCli } from "../../src/cli.js";
import { GitHubPublisher } from "../../src/git/github-publisher.js";
import {
  buildSafeCloneDirName,
  deriveSonarProjectKeyForRepo,
  isRemoteRepoInput,
  normalizeRemoteRepoUrl,
  resolveRepoTarget,
  resolveSonarConfigForRepo,
} from "../../src/git/repo-resolver.js";
import { startLarkHarness } from "../../src/omega/harness.js";
import { LarkMemoryService } from "../../src/omega/memory.js";
import { runAssessStage, runShiftPipeline } from "../../src/omega/pipeline.js";
import { renderMorningStandupHtml } from "../../src/report/html-renderer.js";
import {
  parseExcludedTaskIdsFromMarkdown,
  writeAssessmentMarkdown,
  writeScoutIssuesMarkdown,
} from "../../src/report/stage-markdown.js";
import { openStateDatabase } from "../../src/state/db.js";
import { ShiftEventLogger } from "../../src/state/event-log.js";
import { TokenBudgetLedger } from "../../src/state/ledger.js";
import { computeTaskDedupeKey, StateRepository } from "../../src/state/repository.js";
import { HeadlessTirionRunner } from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/testorg/sample-app.git"], {
    cwd: dir,
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Tirion slash commands, repo resolver, stage Markdown, and modular pipeline", () => {
  it("parses all modular agent & nightshift CLI commands including positional targets and aliases", () => {
    expect(
      parseCliArgs(["agent", "scout", "https://github.com/org/repo", "--sonar-project", "org_repo"]),
    ).toEqual({
      command: "agent:scout",
      flags: { target: "https://github.com/org/repo", "sonar-project": "org_repo" },
    });

    expect(parseCliArgs(["agent", "assess"]).command).toBe("agent:assess");
    expect(parseCliArgs(["agent", "asses"]).command).toBe("agent:assess");

    expect(parseCliArgs(["agent", "fix", "3", "--dry-run", "--pillar=quality"])).toEqual({
      command: "agent:fix",
      flags: { "max-tasks": "3", "dry-run": true, pillar: "quality" },
    });

    expect(parseCliArgs(["agent", "report", "--no-ai"])).toEqual({
      command: "agent:report",
      flags: { "no-ai": true },
    });
    expect(parseCliArgs(["agent", "standup"]).command).toBe("agent:report");

    expect(parseCliArgs(["nightshift", "org/repo", "--dry-run", "--max-tasks=2"])).toEqual({
      command: "nightshift",
      flags: { target: "org/repo", "dry-run": true, "max-tasks": "2" },
    });
  });

  it("normalizes remote repo URLs safely, blocks injection inputs, and clones via mocked gitRunner", async () => {
    expect(isRemoteRepoInput("https://github.com/org/demo")).toBe(true);
    expect(isRemoteRepoInput("git@github.com:org/demo.git")).toBe(true);
    expect(isRemoteRepoInput("org/demo")).toBe(true);

    expect(normalizeRemoteRepoUrl("https://github.com/org/demo/tree/main")).toBe(
      "https://github.com/org/demo.git",
    );
    expect(normalizeRemoteRepoUrl("org/demo")).toBe("https://github.com/org/demo.git");
    expect(buildSafeCloneDirName("https://github.com/org/demo.git")).toBe("org__demo");

    expect(() => normalizeRemoteRepoUrl("-u=evil")).toThrow(/Invalid repository target/);
    expect(() => normalizeRemoteRepoUrl("file:///etc/passwd")).toThrow(/Unsupported file:\/\/ URL/);

    const stateDir = createTempDir("dz-resolver-");
    const calls: string[][] = [];

    const first = await resolveRepoTarget({
      rawTarget: "https://github.com/org/demo",
      stateDir,
      gitRunner: async (args) => {
        calls.push([...args]);
        if (args[0] === "clone") {
          const dest = args[3]!;
          fs.mkdirSync(path.join(dest, ".git"), { recursive: true });
          fs.writeFileSync(path.join(dest, ".git", "HEAD"), "ref: refs/heads/main\n");
          fs.writeFileSync(
            path.join(dest, ".git", "config"),
            '[remote "origin"]\n\turl = https://github.com/org/demo.git\n',
          );
          fs.writeFileSync(path.join(dest, "package.json"), JSON.stringify({ name: "demo" }));
        }
        return { stdout: "", stderr: "" };
      },
    });

    expect(first.sourceKind).toBe("cloned");
    expect(first.repoSlug).toBe("org/demo");
    expect(first.warnings.some((w) => w.includes("no node_modules"))).toBe(true);
    expect(calls[0]).toEqual(["clone", "--", "https://github.com/org/demo.git", first.repoPath]);

    // Second call reuses the cached clone and skips pull when dirty
    const second = await resolveRepoTarget({
      rawTarget: "https://github.com/org/demo",
      stateDir,
      gitRunner: async (args) => {
        if (args[0] === "status") {
          return { stdout: " M README.md\n", stderr: "" };
        }
        return { stdout: "", stderr: "" };
      },
    });
    expect(second.sourceKind).toBe("reused-clone");
    expect(second.warnings.some((w) => w.includes("skipped git pull"))).toBe(true);
  });

  it("prevents cross-repo SonarQube key leakage from .env onto unrelated repositories", () => {
    const repoA = createTempDir("dz-sonar-a-");
    const unrelated = resolveSonarConfigForRepo({
      repoPath: repoA,
      repoSlug: "someone/other-repo",
      envProjectKey: "Sarthakpatil23_WMD",
      envOrg: "sarthakpatil23",
      envToken: "tok",
    });
    expect(unrelated.enabled).toBe(false);
    expect(unrelated.sonarProjectKey).toBe("local");
    expect(unrelated.warning).toContain("Skipped .env SONAR_PROJECT_KEY");

    // Matching slug uses .env key cleanly
    const matching = resolveSonarConfigForRepo({
      repoPath: repoA,
      repoSlug: "Sarthakpatil23/WMD",
      envProjectKey: "Sarthakpatil23_WMD",
      envOrg: "sarthakpatil23",
      envToken: "tok",
    });
    expect(matching.enabled).toBe(true);
    expect(matching.sonarProjectKey).toBe("Sarthakpatil23_WMD");

    // sonar-project.properties in target repo always takes priority over .env
    fs.writeFileSync(
      path.join(repoA, "sonar-project.properties"),
      "sonar.organization=custom-org\nsonar.projectKey=custom-org_app\n",
    );
    const fromProps = resolveSonarConfigForRepo({
      repoPath: repoA,
      repoSlug: "someone/other-repo",
      envProjectKey: "Sarthakpatil23_WMD",
      envOrg: "sarthakpatil23",
      envToken: "tok",
    });
    expect(fromProps.enabled).toBe(true);
    expect(fromProps.sonarOrg).toBe("custom-org");
    expect(fromProps.sonarProjectKey).toBe("custom-org_app");

    // With autoProvision=true on an unlinked repo, derives a repo-specific org-scoped key (never leaks .env SONAR_PROJECT_KEY)
    const repoB = createTempDir("dz-sonar-b-");
    const autoCfg = resolveSonarConfigForRepo({
      repoPath: repoB,
      repoSlug: "Sarthakpatil23/Odoo-Hackathon",
      envProjectKey: "Sarthakpatil23_WMD",
      envOrg: "sarthakpatil23",
      envToken: "tok",
      autoProvision: true,
    });
    expect(autoCfg.enabled).toBe(true);
    expect(autoCfg.autoProvisionedKey).toBe(true);
    expect(autoCfg.sonarOrg).toBe("sarthakpatil23");
    expect(autoCfg.sonarProjectKey).toBe("Sarthakpatil23_Odoo-Hackathon");

    // External repo gets org-scoped key to avoid global SonarCloud collisions
    const extDerived = deriveSonarProjectKeyForRepo("typestack/class-validator", repoB, "sarthakpatil23");
    expect(extDerived.projectKey).toBe("sarthakpatil23_class-validator");
    expect(extDerived.candidateKeys).toEqual(["sarthakpatil23_class-validator", "typestack_class-validator"]);

    // disableSonar forces local-only even when autoProvision=true
    const disabled = resolveSonarConfigForRepo({
      repoPath: repoB,
      repoSlug: "Sarthakpatil23/Odoo-Hackathon",
      envProjectKey: "Sarthakpatil23_WMD",
      envOrg: "sarthakpatil23",
      envToken: "tok",
      autoProvision: true,
      disableSonar: true,
    });
    expect(disabled.enabled).toBe(false);
    expect(disabled.sonarProjectKey).toBe("local");
  });

  it("auto-runs assessment before /fix, fixes Green before Yellow, leaves Red untouched, honors Markdown opt-outs, and avoids false crash counts", async () => {
    const workspace = createTempDir("dz-stage-pipe-");
    const repoRoot = path.join(workspace, "target-repo");
    const stateDir = path.join(workspace, ".driftzero");
    const runsDir = path.join(workspace, "runs");
    fs.mkdirSync(path.join(repoRoot, "src"), { recursive: true });
    initTempGitRepo(repoRoot);

    fs.writeFileSync(path.join(repoRoot, "package.json"), JSON.stringify({ name: "sample-app", scripts: { test: "echo ok" } }));
    fs.writeFileSync(path.join(repoRoot, "src/util.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(repoRoot, "src/core.ts"), "export const b = 2;\n");
    fs.writeFileSync(path.join(repoRoot, "src/auth.ts"), "export const secret = 'x';\n");
    fs.writeFileSync(path.join(repoRoot, "README.md"), "# Sample\nRun `npm run bogus-script`.\n");
    execFileSync("git", ["add", "-A"], { cwd: repoRoot });
    execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoRoot });

    const db = openStateDatabase(path.join(stateDir, "state.sqlite"));
    const repository = new StateRepository(db);
    const ledger = new TokenBudgetLedger(db);
    const eventLogger = new ShiftEventLogger(db, runsDir);
    const memory = new LarkMemoryService(stateDir);
    const publisher = new GitHubPublisher();
    const harness = await startLarkHarness(stateDir, "local");

    try {
      // Simulate a shift scouted 12 hours ago (tests ignoreShiftStartClock loophole fix!)
      const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
      const shift = repository.createShift({
        repoPath: repoRoot,
        repoRemoteUrl: "https://github.com/testorg/sample-app.git",
        defaultBranch: "main",
        sonarOrg: "local",
        sonarProjectKey: "local",
        budgetCapUsd: 5,
        targetDurationSec: 3600,
      });
      db.prepare("UPDATE shifts SET started_at = ? WHERE shift_id = ?").run(twelveHoursAgo, shift.shift_id);

      // Insert 4 tasks: 1 Red (auth.ts), 1 Yellow (higher priority than Green!), 1 Green, 1 Green opted-out in Markdown
      repository.upsertTasks([
        {
          taskId: "dz-q-red1",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/auth.ts", "auth"),
          pillar: "quality",
          title: "Security hotspot in src/auth.ts",
          targetFiles: ["src/auth.ts"],
          sonarType: "SECURITY_HOTSPOT",
          sonarSeverity: "CRITICAL",
          evidence: { line: 1, message: "Hardcoded secret" },
          priorityScore: 99,
        },
        {
          taskId: "dz-q-yellow1",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("quality", "src/core.ts", "typescript:S100"),
          pillar: "quality",
          title: "Refactor core.ts",
          targetFiles: ["src/core.ts"],
          sonarType: "BUG",
          sonarSeverity: "MAJOR",
          evidence: { line: 1, message: "Bug in core" },
          priorityScore: 95,
        },
        {
          taskId: "dz-d-green1",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("docs", "README.md", "bogus-script"),
          pillar: "docs",
          title: "Remove bogus-script from README.md",
          targetFiles: ["README.md"],
          evidence: { kind: "dead_script", symbol: "bogus-script", docFile: "README.md", docLine: 2 },
          priorityScore: 80,
        },
        {
          taskId: "dz-d-optedout",
          shiftId: shift.shift_id,
          dedupeKey: computeTaskDedupeKey("docs", "README.md", "skipped-one"),
          pillar: "docs",
          title: "Opted out doc item",
          targetFiles: ["README.md"],
          evidence: { kind: "dead_script", symbol: "skipped-one", docFile: "README.md", docLine: 2 },
          priorityScore: 90,
        },
      ]);

      // Write scout-issues.md and simulate user unchecking `dz-d-optedout`
      const scoutMd = writeScoutIssuesMarkdown({
        shift: repository.getShiftOrThrow(shift.shift_id),
        tasks: repository.getShiftSnapshot(shift.shift_id).tasks,
        runsRootDir: runsDir,
      });
      const updatedScoutMd = fs
        .readFileSync(scoutMd, "utf8")
        .replace("- [x] `dz-d-optedout`", "- [ ] `dz-d-optedout`");
      fs.writeFileSync(scoutMd, updatedScoutMd, "utf8");
      expect(parseExcludedTaskIdsFromMarkdown(runsDir, shift.shift_id).has("dz-d-optedout")).toBe(true);

      // Run fix-only mode BEFORE /assess with maxTasksToProcess=1
      const fixedOrder: string[] = [];
      const mockTirion = new HeadlessTirionRunner({
        executor: async (req) => {
          const taskIdMatch = /^tirion:([^:]+):/.exec(req.label);
          const taskId = taskIdMatch?.[1] ?? "";
          fixedOrder.push(taskId);
          // Fix README.md cleanly inside the worktree
          fs.writeFileSync(path.join(req.cwd, "README.md"), "# Sample\nRun `npm test`.\n");
          return { exitCode: 0, stdout: '{"type":"result","session_id":"s1"}\n', stderr: "", durationMs: 25 };
        },
      });

      const fixResult = await runShiftPipeline({
        shiftId: shift.shift_id,
        repoRoot,
        repoSlug: "testorg/sample-app",
        repoKey: "local",
        baseBranch: "main",
        stateDir,
        runsRootDir: runsDir,
        testCommand: "npm test",
        tirionTimeoutSec: 60,
        maxTaskTokens: 100_000,
        targetDurationSec: 3600,
        maxTasksToProcess: 1,
        dryRunPublish: true,
        skipInitialScout: true,
        autoAssessPending: true,
        keepShiftRunningOnLimit: true,
        ignoreShiftStartClock: true,
        repository,
        ledger,
        eventLogger,
        harness,
        memory,
        tirionRunner: mockTirion,
        publisher,
        testRunner: async () => ({ exitCode: 0, passed: 5, failed: 0, durationMs: 10, outputTail: "5 passed" }),
        htmlRenderer: renderMorningStandupHtml,
      });

      // 1. Auto-assessment ran on all 4 tasks before fixing
      expect(fixResult.autoAssessedCount).toBe(4);
      expect(fixResult.recovery.crashRecoveryCount).toBe(0);
      expect(fixResult.assessmentMarkdownPath && fs.existsSync(fixResult.assessmentMarkdownPath)).toBe(true);

      // 2. Red task escalated untouched
      expect(repository.getTask("dz-q-red1")?.status).toBe("ESCALATED_RED");

      // 3. Opted-out task was skipped, and Green (`dz-d-green1`) was fixed BEFORE Yellow (`dz-q-yellow1`) even though Yellow had higher raw priority!
      expect(fixedOrder).toEqual(["dz-d-green1"]);
      expect(repository.getTask("dz-d-green1")?.status).toBe("COMPLETED");
      expect(repository.getTask("dz-d-optedout")?.status).toBe("PENDING");

      // 4. Because keepShiftRunningOnLimit=true and Yellow is still PENDING, shift remains RUNNING for next `/fix`
      expect(fixResult.finalStatus).toBe("RUNNING");

      // 5. Running runAssessStage again on already-assessed tasks is idempotent (0 newly assessed)
      const secondAssess = await runAssessStage({
        shiftId: shift.shift_id,
        repoRoot,
        runsRootDir: runsDir,
        repository,
        eventLogger,
        ledger,
        harness,
      });
      expect(secondAssess.assessedCount).toBe(0);
      const assessMdContent = fs.readFileSync(secondAssess.assessmentMarkdownPath, "utf8");
      expect(assessMdContent).toContain("Tier 1 — Green");
      expect(assessMdContent).toContain("Tier 3 — Red");
      expect(assessMdContent).toContain("dz-q-red1");
    } finally {
      await harness.stop();
      db.close();
    }
  });

  it("executes agent scout -> agent assess -> agent report end-to-end via CLI on an isolated temp repo (no real repo/network)", async () => {
    const workspace = createTempDir("dz-cli-stages-");
    const repoRoot = path.join(workspace, "fixture-repo");
    const stateDir = path.join(workspace, ".driftzero");
    const runsDir = path.join(workspace, "runs");
    fs.mkdirSync(path.join(repoRoot, "src"), { recursive: true });
    initTempGitRepo(repoRoot);
    fs.writeFileSync(path.join(repoRoot, "package.json"), JSON.stringify({ name: "fixture", scripts: { test: "vitest" } }));
    fs.writeFileSync(path.join(repoRoot, "src/index.ts"), "export const x = process.env.SECRET_ENV_MISSING;\n");
    fs.writeFileSync(path.join(repoRoot, "README.md"), "# Fixture\nRun `npm run missing-cmd`.\n");
    execFileSync("git", ["add", "-A"], { cwd: repoRoot });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoRoot });

    const prevState = process.env.LARK_STATE_DIR;
    const prevRuns = process.env.LARK_RUNS_DIR;
    process.env.LARK_STATE_DIR = stateDir;
    process.env.LARK_RUNS_DIR = runsDir;

    try {
      expect(await runCli(["agent", "scout", repoRoot, "--no-ai", "--no-sonar"])).toBe(0);
      expect(await runCli(["agent", "assess", "--no-ai"])).toBe(0);
      expect(await runCli(["agent", "report", "--no-ai"])).toBe(0);

      const shiftDirs = fs.readdirSync(runsDir);
      expect(shiftDirs.length).toBe(1);
      const shiftDir = path.join(runsDir, shiftDirs[0]!);
      expect(fs.existsSync(path.join(shiftDir, "scout-issues.md"))).toBe(true);
      expect(fs.existsSync(path.join(shiftDir, "assessment.md"))).toBe(true);
      expect(fs.existsSync(path.join(shiftDir, "summary.md"))).toBe(true);
      expect(fs.existsSync(path.join(shiftDir, "morning-report.html"))).toBe(true);

      // Verify writeAssessmentMarkdown preserves unchecked boxes if re-rendered with excludedTaskIds
      const db = openStateDatabase(path.join(stateDir, "state.sqlite"));
      try {
        const repo = new StateRepository(db);
        const shift = repo.getLatestShift()!;
        const tasks = repo.getShiftSnapshot(shift.shift_id).tasks;
        expect(tasks.length).toBeGreaterThan(0);
        const firstId = tasks[0]!.task_id;
        const rewritten = writeAssessmentMarkdown({
          shift,
          tasks,
          runsRootDir: runsDir,
          excludedTaskIds: new Set([firstId]),
        });
        expect(fs.readFileSync(rewritten, "utf8")).toContain(`- [ ] \`${firstId}\``);
      } finally {
        db.close();
      }
    } finally {
      if (prevState === undefined) delete process.env.LARK_STATE_DIR;
      else process.env.LARK_STATE_DIR = prevState;
      if (prevRuns === undefined) delete process.env.LARK_RUNS_DIR;
      else process.env.LARK_RUNS_DIR = prevRuns;
    }
  });
});
