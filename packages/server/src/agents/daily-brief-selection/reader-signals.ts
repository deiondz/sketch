import type { Kysely } from "kysely";
import { sql } from "kysely";
import { whereLiveEntity } from "../../db/repositories/entities";
import type { DB } from "../../db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;
const QUERY_CHUNK = 500;

/** Score multiplier applied when the reader has a corroborated relationship prior but no in-window touch. */
export const PRIOR_MULTIPLIER = 1.5;
const PRIOR_CORROBORATION_DAYS = 14;

export interface ReaderSignals {
  /** Every email the graph knows for this reader (login + person-entity aliases). */
  aliasEmails: string[];
  /** Unambiguous lowercased name aliases for assignee_name matching. */
  nameAliases: string[];
  /** Companies the reader is engaged_with (static relationship prior). */
  engagedEntityIds: Set<string>;
  /** Projects/products the reader contributes_to / builds / leads. */
  contributesEntityIds: Set<string>;
}

function emailShaped(value: string): boolean {
  return value.includes("@") && value.includes(".");
}

function readAliases(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

/** Reads `metadata.email` from an entity's raw metadata column. Parsed in TS, not SQL, for dialect portability. */
function readMetadataEmail(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return typeof parsed.email === "string" && parsed.email.trim() ? parsed.email.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Reader identity is the person entity's full alias-email set, not just the
 * login email — this is what turns on the personal tier for readers whose
 * recent activity lives under a second address. An alias is usable for
 * assignee_name matching only when it maps to exactly one live person entity
 * ("Saurabh" matches two people and must be dropped).
 */
export async function loadReaderSignals(input: {
  db: Kysely<DB>;
  loginEmails: string[];
  personEntityIds: string[];
}): Promise<ReaderSignals> {
  const aliasEmails = new Set(input.loginEmails.map((email) => email.trim().toLowerCase()).filter(Boolean));
  const nameAliasCandidates = new Set<string>();

  if (input.personEntityIds.length > 0) {
    const rows = await input.db
      .selectFrom("entities")
      .select(["id", "name", "aliases", "metadata"])
      .where("id", "in", input.personEntityIds)
      .execute();
    for (const row of rows) {
      const metadataEmail = readMetadataEmail(row.metadata);
      if (metadataEmail) aliasEmails.add(metadataEmail.toLowerCase());
      nameAliasCandidates.add(row.name.trim().toLowerCase());
      for (const alias of readAliases(row.aliases)) {
        const value = alias.trim().toLowerCase();
        if (!value) continue;
        if (emailShaped(value)) aliasEmails.add(value);
        else if (value.length >= 4) nameAliasCandidates.add(value);
      }
    }
    /**
     * entity_contact_points is the structured store for person emails (CRM
     * identity wiring); a secondary address recorded only there must still
     * count as the reader - identity is the full alias set, not one column.
     */
    const contactPoints = await input.db
      .selectFrom("entity_contact_points")
      .select("value")
      .where("entity_id", "in", input.personEntityIds)
      .where("kind", "=", "email")
      .execute();
    for (const row of contactPoints) {
      const value = row.value.trim().toLowerCase();
      if (value && emailShaped(value)) aliasEmails.add(value);
    }
  }

  /**
   * Archived duplicates are excluded from ambiguity: a retired person entity
   * that still carries the reader's name must not make the alias look
   * multi-owner and knock it out of assignee_name matching.
   */
  const allPeople = await input.db
    .selectFrom("entities")
    .select(["id", "name", "aliases"])
    .where("source_type", "=", "person")
    .where("status", "!=", "archived")
    .where(whereLiveEntity())
    .execute();
  const aliasOwners = new Map<string, Set<string>>();
  for (const person of allPeople) {
    const names = [person.name, ...readAliases(person.aliases)].map((entry) => entry.trim().toLowerCase());
    for (const name of names) {
      if (!name || emailShaped(name)) continue;
      const owners = aliasOwners.get(name) ?? new Set<string>();
      owners.add(person.id);
      aliasOwners.set(name, owners);
    }
  }
  const nameAliases = [...nameAliasCandidates].filter((alias) => (aliasOwners.get(alias)?.size ?? 1) === 1).sort();

  const engagedEntityIds = new Set<string>();
  const contributesEntityIds = new Set<string>();
  if (input.personEntityIds.length > 0) {
    const relationships = await input.db
      .selectFrom("entity_relationships")
      .select(["source_entity_id", "target_entity_id", "relationship_type"])
      .where("valid_to", "is", null)
      .where("relationship_type", "in", ["engaged_with", "contributes_to", "builds", "leads"])
      .where((eb) =>
        eb.or([
          eb("source_entity_id", "in", input.personEntityIds),
          eb("target_entity_id", "in", input.personEntityIds),
        ]),
      )
      .execute();
    const mine = new Set(input.personEntityIds);
    for (const row of relationships) {
      const other = mine.has(row.source_entity_id) ? row.target_entity_id : row.source_entity_id;
      if (!other || mine.has(other)) continue;
      if (row.relationship_type === "engaged_with") engagedEntityIds.add(other);
      else contributesEntityIds.add(other);
    }
  }

  return { aliasEmails: [...aliasEmails].sort(), nameAliases, engagedEntityIds, contributesEntityIds };
}

/**
 * Relationship priors expire like every other static claim. `engaged_with` /
 * `contributes_to` rows are minted promiscuously across an org, so the prior
 * multiplier counts only when the reader DIRECTLY participated in the entity's
 * files within the last 14 days: an attendee/correspondent fact, a file ACL
 * row, or a file share. Co-mentions are excluded — a name-drop is not
 * participation.
 */
export async function loadCorroboratedPriorEntityIds(input: {
  db: Kysely<DB>;
  entityIds: string[];
  aliasEmails: string[];
  windowEnd: string;
  /**
   * Projects only: Linear files carry neither attendee facts nor ACLs, so
   * direct participation there is the reader's person entity co-mentioned on
   * the entity's files (assignee/creator on issues) within the same 14 days,
   * or a live open task parented on the entity and assigned to the reader.
   * Left unset for customers, where a co-mention is usually a name-drop.
   */
  personEntityIds?: string[];
}): Promise<Set<string>> {
  const out = new Set<string>();
  if (input.entityIds.length === 0 || input.aliasEmails.length === 0) return out;
  const personEntityIds = input.personEntityIds ?? [];
  const since = new Date(Date.parse(input.windowEnd) - PRIOR_CORROBORATION_DAYS * DAY_MS).toISOString();
  const emails = input.aliasEmails.map((email) => email.toLowerCase());

  for (let i = 0; i < input.entityIds.length; i += QUERY_CHUNK) {
    const entityIdChunk = input.entityIds.slice(i, i + QUERY_CHUNK);
    const rows = await input.db
      .selectFrom("entity_mentions as m")
      .innerJoin("indexed_files as f", "f.id", "m.indexed_file_id")
      .select(["m.entity_id"])
      .distinct()
      .where("m.entity_id", "in", entityIdChunk)
      .where("f.is_archived", "=", 0)
      .where(sql<boolean>`coalesce(f.source_updated_at, f.source_created_at) > ${since}`)
      .where(sql<boolean>`coalesce(f.source_updated_at, f.source_created_at) <= ${input.windowEnd}`)
      .where((eb) =>
        eb.or([
          eb.exists(
            eb
              .selectFrom("indexed_file_facts as ff")
              .select("ff.id")
              .whereRef("ff.indexed_file_id", "=", "f.id")
              .where("ff.deleted_at", "is", null)
              .where("ff.fact_type", "in", ["attendee", "correspondent"])
              .where(sql`lower(ff.subject_email)`, "in", emails),
          ),
          eb.exists(
            eb
              .selectFrom("file_access as fa")
              .select("fa.email")
              .whereRef("fa.indexed_file_id", "=", "f.id")
              .where(sql`lower(fa.email)`, "in", emails),
          ),
          eb.exists(
            eb
              .selectFrom("file_share_emails as fs")
              .select("fs.email")
              .whereRef("fs.indexed_file_id", "=", "f.id")
              .where(sql`lower(fs.email)`, "in", emails),
          ),
          ...(personEntityIds.length > 0
            ? [
                eb.exists(
                  eb
                    .selectFrom("entity_mentions as pm")
                    .select("pm.id")
                    .whereRef("pm.indexed_file_id", "=", "f.id")
                    .where("pm.entity_id", "in", personEntityIds),
                ),
              ]
            : []),
        ]),
      )
      .execute();
    for (const row of rows) out.add(row.entity_id);
  }

  if (personEntityIds.length > 0) {
    for (let i = 0; i < input.entityIds.length; i += QUERY_CHUNK) {
      const entityIdChunk = input.entityIds.slice(i, i + QUERY_CHUNK);
      const taskRows = await input.db
        .selectFrom("tasks")
        .select("parent_entity_id")
        .distinct()
        .where("valid_to", "is", null)
        .where("status", "in", ["open", "in_progress"])
        .where("created_at", "<=", input.windowEnd)
        .where("parent_entity_id", "in", entityIdChunk)
        .where("assignee_entity_id", "in", personEntityIds)
        .execute();
      for (const row of taskRows) {
        if (row.parent_entity_id) out.add(row.parent_entity_id);
      }
    }
  }
  return out;
}
