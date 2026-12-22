import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyTirionExit, parseTirionExecution } from "../../src/tirion/parser.js";
import { buildTirionPrompt } from "../../src/tirion/prompt-builder.js";
import {
  buildTirionCliArgs,
  DEFAULT_TIRION_ROUTES,
  HeadlessTirionRunner,
  ProviderCircuitBreaker,
} from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "driftzero-tirion-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Tirion Parser & Prompt Builder", () => {
  it("classifies all documented Tirion exit codes and HTTP provider failures accurately", () => {
    expect(classifyTirionExit(0, "").classification).toBe("SUCCESS");
    expect(classifyTirionExit(130, "").classification).toBe("INTERRUPTED");
    expect(classifyTirionExit(2, "unknown flag").classification).toBe("CONFIG_OR_USAGE_ERROR");
    expect(classifyTirionExit(2, "unknown flag").shouldFallbackProvider).toBe(false);
    expect(classifyTirionExit(3, "missing profile").shouldFallbackProvider).toBe(true);
    expect(classifyTirionExit(75, "connection lost").classification).toBe("PROVIDER_UNAVAILABLE");
    expect(classifyTirionExit(75, "").shouldFallbackProvider).toBe(true);
    expect(classifyTirionExit(143, "timeout").classification).toBe("TIMEOUT");
    expect(classifyTirionExit(143, "timeout").shouldFallbackProvider).toBe(true);

    const quota = classifyTirionExit(1, "HTTP 402 payment_required: free daily allowance exhausted");
    expect(quota.classification).toBe("PROVIDER_QUOTA_EXHAUSTED");
    expect(quota.isDailyQuotaExhausted).toBe(true);
    expect(quota.shouldFallbackProvider).toBe(true);

    const rate = classifyTirionExit(1, "429 RESOURCE_EXHAUSTED");
    expect(rate.classification).toBe("PROVIDER_RATE_LIMITED");
    expect(rate.shouldFallbackProvider).toBe(true);
  });

  it("extracts session ID, tokens, cost, and last message from result-file and JSONL", () => {
    const dir = createTempDir();
    const resultPath = path.join(dir, "tirion-result.json");
    const lastMsgPath = path.join(dir, "last.md");

    fs.writeFileSync(
      resultPath,
      JSON.stringify({
        session_id: "sess_abc123",
        usage: { input_tokens: 14_200, output_tokens: 850 },
        cost_usd: 0.0012,
      }),
    );
    fs.writeFileSync(lastMsgPath, "Fixed SonarQube rule S3776 and verified vitest passes.");

    const parsed = parseTirionExecution({
      exitCode: 0,
      stdout: '{"event":"done"}\n',
      stderr: "",
      resultFilePath: resultPath,
      lastMessageFilePath: lastMsgPath,
    });

    expect(parsed.classification).toBe("SUCCESS");
    expect(parsed.sessionId).toBe("sess_abc123");
    expect(parsed.inputTokens).toBe(14_200);
    expect(parsed.outputTokens).toBe(850);
    expect(parsed.estimatedCostUsd).toBe(0.0012);
    expect(parsed.lastMessage).toContain("Fixed SonarQube rule S3776");

    // Verify Tirion v0.5 nested usage.turn + estimated_usd_micros format
    const v05Path = path.join(dir, "tirion-v05-result.json");
    fs.writeFileSync(
      v05Path,
      JSON.stringify({
        session_id: "sess_v05",
        usage: {
          turn: {
            input_tokens: 247_110,
            output_tokens: 16_218,
            estimated_usd_micros: 16_513,
          },
        },
      }),
    );
    const parsedV05 = parseTirionExecution({
      exitCode: 0,
      stdout: "",
      stderr: "",
      resultFilePath: v05Path,
    });
    expect(parsedV05.sessionId).toBe("sess_v05");
    expect(parsedV05.inputTokens).toBe(247_110);
    expect(parsedV05.outputTokens).toBe(16_218);
    expect(parsedV05.estimatedCostUsd).toBeCloseTo(0.016513, 6);
  });

  it("builds a constrained 5-section prompt including memory lessons and Attempt 2 failure diagnostics", () => {
    const prompt = buildTirionPrompt({
      taskId: "dz-c-0005",
      pillar: "coverage",
      riskTier: "TIER_1_GREEN",
      title: "Add unit tests for parser.ts",
      targetFiles: ["src/parser.ts"],
      allowedPaths: ["src/parser.ts", "tests/**"],
      maxDiffLines: 150,
      evidence: { uncoveredLines: [12, 13, 14] },
      testCommand: "npm test",
      verifiedMemoryLessons: ["Use Vitest ESM .js import extensions"],
      attemptNumber: 2,
      priorFailureDiagnostics: ["Line 18 had tautological expect(true).toBe(true)"],
    });

    expect(prompt).toContain("# Lark Headless Task: dz-c-0005");
    expect(prompt).toContain("ALLOWED FILES / GLOBS");
    expect(prompt).toContain("Do NOT add `NOSONAR`");
    expect(prompt).toContain("Use Vitest ESM .js import extensions");
    expect(prompt).toContain("Attempt 2 — Mandatory Fixes");
    expect(prompt).toContain("tautological expect(true).toBe(true)");
  });

  it("builds Btrfs-safe headless CLI args with --session-storage-dir and --result-file", () => {
    const args = buildTirionCliArgs({
      worktreePath: "/tmp/wt/dz-1",
      route: DEFAULT_TIRION_ROUTES[0]!,
      timeoutSec: 480,
      promptFilePath: "/tmp/att/prompt.md",
      resultFilePath: "/tmp/att/result.json",
      lastMessageFilePath: "/tmp/att/last.md",
      sessionStorageDir: "/tmp/att/tirion-session",
    });

    expect(args).toContain("--build-provider-profile");
    expect(args).toContain("inferway");
    expect(args).toContain("--session-storage-dir");
    expect(args).toContain("/tmp/att/tirion-session");
    expect(args).toContain("@/tmp/att/prompt.md");
  });
});

