/**
 * To-dos section: an assignee-scoped task pool, bucketed by urgency, with
 * static claims that expire.
 *
 * Pool: tasks assigned to the reader's person entity or an unambiguous name
 * alias, or created by the reader via a brief/summary — never creator-scoped
 * `llm` tasks, which would pull in every task anyone ever mentioned near the
 * reader's name.
 *
 * Buckets, in order: moved in this window, overdue <= 14 days, high priority
 * active in the last 14 days, then backlog with recent activity. Every
 * individual item needs a signal from the last 14 days — in-window movement,
 * recent evidence, or a due date that came due within 14 days. Older overdue,
 * older high-priority, and untouched backlog each collapse into one digest
 * note; a reader whose open work is all stale gets an honestly short (or
 * empty) section rather than padded filler.
 *
 * Task recency is the latest task-evidence source date, not `updated_at`:
 * `updated_at` is the graph's extraction time, and bulk re-extraction stamps
 * every structural task with the same instant, so it is not a freshness
 * signal. The same reasoning rules out `updated_at` / `status_changed_at` as
 * the "moved in this window" signal — a re-extraction sweep would mark every
 * structural task "moved" on the same day. Movement is instead read from
 * `task_activity_events` (real state-transition log) plus in-window task
 * evidence.
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { normalizeName } from "../../connectors/name-normalize";
import type { DB } from "../../db/schema";
import { parseOnceSchedule } from "../../scheduler/parse-once";
import { loadFileMeta } from "./evidence";
import type { BriefItem, EvidenceRef } from "./types";
import { filterDirectlyAccessibleFileIds } from "./visibility";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLAIM_FRESHNESS_DAYS = 14;

/** Priority spellings that count as high priority, matching the replaced task-attention resolver. */
const HIGH_PRIORITY_VALUES = ["high", "urgent", "critical", "p0", "p1"];

export type TodoBucket = "moved" | "overdue_recent" | "high_priority" | "backlog";

const BUCKET_ORDER: TodoBucket[] = ["moved", "overdue_recent", "high_priority", "backlog"];

const BUCKET_SUMMARY: Record<TodoBucket, string> = {
  moved: "Moved in this window.",
  overdue_recent: "Recently overdue - still actionable.",
  high_priority: "High priority, active in the last two weeks.",
  backlog: "Open assigned work with recent activity.",
};

export interface TodoTaskRow {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  dueAt: string | null;
  provenance: string;
  parentEntityId: string | null;
  parentName: string | null;
  assigneeEntityId: string | null;
  updatedAt: string;
  latestEvidenceAt: string | null;
  moved: boolean;
}

export interface BucketedTodo {
  row: TodoTaskRow;
  bucket: TodoBucket;
}

export interface BucketingResult {
  selected: BucketedTodo[];
  /** Counts of items that had a claim but no signal in the last 14 days, per stale class. */
  staleCounts: { overdue: number; highPriority: number; backlog: number };
}

/**
 * Days overdue at windowEnd, or null when not yet due. A date-only deadline
 * ("2026-07-31", Linear-style) stays actionable through its whole due day IN
 * THE READER'S TIMEZONE - end-of-day UTC would flip a July 31 deadline to
 * overdue while July 31 is still running for a reader east of UTC, and mark
 * it a day early for one west. Timestamped deadlines compare as-is.
 */
export function overdueDaysAt(dueAt: string | null, windowEndMs: number, timezone: string): number | null {
  if (!dueAt) return null;
  const dateOnly = !dueAt.includes("T");
  const dueMs = dateOnly ? parseOnceSchedule(`${dueAt}T23:59:59.999`, timezone).getTime() : Date.parse(dueAt);
  if (Number.isNaN(dueMs) || dueMs > windowEndMs) return null;
  return Math.floor((windowEndMs - dueMs) / DAY_MS);
}

type StaleClass = "overdue" | "highPriority" | "backlog";
type Classification = { bucket: TodoBucket } | { staleClass: StaleClass };

const BUCKET_RANK: Record<TodoBucket, number> = { moved: 0, overdue_recent: 1, high_priority: 2, backlog: 3 };
const STALE_RANK: Record<StaleClass, number> = { overdue: 4, highPriority: 5, backlog: 6 };

