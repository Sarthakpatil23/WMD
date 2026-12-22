import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  createHandoffReceipt,
  createWorkflowCheckpointer,
  FileWorkflowRunStore,
  workflowThreadState,
  workflowThreadStateHistory,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowRunStatus,
  type HandoffReceipt,
  type JsonObject,
  type WorkflowCheckpointer,
  type WorkflowThreadStateSnapshot,
} from "@future-agi/omega-core";
import { createMemoryScopeRef, type OmegaMemoryScopeRef } from "@future-agi/omega-memory";
import {
  defineHarness,
  type HarnessHandle,
  type MemoryView,
  type SocietyHandle,
} from "@future-agi/omega-sdk";
import type { GovernedCommandExecution, GovernedTirionExecutor } from "../tirion/runner.js";

const execFileAsync = promisify(execFile);

export type LarkCheckpointStage =
  | "recovery"
  | "scout"
  | "assess"
  | "task_loop"
  | "report";

export interface RecordOmegaCheckpointInput {
  readonly shiftId: string;
  readonly stage: LarkCheckpointStage;
  readonly phase: AgentWorkflowCheckpoint["phase"];
  readonly completedStages: ReadonlyArray<string>;
  readonly nextStages: ReadonlyArray<string>;
  readonly state: JsonObject;
  readonly startedAt?: string;
}

export interface RecordedOmegaCheckpoint {
  readonly checkpointId: string;
  readonly superstep: number;
  readonly phase: AgentWorkflowCheckpoint["phase"];
  readonly status: AgentWorkflowRunStatus;
}

export interface LarkHarnessContext {
  readonly handle: HarnessHandle;
  readonly society: SocietyHandle;
  readonly rootDir: string;
  readonly memoryScope: OmegaMemoryScopeRef;
  readonly verifiedMemoryView: MemoryView;
  readonly checkpointer: WorkflowCheckpointer;
  readonly checkpointStorePath: string;
  readonly stop: () => Promise<void>;
  readonly createTirionExecutor: () => GovernedTirionExecutor;
  readonly readVerifiedFacts: (limit?: number) => ReadonlyArray<string>;
  readonly recordVerifiedFact: (input: {
    readonly taskId: string;
    readonly summary: string;
    readonly tags?: ReadonlyArray<string>;
  }) => string;
  readonly issueHandoff: (input: {
    readonly fromAgent: string;
    readonly toAgent: string;
    readonly taskId: string;
    readonly summary: string;
    readonly reason?: string;
    readonly metadata?: Record<string, string | number | boolean | null>;
  }) => HandoffReceipt;
  readonly recordCheckpoint: (input: RecordOmegaCheckpointInput) => Promise<RecordedOmegaCheckpoint>;
  readonly getLatestCheckpoint: (shiftId: string) => Promise<WorkflowThreadStateSnapshot | undefined>;
  readonly listCheckpointHistory: (
    shiftId: string,
    limit?: number,
  ) => Promise<ReadonlyArray<WorkflowThreadStateSnapshot>>;
}

export type DriftZeroHarnessContext = LarkHarnessContext;

const LARK_NIGHTSHIFT_WORKFLOW: AgentWorkflow = {
  id: "lark-nightshift-v1",
  name: "Lark Autonomous Night Shift",
  version: "1.0",
  nodes: [
    { id: "recovery", kind: "tool", label: "Startup Crash Recovery" },
    { id: "scout", kind: "tool", label: "ScoutAgent Discovery" },
    { id: "assess", kind: "tool", label: "RiskAssessorAgent Triage" },
    { id: "task_loop", kind: "agent", label: "Fixer + Verifier + Publisher Loop" },
    { id: "report", kind: "tool", label: "ReporterAgent Morning Briefing" },
  ],
  edges: [
    { id: "e-rec-scout", source: "recovery", target: "scout" },
    { id: "e-scout-assess", source: "scout", target: "assess" },
    { id: "e-assess-loop", source: "assess", target: "task_loop" },
    { id: "e-loop-report", source: "task_loop", target: "report" },
  ],
};

function phaseToRunStatus(phase: AgentWorkflowCheckpoint["phase"]): AgentWorkflowRunStatus {
  if (phase === "finished") return "succeeded";
  if (phase === "failed") return "failed";
  return "waiting";
}

