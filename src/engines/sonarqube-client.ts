import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

export interface SonarRuleDetails {
  readonly key: string;
  readonly name: string;
  readonly severity: string;
  readonly type: string;
  readonly lang: string | null;
  readonly summaryMarkdown: string;
  readonly tags: ReadonlyArray<string>;
}

export type SonarScannerRunner = (
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly timeoutMs: number;
    readonly env: NodeJS.ProcessEnv;
  },
) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;

export interface SonarProjectSummary {
  readonly key: string;
  readonly name: string;
  readonly visibility: string | null;
  readonly lastAnalysisDate: string | null;
}

export interface SonarScanResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly ceTaskId: string | null;
  readonly dashboardUrl: string | null;
}

export interface EnsureSonarProjectOptions {
  readonly repoPath: string;
  readonly repoName: string;
  readonly candidateKeys?: ReadonlyArray<string>;
  readonly visibility?: "public" | "private";
  readonly autoCreate?: boolean;
  readonly runScan?: "auto" | "always" | "never";
  readonly headCommitIso?: string | null;
  readonly pollTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly onProgress?: (message: string) => void;
}

export interface EnsureSonarProjectResult {
  readonly client: SonarQubeClient;
  readonly organization: string;
  readonly projectKey: string;
  readonly projectName: string;
  readonly dashboardUrl: string;
  readonly projectsListUrl: string;
  readonly status: "existing" | "created" | "failed";
  readonly scanned: boolean;
  readonly ceTaskStatus: string | null;
  readonly warnings: ReadonlyArray<string>;
}

export interface SonarClientConfig {
  readonly baseUrl?: string;
  readonly token: string;
  readonly organization: string;
  readonly projectKey: string;
  readonly fetchImpl?: typeof fetch;
  readonly scannerRunner?: SonarScannerRunner;
  readonly timeoutMs?: number;
}

const DEFAULT_SCANNER_EXCLUSIONS = [
  "**/node_modules/**",
  "**/dist/**",
  "**/build/**",
  "**/.git/**",
  "**/coverage/**",
  "**/.lark/**",
  "**/.driftzero/**",
  "**/venv/**",
  "**/.venv/**",
  "**/__pycache__/**",
  "**/*.min.js",
].join(",");

const defaultScannerRunner: SonarScannerRunner = async (args, options) => {
  try {
    const { stdout, stderr } = await execFileAsync("sonar-scanner", [...args], {
      cwd: options.cwd,
      timeout: options.timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: options.env,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error: unknown) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string };
    const exitCode = typeof err.code === "number" ? err.code : 1;
    const extraErr = typeof err.code === "string" ? `${err.code}: ${String(error)}` : String(error);
    return {
      exitCode,
      stdout: err.stdout ?? "",
      stderr: err.stderr && err.stderr.trim().length > 0 ? err.stderr : extraErr,
    };
  }
};

export function parseReportTaskText(content: string): {
  readonly ceTaskId: string | null;
  readonly dashboardUrl: string | null;
  readonly projectKey: string | null;
} {
  let ceTaskId: string | null = null;
  let dashboardUrl: string | null = null;
  let projectKey: string | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (!val) {
      continue;
    }
    if (key === "ceTaskId") {
      ceTaskId = val;
    } else if (key === "dashboardUrl") {
      dashboardUrl = val;
    } else if (key === "projectKey") {
      projectKey = val;
    }
  }

  return { ceTaskId, dashboardUrl, projectKey };
}

function extractScanMetadataFromOutput(output: string): {
  readonly ceTaskId: string | null;
  readonly dashboardUrl: string | null;
} {
  const ceMatch = /\/api\/ce\/task\?id=([A-Za-z0-9_-]+)/.exec(output);
  const dashMatch = /(https?:\/\/[^\s"'<>]+(?:dashboard|project\/overview)\?id=[^\s"'<>]+)/.exec(output);
  return {
    ceTaskId: ceMatch?.[1] ?? null,
    dashboardUrl: dashMatch?.[1] ?? null,
  };
}

function trimDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 45) {
    end -= 1;
  }
  return value.slice(start, end);
}

