import {
  chatCompletionsModel,
  createModelRateLimiter,
  withModelFallbacks,
  withModelRateLimit,
  type ModelProvider,
} from "@future-agi/omega-core";
import type { DriftZeroEnv } from "../config/env.js";

export interface OmegaModelBundle {
  readonly primaryId: string;
  readonly fastId: string;
  readonly providers: ReadonlyArray<ModelProvider>;
  readonly configuredRoutes: ReadonlyArray<{ readonly id: string; readonly model: string; readonly baseUrl: string }>;
}

/**
 * Builds the rate-limited, cross-provider fallback ModelProvider chain for Omega agents.
 * - If judge supplies OMEGA_BASE_URL + OMEGA_API_KEY, uses their BYOK endpoint cleanly.
 * - Otherwise routes Google Gemini 3 Flash -> Gemini 3.5 Flash-Lite -> Inferway Qwen3.8.
 */
export function createOmegaModelBundle(env: DriftZeroEnv): OmegaModelBundle {
  const configuredRoutes: Array<{ id: string; model: string; baseUrl: string }> = [];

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
    });
    return {
      primaryId: "omega-primary",
      fastId: "omega-primary",
      providers: [customProvider],
      configuredRoutes,
    };
  }

  const primaryCandidates: ModelProvider[] = [];
  const fastCandidates: ModelProvider[] = [];

  if (env.googleApiKey) {
    const geminiFlash = withModelRateLimit(
      chatCompletionsModel({
        id: "omega-primary",
        baseUrl: env.googleOpenAiBaseUrl,
        model: env.omegaPrimaryModel,
        apiKey: env.googleApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 0.2, burst: 2 }),
    );
    const geminiLite = withModelRateLimit(
      chatCompletionsModel({
        id: "omega-fast",
        baseUrl: env.googleOpenAiBaseUrl,
        model: env.omegaFastModel,
        apiKey: env.googleApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 0.4, burst: 3 }),
    );

    primaryCandidates.push(geminiFlash, geminiLite);
    fastCandidates.push(geminiLite, geminiFlash);
    configuredRoutes.push(
      { id: "omega-primary", model: env.omegaPrimaryModel, baseUrl: env.googleOpenAiBaseUrl },
      { id: "omega-fast", model: env.omegaFastModel, baseUrl: env.googleOpenAiBaseUrl },
    );
  }

  if (env.inferwayApiKey) {
    const inferwayFallback = withModelRateLimit(
      chatCompletionsModel({
        id: primaryCandidates.length === 0 ? "omega-primary" : "omega-inferway-fallback",
        baseUrl: env.inferwayBaseUrl,
        model: "inferway/qwen3.8-27b-uncensored",
        apiKey: env.inferwayApiKey,
      }),
      createModelRateLimiter({ requestsPerSecond: 0.5, burst: 3 }),
    );
    primaryCandidates.push(inferwayFallback);
    fastCandidates.push(inferwayFallback);
    configuredRoutes.push({
      id: "omega-inferway-fallback",
      model: "inferway/qwen3.8-27b-uncensored",
      baseUrl: env.inferwayBaseUrl,
    });
  }

  if (primaryCandidates.length === 0) {
    throw new Error(
      "Cannot build Omega model providers: set GEMINI_API_KEY, INFERWAY_API_KEY, or OMEGA_API_KEY",
    );
  }

  const primaryProvider =
    primaryCandidates.length > 1
      ? withModelFallbacks(primaryCandidates[0]!, primaryCandidates.slice(1))
      : primaryCandidates[0]!;

  const fastProvider =
    fastCandidates.length > 1
      ? withModelFallbacks(fastCandidates[0]!, fastCandidates.slice(1))
      : fastCandidates[0]!;

  // Ensure both "omega-primary" and "omega-fast" IDs resolve cleanly
  const providers: ModelProvider[] = [
    { ...primaryProvider, id: "omega-primary" },
    { ...fastProvider, id: "omega-fast" },
  ];

  return {
    primaryId: "omega-primary",
    fastId: "omega-fast",
    providers,
    configuredRoutes,
  };
}
