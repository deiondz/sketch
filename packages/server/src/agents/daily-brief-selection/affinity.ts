import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { DB } from "../../db/schema";

const CHUNK = 500;

/**
 * Signals that THIS reader personally touched a piece of evidence:
 *
 *  - `co_mention`   the reader's own person entity is mentioned in the same
 *                   indexed file as the subject entity (co-attendance,
 *                   co-authorship, being named in the same document),
 *  - `meeting_attendee` an `indexed_file_facts` row of type `attendee` carries
 *                   one of the reader's email addresses on that file,
 *  - `file_acl`     a `file_access` or `file_share_emails` row grants the file
 *                   to one of the reader's emails (for gmail this means the
 *                   reader was actually on the thread, not merely permitted),
 *  - `task_link`    a live task parented on the subject entity is assigned to
 *                   or was created by the reader.
 *
 * Deliberately NOT used: `share_with_everyone` and unscoped files, because they
 * are org-wide by construction and would mark every entity as "touched".
 */
export type AffinitySignal = "co_mention" | "meeting_attendee" | "file_acl" | "task_link";

export interface ReaderAffinity {
  /** Files inside the window the reader personally touched. */
  touchedFileIds: Set<string>;
  /** Which signal produced each touched file (first one wins, for reporting). */
  signalByFile: Map<string, AffinitySignal>;
  /** Entities the reader owns work on, independent of any file. */
  taskLinkedEntityIds: Set<string>;
  counts: Record<AffinitySignal, number>;
}

async function inChunks<T>(ids: string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    if (chunk.length === 0) continue;
    out.push(...(await run(chunk)));
  }
  return out;
}

export async function loadReaderAffinity(input: {
  db: Kysely<DB>;
  userId: string;
  userEmails: string[];
  /** The reader's own person entities (resolved from verified emails). */
  personEntityIds: string[];
  /** Candidate evidence files for this window. */
  fileIds: string[];
  /** Candidate subject entities for this window. */
  entityIds: string[];
  windowEnd: string;
}): Promise<ReaderAffinity> {
  const lowered = [...new Set(input.userEmails.map((email) => email.trim().toLowerCase()).filter(Boolean))];
  const touchedFileIds = new Set<string>();
  const signalByFile = new Map<string, AffinitySignal>();
  const counts: Record<AffinitySignal, number> = {
    co_mention: 0,
    meeting_attendee: 0,
    file_acl: 0,
    task_link: 0,
  };
  const mark = (fileId: string, signal: AffinitySignal) => {
    if (!touchedFileIds.has(fileId)) {
      touchedFileIds.add(fileId);
      signalByFile.set(fileId, signal);
    }
    counts[signal] += 1;
  };

  if (input.personEntityIds.length > 0 && input.fileIds.length > 0) {
    const rows = await inChunks(input.fileIds, (chunk) =>
      input.db
        .selectFrom("entity_mentions")
        .select("indexed_file_id")
        .where("entity_id", "in", input.personEntityIds)
        .where("indexed_file_id", "in", chunk)
        .execute(),
    );
    for (const row of rows) mark(row.indexed_file_id, "co_mention");
  }

  if (lowered.length > 0 && input.fileIds.length > 0) {
    const attendeeRows = await inChunks(input.fileIds, (chunk) =>
      input.db
        .selectFrom("indexed_file_facts")
        .select("indexed_file_id")
        .where("fact_type", "=", "attendee")
        .where("deleted_at", "is", null)
        .where("indexed_file_id", "in", chunk)
        .where(sql<boolean>`lower(subject_email) in (${sql.join(lowered)})`)
        .execute(),
    );
    for (const row of attendeeRows) {
      if (row.indexed_file_id) mark(row.indexed_file_id, "meeting_attendee");
    }

    const aclRows = await inChunks(input.fileIds, (chunk) =>
      input.db
        .selectFrom("file_access")
        .select("indexed_file_id")
        .where("indexed_file_id", "in", chunk)
        .where(sql<boolean>`lower(email) in (${sql.join(lowered)})`)
        .execute(),
    );
    for (const row of aclRows) mark(row.indexed_file_id, "file_acl");

    const shareRows = await inChunks(input.fileIds, (chunk) =>
      input.db
        .selectFrom("file_share_emails")
        .select("indexed_file_id")
        .where("indexed_file_id", "in", chunk)
        .where(sql<boolean>`lower(email) in (${sql.join(lowered)})`)
        .execute(),
    );
    for (const row of shareRows) mark(row.indexed_file_id, "file_acl");
  }

  /**
   * Live task definition mirrors loadCorroboratedPriorEntityIds: a
   * done/dropped task must not keep marking the entity personally touched
   * forever, which would promote org-tier activity with AFFINITY_MULTIPLIER.
   */
  const taskLinkedEntityIds = new Set<string>();
  if (input.entityIds.length > 0) {
    const rows = await inChunks(input.entityIds, (chunk) =>
      input.db
        .selectFrom("tasks")
        .select("parent_entity_id")
        .where("valid_to", "is", null)
        .where("status", "in", ["open", "in_progress"])
        .where("created_at", "<=", input.windowEnd)
        .where("parent_entity_id", "in", chunk)
        .where((eb) =>
          eb.or([
            eb("created_by_user_id", "=", input.userId),
            ...(input.personEntityIds.length > 0 ? [eb("assignee_entity_id", "in", input.personEntityIds)] : []),
          ]),
        )
        .execute(),
    );
    for (const row of rows) {
      if (row.parent_entity_id) {
        taskLinkedEntityIds.add(row.parent_entity_id);
        counts.task_link += 1;
      }
    }
  }

  return { touchedFileIds, signalByFile, taskLinkedEntityIds, counts };
}

export interface EntityAffinity {
  personallyTouched: boolean;
  signals: AffinitySignal[];
  touchedFileCount: number;
}

/** Resolves one entity's affinity from its in-window evidence files. */
export function entityAffinity(affinity: ReaderAffinity, entityId: string, inWindowFileIds: string[]): EntityAffinity {
  const signals = new Set<AffinitySignal>();
  let touchedFileCount = 0;
  for (const fileId of inWindowFileIds) {
    const signal = affinity.signalByFile.get(fileId);
    if (!signal) continue;
    touchedFileCount += 1;
    signals.add(signal);
  }
  if (affinity.taskLinkedEntityIds.has(entityId)) signals.add("task_link");
  return {
    personallyTouched: signals.size > 0,
    signals: [...signals].sort(),
    touchedFileCount,
  };
}
