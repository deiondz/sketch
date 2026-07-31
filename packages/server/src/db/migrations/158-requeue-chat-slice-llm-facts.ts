/**
 * Chat-slice LLM mentions were stamped `materialized_at` while writing no
 * entity_mentions row: a live team birth gate, the product/vendor collision
 * check, and the permanently stamped `link_only_no_confident_match` skip all
 * ended the fact before resolution ran. Those three swallows are fixed in
 * code; this migration reopens the facts they already consumed so the normal
 * materialization sweep can re-run them.
 *
 * Every llm_extracted and llm_relation fact on a live Slack or WhatsApp slice
 * file is requeued (relation facts hit the identical permanent stamp through
 * their suppressed endpoints), not just the ones that would resolve today:
 * re-materialization is idempotent (mentions dedup on (entity_id,
 * indexed_file_id, relation)), and reproducing entity resolution in SQL to
 * pre-filter would be both wrong and unmaintainable.
 * Facts that still cannot resolve either stay open (their entity may be
 * confirmed later) or re-stamp under the new rules. `materialization_attempts`
 * resets so a fact quarantined by earlier failures gets its retries back.
 *
 * Archived slice files are included on purpose: chat archival is reversible
 * (disconnect archives, reconnect re-emits and re-activates the same file
 * row without touching facts), so excluding them would leave a slice that
 * happens to be archived while this migration runs mention-blind forever.
 * Mentions minted for a still-archived file are invisible to read paths
 * until the file re-activates, which is exactly right.
 *
 * Down is a no-op: re-stamping facts would re-hide mentions.
 */
import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE indexed_file_facts
    SET materialized_at = NULL, materialization_attempts = 0
    WHERE fact_type IN ('llm_extracted', 'llm_relation')
      AND deleted_at IS NULL
      AND materialized_at IS NOT NULL
      AND indexed_file_id IN (
        SELECT f.id FROM indexed_files f
        WHERE f.file_type IN ('slack_conversation_slice', 'whatsapp_conversation_slice')
      )
  `.execute(db);
}

export async function down(_db: Kysely<unknown>): Promise<void> {}
