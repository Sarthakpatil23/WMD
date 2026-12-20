import { z } from "zod";

export const PillarCostSummarySchema = z.object({
  tasks: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
});

export const ModelCostSummarySchema = z.object({
  calls: z.number().int().nonnegative(),
  tokens: z.number().int().nonnegative(),
  costUsd: z.number().nonnegative(),
  fallbacks: z.number().int().nonnegative(),
});

export const MorningReportSchema = z.object({
  schemaVersion: z.literal("1.0"),
  generatedAt: z.string().min(1),
  shift: z.object({
    shiftId: z.string().min(1),
    repoPath: z.string(),
    repoRemoteUrl: z.string(),
    sonarOrg: z.string(),
    sonarProjectKey: z.string(),
    status: z.string(),
    startedAt: z.string(),
    endedAt: z.string().nullable(),
    durationMinutes: z.number().nonnegative(),
    crashRecoveryCount: z.number().int().nonnegative(),
    executiveBrief: z.string(),
  }),
  counts: z.object({
    totalTasks: z.number().int().nonnegative(),
    greenReadyPrs: z.number().int().nonnegative(),
    yellowDraftPrs: z.number().int().nonnegative(),
    redEscalations: z.number().int().nonnegative(),
    skippedBlocked: z.number().int().nonnegative(),
    pendingRemaining: z.number().int().nonnegative(),
  }),
  baselineMetrics: z.record(z.string(), z.unknown()).nullable(),
  finalMetrics: z.record(z.string(), z.unknown()).nullable(),
  economics: z.object({
    budgetCapUsd: z.number().nonnegative(),
    actualOutOfPocketUsd: z.number().nonnegative(),
    listPriceEquivalentUsd: z.number().nonnegative(),
    costPerVerifiedFixUsd: z.number().nonnegative(),
    totalInputTokens: z.number().int().nonnegative(),
    totalOutputTokens: z.number().int().nonnegative(),
    byPillar: z.object({
      quality: PillarCostSummarySchema,
      coverage: PillarCostSummarySchema,
      docs: PillarCostSummarySchema,
    }),
    byModel: z.record(z.string(), ModelCostSummarySchema),
  }),
  tasks: z.array(z.record(z.string(), z.unknown())),
  attempts: z.array(z.record(z.string(), z.unknown())),
  timeline: z.array(
    z.object({
      eventId: z.number().int(),
      timestamp: z.string(),
      offsetMinutes: z.number().nonnegative(),
      eventType: z.string(),
      agentName: z.string(),
      taskId: z.string().nullable(),
      payload: z.record(z.string(), z.unknown()),
    }),
  ),
});

export type ValidatedMorningReport = z.infer<typeof MorningReportSchema>;