describe("HeadlessTirionRunner fallback & circuit breaker", () => {
  it("falls back from Inferway Qwen4 -> Qwen3.8 -> Google Gemini 3 Flash on 402/429 and opens circuit", async () => {
    const dir = createTempDir();
    const fallbacks: string[] = [];
    let callCount = 0;

    const breaker = new ProviderCircuitBreaker({ nowMs: () => Date.UTC(2026, 11, 21, 18, 0, 0) });

    const runner = new HeadlessTirionRunner({
      circuitBreaker: breaker,
      executor: async (input) => {
        callCount += 1;
        const resultIdx = input.args.indexOf("--result-file");
        const resultFile = resultIdx >= 0 ? input.args[resultIdx + 1] : undefined;

        if (callCount === 1) {
          return {
            exitCode: 1,
            stdout: "",
            stderr: "HTTP 402 payment_required: free daily allowance reached",
            durationMs: 400,
          };
        }
        if (callCount === 2) {
          return {
            exitCode: 75,
            stdout: "",
            stderr: "connection lost",
            durationMs: 500,
          };
        }
        if (resultFile) {
          fs.writeFileSync(
            resultFile,
            JSON.stringify({ session_id: "sess_gemini", usage: { input_tokens: 5000, output_tokens: 400 } }),
          );
        }
        return { exitCode: 0, stdout: '{"event":"completed"}\n', stderr: "", durationMs: 1800 };
      },
    });

    const outcome = await runner.runTaskAttempt({
      taskId: "dz-q-0001",
      attemptNumber: 1,
      worktreePath: dir,
      attemptArtifactsDir: path.join(dir, "attempt-1"),
      promptText: "Fix issue",
      timeoutSec: 120,
      onProviderFallback: (ev) => {
        fallbacks.push(`${ev.fromRoute.baseModel}->${ev.toRoute.baseModel}:${ev.reason}`);
      },
    });

    expect(outcome.parsed.exitCode).toBe(0);
    expect(outcome.isFallback).toBe(true);
    expect(outcome.routeUsed.providerProfile).toBe("google");
    expect(outcome.routeUsed.baseModel).toBe("gemini-3-flash-preview");
    expect(fallbacks).toHaveLength(2);
    // Daily 402 immediately opens circuit on Inferway Qwen4 until UTC midnight
    expect(breaker.isOpen(DEFAULT_TIRION_ROUTES[0]!)).toBe(true);
    expect(breaker.isOpen(DEFAULT_TIRION_ROUTES[2]!)).toBe(false);
  });
});
