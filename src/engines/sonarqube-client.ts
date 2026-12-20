import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type SonarQualityGateStatus = "OK" | "WARN" | "ERROR" | "NONE";
export type SonarSeverity = "BLOCKER" | "CRITICAL" | "MAJOR" | "MINOR" | "INFO";
export type SonarIssueType = "BUG" | "VULNERABILITY" | "CODE_SMELL" | "SECURITY_HOTSPOT";

export interface SonarProjectSnapshot {
  readonly capturedAt: string;
  readonly qualityGateStatus: SonarQualityGateStatus;
  readonly bugs: number;
  readonly vulnerabilities: number;
  readonly codeSmells: number;
  readonly securityHotspots: number;
  readonly coveragePct: number;
  readonly uncoveredLines: number;
  readonly ncloc: number;
}

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity: SonarSeverity;
  readonly type: SonarIssueType;
  readonly component: string;
  readonly filePath: string;
  readonly line: number | null;
  readonly message: string;
  readonly effort: string | null;
}

export interface SonarHotspot {
  readonly key: string;
  readonly securityCategory: string;
  readonly vulnerabilityProbability: string;
  readonly component: string;
  readonly filePath: string;
  readonly line: number | null;
  readonly message: string;
  readonly status: string;
}

export interface SonarFileCoverage {
  readonly filePath: string;
  readonly coveragePct: number;
  readonly uncoveredLines: number;
  readonly uncoveredConditions: number;
  readonly ncloc: number;
}

