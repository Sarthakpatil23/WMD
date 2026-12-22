import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { afterEach, describe, expect, it } from "vitest";
import { collectInferwayApiKeys, loadEnv } from "../../src/config/env.js";
import {
  classifyOmegaProviderError,
  createOmegaModelBundle,
  createRotatingKeyPoolProvider,
  SharedPoolHealthTracker,
  type PoolFailoverEvent,
} from "../../src/omega/models.js";
import {
  extractTirionProgressCheckpoint,
  parseRetryAfterSeconds,
  parseTirionExecution,
} from "../../src/tirion/parser.js";
import {
  buildTirionRoutesFromEnv,
  HeadlessTirionRunner,
  ProviderCircuitBreaker,
} from "../../src/tirion/runner.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "driftzero-multikey-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function makeFakeProvider(
  id: string,
  handler: (req: ModelRequest) => Promise<ModelResponse>,
): ModelProvider {
  return {
    id,
    supports: ["text"],
    generate: handler,
  };
}

function makeTextResponse(text: string): ModelResponse {
  return {
    message: { role: "assistant", content: text },
    finishReason: "stop",
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  };
}

describe("Multi-key env loader & Omega rotating key pool", () => {
  it("collects and deduplicates Inferway keys from INFERWAY_API_KEY, numbered keys, and INFERWAY_API_KEYS", () => {
    const keys = collectInferwayApiKeys({
      INFERWAY_API_KEY: "inferway_live_key_1_aaaaaaaaaaaaaaaaaaaaaa",
      INFERWAY_API_KEY_3: "inferway_live_key_3_cccccccccccccccccccccc",
      INFERWAY_API_KEY_2: "inferway_live_key_2_bbbbbbbbbbbbbbbbbbbbbb",
      INFERWAY_API_KEYS:
        "inferway_live_key_2_bbbbbbbbbbbbbbbbbbbbbb, inferway_live_key_4_dddddddddddddddddddddd",
    });

    expect(keys).toEqual([
      "inferway_live_key_1_aaaaaaaaaaaaaaaaaaaaaa",
      "inferway_live_key_2_bbbbbbbbbbbbbbbbbbbbbb",
      "inferway_live_key_3_cccccccccccccccccccccc",
      "inferway_live_key_4_dddddddddddddddddddddd",
    ]);

    const env = loadEnv({
      source: {
        INFERWAY_API_KEY: "inferway_live_key_1_aaaaaaaaaaaaaaaaaaaaaa",
        INFERWAY_API_KEY_2: "inferway_live_key_2_bbbbbbbbbbbbbbbbbbbbbb",
        INFERWAY_API_KEY_3: "inferway_live_key_3_cccccccccccccccccccccc",
      },
      requireProviderKey: true,
    });
    expect(env.inferwayApiKeys).toHaveLength(3);
    expect(env.inferwayApiKey).toBe("inferway_live_key_1_aaaaaaaaaaaaaaaaaaaaaa");

    const bundle = createOmegaModelBundle(env);
    // 3 keys * 2 Inferway models (qwen4 + qwen3.8)
    expect(bundle.configuredRoutes).toHaveLength(6);
    expect(bundle.configuredRoutes.map((r) => r.keySlot)).toEqual([
      "inferway#1",
      "inferway#1",
      "inferway#2",
      "inferway#2",
      "inferway#3",
      "inferway#3",
    ]);
  });

  it("round-robins across healthy Omega keys, fails over on 429/402 preserving full message context, and cools down exhausted key groups", async () => {
    let now = Date.UTC(2026, 11, 21, 18, 0, 0);
    const health = new SharedPoolHealthTracker({ nowMs: () => now });
    const calls: Array<{ slot: string; messageCount: number }> = [];
    const failovers: PoolFailoverEvent[] = [];

    let k1Should429 = false;
    let k2Should402 = false;

    const pool = createRotatingKeyPoolProvider({
      id: "omega-primary",
      health,
      nowMs: () => now,
      onFailover: (ev) => failovers.push(ev),
      slots: [
        {
          id: "k1-qwen4",
          keyGroupId: "inferway#1",
          tier: 0,
          provider: makeFakeProvider("k1-qwen4", async (req) => {
            calls.push({ slot: "k1-qwen4", messageCount: req.messages.length });
            if (k1Should429) {
              throw Object.assign(new Error("HTTP 429 Too Many Requests"), { status: 429 });
            }
            return makeTextResponse("from-k1");
          }),
        },
        {
          id: "k2-qwen4",
          keyGroupId: "inferway#2",
          tier: 0,
          provider: makeFakeProvider("k2-qwen4", async (req) => {
            calls.push({ slot: "k2-qwen4", messageCount: req.messages.length });
            if (k2Should402) {
              throw Object.assign(new Error("HTTP 402 payment_required: daily allowance exhausted"), { status: 402 });
            }
            return makeTextResponse("from-k2");
          }),
        },
        {
          id: "k3-qwen4",
          keyGroupId: "inferway#3",
          tier: 0,
          provider: makeFakeProvider("k3-qwen4", async (req) => {
            calls.push({ slot: "k3-qwen4", messageCount: req.messages.length });
            return makeTextResponse("from-k3");
          }),
        },
        {
          id: "k2-qwen38",
          keyGroupId: "inferway#2",
          tier: 1,
          provider: makeFakeProvider("k2-qwen38", async (req) => {
            calls.push({ slot: "k2-qwen38", messageCount: req.messages.length });
            return makeTextResponse("from-k2-secondary");
          }),
        },
      ],
    });

    const multiTurnRequest: ModelRequest = {
      messages: [
        { role: "user", content: "Inspect src/foo.ts" },
        { role: "assistant", content: "I found a null dereference on line 42." },
        { role: "user", content: "Generate the JSON verdict." },
      ],
    };

    // Call 1 -> k1, Call 2 -> k2, Call 3 -> k3 (proactive round-robin load balancing)
    expect((await pool.generate(multiTurnRequest)).message.content).toBe("from-k1");
    expect((await pool.generate(multiTurnRequest)).message.content).toBe("from-k2");
    expect((await pool.generate(multiTurnRequest)).message.content).toBe("from-k3");

    // Now k1 hits 429 and k2 hits 402 daily quota: should seamlessly continue full 3-message request on k3!
    k1Should429 = true;
    k2Should402 = true;
    const failoverRes = await pool.generate(multiTurnRequest);
    expect(failoverRes.message.content).toBe("from-k3");
    expect(failovers.map((f) => `${f.fromKeyGroup}->${f.toKeyGroup}:${f.reason}`)).toEqual([
      "inferway#1->inferway#2:RATE_LIMITED",
      "inferway#2->inferway#3:DAILY_QUOTA",
    ]);
    // Every failover hop received all 3 multi-turn messages intact
    expect(calls.every((c) => c.messageCount === 3)).toBe(true);

    // Next call immediately goes straight to k3 (skipping both cooled-down k1 and 402-exhausted k2!)
    const beforeCalls = calls.length;
    const nextRes = await pool.generate(multiTurnRequest);
    expect(nextRes.message.content).toBe("from-k3");
    expect(calls.slice(beforeCalls).map((c) => c.slot)).toEqual(["k3-qwen4"]);

    // Non-retriable 400 error should NOT trigger failover
    expect(classifyOmegaProviderError(Object.assign(new Error("Bad Request"), { status: 400 })).shouldFailover).toBe(
      false,
    );

    // After 2 minutes, k1's 429 cooldown expires while k2's 402 stays open until UTC midnight
    now += 120_000;
    k1Should429 = false;
    const afterCooldownCalls = calls.length;
    await pool.generate(multiTurnRequest);
    expect(["k1-qwen4", "k3-qwen4"]).toContain(calls[afterCooldownCalls]!.slot);
    expect(calls.slice(afterCooldownCalls).some((c) => c.slot.startsWith("k2"))).toBe(false);
  });
});

