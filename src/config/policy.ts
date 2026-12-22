export type DriftPillar = "quality" | "coverage" | "docs";

export type RiskTier = "TIER_1_GREEN" | "TIER_2_YELLOW" | "TIER_3_RED";

export interface NamedPattern {
  readonly name: string;
  readonly regex: RegExp;
}

export interface ModelPricingRate {
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly freeTierEligible: boolean;
}

/**
 * Paths that trigger an automatic Tier 3 (Red) hard redline —
 * Lark NEVER modifies these files autonomously.
 */
export const SENSITIVE_REDLINE_PATH_PATTERN =
  /(?:^|\/)(?:auth|oauth|jwt|crypto|cipher|secret|token|billing|payment|stripe|migration|migrations|schema|infra|terraform|k8s|docker)(?:\/|\.|$)/i;

/**
 * Configuration / build / CI / quality-gate files that autonomous edits
 * may never alter (enforced by both RiskAssessor and DiffHygiene).
 */
export const PROTECTED_CONFIG_PATHS: ReadonlyArray<RegExp> = [
  /^sonar-project\.properties$/,
  /^\.github\/workflows\//,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^pnpm-lock\.yaml$/,
  /^yarn\.lock$/,
  /^tsconfig(?:\.[^/]+)?\.json$/,
  /^(?:\.eslintrc(?:\.[^/]+)?|eslint\.config\.[^/]+)$/,
  /^(?:vitest|jest)\.config\.[^/]+$/,
  /^\.env(?:\.(?!example$)[^/]+)?$/,
];

/**
 * Suppression / rule-weakening additions forbidden on added diff lines.
 */
export const FORBIDDEN_SUPPRESSION_PATTERNS: ReadonlyArray<NamedPattern> = [
  { name: "sonar_suppression", regex: /\bNOSONAR\b/i },
  { name: "eslint_disable", regex: /\beslint-disable(?:-next-line|-line)?\b/i },
  { name: "ts_ignore", regex: /@ts-(?:ignore|nocheck|expect-error)\b/i },
  { name: "coverage_ignore", regex: /\b(?:istanbul|c8|v8)\s+ignore\b/i },
  {
    name: "skipped_test",
    regex: /\b(?:it|test|describe)\.(?:skip|only|todo)\s*\(|\b(?:xit|xdescribe|fit|fdescribe)\s*\(/,
  },
];

/**
 * Secret leakage patterns scanned across both outgoing git diffs and JSONL logs.
 * Kept linear-time (no nested quantifiers) to avoid ReDoS.
 */
export const SECRET_PATTERNS: ReadonlyArray<NamedPattern> = [
  { name: "github_token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,80}\b/ },
  { name: "sonar_token", regex: /\bsq[a-z]_[A-Za-z0-9]{20,80}\b/ },
  { name: "inferway_key", regex: /\binferway_(?:live|test)_[A-Za-z0-9_-]{20,120}\b/ },
  { name: "google_api_key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "google_aq_key", regex: /\bAQ\.[A-Za-z0-9_-]{30,120}\b/ },
  { name: "openai_key", regex: /\bsk-[A-Za-z0-9_-]{20,120}\b/ },
  { name: "callmebot_apikey", regex: /\bapikey=[A-Za-z0-9_-]{4,64}\b/i },
  { name: "slack_token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,160}\b/ },
  { name: "slack_webhook", regex: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/ },
  { name: "private_key_header", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export const TIER_DIFF_CAPS: Readonly<Record<RiskTier, number>> = {
  TIER_1_GREEN: 150,
  TIER_2_YELLOW: 250,
  TIER_3_RED: 0,
};

export const RISK_TIER_THRESHOLDS = {
  greenMax: 34,
  yellowMax: 69,
  maxScore: 100,
} as const;

export const RETRY_POLICY = {
  maxTaskAttempts: 2,
  maxProviderSwitchesPerAttempt: 18,
  circuitBreakerFailureThreshold: 3,
  circuitBreakerCooldownMs: 15 * 60 * 1_000,
  rateLimitCooldownMs: 90 * 1_000,
  unavailableCooldownMs: 60 * 1_000,
} as const;

/**
 * List-price equivalent reference rates (USD per 1M tokens) used for
 * Cost-per-Verified-Fix accounting and paid-key budget enforcement.
 */
export const MODEL_PRICING_TABLE: Readonly<Record<string, ModelPricingRate>> = {
  "qwen/qwen4-35b-a3b-uncensored": {
    inputUsdPerMillion: 0.048,
    outputUsdPerMillion: 0.288,
    freeTierEligible: true,
  },
  "inferway/qwen3.8-27b-uncensored": {
    inputUsdPerMillion: 0.35,
    outputUsdPerMillion: 2.1,
    freeTierEligible: true,
  },
  "gemini-3-flash-preview": {
    inputUsdPerMillion: 0.15,
    outputUsdPerMillion: 0.6,
    freeTierEligible: true,
  },
  "gemini-3.5-flash-lite": {
    inputUsdPerMillion: 0.075,
    outputUsdPerMillion: 0.3,
    freeTierEligible: true,
  },
  "gemini-4-neon": {
    inputUsdPerMillion: 3.0,
    outputUsdPerMillion: 15.0,
    freeTierEligible: false,
  },
};

export const DEFAULT_FALLBACK_PRICING: ModelPricingRate = {
  inputUsdPerMillion: 0.5,
  outputUsdPerMillion: 2.0,
  freeTierEligible: false,
};

export function isProtectedConfigPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  return PROTECTED_CONFIG_PATHS.some((pattern) => pattern.test(normalized));
}

export function isSensitiveRedlinePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^\.\//, "");
  return SENSITIVE_REDLINE_PATH_PATTERN.test(normalized) || isProtectedConfigPath(normalized);
}

export function redactSecrets(input: string): string {
  let sanitized = input;
  for (const { name, regex } of SECRET_PATTERNS) {
    const globalRegex = new RegExp(regex.source, `${regex.flags}g`);
    sanitized = sanitized.replace(globalRegex, `[REDACTED:${name}]`);
  }
  return sanitized;
}