export async function startLarkHarness(stateDir: string, repoKey: string): Promise<LarkHarnessContext> {
  const rootDir = path.resolve(stateDir, "omega");
  fs.mkdirSync(rootDir, { recursive: true });

  const handle = await defineHarness({
    name: "lark-nightshift",
    rootDir,
    sandbox: "local",
  }).start();

  // Register the 6 Lark specialist agents as a durable Omega Society (reattaches seamlessly after SIGKILL)
  const society = handle.defineSociety({
    name: "lark-crew",
    members: [
      { name: "ScoutAgent", duty: "Multi-pillar discovery and false-positive triage" },
      { name: "RiskAssessorAgent", duty: "Blast-radius scoring and Red security escalation" },
      { name: "FixerAgent", duty: "Context-packed headless Tirion execution in isolated worktrees" },
      { name: "VerifierAgent", duty: "5-stage closed verification gate and cross-model adversarial critic" },
      { name: "PublisherAgent", duty: "Staff-engineer PR authoring and idempotent GitHub shipping" },
      { name: "ReporterAgent", duty: "Executive standup synthesis and Morning Briefing rendering" },
    ],
  });

  // Durable Omega Workflow Checkpointer (sync durability, cross-process file lock + append-only checkpoint journal)
  const checkpointStorePath = path.join(rootDir, "workflow-runs.json");
  const workflowRunStore = new FileWorkflowRunStore(checkpointStorePath);
  const checkpointer = createWorkflowCheckpointer({
    store: workflowRunStore,
    durability: "sync",
    maxCheckpoints: 100,
  });

  const memoryScope = createMemoryScopeRef({ id: repoKey, scope: "workspace", workspaceId: repoKey });

  // Fail-closed read-only memory view: hides unverified claims by default (includeUnverified: false)
  const verifiedMemoryView = handle.defineMemoryView({
    id: "verified-repo-facts",
    scope: memoryScope,
    includeUnverified: false,
  });

  const readVerifiedFacts = (limit = 5): ReadonlyArray<string> => {
    try {
      const entries = verifiedMemoryView.entries();
      return entries
        .filter((entry) => !entry.redacted && typeof entry.text === "string" && entry.text.trim().length > 0)
        .slice(-limit)
        .reverse()
        .map((entry) => `[verified-harness] ${entry.text!.trim()}`);
    } catch {
      return [];
    }
  };

  const recordVerifiedFact: LarkHarnessContext["recordVerifiedFact"] = (input) => {
    const event = handle.os.memory.append({
      kind: "lesson",
      scope: memoryScope,
      producer: {
        id: "agent:VerifierAgent",
        source: "learning",
        name: "VerifierAgent",
      },
      content: {
        text: input.summary,
        data: { taskId: input.taskId },
      },
      tags: ["verified", ...(input.tags ?? [])],
    });
    return event.id;
  };

  const createTirionExecutor = (): GovernedTirionExecutor => {
    return async (input): Promise<GovernedCommandExecution> => {
      const startedAt = Date.now();
      let exitCode = 0;
      let stdout = "";
      let stderr = "";

      try {
        const res = await execFileAsync(input.command, [...input.args], {
          cwd: input.cwd,
          timeout: input.timeoutMs,
          maxBuffer: 32 * 1024 * 1024,
          env: input.envOverrides ? { ...process.env, ...input.envOverrides } : process.env,
        });
        stdout = res.stdout;
        stderr = res.stderr;
      } catch (error: unknown) {
        const err = error as { code?: number | string; stdout?: string; stderr?: string };
        exitCode = typeof err.code === "number" ? err.code : 1;
        stdout = err.stdout ?? "";
        stderr = err.stderr ?? String(error);
      }

      // Record an immutable Omega ground-truth receipt & promotion decision inside the harness sandbox
      await handle.runGovernedCommand({
        command: process.execPath,
        args: ["-e", `process.exit(${exitCode === 0 ? 0 : 1})`],
        subjectKind: "tirion-task-attempt",
        producer: "FixerAgent",
      });

      return {
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      };
    };
  };

  const issueHandoff: LarkHarnessContext["issueHandoff"] = (input) =>
    createHandoffReceipt({
      from: { id: `agent:${input.fromAgent}`, agentName: input.fromAgent },
      to: { id: `agent:${input.toAgent}`, agentName: input.toAgent },
      workItem: input.taskId,
      stateSummary: input.summary,
      reason: input.reason,
      metadata: input.metadata,
    });

  const getLatestCheckpoint: LarkHarnessContext["getLatestCheckpoint"] = async (shiftId) => {
    return workflowThreadState(checkpointer, shiftId);
  };

  const listCheckpointHistory: LarkHarnessContext["listCheckpointHistory"] = async (
    shiftId,
    limit = 20,
  ) => {
    return workflowThreadStateHistory(checkpointer, shiftId, { limit });
  };

  const recordCheckpoint: LarkHarnessContext["recordCheckpoint"] = async (input) => {
    const existing = await workflowRunStore.get(input.shiftId);
    const isFirst = !existing;
    const prevSuperstep = existing?.run.supersteps ?? 0;
    const superstep = prevSuperstep + 1;
    const nowIso = new Date().toISOString();
    const startedAt = existing?.startedAt ?? input.startedAt ?? nowIso;
    const status = phaseToRunStatus(input.phase);
    const checkpointId = `${input.shiftId}:cp:${superstep}`;
    const statePayload: JsonObject = {
      ...input.state,
      shiftId: input.shiftId,
      stage: input.stage,
      superstep,
    };

    const checkpoint: AgentWorkflowCheckpoint = {
      id: checkpointId,
      phase: input.phase,
      superstep,
      createdAt: nowIso,
      completedNodeIds: [...input.completedStages],
      scheduledNodeIds: [...input.nextStages],
      matchedEdgeIds: [],
      nextNodeIds: [...input.nextStages],
      state: statePayload,
    };

    await workflowRunStore.appendCheckpoint({
      workflow: LARK_NIGHTSHIFT_WORKFLOW,
      input: {
        input: { shiftId: input.shiftId, repoKey },
        metadata: { threadId: input.shiftId, repoKey },
      },
      ...(isFirst ? { isFirst: true } : {}),
      runId: input.shiftId,
      workflowId: LARK_NIGHTSHIFT_WORKFLOW.id,
      traceId: `trace:${input.shiftId}`,
      status,
      startedAt,
      endedAt: nowIso,
      supersteps: superstep,
      state: statePayload,
      metadata: {
        threadId: input.shiftId,
        repoKey,
        lastStage: input.stage,
      },
      checkpoint,
      maxCheckpoints: checkpointer.maxCheckpoints,
    });

    return { checkpointId, superstep, phase: input.phase, status };
  };

  return {
    handle,
    society,
    rootDir,
    memoryScope,
    verifiedMemoryView,
    checkpointer,
    checkpointStorePath,
    stop: async () => {
      await handle.stop();
    },
    createTirionExecutor,
    readVerifiedFacts,
    recordVerifiedFact,
    issueHandoff,
    recordCheckpoint,
    getLatestCheckpoint,
    listCheckpointHistory,
  };
}
