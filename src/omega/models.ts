import {
  chatCompletionsModel,
  createModelRateLimiter,
  ModelFallbackError,
  withModelRateLimit,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "@future-agi/omega-core";
import type { LarkEnv } from "../config/env.js";
import { RETRY_POLICY } from "../config/policy.js";

export interface ConfiguredOmegaRoute {
  readonly id: string;
  readonly model: string;
  readonly baseUrl: string;
  readonly keySlot?: string;
}

export interface OmegaModelBundle {
  readonly primaryId: string;
  readonly fastId: string;
  readonly providers: ReadonlyArray<ModelProvider>;
  readonly configuredRoutes: ReadonlyArray<ConfiguredOmegaRoute>;
}

export interface PoolRouteSlot {
  readonly id: string;
  /** Shared credential/account identity (e.g. "inferway#1"); 402/429 cools down all routes sharing this key. */
  readonly keyGroupId: string;
  /** Lower tier is preferred first; slots within the same tier are round-robin rotated across calls. */
  readonly tier: number;
  readonly provider: ModelProvider;
}

export interface PoolFailoverEvent {
  readonly fromId: string;
  readonly fromKeyGroup: string;
  readonly toId: string;
  readonly toKeyGroup: string;
  readonly reason: OmegaErrorKind;
  readonly cooldownMs: number;
}

export type OmegaErrorKind =
  | "DAILY_QUOTA"
  | "RATE_LIMITED"
  | "UNAVAILABLE"
  | "AUTH_OR_KEY_ERROR"
  | "NON_RETRIABLE";

export interface ClassifiedOmegaError {
  readonly kind: OmegaErrorKind;
  readonly shouldFailover: boolean;
  readonly cooldownScope: "key_group" | "slot" | "none";
  readonly cooldownMs: number;
}

const DAILY_QUOTA_RE = /402|payment_required|insufficient_quota|insufficient_balance|daily allowance/i;
const RATE_LIMIT_RE = /429|rate[_ -]?limit|resource_exhausted|too many requests|quota exceeded/i;
const AUTH_ERROR_RE = /\b(?:401|403)\b|invalid_api_key|unauthorized|forbidden|api key not valid/i;
const UNAVAILABLE_RE =
  /\b(?:408|409|500|502|503|504)\b|service unavailable|bad gateway|gateway time|overloaded|server is busy|fetch failed|econnreset|etimedout|eai_again|enotfound|socket hang ?up|timed? ?out|premature close|connection lost|upstream/i;
const RETRY_AFTER_RE = /retry[-_ ]?after[:=\s]+(\d{1,4})/i;

function nextUtcMidnightMs(nowMs: number): number {
  const now = new Date(nowMs);
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1, 0);
}

function extractErrorStatusAndText(error: unknown): { status: number | null; text: string; retryAfterSec: number | null } {
  if (!error || typeof error !== "object") {
    const text = String(error ?? "");
    const m = RETRY_AFTER_RE.exec(text);
    return { status: null, text, retryAfterSec: m ? Number(m[1]) : null };
  }

  const errObj = error as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    headers?: Record<string, unknown> | { get?: (name: string) => string | null };
    cause?: unknown;
  };

  let status: number | null = null;
  if (typeof errObj.status === "number") {
    status = errObj.status;
  } else if (typeof errObj.statusCode === "number") {
    status = errObj.statusCode;
  }

  let retryAfterSec: number | null = null;
  if (errObj.headers) {
    const headerVal =
      typeof (errObj.headers as { get?: (k: string) => string | null }).get === "function"
        ? (errObj.headers as { get: (k: string) => string | null }).get("retry-after")
        : (errObj.headers as Record<string, unknown>)["retry-after"];
    if (typeof headerVal === "string" || typeof headerVal === "number") {
      const parsed = Number(headerVal);
      if (Number.isFinite(parsed) && parsed > 0) {
        retryAfterSec = parsed;
      }
    }
  }

  const parts = [
    typeof errObj.message === "string" ? errObj.message : "",
    typeof errObj.code === "string" ? errObj.code : "",
    errObj.cause ? String(errObj.cause) : "",
  ].filter(Boolean);
  const text = parts.join(" | ") || String(error);

  if (retryAfterSec === null) {
    const m = RETRY_AFTER_RE.exec(text);
    if (m) {
      retryAfterSec = Number(m[1]);
    }
  }

  return { status, text, retryAfterSec };
}

