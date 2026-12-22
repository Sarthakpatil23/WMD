import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DriftPillar } from "../config/policy.js";

const execFileAsync = promisify(execFile);

export interface WorktreeHandle {
  readonly taskId: string;
  readonly branchName: string;
  readonly worktreePath: string;
  readonly baseBranch: string;
}

export interface WorktreeDiffResult {
  readonly unifiedDiff: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly insertions: number;
  readonly deletions: number;
}

export interface OrphanPruneResult {
  readonly removedDirs: ReadonlyArray<string>;
  readonly prunedGitMetadata: boolean;
  readonly removedStaleIndexLock: boolean;
}

const PROTECTED_BRANCHES = new Set(["main", "master", "develop", "production"]);

export function buildTaskBranchName(pillar: DriftPillar, taskId: string): string {
  const safeId = taskId.replace(/[^a-zA-Z0-9._-]/g, "-");
  return `lark/${pillar}/${safeId}`;
}

async function runGit(cwd: string, args: ReadonlyArray<string>, timeoutMs = 60_000): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

async function branchExistsLocally(repoRoot: string, branchName: string): Promise<boolean> {
  try {
    await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`]);
    return true;
  } catch {
    return false;
  }
}

const SUBPACKAGE_DIRS = ["client", "server", "frontend", "backend", "web", "api", "app"] as const;

function getCandidateNodeModulesRelativePaths(repoRoot: string): ReadonlyArray<string> {
  const candidates: string[] = ["node_modules"];
  for (const sub of SUBPACKAGE_DIRS) {
    if (fs.existsSync(path.join(repoRoot, sub, "package.json"))) {
      candidates.push(path.join(sub, "node_modules"));
    }
  }
  return candidates;
}

function isNodeModulesPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  return (
    normalized === "node_modules" ||
    normalized.startsWith("node_modules/") ||
    normalized.endsWith("/node_modules") ||
    normalized.includes("/node_modules/")
  );
}

function linkNodeModulesIfAvailable(repoRoot: string, worktreePath: string): void {
  for (const relPath of getCandidateNodeModulesRelativePaths(repoRoot)) {
    const sourceModules = path.join(repoRoot, relPath);
    const targetModules = path.join(worktreePath, relPath);
    if (!fs.existsSync(sourceModules) || fs.existsSync(targetModules)) {
      continue;
    }
    const parentDir = path.dirname(targetModules);
    if (!fs.existsSync(parentDir)) {
      continue;
    }
    try {
      fs.symlinkSync(sourceModules, targetModules, "dir");
    } catch {
      // Non-fatal: worktree can still run if node_modules is resolved upward or not needed
    }
  }
}

function unlinkNodeModulesSymlinks(worktreePath: string): void {
  const targets = [
    path.join(worktreePath, "node_modules"),
    ...SUBPACKAGE_DIRS.map((sub) => path.join(worktreePath, sub, "node_modules")),
  ];
  for (const targetModules of targets) {
    try {
      const stat = fs.lstatSync(targetModules);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(targetModules);
      }
    } catch {
      // Not present or not a symlink
    }
  }
}

export async function createTaskWorktree(options: {
  readonly repoRoot: string;
  readonly worktreesRoot: string;
  readonly taskId: string;
  readonly pillar: DriftPillar;
  readonly baseBranch: string;
}): Promise<WorktreeHandle> {
  const branchName = buildTaskBranchName(options.pillar, options.taskId);
  const worktreePath = path.resolve(options.worktreesRoot, options.taskId);
  fs.mkdirSync(options.worktreesRoot, { recursive: true });

  // Clean up any pre-existing directory/worktree for this taskId safely
  if (fs.existsSync(worktreePath)) {
    await removeTaskWorktree({
      repoRoot: options.repoRoot,
      worktreePath,
      branchName,
      deleteLocalBranch: true,
    });
  } else if (await branchExistsLocally(options.repoRoot, branchName)) {
    await runGit(options.repoRoot, ["branch", "-D", branchName]);
  }

  await runGit(options.repoRoot, [
    "worktree",
    "add",
    "-b",
    branchName,
    worktreePath,
    options.baseBranch,
  ]);

  linkNodeModulesIfAvailable(options.repoRoot, worktreePath);

  return {
    taskId: options.taskId,
    branchName,
    worktreePath,
    baseBranch: options.baseBranch,
  };
}

export async function resetTaskWorktree(
  repoRoot: string,
  worktreePath: string,
  baseBranch: string,
): Promise<void> {
  unlinkNodeModulesSymlinks(worktreePath);
  await runGit(worktreePath, ["reset", "--hard", baseBranch]);
  await runGit(worktreePath, ["clean", "-fd"]);
  linkNodeModulesIfAvailable(repoRoot, worktreePath);
}

/**
 * Computes the complete diff against HEAD inside an isolated worktree,
 * including newly created untracked files (e.g., Pillar 2 unit tests) via intent-to-add
 * while excluding any symlinked node_modules directory.
 */
export async function getWorktreeDiff(worktreePath: string): Promise<WorktreeDiffResult> {
  const untrackedRaw = await runGit(worktreePath, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  const untrackedFiles = untrackedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isNodeModulesPath(line));

  if (untrackedFiles.length > 0) {
    await runGit(worktreePath, ["add", "-N", "--", ...untrackedFiles]);
  }

  const changedRaw = await runGit(worktreePath, ["diff", "--name-only", "HEAD"]);
  const changedFiles = changedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isNodeModulesPath(line));

  if (changedFiles.length === 0) {
    return { unifiedDiff: "", changedFiles: [], insertions: 0, deletions: 0 };
  }

  const unifiedDiff = await runGit(worktreePath, ["diff", "--unified=5", "HEAD", "--", ...changedFiles]);

  let insertions = 0;
  let deletions = 0;
  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      insertions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }

  return { unifiedDiff, changedFiles, insertions, deletions };
}

export async function commitWorktreeChanges(
  worktreePath: string,
  commitMessage: string,
): Promise<string> {
  const currentBranch = await runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (PROTECTED_BRANCHES.has(currentBranch)) {
    throw new Error(`Refusing to commit directly on protected branch '${currentBranch}'`);
  }

  unlinkNodeModulesSymlinks(worktreePath);

  await runGit(worktreePath, ["add", "-A"]);

  const hasGitName = await runGit(worktreePath, ["config", "user.name"]).then(() => true, () => false);
  const hasGitEmail = await runGit(worktreePath, ["config", "user.email"]).then(() => true, () => false);
  const identityArgs: string[] = [];
  if (!hasGitName) {
    identityArgs.push("-c", "user.name=Lark Bot");
  }
  if (!hasGitEmail) {
    // Use RFC 2606 .invalid domain so GitHub never attributes fallback commits to an unrelated @lark user
    identityArgs.push("-c", "user.email=lark-bot@localhost.invalid");
  }

  await runGit(worktreePath, [...identityArgs, "commit", "--no-verify", "-m", commitMessage]);
  return runGit(worktreePath, ["rev-parse", "HEAD"]);
}

export async function removeTaskWorktree(options: {
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly branchName?: string | null;
  readonly deleteLocalBranch?: boolean;
}): Promise<void> {
  unlinkNodeModulesSymlinks(options.worktreePath);
  try {
    await runGit(options.repoRoot, ["worktree", "remove", "--force", options.worktreePath]);
  } catch {
    if (fs.existsSync(options.worktreePath)) {
      fs.rmSync(options.worktreePath, { recursive: true, force: true });
    }
  }

  await runGit(options.repoRoot, ["worktree", "prune"]).catch(() => "");

  if (
    options.deleteLocalBranch &&
    options.branchName &&
    !PROTECTED_BRANCHES.has(options.branchName) &&
    (await branchExistsLocally(options.repoRoot, options.branchName))
  ) {
    await runGit(options.repoRoot, ["branch", "-D", options.branchName]).catch(() => "");
  }
}

export async function pruneOrphanWorktrees(options: {
  readonly repoRoot: string;
  readonly worktreesRoot: string;
  readonly activeTaskIds?: ReadonlySet<string>;
  readonly staleLockAgeMs?: number;
}): Promise<OrphanPruneResult> {
  const removedDirs: string[] = [];
  const activeIds = options.activeTaskIds ?? new Set<string>();

  if (fs.existsSync(options.worktreesRoot)) {
    for (const entry of fs.readdirSync(options.worktreesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || activeIds.has(entry.name)) {
        continue;
      }
      const orphanPath = path.join(options.worktreesRoot, entry.name);
      await removeTaskWorktree({
        repoRoot: options.repoRoot,
        worktreePath: orphanPath,
      });
      removedDirs.push(orphanPath);
    }
  }

  let prunedGitMetadata = false;
  try {
    await runGit(options.repoRoot, ["worktree", "prune"]);
    prunedGitMetadata = true;
  } catch {
    prunedGitMetadata = false;
  }

  let removedStaleIndexLock = false;
  const indexLockPath = path.join(options.repoRoot, ".git", "index.lock");
  if (fs.existsSync(indexLockPath)) {
    const ageMs = Date.now() - fs.statSync(indexLockPath).mtimeMs;
    if (ageMs >= (options.staleLockAgeMs ?? 60_000)) {
      fs.rmSync(indexLockPath, { force: true });
      removedStaleIndexLock = true;
    }
  }

  return { removedDirs, prunedGitMetadata, removedStaleIndexLock };
}
