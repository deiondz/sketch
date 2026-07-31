/**
 * Domain observation candidates stored flattened people[]/files[] arrays
 * with no person-to-file pairing, forcing attribution heuristics (mention
 * sources, metadata-email joins) that all have gaps. The pairing is known
 * exactly at observation time, so store it: `observed_person_file_pairs`
 * holds a JSON array of [personEntityId, indexedFileId] tuples. Legacy rows
 * stay NULL and readers fall back to the people-times-files product they
 * always implied — no backfill can recover pairings that were never
 * recorded.
 */
import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("entity_candidates").addColumn("observed_person_file_pairs", "text").execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("entity_candidates").dropColumn("observed_person_file_pairs").execute();
}
