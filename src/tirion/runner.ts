import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { LarkEnv } from "../config/env.js";
import { redactSecrets, RETRY_POLICY } from "../config/policy.js";
import {
  extractTirionProgressCheckpoint,
  parseTirionExecution,
  type ParsedTirionResult,
  type TirionExitClassification,
  type TirionProgressCheckpoint,
} from "./parser.js";

const execFileAsync = promisify(execFile);

export interface TirionRoute {
  readonly providerProfile: string;
  readonly baseModel: string;
  readonly isFreeTier: boolean;
  /** Logical key-pool slot (e.g. "inferway#1", "inferway#2", "google#1") for key-wide circuit breaking & telemetry. */
  readonly keySlot?: string;
  /** Preference tier (0 = primary coding, 1 = secondary coding, 2 = cross-provider fallback); routes within a tier rotate round-robin. */
  readonly tier?: number;
  /** Optional per-invocation environment variables (e.g. INFERWAY_ACTIVE_API_KEY); never logged or written to disk. */
  readonly envOverrides?: Readonly<Record<string, string>>;
}

export interface GovernedCommandExecution {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export type GovernedTirionExecutor = (input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly label: string;
  readonly envOverrides?: Readonly<Record<string, string>>;
}) => Promise<GovernedCommandExecution>;

export type ContextCarryoverMode = "native_session_resume" | "structured_checkpoint_prompt";

export interface TirionRunRequest {
  readonly taskId: string;
  readonly attemptNumber: number;
  readonly worktreePath: string;
  readonly attemptArtifactsDir: string;
  readonly promptText: string;
  readonly timeoutSec: number;
  readonly onProviderFallback?: (event: {
    readonly fromRoute: TirionRoute;
    readonly toRoute: TirionRoute;
    readonly reason: string;
    readonly contextCarryoverMode: ContextCarryoverMode;
    readonly resumedSessionId: string | null;
  }) => void;
}

export interface TirionRunOutcome {
  readonly routeUsed: TirionRoute;
  readonly isFallback: boolean;
  readonly durationMs: number;
  readonly parsed: ParsedTirionResult;
  readonly promptFilePath: string;
  readonly resultFilePath: string;
  readonly jsonlLogPath: string;
  readonly hopsCount?: number;
  readonly contextResumed?: boolean;
}

interface CircuitState {
  consecutiveFailures: number;
  openUntilMs: number;
}

interface WorktreeProgressSnapshot {
  readonly statusShort: string;
  readonly diffStat: string;
  readonly diffExcerpt: string;
  readonly hasPartialEdits: boolean;
}

export const DEFAULT_TIRION_ROUTES: ReadonlyArray<TirionRoute> = [
  {
    providerProfile: "inferway",
    baseModel: "qwen/qwen4-35b-a3b-uncensored",
    isFreeTier: true,
    tier: 0,
  },
  {
    providerProfile: "inferway",
    baseModel: "inferway/qwen3.8-27b-uncensored",
    isFreeTier: true,
    tier: 1,
  },
  {
    providerProfile: "google",
    baseModel: "gemini-3-flash-preview",
    isFreeTier: true,
    tier: 2,
  },
];

const PROFILE_TO_BASE_MODEL: Readonly<Record<string, string>> = {
  "qwen4-35b-a3b-uncensored": "qwen/qwen4-35b-a3b-uncensored",
  "qwen3-8-27b-uncensored": "inferway/qwen3.8-27b-uncensored",
  "gemini-3-flash-preview": "gemini-3-flash-preview",
  "gemini-3-5-flash-lite": "gemini-3.5-flash-lite",
};

function resolveBaseModelName(profileOrModel: string): string {
  return PROFILE_TO_BASE_MODEL[profileOrModel] ?? profileOrModel;
}

export function hasTirionUserProviderProfile(
  profileName: string,
  userSettingsPath = path.join(os.homedir(), ".tirion", "config", "user-settings.toml"),
): boolean {
  try {
    if (!fs.existsSync(userSettingsPath)) {
      return false;
    }
    const content = fs.readFileSync(userSettingsPath, "utf8");
    return content.includes(`[provider_profiles.${profileName}]`);
  } catch {
    return false;
  }
}

