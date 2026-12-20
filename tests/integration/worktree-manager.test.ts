import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildTaskBranchName,
  commitWorktreeChanges,
  createTaskWorktree,
  getWorktreeDiff,
  pruneOrphanWorktrees,
  removeTaskWorktree,
  resetTaskWorktree,
} from "../../src/git/worktree-manager.js";

const tempDirs: string[] = [];

function initTempGitRepo(): { repoRoot: string; worktreesRoot: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-git-int-"));
  tempDirs.push(base);
  const repoRoot = path.join(base, "repo");
  const worktreesRoot = path.join(base, "worktrees");
  fs.mkdirSync(path.join(repoRoot, "src"), { recursive: true });

  execFileSync("git", ["init", "-b", "main"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.email", "driftzero@example.com"], { cwd: repoRoot });
  execFileSync("git", ["config", "user.name", "DriftZero Test"], { cwd: repoRoot });
  fs.writeFileSync(path.join(repoRoot, "src/app.ts"), "export const v = 1;\n");
  execFileSync("git", ["add", "."], { cwd: repoRoot });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoRoot });

  return { repoRoot, worktreesRoot };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("WorktreeManager (real git repository integration)", () => {
  it("isolates edits & untracked tests in a worktree, resets cleanly, commits, and keeps main untouched", async () => {
    const { repoRoot, worktreesRoot } = initTempGitRepo();
    const initialMainSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();

    const handle = await createTaskWorktree({
      repoRoot,
      worktreesRoot,
      taskId: "dz-c-0001",
      pillar: "coverage",
      baseBranch: "main",
    });

    expect(handle.branchName).toBe(buildTaskBranchName("coverage", "dz-c-0001"));
    expect(fs.existsSync(handle.worktreePath)).toBe(true);

    // Edit a tracked file AND create a brand-new untracked test file (Pillar 2 scenario)
    fs.writeFileSync(path.join(handle.worktreePath, "src/app.ts"), "export const v = 2;\n");
    fs.mkdirSync(path.join(handle.worktreePath, "tests"), { recursive: true });
    fs.writeFileSync(
      path.join(handle.worktreePath, "tests/app.test.ts"),
      "export const testAdded = true;\n",
    );

    const diff = await getWorktreeDiff(handle.worktreePath);
    expect(diff.changedFiles).toContain("src/app.ts");
    expect(diff.changedFiles).toContain("tests/app.test.ts");
    expect(diff.insertions).toBeGreaterThanOrEqual(2);

    // Reset worktree between Attempt 1 and Attempt 2 -> must clean everything
    await resetTaskWorktree(repoRoot, handle.worktreePath, "main");
    const emptyDiff = await getWorktreeDiff(handle.worktreePath);
    expect(emptyDiff.changedFiles).toHaveLength(0);

    // Re-apply verified change and commit on isolated branch
    fs.writeFileSync(path.join(handle.worktreePath, "src/app.ts"), "export const v = 3;\n");
    const commitSha = await commitWorktreeChanges(handle.worktreePath, "test(coverage): add unit test");
    expect(commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(commitSha).not.toBe(initialMainSha);

    // Verify target repo main branch is 100% pristine and untouched
    const mainShaAfter = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
    const mainStatus = execFileSync("git", ["status", "--porcelain"], { cwd: repoRoot, encoding: "utf8" }).trim();
    expect(mainShaAfter).toBe(initialMainSha);
    expect(mainStatus).toBe("");

    await removeTaskWorktree({
      repoRoot,
      worktreePath: handle.worktreePath,
      branchName: handle.branchName,
      deleteLocalBranch: true,
    });
    expect(fs.existsSync(handle.worktreePath)).toBe(false);
  });

  it("prunes orphaned worktrees and stale index.lock after simulated SIGKILL crash", async () => {
    const { repoRoot, worktreesRoot } = initTempGitRepo();
    const orphan = await createTaskWorktree({
      repoRoot,
      worktreesRoot,
      taskId: "dz-q-orphan",
      pillar: "quality",
      baseBranch: "main",
    });

    // Simulate stale .git/index.lock from crashed git process
    const lockPath = path.join(repoRoot, ".git", "index.lock");
    fs.writeFileSync(lockPath, "");
    const staleDate = new Date(Date.now() - 120_000);
    fs.utimesSync(lockPath, staleDate, staleDate);

    const pruned = await pruneOrphanWorktrees({
      repoRoot,
      worktreesRoot,
      activeTaskIds: new Set(),
      staleLockAgeMs: 60_000,
    });

    expect(pruned.removedDirs).toContain(orphan.worktreePath);
    expect(pruned.prunedGitMetadata).toBe(true);
    expect(pruned.removedStaleIndexLock).toBe(true);
    expect(fs.existsSync(orphan.worktreePath)).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