function rankOf(classification: Classification): number {
  return "bucket" in classification ? BUCKET_RANK[classification.bucket] : STALE_RANK[classification.staleClass];
}

/**
 * Pure bucketing + claims-expiry + normalized-title dedupe. No DB access, so
 * the ranking rules are unit-testable directly against synthetic rows.
 */
export function bucketTodoTasks(input: {
  rows: TodoTaskRow[];
  cap: number;
  windowEnd: string;
  timezone: string;
}): BucketingResult {
  const windowEndMs = Date.parse(input.windowEnd);
  const squeeze = (title: string) =>
    normalizeName(title)
      .replace(/\bthe\b/g, "")
      .replace(/\s+/g, " ")
      .trim();

  /**
   * A post-window `updated_at` (the task was edited after the run instant)
   * is NOT a freshness signal: updated_at is destructive, so the in-window
   * value is unrecoverable, and treating the edit as fresh would let a stale
   * task jump into the backlog bucket on a same-anchor retry. It falls to
   * the stale classes instead - claims must be earned inside the window.
   * latestEvidenceAt is already bounded to windowEnd at load time.
   */
  const signalAtMs = (row: TodoTaskRow) => {
    if (row.latestEvidenceAt !== null) return Date.parse(row.latestEvidenceAt);
    const updatedMs = Date.parse(row.updatedAt);
    return updatedMs > windowEndMs ? Number.NEGATIVE_INFINITY : updatedMs;
  };
  const signalAgeDays = (row: TodoTaskRow) => Math.floor((windowEndMs - signalAtMs(row)) / DAY_MS);

  const classify = (row: TodoTaskRow): Classification => {
    const overdueDays = overdueDaysAt(row.dueAt, windowEndMs, input.timezone);
    const highPri = HIGH_PRIORITY_VALUES.includes((row.priority ?? "").trim().toLowerCase());
    if (row.moved) return { bucket: "moved" };
    if (overdueDays !== null && overdueDays <= CLAIM_FRESHNESS_DAYS) return { bucket: "overdue_recent" };
    if (highPri && signalAgeDays(row) <= CLAIM_FRESHNESS_DAYS) return { bucket: "high_priority" };
    if (overdueDays !== null) return { staleClass: "overdue" };
    if (highPri) return { staleClass: "highPriority" };
    if (signalAgeDays(row) <= CLAIM_FRESHNESS_DAYS) return { bucket: "backlog" };
    return { staleClass: "backlog" };
  };

  /**
   * Every row is classified before dedupe, and same-normalized-title rows
   * keep only the best-ranked classification (moved > overdue_recent >
   * high_priority > backlog > any stale class, tie-broken by the more
   * recent signal then id). Deduping on a due-date sort instead - as this
   * used to - could silently discard a fresh, moved twin in favor of a
   * stale twin that happened to carry a later due date.
   */
  const bestByTitle = new Map<string, { row: TodoTaskRow; classification: Classification; rank: number }>();
  for (const row of input.rows) {
    const classification = classify(row);
    const rank = rankOf(classification);
    const key = squeeze(row.title);
    const existing = bestByTitle.get(key);
    if (!existing || rank < existing.rank) {
      bestByTitle.set(key, { row, classification, rank });
      continue;
    }
    if (rank === existing.rank) {
      const signalDeltaMs = signalAtMs(row) - signalAtMs(existing.row);
      if (signalDeltaMs > 0 || (signalDeltaMs === 0 && row.id.localeCompare(existing.row.id) < 0)) {
        bestByTitle.set(key, { row, classification, rank });
      }
    }
  }

  const winners = [...bestByTitle.values()].sort((a, b) => {
    const dueA = a.row.dueAt ? Date.parse(a.row.dueAt) : Number.NEGATIVE_INFINITY;
    const dueB = b.row.dueAt ? Date.parse(b.row.dueAt) : Number.NEGATIVE_INFINITY;
    if (dueA !== dueB) return dueB - dueA;
    const signalA = signalAtMs(a.row);
    const signalB = signalAtMs(b.row);
    if (signalA !== signalB) return signalB - signalA;
    return a.row.id.localeCompare(b.row.id);
  });

  const bucketed = new Map<TodoBucket, TodoTaskRow[]>(BUCKET_ORDER.map((bucket) => [bucket, []]));
  let staleOverdue = 0;
  let staleHighPriority = 0;
  let staleBacklog = 0;
  for (const { row, classification } of winners) {
    if ("bucket" in classification) {
      bucketed.get(classification.bucket)?.push(row);
    } else if (classification.staleClass === "overdue") {
      staleOverdue += 1;
    } else if (classification.staleClass === "highPriority") {
      staleHighPriority += 1;
    } else {
      staleBacklog += 1;
    }
  }

  const selected: BucketedTodo[] = [];
  for (const bucket of BUCKET_ORDER) {
    for (const row of bucketed.get(bucket) ?? []) {
      if (selected.length >= input.cap) break;
      selected.push({ row, bucket });
    }
  }

  return {
    selected,
    staleCounts: { overdue: staleOverdue, highPriority: staleHighPriority, backlog: staleBacklog },
  };
}