export interface SonarClientConfig {
  readonly baseUrl?: string;
  readonly token: string;
  readonly organization: string;
  readonly projectKey: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

function stripComponentPrefix(component: string, projectKey: string): string {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

function parseNumericMeasure(measures: ReadonlyArray<{ metric: string; value?: string }>, name: string): number {
  const entry = measures.find((m) => m.metric === name);
  const parsed = entry?.value !== undefined ? Number(entry.value) : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export class SonarQubeClient {
  private readonly baseUrl: string;
  private readonly authHeader: string;
  private readonly organization: string;
  private readonly projectKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: SonarClientConfig) {
    this.baseUrl = trimTrailingSlashes(config.baseUrl ?? "https://sonarcloud.io");
    this.authHeader = `Basic ${Buffer.from(`${config.token}:`, "utf8").toString("base64")}`;
    this.organization = config.organization;
    this.projectKey = config.projectKey;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  private async requestJson<T>(apiPath: string, params: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${this.baseUrl}${apiPath}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Authorization: this.authHeader,
          Accept: "application/json",
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`SonarQube API ${response.status} on ${apiPath}: ${body.slice(0, 240)}`);
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async getProjectSnapshot(): Promise<SonarProjectSnapshot> {
    const metricKeys = [
      "bugs",
      "vulnerabilities",
      "code_smells",
      "security_hotspots",
      "coverage",
      "uncovered_lines",
      "ncloc",
    ].join(",");

    const [gateRes, measuresRes] = await Promise.all([
      this.requestJson<{ projectStatus?: { status?: SonarQualityGateStatus } }>(
        "/api/qualitygates/project_status",
        { projectKey: this.projectKey },
      ),
      this.requestJson<{ component?: { measures?: Array<{ metric: string; value?: string }> } }>(
        "/api/measures/component",
        { component: this.projectKey, metricKeys },
      ),
    ]);

    const measures = measuresRes.component?.measures ?? [];
    return {
      capturedAt: new Date().toISOString(),
      qualityGateStatus: gateRes.projectStatus?.status ?? "NONE",
      bugs: Math.round(parseNumericMeasure(measures, "bugs")),
      vulnerabilities: Math.round(parseNumericMeasure(measures, "vulnerabilities")),
      codeSmells: Math.round(parseNumericMeasure(measures, "code_smells")),
      securityHotspots: Math.round(parseNumericMeasure(measures, "security_hotspots")),
      coveragePct: parseNumericMeasure(measures, "coverage"),
      uncoveredLines: Math.round(parseNumericMeasure(measures, "uncovered_lines")),
      ncloc: Math.round(parseNumericMeasure(measures, "ncloc")),
    };
  }

  async searchOpenIssues(limit = 100): Promise<ReadonlyArray<SonarIssue>> {
    const res = await this.requestJson<{
      issues?: Array<{
        key: string;
        rule: string;
        severity: SonarSeverity;
        type: SonarIssueType;
        component: string;
        line?: number;
        message: string;
        effort?: string;
      }>;
    }>("/api/issues/search", {
      componentKeys: this.projectKey,
      organization: this.organization,
      resolved: "false",
      types: "BUG,CODE_SMELL,VULNERABILITY",
      s: "SEVERITY",
      asc: "false",
      ps: Math.min(Math.max(1, limit), 100),
    });

    return (res.issues ?? []).map((issue) => ({
      key: issue.key,
      rule: issue.rule,
      severity: issue.severity,
      type: issue.type,
      component: issue.component,
      filePath: stripComponentPrefix(issue.component, this.projectKey),
      line: issue.line ?? null,
      message: issue.message,
      effort: issue.effort ?? null,
    }));
  }

  async searchOpenHotspots(limit = 100): Promise<ReadonlyArray<SonarHotspot>> {
    const res = await this.requestJson<{
      hotspots?: Array<{
        key: string;
        securityCategory?: string;
        vulnerabilityProbability?: string;
        component: string;
        line?: number;
        message: string;
        status: string;
      }>;
    }>("/api/hotspots/search", {
      projectKey: this.projectKey,
      status: "TO_REVIEW",
      ps: Math.min(Math.max(1, limit), 100),
    });

    return (res.hotspots ?? []).map((hotspot) => ({
      key: hotspot.key,
      securityCategory: hotspot.securityCategory ?? "security",
      vulnerabilityProbability: hotspot.vulnerabilityProbability ?? "MEDIUM",
      component: hotspot.component,
      filePath: stripComponentPrefix(hotspot.component, this.projectKey),
      line: hotspot.line ?? null,
      message: hotspot.message,
      status: hotspot.status,
    }));
  }

  async getUncoveredFiles(limit = 100): Promise<ReadonlyArray<SonarFileCoverage>> {
    const res = await this.requestJson<{
      components?: Array<{
        key: string;
        path?: string;
        measures?: Array<{ metric: string; value?: string }>;
      }>;
    }>("/api/measures/component_tree", {
      component: this.projectKey,
      qualifiers: "FIL",
      metricKeys: "coverage,uncovered_lines,uncovered_conditions,ncloc",
      s: "metric",
      metricSort: "uncovered_lines",
      asc: "false",
      ps: Math.min(Math.max(1, limit), 100),
    });

    return (res.components ?? []).map((comp) => {
      const measures = comp.measures ?? [];
      return {
        filePath: comp.path ?? stripComponentPrefix(comp.key, this.projectKey),
        coveragePct: parseNumericMeasure(measures, "coverage"),
        uncoveredLines: Math.round(parseNumericMeasure(measures, "uncovered_lines")),
        uncoveredConditions: Math.round(parseNumericMeasure(measures, "uncovered_conditions")),
        ncloc: Math.round(parseNumericMeasure(measures, "ncloc")),
      };
    });
  }

  async pollCeTask(
    ceTaskId: string,
    options: { maxWaitMs?: number; pollIntervalMs?: number } = {},
  ): Promise<{ status: string; analysisId: string | null }> {
    const maxWaitMs = options.maxWaitMs ?? 180_000;
    const pollIntervalMs = options.pollIntervalMs ?? 5_000;
    const deadline = Date.now() + maxWaitMs;

    while (Date.now() <= deadline) {
      const res = await this.requestJson<{
        task?: { status?: string; analysisId?: string };
      }>("/api/ce/task", { id: ceTaskId });

      const status = res.task?.status ?? "UNKNOWN";
      if (status === "SUCCESS" || status === "FAILED" || status === "CANCELED") {
        return { status, analysisId: res.task?.analysisId ?? null };
      }

      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    return { status: "TIMEOUT", analysisId: null };
  }

  async runLocalScanner(repoPath: string, extraArgs: ReadonlyArray<string> = []): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }> {
    try {
      const { stdout, stderr } = await execFileAsync(
        "sonar-scanner",
        [
          `-Dsonar.organization=${this.organization}`,
          `-Dsonar.projectKey=${this.projectKey}`,
          `-Dsonar.host.url=${this.baseUrl}`,
          ...extraArgs,
        ],
        {
          cwd: repoPath,
          timeout: 240_000,
          env: {
            ...process.env,
            SONAR_TOKEN: process.env.SONAR_TOKEN,
          },
        },
      );
      return { exitCode: 0, stdout, stderr };
    } catch (error: unknown) {
      const err = error as { code?: number; stdout?: string; stderr?: string };
      return {
        exitCode: typeof err.code === "number" ? err.code : 1,
        stdout: err.stdout ?? "",
        stderr: err.stderr ?? String(error),
      };
    }
  }
}
