import { type Kysely, sql } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable("workflow_ingress_dedup_keys")
    .addColumn("workflow_id", "text", (col) => col.notNull().references("scheduled_tasks.id").onDelete("cascade"))
    .addColumn("dedup_key", "text", (col) => col.notNull())
    .addColumn("request_json", "text", (col) => col.notNull())
    .addColumn("status", "text", (col) => col.notNull().defaultTo("pending"))
    .addColumn("created_at", "text", (col) => col.notNull().defaultTo(sql`CURRENT_TIMESTAMP`))
    .addColumn("started_at", "text")
    .addPrimaryKeyConstraint("workflow_ingress_dedup_keys_pkey", ["workflow_id", "dedup_key"])
    .execute();
  await db.schema
    .createIndex("workflow_ingress_dedup_keys_pending_idx")
    .on("workflow_ingress_dedup_keys")
    .columns(["status", "created_at"])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable("workflow_ingress_dedup_keys").execute();
}