/** Renders the per-bucket digest notes for stale claims that were collapsed rather than shown. */
export function buildStaleDigestNotes(staleCounts: BucketingResult["staleCounts"]): string[] {
  const notes: string[] = [];
  if (staleCounts.overdue > 0) {
    notes.push(`${staleCounts.overdue} commitment(s) more than 14 days overdue - confirm or drop them`);
  }
  if (staleCounts.highPriority > 0) {
    notes.push(
      `${staleCounts.highPriority} high-priority item(s) with no activity for 2+ weeks - confirm they still matter or drop them`,
    );
  }
  if (staleCounts.backlog > 0) {
    notes.push(`${staleCounts.backlog} open item(s) untouched for 2+ weeks - worth a pruning pass when you have time`);
  }
  return notes;
}

interface TodoTaskDbRow {
  id: string;
  title: string;
  status: string;
  priority: string | null;
  due_at: string | null;
  provenance: string;
  parent_entity_id: string | null;
  parent_name: string | null;
  assignee_entity_id: string | null;
  updated_at: string;
  moved_by_activity_event: number;
}

export interface TodoEvidenceEntry {
  fileId: string;
  activityAt: string | null;
}

const QUERY_CHUNK = 500;

/**
 * Loads task_evidence for every candidate task (chunked - a large Jira or
 * Linear import can put thousands of tasks in the pool, past SQLite's bound
 * variable limit), then filters the files through the reader's visibility -
 * this is the only source of truth for both "moved" (evidence-based
 * movement) and "latest evidence" recency, so neither can leak activity on a
 * file the reader cannot see. Entries after `windowEnd` (a connector write
 * that landed between the run instant and this query) are dropped entirely:
 * counting them would make recency depend on when the query executed rather
 * than on the window, breaking same-anchor determinism.
 */
async function loadVisibleTaskEvidence(
  db: Kysely<DB>,
  taskIds: string[],
  contentUserEmails: string[] | undefined,
  windowEnd: string,
): Promise<Map<string, TodoEvidenceEntry[]>> {
  const byTask = new Map<string, TodoEvidenceEntry[]>();
  const uniqueTaskIds = [...new Set(taskIds)];
  if (uniqueTaskIds.length === 0) return byTask;
  const rows: Array<{ task_id: string; file_id: string; activity_at: string | null }> = [];
  for (let i = 0; i < uniqueTaskIds.length; i += QUERY_CHUNK) {
    const chunk = uniqueTaskIds.slice(i, i + QUERY_CHUNK);
    rows.push(
      ...(await db
        .selectFrom("task_evidence as te")
        .innerJoin("indexed_files as f", "f.id", "te.ref_id")
        .select([
          "te.task_id",
          "f.id as file_id",
          sql<string | null>`coalesce(f.source_updated_at, f.source_created_at)`.as("activity_at"),
        ])
        .where("te.kind", "=", "file")
        .where("te.task_id", "in", chunk)
        .execute()),
    );
  }
  if (rows.length === 0) return byTask;
  const uniqueFileIds = [...new Set(rows.map((row) => row.file_id))];
  const visibleFileIds = new Set<string>();
  for (let i = 0; i < uniqueFileIds.length; i += QUERY_CHUNK) {
    const chunk = uniqueFileIds.slice(i, i + QUERY_CHUNK);
    for (const fileId of await filterDirectlyAccessibleFileIds(db, chunk, contentUserEmails)) {
      visibleFileIds.add(fileId);
    }
  }
  for (const row of rows) {
    if (!visibleFileIds.has(row.file_id)) continue;
    if (row.activity_at !== null && row.activity_at > windowEnd) continue;
    const list = byTask.get(row.task_id) ?? [];
    list.push({ fileId: row.file_id, activityAt: row.activity_at });
    byTask.set(row.task_id, list);
  }
  /**
   * Recency order enforced in TypeScript because NULL ordering under DESC
   * differs by dialect (Postgres sorts NULLs first, SQLite last): an undated
   * evidence file must never displace dated evidence as a task's "latest".
   */
  for (const list of byTask.values()) {
    list.sort((a, b) => (b.activityAt ?? "").localeCompare(a.activityAt ?? "") || a.fileId.localeCompare(b.fileId));
  }
  return byTask;
}

