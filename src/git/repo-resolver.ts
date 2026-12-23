import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ResolvedRepoTarget {
  readonly repoPath: string;
  readonly sourceKind: "local" | "cloned" | "reused-clone";
  readonly requestedTarget: string;
  readonly remoteUrl: string;
  readonly defaultBranch: string;
  readonly repoSlug: string;
  readonly sonarProjectKeyFromProps: string | null;
  readonly sonarOrgFromProps: string | null;
  readonly hasPackageJson: boolean;
  readonly hasNodeModules: boolean;
  readonly detectedTestCommand: string;
  readonly warnings: ReadonlyArray<string>;
}

export type GitCommandRunner = (
  args: ReadonlyArray<string>,
  cwd?: string,
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

const defaultGitRunner: GitCommandRunner = async (args, cwd) => {
  const { stdout, stderr } = await execFileAsync("git", [...args], {
    cwd,
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout, stderr };
};

const GIT_BINARY =
  ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"].find((candidate) =>
    fs.existsSync(candidate),
  ) ?? "/usr/bin/git";

function trimChar(value: string, charCode: number): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === charCode) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === charCode) {
    end -= 1;
  }
  return value.slice(start, end);
}

function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function extractGitHubSlugFromUrl(remoteUrl: string): string {
  const cleaned = trimTrailingSlash(remoteUrl.trim());
  const match = /github\.com[:/]([^/\s]+\/[^/.\s]+?)(?:\.git)?$/i.exec(cleaned);
  return match?.[1] ?? "unknown/repo";
}

export function isRemoteRepoInput(rawTarget: string): boolean {
  const trimmed = rawTarget.trim();
  if (
    /^https?:\/\/[^\s]+$/i.test(trimmed) ||
    /^ssh:\/\/[^\s]+$/i.test(trimmed) ||
    /^git@[^\s:]+:[^\s]+$/.test(trimmed)
  ) {
    return true;
  }
  // Support shorthand GitHub slug "owner/repo" only when it doesn't exist locally
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(trimmed) && !fs.existsSync(trimmed)) {
    return true;
  }
  return false;
}

export function normalizeRemoteRepoUrl(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith("-")) {
    throw new Error(`Invalid repository target (cannot start with '-'): ${trimmed}`);
  }
  if (/^file:\/\//i.test(trimmed)) {
    throw new Error(`Unsupported file:// URL target; pass a local directory path instead: ${trimmed}`);
  }
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(trimmed)) {
    const cleanSlug = trimmed.replace(/\.git$/i, "");
    return `https://github.com/${cleanSlug}.git`;
  }
  if (
    /^https?:\/\/[^\s]+$/i.test(trimmed) ||
    /^ssh:\/\/[^\s]+$/i.test(trimmed) ||
    /^git@[^\s:]+:[^\s]+$/.test(trimmed)
  ) {
    // Strip trailing /tree/<branch> or /blob/... if someone pasted a GitHub browser URL
    const ghWebMatch = /^(https?:\/\/github\.com\/[^/\s]+\/[^/\s]+?)(?:\/(?:tree|blob|issues|pulls).*)?$/i.exec(
      trimmed,
    );
    if (ghWebMatch?.[1]) {
      const base = trimTrailingSlash(ghWebMatch[1]);
      return base.endsWith(".git") ? base : `${base}.git`;
    }
    return trimmed;
  }
  throw new Error(`Unsupported repository URL: ${trimmed}`);
}

export function buildSafeCloneDirName(remoteUrl: string): string {
  const slug = extractGitHubSlugFromUrl(remoteUrl);
  if (slug !== "unknown/repo") {
    return slug.replaceAll("/", "__").replace(/[^A-Za-z0-9._-]/g, "_");
  }
  const tail = remoteUrl
    .replace(/\.git$/i, "")
    .split(/[/:]/)
    .filter(Boolean)
    .slice(-2)
    .join("__");
  return (tail || "repo").replace(/[^A-Za-z0-9._-]/g, "_");
}

