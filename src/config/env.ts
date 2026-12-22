import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

const OptionalNonEmptyString = z
  .string()
  .trim()
  .transform((value) => (value.length === 0 ? undefined : value))
  .optional();

const RawEnvSchema = z.object({
  // Provider 1: Google AI Studio (Omega primary + Tirion plan/utility/fallback)
  GEMINI_API_KEY: OptionalNonEmptyString,
  GOOGLE_API_KEY: OptionalNonEmptyString,
  GOOGLE_OPENAI_BASE_URL: z
    .string()
    .trim()
    .url()
    .default("https://generativelanguage.googleapis.com/v1beta/openai"),
  OMEGA_PRIMARY_PROVIDER: z.string().trim().min(1).default("google"),
  OMEGA_PRIMARY_MODEL: z.string().trim().min(1).default("gemini-3-flash-preview"),
  OMEGA_FAST_MODEL: z.string().trim().min(1).default("gemini-3.5-flash-lite"),

  // Optional Judge BYOK overrides for Omega (allows any OpenAI-compatible endpoint)
  OMEGA_BASE_URL: OptionalNonEmptyString,
  OMEGA_API_KEY: OptionalNonEmptyString,

  // Provider 2: Inferway (Headless Tirion primary + multi-key pool + Omega fallback)
  INFERWAY_API_KEY: OptionalNonEmptyString,
  INFERWAY_API_KEYS: OptionalNonEmptyString,
  INFERWAY_BASE_URL: z.string().trim().url().default("https://api.inferway.ai/v1"),
  TIRION_PRIMARY_PROFILE: z.string().trim().min(1).default("qwen4-35b-a3b-uncensored"),
  TIRION_SECONDARY_PROFILE: z.string().trim().min(1).default("qwen3-8-27b-uncensored"),
  TIRION_FALLBACK_PROFILE: z.string().trim().min(1).default("gemini-3-flash-preview"),
  TIRION_UTILITY_PROFILE: z.string().trim().min(1).default("gemini-3-5-flash-lite"),

  // Timeouts & Budget Guardrails (LARK_* primary, DRIFTZERO_* legacy fallback)
  LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(120_000),
  TIRION_TASK_TIMEOUT_SEC: z.coerce.number().int().min(30).max(1_800).default(480),
  LARK_MAX_BUDGET_USD: z.coerce.number().min(0.01).max(500).optional(),
  LARK_MAX_TASK_TOKENS: z.coerce.number().int().min(10_000).max(2_000_000).optional(),
  LARK_STATE_DIR: OptionalNonEmptyString,
  LARK_RUNS_DIR: OptionalNonEmptyString,
  DRIFTZERO_MAX_BUDGET_USD: z.coerce.number().min(0.01).max(500).optional(),
  DRIFTZERO_MAX_TASK_TOKENS: z.coerce.number().int().min(10_000).max(2_000_000).optional(),
  DRIFTZERO_STATE_DIR: OptionalNonEmptyString,
  DRIFTZERO_RUNS_DIR: OptionalNonEmptyString,

  // SonarQube Cloud & GitHub
  SONAR_TOKEN: OptionalNonEmptyString,
  SONAR_ORG: OptionalNonEmptyString,
  SONAR_PROJECT_KEY: OptionalNonEmptyString,
  SONAR_BASE_URL: z.string().trim().url().default("https://sonarcloud.io"),
  SONAR_AUTO_PROVISION: z
    .string()
    .trim()
    .transform((v) => !["false", "0", "no", "off"].includes(v.toLowerCase()))
    .optional(),
  GITHUB_TOKEN: OptionalNonEmptyString,

  // Optional WhatsApp Notifications (CallMeBot)
  CALLMEBOT_PHONE: OptionalNonEmptyString,
  CALLMEBOT_API_KEY: OptionalNonEmptyString,
  CALLMEBOT_BASE_URL: z
    .string()
    .trim()
    .url()
    .default("https://api.callmebot.com/whatsapp.php"),
  WHATSAPP_NOTIFY_ENABLED: z
    .string()
    .trim()
    .transform((v) => !["false", "0", "no", "off"].includes(v.toLowerCase()))
    .optional(),

  // Optional Slack Notifications (Incoming Webhook or Bot Token)
  SLACK_WEBHOOK_URL: OptionalNonEmptyString,
  SLACK_BOT_TOKEN: OptionalNonEmptyString,
  SLACK_CHANNEL_ID: OptionalNonEmptyString,
  SLACK_NOTIFY_ENABLED: z
    .string()
    .trim()
    .transform((v) => !["false", "0", "no", "off"].includes(v.toLowerCase()))
    .optional(),

  // Optional GitHub Pages Live Report Deployment
  LARK_PAGES_REPO: OptionalNonEmptyString,
  LARK_PAGES_BRANCH: z.string().trim().min(1).default("gh-pages"),
  LARK_PAGES_ENABLED: z
    .string()
    .trim()
    .transform((v) => !["false", "0", "no", "off"].includes(v.toLowerCase()))
    .optional(),
});

