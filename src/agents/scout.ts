import { agent, runAgent, tool } from "@future-agi/omega-sdk";
import type { DriftPillar } from "../config/policy.js";
import {
  loadLcovFile,
  resolveDefaultLcovPath,
  selectCoverageCandidatesFromLcov,
  selectCoverageCandidatesFromSonar,
} from "../engines/coverage-scanner.js";
import { analyzeDocDrift, type DocDriftMismatch } from "../engines/doc-drift-analyzer.js";
import type { SonarQubeClient, SonarRuleDetails, SonarSeverity } from "../engines/sonarqube-client.js";
import { extractRunOutputText, parseJsonObjectFromText } from "../omega/json-utils.js";
import type { OmegaModelBundle } from "../omega/models.js";
import type { ShiftEventLogger } from "../state/event-log.js";
import {
  computeTaskDedupeKey,
  type StateRepository,
  type UpsertTaskInput,
} from "../state/repository.js";

export interface ScoutDiscoveryInput {
  readonly shiftId: string;
  readonly repoRoot: string;
  readonly sonarClient?: SonarQubeClient | null;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly maxTasksPerCycle?: number;
  readonly disableScoutCritic?: boolean;
}

export interface ScoutDiscoveryOutput {
  readonly discoveredCount: number;
  readonly insertedCount: number;
  readonly skippedDuplicates: number;
  readonly countsByPillar: Record<DriftPillar, number>;
  readonly docMismatchCount: number;
  readonly falsePositivesDroppedCount: number;
}

interface ScoutCriticDecision {
  readonly index: number;
  readonly valid: boolean;
  readonly reason: string;
}

function scoreQualityPriority(type: string, severity: SonarSeverity): number {
  if (type === "SECURITY_HOTSPOT") {
    return 95;
  }
  if (type === "BUG" || type === "VULNERABILITY" || severity === "BLOCKER" || severity === "CRITICAL") {
    return 92;
  }
  if (severity === "MAJOR") {
    return 86;
  }
  if (severity === "MINOR") {
    return 78;
  }
  return 72;
}

function makeTaskId(shiftId: string, pillar: DriftPillar, dedupeKey: string): string {
  const prefix = pillar === "quality" ? "dz-q" : (pillar === "coverage" ? "dz-c" : "dz-d");
  const shiftTag = shiftId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toLowerCase();
  return `${prefix}-${shiftTag}-${dedupeKey.slice(0, 8)}`;
}

async function fetchUniqueRuleDetails(
  sonarClient: SonarQubeClient,
  ruleKeys: ReadonlyArray<string>,
): Promise<Map<string, SonarRuleDetails>> {
  const uniqueRules = [...new Set(ruleKeys)].slice(0, 20);
  const results = new Map<string, SonarRuleDetails>();
  const batchSize = 5;

  for (let i = 0; i < uniqueRules.length; i += batchSize) {
    const batch = uniqueRules.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (ruleKey) => ({
        ruleKey,
        details: await sonarClient.getRuleDetails(ruleKey),
      })),
    );
    for (const item of settled) {
      if (item.details) {
        results.set(item.ruleKey, item.details);
      }
    }
  }

  return results;
}

/**
 * Runs the Omega ScoutCritic agent to eliminate false-positive doc-drift candidates
 * (e.g., tutorial pseudo-files, third-party code examples, or illustrative placeholders)
 * before they ever enter the task queue.
 */
