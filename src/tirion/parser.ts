import fs from "node:fs";

export type TirionExitClassification =
  | "SUCCESS"
  | "PROVIDER_QUOTA_EXHAUSTED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "TIMEOUT"
  | "INTERRUPTED"
  | "CONFIG_OR_USAGE_ERROR"
  | "OPERATION_FAILED";

export interface ParsedTirionResult {
  readonly exitCode: number;
  readonly classification: TirionExitClassification;
  readonly shouldFallbackProvider: boolean;
  readonly isDailyQuotaExhausted: boolean;
  readonly sessionId: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number | null;
  readonly lastMessage: string;
  readonly errorSummary: string | null;
}

const DAILY_QUOTA_PATTERN =
  /402|payment_required|insufficient_quota|insufficient_balance|daily allowance/i;
const RATE_LIMIT_PATTERN = /429|rate[_ -]?limit|resource_exhausted|too many requests/i;
const UNAVAILABLE_PATTERN =
  /503|502|504|service unavailable|econnreset|etimedout|connection lost|upstream/i;

function readNumericField(obj: Record<string, unknown>, keys: ReadonlyArray<string>): number {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return 0;
}

function extractUsageFromRecord(raw: Record<string, unknown>): {
  sessionId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
} {
  const usage =
    (typeof raw.usage === "object" && raw.usage !== null
      ? (raw.usage as Record<string, unknown>)
      : raw) as Record<string, unknown>;

  const sessionId =
    typeof raw.session_id === "string"
      ? raw.session_id
      : (typeof raw.sessionId === "string" ? raw.sessionId : null);

  const inputTokens = readNumericField(usage, [
    "input_tokens",
    "inputTokens",
    "prompt_tokens",
    "promptTokens",
  ]);
  const outputTokens = readNumericField(usage, [
    "output_tokens",
    "outputTokens",
    "completion_tokens",
    "completionTokens",
  ]);

  let estimatedCostUsd: number | null = null;
  for (const key of ["cost_usd", "costUsd", "total_cost_usd", "estimated_cost_usd"]) {
    const candidate = raw[key] ?? usage[key];
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      estimatedCostUsd = candidate;
      break;
    }
  }

  return { sessionId, inputTokens, outputTokens, estimatedCostUsd };
}

function parseJsonlUsage(jsonlText: string): {
  sessionId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
} {
  let sessionId: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostUsd: number | null = null;

  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const extracted = extractUsageFromRecord(obj);
      if (extracted.sessionId) {
        sessionId = extracted.sessionId;
      }
      if (extracted.inputTokens > 0) {
        inputTokens = Math.max(inputTokens, extracted.inputTokens);
      }
      if (extracted.outputTokens > 0) {
        outputTokens = Math.max(outputTokens, extracted.outputTokens);
      }
      if (extracted.estimatedCostUsd !== null) {
        estimatedCostUsd = extracted.estimatedCostUsd;
      }
    } catch {
      // Ignore non-JSON diagnostic lines
    }
  }

  return { sessionId, inputTokens, outputTokens, estimatedCostUsd };
}

export function classifyTirionExit(
  exitCode: number,
  combinedDiagnostics: string,
): {
  classification: TirionExitClassification;
  shouldFallbackProvider: boolean;
  isDailyQuotaExhausted: boolean;
} {
  if (exitCode === 0) {
    return {
      classification: "SUCCESS",
      shouldFallbackProvider: false,
      isDailyQuotaExhausted: false,
    };
  }
  if (exitCode === 130) {
    return {
      classification: "INTERRUPTED",
      shouldFallbackProvider: false,
      isDailyQuotaExhausted: false,
    };
  }
  if (exitCode === 2 || exitCode === 3) {
    return {
      classification: "CONFIG_OR_USAGE_ERROR",
      shouldFallbackProvider: exitCode === 3,
      isDailyQuotaExhausted: false,
    };
  }
  if (DAILY_QUOTA_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_QUOTA_EXHAUSTED",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: true,
    };
  }
  if (RATE_LIMIT_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_RATE_LIMITED",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
    };
  }
  if (exitCode === 75 || UNAVAILABLE_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_UNAVAILABLE",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
    };
  }
  if (exitCode === 143) {
    return {
      classification: "TIMEOUT",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
    };
  }
  return {
    classification: "OPERATION_FAILED",
    shouldFallbackProvider: false,
    isDailyQuotaExhausted: false,
  };
}

export function parseTirionExecution(input: {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly resultFilePath?: string;
  readonly lastMessageFilePath?: string;
}): ParsedTirionResult {
  let resultJson: Record<string, unknown> | null = null;
  if (input.resultFilePath && fs.existsSync(input.resultFilePath)) {
    try {
      resultJson = JSON.parse(fs.readFileSync(input.resultFilePath, "utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      resultJson = null;
    }
  }

  const lastMessage =
    input.lastMessageFilePath && fs.existsSync(input.lastMessageFilePath)
      ? fs.readFileSync(input.lastMessageFilePath, "utf8").trim()
      : "";

  const fromResultFile = resultJson ? extractUsageFromRecord(resultJson) : null;
  const fromJsonl = parseJsonlUsage(input.stdout);

  const sessionId = fromResultFile?.sessionId ?? fromJsonl.sessionId;
  const inputTokens =
    fromResultFile && fromResultFile.inputTokens > 0
      ? fromResultFile.inputTokens
      : fromJsonl.inputTokens;
  const outputTokens =
    fromResultFile && fromResultFile.outputTokens > 0
      ? fromResultFile.outputTokens
      : fromJsonl.outputTokens;
  const estimatedCostUsd = fromResultFile?.estimatedCostUsd ?? fromJsonl.estimatedCostUsd;

  const combinedDiagnostics = `${input.stderr}\n${input.stdout.slice(-2000)}`;
  const exitInfo = classifyTirionExit(input.exitCode, combinedDiagnostics);

  const errorSummary =
    input.exitCode === 0
      ? null
      : (input.stderr.trim().slice(0, 400) || `Tirion exited with code ${input.exitCode} (${exitInfo.classification})`);

  return {
    exitCode: input.exitCode,
    classification: exitInfo.classification,
    shouldFallbackProvider: exitInfo.shouldFallbackProvider,
    isDailyQuotaExhausted: exitInfo.isDailyQuotaExhausted,
    sessionId,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
    lastMessage,
    errorSummary,
  };
}
