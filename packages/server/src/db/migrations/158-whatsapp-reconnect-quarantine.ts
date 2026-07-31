import type { Kysely } from "kysely";

/**
 * Reconnect quarantine state on the WhatsApp session lease.
 *
 * The lease row is already the singleton connection-state record, so quarantine belongs here
 * rather than on `whatsapp_connection_transitions`: that table's `connected_at` is NOT NULL, it is
 * keyed by connection_key, and its unreconciled rows are consumed as backfill work items — a
 * quarantine row there would need a fabricated `connected_at` and would be misread as a gap.
 *
 * All columns are nullable with no default so the migration is a pure add on both SQLite and
 * Postgres, and an existing lease row reads as "not quarantined" without a backfill.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("whatsapp_session_lease").addColumn("paused_until", "text").execute();
  await db.schema.alterTable("whatsapp_session_lease").addColumn("last_error", "text").execute();
  await db.schema.alterTable("whatsapp_session_lease").addColumn("consecutive_failures", "integer").execute();
  await db.schema.alterTable("whatsapp_session_lease").addColumn("last_probe_at", "text").execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("whatsapp_session_lease").dropColumn("last_probe_at").execute();
  await db.schema.alterTable("whatsapp_session_lease").dropColumn("consecutive_failures").execute();
  await db.schema.alterTable("whatsapp_session_lease").dropColumn("last_error").execute();
  await db.schema.alterTable("whatsapp_session_lease").dropColumn("paused_until").execute();
}
