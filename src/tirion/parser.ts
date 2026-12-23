import fs from "node:fs";
import { redactSecrets } from "../config/policy.js";

export type TirionExitClassification =
  | "SUCCESS"
  | "PROVIDER_QUOTA_EXHAUSTED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_AUTH_ERROR"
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
  readonly retryAfterSec: number | null;
  readonly sessionId: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedCostUsd: number | null;
  readonly lastMessage: string;
  readonly errorSummary: string | null;
}

export interface TirionProgressCheckpoint {
  readonly sessionId: string | null;
  readonly toolActions: ReadonlyArray<string>;
  readonly filesInspectedOrEdited: ReadonlyArray<string>;
  readonly partialOutputTail: string;
  readonly reasoningTail: string;
  readonly lastProviderError: string | null;
}

const DAILY_QUOTA_PATTERN =
  /402|payment_required|insufficient_quota|insufficient_balance|daily allowance/i;
const RATE_LIMIT_PATTERN = /429|rate[_ -]?limit|resource_exhausted|too many requests|quota exceeded/i;
const AUTH_ERROR_PATTERN = /\b(?:401|403)\b|invalid_api_key|unauthorized|api key not valid/i;
const UNAVAILABLE_PATTERN =
  /503|502|504|500|service unavailable|bad gateway|gateway timeout|econnreset|etimedout|connection lost|upstream|overloaded|server is busy/i;
const RETRY_AFTER_DURATION_PATTERN =
  /retry[-_ ]?after[:=\s]+(?:(\d+)\s*h(?:\s*(\d+)\s*m)?(?:\s*(\d+)\s*s)?|(\d+)\s*m(?:\s*(\d+)\s*s)?|(\d+)\s*s)\b/i;
const RETRY_AFTER_SECONDS_PATTERN = /retry[-_ ]?after[:=\s]+(\d{1,6})\b/i;

export function parseRetryAfterSeconds(text: string): number | null {
  const durMatch = RETRY_AFTER_DURATION_PATTERN.exec(text);
  if (durMatch) {
    if (durMatch[1] !== undefined) {
      const hours = Number(durMatch[1]);
      const mins = durMatch[2] ? Number(durMatch[2]) : 0;
      const secs = durMatch[3] ? Number(durMatch[3]) : 0;
      return hours * 3600 + mins * 60 + secs;
    }
    if (durMatch[4] !== undefined) {
      const mins = Number(durMatch[4]);
      const secs = durMatch[5] ? Number(durMatch[5]) : 0;
      return mins * 60 + secs;
    }
    if (durMatch[6] !== undefined) {
      return Number(durMatch[6]);
    }
  }
  const secMatch = RETRY_AFTER_SECONDS_PATTERN.exec(text);
  return secMatch ? Number(secMatch[1]) : null;
}

function readNumericField(obj: Record<string, unknown>, keys: ReadonlyArray<string>): number {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      return val;
    }
  }
  return 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function extractUsageFromRecord(raw: Record<string, unknown>): {
  sessionId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
} {
  const dataNode = asRecord(raw.data);
  const usageRoot =
    asRecord(raw.usage) ??
    asRecord(dataNode?.cost) ??
    asRecord(dataNode?.usage) ??
    dataNode ??
    raw;
  const usage = asRecord(usageRoot.turn) ?? usageRoot;

  let sessionId: string | null = null;
  for (const candidate of [raw.session_id, raw.sessionId, dataNode?.session_id, dataNode?.sessionId]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      sessionId = candidate.trim();
      break;
    }
  }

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
  const micros =
    usage.estimated_usd_micros ??
    usageRoot.estimated_usd_micros ??
    dataNode?.estimated_usd_micros;
  if (typeof micros === "number" && Number.isFinite(micros)) {
    estimatedCostUsd = Math.round((micros / 1_000_000) * 1_000_000) / 1_000_000;
  }

  if (estimatedCostUsd === null) {
    for (const key of ["cost_usd", "costUsd", "total_cost_usd", "estimated_cost_usd"]) {
      const candidate = raw[key] ?? usageRoot[key] ?? usage[key];
      if (typeof candidate === "number" && Number.isFinite(candidate)) {
        estimatedCostUsd = candidate;
        break;
      }
    }
  }

  return { sessionId, inputTokens, outputTokens, estimatedCostUsd };
}

