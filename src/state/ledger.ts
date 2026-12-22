import {
  DEFAULT_FALLBACK_PRICING,
  MODEL_PRICING_TABLE,
  type DriftPillar,
} from "../config/policy.js";
import type { LarkDatabase } from "./db.js";

export interface RecordLlmUsageInput {
  readonly shiftId: string;
  readonly taskId?: string | null;
  readonly agentName: string;
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens?: number;
  readonly latencyMs: number;
  readonly isFallback?: boolean;
  readonly isFreeTier?: boolean;
  readonly overrideEstimatedCostUsd?: number;
}

export interface LlmUsageRecord {
  readonly entryId: number;
  readonly estimatedCostUsd: number;
  readonly actualCostUsd: number;
  readonly totalShiftSpendUsd: number;
  readonly budgetCapUsd: number;
  readonly budgetExceeded: boolean;
}

export interface BudgetStatus {
  readonly allowed: boolean;
  readonly reason: string | null;
  readonly totalSpendUsd: number;
  readonly budgetCapUsd: number;
  readonly remainingUsd: number;
  readonly taskTokensUsed: number;
  readonly maxTaskTokens: number | null;
}

export interface PillarCostSummary {
  readonly tasks: number;
  readonly tokens: number;
  readonly costUsd: number;
}

export interface ModelCostSummary {
  readonly calls: number;
  readonly tokens: number;
  readonly costUsd: number;
  readonly fallbacks: number;
}

export interface AgentLlmTelemetry {
  readonly agentName: string;
  readonly calls: number;
  readonly tokens: number;
  readonly fallbacks: number;
  readonly avgLatencyMs: number;
}

export interface ShiftCostBreakdown {
  readonly budgetCapUsd: number;
  readonly actualOutOfPocketUsd: number;
  readonly listPriceEquivalentUsd: number;
  readonly costPerVerifiedFixUsd: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly byPillar: Record<DriftPillar, PillarCostSummary>;
  readonly byModel: Record<string, ModelCostSummary>;
}

function roundUsd(amount: number): number {
  return Math.round(amount * 1_000_000) / 1_000_000;
}

export function estimateModelCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): { estimatedCostUsd: number; freeTierEligible: boolean } {
  const rate = MODEL_PRICING_TABLE[model] ?? DEFAULT_FALLBACK_PRICING;
  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * rate.inputUsdPerMillion;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * rate.outputUsdPerMillion;
  return {
    estimatedCostUsd: roundUsd(inputCost + outputCost),
    freeTierEligible: rate.freeTierEligible,
  };
}

export class TokenBudgetLedger {
  private readonly db: LarkDatabase;
  private readonly now: () => string;

