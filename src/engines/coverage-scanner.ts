import fs from "node:fs";
import path from "node:path";
import type { SonarFileCoverage } from "./sonarqube-client.js";

export interface FileCoverageRecord {
  readonly filePath: string;
  readonly linesFound: number;
  readonly linesHit: number;
  readonly uncoveredLines: ReadonlyArray<number>;
  readonly lineCoveragePct: number;
}

export interface CoverageCandidate {
  readonly filePath: string;
  readonly lineCoveragePct: number;
  readonly uncoveredLineCount: number;
  readonly uncoveredLineNumbers: ReadonlyArray<number>;
  readonly ncloc: number;
}

export interface CoverageDeltaResult {
  readonly filePath: string;
  readonly beforePct: number;
  readonly afterPct: number;
  readonly deltaPct: number;
  readonly beforeLinesHit: number;
  readonly afterLinesHit: number;
  readonly improved: boolean;
}

const EXCLUDED_COVERAGE_PATH_PATTERN =
  /(?:^|\/)(?:dist|build|coverage|node_modules|migrations|__mocks__)\/|\.d\.ts$|\.(?:test|spec)\.[cm]?[jt]sx?$/i;

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function normalizeRepoRelative(rawPath: string, repoRoot?: string): string {
  const normalized = rawPath.replaceAll("\\", "/");
  if (repoRoot) {
    const cleanRoot = trimTrailingSlashes(repoRoot.replaceAll("\\", "/"));
    if (normalized.startsWith(`${cleanRoot}/`)) {
      return normalized.slice(cleanRoot.length + 1);
    }
  }
  return normalized.startsWith("./") ? normalized.slice(2) : normalized;
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Deterministic LCOV parser supporting Vitest v8 / Istanbul lcov.info reports.
 */
export function parseLcovContent(lcovText: string, repoRoot?: string): Map<string, FileCoverageRecord> {
  const results = new Map<string, FileCoverageRecord>();
  let currentFile: string | null = null;
  let linesFound = 0;
  let linesHit = 0;
  let uncovered: number[] = [];

  for (const rawLine of lcovText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      currentFile = normalizeRepoRelative(line.slice(3), repoRoot);
      linesFound = 0;
      linesHit = 0;
      uncovered = [];
    } else if (line.startsWith("DA:") && currentFile) {
      const parts = line.slice(3).split(",");
      const lineNo = Number(parts[0]);
      const hits = Number(parts[1]);
      if (Number.isFinite(lineNo) && Number.isFinite(hits)) {
        linesFound += 1;
        if (hits > 0) {
          linesHit += 1;
        } else {
          uncovered.push(lineNo);
        }
      }
    } else if (line === "end_of_record" && currentFile) {
      const pct = linesFound > 0 ? roundPct((linesHit / linesFound) * 100) : 100;
      results.set(currentFile, {
        filePath: currentFile,
        linesFound,
        linesHit,
        uncoveredLines: uncovered,
        lineCoveragePct: pct,
      });
      currentFile = null;
    }
  }

  return results;
}

export function loadLcovFile(lcovPath: string, repoRoot?: string): Map<string, FileCoverageRecord> {
  if (!fs.existsSync(lcovPath)) {
    return new Map();
  }
  return parseLcovContent(fs.readFileSync(lcovPath, "utf8"), repoRoot);
}

export function selectCoverageCandidatesFromSonar(
  files: ReadonlyArray<SonarFileCoverage>,
  options: { minNcloc?: number; minUncoveredLines?: number; maxCoveragePct?: number } = {},
): ReadonlyArray<CoverageCandidate> {
  const minNcloc = options.minNcloc ?? 20;
  const minUncoveredLines = options.minUncoveredLines ?? 10;
  const maxCoveragePct = options.maxCoveragePct ?? 80;

  return files
    .filter(
      (file) =>
        !EXCLUDED_COVERAGE_PATH_PATTERN.test(file.filePath) &&
        file.ncloc >= minNcloc &&
        file.uncoveredLines >= minUncoveredLines &&
        file.coveragePct < maxCoveragePct,
    )
    .sort((a, b) => b.uncoveredLines - a.uncoveredLines)
    .map((file) => ({
      filePath: file.filePath,
      lineCoveragePct: file.coveragePct,
      uncoveredLineCount: file.uncoveredLines,
      uncoveredLineNumbers: [],
      ncloc: file.ncloc,
    }));
}

export function selectCoverageCandidatesFromLcov(
  lcovMap: ReadonlyMap<string, FileCoverageRecord>,
  options: { minLines?: number; minUncoveredLines?: number; maxCoveragePct?: number } = {},
): ReadonlyArray<CoverageCandidate> {
  const minLines = options.minLines ?? 15;
  const minUncoveredLines = options.minUncoveredLines ?? 5;
  const maxCoveragePct = options.maxCoveragePct ?? 80;

  return [...lcovMap.values()]
    .filter(
      (record) =>
        !EXCLUDED_COVERAGE_PATH_PATTERN.test(record.filePath) &&
        record.linesFound >= minLines &&
        record.uncoveredLines.length >= minUncoveredLines &&
        record.lineCoveragePct < maxCoveragePct,
    )
    .sort((a, b) => b.uncoveredLines.length - a.uncoveredLines.length)
    .map((record) => ({
      filePath: record.filePath,
      lineCoveragePct: record.lineCoveragePct,
      uncoveredLineCount: record.uncoveredLines.length,
      uncoveredLineNumbers: record.uncoveredLines,
      ncloc: record.linesFound,
    }));
}

export function computeCoverageDelta(
  beforeMap: ReadonlyMap<string, FileCoverageRecord>,
  afterMap: ReadonlyMap<string, FileCoverageRecord>,
  targetFilePath: string,
): CoverageDeltaResult {
  const normalized = normalizeRepoRelative(targetFilePath);
  const before = beforeMap.get(normalized);
  const after = afterMap.get(normalized);

  const beforePct = before?.lineCoveragePct ?? 0;
  const afterPct = after?.lineCoveragePct ?? 0;
  const beforeLinesHit = before?.linesHit ?? 0;
  const afterLinesHit = after?.linesHit ?? 0;
  const deltaPct = roundPct(afterPct - beforePct);

  return {
    filePath: normalized,
    beforePct,
    afterPct,
    deltaPct,
    beforeLinesHit,
    afterLinesHit,
    improved: afterLinesHit > beforeLinesHit && afterPct > beforePct,
  };
}

export function resolveDefaultLcovPath(repoRoot: string): string {
  return path.join(repoRoot, "coverage", "lcov.info");
}