export interface LarkEnv {
  readonly googleApiKey: string | undefined;
  readonly googleOpenAiBaseUrl: string;
  readonly omegaPrimaryProvider: string;
  readonly omegaPrimaryModel: string;
  readonly omegaFastModel: string;
  readonly omegaCustomBaseUrl: string | undefined;
  readonly omegaCustomApiKey: string | undefined;
  readonly inferwayApiKey: string | undefined;
  readonly inferwayApiKeys: ReadonlyArray<string>;
  readonly inferwayBaseUrl: string;
  readonly tirionPrimaryProfile: string;
  readonly tirionSecondaryProfile: string;
  readonly tirionFallbackProfile: string;
  readonly tirionUtilityProfile: string;
  readonly llmRequestTimeoutMs: number;
  readonly tirionTaskTimeoutSec: number;
  readonly maxBudgetUsd: number;
  readonly maxTaskTokens: number;
  readonly stateDir: string;
  readonly runsDir: string;
  readonly sonarToken: string | undefined;
  readonly sonarOrg: string | undefined;
  readonly sonarProjectKey: string | undefined;
  readonly sonarBaseUrl: string;
  readonly sonarAutoProvision: boolean;
  readonly githubToken: string | undefined;
  readonly callMeBotPhone: string | undefined;
  readonly callMeBotApiKey: string | undefined;
  readonly callMeBotBaseUrl: string;
  readonly whatsappNotifyEnabled: boolean;
  readonly slackWebhookUrl: string | undefined;
  readonly slackBotToken: string | undefined;
  readonly slackChannelId: string | undefined;
  readonly slackNotifyEnabled: boolean;
  readonly pagesRepo: string | undefined;
  readonly pagesBranch: string;
  readonly pagesEnabled: boolean;
}

export type DriftZeroEnv = LarkEnv;

export interface LoadEnvOptions {
  readonly envPath?: string;
  readonly source?: NodeJS.ProcessEnv;
  readonly requireProviderKey?: boolean;
  readonly requireSonar?: boolean;
}

/**
 * Collects all configured Inferway API keys from:
 *   1. INFERWAY_API_KEY
 *   2. Numbered INFERWAY_API_KEY_1, INFERWAY_API_KEY_2, INFERWAY_API_KEY_3, ... (sorted numerically)
 *   3. Comma/newline-delimited INFERWAY_API_KEYS
 * Deduplicates while preserving priority order.
 */
export function collectInferwayApiKeys(rawSource: NodeJS.ProcessEnv): ReadonlyArray<string> {
  const keys: string[] = [];
  const seen = new Set<string>();

  const pushKey = (candidate: string | undefined): void => {
    if (!candidate) {
      return;
    }
    const trimmed = candidate.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      return;
    }
    seen.add(trimmed);
    keys.push(trimmed);
  };

  pushKey(rawSource.INFERWAY_API_KEY);

  const numbered: Array<{ index: number; value: string }> = [];
  for (const [envName, envVal] of Object.entries(rawSource)) {
    const match = /^INFERWAY_API_KEY_(\d+)$/.exec(envName);
    if (match && typeof envVal === "string" && envVal.trim().length > 0) {
      numbered.push({ index: Number(match[1]), value: envVal.trim() });
    }
  }
  numbered.sort((a, b) => a.index - b.index);
  for (const entry of numbered) {
    pushKey(entry.value);
  }

  if (typeof rawSource.INFERWAY_API_KEYS === "string" && rawSource.INFERWAY_API_KEYS.trim().length > 0) {
    for (const token of rawSource.INFERWAY_API_KEYS.split(/[\s,;]+/)) {
      pushKey(token);
    }
  }

  return keys;
}

function resolveDefaultStateDir(): string {
  const larkDb = path.resolve(".lark", "state.sqlite");
  const legacyDb = path.resolve(".driftzero", "state.sqlite");
  if (!fs.existsSync(larkDb) && fs.existsSync(legacyDb)) {
    return ".driftzero";
  }
  return ".lark";
}

