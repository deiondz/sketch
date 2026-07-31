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
import { loadFileMeta } from "./evidence";
import type { BriefItem, EvidenceRef } from "./types";
import { filterDirectlyAccessibleFileIds } from "./visibility";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLAIM_FRESHNESS_DAYS = 14;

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
 * Pure bucketing + claims-expiry + normalized-title dedupe. No DB access, so
 * the ranking rules are unit-testable directly against synthetic rows.
 */
export function bucketTodoTasks(input: { rows: TodoTaskRow[]; cap: number; windowEnd: string }): BucketingResult {
  const windowEndMs = Date.parse(input.windowEnd);
  const squeeze = (title: string) =>
    normalizeName(title)
      .replace(/\bthe\b/g, "")
      .replace(/\s+/g, " ")
      .trim();

  const signalAtMs = (row: TodoTaskRow) => Date.parse(row.latestEvidenceAt ?? row.updatedAt);
  const signalAgeDays = (row: TodoTaskRow) => Math.floor((windowEndMs - signalAtMs(row)) / DAY_MS);

  const seenTitles = new Set<string>();
  const bucketed = new Map<TodoBucket, TodoTaskRow[]>(BUCKET_ORDER.map((bucket) => [bucket, []]));
  let staleOverdue = 0;
  let staleHighPriority = 0;
  let staleBacklog = 0;

  const sorted = [...input.rows].sort((a, b) => {
    const dueA = a.dueAt ? Date.parse(a.dueAt) : Number.NEGATIVE_INFINITY;
    const dueB = b.dueAt ? Date.parse(b.dueAt) : Number.NEGATIVE_INFINITY;
    if (dueA !== dueB) return dueB - dueA;
    const signalA = signalAtMs(a);
    const signalB = signalAtMs(b);
    if (signalA !== signalB) return signalB - signalA;
    return a.id.localeCompare(b.id);
  });

  for (const row of sorted) {
    const key = squeeze(row.title);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    const overdueDays =
      row.dueAt && Date.parse(row.dueAt) <= windowEndMs
        ? Math.floor((windowEndMs - Date.parse(row.dueAt)) / DAY_MS)
        : null;
    const highPri = ["high", "urgent"].includes((row.priority ?? "").toLowerCase());
    if (row.moved) bucketed.get("moved")?.push(row);
    else if (overdueDays !== null && overdueDays <= CLAIM_FRESHNESS_DAYS) bucketed.get("overdue_recent")?.push(row);
    else if (highPri && signalAgeDays(row) <= CLAIM_FRESHNESS_DAYS) bucketed.get("high_priority")?.push(row);
    else if (overdueDays !== null) staleOverdue += 1;
    else if (highPri) staleHighPriority += 1;
    else if (signalAgeDays(row) <= CLAIM_FRESHNESS_DAYS) bucketed.get("backlog")?.push(row);
    else staleBacklog += 1;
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
  latest_evidence_at: string | null;
  moved: number;
}

/**
 * Structural tasks (source of truth: the connector, not the reader or Sketch
 * itself) carry no inherent visibility check the way brief/summary tasks do
 * via creator/assignee scoping - a structural task can be minted from a file
 * the reader cannot open. Requires at least one evidence file the reader can
 * actually see; a structural task with no evidence, or only invisible
 * evidence, is excluded from the pool entirely (mirrors the visibility gate
 * the deleted loadOpenDurableTasksForBrief applied).
 */
async function filterStructuralTasksByVisibleEvidence(
  db: Kysely<DB>,
  taskIds: string[],
  contentUserEmails: string[] | undefined,
): Promise<Set<string>> {
  if (taskIds.length === 0) return new Set();
  const evidenceRows = await db
    .selectFrom("task_evidence")
    .select(["task_id", "ref_id as file_id"])
    .where("kind", "=", "file")
    .where("task_id", "in", taskIds)
    .execute();
  if (evidenceRows.length === 0) return new Set();
  const visibleFileIds = await filterDirectlyAccessibleFileIds(
    db,
    [...new Set(evidenceRows.map((row) => row.file_id))],
    contentUserEmails,
  );
  const visibleTaskIds = new Set<string>();
  for (const row of evidenceRows) {
    if (visibleFileIds.has(row.file_id)) visibleTaskIds.add(row.task_id);
  }
  return visibleTaskIds;
}

async function loadTodoTaskRows(input: {
  db: Kysely<DB>;
  userId: string;
  assigneeEntityIds: string[];
  nameAliases: string[];
  windowStart: string;
  windowEnd: string;
  contentUserEmails: string[] | undefined;
}): Promise<TodoTaskRow[]> {
  const { db } = input;
  if (input.assigneeEntityIds.length === 0 && input.nameAliases.length === 0) return [];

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
      sql<string | null>`(
        select max(coalesce(f.source_updated_at, f.source_created_at))
        from task_evidence te join indexed_files f on f.id = te.ref_id and te.kind = 'file'
        where te.task_id = t.id
      )`.as("latest_evidence_at"),
      sql<number>`case when (
        exists(select 1 from task_activity_events tae
               where tae.task_id = t.id
                 and tae.occurred_at > ${input.windowStart}
                 and tae.occurred_at <= ${input.windowEnd})
        or exists(select 1 from task_evidence te join indexed_files f on f.id = te.ref_id and te.kind = 'file'
                  where te.task_id = t.id
                    and coalesce(f.source_updated_at, f.source_created_at) > ${input.windowStart}
                    and coalesce(f.source_updated_at, f.source_created_at) <= ${input.windowEnd})
      ) then 1 else 0 end`.as("moved"),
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

  const structuralTaskIds = rows.filter((row) => row.provenance === "structural").map((row) => row.id);
  const visibleStructuralTaskIds = await filterStructuralTasksByVisibleEvidence(
    db,
    structuralTaskIds,
    input.contentUserEmails,
  );

  return rows
    .filter((row) => row.provenance !== "structural" || visibleStructuralTaskIds.has(row.id))
    .map((row) => ({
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
      latestEvidenceAt: row.latest_evidence_at,
      moved: row.moved === 1,
    }));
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
  contentUserEmails: string[] | undefined;
}): Promise<ComposedTodos> {
  const rows = await loadTodoTaskRows(input);
  const { selected, staleCounts } = bucketTodoTasks({ rows, cap: input.cap, windowEnd: input.windowEnd });

  const evidenceRows =
    selected.length === 0
      ? []
      : await input.db
          .selectFrom("task_evidence as te")
          .innerJoin("indexed_files as f", "f.id", "te.ref_id")
          .select([
            "te.task_id",
            "f.id as file_id",
            sql<string | null>`coalesce(f.source_updated_at, f.source_created_at)`.as("activity_at"),
          ])
          .where("te.kind", "=", "file")
          .where(
            "te.task_id",
            "in",
            selected.map((entry) => entry.row.id),
          )
          .orderBy(sql`coalesce(f.source_updated_at, f.source_created_at)`, "desc")
          .orderBy("f.id", "asc")
          .execute();
  // Every task in the pool (not just structural) gets its display evidence
  // filtered through the reader's visibility, so a brief/summary task never
  // renders the name or URL of a file the reader cannot open.
  const visibleEvidenceFileIds = await filterDirectlyAccessibleFileIds(
    input.db,
    [...new Set(evidenceRows.map((row) => row.file_id))],
    input.contentUserEmails,
  );
  const evidenceByTask = new Map<string, Array<{ fileId: string; date: string }>>();
  for (const row of evidenceRows) {
    if (!visibleEvidenceFileIds.has(row.file_id)) continue;
    const list = evidenceByTask.get(row.task_id) ?? [];
    if (list.length < 3) list.push({ fileId: row.file_id, date: (row.activity_at ?? "").slice(0, 10) });
    evidenceByTask.set(row.task_id, list);
  }
  const fileMeta = await loadFileMeta(
    input.db,
    [...evidenceByTask.values()].flat().map((entry) => entry.fileId),
  );

  const overdueDaysById = new Map<string, number>();
  const windowEndMs = Date.parse(input.windowEnd);
  for (const { row } of selected) {
    if (row.dueAt && Date.parse(row.dueAt) <= windowEndMs) {
      overdueDaysById.set(row.id, Math.floor((windowEndMs - Date.parse(row.dueAt)) / DAY_MS));
    }
  }

  const items: BriefItem[] = selected.map(({ row, bucket }, index) => {
    const evidence: EvidenceRef[] = (evidenceByTask.get(row.id) ?? []).flatMap((entry) => {
      const meta = fileMeta.get(entry.fileId);
      if (!meta) return [];
      return [
        {
          fileId: entry.fileId,
          fileName: meta.fileName,
          source: meta.source,
          date: entry.date,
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
