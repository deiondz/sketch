/**
 * Kept chat slices now emit attendee facts (sender participation) and, for
 * private Slack channels and WhatsApp groups, per-file membership rows in
 * file_access. Neither exists on already-emitted slices, and emission only
 * reaches a kept slice when it is unlinked or inside the 7-day refresh window.
 * Clearing indexed_file_id requeues every kept slice for re-emission, exactly
 * as migration 155 did: the emitter upserts the SAME file row by
 * provider_file_id (the slice id) and relinks, so content, verdicts, and LLM
 * judging are untouched. Unchanged content still runs fact emission and access
 * sync in the sync loop, so the new facts and file_access rows appear on the
 * next sync even when nothing about the transcript moved.
 *
 * Scope matches migration 155: Slack channel conversations and WhatsApp groups
 * with indexing enabled. Slices of index-disabled groups keep their link
 * because emission never selects them; enabling a group clears those links
 * separately. Down is a no-op: relinking is the emitter's job either way.
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE conversation_slices
    SET indexed_file_id = NULL
    WHERE salience_verdict = 'kept'
      AND indexed_file_id IS NOT NULL
      AND conversation_id IN (
        SELECT c.id FROM conversations c
        WHERE (c.platform = 'slack' AND c.kind = 'channel')
           OR (
             c.platform = 'whatsapp' AND c.kind = 'group'
             AND EXISTS (
               SELECT 1 FROM whatsapp_groups g
               WHERE g.jid = c.provider_conversation_id AND g.index_enabled = 1
             )
           )
      )
  `.execute(db);
}

export async function down(_db: Kysely<unknown>): Promise<void> {}