  constructor(db: LarkDatabase, options: { now?: () => string } = {}) {
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  recordLlmUsage(input: RecordLlmUsageInput): LlmUsageRecord {
    const computed = estimateModelCostUsd(input.model, input.inputTokens, input.outputTokens);
    const estimatedCostUsd =
      input.overrideEstimatedCostUsd !== undefined
        ? roundUsd(input.overrideEstimatedCostUsd)
        : computed.estimatedCostUsd;
    const isFree = input.isFreeTier ?? computed.freeTierEligible;
    const actualCostUsd = isFree ? 0 : estimatedCostUsd;
    const timestamp = this.now();

    const tx = this.db.transaction((): LlmUsageRecord => {
      const insertRes = this.db
        .prepare(
          `INSERT INTO llm_ledger (
            shift_id, task_id, agent_name, provider, model,
            input_tokens, output_tokens, reasoning_tokens,
            estimated_cost_usd, actual_cost_usd, latency_ms, is_fallback, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.shiftId,
          input.taskId ?? null,
          input.agentName,
          input.provider,
          input.model,
          input.inputTokens,
          input.outputTokens,
          input.reasoningTokens ?? 0,
          estimatedCostUsd,
          actualCostUsd,
          input.latencyMs,
          Number(Boolean(input.isFallback)),
          timestamp,
        );

      this.db
        .prepare(
          `UPDATE shifts
           SET total_spend_usd = ROUND(total_spend_usd + ?, 6),
               total_input_tokens = total_input_tokens + ?,
               total_output_tokens = total_output_tokens + ?,
               last_heartbeat_at = ?
           WHERE shift_id = ?`,
        )
        .run(
          estimatedCostUsd,
          input.inputTokens,
          input.outputTokens,
          timestamp,
          input.shiftId,
        );

      const shift = this.db
        .prepare("SELECT total_spend_usd, budget_cap_usd FROM shifts WHERE shift_id = ?")
        .get(input.shiftId) as { total_spend_usd: number; budget_cap_usd: number } | undefined;

      if (!shift) {
        throw new Error(`Shift not found for ledger update: ${input.shiftId}`);
      }

      return {
        entryId: Number(insertRes.lastInsertRowid),
        estimatedCostUsd,
        actualCostUsd,
        totalShiftSpendUsd: shift.total_spend_usd,
        budgetCapUsd: shift.budget_cap_usd,
        budgetExceeded: shift.total_spend_usd >= shift.budget_cap_usd,
      };
    });

    return tx();
  }

  checkBudgetAvailable(
    shiftId: string,
    options: { taskId?: string; maxTaskTokens?: number } = {},
  ): BudgetStatus {
    const shift = this.db
      .prepare("SELECT total_spend_usd, budget_cap_usd FROM shifts WHERE shift_id = ?")
      .get(shiftId) as { total_spend_usd: number; budget_cap_usd: number } | undefined;

    if (!shift) {
      throw new Error(`Shift not found: ${shiftId}`);
    }

    const remainingUsd = roundUsd(Math.max(0, shift.budget_cap_usd - shift.total_spend_usd));
    let taskTokensUsed = 0;

    if (options.taskId) {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS total_tokens
           FROM llm_ledger
           WHERE shift_id = ? AND task_id = ?`,
        )
        .get(shiftId, options.taskId) as { total_tokens: number };
      taskTokensUsed = row.total_tokens;
    }

    if (shift.total_spend_usd >= shift.budget_cap_usd) {
      return {
        allowed: false,
        reason: `Shift budget cap reached ($${shift.total_spend_usd.toFixed(4)} / $${shift.budget_cap_usd.toFixed(2)})`,
        totalSpendUsd: shift.total_spend_usd,
        budgetCapUsd: shift.budget_cap_usd,
        remainingUsd,
        taskTokensUsed,
        maxTaskTokens: options.maxTaskTokens ?? null,
      };
    }

    if (options.maxTaskTokens !== undefined && taskTokensUsed >= options.maxTaskTokens) {
      return {
        allowed: false,
        reason: `Per-task token ceiling reached (${taskTokensUsed} / ${options.maxTaskTokens} tokens)`,
        totalSpendUsd: shift.total_spend_usd,
        budgetCapUsd: shift.budget_cap_usd,
        remainingUsd,
        taskTokensUsed,
        maxTaskTokens: options.maxTaskTokens,
      };
    }

    return {
      allowed: true,
      reason: null,
      totalSpendUsd: shift.total_spend_usd,
      budgetCapUsd: shift.budget_cap_usd,
      remainingUsd,
      taskTokensUsed,
      maxTaskTokens: options.maxTaskTokens ?? null,
    };
  }

  getCostBreakdown(shiftId: string): ShiftCostBreakdown {
    const shift = this.db
      .prepare(
        `SELECT budget_cap_usd, total_spend_usd, total_input_tokens, total_output_tokens
         FROM shifts WHERE shift_id = ?`,
      )
      .get(shiftId) as
      | {
          budget_cap_usd: number;
          total_spend_usd: number;
          total_input_tokens: number;
          total_output_tokens: number;
        }
      | undefined;

    if (!shift) {
      throw new Error(`Shift not found: ${shiftId}`);
    }

    const actualRow = this.db
      .prepare(
        "SELECT COALESCE(SUM(actual_cost_usd), 0) AS actual_sum FROM llm_ledger WHERE shift_id = ?",
      )
      .get(shiftId) as { actual_sum: number };

    const completedRow = this.db
      .prepare(
        "SELECT COUNT(*) AS completed_count FROM tasks WHERE shift_id = ? AND status = 'COMPLETED'",
      )
      .get(shiftId) as { completed_count: number };

    const pillarRows = this.db
      .prepare(
        `SELECT t.pillar AS pillar,
                COUNT(DISTINCT t.task_id) AS task_count,
                COALESCE(SUM(l.input_tokens + l.output_tokens), 0) AS token_sum,
                COALESCE(SUM(l.estimated_cost_usd), 0) AS cost_sum
         FROM tasks t
         LEFT JOIN llm_ledger l ON l.task_id = t.task_id AND l.shift_id = t.shift_id
         WHERE t.shift_id = ?
         GROUP BY t.pillar`,
      )
      .all(shiftId) as Array<{
      pillar: DriftPillar;
      task_count: number;
      token_sum: number;
      cost_sum: number;
    }>;

    const byPillar: Record<DriftPillar, PillarCostSummary> = {
      quality: { tasks: 0, tokens: 0, costUsd: 0 },
      coverage: { tasks: 0, tokens: 0, costUsd: 0 },
      docs: { tasks: 0, tokens: 0, costUsd: 0 },
    };

    for (const row of pillarRows) {
      byPillar[row.pillar] = {
        tasks: row.task_count,
        tokens: row.token_sum,
        costUsd: roundUsd(row.cost_sum),
      };
    }

    const modelRows = this.db
      .prepare(
        `SELECT model,
                COUNT(*) AS call_count,
                COALESCE(SUM(input_tokens + output_tokens), 0) AS token_sum,
                COALESCE(SUM(estimated_cost_usd), 0) AS cost_sum,
                COALESCE(SUM(is_fallback), 0) AS fallback_count
         FROM llm_ledger
         WHERE shift_id = ?
         GROUP BY model`,
      )
      .all(shiftId) as Array<{
      model: string;
      call_count: number;
      token_sum: number;
      cost_sum: number;
      fallback_count: number;
    }>;

    const byModel: Record<string, ModelCostSummary> = {};
    for (const row of modelRows) {
      byModel[row.model] = {
        calls: row.call_count,
        tokens: row.token_sum,
        costUsd: roundUsd(row.cost_sum),
        fallbacks: row.fallback_count,
      };
    }

    const verifiedFixes = completedRow.completed_count;
    const costPerVerifiedFixUsd =
      verifiedFixes > 0 ? Math.round((shift.total_spend_usd / verifiedFixes) * 10_000) / 10_000 : 0;

    return {
      budgetCapUsd: shift.budget_cap_usd,
      actualOutOfPocketUsd: roundUsd(actualRow.actual_sum),
      listPriceEquivalentUsd: roundUsd(shift.total_spend_usd),
      costPerVerifiedFixUsd,
      totalInputTokens: shift.total_input_tokens,
      totalOutputTokens: shift.total_output_tokens,
      byPillar,
      byModel,
    };
  }

  getAgentTelemetry(shiftId: string): ReadonlyArray<AgentLlmTelemetry> {
    const rows = this.db
      .prepare(
        `SELECT agent_name,
                COUNT(*) AS call_count,
                COALESCE(SUM(input_tokens + output_tokens), 0) AS token_sum,
                COALESCE(SUM(is_fallback), 0) AS fallback_count,
                COALESCE(AVG(latency_ms), 0) AS avg_latency
         FROM llm_ledger
         WHERE shift_id = ?
         GROUP BY agent_name`,
      )
      .all(shiftId) as Array<{
      agent_name: string;
      call_count: number;
      token_sum: number;
      fallback_count: number;
      avg_latency: number;
    }>;

    return rows.map((row) => ({
      agentName: row.agent_name,
      calls: row.call_count,
      tokens: row.token_sum,
      fallbacks: row.fallback_count,
      avgLatencyMs: Math.round(row.avg_latency),
    }));
  }
}
