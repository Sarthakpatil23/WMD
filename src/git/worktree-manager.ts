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
  return `driftzero/${pillar}/${safeId}`;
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

function linkNodeModulesIfAvailable(repoRoot: string, worktreePath: string): void {
  const sourceModules = path.join(repoRoot, "node_modules");
  const targetModules = path.join(worktreePath, "node_modules");
  if (!fs.existsSync(sourceModules) || fs.existsSync(targetModules)) {
    return;
  }
  try {
    fs.symlinkSync(sourceModules, targetModules, "dir");
  } catch {
    // Non-fatal: worktree can still run if node_modules is resolved upward or not needed
  }
}

function unlinkNodeModulesSymlink(worktreePath: string): void {
  const targetModules = path.join(worktreePath, "node_modules");
  try {
    const stat = fs.lstatSync(targetModules);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(targetModules);
    }
  } catch {
    // Not present or not a symlink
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
  unlinkNodeModulesSymlink(worktreePath);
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
    .filter((line) => line.length > 0 && line !== "node_modules" && !line.startsWith("node_modules/"));

  if (untrackedFiles.length > 0) {
    await runGit(worktreePath, ["add", "-N", "--", ...untrackedFiles]);
  }

  const changedRaw = await runGit(worktreePath, ["diff", "--name-only", "HEAD"]);
  const changedFiles = changedRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== "node_modules");

  if (changedFiles.length === 0) {
    return { unifiedDiff: "", changedFiles: [], insertions: 0, deletions: 0 };
  }

  const unifiedDiff = await runGit(worktreePath, ["diff", "--unified=0", "HEAD", "--", ...changedFiles]);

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

  const hadNodeModulesLink = (() => {
    try {
      return fs.lstatSync(path.join(worktreePath, "node_modules")).isSymbolicLink();
    } catch {
      return false;
    }
  })();

  if (hadNodeModulesLink) {
    unlinkNodeModulesSymlink(worktreePath);
  }

  await runGit(worktreePath, ["add", "-A"]);
  await runGit(worktreePath, ["commit", "--no-verify", "-m", commitMessage]);
  return runGit(worktreePath, ["rev-parse", "HEAD"]);
}

export async function removeTaskWorktree(options: {
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly branchName?: string | null;
  readonly deleteLocalBranch?: boolean;
}): Promise<void> {
  unlinkNodeModulesSymlink(options.worktreePath);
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
