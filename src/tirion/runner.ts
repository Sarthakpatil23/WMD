import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { RETRY_POLICY } from "../config/policy.js";
import { parseTirionExecution, type ParsedTirionResult } from "./parser.js";

const execFileAsync = promisify(execFile);

export interface TirionRoute {
  readonly providerProfile: string;
  readonly baseModel: string;
  readonly isFreeTier: boolean;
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
}) => Promise<GovernedCommandExecution>;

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
}

interface CircuitState {
  consecutiveFailures: number;
  openUntilMs: number;
}

export const DEFAULT_TIRION_ROUTES: ReadonlyArray<TirionRoute> = [
  {
    providerProfile: "inferway",
    baseModel: "qwen/qwen4-35b-a3b-uncensored",
    isFreeTier: true,
  },
  {
    providerProfile: "inferway",
    baseModel: "inferway/qwen3.8-27b-uncensored",
    isFreeTier: true,
  },
  {
    providerProfile: "google",
    baseModel: "gemini-3-flash-preview",
    isFreeTier: true,
  },
];

const defaultExecutor: GovernedTirionExecutor = async (input) => {
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync(input.command, [...input.args], {
      cwd: input.cwd,
      timeout: input.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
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

export class ProviderCircuitBreaker {
  private readonly states = new Map<string, CircuitState>();
  private readonly nowMs: () => number;

  constructor(options: { nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private keyFor(route: TirionRoute): string {
    return `${route.providerProfile}:${route.baseModel}`;
  }

  isOpen(route: TirionRoute): boolean {
    const state = this.states.get(this.keyFor(route));
    if (!state) {
      return false;
    }
    return this.nowMs() < state.openUntilMs;
  }

  recordSuccess(route: TirionRoute): void {
    this.states.delete(this.keyFor(route));
  }

  recordFailure(route: TirionRoute, isDailyQuotaExhausted: boolean): void {
    const key = this.keyFor(route);
    const current = this.states.get(key) ?? { consecutiveFailures: 0, openUntilMs: 0 };
    current.consecutiveFailures += 1;

    if (isDailyQuotaExhausted) {
      current.openUntilMs = nextUtcMidnightMs(this.nowMs());
    } else if (current.consecutiveFailures >= RETRY_POLICY.circuitBreakerFailureThreshold) {
      current.openUntilMs = this.nowMs() + RETRY_POLICY.circuitBreakerCooldownMs;
    }

    this.states.set(key, current);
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
}): ReadonlyArray<string> {
  return [
    "-C",
    options.worktreePath,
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
  ];
}

export class HeadlessTirionRunner {
  private readonly routes: ReadonlyArray<TirionRoute>;
  private readonly executor: GovernedTirionExecutor;
  private readonly circuitBreaker: ProviderCircuitBreaker;
  private readonly tirionBinary: string;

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

  async runTaskAttempt(request: TirionRunRequest): Promise<TirionRunOutcome> {
    fs.mkdirSync(request.attemptArtifactsDir, { recursive: true });
    const promptFilePath = path.join(request.attemptArtifactsDir, "prompt.md");
    const resultFilePath = path.join(request.attemptArtifactsDir, "tirion-result.json");
    const lastMessageFilePath = path.join(request.attemptArtifactsDir, "tirion-last-message.md");
    const jsonlLogPath = path.join(request.attemptArtifactsDir, "tirion-stream.jsonl");
    const sessionStorageDir = path.join(request.attemptArtifactsDir, "tirion-session");

    fs.writeFileSync(promptFilePath, request.promptText, "utf8");

    const availableRoutes = this.routes.filter((route) => !this.circuitBreaker.isOpen(route));
    const candidateRoutes = availableRoutes.length > 0 ? availableRoutes : [this.routes[0]!];

    let lastOutcome: TirionRunOutcome | null = null;
    const primaryRoute = this.routes[0]!;

    for (let idx = 0; idx < candidateRoutes.length; idx += 1) {
      const route = candidateRoutes[idx]!;
      const args = buildTirionCliArgs({
        worktreePath: request.worktreePath,
        route,
        timeoutSec: request.timeoutSec,
        promptFilePath,
        resultFilePath,
        lastMessageFilePath,
        sessionStorageDir,
      });

      const execResult = await this.executor({
        command: this.tirionBinary,
        args,
        cwd: request.worktreePath,
        timeoutMs: (request.timeoutSec + 30) * 1_000,
        label: `tirion:${request.taskId}:attempt-${request.attemptNumber}:${route.providerProfile}`,
      });

      fs.writeFileSync(jsonlLogPath, execResult.stdout, "utf8");

      const parsed = parseTirionExecution({
        exitCode: execResult.exitCode,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
        resultFilePath,
        lastMessageFilePath,
      });

      const isFallback =
        route.providerProfile !== primaryRoute.providerProfile ||
        route.baseModel !== primaryRoute.baseModel;

      lastOutcome = {
        routeUsed: route,
        isFallback,
        durationMs: execResult.durationMs,
        parsed,
        promptFilePath,
        resultFilePath,
        jsonlLogPath,
      };

      if (parsed.exitCode === 0) {
        this.circuitBreaker.recordSuccess(route);
        return lastOutcome;
      }

      if (parsed.shouldFallbackProvider) {
        this.circuitBreaker.recordFailure(route, parsed.isDailyQuotaExhausted);
        const nextRoute = candidateRoutes[idx + 1];
        if (nextRoute) {
          request.onProviderFallback?.({
            fromRoute: route,
            toRoute: nextRoute,
            reason: parsed.classification,
          });
          continue;
        }
      }

      return lastOutcome;
    }

    return lastOutcome!;
  }
}