function sanitizeSonarKeyPart(value: string): string {
  const cleaned = trimDashes(value.trim().replace(/[^A-Za-z0-9_.:-]+/g, "-"));
  return cleaned || "repo";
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

/**
 * Linear-time HTML tag stripper (zero backtracking risk) for SonarQube rule descriptions.
 */
function htmlToReadableText(input: string, maxChars = 1200): string {
  let out = "";
  let inTag = false;
  let lastWasSpace = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i] ?? "";
    if (ch === "<") {
      inTag = true;
      if (!lastWasSpace && out.length > 0) {
        out += " ";
        lastWasSpace = true;
      }
      continue;
    }
    if (ch === ">") {
      inTag = false;
      continue;
    }
    if (inTag) {
      continue;
    }
    if (ch === "\n" || ch === "\r" || ch === "\t" || ch === " ") {
      if (!lastWasSpace && out.length > 0) {
        out += " ";
        lastWasSpace = true;
      }
    } else {
      out += ch;
      lastWasSpace = false;
    }
    if (out.length >= maxChars) {
      break;
    }
  }

  return out
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .trim();
}

export class SonarQubeClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly authHeader: string;
  private readonly organization: string;
  private readonly projectKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly scannerRunner: SonarScannerRunner;
  private readonly timeoutMs: number;
  private readonly ruleCache = new Map<string, SonarRuleDetails | null>();

  constructor(config: SonarClientConfig) {
    this.baseUrl = trimTrailingSlashes(config.baseUrl ?? "https://sonarcloud.io");
    this.token = config.token;
    this.authHeader = `Basic ${Buffer.from(`${config.token}:`, "utf8").toString("base64")}`;
    this.organization = config.organization;
    this.projectKey = config.projectKey;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.scannerRunner = config.scannerRunner ?? defaultScannerRunner;
    this.timeoutMs = config.timeoutMs ?? 20_000;
  }

  getOrganization(): string {
    return this.organization;
  }

  getProjectKey(): string {
    return this.projectKey;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getDashboardUrl(projectKey = this.projectKey): string {
    return `${this.baseUrl}/project/overview?id=${encodeURIComponent(projectKey)}`;
  }

  withProjectKey(projectKey: string): SonarQubeClient {
    return new SonarQubeClient({
      baseUrl: this.baseUrl,
      token: this.token,
      organization: this.organization,
      projectKey,
      fetchImpl: this.fetchImpl,
      scannerRunner: this.scannerRunner,
      timeoutMs: this.timeoutMs,
    });
  }

  private async postFormJson<T>(
    apiPath: string,
    params: Record<string, string | number | undefined>,
  ): Promise<T> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        body.set(key, String(value));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${apiPath}`, {
        method: "POST",
        headers: {
          Authorization: this.authHeader,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: body.toString(),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`SonarQube API ${response.status} on ${apiPath}: ${text.slice(0, 280)}`);
      }

      const raw = await response.text();
      return (raw.trim().length > 0 ? JSON.parse(raw) : {}) as T;
    } finally {
      clearTimeout(timer);
    }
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

  async getRuleDetails(ruleKey: string): Promise<SonarRuleDetails | null> {
    if (this.ruleCache.has(ruleKey)) {
      return this.ruleCache.get(ruleKey) ?? null;
    }

    try {
      const res = await this.requestJson<{
        rule?: {
          key?: string;
          name?: string;
          severity?: string;
          type?: string;
          lang?: string;
          mdDesc?: string;
          htmlDesc?: string;
          descriptionSections?: Array<{ key?: string; content?: string }>;
          tags?: string[];
          sysTags?: string[];
        };
      }>("/api/rules/show", {
        key: ruleKey,
        organization: this.organization,
      });

      const rule = res.rule;
      if (!rule?.name) {
        this.ruleCache.set(ruleKey, null);
        return null;
      }

      const sectionText = (rule.descriptionSections ?? [])
        .map((sec) => `${sec.key ? `[${sec.key}] ` : ""}${htmlToReadableText(sec.content ?? "", 600)}`)
        .filter((s) => s.trim().length > 0)
        .join("\n");

      const rawDesc =
        sectionText ||
        (rule.mdDesc ? rule.mdDesc.trim().slice(0, 1200) : "") ||
        htmlToReadableText(rule.htmlDesc ?? "", 1200);

      const details: SonarRuleDetails = {
        key: rule.key ?? ruleKey,
        name: rule.name,
        severity: rule.severity ?? "MAJOR",
        type: rule.type ?? "CODE_SMELL",
        lang: rule.lang ?? null,
        summaryMarkdown: rawDesc.slice(0, 1200),
        tags: [...(rule.sysTags ?? []), ...(rule.tags ?? [])].slice(0, 8),
      };

      this.ruleCache.set(ruleKey, details);
      return details;
    } catch {
      this.ruleCache.set(ruleKey, null);
      return null;
    }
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

  async searchOrgProjects(options: {
    readonly projects?: ReadonlyArray<string>;
    readonly query?: string;
    readonly limit?: number;
  } = {}): Promise<ReadonlyArray<SonarProjectSummary>> {
    const res = await this.requestJson<{
      components?: Array<{
        key?: string;
        name?: string;
        visibility?: string;
        lastAnalysisDate?: string;
      }>;
    }>("/api/projects/search", {
      organization: this.organization,
      projects: options.projects && options.projects.length > 0 ? options.projects.join(",") : undefined,
      q: options.query,
      ps: Math.min(Math.max(1, options.limit ?? 100), 500),
    });

    return (res.components ?? [])
      .filter((c): c is { key: string; name?: string; visibility?: string; lastAnalysisDate?: string } =>
        Boolean(c.key),
      )
      .map((c) => ({
        key: c.key,
        name: c.name ?? c.key,
        visibility: c.visibility ?? null,
        lastAnalysisDate: c.lastAnalysisDate ?? null,
      }));
  }

  async findExistingProject(options: {
    readonly candidateKeys: ReadonlyArray<string>;
    readonly repoName?: string;
  }): Promise<SonarProjectSummary | null> {
    const uniqueCandidates = [...new Set(options.candidateKeys.map((k) => k.trim()).filter(Boolean))];
    if (uniqueCandidates.length > 0) {
      const exactMatches = await this.searchOrgProjects({ projects: uniqueCandidates, limit: 50 });
      for (const candidate of uniqueCandidates) {
        const hit = exactMatches.find((p) => p.key === candidate);
        if (hit) {
          return hit;
        }
      }
      if (exactMatches.length > 0) {
        return exactMatches[0] ?? null;
      }
    }

    const loweredCandidates = new Set(uniqueCandidates.map((k) => k.toLowerCase()));
    const normalizedRepoName = options.repoName?.trim().toLowerCase();
    const orgPrefix = `${this.organization.toLowerCase()}_`;

    const searched = normalizedRepoName
      ? await this.searchOrgProjects({ query: options.repoName, limit: 100 })
      : await this.searchOrgProjects({ limit: 100 });

    const keyMatch = searched.find((p) => loweredCandidates.has(p.key.toLowerCase()));
    if (keyMatch) {
      return keyMatch;
    }

    if (normalizedRepoName) {
      const nameMatch = searched.find(
        (p) =>
          p.name.trim().toLowerCase() === normalizedRepoName ||
          p.key.toLowerCase() === `${orgPrefix}${normalizedRepoName}`,
      );
      if (nameMatch) {
        return nameMatch;
      }
    }

    return null;
  }

  async createProject(options: {
    readonly projectKey?: string;
    readonly name: string;
    readonly visibility?: "public" | "private";
  }): Promise<SonarProjectSummary> {
    const key = options.projectKey ?? this.projectKey;
    const res = await this.postFormJson<{
      project?: {
        key?: string;
        name?: string;
        visibility?: string;
      };
    }>("/api/projects/create", {
      organization: this.organization,
      project: key,
      name: options.name,
      visibility: options.visibility ?? "public",
    });

    return {
      key: res.project?.key ?? key,
      name: res.project?.name ?? options.name,
      visibility: res.project?.visibility ?? options.visibility ?? "public",
      lastAnalysisDate: null,
    };
  }

  async runLocalScanner(
    repoPath: string,
    extraArgs: ReadonlyArray<string> = [],
    options: {
      readonly projectName?: string;
      readonly workingDir?: string;
    } = {},
  ): Promise<SonarScanResult> {
    const hasPropsFile = fs.existsSync(path.join(repoPath, "sonar-project.properties"));
    const tempWorkDir =
      options.workingDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "lark-sonar-work-"));
    const shouldCleanupWorkDir = !options.workingDir;

    const args: string[] = [
      `-Dsonar.organization=${this.organization}`,
      `-Dsonar.projectKey=${this.projectKey}`,
      `-Dsonar.host.url=${this.baseUrl}`,
      `-Dsonar.working.directory=${tempWorkDir}`,
    ];

    const hasArgPrefix = (prefix: string): boolean =>
      extraArgs.some((arg) => arg.startsWith(prefix));

    if (!hasPropsFile) {
      if (options.projectName && !hasArgPrefix("-Dsonar.projectName=")) {
        args.push(`-Dsonar.projectName=${options.projectName}`);
      }
      if (!hasArgPrefix("-Dsonar.sources=")) {
        args.push("-Dsonar.sources=.");
      }
      if (!hasArgPrefix("-Dsonar.exclusions=")) {
        args.push(`-Dsonar.exclusions=${DEFAULT_SCANNER_EXCLUSIONS}`);
      }
      const defaultLcov = path.join(repoPath, "coverage", "lcov.info");
      if (fs.existsSync(defaultLcov) && !hasArgPrefix("-Dsonar.javascript.lcov.reportPaths=")) {
        args.push("-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info");
      }
    }

    args.push(...extraArgs);

    try {
      const result = await this.scannerRunner(args, {
        cwd: repoPath,
        timeoutMs: 240_000,
        env: {
          ...process.env,
          SONAR_TOKEN: this.token,
        },
      });

      let ceTaskId: string | null = null;
      let dashboardUrl: string | null = null;

      const reportTaskPath = path.join(tempWorkDir, "report-task.txt");
      if (fs.existsSync(reportTaskPath)) {
        const parsed = parseReportTaskText(fs.readFileSync(reportTaskPath, "utf8"));
        ceTaskId = parsed.ceTaskId;
        dashboardUrl = parsed.dashboardUrl;
      }

      if (!ceTaskId || !dashboardUrl) {
        const fromOut = extractScanMetadataFromOutput(`${result.stdout}\n${result.stderr}`);
        ceTaskId ??= fromOut.ceTaskId;
        dashboardUrl ??= fromOut.dashboardUrl;
      }

      return {
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        ceTaskId,
        dashboardUrl: dashboardUrl ?? this.getDashboardUrl(),
      };
    } finally {
      if (shouldCleanupWorkDir && fs.existsSync(tempWorkDir)) {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
      }
    }
  }

  async ensureProjectAndScan(options: EnsureSonarProjectOptions): Promise<EnsureSonarProjectResult> {
    const warnings: string[] = [];
    const candidateKeys = [...new Set([this.projectKey, ...(options.candidateKeys ?? [])].filter(Boolean))];
    const projectsListUrl = `${this.baseUrl}/projects`;
    const runScanMode = options.runScan ?? "auto";
    const autoCreate = options.autoCreate ?? true;

    let resolvedProject: SonarProjectSummary | null = null;
    let status: "existing" | "created" | "failed" = "existing";

    try {
      resolvedProject = await this.findExistingProject({
        candidateKeys,
        repoName: options.repoName,
      });
    } catch (error: unknown) {
      warnings.push(
        `Could not query SonarQube Cloud projects in org '${this.organization}': ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        client: this,
        organization: this.organization,
        projectKey: this.projectKey,
        projectName: options.repoName,
        dashboardUrl: this.getDashboardUrl(),
        projectsListUrl,
        status: "failed",
        scanned: false,
        ceTaskStatus: null,
        warnings,
      };
    }

    if (!resolvedProject) {
      if (!autoCreate) {
        warnings.push(
          `SonarQube Cloud project '${this.projectKey}' was not found in org '${this.organization}' and auto-provisioning is disabled.`,
        );
        return {
          client: this,
          organization: this.organization,
          projectKey: this.projectKey,
          projectName: options.repoName,
          dashboardUrl: this.getDashboardUrl(),
          projectsListUrl,
          status: "failed",
          scanned: false,
          ceTaskStatus: null,
          warnings,
        };
      }

      options.onProgress?.(
        `Provisioning new SonarQube Cloud project '${this.projectKey}' in org '${this.organization}'...`,
      );

      try {
        resolvedProject = await this.createProject({
          projectKey: this.projectKey,
          name: options.repoName,
          visibility: options.visibility ?? "public",
        });
        status = "created";
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const isKeyCollision = /already exists|key already/i.test(message);

        if (isKeyCollision) {
          const suffix = crypto
            .createHash("sha256")
            .update(`${this.organization}:${this.projectKey}:${options.repoName}`)
            .digest("hex")
            .slice(0, 6);
          const fallbackKey = `${sanitizeSonarKeyPart(this.organization)}_${sanitizeSonarKeyPart(options.repoName)}_${suffix}`;
          warnings.push(
            `SonarQube Cloud key '${this.projectKey}' already exists globally; retrying with org-scoped key '${fallbackKey}'.`,
          );
          try {
            resolvedProject = await this.createProject({
              projectKey: fallbackKey,
              name: options.repoName,
              visibility: options.visibility ?? "public",
            });
            status = "created";
          } catch (retryErr: unknown) {
            warnings.push(
              `Failed to provision SonarQube Cloud project '${fallbackKey}': ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
            );
            return {
              client: this,
              organization: this.organization,
              projectKey: this.projectKey,
              projectName: options.repoName,
              dashboardUrl: this.getDashboardUrl(),
              projectsListUrl,
              status: "failed",
              scanned: false,
              ceTaskStatus: null,
              warnings,
            };
          }
        } else {
          warnings.push(
            `Failed to provision SonarQube Cloud project '${this.projectKey}': ${message}`,
          );
          return {
            client: this,
            organization: this.organization,
            projectKey: this.projectKey,
            projectName: options.repoName,
            dashboardUrl: this.getDashboardUrl(),
            projectsListUrl,
            status: "failed",
            scanned: false,
            ceTaskStatus: null,
            warnings,
          };
        }
      }
    }

    const activeClient =
      resolvedProject.key === this.projectKey ? this : this.withProjectKey(resolvedProject.key);
    let dashboardUrl = activeClient.getDashboardUrl(resolvedProject.key);

    let shouldScan = false;
    if (runScanMode === "always") {
      shouldScan = true;
    } else if (runScanMode === "auto") {
      if (status === "created" || !resolvedProject.lastAnalysisDate) {
        shouldScan = true;
      } else if (options.headCommitIso) {
        const headMs = Date.parse(options.headCommitIso);
        const lastMs = Date.parse(resolvedProject.lastAnalysisDate);
        if (Number.isFinite(headMs) && Number.isFinite(lastMs) && headMs > lastMs + 60_000) {
          shouldScan = true;
        }
      }
    }

    let scanned = false;
    let ceTaskStatus: string | null = null;

    if (shouldScan) {
      options.onProgress?.(
        `Running sonar-scanner on ${options.repoPath} for ${this.organization}/${resolvedProject.key}...`,
      );
      const scanRes = await activeClient.runLocalScanner(options.repoPath, [], {
        projectName: resolvedProject.name,
      });

      if (scanRes.dashboardUrl) {
        dashboardUrl = scanRes.dashboardUrl;
      }

      if (scanRes.exitCode !== 0) {
        const combinedOut = `${scanRes.stdout}\n${scanRes.stderr}`;
        if (/automatic analysis is enabled/i.test(combinedOut) && status === "existing") {
          warnings.push(
            `SonarCloud Automatic Analysis is already enabled for '${resolvedProject.key}'; skipped local sonar-scanner and reused SonarCloud's existing analysis.`,
          );
        } else if (/ENOENT|not found|No such file/i.test(combinedOut)) {
          warnings.push(
            `sonar-scanner CLI is unavailable; project '${resolvedProject.key}' is provisioned at ${dashboardUrl} but could not be scanned locally.`,
          );
        } else {
          const tail = combinedOut.trim().slice(-240).replace(/\s+/g, " ");
          warnings.push(
            `sonar-scanner failed (exit ${scanRes.exitCode}) for '${resolvedProject.key}': ${tail}`,
          );
        }
      } else {
        scanned = true;
        if (scanRes.ceTaskId) {
          options.onProgress?.(
            `Waiting for SonarQube Cloud analysis task ${scanRes.ceTaskId} to complete...`,
          );
          try {
            const ce = await activeClient.pollCeTask(scanRes.ceTaskId, {
              maxWaitMs: options.pollTimeoutMs ?? 180_000,
              pollIntervalMs: options.pollIntervalMs ?? 3_000,
            });
            ceTaskStatus = ce.status;
            if (ce.status !== "SUCCESS") {
              warnings.push(
                `SonarQube Cloud analysis task ${scanRes.ceTaskId} ended with status=${ce.status}; fetched issues may be incomplete until indexing finishes.`,
              );
            }
          } catch (pollErr: unknown) {
            ceTaskStatus = "POLL_ERROR";
            warnings.push(
              `Could not poll SonarQube Cloud CE task ${scanRes.ceTaskId}: ${pollErr instanceof Error ? pollErr.message : String(pollErr)}`,
            );
          }
        }
      }
    }

    return {
      client: activeClient,
      organization: this.organization,
      projectKey: resolvedProject.key,
      projectName: resolvedProject.name,
      dashboardUrl,
      projectsListUrl,
      status,
      scanned,
      ceTaskStatus,
      warnings,
    };
  }
}