export function readSonarProperties(repoPath: string): {
  readonly projectKey: string | null;
  readonly organization: string | null;
} {
  const propsPath = path.join(repoPath, "sonar-project.properties");
  if (!fs.existsSync(propsPath)) {
    return { projectKey: null, organization: null };
  }

  let projectKey: string | null = null;
  let organization: string | null = null;
  const lines = fs.readFileSync(propsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === "sonar.projectKey" && val.length > 0) {
      projectKey = val;
    } else if (key === "sonar.organization" && val.length > 0) {
      organization = val;
    }
  }

  return { projectKey, organization };
}

export function doesRepoMatchEnvSonarKey(repoSlug: string, repoPath: string, envProjectKey: string): boolean {
  const normalizedKey = envProjectKey.trim().toLowerCase();
  if (!normalizedKey) {
    return false;
  }

  if (repoSlug !== "unknown/repo") {
    const [owner, repoName] = repoSlug.toLowerCase().split("/");
    const underscoreSlug = `${owner}_${repoName}`;
    const hyphenSlug = `${owner}-${repoName}`;
    if (
      normalizedKey === underscoreSlug ||
      normalizedKey === hyphenSlug ||
      normalizedKey === repoSlug.toLowerCase() ||
      (repoName && normalizedKey === repoName) ||
      (repoName && normalizedKey.endsWith(`_${repoName}`))
    ) {
      return true;
    }
  }

  const baseName = path.basename(path.resolve(repoPath)).toLowerCase();
  return normalizedKey === baseName || normalizedKey.endsWith(`_${baseName}`);
}

function sanitizeSonarKeySegment(raw: string): string {
  const cleaned = trimChar(raw.trim().replace(/[^A-Za-z0-9_.:-]+/g, "-"), 45);
  return cleaned || "repo";
}

export function deriveSonarProjectKeyForRepo(
  repoSlug: string,
  repoPath: string,
  sonarOrg: string,
): {
  readonly projectKey: string;
  readonly repoName: string;
  readonly candidateKeys: ReadonlyArray<string>;
} {
  const safeOrg = sanitizeSonarKeySegment(sonarOrg);
  if (repoSlug && repoSlug !== "unknown/repo" && repoSlug.includes("/")) {
    const [rawOwner = "", rawRepo = ""] = repoSlug.split("/");
    const safeOwner = sanitizeSonarKeySegment(rawOwner);
    const safeRepo = sanitizeSonarKeySegment(rawRepo);
    const repoName = rawRepo.trim() || path.basename(path.resolve(repoPath)) || "repo";

    if (safeOwner.toLowerCase() === safeOrg.toLowerCase()) {
      const primary = `${safeOwner}_${safeRepo}`;
      return {
        projectKey: primary,
        repoName,
        candidateKeys: [...new Set([primary, `${safeOrg}_${safeRepo}`])],
      };
    }

    const orgScoped = `${safeOrg}_${safeRepo}`;
    return {
      projectKey: orgScoped,
      repoName,
      candidateKeys: [...new Set([orgScoped, `${safeOwner}_${safeRepo}`])],
    };
  }

  const folderName = path.basename(path.resolve(repoPath)) || "repo";
  const safeFolder = sanitizeSonarKeySegment(folderName);
  const projectKey = `${safeOrg}_${safeFolder}`;
  return {
    projectKey,
    repoName: folderName,
    candidateKeys: [projectKey],
  };
}