/**
 * No assigneeEntityIds/nameAliases short-circuit: the brief/summary +
 * created_by_user_id clause below stands on its own regardless of whether
 * either array is empty (an empty array just contributes no eb.or clause),
 * so a reader with no resolved person entity or name alias - a new user, or
 * a failed person-entity lookup - must still see their own brief-created
 * todos rather than an empty pool.
 */
async function loadTodoTaskRows(input: {
  db: Kysely<DB>;
  userId: string;
  assigneeEntityIds: string[];
  nameAliases: string[];
  windowStart: string;
  windowEnd: string;
  contentUserEmails: string[] | undefined;
}): Promise<{ rows: TodoTaskRow[]; evidenceByTask: Map<string, TodoEvidenceEntry[]> }> {
  const { db } = input;
  const rows = (await db
    .selectFrom("tasks as t")
    .leftJoin("entities as pe", "pe.id", "t.parent_entity_id")
    .select([
      "t.id",
      "t.title",
      "t.status",
      "t.priority",
      "t.due_at",
      "t.provenance",
      "t.parent_entity_id",
      "pe.name as parent_name",
      "t.assignee_entity_id",
      "t.updated_at",
      sql<number>`case when exists(
        select 1 from task_activity_events tae
        where tae.task_id = t.id
          and tae.occurred_at > ${input.windowStart}
          and tae.occurred_at <= ${input.windowEnd}
      ) then 1 else 0 end`.as("moved_by_activity_event"),
    ])
    .where("t.valid_to", "is", null)
    .where("t.status", "in", ["open", "in_progress"])
    .where("t.created_at", "<=", input.windowEnd)
    .where((eb) =>
      eb.or([
        ...(input.assigneeEntityIds.length > 0 ? [eb("t.assignee_entity_id", "in", input.assigneeEntityIds)] : []),
        ...(input.nameAliases.length > 0
          ? [eb(sql`lower(coalesce(t.assignee_name, ''))`, "in", input.nameAliases)]
          : []),
        eb.and([eb("t.provenance", "in", ["brief", "summary"]), eb("t.created_by_user_id", "=", input.userId)]),
      ]),
    )
    .orderBy("t.updated_at", "desc")
    .orderBy("t.id", "asc")
    .execute()) as TodoTaskDbRow[];

  const evidenceByTask = await loadVisibleTaskEvidence(
    db,
    rows.map((row) => row.id),
    input.contentUserEmails,
    input.windowEnd,
  );

  /**
   * Structural tasks (source of truth: the connector, not the reader or
   * Sketch itself) carry no inherent visibility check the way brief/summary
   * tasks do via creator/assignee scoping - a structural task can be minted
   * from a file the reader cannot open. Requires at least one visible
   * evidence file; one with no evidence, or only invisible evidence, is
   * excluded from the pool entirely (mirrors the visibility gate the deleted
   * loadOpenDurableTasksForBrief applied).
   */
  const taskRows: TodoTaskRow[] = rows
    .filter((row) => row.provenance !== "structural" || (evidenceByTask.get(row.id)?.length ?? 0) > 0)
    .map((row) => {
      const evidence = evidenceByTask.get(row.id) ?? [];
      const movedByEvidence = evidence.some(
        (entry) =>
          entry.activityAt !== null && entry.activityAt > input.windowStart && entry.activityAt <= input.windowEnd,
      );
      return {
        id: row.id,
        title: row.title,
        status: row.status,
        priority: row.priority,
        dueAt: row.due_at,
        provenance: row.provenance,
        parentEntityId: row.parent_entity_id,
        parentName: row.parent_name,
        assigneeEntityId: row.assignee_entity_id,
        updatedAt: row.updated_at,
        latestEvidenceAt: evidence[0]?.activityAt ?? null,
        moved: row.moved_by_activity_event === 1 || movedByEvidence,
      };
    });

  return { rows: taskRows, evidenceByTask };
}