/**
 * Builds the tiered, multi-key Tirion route pool from LarkEnv.
 * - Uses Tirion's `inferway_pool` env-backed profile (passing INFERWAY_ACTIVE_API_KEY per invocation)
 *   when present so ANY number of Inferway keys in `.env` rotate seamlessly without stale stored creds.
 * - Falls back to named stored profiles (`inferway`, `inferway_2`, `inferway_3`, ...) if `inferway_pool`
 *   is not configured on the host machine.
 * - Appends Google Gemini as the final cross-provider safety net when configured.
 */
export function buildTirionRoutesFromEnv(
  env: LarkEnv,
  options: { readonly useInferwayPoolProfile?: boolean } = {},
): ReadonlyArray<TirionRoute> {
  const routes: TirionRoute[] = [];
  const inferwayKeys =
    env.inferwayApiKeys.length > 0
      ? env.inferwayApiKeys
      : (env.inferwayApiKey ? [env.inferwayApiKey] : []);

  const primaryModel = resolveBaseModelName(env.tirionPrimaryProfile);
  const secondaryModel = resolveBaseModelName(env.tirionSecondaryProfile);
  const fallbackModel = resolveBaseModelName(env.tirionFallbackProfile);

  const usePoolProfile =
    options.useInferwayPoolProfile ?? hasTirionUserProviderProfile("inferway_pool");

  const makeInferwayRoute = (
    apiKey: string,
    keyIndex: number,
    baseModel: string,
    tier: number,
  ): TirionRoute => {
    const keyNum = keyIndex + 1;
    const keySlot = `inferway#${keyNum}`;
    if (usePoolProfile) {
      return {
        providerProfile: "inferway_pool",
        baseModel,
        isFreeTier: true,
        keySlot,
        tier,
        envOverrides: { INFERWAY_ACTIVE_API_KEY: apiKey },
      };
    }
    const profileName = keyNum === 1 ? "inferway" : `inferway_${keyNum}`;
    return {
      providerProfile: profileName,
      baseModel,
      isFreeTier: true,
      keySlot,
      tier,
    };
  };

  // Tier 0: Primary coding model across ALL Inferway keys (round-robin!)
  inferwayKeys.forEach((apiKey, idx) => {
    routes.push(makeInferwayRoute(apiKey, idx, primaryModel, 0));
  });

  // Tier 1: Secondary coding model across ALL Inferway keys (if distinct from primary)
  if (secondaryModel !== primaryModel) {
    inferwayKeys.forEach((apiKey, idx) => {
      routes.push(makeInferwayRoute(apiKey, idx, secondaryModel, 1));
    });
  }

  // Tier 2: Cross-provider Google Gemini fallback
  if (env.googleApiKey) {
    routes.push({
      providerProfile: "google",
      baseModel: fallbackModel,
      isFreeTier: true,
      keySlot: "google#1",
      tier: 2,
    });
  }

  return routes.length > 0 ? routes : DEFAULT_TIRION_ROUTES;
}

const defaultExecutor: GovernedTirionExecutor = async (input) => {
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(input.command, [...input.args], {
      cwd: input.cwd,
      timeout: input.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: input.envOverrides ? { ...process.env, ...input.envOverrides } : process.env,
    });
    return { exitCode: 0, stdout, stderr, durationMs: Date.now() - startedAt };
  } catch (error: unknown) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string };
    const exitCode = typeof err.code === "number" ? err.code : 1;
    return {
      exitCode,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? String(error),
      durationMs: Date.now() - startedAt,
    };
  }
};

function nextUtcMidnightMs(nowMs: number): number {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1, 0);
}

function routeIdentityKey(route: TirionRoute): string {
  return `${route.keySlot ?? route.providerProfile}:${route.providerProfile}:${route.baseModel}`;
}

function keySlotIdentity(route: TirionRoute): string | null {
  return route.keySlot ?? null;
}

export class ProviderCircuitBreaker {
  private readonly routeStates = new Map<string, CircuitState>();
  private readonly keySlotStates = new Map<string, CircuitState>();
  private readonly nowMs: () => number;

