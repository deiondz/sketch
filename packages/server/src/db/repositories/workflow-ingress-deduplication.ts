import type { Kysely } from "kysely";
import type { DB } from "../schema";

export function createWorkflowIngressDeduplicationRepository(db: Kysely<DB>) {
  return {
    async createCanvasDelivery(input: {
      workflowId: string;
      dedupKey: string;
      requestJson: string;
    }): Promise<{ created: boolean }> {
      const created = await db
        .insertInto("workflow_ingress_dedup_keys")
        .values({ workflow_id: input.workflowId, dedup_key: input.dedupKey, request_json: input.requestJson })
        .onConflict((oc) => oc.columns(["workflow_id", "dedup_key"]).doNothing())
        .returning("workflow_id")
        .executeTakeFirst();
      return { created: created !== undefined };
    },

    async listPendingCanvasDeliveries() {
      return db
        .selectFrom("workflow_ingress_dedup_keys")
        .selectAll()
        .where("status", "=", "pending")
        .orderBy("created_at", "asc")
        .execute();
    },

    async reserveQueued(input: { workflowId: string; dedupKey: string }): Promise<boolean> {
      const result = await db
        .updateTable("workflow_ingress_dedup_keys")
        .set({ status: "queued", queued_at: new Date().toISOString() })
        .where("workflow_id", "=", input.workflowId)
        .where("dedup_key", "=", input.dedupKey)
        .where("status", "=", "pending")
        .executeTakeFirst();
      return Number(result.numUpdatedRows) === 1;
    },

    async releaseQueued(input: { workflowId: string; dedupKey: string }): Promise<boolean> {
      const result = await db
        .updateTable("workflow_ingress_dedup_keys")
        .set({ status: "pending", queued_at: null })
        .where("workflow_id", "=", input.workflowId)
        .where("dedup_key", "=", input.dedupKey)
        .where("status", "=", "queued")
        .executeTakeFirst();
      return Number(result.numUpdatedRows) === 1;
    },

    async releaseQueuedForStartup() {
      await db
        .updateTable("workflow_ingress_dedup_keys")
        .set({ status: "pending", queued_at: null })
        .where("status", "=", "queued")
        .execute();
    },

    async markStarted(input: { workflowId: string; dedupKey: string }): Promise<boolean> {
      const result = await db
        .updateTable("workflow_ingress_dedup_keys")
        .set({ status: "started", started_at: new Date().toISOString() })
        .where("workflow_id", "=", input.workflowId)
        .where("dedup_key", "=", input.dedupKey)
        .where("status", "=", "queued")
        .executeTakeFirst();
      return Number(result.numUpdatedRows) === 1;
    },
  };
}