export function classifyOmegaProviderError(error: unknown, nowMs = Date.now()): ClassifiedOmegaError {
  if (error instanceof Error && error.name === "AbortError") {
    return { kind: "NON_RETRIABLE", shouldFailover: false, cooldownScope: "none", cooldownMs: 0 };
  }

  const { status, text, retryAfterSec } = extractErrorStatusAndText(error);

  if (status === 402 || DAILY_QUOTA_RE.test(text)) {
    return {
      kind: "DAILY_QUOTA",
      shouldFailover: true,
      cooldownScope: "key_group",
      cooldownMs: Math.max(60_000, nextUtcMidnightMs(nowMs) - nowMs),
    };
  }

  if (status === 429 || RATE_LIMIT_RE.test(text)) {
    const cooldownMs =
      retryAfterSec !== null
        ? Math.min(300_000, Math.max(10_000, retryAfterSec * 1_000))
        : RETRY_POLICY.rateLimitCooldownMs;
    return {
      kind: "RATE_LIMITED",
      shouldFailover: true,
      cooldownScope: "key_group",
      cooldownMs,
    };
  }

  if (status === 401 || status === 403 || AUTH_ERROR_RE.test(text)) {
    return {
      kind: "AUTH_OR_KEY_ERROR",
      shouldFailover: true,
      cooldownScope: "key_group",
      cooldownMs: RETRY_POLICY.circuitBreakerCooldownMs,
    };
  }

  if ((status !== null && (status === 408 || status === 409 || status >= 500)) || UNAVAILABLE_RE.test(text)) {
    return {
      kind: "UNAVAILABLE",
      shouldFailover: true,
      cooldownScope: "slot",
      cooldownMs: RETRY_POLICY.unavailableCooldownMs,
    };
  }

  return { kind: "NON_RETRIABLE", shouldFailover: false, cooldownScope: "none", cooldownMs: 0 };
}

/**
 * Shared cooldown tracker across all Omega providers (primary + fast) so when an API key
 * hits 429 or 402 in one agent, every other Omega agent immediately skips that key until
 * its cooldown expires instead of burning a wasted round-trip.
 */
export class SharedPoolHealthTracker {
  private readonly keyGroupCooldownUntil = new Map<string, number>();
  private readonly slotCooldownUntil = new Map<string, number>();
  private readonly tierRoundRobinCursor = new Map<number, number>();
  private readonly nowMs: () => number;