  constructor(options: { nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private getOpenUntilMs(route: TirionRoute): number {
    const now = this.nowMs();
    const routeUntil = this.routeStates.get(routeIdentityKey(route))?.openUntilMs ?? 0;
    const slotKey = keySlotIdentity(route);
    const slotUntil = slotKey ? (this.keySlotStates.get(slotKey)?.openUntilMs ?? 0) : 0;
    const maxUntil = Math.max(routeUntil, slotUntil);
    return maxUntil > now ? maxUntil : 0;
  }

  isOpen(route: TirionRoute): boolean {
    return this.getOpenUntilMs(route) > 0;
  }

  getCooldownRemainingMs(route: TirionRoute): number {
    const until = this.getOpenUntilMs(route);
    return until > 0 ? Math.max(0, until - this.nowMs()) : 0;
  }

  recordSuccess(route: TirionRoute): void {
    this.routeStates.delete(routeIdentityKey(route));
    const slotKey = keySlotIdentity(route);
    if (slotKey) {
      this.keySlotStates.delete(slotKey);
    }
  }

  recordFailure(
    route: TirionRoute,
    isDailyQuotaExhausted: boolean,
    options: {
      readonly classification?: TirionExitClassification;
      readonly retryAfterSec?: number | null;
    } = {},
  ): void {
    const now = this.nowMs();
    const rKey = routeIdentityKey(route);
    const currentRoute = this.routeStates.get(rKey) ?? { consecutiveFailures: 0, openUntilMs: 0 };
    currentRoute.consecutiveFailures += 1;

    const slotKey = keySlotIdentity(route);
    const currentSlot = slotKey
      ? (this.keySlotStates.get(slotKey) ?? { consecutiveFailures: 0, openUntilMs: 0 })
      : null;

    if (isDailyQuotaExhausted || options.classification === "PROVIDER_QUOTA_EXHAUSTED") {
      // Account-level daily quota hit: immediately cool down ALL models on this API key until UTC midnight!
      const until = nextUtcMidnightMs(now);
      currentRoute.openUntilMs = until;
      if (currentSlot && slotKey) {
        currentSlot.consecutiveFailures += 1;
        currentSlot.openUntilMs = Math.max(currentSlot.openUntilMs, until);
        this.keySlotStates.set(slotKey, currentSlot);
      }
    } else if (options.classification === "PROVIDER_RATE_LIMITED") {
      // 429 RPM/TPM limit: immediately rotate away from this API key for a smart cooldown window!
      // If provider reports a multi-hour Retry-After (e.g., Inferway's "8h 33m 05s" daily cap),
      // honor that full window (up to 12h) across the entire API key slot so we never waste retries.
      const hasRetryAfter =
        options.retryAfterSec !== null &&
        options.retryAfterSec !== undefined &&
        options.retryAfterSec > 0;
      const isLongQuotaReset = hasRetryAfter && options.retryAfterSec! >= 3_600;
      const until = isLongQuotaReset
        ? now + Math.min(12 * 3_600_000, options.retryAfterSec! * 1_000)
        : (() => {
            const retryMs = hasRetryAfter
              ? Math.min(300_000, Math.max(15_000, options.retryAfterSec! * 1_000))
              : RETRY_POLICY.rateLimitCooldownMs;
            const multiplier = Math.min(
              3,
              currentSlot ? currentSlot.consecutiveFailures + 1 : currentRoute.consecutiveFailures,
            );
            return now + retryMs * multiplier;
          })();
      currentRoute.openUntilMs = Math.max(currentRoute.openUntilMs, until);
      if (currentSlot && slotKey) {
        currentSlot.consecutiveFailures += 1;
        currentSlot.openUntilMs = Math.max(currentSlot.openUntilMs, until);
        this.keySlotStates.set(slotKey, currentSlot);
      }
    } else if (options.classification === "PROVIDER_AUTH_ERROR") {
      const until = now + RETRY_POLICY.circuitBreakerCooldownMs;
      currentRoute.openUntilMs = Math.max(currentRoute.openUntilMs, until);
      if (currentSlot && slotKey) {
        currentSlot.consecutiveFailures += 1;
        currentSlot.openUntilMs = Math.max(currentSlot.openUntilMs, until);
        this.keySlotStates.set(slotKey, currentSlot);
      }
    } else if (currentRoute.consecutiveFailures >= RETRY_POLICY.circuitBreakerFailureThreshold) {
      currentRoute.openUntilMs = now + RETRY_POLICY.circuitBreakerCooldownMs;
    } else if (
      options.classification === "PROVIDER_UNAVAILABLE" ||
      options.classification === "TIMEOUT"
    ) {
      currentRoute.openUntilMs = Math.max(
        currentRoute.openUntilMs,
        now + RETRY_POLICY.unavailableCooldownMs,
      );
    }

    this.routeStates.set(rKey, currentRoute);
  }
}

export function buildTirionCliArgs(options: {
  readonly worktreePath: string;
  readonly route: TirionRoute;
  readonly timeoutSec: number;
  readonly promptFilePath: string;
  readonly resultFilePath: string;
  readonly lastMessageFilePath: string;
  readonly sessionStorageDir: string;
  readonly resumeSessionId?: string | null;
}): ReadonlyArray<string> {
  const args: string[] = ["-C", options.worktreePath];

  if (options.resumeSessionId) {
    args.push("--resume", options.resumeSessionId, "--no-resume-picker");
  }

  args.push(
    "--build-provider-profile",
    options.route.providerProfile,
    "--build-base-model",
    options.route.baseModel,
    "--mode",
    "build",
    "--access",
    "auto",
    "--prompt-permission-mode",
    "auto-approve-ask",
    "--timeout",
    String(options.timeoutSec),
    "--format",
    "jsonl",
    "--result-file",
    options.resultFilePath,
    "--output-last-message",
    options.lastMessageFilePath,
    "--session-storage-dir",
    options.sessionStorageDir,
    "--prompt",
    `@${options.promptFilePath}`,
  );

  return args;
}

async function captureWorktreeProgressSnapshot(worktreePath: string): Promise<WorktreeProgressSnapshot> {
  const empty: WorktreeProgressSnapshot = {
    statusShort: "",
    diffStat: "",
    diffExcerpt: "",
    hasPartialEdits: false,
  };

  if (!fs.existsSync(path.join(worktreePath, ".git"))) {
    return empty;
  }

  try {
    const [statusRes, statRes, diffRes] = await Promise.all([
      execFileAsync("git", ["status", "--short"], { cwd: worktreePath, timeout: 5_000 }),
      execFileAsync("git", ["diff", "--stat"], { cwd: worktreePath, timeout: 5_000 }),
      execFileAsync("git", ["diff", "--unified=2"], { cwd: worktreePath, timeout: 5_000, maxBuffer: 2 * 1024 * 1024 }),
    ]);

    const statusShort = statusRes.stdout.trim();
    const diffStat = statRes.stdout.trim();
    const diffExcerpt = redactSecrets(diffRes.stdout.trim().slice(0, 3_500));
    return {
      statusShort,
      diffStat,
      diffExcerpt,
      hasPartialEdits: statusShort.length > 0 || diffExcerpt.length > 0,
    };
  } catch {
    return empty;
  }
}

/**
 * Compact continuation prompt used when natively resuming a Tirion session (`--resume <sess_id>`).
 * Avoids re-sending the full original prompt because the resumed session already holds all prior turns.
 */
export function buildNativeResumeHandoffPrompt(input: {
  readonly fromRoute: TirionRoute;
  readonly toRoute: TirionRoute;
  readonly reason: TirionExitClassification;
  readonly worktree: WorktreeProgressSnapshot;
  readonly checkpoint: TirionProgressCheckpoint;
}): string {
  const fromLabel = `${input.fromRoute.keySlot ?? input.fromRoute.providerProfile}/${input.fromRoute.baseModel}`;
  const toLabel = `${input.toRoute.keySlot ?? input.toRoute.providerProfile}/${input.toRoute.baseModel}`;

  const lines: string[] = [
    `# Seamless Provider Failover — Continue Task Immediately`,
    "",
    `The previous route (\`${fromLabel}\`) was interrupted by \`${input.reason}\`.`,
    `You (\`${toLabel}\`) have resumed the EXACT same session with full prior conversation & tool history already loaded.`,
    "",
    "## Mandatory Continuation Rules",
    "1. **Do NOT restart from the beginning** and do NOT re-read files already read earlier in this session unless you modified them.",
    "2. **Preserve all valid partial edits** already present in the worktree (see live disk snapshot below).",
    "3. Pick up immediately from the last incomplete step, finish the minimal scoped fix, run the fast targeted verification command, and end with the concise 2-sentence engineering summary.",
  ];

  if (input.worktree.hasPartialEdits) {
    lines.push("", "## Live Worktree State on Disk (Already Written by Previous Route)");
    if (input.worktree.statusShort) {
      lines.push("```", input.worktree.statusShort, "```");
    }
    if (input.worktree.diffStat) {
      lines.push("```", input.worktree.diffStat, "```");
    }
  } else {
    lines.push("", "## Live Worktree State on Disk", "- No files modified yet; continue directly into editing/verifying.");
  }

  if (input.checkpoint.toolActions.length > 0) {
    lines.push(
      "",
      "## Last Recorded Tool Actions Before Interruption",
      ...input.checkpoint.toolActions.slice(-5).map((action) => `- ${action}`),
    );
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Standalone rich handoff prompt used when native session resume is unavailable (e.g., first route
 * failed before persisting a session, or cross-provider session resume was rejected by Tirion).
 * Carries over tool actions, files inspected, partial findings, and live partial git diff so the
 * next model does NOT repeat completed investigation or overwrite partial progress.
 */
export function buildStandaloneCheckpointHandoffPrompt(input: {
  readonly originalPrompt: string;
  readonly fromRoute: TirionRoute;
  readonly toRoute: TirionRoute;
  readonly reason: TirionExitClassification;
  readonly worktree: WorktreeProgressSnapshot;
  readonly checkpoint: TirionProgressCheckpoint;
}): string {
  const fromLabel = `${input.fromRoute.keySlot ?? input.fromRoute.providerProfile}/${input.fromRoute.baseModel}`;
  const toLabel = `${input.toRoute.keySlot ?? input.toRoute.providerProfile}/${input.toRoute.baseModel}`;

  const handoffLines: string[] = [
    "",
    "---",
    "## Seamless Failover Context Carryover (Do NOT Restart From Scratch)",
    `- **Interrupted Route:** \`${fromLabel}\` (\`${input.reason}\`)`,
    `- **Continuing Route:** \`${toLabel}\``,
    "- **Directive:** Build directly on the completed investigation and partial edits below instead of repeating already-finished steps.",
  ];

  if (input.checkpoint.filesInspectedOrEdited.length > 0) {
    handoffLines.push(
      `- **Files Already Inspected/Touched:** ${input.checkpoint.filesInspectedOrEdited.join(", ")}`,
    );
  }

  if (input.checkpoint.toolActions.length > 0) {
    handoffLines.push("", "### Tool Actions Already Executed");
    for (const action of input.checkpoint.toolActions) {
      handoffLines.push(`- ${action}`);
    }
  }

  if (input.checkpoint.partialOutputTail) {
    handoffLines.push(
      "",
      "### Prior Model Partial Output / Findings",
      "```",
      input.checkpoint.partialOutputTail,
      "```",
    );
  } else if (input.checkpoint.reasoningTail) {
    handoffLines.push(
      "",
      "### Prior Model Partial Reasoning Tail",
      "```",
      input.checkpoint.reasoningTail,
      "```",
    );
  }

  if (input.worktree.hasPartialEdits) {
    handoffLines.push("", "### Partial Edits Already Present in Worktree (Keep & Complete Valid Changes)");
    if (input.worktree.statusShort) {
      handoffLines.push("```", input.worktree.statusShort, "```");
    }
    if (input.worktree.diffExcerpt) {
      handoffLines.push("```diff", input.worktree.diffExcerpt, "```");
    }
  }

  return `${input.originalPrompt.trimEnd()}\n${handoffLines.join("\n")}\n`;
}

function isResumeRejectedError(stderr: string, exitCode: number): boolean {
  if (exitCode === 0) {
    return false;
  }
  return (
    exitCode === 2 ||
    /resume|session.*not found|could not.*session|incompatible.*session|unknown.*session/i.test(stderr)
  );
}

function mergeCheckpoints(
  prev: TirionProgressCheckpoint | null,
  next: TirionProgressCheckpoint,
): TirionProgressCheckpoint {
  if (!prev) {
    return next;
  }
  const mergedActions = [...new Set([...prev.toolActions, ...next.toolActions])].slice(-18);
  const mergedFiles = [...new Set([...prev.filesInspectedOrEdited, ...next.filesInspectedOrEdited])].slice(0, 15);
  return {
    sessionId: next.sessionId ?? prev.sessionId,
    toolActions: mergedActions,
    filesInspectedOrEdited: mergedFiles,
    partialOutputTail: next.partialOutputTail || prev.partialOutputTail,
    reasoningTail: next.reasoningTail || prev.reasoningTail,
    lastProviderError: next.lastProviderError ?? prev.lastProviderError,
  };
}

function sameRoute(a: TirionRoute, b: TirionRoute): boolean {
  return (
    a.providerProfile === b.providerProfile &&
    a.baseModel === b.baseModel &&
    (a.keySlot ?? "") === (b.keySlot ?? "")
  );
}

export class HeadlessTirionRunner {
  private readonly routes: ReadonlyArray<TirionRoute>;
  private readonly executor: GovernedTirionExecutor;
  private readonly circuitBreaker: ProviderCircuitBreaker;
  private readonly tirionBinary: string;
  private readonly tierCursors = new Map<number, number>();

  constructor(
    options: {
      readonly routes?: ReadonlyArray<TirionRoute>;
      readonly executor?: GovernedTirionExecutor;
      readonly circuitBreaker?: ProviderCircuitBreaker;
      readonly tirionBinary?: string;
    } = {},
  ) {
    this.routes = options.routes && options.routes.length > 0 ? options.routes : DEFAULT_TIRION_ROUTES;
    this.executor = options.executor ?? defaultExecutor;
    this.circuitBreaker = options.circuitBreaker ?? new ProviderCircuitBreaker();
    this.tirionBinary = options.tirionBinary ?? "tirion";
  }

  getCircuitBreaker(): ProviderCircuitBreaker {
    return this.circuitBreaker;
  }

  getRoutes(): ReadonlyArray<TirionRoute> {
    return this.routes;
  }

  /**
   * Orders candidate routes by tier ascending, round-robin rotating keys within each tier
   * across tasks so RPM/TPM load spreads evenly across all healthy Inferway API keys.
   * Cooling-down routes are skipped while healthy routes exist; if all routes are cooling down,
   * selects the soonest-recovering route as last resort.
   */
  selectCandidateRoutes(): ReadonlyArray<TirionRoute> {
    const groupedByTier = new Map<number, TirionRoute[]>();
    this.routes.forEach((route, idx) => {
      const tier = route.tier ?? idx;
      const bucket = groupedByTier.get(tier) ?? [];
      bucket.push(route);
      groupedByTier.set(tier, bucket);
    });

    const sortedTiers = [...groupedByTier.keys()].sort((a, b) => a - b);
    const healthy: TirionRoute[] = [];
    const cooling: Array<{ route: TirionRoute; remainingMs: number }> = [];

    for (const tier of sortedTiers) {
      const group = groupedByTier.get(tier)!;
      const cursor = this.tierCursors.get(tier) ?? 0;
      const rotated = [
        ...group.slice(cursor % group.length),
        ...group.slice(0, cursor % group.length),
      ];
      this.tierCursors.set(tier, (cursor + 1) % group.length);

      for (const route of rotated) {
        const remainingMs = this.circuitBreaker.getCooldownRemainingMs(route);
        if (remainingMs === 0) {
          healthy.push(route);
        } else {
          cooling.push({ route, remainingMs });
        }
      }
    }

    if (healthy.length > 0) {
      return healthy;
    }

    cooling.sort((a, b) => a.remainingMs - b.remainingMs);
    return cooling.length > 0 ? [cooling[0]!.route] : [this.routes[0]!];
  }

  async runTaskAttempt(request: TirionRunRequest): Promise<TirionRunOutcome> {
    fs.mkdirSync(request.attemptArtifactsDir, { recursive: true });
    const basePromptFilePath = path.join(request.attemptArtifactsDir, "prompt.md");
    const resultFilePath = path.join(request.attemptArtifactsDir, "tirion-result.json");
    const lastMessageFilePath = path.join(request.attemptArtifactsDir, "tirion-last-message.md");
    const jsonlLogPath = path.join(request.attemptArtifactsDir, "tirion-stream.jsonl");
    const sessionStorageDir = path.join(request.attemptArtifactsDir, "tirion-session");

    fs.writeFileSync(basePromptFilePath, request.promptText, "utf8");

    const candidateRoutes = this.selectCandidateRoutes();
    const maxHops = Math.min(candidateRoutes.length, RETRY_POLICY.maxProviderSwitchesPerAttempt + 1);
    const primaryRoute = this.routes[0]!;

    let lastOutcome: TirionRunOutcome | null = null;
    let activePromptPath = basePromptFilePath;
    let activeResumeSessionId: string | null = null;
    let lastCheckpoint: TirionProgressCheckpoint | null = null;
    let lastFailedRoute: TirionRoute | null = null;
    let lastFailureClassification: TirionExitClassification | null = null;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalEstimatedCostUsd = 0;
    let hasCostEstimate = false;
    let totalDurationMs = 0;
    let hopsCount = 0;
    let contextResumed = false;

    for (let idx = 0; idx < maxHops; idx += 1) {
      const route = candidateRoutes[idx]!;
      hopsCount += 1;

      // Clear stale result/last-message from a previous failed hop before launching next hop
      if (idx > 0) {
        for (const stale of [resultFilePath, lastMessageFilePath]) {
          if (fs.existsSync(stale)) {
            fs.rmSync(stale, { force: true });
          }
        }
      }

      const routeLabel = route.keySlot ?? route.providerProfile;
      const runOnce = async (promptPath: string, resumeId: string | null): Promise<GovernedCommandExecution> => {
        const args = buildTirionCliArgs({
          worktreePath: request.worktreePath,
          route,
          timeoutSec: request.timeoutSec,
          promptFilePath: promptPath,
          resultFilePath,
          lastMessageFilePath,
          sessionStorageDir,
          resumeSessionId: resumeId,
        });

        return this.executor({
          command: this.tirionBinary,
          args,
          cwd: request.worktreePath,
          timeoutMs: (request.timeoutSec + 30) * 1_000,
          label: `tirion:${request.taskId}:attempt-${request.attemptNumber}:${routeLabel}:hop-${hopsCount}`,
          envOverrides: route.envOverrides,
        });
      };

      let execResult = await runOnce(activePromptPath, activeResumeSessionId);

      // Safety net: if native `--resume` was rejected by Tirion (e.g., cross-provider session schema mismatch),
      // immediately fall back on the SAME route with the standalone rich checkpoint prompt!
      if (
        activeResumeSessionId !== null &&
        isResumeRejectedError(execResult.stderr, execResult.exitCode) &&
        lastCheckpoint &&
        lastFailedRoute &&
        lastFailureClassification
      ) {
        const worktreeSnap = await captureWorktreeProgressSnapshot(request.worktreePath);
        const standalonePrompt = buildStandaloneCheckpointHandoffPrompt({
          originalPrompt: request.promptText,
          fromRoute: lastFailedRoute,
          toRoute: route,
          reason: lastFailureClassification,
          worktree: worktreeSnap,
          checkpoint: lastCheckpoint,
        });
        const standalonePath = path.join(
          request.attemptArtifactsDir,
          `prompt-handoff-standalone-hop-${hopsCount}.md`,
        );
        fs.writeFileSync(standalonePath, standalonePrompt, "utf8");
        activePromptPath = standalonePath;
        activeResumeSessionId = null;
        execResult = await runOnce(standalonePath, null);
      }

      // Persist per-hop stream and latest combined stream
      const hopJsonlPath = path.join(request.attemptArtifactsDir, `tirion-stream-hop-${hopsCount}.jsonl`);
      fs.writeFileSync(hopJsonlPath, execResult.stdout, "utf8");
      fs.writeFileSync(jsonlLogPath, execResult.stdout, "utf8");

      const parsed = parseTirionExecution({
        exitCode: execResult.exitCode,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
        resultFilePath,
        lastMessageFilePath,
      });

      totalDurationMs += execResult.durationMs;
      totalInputTokens += parsed.inputTokens;
      totalOutputTokens += parsed.outputTokens;
      if (parsed.estimatedCostUsd !== null) {
        totalEstimatedCostUsd += parsed.estimatedCostUsd;
        hasCostEstimate = true;
      }

      const aggregatedParsed: ParsedTirionResult = {
        ...parsed,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        estimatedCostUsd: hasCostEstimate
          ? Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000
          : null,
      };

      const isFallback = hopsCount > 1 || !sameRoute(route, primaryRoute);

      lastOutcome = {
        routeUsed: route,
        isFallback,
        durationMs: totalDurationMs,
        parsed: aggregatedParsed,
        promptFilePath: activePromptPath,
        resultFilePath,
        jsonlLogPath,
        hopsCount,
        contextResumed,
      };

      if (parsed.exitCode === 0) {
        this.circuitBreaker.recordSuccess(route);
        return lastOutcome;
      }

      if (parsed.shouldFallbackProvider) {
        this.circuitBreaker.recordFailure(route, parsed.isDailyQuotaExhausted, {
          classification: parsed.classification,
          retryAfterSec: parsed.retryAfterSec,
        });

        // Skip any remaining candidate routes that were just cooled down by the same keySlot (e.g., 402/429 on key#1)
        let nextIdx = idx + 1;
        while (nextIdx < maxHops && this.circuitBreaker.isOpen(candidateRoutes[nextIdx]!)) {
          nextIdx += 1;
        }
        const nextRoute = nextIdx < maxHops ? candidateRoutes[nextIdx] : undefined;

        if (nextRoute) {
          const rawCheckpoint = extractTirionProgressCheckpoint(execResult.stdout, parsed.lastMessage);
          const checkpoint = mergeCheckpoints(lastCheckpoint, rawCheckpoint);
          const sessionIdToResume = parsed.sessionId ?? checkpoint.sessionId;
          const worktreeSnap = await captureWorktreeProgressSnapshot(request.worktreePath);

          // Prefer native Tirion `--resume` when a session was established on disk; otherwise carry over structured checkpoint
          const canNativeResume = Boolean(sessionIdToResume && sessionIdToResume.length > 0);
          const carryoverMode: ContextCarryoverMode = canNativeResume
            ? "native_session_resume"
            : "structured_checkpoint_prompt";

          if (canNativeResume) {
            const resumePrompt = buildNativeResumeHandoffPrompt({
              fromRoute: route,
              toRoute: nextRoute,
              reason: parsed.classification,
              worktree: worktreeSnap,
              checkpoint,
            });
            const handoffPath = path.join(
              request.attemptArtifactsDir,
              `prompt-resume-hop-${hopsCount + 1}.md`,
            );
            fs.writeFileSync(handoffPath, resumePrompt, "utf8");
            activePromptPath = handoffPath;
            activeResumeSessionId = sessionIdToResume;
          } else {
            const standalonePrompt = buildStandaloneCheckpointHandoffPrompt({
              originalPrompt: request.promptText,
              fromRoute: route,
              toRoute: nextRoute,
              reason: parsed.classification,
              worktree: worktreeSnap,
              checkpoint,
            });
            const handoffPath = path.join(
              request.attemptArtifactsDir,
              `prompt-handoff-hop-${hopsCount + 1}.md`,
            );
            fs.writeFileSync(handoffPath, standalonePrompt, "utf8");
            activePromptPath = handoffPath;
            activeResumeSessionId = null;
          }

          lastCheckpoint = checkpoint;
          lastFailedRoute = route;
          lastFailureClassification = parsed.classification;
          contextResumed = true;

          request.onProviderFallback?.({
            fromRoute: route,
            toRoute: nextRoute,
            reason: parsed.classification,
            contextCarryoverMode: carryoverMode,
            resumedSessionId: activeResumeSessionId,
          });

          // Jump loop index so next iteration lands directly on `nextIdx`
          idx = nextIdx - 1;
          continue;
        }
      }

      return lastOutcome;
    }

    return lastOutcome!;
  }
}