function parseJsonlUsage(jsonlText: string): {
  sessionId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  diagnosticSnippets: string[];
} {
  let sessionId: string | null = null;
  let inputTokens = 0;
  let outputTokens = 0;
  let estimatedCostUsd: number | null = null;
  const diagnosticSnippets: string[] = [];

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

      const evType = typeof obj.type === "string" ? obj.type : "";
      if (
        evType === "provider_retry" ||
        evType === "provider_retry_refusal" ||
        evType === "error" ||
        evType === "run_outcome" ||
        evType === "warning"
      ) {
        diagnosticSnippets.push(line.slice(0, 400));
      }
    } catch {
      // Ignore non-JSON diagnostic lines
    }
  }

  return { sessionId, inputTokens, outputTokens, estimatedCostUsd, diagnosticSnippets };
}

function summarizeToolArgs(args: Record<string, unknown> | null): { summary: string; pathHint: string | null } {
  if (!args) {
    return { summary: "", pathHint: null };
  }
  const pathVal =
    typeof args.path === "string"
      ? args.path
      : (typeof args.file_path === "string"
          ? args.file_path
          : (typeof args.filePath === "string" ? args.filePath : null));

  if (pathVal) {
    const lineRange =
      typeof args.start_line === "number" && typeof args.end_line === "number"
        ? `:${args.start_line}-${args.end_line}`
        : "";
    return { summary: `${pathVal}${lineRange}`, pathHint: pathVal };
  }

  if (typeof args.command === "string") {
    return { summary: args.command.replace(/\s+/g, " ").trim().slice(0, 90), pathHint: null };
  }
  if (typeof args.pattern === "string") {
    return { summary: `pattern=${args.pattern.slice(0, 60)}`, pathHint: null };
  }

  const compact = JSON.stringify(args).slice(0, 80);
  return { summary: compact === "{}" ? "" : compact, pathHint: null };
}

/**
 * Extracts a compact, secret-redacted checkpoint of work already completed from a
 * partial/interrupted Tirion JSONL stream so a fallback key/model can continue
 * immediately without restarting from scratch.
 */
export function extractTirionProgressCheckpoint(
  jsonlText: string,
  lastMessage = "",
): TirionProgressCheckpoint {
  let sessionId: string | null = null;
  const startedCalls = new Map<string, { name: string; argSummary: string }>();
  const toolActions: string[] = [];
  const seenActions = new Set<string>();
  const filesSet = new Set<string>();
  const textChunks: string[] = [];
  const reasoningChunks: string[] = [];
  let lastProviderError: string | null = null;

  for (const rawLine of jsonlText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const evType = typeof obj.type === "string" ? obj.type : "";
      const dataNode = asRecord(obj.data);

      if (!sessionId) {
        const sid = obj.session_id ?? obj.sessionId ?? dataNode?.session_id ?? dataNode?.sessionId;
        if (typeof sid === "string" && sid.trim().length > 0) {
          sessionId = sid.trim();
        }
      }

      if (evType === "tool_call_started" && dataNode) {
        const callId = typeof dataNode.call_id === "string" ? dataNode.call_id : "";
        const name = typeof dataNode.name === "string" ? dataNode.name : "tool";
        const { summary, pathHint } = summarizeToolArgs(asRecord(dataNode.arguments));
        if (pathHint) {
          filesSet.add(pathHint);
        }
        if (callId) {
          startedCalls.set(callId, { name, argSummary: summary });
        }
      } else if (evType === "tool_call_completed" && dataNode) {
        const callId = typeof dataNode.call_id === "string" ? dataNode.call_id : "";
        const started = callId ? startedCalls.get(callId) : undefined;
        const name =
          started?.name ??
          (typeof dataNode.tool_name === "string"
            ? dataNode.tool_name
            : (typeof dataNode.name === "string" ? dataNode.name : "tool"));
        const status = typeof dataNode.status === "string" ? dataNode.status : "done";
        const entry = started?.argSummary
          ? `${name}(${started.argSummary}) -> ${status}`
          : `${name}() -> ${status}`;
        const redactedEntry = redactSecrets(entry);
        if (!seenActions.has(redactedEntry)) {
          seenActions.add(redactedEntry);
          toolActions.push(redactedEntry);
        }
      } else if (evType === "text_delta" && typeof obj.data === "string") {
        textChunks.push(obj.data);
      } else if (evType === "reasoning_delta" && typeof obj.data === "string") {
        reasoningChunks.push(obj.data);
      } else if (
        evType === "provider_retry" ||
        evType === "provider_retry_refusal" ||
        evType === "error"
      ) {
        lastProviderError = redactSecrets(JSON.stringify(obj.data ?? obj).slice(0, 260));
      }
    } catch {
      // Ignore malformed lines
    }
  }

  // Include any in-flight tool call that started right before interruption
  for (const [, started] of startedCalls) {
    const entry = redactSecrets(
      started.argSummary ? `${started.name}(${started.argSummary})` : `${started.name}()`,
    );
    const alreadyRecorded = toolActions.some((a) => a.startsWith(entry));
    if (!alreadyRecorded) {
      toolActions.push(`${entry} -> interrupted`);
    }
  }

  const rawText = (lastMessage.trim() || textChunks.join("").trim())
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");
  const rawReasoning = reasoningChunks.join("").trim();

  return {
    sessionId,
    toolActions: toolActions.slice(-15),
    filesInspectedOrEdited: [...filesSet].slice(0, 12),
    partialOutputTail: redactSecrets(rawText.slice(-900)),
    reasoningTail: redactSecrets(rawReasoning.slice(-600)),
    lastProviderError,
  };
}

