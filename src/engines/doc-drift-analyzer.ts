import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { computeTaskDedupeKey } from "../state/repository.js";

export type DocDriftKind =
  | "STALE_NPM_SCRIPT"
  | "MISSING_ENV_VAR_DOC"
  | "STALE_ENV_VAR_DOC"
  | "STALE_CLI_FLAG"
  | "STALE_EXPORT_REFERENCE"
  | "BROKEN_MARKDOWN_LINK";

export interface DocDriftMismatch {
  readonly dedupeKey: string;
  readonly kind: DocDriftKind;
  readonly symbol: string;
  readonly docFile: string;
  readonly docLine: number | null;
  readonly docSnippet: string;
  readonly docContext: string;
  readonly codeFile: string | null;
  readonly codeLine: number | null;
  readonly codeSnippet: string;
  readonly message: string;
}

const IGNORED_ENV_VARS = new Set([
  "NODE_ENV",
  "PATH",
  "HOME",
  "CI",
  "DEBUG",
  "PORT",
  "PWD",
  "USER",
  "SHELL",
  "TERM",
  "TZ",
  "LANG",
  "HOSTNAME",
  "TMPDIR",
]);

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".lark", ".driftzero", "runs"]);

function collectFilesByPredicate(
  rootDir: string,
  predicate: (fileName: string) => boolean,
  acc: string[],
): void {
  if (!fs.existsSync(rootDir)) {
    return;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesByPredicate(fullPath, predicate, acc);
    } else if (predicate(entry.name)) {
      acc.push(fullPath);
    }
  }
}

function toRel(repoRoot: string, fullPath: string): string {
  return path.relative(repoRoot, fullPath).replaceAll("\\", "/");
}

function collectMarkdownFiles(repoRoot: string): string[] {
  const results: string[] = [];
  const rootReadme = path.join(repoRoot, "README.md");
  if (fs.existsSync(rootReadme)) {
    results.push(rootReadme);
  }
  const docsDir = path.join(repoRoot, "docs");
  if (fs.existsSync(docsDir)) {
    collectFilesByPredicate(docsDir, (name) => name.toLowerCase().endsWith(".md"), results);
  }
  return results;
}

function extractPackageMetadata(repoRoot: string): { name: string | null; scripts: Set<string> } {
  const pkgPath = path.join(repoRoot, "package.json");
  if (!fs.existsSync(pkgPath)) {
    return { name: null, scripts: new Set() };
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      name?: string;
      scripts?: Record<string, string>;
    };
    const name = typeof pkg.name === "string" && pkg.name.trim().length > 0 ? pkg.name.trim() : null;
    return { name, scripts: new Set(Object.keys(pkg.scripts ?? {})) };
  } catch {
    return { name: null, scripts: new Set() };
  }
}

function buildDocContext(lines: ReadonlyArray<string>, zeroBasedLine: number, radius = 15): string {
  const start = Math.max(0, zeroBasedLine - radius);
  const end = Math.min(lines.length - 1, zeroBasedLine + radius);
  const out: string[] = [];
  for (let idx = start; idx <= end; idx += 1) {
    out.push(`${idx + 1}: ${lines[idx] ?? ""}`);
  }
  return out.join("\n").slice(0, 1800);
}

