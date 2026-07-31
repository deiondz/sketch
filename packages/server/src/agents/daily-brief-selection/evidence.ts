import type { Kysely } from "kysely";
import { sql } from "kysely";
import { parseEmailAddrJson } from "../../connectors/email/envelope-metadata";
import { whereLiveEntity } from "../../db/repositories/entities";
import type { DB } from "../../db/schema";
import { parseTimestampMs } from "../../timestamps";
import { filterDirectlyAccessibleFileIds } from "./visibility";

export const EVIDENCE_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const FILE_ACCESS_FILTER_CHUNK_SIZE = 500;
const CHUNK = 500;

/** Source types the two contested sections draw from. */
export const ENTITY_SECTION_SOURCE_TYPES = ["company", "project", "product"] as const;

/**
 * One distinct evidence file behind an entity. `source` drives the signal
 * score weighting; `fileType` feeds the evidence kind rules below (Linear
 * issue vs project vs team).
 *
 * Evidence deliberately carries no mention snippet: on a validated production
 * snapshot, stored context_snippets were overwhelmingly connector boilerplate
 * ("Linear issue in project: X", gmail sender signatures, attendance lines).
 * Not worth the surface until extraction stores better ones.
 */
export interface EvidenceFile {
  fileId: string;
  activityMs: number;
  source: string;
  fileType: string | null;
}

export interface EntityActivity {
  entityId: string;
  name: string;
  sourceType: string;
  subtype: string | null;
  status: string;
  hotness: number;
  /** Latest activity inside [evidenceSince, windowEnd]. */
  latestActivityMs: number;
  /** Latest activity inside (windowStart, windowEnd], or null. */
  latestInWindowMs: number | null;
  mentionCountInWindow: number;
  mentionCountEvidenceWindow: number;
  /** Distinct evidence files, newest first, id-tie-broken. */
  evidenceFiles: EvidenceFile[];
}

type MentionRow = {
  entity_id: string;
  entity_name: string;
  source_type: string;
  subtype: string | null;
  status: string;
  hotness: number;
  mention_id: string;
  indexed_file_id: string;
  file_source: string;
  file_type: string | null;
  mentioned_at: string;
  source_updated_at: string | null;
  source_created_at: string | null;
};

function activityMs(row: Pick<MentionRow, "source_updated_at" | "source_created_at" | "mentioned_at">) {
  return (
    parseTimestampMs(row.source_updated_at) ??
    parseTimestampMs(row.source_created_at) ??
    parseTimestampMs(row.mentioned_at)
  );
}

async function filterVisibleFileIds(
  db: Kysely<DB>,
  fileIds: string[],
  contentUserEmails: string[] | undefined,
): Promise<Set<string>> {
  const unique = [...new Set(fileIds)];
  const visible = new Set<string>();
  for (let i = 0; i < unique.length; i += FILE_ACCESS_FILTER_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + FILE_ACCESS_FILTER_CHUNK_SIZE);
    for (const fileId of await filterDirectlyAccessibleFileIds(db, chunk, contentUserEmails)) visible.add(fileId);
  }
  return visible;
}

/**
 * Raw mention rows for the evidence window, narrowed to the source types the
 * entity sections can draw from. Cached per (evidenceSince, windowEnd) because
 * the row set is reader-independent — only the access filter is per-reader.
 */
export class MentionLoader {
  private readonly cache = new Map<string, MentionRow[]>();

  constructor(private readonly db: Kysely<DB>) {}