describe("HeadlessTirionRunner multi-key rotation & seamless context continuation", () => {
  it("parses Tirion v0.5 JSONL stream_header session_id, nested cost usage, and progress checkpoints cleanly", () => {
    const jsonl = [
      JSON.stringify({
        type: "stream_header",
        data: { session_id: "sess_stream_42", model: "qwen/qwen4-35b-a3b-uncensored" },
      }),
      JSON.stringify({
        type: "tool_call_started",
        data: { call_id: "c1", name: "read_slice", arguments: { path: "src/math.ts", start_line: 1, end_line: 80 } },
      }),
      JSON.stringify({
        type: "tool_call_completed",
        data: { call_id: "c1", tool_name: "read_slice", status: "Success" },
      }),
      JSON.stringify({
        type: "text_delta",
        data: "Identified off-by-one bug in src/math.ts; applying patch now.",
      }),
      JSON.stringify({
        type: "completed",
        data: { cost: { input_tokens: 18_500, output_tokens: 920, estimated_usd_micros: 1150 } },
      }),
    ].join("\n");

    const parsed = parseTirionExecution({
      exitCode: 1,
      stdout: jsonl,
      stderr: "HTTP 429 rate_limit exceeded (retry-after: 45)",
    });

    expect(parsed.sessionId).toBe("sess_stream_42");
    expect(parsed.inputTokens).toBe(18_500);
    expect(parsed.outputTokens).toBe(920);
    expect(parsed.estimatedCostUsd).toBeCloseTo(0.00115, 6);
    expect(parsed.classification).toBe("PROVIDER_RATE_LIMITED");
    expect(parsed.retryAfterSec).toBe(45);

    const checkpoint = extractTirionProgressCheckpoint(jsonl);
    expect(checkpoint.sessionId).toBe("sess_stream_42");
    expect(checkpoint.filesInspectedOrEdited).toContain("src/math.ts");
    expect(checkpoint.toolActions[0]).toContain("read_slice(src/math.ts:1-80) -> Success");
    expect(checkpoint.partialOutputTail).toContain("off-by-one bug");
  });

  it("rotates across 3 Inferway keys, skips exhausted key's secondary model, and natively resumes Tirion session with partial worktree edits intact", async () => {
    const repoDir = createTempDir("driftzero-wt-");
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@driftzero.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "DriftZero Test"], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, "app.ts"), "export const val = 1;\n", "utf8");
    execFileSync("git", ["add", "app.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });

    const env = loadEnv({
      source: {
        INFERWAY_API_KEY: "inferway_live_1111111111111111_aaaaaaaaaaaaaaaaaaaaaa",
        INFERWAY_API_KEY_2: "inferway_live_2222222222222222_bbbbbbbbbbbbbbbbbbbbbb",
        INFERWAY_API_KEY_3: "inferway_live_3333333333333333_cccccccccccccccccccccc",
        GEMINI_API_KEY: "AQ.fakegooglekey123456789012345678901234567890",
      },
    });

    const routes = buildTirionRoutesFromEnv(env, { useInferwayPoolProfile: true });
    // 3 keys * 2 models + 1 google fallback = 7 routes
    expect(routes).toHaveLength(7);
    expect(routes.slice(0, 3).map((r) => r.keySlot)).toEqual(["inferway#1", "inferway#2", "inferway#3"]);
    expect(routes[0]!.envOverrides?.INFERWAY_ACTIVE_API_KEY).toBe(env.inferwayApiKeys[0]);

    const seenCalls: Array<{
      args: ReadonlyArray<string>;
      activeKey: string | undefined;
      promptContent: string;
    }> = [];
    const fallbackEvents: Array<{
      fromSlot: string;
      toSlot: string;
      mode: string;
      resumedSessionId: string | null;
    }> = [];

    const breaker = new ProviderCircuitBreaker({ nowMs: () => Date.UTC(2026, 11, 21, 18, 0, 0) });

    const runner = new HeadlessTirionRunner({
      routes,
      circuitBreaker: breaker,
      executor: async (input) => {
        const promptArg = input.args[input.args.indexOf("--prompt") + 1] ?? "";
        const promptPath = promptArg.startsWith("@") ? promptArg.slice(1) : "";
        const promptContent = promptPath && fs.existsSync(promptPath) ? fs.readFileSync(promptPath, "utf8") : "";
        seenCalls.push({
          args: input.args,
          activeKey: input.envOverrides?.INFERWAY_ACTIVE_API_KEY,
          promptContent,
        });

        const resultFile = input.args[input.args.indexOf("--result-file") + 1];

        if (seenCalls.length === 1) {
          // Hop 1 (inferway#1) writes partial progress to disk, emits session_id, then hits 429 rate limit!
          fs.writeFileSync(path.join(repoDir, "app.ts"), "export const val = 2; // partial edit\n", "utf8");
          const stream = [
            JSON.stringify({ type: "stream_header", data: { session_id: "sess_carry_001" } }),
            JSON.stringify({
              type: "tool_call_started",
              data: { call_id: "t1", name: "edit_file", arguments: { path: "app.ts" } },
            }),
            JSON.stringify({
              type: "tool_call_completed",
              data: { call_id: "t1", tool_name: "edit_file", status: "Success" },
            }),
            JSON.stringify({
              type: "completed",
              data: { cost: { input_tokens: 12_000, output_tokens: 400, estimated_usd_micros: 700 } },
            }),
          ].join("\n");
          return {
            exitCode: 1,
            stdout: stream,
            stderr: `HTTP 429 rate limit on key ${env.inferwayApiKeys[0]}`,
            durationMs: 1_200,
          };
        }

        // Hop 2 (inferway#2) resumes sess_carry_001 seamlessly and completes!
        if (resultFile) {
          fs.writeFileSync(
            resultFile,
            JSON.stringify({
              session_id: "sess_carry_001",
              usage: { input_tokens: 5_000, output_tokens: 250 },
              cost_usd: 0.0003,
            }),
          );
        }
        return {
          exitCode: 0,
          stdout: '{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}\n',
          stderr: "",
          durationMs: 900,
        };
      },
    });

    const outcome = await runner.runTaskAttempt({
      taskId: "dz-q-multikey",
      attemptNumber: 1,
      worktreePath: repoDir,
      attemptArtifactsDir: path.join(repoDir, ".artifacts", "attempt-1"),
      promptText: "# Full Original Surgical Prompt\nFix app.ts cleanly.",
      timeoutSec: 120,
      onProviderFallback: (ev) => {
        fallbackEvents.push({
          fromSlot: ev.fromRoute.keySlot ?? ev.fromRoute.providerProfile,
          toSlot: ev.toRoute.keySlot ?? ev.toRoute.providerProfile,
          mode: ev.contextCarryoverMode,
          resumedSessionId: ev.resumedSessionId,
        });
      },
    });

    expect(outcome.parsed.exitCode).toBe(0);
    expect(outcome.hopsCount).toBe(2);
    expect(outcome.contextResumed).toBe(true);
    expect(outcome.routeUsed.keySlot).toBe("inferway#2");
    expect(outcome.routeUsed.baseModel).toBe("qwen/qwen4-35b-a3b-uncensored");
    // Cumulative tokens across both hops!
    expect(outcome.parsed.inputTokens).toBe(17_000);
    expect(outcome.parsed.outputTokens).toBe(650);
    expect(outcome.durationMs).toBe(2_100);

    // Hop 2 passed key 2 via envOverrides and used native `--resume sess_carry_001 --no-resume-picker`!
    expect(seenCalls).toHaveLength(2);
    expect(seenCalls[0]!.activeKey).toBe(env.inferwayApiKeys[0]);
    expect(seenCalls[1]!.activeKey).toBe(env.inferwayApiKeys[1]);
    expect(seenCalls[1]!.args).toContain("--resume");
    expect(seenCalls[1]!.args).toContain("sess_carry_001");
    expect(seenCalls[1]!.args).toContain("--no-resume-picker");
    // Continuation prompt is compact, references live partial edit on disk, and leaks zero raw API keys
    expect(seenCalls[1]!.promptContent).toContain("Do NOT restart from the beginning");
    expect(seenCalls[1]!.promptContent).toContain("app.ts");
    expect(seenCalls[1]!.promptContent).not.toContain("inferway_live_");

    expect(fallbackEvents).toEqual([
      {
        fromSlot: "inferway#1",
        toSlot: "inferway#2",
        mode: "native_session_resume",
        resumedSessionId: "sess_carry_001",
      },
    ]);

    // Both qwen4 and qwen3.8 on inferway#1 are cooled down, while inferway#2 & #3 remain healthy!
    expect(breaker.isOpen(routes[0]!)).toBe(true);
    expect(breaker.isOpen(routes[3]!)).toBe(true); // inferway#1 on qwen3.8
    expect(breaker.isOpen(routes[1]!)).toBe(false); // inferway#2 on qwen4
    expect(breaker.isOpen(routes[2]!)).toBe(false); // inferway#3 on qwen4

    // Next task attempt proactively rotates to inferway#2 / #3 (skipping cooled-down inferway#1!)
    const nextCandidates = runner.selectCandidateRoutes();
    expect(nextCandidates[0]!.keySlot).toBe("inferway#2");
    expect(nextCandidates.some((r) => r.keySlot === "inferway#1")).toBe(false);
  });

  it("automatically falls back to rich standalone checkpoint prompt if native --resume is rejected by Tirion", async () => {
    const dir = createTempDir("driftzero-resumefallback-");
    const env = loadEnv({
      source: {
        INFERWAY_API_KEY: "inferway_live_1111111111111111_aaaaaaaaaaaaaaaaaaaaaa",
        INFERWAY_API_KEY_2: "inferway_live_2222222222222222_bbbbbbbbbbbbbbbbbbbbbb",
      },
    });
    const routes = buildTirionRoutesFromEnv(env, { useInferwayPoolProfile: true });
    let invocation = 0;
    let finalPrompt = "";

    const runner = new HeadlessTirionRunner({
      routes,
      executor: async (input) => {
        invocation += 1;
        const promptArg = input.args[input.args.indexOf("--prompt") + 1] ?? "";
        const promptPath = promptArg.startsWith("@") ? promptArg.slice(1) : "";
        const promptText = promptPath && fs.existsSync(promptPath) ? fs.readFileSync(promptPath, "utf8") : "";

        if (invocation === 1) {
          return {
            exitCode: 1,
            stdout: [
              JSON.stringify({ type: "stream_header", data: { session_id: "sess_bad_resume" } }),
              JSON.stringify({
                type: "tool_call_started",
                data: { call_id: "c9", name: "read_slice", arguments: { path: "src/core.ts", start_line: 10, end_line: 40 } },
              }),
              JSON.stringify({
                type: "tool_call_completed",
                data: { call_id: "c9", tool_name: "read_slice", status: "Success" },
              }),
            ].join("\n"),
            stderr: "HTTP 402 insufficient_quota",
            durationMs: 300,
          };
        }

        if (invocation === 2) {
          // Simulate Tirion rejecting `--resume` on hop 2
          expect(input.args).toContain("--resume");
          return {
            exitCode: 2,
            stdout: "",
            stderr: "error: incompatible session format on resume",
            durationMs: 100,
          };
        }

        // Invocation 3: same route retried cleanly WITHOUT --resume, WITH full standalone checkpoint prompt!
        expect(input.args).not.toContain("--resume");
        finalPrompt = promptText;
        return { exitCode: 0, stdout: '{"type":"run_outcome","data":{"outcome":{"status":"completed"}}}\n', stderr: "", durationMs: 500 };
      },
    });

    const outcome = await runner.runTaskAttempt({
      taskId: "dz-q-fallback",
      attemptNumber: 1,
      worktreePath: dir,
      attemptArtifactsDir: path.join(dir, "att-1"),
      promptText: "# Original Prompt\nFix src/core.ts.",
      timeoutSec: 60,
    });

    expect(invocation).toBe(3);
    expect(outcome.parsed.exitCode).toBe(0);
    expect(outcome.routeUsed.keySlot).toBe("inferway#2");
    expect(finalPrompt).toContain("# Original Prompt");
    expect(finalPrompt).toContain("Seamless Failover Context Carryover");
    expect(finalPrompt).toContain("read_slice(src/core.ts:10-40) -> Success");
  });

  it("parses multi-hour Retry-After durations (e.g. 8h 33m 05s) and cools down the exhausted key slot across a 6-key pool", () => {
    expect(
      parseRetryAfterSeconds(
        "Rate limit exceeded.; the provider asked to retry after 8h 33m 05s, longer than the 1m 00s Tirion waits",
      ),
    ).toBe(8 * 3600 + 33 * 60 + 5);
    expect(parseRetryAfterSeconds("retry-after: 45")).toBe(45);
    expect(parseRetryAfterSeconds("retry after 12m 30s")).toBe(750);

    const env = loadEnv({
      source: {
        INFERWAY_API_KEY: "inferway_live_1111111111111111_aaaaaaaaaaaaaaaaaaaaaa",
        INFERWAY_API_KEY_2: "inferway_live_2222222222222222_bbbbbbbbbbbbbbbbbbbbbb",
        INFERWAY_API_KEY_3: "inferway_live_3333333333333333_cccccccccccccccccccccc",
        INFERWAY_API_KEY_4: "inferway_live_4444444444444444_dddddddddddddddddddddd",
        INFERWAY_API_KEY_5: "inferway_live_5555555555555555_eeeeeeeeeeeeeeeeeeeeee",
        INFERWAY_API_KEY_6: "inferway_live_6666666666666666_ffffffffffffffffffffff",
        GEMINI_API_KEY: "AQ.fakegooglekey123456789012345678901234567890",
      },
    });
    expect(env.inferwayApiKeys).toHaveLength(6);
    const routes = buildTirionRoutesFromEnv(env, { useInferwayPoolProfile: true });
    // 6 keys * 2 models + 1 google = 13 routes
    expect(routes).toHaveLength(13);

    let now = Date.UTC(2026, 11, 22, 12, 0, 0);
    const breaker = new ProviderCircuitBreaker({ nowMs: () => now });
    const parsed = parseTirionExecution({
      exitCode: 1,
      stdout: "",
      stderr: "Rate limit exceeded.; the provider asked to retry after 8h 33m 05s",
    });
    expect(parsed.classification).toBe("PROVIDER_RATE_LIMITED");
    expect(parsed.retryAfterSec).toBe(30_785);

    breaker.recordFailure(routes[0]!, parsed.isDailyQuotaExhausted, {
      classification: parsed.classification,
      retryAfterSec: parsed.retryAfterSec,
    });

    // Should stay cooled down even after 1 hour (not retried after 90s!), across both qwen4 and qwen3.8 on key #1
    now += 3_600_000;
    expect(breaker.isOpen(routes[0]!)).toBe(true);
    expect(breaker.isOpen(routes[6]!)).toBe(true);
    expect(breaker.isOpen(routes[1]!)).toBe(false);
    expect(breaker.isOpen(routes[5]!)).toBe(false);
  });
});