  constructor(options: { nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  getCooldownUntil(slot: PoolRouteSlot): number {
    const now = this.nowMs();
    const keyUntil = this.keyGroupCooldownUntil.get(slot.keyGroupId) ?? 0;
    const slotUntil = this.slotCooldownUntil.get(slot.id) ?? 0;
    const effective = Math.max(keyUntil, slotUntil);
    return effective > now ? effective : 0;
  }

  isCoolingDown(slot: PoolRouteSlot): boolean {
    return this.getCooldownUntil(slot) > 0;
  }

  recordSuccess(slot: PoolRouteSlot): void {
    this.slotCooldownUntil.delete(slot.id);
    this.keyGroupCooldownUntil.delete(slot.keyGroupId);
  }

  recordFailure(slot: PoolRouteSlot, classified: ClassifiedOmegaError): void {
    if (!classified.shouldFailover || classified.cooldownMs <= 0) {
      return;
    }
    const until = this.nowMs() + classified.cooldownMs;
    if (classified.cooldownScope === "key_group") {
      const prev = this.keyGroupCooldownUntil.get(slot.keyGroupId) ?? 0;
      this.keyGroupCooldownUntil.set(slot.keyGroupId, Math.max(prev, until));
    } else if (classified.cooldownScope === "slot") {
      const prev = this.slotCooldownUntil.get(slot.id) ?? 0;
      this.slotCooldownUntil.set(slot.id, Math.max(prev, until));
    }
  }

  /**
   * Orders slots by tier ascending. Within each tier, rotates the starting index
   * round-robin so traffic spreads evenly across all healthy API keys.
   * Cooling-down slots are placed after healthy slots, sorted by soonest expiry.
   */
  orderCandidates(slots: ReadonlyArray<PoolRouteSlot>): ReadonlyArray<PoolRouteSlot> {
    const tiers = new Map<number, PoolRouteSlot[]>();
    for (const slot of slots) {
      const list = tiers.get(slot.tier) ?? [];
      list.push(slot);
      tiers.set(slot.tier, list);
    }

    const sortedTierKeys = [...tiers.keys()].sort((a, b) => a - b);
    const healthy: PoolRouteSlot[] = [];
    const cooling: Array<{ slot: PoolRouteSlot; until: number }> = [];

    for (const tier of sortedTierKeys) {
      const group = tiers.get(tier)!;
      const cursor = this.tierRoundRobinCursor.get(tier) ?? 0;
      const rotated = [
        ...group.slice(cursor % group.length),
        ...group.slice(0, cursor % group.length),
      ];
      this.tierRoundRobinCursor.set(tier, (cursor + 1) % group.length);

      for (const slot of rotated) {
        const until = this.getCooldownUntil(slot);
        if (until === 0) {
          healthy.push(slot);
        } else {
          cooling.push({ slot, until });
        }
      }
    }

    cooling.sort((a, b) => a.until - b.until);
    return [...healthy, ...cooling.map((entry) => entry.slot)];
  }
}

/**
 * Creates a cooldown-aware, round-robin multi-key ModelProvider.
 * On 429/402/5xx/auth failure, immediately continues the EXACT same ModelRequest
 * (preserving full multi-turn message + tool-result context) on the next healthy key/model.
 */
export function createRotatingKeyPoolProvider(options: {
  readonly id: string;
  readonly slots: ReadonlyArray<PoolRouteSlot>;
  readonly health?: SharedPoolHealthTracker;
  readonly nowMs?: () => number;
  readonly onFailover?: (event: PoolFailoverEvent) => void;
}): ModelProvider {
  if (options.slots.length === 0) {
    throw new Error(`Cannot create RotatingKeyPoolProvider '${options.id}' with zero slots`);
  }

  const health = options.health ?? new SharedPoolHealthTracker({ nowMs: options.nowMs });
  const nowMs = options.nowMs ?? (() => Date.now());

  const primarySlot = options.slots[0]!;
  return {
    id: options.id,
    supports: primarySlot.provider.supports,
    requestModel: primarySlot.provider.requestModel,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const candidates = health.orderCandidates(options.slots);
      const failures: Array<{ providerId: string; error: unknown }> = [];

      for (let idx = 0; idx < candidates.length; idx += 1) {
        const slot = candidates[idx]!;
        request.signal?.throwIfAborted();

        try {
          const response = await slot.provider.generate(request);
          health.recordSuccess(slot);
          return response;
        } catch (error: unknown) {
          const classified = classifyOmegaProviderError(error, nowMs());
          if (!classified.shouldFailover) {
            throw error;
          }

          health.recordFailure(slot, classified);
          failures.push({ providerId: slot.id, error });

          const nextSlot = candidates[idx + 1];
          if (nextSlot) {
            options.onFailover?.({
              fromId: slot.id,
              fromKeyGroup: slot.keyGroupId,
              toId: nextSlot.id,
              toKeyGroup: nextSlot.keyGroupId,
              reason: classified.kind,
              cooldownMs: classified.cooldownMs,
            });
            continue;
          }
        }
      }

      throw new ModelFallbackError(failures);
    },
  };
}

/**
 * Builds the rate-limited, rotating multi-key cross-provider ModelProvider bundle for Omega agents.
 * - If judge supplies OMEGA_BASE_URL + OMEGA_API_KEY, uses their BYOK endpoint cleanly.
 * - Otherwise routes across Google Gemini (if configured) + ALL configured Inferway API keys
 *   with round-robin load balancing and instant context-preserving failover on 429/402/5xx.
 */
export function createOmegaModelBundle(env: LarkEnv): OmegaModelBundle {
  const configuredRoutes: ConfiguredOmegaRoute[] = [];

  if (env.omegaCustomBaseUrl && env.omegaCustomApiKey) {
    const customProvider = withModelRateLimit(
      chatCompletionsModel({
        id: "omega-primary",
        baseUrl: env.omegaCustomBaseUrl,
        model: env.omegaPrimaryModel,
        apiKey: env.omegaCustomApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 1, burst: 3 }),
    );
    configuredRoutes.push({
      id: "omega-primary",
      model: env.omegaPrimaryModel,
      baseUrl: env.omegaCustomBaseUrl,
      keySlot: "omega-custom#1",
    });
    return {
      primaryId: "omega-primary",
      fastId: "omega-primary",
      providers: [customProvider],
      configuredRoutes,
    };
  }

  const sharedHealth = new SharedPoolHealthTracker();
  const primarySlots: PoolRouteSlot[] = [];
  const fastSlots: PoolRouteSlot[] = [];

  if (env.googleApiKey) {
    const geminiFlash = withModelRateLimit(
      chatCompletionsModel({
        id: "omega-google-primary",
        baseUrl: env.googleOpenAiBaseUrl,
        model: env.omegaPrimaryModel,
        apiKey: env.googleApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 0.25, burst: 2 }),
    );
    const geminiLite = withModelRateLimit(
      chatCompletionsModel({
        id: "omega-google-fast",
        baseUrl: env.googleOpenAiBaseUrl,
        model: env.omegaFastModel,
        apiKey: env.googleApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 0.5, burst: 3 }),
    );

    primarySlots.push(
      { id: "omega-google-primary", keyGroupId: "google#1", tier: 0, provider: geminiFlash },
      { id: "omega-google-fast", keyGroupId: "google#1", tier: 1, provider: geminiLite },
    );
    fastSlots.push(
      { id: "omega-google-fast", keyGroupId: "google#1", tier: 0, provider: geminiLite },
      { id: "omega-google-primary", keyGroupId: "google#1", tier: 1, provider: geminiFlash },
    );

    configuredRoutes.push(
      { id: "omega-primary", model: env.omegaPrimaryModel, baseUrl: env.googleOpenAiBaseUrl, keySlot: "google#1" },
      { id: "omega-fast", model: env.omegaFastModel, baseUrl: env.googleOpenAiBaseUrl, keySlot: "google#1" },
    );
  }

  const inferwayKeys =
    env.inferwayApiKeys.length > 0
      ? env.inferwayApiKeys
      : (env.inferwayApiKey ? [env.inferwayApiKey] : []);

  const inferwayBaseTier = env.googleApiKey ? 2 : 0;

  inferwayKeys.forEach((apiKey, idx) => {
    const keyNum = idx + 1;
    const keySlot = `inferway#${keyNum}`;
    // Each Inferway API key gets its own independent token bucket so keys never throttle each other
    const keyLimiter = createModelRateLimiter({ requestsPerSecond: 0.6, burst: 3 });

    const qwen4Provider = withModelRateLimit(
      chatCompletionsModel({
        id: `omega-inferway-k${keyNum}-qwen4`,
        baseUrl: env.inferwayBaseUrl,
        model: "qwen/qwen4-35b-a3b-uncensored",
        apiKey,
      }),
      keyLimiter,
    );
    const qwen38Provider = withModelRateLimit(
      chatCompletionsModel({
        id: `omega-inferway-k${keyNum}-qwen38`,
        baseUrl: env.inferwayBaseUrl,
        model: "inferway/qwen3.8-27b-uncensored",
        apiKey,
      }),
      keyLimiter,
    );

    primarySlots.push(
      { id: `omega-inferway-k${keyNum}-qwen4`, keyGroupId: keySlot, tier: inferwayBaseTier, provider: qwen4Provider },
      { id: `omega-inferway-k${keyNum}-qwen38`, keyGroupId: keySlot, tier: inferwayBaseTier + 1, provider: qwen38Provider },
    );
    fastSlots.push(
      { id: `omega-inferway-k${keyNum}-qwen4`, keyGroupId: keySlot, tier: inferwayBaseTier, provider: qwen4Provider },
      { id: `omega-inferway-k${keyNum}-qwen38`, keyGroupId: keySlot, tier: inferwayBaseTier + 1, provider: qwen38Provider },
    );

    configuredRoutes.push(
      {
        id: `omega-inferway-k${keyNum}-qwen4`,
        model: "qwen/qwen4-35b-a3b-uncensored",
        baseUrl: env.inferwayBaseUrl,
        keySlot,
      },
      {
        id: `omega-inferway-k${keyNum}-qwen38`,
        model: "inferway/qwen3.8-27b-uncensored",
        baseUrl: env.inferwayBaseUrl,
        keySlot,
      },
    );
  });

  if (primarySlots.length === 0) {
    throw new Error(
      "Cannot build Omega model providers: set GEMINI_API_KEY, INFERWAY_API_KEY, or OMEGA_API_KEY",
    );
  }

  const primaryProvider = createRotatingKeyPoolProvider({
    id: "omega-primary",
    slots: primarySlots,
    health: sharedHealth,
  });

  const fastProvider = createRotatingKeyPoolProvider({
    id: "omega-fast",
    slots: fastSlots,
    health: sharedHealth,
  });

  return {
    primaryId: "omega-primary",
    fastId: "omega-fast",
    providers: [primaryProvider, fastProvider],
    configuredRoutes,
  };
}
