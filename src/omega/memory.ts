import fs from "node:fs";
import path from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";
import type { DriftPillar } from "../config/policy.js";

export type LessonKind = "repo_convention" | "failure_lesson";

export interface PromotedLessonInput {
  readonly repoKey: string;
  readonly shiftId: string;
  readonly taskId: string;
  readonly pillar: DriftPillar;
  readonly kind: LessonKind;
  readonly content: string;
  readonly verified: boolean;
}

export interface RecalledLesson {
  readonly id: string;
  readonly kind: LessonKind;
  readonly content: string;
  readonly pillar: string;
}

/**
 * Trust-gated institutional memory built on @future-agi/omega-memory FileMemoryStore.
 * Only records explicitly marked verified (promoted after the 4-stage Verification Gate
 * OR deterministic failure diagnostics from Verifier) are recalled into headless Tirion prompts.
 */
export class DriftZeroMemoryService {
  private readonly store: FileMemoryStore;
  private readonly filePath: string;

  constructor(stateDir: string) {
    this.filePath = path.resolve(stateDir, "omega-memory.json");
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.store = new FileMemoryStore(this.filePath);
  }

  getStorePath(): string {
    return this.filePath;
  }

  async recordLesson(input: PromotedLessonInput): Promise<string | null> {
    if (!input.verified) {
      // Fail-closed: never admit unverified claims into institutional memory
      return null;
    }

    const saved = await this.store.put({
      scope: "workspace",
      workspaceId: input.repoKey,
      content: input.content.trim(),
      tags: ["verified", input.kind, `pillar:${input.pillar}`, `shift:${input.shiftId}`],
      importance: input.kind === "repo_convention" ? 0.85 : 0.75,
      metadata: {
        verified: true,
        kind: input.kind,
        pillar: input.pillar,
        taskId: input.taskId,
        shiftId: input.shiftId,
      },
    });

    return saved.id;
  }

  async recallVerifiedLessons(options: {
    readonly repoKey: string;
    readonly query: string;
    readonly pillar?: DriftPillar;
    readonly limit?: number;
  }): Promise<ReadonlyArray<RecalledLesson>> {
    const limit = options.limit ?? 5;
    const hits = await this.store.search({
      text: options.query,
      scopes: ["workspace"],
      workspaceId: options.repoKey,
      tags: options.pillar ? ["verified", `pillar:${options.pillar}`] : ["verified"],
      limit,
    });

    return hits
      .filter((hit) => hit.record.metadata?.verified === true)
      .slice(0, limit)
      .map((hit) => ({
        id: hit.record.id,
        kind: (hit.record.metadata?.kind as LessonKind | undefined) ?? "repo_convention",
        content: hit.record.content,
        pillar: String(hit.record.metadata?.pillar ?? "quality"),
      }));
  }
}