  async load(evidenceSince: string, windowEnd: string): Promise<MentionRow[]> {
    const key = `${evidenceSince}|${windowEnd}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const rows = (await this.db
      .selectFrom("entity_mentions")
      .innerJoin("indexed_files", "indexed_files.id", "entity_mentions.indexed_file_id")
      .innerJoin("entities", "entities.id", "entity_mentions.entity_id")
      .select([
        "entity_mentions.entity_id",
        "entities.name as entity_name",
        "entities.source_type",
        "entities.subtype",
        "entities.status",
        "entities.hotness",
        "entity_mentions.id as mention_id",
        "entity_mentions.indexed_file_id",
        "indexed_files.source as file_source",
        "indexed_files.file_type",
        "entity_mentions.mentioned_at",
        "indexed_files.source_updated_at",
        "indexed_files.source_created_at",
      ])
      .where(whereLiveEntity())
      .where("entities.status", "!=", "archived")
      .where("entities.source_type", "in", [...ENTITY_SECTION_SOURCE_TYPES])
      .where("indexed_files.is_archived", "=", 0)
      .where(
        sql<boolean>`(
          indexed_files.source_updated_at >= ${evidenceSince}
          OR indexed_files.source_created_at >= ${evidenceSince}
          OR entity_mentions.mentioned_at >= ${evidenceSince}
        )`,
      )
      .orderBy("entity_mentions.id", "asc")
      .execute()) as MentionRow[];
    this.cache.set(key, rows);
    return rows;
  }
}

/**
 * Accumulates per-entity activity for one reader and one window.
 *
 * Rows are bounded above by windowEnd, in-window activity is tracked
 * separately from evidence-window activity (selection vs decay), and evidence
 * file ordering carries an explicit id tie-break so two runs of the same
 * window are byte-identical.
 */
export async function accumulateEntityActivity(input: {
  db: Kysely<DB>;
  loader: MentionLoader;
  windowStart: string;
  windowEnd: string;
  contentUserEmails: string[] | undefined;
  visibleFileCache: Map<string, Set<string>>;
  cacheKey: string;
  /** Mutated with like-for-like filter input/output counts, for observability. */
  stats?: { mentionFilesConsidered: number; mentionFilesVisible: number };
}): Promise<Map<string, EntityActivity>> {
  const windowEndMs = Date.parse(input.windowEnd);
  const windowStartMs = Date.parse(input.windowStart);
  const evidenceSinceMs = windowEndMs - EVIDENCE_WINDOW_DAYS * DAY_MS;
  const evidenceSince = new Date(evidenceSinceMs).toISOString();

  const rows = await input.loader.load(evidenceSince, input.windowEnd);

  let visible = input.visibleFileCache.get(input.cacheKey);
  if (!visible) {
    visible = await filterVisibleFileIds(
      input.db,
      rows.map((row) => row.indexed_file_id),
      input.contentUserEmails,
    );
    input.visibleFileCache.set(input.cacheKey, visible);
  }
  if (input.stats) {
    input.stats.mentionFilesConsidered = new Set(rows.map((row) => row.indexed_file_id)).size;
    input.stats.mentionFilesVisible = visible.size;
  }

  const byEntity = new Map<string, EntityActivity>();
  const evidenceByEntity = new Map<
    string,
    Map<string, { activityMs: number; source: string; fileType: string | null }>
  >();
  for (const row of rows) {
    if (!visible.has(row.indexed_file_id)) continue;
    const ms = activityMs(row);
    if (ms === null || ms < evidenceSinceMs || ms > windowEndMs) continue;
    const existing = byEntity.get(row.entity_id);
    const group: EntityActivity = existing ?? {
      entityId: row.entity_id,
      name: row.entity_name,
      sourceType: row.source_type,
      subtype: row.subtype,
      status: row.status,
      hotness: Number(row.hotness ?? 0),
      latestActivityMs: ms,
      latestInWindowMs: null,
      mentionCountInWindow: 0,
      mentionCountEvidenceWindow: 0,
      evidenceFiles: [],
    };
    group.mentionCountEvidenceWindow += 1;
    if (ms > group.latestActivityMs) group.latestActivityMs = ms;
    if (ms > windowStartMs) {
      group.mentionCountInWindow += 1;
      if (group.latestInWindowMs === null || ms > group.latestInWindowMs) group.latestInWindowMs = ms;
    }
    byEntity.set(row.entity_id, group);

    const files =
      evidenceByEntity.get(row.entity_id) ??
      new Map<string, { activityMs: number; source: string; fileType: string | null }>();
    const previous = files.get(row.indexed_file_id);
    if (previous === undefined) {
      files.set(row.indexed_file_id, { activityMs: ms, source: row.file_source, fileType: row.file_type });
    } else if (ms > previous.activityMs) {
      previous.activityMs = ms;
    }
    evidenceByEntity.set(row.entity_id, files);
  }

  for (const [entityId, files] of evidenceByEntity) {
    const group = byEntity.get(entityId);
    if (!group) continue;
    group.evidenceFiles = [...files.entries()]
      .map(([fileId, entry]) => ({
        fileId,
        activityMs: entry.activityMs,
        source: entry.source,
        fileType: entry.fileType,
      }))
      .sort((a, b) => b.activityMs - a.activityMs || a.fileId.localeCompare(b.fileId));
  }
  return byEntity;
}

export interface FileMeta {
  id: string;
  fileName: string;
  source: string;
  providerUrl: string | null;
}

export async function loadFileMeta(db: Kysely<DB>, fileIds: string[]): Promise<Map<string, FileMeta>> {
  const unique = [...new Set(fileIds)];
  const out = new Map<string, FileMeta>();
  for (let i = 0; i < unique.length; i += FILE_ACCESS_FILTER_CHUNK_SIZE) {
    const chunk = unique.slice(i, i + FILE_ACCESS_FILTER_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const rows = await db
      .selectFrom("indexed_files")
      .select(["id", "file_name", "source", "provider_url"])
      .where("id", "in", chunk)
      .execute();
    for (const row of rows) {
      out.set(row.id, {
        id: row.id,
        fileName: row.file_name,
        source: row.source,
        providerUrl: row.provider_url,
      });
    }
  }
  return out;
}

/**
 * Evidence classes expressed as (source, file_type) rules, mirroring the
 * Search tool's kind taxonomy so the brief and the agent tools share one
 * vocabulary. A rule without fileTypes admits every file from the source.
 *
 * `conversation` (the reader's own chats with Sketch) is deliberately absent
 * from both classes: yesterday's brief gets discussed with Sketch, the summary
 * mentions the same entities, and those mentions would rank tomorrow's brief —
 * a feedback loop, not evidence.
 */
interface EvidenceRule {
  sources: string[];
  fileTypes?: string[];
}

export const CUSTOMER_INTERACTION_RULES: EvidenceRule[] = [
  { sources: ["fireflies", "otter"] },
  { sources: ["google_calendar"] },
  { sources: ["slack", "whatsapp"] },
  { sources: ["gmail"] },
];

export const PROJECT_WORK_RULES: EvidenceRule[] = [
  { sources: ["fireflies", "otter"] },
  { sources: ["google_calendar"] },
  { sources: ["linear"], fileTypes: ["issue", "project"] },
  { sources: ["clickup"], fileTypes: ["task", "subtask", "doc"] },
  { sources: ["notion"], fileTypes: ["page"] },
  { sources: ["slack", "whatsapp"] },
];

function matchesEvidenceRules(file: { source: string; fileType: string | null }, rules: EvidenceRule[]): boolean {
  return rules.some(
    (rule) =>
      rule.sources.includes(file.source) &&
      (rule.fileTypes === undefined || (file.fileType !== null && rule.fileTypes.includes(file.fileType))),
  );
}

/**
 * `from_json` is always a JSON-serialized single `EmailAddr` (`{ email,
 * name? }`, see envelope-metadata.ts), never a raw header string - parses it
 * and returns the lowercased address, or null if it's missing or malformed.
 * A substring match against the raw JSON here would match `ann@example.com`
 * against a sender like `joann@example.com`, letting an inbound-only
 * newsletter thread pass the two-way gate.
 */
function extractSenderEmail(fromJson: string | null): string | null {
  if (!fromJson) return null;
  try {
    const email = parseEmailAddrJson(fromJson).email?.trim().toLowerCase();
    return email || null;
  } catch {
    return null;
  }
}

/**
 * Gmail files whose thread contains at least one message sent FROM a tenant
 * address. Inbound-only threads (newsletters, automated reports) fail this and
 * carry zero customer-evidence weight.
 */
export async function loadTwoWayGmailFileIds(db: Kysely<DB>, gmailFileIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const unique = [...new Set(gmailFileIds)];
  if (unique.length === 0) return out;

  const humanUsers = await db.selectFrom("users").select(["id", "email"]).where("type", "=", "human").execute();
  const humanUserIds = humanUsers.map((row) => row.id);
  /**
   * A human user's outbound address isn't always their primary users.email -
   * a Gmail connection can carry a different provider_email
   * (user_provider_identities), and mail sent from that address is still the
   * tenant sending, not an inbound customer message.
   */
  const providerEmails =
    humanUserIds.length === 0
      ? []
      : await db
          .selectFrom("user_provider_identities")
          .select("provider_email")
          .where("user_id", "in", humanUserIds)
          .where("provider_email", "is not", null)
          .execute();
  const tenantEmails = [
    ...new Set(
      [...humanUsers.map((row) => row.email), ...providerEmails.map((row) => row.provider_email)]
        .filter((email): email is string => Boolean(email))
        .map((email) => email.trim().toLowerCase()),
    ),
  ];
  if (tenantEmails.length === 0) return out;

  /**
   * Threads are keyed by (connector_config_id, thread_id), never thread_id
   * alone: provider thread ids are per-mailbox, so two connected Gmail
   * accounts can carry the same thread_id, and an outbound message in one
   * account must not mark an inbound-only thread in the other as two-way.
   */
  const threadKey = (connectorConfigId: string, threadId: string) => `${connectorConfigId}|${threadId}`;
  const fileThreads = new Map<string, string | null>();
  const threadIds = new Set<string>();
  for (let i = 0; i < unique.length; i += CHUNK) {
    const chunk = unique.slice(i, i + CHUNK);
    const rows = await db
      .selectFrom("email_message_envelopes")
      .select(["indexed_file_id", "connector_config_id", "thread_id"])
      .where("indexed_file_id", "in", chunk)
      .execute();
    for (const row of rows) {
      fileThreads.set(row.indexed_file_id, row.thread_id ? threadKey(row.connector_config_id, row.thread_id) : null);
      if (row.thread_id) threadIds.add(row.thread_id);
    }
  }
  const uniqueThreadIds = [...threadIds];
  if (uniqueThreadIds.length === 0) return out;

  const outboundThreads = new Set<string>();
  for (let i = 0; i < uniqueThreadIds.length; i += CHUNK) {
    const chunk = uniqueThreadIds.slice(i, i + CHUNK);
    const rows = await db
      .selectFrom("email_message_envelopes")
      .select(["thread_id", "connector_config_id", "from_json"])
      .where("thread_id", "in", chunk)
      .execute();
    for (const row of rows) {
      if (!row.thread_id) continue;
      const key = threadKey(row.connector_config_id, row.thread_id);
      if (outboundThreads.has(key)) continue;
      const senderEmail = extractSenderEmail(row.from_json);
      if (senderEmail && tenantEmails.includes(senderEmail)) outboundThreads.add(key);
    }
  }
  for (const [fileId, key] of fileThreads) {
    if (key && outboundThreads.has(key)) out.add(fileId);
  }
  return out;
}

/**
 * Project/product entities whose name also exists as a live `tool` entity
 * (ChatGPT, Slack, Claude, LinkedIn...). These are external tools misfiled as
 * products and never belong in active_projects.
 */
export async function loadToolShadowEntityIds(db: Kysely<DB>): Promise<Set<string>> {
  const rows = await db
    .selectFrom("entities as e")
    .select("e.id")
    .where("e.source_type", "in", ["project", "product"])
    .where(whereLiveEntity("e"))
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom("entities as tool")
          .select("tool.id")
          .where("tool.source_type", "=", "tool")
          .where(whereLiveEntity("tool"))
          .where("tool.status", "!=", "archived")
          .whereRef(sql`lower(tool.name)`, "=", sql`lower(e.name)`),
      ),
    )
    .execute();
  return new Set(rows.map((row) => row.id));
}

/**
 * Clones activities with evidence restricted to the allowed sources for the
 * section, recomputing the activity timestamps and counts from what is kept.
 * Entities left with no evidence survive only if carried (so the carry rules
 * can retire them explicitly rather than silently).
 */
export function restrictEvidenceSources(input: {
  activities: EntityActivity[];
  section: "customer_updates" | "active_projects";
  twoWayGmailFileIds: Set<string>;
  windowStartMs: number;
  carriedEntityIds: Set<string>;
}): EntityActivity[] {
  const rules = input.section === "customer_updates" ? CUSTOMER_INTERACTION_RULES : PROJECT_WORK_RULES;
  const out: EntityActivity[] = [];
  for (const activity of input.activities) {
    const kept = activity.evidenceFiles.filter((file) => {
      if (!matchesEvidenceRules(file, rules)) return false;
      if (input.section === "customer_updates" && file.source === "gmail") {
        return input.twoWayGmailFileIds.has(file.fileId);
      }
      return true;
    });
    if (kept.length === 0 && !input.carriedEntityIds.has(activity.entityId)) continue;
    const keptInWindow = kept.filter((file) => file.activityMs > input.windowStartMs);
    const latest = kept.reduce((max, file) => Math.max(max, file.activityMs), 0);
    out.push({
      ...activity,
      evidenceFiles: kept,
      latestActivityMs: latest > 0 ? latest : activity.latestActivityMs,
      latestInWindowMs:
        keptInWindow.length > 0 ? keptInWindow.reduce((max, file) => Math.max(max, file.activityMs), 0) : null,
      mentionCountInWindow: keptInWindow.length,
      mentionCountEvidenceWindow: kept.length,
    });
  }
  return out;
}
