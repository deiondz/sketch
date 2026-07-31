import type { Kysely } from "kysely";
import type { DB } from "../../db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_DAYS = 7;

export type BriefWindowSource = "previous_output_watermark" | "previous_output_generated_at" | "fallback_24h";

export interface BriefWindow {
  start: string;
  end: string;
  source: BriefWindowSource;
  /** True when there was no usable anchor, or the anchor had to be clamped to the 7-day cap. */
  partial: boolean;
}

export interface PreviousBriefAnchor {
  generatedAt: string;
  /** Raw `agent_outputs.raw_payload_json` of the previous completed daily_brief output. */
  rawPayloadJson: string | null;
}

/**
 * Resolves the selection window from an already-loaded previous-output anchor.
 * Pure and DB-free so the fallback chain (watermark -> generated_at -> 24h,
 * clamped to 7 days) is unit-testable without a database.
 *
 * windowStart preference order:
 *   1. `generationStartedAt` from the previous output's raw payload (the run's
 *      own watermark — set before generation started, so it never double-counts
 *      the previous run's own duration).
 *   2. the previous output's `generated_at` (pre-watermark outputs).
 *   3. windowEnd - 24h, when there is no previous completed output.
 * The result is always clamped to at most 7 days before windowEnd, so a long
 * gap (paused schedule, brief disabled for weeks) does not pull in a month of
 * evidence in one run.
 */
export function resolveBriefWindow(anchor: PreviousBriefAnchor | null, now: Date): BriefWindow {
  const end = now.toISOString();
  const fallbackStart = new Date(now.getTime() - DAY_MS).toISOString();
  const minStart = new Date(now.getTime() - MAX_WINDOW_DAYS * DAY_MS).toISOString();

  if (!anchor) {
    return { start: fallbackStart, end, source: "fallback_24h", partial: true };
  }

  const watermark = readGenerationStartedAt(anchor.rawPayloadJson);
  const candidate = watermark ?? anchor.generatedAt;
  const source: BriefWindowSource = watermark !== null ? "previous_output_watermark" : "previous_output_generated_at";

  if (candidate >= end) {
    return { start: fallbackStart, end, source: "fallback_24h", partial: true };
  }
  if (candidate < minStart) {
    return { start: minStart, end, source, partial: true };
  }
  return { start: candidate, end, source, partial: false };
}

function readGenerationStartedAt(rawPayloadJson: string | null): string | null {
  if (!rawPayloadJson) return null;
  try {
    const parsed = JSON.parse(rawPayloadJson) as Record<string, unknown>;
    const value = parsed.generationStartedAt;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Loads the latest completed `daily_brief` output for this user and route at
 * or before `now`, then resolves the window from it. Mirrors the anchor
 * lookup in `agents/run/outputs.ts#getPreviousOutputForContext` (latest
 * completed output is the right anchor, independent of calendar date),
 * including its `source_key` scoping — without it, a user with more than one
 * daily-brief route could anchor this run's window on a different route's
 * output.
 */
export async function computeBriefWindow(input: {
  db: Kysely<DB>;
  userId: string;
  sourceKey: string;
  now: Date;
}): Promise<BriefWindow> {
  const end = input.now.toISOString();
  const row = await input.db
    .selectFrom("agent_outputs")
    .select(["generated_at", "raw_payload_json"])
    .where("agent_key", "=", "daily_brief")
    .where("user_id", "=", input.userId)
    .where("source_key", "=", input.sourceKey)
    .where("status", "=", "completed")
    .where("generated_at", "is not", null)
    .where("generated_at", "<=", end)
    .orderBy("generated_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();

  const anchor = row?.generated_at ? { generatedAt: row.generated_at, rawPayloadJson: row.raw_payload_json } : null;
  return resolveBriefWindow(anchor, input.now);
}
