import fs from "node:fs";
import path from "node:path";
import { redactSecrets } from "../config/policy.js";
import type { LarkDatabase } from "./db.js";

export type ShiftEventType =
  | "SHIFT_STARTED"
  | "SCOUT_COMPLETED"
  | "ASSESS_COMPLETED"
  | "FALSE_POSITIVE_DROPPED"
  | "SCOUT_CRITIC_FALLBACK"
  | "HANDOFF"
  | "CRITIC_APPROVED"
  | "CRITIC_VETOED"
  | "MEMORY_PROMOTED"
  | "SONAR_PROVISIONED"
  | "SONAR_REFRESHED"
  | "PR_OPENED"
  | "ESCALATED_RED"
  | "TASK_SKIPPED"
  | "PROVIDER_FALLBACK"
  | "CRASH_RECOVERED"
  | "OMEGA_CHECKPOINT"
  | "BUDGET_CAP_REACHED"
  | "WHATSAPP_NOTIFIED"
  | "WHATSAPP_NOTIFY_FAILED"
  | "SLACK_NOTIFIED"
  | "SLACK_NOTIFY_FAILED"
  | "REPORT_DEPLOYED"
  | "REPORT_DEPLOY_FAILED"
  | "SHIFT_ENDED";

export interface ShiftEventRecord {
  readonly eventId: number;
  readonly shiftId: string;
  readonly taskId: string | null;
  readonly eventType: ShiftEventType;
  readonly agentName: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
}

export interface AppendShiftEventInput {
  readonly shiftId: string;
  readonly taskId?: string | null;
  readonly eventType: ShiftEventType;
  readonly agentName: string;
  readonly payload: Record<string, unknown>;
}

export interface JsonlRepairResult {
  readonly repaired: boolean;
  readonly validLines: number;
  readonly trimmedBytes: number;
}

function sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(payload);
  const redacted = redactSecrets(serialized);
  return JSON.parse(redacted) as Record<string, unknown>;
}

/**
 * Repairs a JSONL file if an abrupt SIGKILL truncated the final line mid-write.
 * Preserves every complete valid JSON line and trims only the corrupt trailing fragment.
 */
export function repairTruncatedJsonl(filePath: string): JsonlRepairResult {
  if (!fs.existsSync(filePath)) {
    return { repaired: false, validLines: 0, trimmedBytes: 0 };
  }

  const rawBuffer = fs.readFileSync(filePath);
  const rawText = rawBuffer.toString("utf8");
  if (rawText.length === 0) {
    return { repaired: false, validLines: 0, trimmedBytes: 0 };
  }

  const rawLines = rawText.split("\n");
  const validLines: string[] = [];

  for (const line of rawLines) {
    if (line.trim().length === 0) {
      continue;
    }
    try {
      JSON.parse(line);
      validLines.push(line);
    } catch {
      // Stop at the first corrupted/truncated line (expected at EOF after SIGKILL)
      break;
    }
  }

  const rebuilt = validLines.length > 0 ? `${validLines.join("\n")}\n` : "";
  const rebuiltBuffer = Buffer.from(rebuilt, "utf8");
  const trimmedBytes = Math.max(0, rawBuffer.byteLength - rebuiltBuffer.byteLength);

  if (rebuilt !== rawText) {
    const tmpPath = `${filePath}.repair.${process.pid}`;
    const fd = fs.openSync(tmpPath, "w");
    try {
      fs.writeSync(fd, rebuiltBuffer);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
    return { repaired: true, validLines: validLines.length, trimmedBytes };
  }

  return { repaired: false, validLines: validLines.length, trimmedBytes: 0 };
}

export class ShiftEventLogger {
  private readonly db: LarkDatabase;
  private readonly runsRootDir: string;
  private readonly now: () => string;

  constructor(
    db: LarkDatabase,
    runsRootDir: string,
    options: { now?: () => string } = {},
  ) {
    this.db = db;
    this.runsRootDir = runsRootDir;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  getLogFilePath(shiftId: string): string {
    return path.join(this.runsRootDir, shiftId, "shift-log.jsonl");
  }

  repairLog(shiftId: string): JsonlRepairResult {
    return repairTruncatedJsonl(this.getLogFilePath(shiftId));
  }

  append(input: AppendShiftEventInput): ShiftEventRecord {
    const safePayload = sanitizePayload(input.payload);
    const payloadJson = JSON.stringify(safePayload);
    const createdAt = this.now();

    const result = this.db
      .prepare(
        `INSERT INTO shift_events (shift_id, task_id, event_type, agent_name, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.shiftId,
        input.taskId ?? null,
        input.eventType,
        input.agentName,
        payloadJson,
        createdAt,
      );

    const record: ShiftEventRecord = {
      eventId: Number(result.lastInsertRowid),
      shiftId: input.shiftId,
      taskId: input.taskId ?? null,
      eventType: input.eventType,
      agentName: input.agentName,
      payload: safePayload,
      createdAt,
    };

    const logFilePath = this.getLogFilePath(input.shiftId);
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
    fs.appendFileSync(logFilePath, `${JSON.stringify(record)}\n`, "utf8");

    return record;
  }

  listEvents(shiftId: string): ReadonlyArray<ShiftEventRecord> {
    const rows = this.db
      .prepare(
        `SELECT event_id, shift_id, task_id, event_type, agent_name, payload_json, created_at
         FROM shift_events
         WHERE shift_id = ?
         ORDER BY event_id ASC`,
      )
      .all(shiftId) as Array<{
      event_id: number;
      shift_id: string;
      task_id: string | null;
      event_type: ShiftEventType;
      agent_name: string;
      payload_json: string;
      created_at: string;
    }>;

    return rows.map((row) => ({
      eventId: row.event_id,
      shiftId: row.shift_id,
      taskId: row.task_id,
      eventType: row.event_type,
      agentName: row.agent_name,
      payload: JSON.parse(row.payload_json) as Record<string, unknown>,
      createdAt: row.created_at,
    }));
  }
}