export function getHeadCommitTimestampIso(repoPath: string): string | null {
  try {
    const out = execFileSync(GIT_BINARY, ["log", "-1", "--format=%cI"], {
      cwd: repoPath,
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

export function resolveSonarConfigForRepo(options: {
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly flagProjectKey?: string;
  readonly flagOrg?: string;
  readonly envProjectKey?: string;
  readonly envOrg?: string;
  readonly envToken?: string;
  readonly autoProvision?: boolean;
  readonly disableSonar?: boolean;
}): {
  readonly sonarProjectKey: string;
  readonly sonarOrg: string;
  readonly repoName: string;
  readonly candidateKeys: ReadonlyArray<string>;
  readonly enabled: boolean;
  readonly autoProvisionedKey: boolean;
  readonly warning: string | null;
} {
  const props = readSonarProperties(options.repoPath);
  const fallbackOrg = options.flagOrg ?? props.organization ?? options.envOrg ?? "local";
  const derived = deriveSonarProjectKeyForRepo(
    options.repoSlug,
    options.repoPath,
    fallbackOrg === "local" ? "local" : fallbackOrg,
  );

  if (options.disableSonar) {
    return {
      sonarProjectKey: "local",
      sonarOrg: "local",
      repoName: derived.repoName,
      candidateKeys: [],
      enabled: false,
      autoProvisionedKey: false,
      warning: null,
    };
  }

  if (options.flagProjectKey) {
    const sonarOrg = options.flagOrg ?? props.organization ?? options.envOrg ?? "local";
    return {
      sonarProjectKey: options.flagProjectKey,
      sonarOrg,
      repoName: derived.repoName,
      candidateKeys: [options.flagProjectKey],
      enabled: Boolean(options.envToken && sonarOrg !== "local" && options.flagProjectKey !== "local"),
      autoProvisionedKey: false,
      warning: null,
    };
  }

  if (props.projectKey) {
    const sonarOrg = options.flagOrg ?? props.organization ?? options.envOrg ?? "local";
    return {
      sonarProjectKey: props.projectKey,
      sonarOrg,
      repoName: derived.repoName,
      candidateKeys: [props.projectKey],
      enabled: Boolean(options.envToken && sonarOrg !== "local"),
      autoProvisionedKey: false,
      warning: null,
    };
  }

  if (options.envProjectKey && doesRepoMatchEnvSonarKey(options.repoSlug, options.repoPath, options.envProjectKey)) {
    const sonarOrg = options.flagOrg ?? options.envOrg ?? "local";
    return {
      sonarProjectKey: options.envProjectKey,
      sonarOrg,
      repoName: derived.repoName,
      candidateKeys: [...new Set([options.envProjectKey, ...derived.candidateKeys])],
      enabled: Boolean(options.envToken && sonarOrg !== "local"),
      autoProvisionedKey: false,
      warning: null,
    };
  }

  const effectiveOrg = options.flagOrg ?? options.envOrg;
  if (options.autoProvision && options.envToken && effectiveOrg && effectiveOrg !== "local") {
    const autoDerived = deriveSonarProjectKeyForRepo(options.repoSlug, options.repoPath, effectiveOrg);
    return {
      sonarProjectKey: autoDerived.projectKey,
      sonarOrg: effectiveOrg,
      repoName: autoDerived.repoName,
      candidateKeys: autoDerived.candidateKeys,
      enabled: true,
      autoProvisionedKey: true,
      warning: null,
    };
  }

  const warning = options.envProjectKey
    ? `Skipped .env SONAR_PROJECT_KEY (${options.envProjectKey}) because it does not match target repo '${options.repoSlug}' — pass --sonar-project <key> or add sonar-project.properties to include SonarQube Cloud issues.`
    : null;

  return {
    sonarProjectKey: "local",
    sonarOrg: "local",
    repoName: derived.repoName,
    candidateKeys: [],
    enabled: false,
    autoProvisionedKey: false,
    warning,
  };
}

export function inspectGitRepoMetadata(repoPath: string): {
  readonly remoteUrl: string;
  readonly defaultBranch: string;
  readonly repoSlug: string;
} {
  let remoteUrl = "https://github.com/local/repo.git";
  let defaultBranch = "main";

  const gitDir = path.join(repoPath, ".git");
  const headPath = path.join(gitDir, "HEAD");
  if (fs.existsSync(headPath)) {
    const headRaw = fs.readFileSync(headPath, "utf8").trim();
    if (headRaw.startsWith("ref: refs/heads/")) {
      defaultBranch = headRaw.slice("ref: refs/heads/".length).trim() || "main";
    }
  }

  const configPath = path.join(gitDir, "config");
  if (fs.existsSync(configPath)) {
    const configLines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
    let inOriginSection = false;
    for (const line of configLines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("[")) {
        inOriginSection = trimmed === '[remote "origin"]';
        continue;
      }
      if (inOriginSection && trimmed.startsWith("url =")) {
        remoteUrl = trimmed.slice("url =".length).trim() || remoteUrl;
        break;
      }
    }
  }

  return {
    remoteUrl,
    defaultBranch,
    repoSlug: extractGitHubSlugFromUrl(remoteUrl),
  };
}

const SUBPACKAGE_CANDIDATES = ["client", "frontend", "web", "server", "backend", "api", "app"] as const;

function isPlaceholderNpmTestScript(script: string | undefined): boolean {
  if (!script) {
    return true;
  }
  const lowered = script.toLowerCase();
  return lowered.includes("no test specified") && lowered.includes("exit 1");
}

function readPackageScripts(pkgPath: string): Record<string, string> | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
    };
    return pkg.scripts ?? {};
  } catch {
    return null;
  }
}