function doesRelativeImportExistInRepo(repoRoot: string, docDir: string, specifier: string): boolean {
  const stripped = specifier.replace(/\.[cm]?js$/i, "");
  const candidates = [
    specifier,
    stripped,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.mts`,
    `${stripped}.js`,
    `${stripped}.mjs`,
    `${stripped}/index.ts`,
    `${stripped}/index.tsx`,
    `${stripped}/index.js`,
  ];

  const baseDirs = [docDir, repoRoot, path.join(repoRoot, "src")];
  for (const baseDir of baseDirs) {
    for (const candidate of candidates) {
      const resolved = path.resolve(baseDir, candidate);
      if (!resolved.startsWith(path.resolve(repoRoot))) {
        continue;
      }
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return true;
      }
    }
  }
  return false;
}

function isRepoOwnedImportSpecifier(
  specifier: string,
  packageName: string | null,
  repoRoot: string,
  docDir: string,
): boolean {
  const trimmed = specifier.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (packageName && (trimmed === packageName || trimmed.startsWith(`${packageName}/`))) {
    return true;
  }
  if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return doesRelativeImportExistInRepo(repoRoot, docDir, trimmed);
  }
  return false;
}

function extractEnvVarsFromSource(
  repoRoot: string,
  sourceFiles: ReadonlyArray<string>,
): Map<string, { file: string; line: number; snippet: string }> {
  const found = new Map<string, { file: string; line: number; snippet: string }>();
  const envPattern = /\b(?:process|import\.meta)\.env\.([A-Z][A-Z0-9_]{2,})|\bprocess\.env\[["']([A-Z][A-Z0-9_]{2,})["']\]/g;

  for (const filePath of sourceFiles) {
    const rel = toRel(repoRoot, filePath);
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? "";
      for (const match of lineText.matchAll(envPattern)) {
        const varName = match[1] ?? match[2];
        if (varName && !IGNORED_ENV_VARS.has(varName) && !found.has(varName)) {
          found.set(varName, { file: rel, line: i + 1, snippet: lineText.trim() });
        }
      }
    }
  }
  return found;
}

function extractCliFlagsFromSource(sourceFiles: ReadonlyArray<string>): Set<string> {
  const flags = new Set<string>();
  const optionPattern = /\.option\(\s*["']([^"']+)["']|\b(--[a-z][a-z0-9-]{2,})\b/g;

  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    for (const match of content.matchAll(optionPattern)) {
      const raw = match[1] ?? match[2] ?? "";
      for (const flagMatch of raw.matchAll(/--[a-z][a-z0-9-]{1,}/g)) {
        flags.add(flagMatch[0]);
      }
    }
  }
  return flags;
}

function extractExportedSymbols(
  repoRoot: string,
  sourceFiles: ReadonlyArray<string>,
): Map<string, { file: string; line: number }> {
  const symbols = new Map<string, { file: string; line: number }>();

  for (const filePath of sourceFiles) {
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(filePath)) {
      continue;
    }
    const content = fs.readFileSync(filePath, "utf8");
    const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.ES2023, true);
    const rel = toRel(repoRoot, filePath);

    const record = (name: string, node: ts.Node): void => {
      if (!symbols.has(name)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        symbols.set(name, { file: rel, line });
      }
    };

    for (const stmt of sf.statements) {
      if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          record(el.name.text, el);
        }
        continue;
      }

      const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
      const isExported = Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
      if (!isExported) {
        continue;
      }

      if (
        (ts.isFunctionDeclaration(stmt) ||
          ts.isClassDeclaration(stmt) ||
          ts.isInterfaceDeclaration(stmt) ||
          ts.isTypeAliasDeclaration(stmt) ||
          ts.isEnumDeclaration(stmt)) &&
        stmt.name
      ) {
        record(stmt.name.text, stmt);
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            record(decl.name.text, decl);
          }
        }
      }
    }
  }

  return symbols;
}

function checkScriptsInDoc(
  docRel: string,
  lines: ReadonlyArray<string>,
  validScripts: ReadonlySet<string>,
  mismatches: DocDriftMismatch[],
): void {
  const scriptRefPattern = /\b(?:npm run|yarn|pnpm(?: run)?)\s+([a-zA-Z0-9:_-]+)\b/g;
  const builtinYarnPnpm = new Set(["install", "add", "remove", "init", "test", "start", "dlx", "exec", "create"]);

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    for (const match of lineText.matchAll(scriptRefPattern)) {
      const scriptName = match[1];
      if (!scriptName || builtinYarnPnpm.has(scriptName) || validScripts.has(scriptName)) {
        continue;
      }
      mismatches.push({
        dedupeKey: computeTaskDedupeKey("docs", docRel, "STALE_NPM_SCRIPT", scriptName),
        kind: "STALE_NPM_SCRIPT",
        symbol: scriptName,
        docFile: docRel,
        docLine: i + 1,
        docSnippet: lineText.trim(),
        docContext: buildDocContext(lines, i),
        codeFile: "package.json",
        codeLine: null,
        codeSnippet: `Available scripts: ${[...validScripts].join(", ")}`,
        message: `Documentation references script '${scriptName}' which does not exist in package.json`,
      });
    }
  }
}

function checkCliFlagsInDoc(
  docRel: string,
  lines: ReadonlyArray<string>,
  validFlags: ReadonlySet<string>,
  mismatches: DocDriftMismatch[],
): void {
  if (validFlags.size === 0) {
    return;
  }
  const commonStandardFlags = new Set(["--help", "--version", "--save", "--save-dev", "--global", "--force", "--yes"]);
  let inShellFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const trimmed = lineText.trim();
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      inShellFence = !inShellFence && (lang === "bash" || lang === "sh" || lang === "shell" || lang === "");
      continue;
    }
    if (!inShellFence) {
      continue;
    }

    for (const flagMatch of lineText.matchAll(/(?:^|\s)(--[a-z][a-z0-9-]{2,})(?=\s|=|$)/g)) {
      const flag = flagMatch[1];
      if (!flag || commonStandardFlags.has(flag) || validFlags.has(flag)) {
        continue;
      }
      // Flag likely belongs to project CLI if line invokes npx/node/project binary rather than git/npm/docker
      if (/^\s*(?:git|npm|yarn|pnpm|docker|curl|chmod)\b/.test(lineText)) {
        continue;
      }
      mismatches.push({
        dedupeKey: computeTaskDedupeKey("docs", docRel, "STALE_CLI_FLAG", flag),
        kind: "STALE_CLI_FLAG",
        symbol: flag,
        docFile: docRel,
        docLine: i + 1,
        docSnippet: trimmed,
        docContext: buildDocContext(lines, i),
        codeFile: null,
        codeLine: null,
        codeSnippet: `Known CLI flags in source: ${[...validFlags].slice(0, 12).join(", ")}`,
        message: `Documentation CLI example uses flag '${flag}' which is not defined in source code`,
      });
    }
  }
}

function extractMarkdownLinkTargets(lineText: string): string[] {
  const targets: string[] = [];
  let idx = 0;
  while (idx < lineText.length) {
    const openBracket = lineText.indexOf("[", idx);
    if (openBracket < 0) {
      break;
    }
    const closeBracket = lineText.indexOf("](", openBracket + 1);
    if (closeBracket < 0) {
      break;
    }
    const closeParen = lineText.indexOf(")", closeBracket + 2);
    if (closeParen < 0) {
      break;
    }
    const rawTarget = lineText.slice(closeBracket + 2, closeParen).trim();
    const withoutAnchor = rawTarget.split("#")[0]?.trim() ?? "";
    if (withoutAnchor.length > 0 && !withoutAnchor.includes(" ")) {
      targets.push(withoutAnchor);
    }
    idx = closeParen + 1;
  }
  return targets;
}

export function verifyRelativeMarkdownLinks(
  repoRoot: string,
  docFiles: ReadonlyArray<string>,
): ReadonlyArray<DocDriftMismatch> {
  const broken: DocDriftMismatch[] = [];

  for (const fullDocPath of docFiles) {
    if (!fs.existsSync(fullDocPath)) {
      continue;
    }
    const docRel = toRel(repoRoot, fullDocPath);
    const docDir = path.dirname(fullDocPath);
    const lines = fs.readFileSync(fullDocPath, "utf8").split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i] ?? "";
      for (const target of extractMarkdownLinkTargets(lineText)) {
        if (/^(?:https?:|mailto:|file:|#)/i.test(target)) {
          continue;
        }
        const resolved = path.resolve(docDir, target);
        if (!fs.existsSync(resolved)) {
          broken.push({
            dedupeKey: computeTaskDedupeKey("docs", docRel, "BROKEN_MARKDOWN_LINK", target),
            kind: "BROKEN_MARKDOWN_LINK",
            symbol: target,
            docFile: docRel,
            docLine: i + 1,
            docSnippet: lineText.trim(),
            docContext: buildDocContext(lines, i),
            codeFile: null,
            codeLine: null,
            codeSnippet: `Missing path: ${target}`,
            message: `Broken relative Markdown link '${target}' in ${docRel}:${i + 1}`,
          });
        }
      }
    }
  }

  return broken;
}

export function analyzeDocDrift(repoRoot: string): ReadonlyArray<DocDriftMismatch> {
  const srcRoot = fs.existsSync(path.join(repoRoot, "src")) ? path.join(repoRoot, "src") : repoRoot;
  const sourceFiles: string[] = [];
  collectFilesByPredicate(srcRoot, (name) => /\.[cm]?[jt]sx?$/.test(name), sourceFiles);

  const docFiles = collectMarkdownFiles(repoRoot);
  if (docFiles.length === 0) {
    return [];
  }

  const { name: packageName, scripts: validScripts } = extractPackageMetadata(repoRoot);
  const codeEnvVars = extractEnvVarsFromSource(repoRoot, sourceFiles);
  const validCliFlags = extractCliFlagsFromSource(sourceFiles);
  const exportedSymbols = extractExportedSymbols(repoRoot, sourceFiles);

  const mismatches: DocDriftMismatch[] = [];
  const allDocsText = docFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const envExamplePath = path.join(repoRoot, ".env.example");
  const envExampleText = fs.existsSync(envExamplePath) ? fs.readFileSync(envExamplePath, "utf8") : "";
  const combinedDocSurface = `${allDocsText}\n${envExampleText}`;

  // 1. Missing env var docs (code uses env var not mentioned in docs or .env.example)
  const primaryDocRel = toRel(repoRoot, docFiles[0]!);
  for (const [envName, loc] of codeEnvVars.entries()) {
    if (!new RegExp(`\\b${envName}\\b`).test(combinedDocSurface)) {
      mismatches.push({
        dedupeKey: computeTaskDedupeKey("docs", primaryDocRel, "MISSING_ENV_VAR_DOC", envName),
        kind: "MISSING_ENV_VAR_DOC",
        symbol: envName,
        docFile: primaryDocRel,
        docLine: null,
        docSnippet: `Not mentioned in ${primaryDocRel} or .env.example`,
        docContext: `Environment variable '${envName}' is referenced at ${loc.file}:${loc.line} (${loc.snippet}) but absent from documentation.`,
        codeFile: loc.file,
        codeLine: loc.line,
        codeSnippet: loc.snippet,
        message: `Environment variable '${envName}' used at ${loc.file}:${loc.line} is undocumented`,
      });
    }
  }

  // 2. Per-doc checks: stale npm scripts, stale CLI flags, package-aware TS import references
  const importSymbolPattern = /import\s*\{([^}]{1,400})\}\s*from\s*["']([^"']{1,200})["']/g;

  for (const fullDocPath of docFiles) {
    const docRel = toRel(repoRoot, fullDocPath);
    const docDir = path.dirname(fullDocPath);
    const content = fs.readFileSync(fullDocPath, "utf8");
    const lines = content.split(/\r?\n/);

    if (validScripts.size > 0) {
      checkScriptsInDoc(docRel, lines, validScripts, mismatches);
    }

    checkCliFlagsInDoc(docRel, lines, validCliFlags, mismatches);

    if (exportedSymbols.size > 0) {
      for (let i = 0; i < lines.length; i += 1) {
        const lineText = lines[i] ?? "";
        for (const match of lineText.matchAll(importSymbolPattern)) {
          const specifier = match[2] ?? "";
          if (!isRepoOwnedImportSpecifier(specifier, packageName, repoRoot, docDir)) {
            continue;
          }

          const names = (match[1] ?? "")
            .split(",")
            .map((part) => part.trim().replace(/^type\s+/, "").split(" as ")[0]?.trim() ?? "")
            .filter((n) => n.length > 0);

          for (const symbol of names) {
            if (!exportedSymbols.has(symbol)) {
              mismatches.push({
                dedupeKey: computeTaskDedupeKey("docs", docRel, "STALE_EXPORT_REFERENCE", symbol),
                kind: "STALE_EXPORT_REFERENCE",
                symbol,
                docFile: docRel,
                docLine: i + 1,
                docSnippet: lineText.trim(),
                docContext: buildDocContext(lines, i),
                codeFile: null,
                codeLine: null,
                codeSnippet: `Import specifier '${specifier}' matched repository package/file. Exported symbols: ${[...exportedSymbols.keys()].slice(0, 12).join(", ")}`,
                message: `Documentation example imports '${symbol}' from '${specifier}' which is not exported by source code`,
              });
            }
          }
        }
      }
    }
  }

  // 3. Broken relative Markdown links
  mismatches.push(...verifyRelativeMarkdownLinks(repoRoot, docFiles));

  // Deduplicate by dedupeKey
  const unique = new Map<string, DocDriftMismatch>();
  for (const item of mismatches) {
    if (!unique.has(item.dedupeKey)) {
      unique.set(item.dedupeKey, item);
    }
  }
  return [...unique.values()];
}