export async function filterDocMismatchesWithScoutCritic(input: {
  readonly shiftId: string;
  readonly mismatches: ReadonlyArray<DocDriftMismatch>;
  readonly modelBundle?: OmegaModelBundle | null;
  readonly eventLogger: ShiftEventLogger;
  readonly disableScoutCritic?: boolean;
}): Promise<{
  readonly verified: ReadonlyArray<DocDriftMismatch>;
  readonly dropped: ReadonlyArray<{ readonly mismatch: DocDriftMismatch; readonly reason: string }>;
}> {
  if (input.mismatches.length === 0 || !input.modelBundle || input.disableScoutCritic) {
    return { verified: input.mismatches, dropped: [] };
  }

  const candidatePayload = input.mismatches.slice(0, 25).map((m, index) => ({
    index,
    kind: m.kind,
    symbol: m.symbol,
    docFile: m.docFile,
    docLine: m.docLine,
    docSnippet: m.docSnippet,
    docContext: m.docContext.slice(0, 700),
    codeSnippet: m.codeSnippet.slice(0, 300),
    message: m.message,
  }));

  const inspectCandidatesTool = tool({
    name: "get_doc_drift_candidates",
    description: "Returns the candidate code-to-docs drift findings with surrounding Markdown context for triage.",
    execute: () => ({ count: candidatePayload.length, candidates: candidatePayload }),
  });

  const criticAgent = agent({
    name: "ScoutCritic",
    model: input.modelBundle.fastId,
    tools: [inspectCandidatesTool],
    instructions: [
      "You are Lark's Staff-Engineer ScoutCritic filtering candidate Code-to-Docs drift findings.",
      "Your job is STRICT PRECISION: reject any false positive so engineers NEVER receive noisy or broken doc PRs.",
      "Mark valid=false for: tutorial/demo pseudo-code (e.g. imaginary user files like './Post' or './MyDecorator'),",
      "third-party library examples, illustrative placeholders, or optional environment variables only used in tests.",
      "Mark valid=true ONLY when the documentation clearly contradicts real repository code, package scripts, CLI flags, or links.",
      'Respond with ONLY a single JSON object: { "decisions": [ { "index": 0, "valid": true, "reason": "concise reason" } ] }.',
    ].join(" "),
  });

  try {
    const output = await runAgent(
      criticAgent,
      `Audit these ${candidatePayload.length} candidate documentation drift items and return ONLY JSON decisions:\n${JSON.stringify(candidatePayload, null, 2)}`,
      { providers: [...input.modelBundle.providers] },
    );

    const parsed = parseJsonObjectFromText<{ decisions?: Array<Partial<ScoutCriticDecision>> }>(
      extractRunOutputText(output.content),
    );

    if (!parsed || !Array.isArray(parsed.decisions)) {
      return { verified: input.mismatches, dropped: [] };
    }

    const decisionMap = new Map<number, ScoutCriticDecision>();
    for (const item of parsed.decisions) {
      if (typeof item.index === "number" && typeof item.valid === "boolean") {
        decisionMap.set(item.index, {
          index: item.index,
          valid: item.valid,
          reason: typeof item.reason === "string" && item.reason.trim().length > 0
            ? item.reason.trim()
            : (item.valid ? "Verified real documentation drift" : "Rejected as false positive"),
        });
      }
    }

    const verified: DocDriftMismatch[] = [];
    const dropped: Array<{ mismatch: DocDriftMismatch; reason: string }> = [];

    for (let idx = 0; idx < input.mismatches.length; idx += 1) {
      const mismatch = input.mismatches[idx]!;
      const decision = decisionMap.get(idx);
      if (decision && !decision.valid) {
        dropped.push({ mismatch, reason: decision.reason });
        input.eventLogger.append({
          shiftId: input.shiftId,
          eventType: "FALSE_POSITIVE_DROPPED",
          agentName: "ScoutAgent",
          payload: {
            kind: mismatch.kind,
            symbol: mismatch.symbol,
            docFile: mismatch.docFile,
            docLine: mismatch.docLine,
            reason: decision.reason,
          },
        });
      } else {
        verified.push(mismatch);
      }
    }

    return { verified, dropped };
  } catch (error: unknown) {
    input.eventLogger.append({
      shiftId: input.shiftId,
      eventType: "SCOUT_CRITIC_FALLBACK",
      agentName: "ScoutAgent",
      payload: {
        error: error instanceof Error ? error.message : String(error),
        candidateCount: input.mismatches.length,
      },
    });
    return { verified: input.mismatches, dropped: [] };
  }
}

/**
 * Agent 1: ScoutAgent (v2 Super-Soldier)
 * Stage A (Deterministic, 0 tokens): Pulls SonarQube issues/hotspots + live rule docs,
 *   uncovered files, and package-aware doc drift with ±15-line context.
 * Stage B (Omega ScoutCritic): Filters false-positive doc candidates before they enter SQLite.
 * Schedules Quality -> Coverage -> Docs round-robin for balanced overnight progress.
 */