export function detectTestCommand(repoPath: string): {
  readonly hasPackageJson: boolean;
  readonly hasNodeModules: boolean;
  readonly detectedTestCommand: string;
} {
  const rootPkgPath = path.join(repoPath, "package.json");
  const hasRootPkg = fs.existsSync(rootPkgPath);
  const hasRootNodeModules = fs.existsSync(path.join(repoPath, "node_modules"));

  if (hasRootPkg) {
    const scripts = readPackageScripts(rootPkgPath) ?? {};
    if (scripts.test && !isPlaceholderNpmTestScript(scripts.test)) {
      return { hasPackageJson: true, hasNodeModules: hasRootNodeModules, detectedTestCommand: "npm test" };
    }
    if (scripts["test:unit"]) {
      return { hasPackageJson: true, hasNodeModules: hasRootNodeModules, detectedTestCommand: "npm run test:unit" };
    }
    if (scripts.build) {
      return { hasPackageJson: true, hasNodeModules: hasRootNodeModules, detectedTestCommand: "npm run build" };
    }
    if (scripts.lint) {
      return { hasPackageJson: true, hasNodeModules: hasRootNodeModules, detectedTestCommand: "npm run lint" };
    }
    return { hasPackageJson: true, hasNodeModules: hasRootNodeModules, detectedTestCommand: "npm test" };
  }

  // Monorepo / split client+server layout without root package.json
  const subPackages: Array<{
    readonly dir: string;
    readonly scripts: Record<string, string>;
    readonly hasModules: boolean;
  }> = [];

  for (const sub of SUBPACKAGE_CANDIDATES) {
    const subPkgPath = path.join(repoPath, sub, "package.json");
    if (!fs.existsSync(subPkgPath)) {
      continue;
    }
    const scripts = readPackageScripts(subPkgPath);
    if (scripts) {
      subPackages.push({
        dir: sub,
        scripts,
        hasModules: fs.existsSync(path.join(repoPath, sub, "node_modules")),
      });
    }
  }

  if (subPackages.length > 0) {
    const withRealTest = subPackages.find((p) => p.scripts.test && !isPlaceholderNpmTestScript(p.scripts.test));
    if (withRealTest) {
      return {
        hasPackageJson: true,
        hasNodeModules: withRealTest.hasModules,
        detectedTestCommand: `npm --prefix ${withRealTest.dir} test`,
      };
    }

    const withBuild = subPackages.find((p) => Boolean(p.scripts.build));
    if (withBuild) {
      return {
        hasPackageJson: true,
        hasNodeModules: withBuild.hasModules,
        detectedTestCommand: `npm --prefix ${withBuild.dir} run build`,
      };
    }

    const withLint = subPackages.find((p) => Boolean(p.scripts.lint));
    if (withLint) {
      return {
        hasPackageJson: true,
        hasNodeModules: withLint.hasModules,
        detectedTestCommand: `npm --prefix ${withLint.dir} run lint`,
      };
    }

    return {
      hasPackageJson: true,
      hasNodeModules: subPackages.some((p) => p.hasModules),
      detectedTestCommand: "auto-syntax",
    };
  }

  return {
    hasPackageJson: false,
    hasNodeModules: false,
    detectedTestCommand: "auto-syntax",
  };
}

