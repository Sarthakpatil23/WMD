import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeDocDrift } from "../../src/engines/doc-drift-analyzer.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Deterministic Code-to-Docs Drift Analyzer", () => {
  it("flags stale npm scripts, undocumented env vars, stale CLI flags, stale TS exports, and broken relative links", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-docdrift-"));
    tempDirs.push(root);

    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "fixture", scripts: { build: "tsc", test: "vitest run" } }, null, 2),
    );
    fs.writeFileSync(
      path.join(root, "src/index.ts"),
      [
        "export function createClient(opts: { url: string }) { return opts.url; }",
        "export const timeout = process.env.SERVICE_TIMEOUT_MS ?? '5000';",
        'const cli = { option(flag: string) { return flag; } };',
        'cli.option("--dry-run");',
      ].join("\n"),
    );

    fs.writeFileSync(
      path.join(root, "README.md"),
      [
        "# Fixture App",
        "",
        "Run lint with `npm run lint:legacy`.",
        "",
        "```bash",
        "npx fixture --dry",
        "```",
        "",
        "```ts",
        'import { oldCreateClient } from "./src/index.js";',
        "```",
        "",
        "See [Architecture Guide](./docs/missing.md) for details.",
      ].join("\n"),
    );

    const mismatches = analyzeDocDrift(root);
    const kinds = new Set(mismatches.map((m) => m.kind));

    expect(kinds.has("STALE_NPM_SCRIPT")).toBe(true);
    expect(kinds.has("MISSING_ENV_VAR_DOC")).toBe(true);
    expect(kinds.has("STALE_CLI_FLAG")).toBe(true);
    expect(kinds.has("STALE_EXPORT_REFERENCE")).toBe(true);
    expect(kinds.has("BROKEN_MARKDOWN_LINK")).toBe(true);
  });

  it("returns zero mismatches when README accurately matches code ground truth", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-docclean-"));
    tempDirs.push(root);

    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "clean", scripts: { test: "vitest run" } }, null, 2),
    );
    fs.writeFileSync(
      path.join(root, "src/index.ts"),
      [
        "export function createClient() { return true; }",
        "export const apiKey = process.env.APP_API_KEY;",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "README.md"),
      [
        "# Clean App",
        "Set `APP_API_KEY` before running `npm run test`.",
        "```ts",
        'import { createClient } from "./src/index.js";',
        "```",
        "See [Package](./package.json).",
      ].join("\n"),
    );

    expect(analyzeDocDrift(root)).toHaveLength(0);
  });

  it("ignores tutorial pseudo-file relative imports like ./IsLongerThan while catching stale package-name imports", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-tutorial-"));
    tempDirs.push(root);

    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "class-validator", scripts: { test: "jest" } }, null, 2),
    );
    fs.writeFileSync(
      path.join(root, "src/index.ts"),
      [
        "export interface ValidationOptions { message?: string; }",
        "export function registerDecorator() { return true; }",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "README.md"),
      [
        "# Custom validation decorators",
        "```ts",
        "import { IsLongerThan } from './IsLongerThan';",
        "import { ValidationOptions, registerDecorator } from 'class-validator';",
        "export class User { name!: string; }",
        "```",
      ].join("\n"),
    );

    const mismatches = analyzeDocDrift(root);
    expect(mismatches).toHaveLength(0);

    // Now add an actually stale symbol imported from the package itself
    fs.appendFileSync(
      path.join(root, "README.md"),
      "\n```ts\nimport { RemovedValidator } from 'class-validator';\n```\n",
    );
    const updated = analyzeDocDrift(root);
    expect(updated).toHaveLength(1);
    expect(updated[0]?.kind).toBe("STALE_EXPORT_REFERENCE");
    expect(updated[0]?.symbol).toBe("RemovedValidator");
    expect(updated[0]?.docContext).toContain("RemovedValidator");
  });
});
