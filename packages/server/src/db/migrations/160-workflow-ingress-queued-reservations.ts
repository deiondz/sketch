import type { Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable("workflow_ingress_dedup_keys").addColumn("queued_at", "text").execute();
  await db.schema
    .createIndex("workflow_ingress_dedup_keys_queued_idx")
    .on("workflow_ingress_dedup_keys")
    .columns(["status", "queued_at"])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex("workflow_ingress_dedup_keys_queued_idx").execute();
  await db.schema.alterTable("workflow_ingress_dedup_keys").dropColumn("queued_at").execute();
}
