import fs from "node:fs";
import path from "node:path";
import { createHandoffReceipt, type HandoffReceipt } from "@future-agi/omega-core";
import { createMemoryScopeRef } from "@future-agi/omega-memory";
import { defineHarness, type HarnessHandle, type MemoryView } from "@future-agi/omega-sdk";
import type { GovernedCommandExecution, GovernedTirionExecutor } from "../tirion/runner.js";

export interface DriftZeroHarnessContext {
  readonly handle: HarnessHandle;
  readonly rootDir: string;
  readonly verifiedMemoryView: MemoryView;
  readonly stop: () => Promise<void>;
  readonly createTirionExecutor: () => GovernedTirionExecutor;
  readonly issueHandoff: (input: {
    readonly fromAgent: string;
    readonly toAgent: string;
    readonly taskId: string;
    readonly summary: string;
    readonly reason?: string;
    readonly metadata?: Record<string, string | number | boolean | null>;
  }) => HandoffReceipt;
}

export async function startDriftZeroHarness(stateDir: string, repoKey: string): Promise<DriftZeroHarnessContext> {
  const rootDir = path.resolve(stateDir, "omega");
  fs.mkdirSync(rootDir, { recursive: true });

  const handle = await defineHarness({
    name: "driftzero-nightshift",
    rootDir,
    sandbox: "local",
  }).start();

  // Fail-closed read-only memory view: hides unverified claims by default (includeUnverified: false)
  const verifiedMemoryView = handle.defineMemoryView({
    id: "verified-repo-facts",
    scope: createMemoryScopeRef({ id: repoKey, scope: "workspace", workspaceId: repoKey }),
    includeUnverified: false,
  });

  const createTirionExecutor = (): GovernedTirionExecutor => {
    return async (input): Promise<GovernedCommandExecution> => {
      const startedAt = Date.now();
      const result = await handle.runGovernedCommand({
        command: input.command,
        args: input.args,
        cwd: input.cwd,
        subjectKind: "tirion-task-attempt",
        producer: "FixerAgent",
      });

      const receipt = result.receipt as unknown as {
        status?: string;
        exitCode?: number;
        stdout?: string;
        stderr?: string;
        evidence?: { exitCode?: number; stdout?: string; stderr?: string };
      };

      const rawExitCode =
        receipt.exitCode ??
        receipt.evidence?.exitCode ??
        (receipt.status === "passed" ? 0 : 1);

      return {
        exitCode: rawExitCode,
        stdout: receipt.stdout ?? receipt.evidence?.stdout ?? "",
        stderr: receipt.stderr ?? receipt.evidence?.stderr ?? "",
        durationMs: Date.now() - startedAt,
      };
    };
  };

  const issueHandoff: DriftZeroHarnessContext["issueHandoff"] = (input) =>
    createHandoffReceipt({
      from: { id: `agent:${input.fromAgent}`, agentName: input.fromAgent },
      to: { id: `agent:${input.toAgent}`, agentName: input.toAgent },
      workItem: input.taskId,
      stateSummary: input.summary,
      reason: input.reason,
      metadata: input.metadata,
    });

  return {
    handle,
    rootDir,
    verifiedMemoryView,
    stop: async () => {
      await handle.stop();
    },
    createTirionExecutor,
    issueHandoff,
  };
}
