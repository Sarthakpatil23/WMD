import type { DriftPillar } from "../config/policy.js";
import {
  loadLcovFile,
  resolveDefaultLcovPath,
  selectCoverageCandidatesFromLcov,
  selectCoverageCandidatesFromSonar,
} from "../engines/coverage-scanner.js";
import { analyzeDocDrift } from "../engines/doc-drift-analyzer.js";
import type { SonarQubeClient, SonarSeverity } from "../engines/sonarqube-client.js";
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
  readonly repository: StateRepository;
  readonly eventLogger: ShiftEventLogger;
  readonly maxTasksPerCycle?: number;
}

export interface ScoutDiscoveryOutput {
  readonly discoveredCount: number;
  readonly insertedCount: number;
  readonly skippedDuplicates: number;
  readonly countsByPillar: Record<DriftPillar, number>;
  readonly docMismatchCount: number;
}

const SEVERITY_PRIORITY: Record<SonarSeverity, number> = {
  BLOCKER: 95,
  CRITICAL: 85,
  MAJOR: 72,
  MINOR: 55,
  INFO: 40,
};

function makeTaskId(pillar: DriftPillar, dedupeKey: string): string {
  const prefix = pillar === "quality" ? "dz-q" : (pillar === "coverage" ? "dz-c" : "dz-d");
  return `${prefix}-${dedupeKey.slice(0, 8)}`;
}

/**
 * Agent 1: ScoutAgent
 * Deterministically discovers real backlog across all 3 drift pillars:
 *  - Pillar 1: SonarQube bugs, code smells, vulnerabilities, and security hotspots
 *  - Pillar 2: SonarQube / LCOV uncovered files
 *  - Pillar 3: Deterministic Code-to-Docs mismatches
 * Interleaves pillar priorities so all 3 pillars make visible progress overnight.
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

    for (const issue of issues) {
      const dedupeKey = computeTaskDedupeKey(
        "quality",
        issue.filePath,
        issue.rule,
        `line:${issue.line ?? 0}:${issue.key}`,
      );
      qualityTasks.push({
        taskId: makeTaskId("quality", dedupeKey),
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
          line: issue.line,
          message: issue.message,
          effort: issue.effort,
        },
        priorityScore: SEVERITY_PRIORITY[issue.severity] ?? 60,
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
        taskId: makeTaskId("quality", dedupeKey),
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
        priorityScore: 98,
      });
    }

    const sonarCoverageCandidates = selectCoverageCandidatesFromSonar(sonarCoverageTree);
    for (const candidate of sonarCoverageCandidates) {
      const dedupeKey = computeTaskDedupeKey("coverage", candidate.filePath, "uncovered_file");
      coverageTasks.push({
        taskId: makeTaskId("coverage", dedupeKey),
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
        priorityScore: Math.min(90, 50 + candidate.uncoveredLineCount * 0.5),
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
        taskId: makeTaskId("coverage", dedupeKey),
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
        priorityScore: Math.min(88, 50 + candidate.uncoveredLineCount * 0.5),
      });
    }
  }

  // 2. Pillar 3: Deterministic Code-to-Docs Drift Analyzer (0 LLM tokens)
  const docMismatches = analyzeDocDrift(input.repoRoot);
  for (const mismatch of docMismatches) {
    docTasks.push({
      taskId: makeTaskId("docs", mismatch.dedupeKey),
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
        codeFile: mismatch.codeFile,
        codeLine: mismatch.codeLine,
        codeSnippet: mismatch.codeSnippet,
        message: mismatch.message,
      },
      priorityScore: 76,
    });
  }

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
    },
  });

  return {
    discoveredCount: selected.length,
    insertedCount: upsertRes.inserted,
    skippedDuplicates: upsertRes.skippedDuplicates,
    countsByPillar,
    docMismatchCount: docMismatches.length,
  };
}