export interface ComposedTodos {
  items: BriefItem[];
  notes: string[];
}

export async function composeTodos(input: {
  db: Kysely<DB>;
  cap: number;
  userId: string;
  assigneeEntityIds: string[];
  nameAliases: string[];
  windowStart: string;
  windowEnd: string;
  timezone: string;
  contentUserEmails: string[] | undefined;
}): Promise<ComposedTodos> {
  const { rows, evidenceByTask } = await loadTodoTaskRows(input);
  const { selected, staleCounts } = bucketTodoTasks({
    rows,
    cap: input.cap,
    windowEnd: input.windowEnd,
    timezone: input.timezone,
  });

  /**
   * evidenceByTask already carries every visible evidence file for the whole
   * pool, ordered by recency - reuse it for display instead of re-querying,
   * just cap it to the top 3 per selected task.
   */
  const fileMeta = await loadFileMeta(
    input.db,
    selected.flatMap(({ row }) => (evidenceByTask.get(row.id) ?? []).slice(0, 3).map((entry) => entry.fileId)),
  );

  const overdueDaysById = new Map<string, number>();
  const windowEndMs = Date.parse(input.windowEnd);
  for (const { row } of selected) {
    const overdueDays = overdueDaysAt(row.dueAt, windowEndMs, input.timezone);
    if (overdueDays !== null) overdueDaysById.set(row.id, overdueDays);
  }

  const items: BriefItem[] = selected.map(({ row, bucket }, index) => {
    const evidence: EvidenceRef[] = (evidenceByTask.get(row.id) ?? []).slice(0, 3).flatMap((entry) => {
      const meta = fileMeta.get(entry.fileId);
      if (!meta) return [];
      return [
        {
          fileId: entry.fileId,
          fileName: meta.fileName,
          source: meta.source,
          date: (entry.activityAt ?? "").slice(0, 10),
          providerUrl: meta.providerUrl,
        },
      ];
    });
    const overdueDays = overdueDaysById.get(row.id);
    const parts = [BUCKET_SUMMARY[bucket]];
    if (row.dueAt) {
      parts.push(
        overdueDays !== undefined
          ? `Due ${row.dueAt.slice(0, 10)} (${overdueDays}d overdue).`
          : `Due ${row.dueAt.slice(0, 10)}.`,
      );
    }
    if (row.parentName) parts.push(`Parent: ${row.parentName}.`);
    parts.push(
      evidence.length > 0
        ? `Evidence: ${evidence.map((file) => `"${file.fileName}" (${file.date})`).join(", ")}.`
        : "No visible file evidence.",
    );
    return {
      sectionKey: "todos",
      identityKind: "task",
      identityId: row.id,
      title: row.title,
      label: row.status === "in_progress" ? "in_progress" : "todo",
      reason: bucket,
      reasons: [bucket],
      summary: parts.join(" "),
      actionLabel: "Plan with Sketch",
      actionPrompt: `Help me plan the next step for "${row.title}".`,
      evidence,
      carryAgeDays: 0,
      sortOrder: index,
      knowledgeRefs: {
        entityIds: [row.parentEntityId, row.assigneeEntityId].filter((id): id is string => id !== null),
        fileIds: evidence.map((file) => file.fileId),
      },
      lane: "attention",
      diagnostics: {
        bucket,
        provenance: row.provenance,
        status: row.status,
        priority: row.priority,
        dueAt: row.dueAt,
        overdueDays: overdueDays ?? null,
        updatedAt: row.updatedAt,
        latestEvidenceAt: row.latestEvidenceAt,
      },
    };
  });

  return { items, notes: buildStaleDigestNotes(staleCounts) };
}
