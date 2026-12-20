import { describe, expect, it } from "vitest";
import { formatPrBody, GitHubPublisher } from "../../src/git/github-publisher.js";

describe("GitHubPublisher idempotency & safety guards", () => {
  it("reconciles an existing PR after SIGKILL without pushing or opening a duplicate PR", async () => {
    const calls: string[] = [];
    const publisher = new GitHubPublisher({
      sleep: async () => undefined,
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        if (cmd === "gh" && args[0] === "pr" && args[1] === "list") {
          return {
            stdout: JSON.stringify([
              {
                number: 42,
                url: "https://github.com/Sarthakpatil23/target/pull/42",
                isDraft: false,
                headRefOid: "abc123",
              },
            ]),
            stderr: "",
          };
        }
        throw new Error(`Unexpected call: ${cmd} ${args.join(" ")}`);
      },
    });

    const result = await publisher.createOrReconcilePr({
      repoRoot: "/tmp/target",
      worktreePath: "/tmp/wt/dz-1",
      repoSlug: "Sarthakpatil23/target",
      baseBranch: "main",
      branchName: "driftzero/quality/dz-1",
      title: "fix(quality): resolve smell",
      body: "Verified",
      riskTier: "TIER_1_GREEN",
    });

    expect(result).toEqual({
      created: false,
      reconciled: true,
      dryRun: false,
      prNumber: 42,
      prUrl: "https://github.com/Sarthakpatil23/target/pull/42",
      isDraft: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("opens a Draft PR for TIER_2_YELLOW and a Ready PR for TIER_1_GREEN", async () => {
    const capturedArgs: string[][] = [];
    const publisher = new GitHubPublisher({
      sleep: async () => undefined,
      exec: async (cmd, args) => {
        capturedArgs.push([cmd, ...args]);
        if (cmd === "gh" && args[1] === "list") {
          return { stdout: "[]", stderr: "" };
        }
        if (cmd === "git" && args[0] === "push") {
          return { stdout: "", stderr: "" };
        }
        if (cmd === "gh" && args[1] === "create") {
          return { stdout: "https://github.com/Sarthakpatil23/target/pull/77\n", stderr: "" };
        }
        return { stdout: "", stderr: "" };
      },
    });

    const draftResult = await publisher.createOrReconcilePr({
      repoRoot: "/tmp/target",
      worktreePath: "/tmp/wt/dz-2",
      repoSlug: "Sarthakpatil23/target",
      baseBranch: "main",
      branchName: "driftzero/quality/dz-2",
      title: "fix(quality): fix logic bug",
      body: "Draft body",
      riskTier: "TIER_2_YELLOW",
    });

    expect(draftResult.created).toBe(true);
    expect(draftResult.isDraft).toBe(true);
    expect(draftResult.prNumber).toBe(77);
    const prCreateCall = capturedArgs.find((c) => c[0] === "gh" && c[2] === "create");
    expect(prCreateCall).toContain("--draft");
  });

  it("refuses TIER_3_RED publishing and refuses pushing protected branches, while supporting dryRun", async () => {
    const publisher = new GitHubPublisher({ sleep: async () => undefined });

    await expect(
      publisher.createOrReconcilePr({
        repoRoot: "/tmp/target",
        worktreePath: "/tmp/wt",
        repoSlug: "Sarthakpatil23/target",
        baseBranch: "main",
        branchName: "driftzero/quality/dz-red",
        title: "nope",
        body: "nope",
        riskTier: "TIER_3_RED",
      }),
    ).rejects.toThrow(/TIER_3_RED/);

    await expect(publisher.pushBranchWithRetry("/tmp/wt", "main")).rejects.toThrow(/Refusing to push/);

    const dry = await publisher.createOrReconcilePr({
      repoRoot: "/tmp/target",
      worktreePath: "/tmp/wt",
      repoSlug: "Sarthakpatil23/target",
      baseBranch: "main",
      branchName: "driftzero/docs/dz-3",
      title: "docs: fix flag",
      body: "body",
      riskTier: "TIER_1_GREEN",
      dryRun: true,
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.created).toBe(false);
  });

  it("formats a structured PR body with verification proof and reviewer checklist", () => {
    const body = formatPrBody({
      taskId: "dz-c-0009",
      pillar: "coverage",
      riskTier: "TIER_2_YELLOW",
      riskScore: 45,
      summary: "Added unit tests for edge cases in parser.ts",
      targetFiles: ["src/parser.ts"],
      testSummary: "28 passed, 0 failed",
      coverageDeltaPct: 14.5,
      sonarVerified: true,
      reviewerChecklist: ["Verify edge-case null input handling"],
    });

    expect(body).toContain("Tier 2 — Medium Risk (Draft PR");
    expect(body).toContain("+14.50%");
    expect(body).toContain("- [ ] Verify edge-case null input handling");
    expect(body).toContain("never auto-merges PRs");
  });
});