function expandTilde(rawPath: string): string {
  if (rawPath === "~") {
    return os.homedir();
  }
  if (rawPath.startsWith("~/")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Resolves a local repo path, GitHub URL, or `owner/repo` slug into a ready local git checkout.
 * Clones remote URLs cleanly under `<stateDir>/repos/<owner>__<repo>` without ever invoking a shell.
 */
export async function resolveRepoTarget(options: {
  readonly rawTarget: string;
  readonly stateDir: string;
  readonly gitRunner?: GitCommandRunner;
}): Promise<ResolvedRepoTarget> {
  const git = options.gitRunner ?? defaultGitRunner;
  const warnings: string[] = [];
  const trimmed = options.rawTarget.trim();

  if (!trimmed) {
    throw new Error("Repository target cannot be empty. Provide a local path or GitHub repo URL.");
  }

  let repoPath: string;
  let sourceKind: "local" | "cloned" | "reused-clone";

  if (isRemoteRepoInput(trimmed)) {
    const normalizedUrl = normalizeRemoteRepoUrl(trimmed);
    const reposRoot = path.resolve(options.stateDir, "repos");
    fs.mkdirSync(reposRoot, { recursive: true });
    repoPath = path.join(reposRoot, buildSafeCloneDirName(normalizedUrl));

    if (fs.existsSync(path.join(repoPath, ".git"))) {
      sourceKind = "reused-clone";
      try {
        const statusOut = await git(["status", "--porcelain"], repoPath);
        if (statusOut.stdout.trim().length === 0) {
          await git(["fetch", "origin", "--prune"], repoPath);
          await git(["pull", "--ff-only"], repoPath);
        } else {
          warnings.push(`Cached clone at ${repoPath} has local edits; skipped git pull to preserve work.`);
        }
      } catch (err: unknown) {
        warnings.push(
          `Could not refresh cached clone (${err instanceof Error ? err.message.slice(0, 120) : "git fetch failed"}); using existing checkout.`,
        );
      }
    } else {
      sourceKind = "cloned";
      await git(["clone", "--", normalizedUrl, repoPath]);
    }
  } else {
    repoPath = path.resolve(expandTilde(trimmed));
    if (!fs.existsSync(repoPath)) {
      throw new Error(`Target repository path does not exist: ${repoPath}`);
    }
    if (!fs.statSync(repoPath).isDirectory()) {
      throw new Error(`Target repository path is not a directory: ${repoPath}`);
    }
    if (!fs.existsSync(path.join(repoPath, ".git"))) {
      warnings.push(
        `Directory '${repoPath}' is not a git repository (.git missing); /scout can scan docs/LCOV, but /fix requires a git repo for worktree isolation.`,
      );
    }
    sourceKind = "local";
  }

  const meta = inspectGitRepoMetadata(repoPath);
  const sonarProps = readSonarProperties(repoPath);
  const pkgInfo = detectTestCommand(repoPath);

  if (pkgInfo.hasPackageJson && !pkgInfo.hasNodeModules) {
    warnings.push(
      `Target repository has package.json but no node_modules at ${repoPath}. Install dependencies (e.g., npm ci) before running /fix so test verification passes.`,
    );
  }

  return {
    repoPath,
    sourceKind,
    requestedTarget: trimmed,
    remoteUrl: meta.remoteUrl,
    defaultBranch: meta.defaultBranch,
    repoSlug: meta.repoSlug,
    sonarProjectKeyFromProps: sonarProps.projectKey,
    sonarOrgFromProps: sonarProps.organization,
    hasPackageJson: pkgInfo.hasPackageJson,
    hasNodeModules: pkgInfo.hasNodeModules,
    detectedTestCommand: pkgInfo.detectedTestCommand,
    warnings,
  };
}