export function classifyTirionExit(
  exitCode: number,
  combinedDiagnostics: string,
): {
  classification: TirionExitClassification;
  shouldFallbackProvider: boolean;
  isDailyQuotaExhausted: boolean;
  retryAfterSec: number | null;
} {
  const retryAfterSec = parseRetryAfterSeconds(combinedDiagnostics);

  if (exitCode === 0) {
    return {
      classification: "SUCCESS",
      shouldFallbackProvider: false,
      isDailyQuotaExhausted: false,
      retryAfterSec: null,
    };
  }
  if (exitCode === 130) {
    return {
      classification: "INTERRUPTED",
      shouldFallbackProvider: false,
      isDailyQuotaExhausted: false,
      retryAfterSec: null,
    };
  }
  if (exitCode === 2 || exitCode === 3) {
    return {
      classification: "CONFIG_OR_USAGE_ERROR",
      shouldFallbackProvider: exitCode === 3,
      isDailyQuotaExhausted: false,
      retryAfterSec: null,
    };
  }
  if (DAILY_QUOTA_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_QUOTA_EXHAUSTED",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: true,
      retryAfterSec,
    };
  }
  if (RATE_LIMIT_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_RATE_LIMITED",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
      retryAfterSec,
    };
  }
  if (AUTH_ERROR_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_AUTH_ERROR",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
      retryAfterSec: null,
    };
  }
  if (exitCode === 75 || UNAVAILABLE_PATTERN.test(combinedDiagnostics)) {
    return {
      classification: "PROVIDER_UNAVAILABLE",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
      retryAfterSec,
    };
  }
  if (exitCode === 143) {
    return {
      classification: "TIMEOUT",
      shouldFallbackProvider: true,
      isDailyQuotaExhausted: false,
      retryAfterSec: null,
    };
  }
  return {
    classification: "OPERATION_FAILED",
    shouldFallbackProvider: false,
    isDailyQuotaExhausted: false,
    retryAfterSec: null,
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

  const combinedDiagnostics = [
    input.stderr,
    fromJsonl.diagnosticSnippets.slice(-5).join("\n"),
    input.stdout.slice(-2000),
  ]
    .filter(Boolean)
    .join("\n");
  const exitInfo = classifyTirionExit(input.exitCode, combinedDiagnostics);

  const errorSummary =
    input.exitCode === 0
      ? null
      : redactSecrets(
          input.stderr.trim().slice(0, 400) ||
            `Tirion exited with code ${input.exitCode} (${exitInfo.classification})`,
        );

  return {
    exitCode: input.exitCode,
    classification: exitInfo.classification,
    shouldFallbackProvider: exitInfo.shouldFallbackProvider,
    isDailyQuotaExhausted: exitInfo.isDailyQuotaExhausted,
    retryAfterSec: exitInfo.retryAfterSec,
    sessionId,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
    lastMessage,
    errorSummary,
  };
}