export async function runScoutAgent(input: ScoutDiscoveryInput): Promise<ScoutDiscoveryOutput> {
  const maxTasks = input.maxTasksPerCycle ?? 60;
  const qualityTasks: UpsertTaskInput[] = [];
  const coverageTasks: UpsertTaskInput[] = [];
  const docTasks: UpsertTaskInput[] = [];

  // 1. Pillar 1 & 2 from SonarQube Cloud (if configured)
  if (input.sonarClient) {
    const [issues, hotspots, sonarCoverageTree] = await Promise.all([
      input.sonarClient.searchOpenIssues(100),
      input.sonarClient.searchOpenHotspots(50),
      input.sonarClient.getUncoveredFiles(100),
    ]);

    const ruleDetailsMap = await fetchUniqueRuleDetails(
      input.sonarClient,
      issues.map((issue) => issue.rule),
    );

    for (const issue of issues) {
      const ruleDetails = ruleDetailsMap.get(issue.rule);
      const dedupeKey = computeTaskDedupeKey(
        "quality",
        issue.filePath,
        issue.rule,
        `line:${issue.line ?? 0}:${issue.key}`,
      );
      qualityTasks.push({
        taskId: makeTaskId(input.shiftId, "quality", dedupeKey),
        shiftId: input.shiftId,
        dedupeKey,
        pillar: "quality",
        title: `${issue.type}: ${issue.message.slice(0, 110)}`,
        targetFiles: [issue.filePath],
        sonarKey: issue.key,
        sonarRule: issue.rule,
        sonarSeverity: issue.severity,
        sonarType: issue.type,
        evidence: {
          sonarKey: issue.key,
          rule: issue.rule,
          ruleName: ruleDetails?.name ?? null,
          ruleSummary: ruleDetails?.summaryMarkdown ?? null,
          line: issue.line,
          message: issue.message,
          effort: issue.effort,
        },
        priorityScore: scoreQualityPriority(issue.type, issue.severity),
      });
    }

    for (const hotspot of hotspots) {
      const dedupeKey = computeTaskDedupeKey(
        "quality",
        hotspot.filePath,
        hotspot.securityCategory,
        `hotspot:${hotspot.key}`,
      );
      qualityTasks.push({
        taskId: makeTaskId(input.shiftId, "quality", dedupeKey),
        shiftId: input.shiftId,
        dedupeKey,
        pillar: "quality",
        title: `Security Hotspot (${hotspot.securityCategory}): ${hotspot.message.slice(0, 95)}`,
        targetFiles: [hotspot.filePath],
        sonarKey: hotspot.key,
        sonarRule: hotspot.securityCategory,
        sonarSeverity: hotspot.vulnerabilityProbability === "HIGH" ? "CRITICAL" : "MAJOR",
        sonarType: "SECURITY_HOTSPOT",
        evidence: {
          hotspotKey: hotspot.key,
          securityCategory: hotspot.securityCategory,
          probability: hotspot.vulnerabilityProbability,
          line: hotspot.line,
          message: hotspot.message,
        },
        priorityScore: 95,
      });
    }

    const sonarCoverageCandidates = selectCoverageCandidatesFromSonar(sonarCoverageTree);
    for (const candidate of sonarCoverageCandidates) {
      const dedupeKey = computeTaskDedupeKey("coverage", candidate.filePath, "uncovered_file");
      coverageTasks.push({
        taskId: makeTaskId(input.shiftId, "coverage", dedupeKey),
        shiftId: input.shiftId,
        dedupeKey,
        pillar: "coverage",
        title: `Add unit tests for ${candidate.filePath} (${candidate.lineCoveragePct}% cov, ${candidate.uncoveredLineCount} uncovered lines)`,
        targetFiles: [candidate.filePath],
        evidence: {
          lineCoveragePct: candidate.lineCoveragePct,
          uncoveredLineCount: candidate.uncoveredLineCount,
          ncloc: candidate.ncloc,
        },
        priorityScore: Math.min(90, Math.max(84, 84 + Math.round(candidate.uncoveredLineCount * 0.1))),
      });
    }
  }

  // Fallback / local LCOV coverage discovery if Sonar tree returned none
  if (coverageTasks.length === 0) {
    const lcovMap = loadLcovFile(resolveDefaultLcovPath(input.repoRoot), input.repoRoot);
    const localCandidates = selectCoverageCandidatesFromLcov(lcovMap);
    for (const candidate of localCandidates) {
      const dedupeKey = computeTaskDedupeKey("coverage", candidate.filePath, "uncovered_file");
      coverageTasks.push({
        taskId: makeTaskId(input.shiftId, "coverage", dedupeKey),
        shiftId: input.shiftId,
        dedupeKey,
        pillar: "coverage",
        title: `Add unit tests for ${candidate.filePath} (${candidate.lineCoveragePct}% cov)`,
        targetFiles: [candidate.filePath],
        evidence: {
          lineCoveragePct: candidate.lineCoveragePct,
          uncoveredLineCount: candidate.uncoveredLineCount,
          uncoveredLineNumbers: candidate.uncoveredLineNumbers.slice(0, 40),
        },
        priorityScore: Math.min(90, Math.max(84, 84 + Math.round(candidate.uncoveredLineCount * 0.1))),
      });
    }
  }

  // 2. Pillar 3: Package-Aware Deterministic Doc Drift + Omega ScoutCritic Filter
  const rawDocMismatches = analyzeDocDrift(input.repoRoot);
  const { verified: docMismatches, dropped: droppedDocMismatches } =
    await filterDocMismatchesWithScoutCritic({
      shiftId: input.shiftId,
      mismatches: rawDocMismatches,
      modelBundle: input.modelBundle,
      eventLogger: input.eventLogger,
      disableScoutCritic: input.disableScoutCritic,
    });

  for (const mismatch of docMismatches) {
    docTasks.push({
      taskId: makeTaskId(input.shiftId, "docs", mismatch.dedupeKey),
      shiftId: input.shiftId,
      dedupeKey: mismatch.dedupeKey,
      pillar: "docs",
      title: `Reconcile ${mismatch.kind} in ${mismatch.docFile} (${mismatch.symbol})`,
      targetFiles: [mismatch.docFile],
      evidence: {
        kind: mismatch.kind,
        symbol: mismatch.symbol,
        docFile: mismatch.docFile,
        docLine: mismatch.docLine,
        docSnippet: mismatch.docSnippet,
        docContext: mismatch.docContext,
        codeFile: mismatch.codeFile,
        codeLine: mismatch.codeLine,
        codeSnippet: mismatch.codeSnippet,
        message: mismatch.message,
      },
      priorityScore: 82,
    });
  }

  // Sort quality tasks descending so BUG / HOTSPOT / MAJOR lead the bucket
  qualityTasks.sort((a, b) => (b.priorityScore ?? 0) - (a.priorityScore ?? 0));

  // Interleave across pillars (quality -> coverage -> docs) for balanced overnight coverage
  const selected: UpsertTaskInput[] = [];
  const buckets = [qualityTasks, coverageTasks, docTasks];
  let cursor = 0;
  while (selected.length < maxTasks) {
    let addedInRound = false;
    for (const bucket of buckets) {
      const item = bucket[cursor];
      if (item && selected.length < maxTasks) {
        selected.push(item);
        addedInRound = true;
      }
    }
    if (!addedInRound) {
      break;
    }
    cursor += 1;
  }

  const upsertRes = input.repository.upsertTasks(selected);
  const countsByPillar: Record<DriftPillar, number> = {
    quality: selected.filter((t) => t.pillar === "quality").length,
    coverage: selected.filter((t) => t.pillar === "coverage").length,
    docs: selected.filter((t) => t.pillar === "docs").length,
  };

  input.eventLogger.append({
    shiftId: input.shiftId,
    eventType: "SCOUT_COMPLETED",
    agentName: "ScoutAgent",
    payload: {
      discoveredCount: selected.length,
      insertedCount: upsertRes.inserted,
      skippedDuplicates: upsertRes.skippedDuplicates,
      countsByPillar,
      docMismatchCount: docMismatches.length,
      falsePositivesDroppedCount: droppedDocMismatches.length,
    },
  });

  return {
    discoveredCount: selected.length,
    insertedCount: upsertRes.inserted,
    skippedDuplicates: upsertRes.skippedDuplicates,
    countsByPillar,
    docMismatchCount: docMismatches.length,
    falsePositivesDroppedCount: droppedDocMismatches.length,
  };
}