export function loadEnv(options: LoadEnvOptions = {}): LarkEnv {
  if (!options.source) {
    dotenv.config(options.envPath ? { path: options.envPath } : undefined);
  }

  const rawSource = options.source ?? process.env;
  const parsed = RawEnvSchema.parse(rawSource);
  const googleApiKey = parsed.GEMINI_API_KEY ?? parsed.GOOGLE_API_KEY;
  const inferwayApiKeys = collectInferwayApiKeys(rawSource);
  const primaryInferwayKey = inferwayApiKeys[0];

  if (options.requireProviderKey) {
    const hasAnyLlmKey = Boolean(
      googleApiKey ?? primaryInferwayKey ?? parsed.OMEGA_API_KEY,
    );
    if (!hasAnyLlmKey) {
      throw new Error(
        "Missing LLM API key: set GEMINI_API_KEY, INFERWAY_API_KEY, or OMEGA_API_KEY in .env",
      );
    }
  }

  if (options.requireSonar && (!parsed.SONAR_TOKEN || !parsed.SONAR_ORG || !parsed.SONAR_PROJECT_KEY)) {
    throw new Error(
      "Missing SonarQube Cloud credentials: set SONAR_TOKEN, SONAR_ORG, and SONAR_PROJECT_KEY in .env",
    );
  }

  return {
    googleApiKey,
    googleOpenAiBaseUrl: parsed.GOOGLE_OPENAI_BASE_URL,
    omegaPrimaryProvider: parsed.OMEGA_PRIMARY_PROVIDER,
    omegaPrimaryModel: parsed.OMEGA_PRIMARY_MODEL,
    omegaFastModel: parsed.OMEGA_FAST_MODEL,
    omegaCustomBaseUrl: parsed.OMEGA_BASE_URL,
    omegaCustomApiKey: parsed.OMEGA_API_KEY,
    inferwayApiKey: primaryInferwayKey,
    inferwayApiKeys,
    inferwayBaseUrl: parsed.INFERWAY_BASE_URL,
    tirionPrimaryProfile: parsed.TIRION_PRIMARY_PROFILE,
    tirionSecondaryProfile: parsed.TIRION_SECONDARY_PROFILE,
    tirionFallbackProfile: parsed.TIRION_FALLBACK_PROFILE,
    tirionUtilityProfile: parsed.TIRION_UTILITY_PROFILE,
    llmRequestTimeoutMs: parsed.LLM_REQUEST_TIMEOUT_MS,
    tirionTaskTimeoutSec: parsed.TIRION_TASK_TIMEOUT_SEC,
    maxBudgetUsd: parsed.LARK_MAX_BUDGET_USD ?? parsed.DRIFTZERO_MAX_BUDGET_USD ?? 5,
    maxTaskTokens: parsed.LARK_MAX_TASK_TOKENS ?? parsed.DRIFTZERO_MAX_TASK_TOKENS ?? 180_000,
    stateDir: parsed.LARK_STATE_DIR ?? parsed.DRIFTZERO_STATE_DIR ?? resolveDefaultStateDir(),
    runsDir: parsed.LARK_RUNS_DIR ?? parsed.DRIFTZERO_RUNS_DIR ?? "runs",
    sonarToken: parsed.SONAR_TOKEN,
    sonarOrg: parsed.SONAR_ORG,
    sonarProjectKey: parsed.SONAR_PROJECT_KEY,
    sonarBaseUrl: parsed.SONAR_BASE_URL,
    sonarAutoProvision: parsed.SONAR_AUTO_PROVISION ?? true,
    githubToken: parsed.GITHUB_TOKEN,
    callMeBotPhone: parsed.CALLMEBOT_PHONE,
    callMeBotApiKey: parsed.CALLMEBOT_API_KEY,
    callMeBotBaseUrl: parsed.CALLMEBOT_BASE_URL,
    whatsappNotifyEnabled:
      parsed.WHATSAPP_NOTIFY_ENABLED ??
      Boolean(parsed.CALLMEBOT_PHONE && parsed.CALLMEBOT_API_KEY),
    slackWebhookUrl: parsed.SLACK_WEBHOOK_URL,
    slackBotToken: parsed.SLACK_BOT_TOKEN,
    slackChannelId: parsed.SLACK_CHANNEL_ID,
    slackNotifyEnabled:
      parsed.SLACK_NOTIFY_ENABLED ??
      Boolean(parsed.SLACK_WEBHOOK_URL || (parsed.SLACK_BOT_TOKEN && parsed.SLACK_CHANNEL_ID)),
    pagesRepo: parsed.LARK_PAGES_REPO,
    pagesBranch: parsed.LARK_PAGES_BRANCH,
    pagesEnabled: parsed.LARK_PAGES_ENABLED ?? Boolean(parsed.LARK_PAGES_REPO),
  };
}
