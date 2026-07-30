import { sql } from "kysely";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test-utils";
import type { DB } from "../schema";
import { createWorkflowIngressDeduplicationRepository } from "./workflow-ingress-deduplication";

async function createWorkflow(db: Kysely<DB>, id: string) {
  await sql`
    INSERT INTO scheduled_tasks (id, platform, context_type, delivery_target, prompt, schedule_type, schedule_value)
    VALUES (${id}, 'slack', 'channel', 'C123', 'prompt', 'cron', '0 9 * * *')
  `.execute(db);
}

describe("workflow ingress deduplication repository", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await createWorkflow(db, "workflow-a");
    await createWorkflow(db, "workflow-b");
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("atomically persists one pending Canvas delivery per workflow and key", async () => {
    const repository = createWorkflowIngressDeduplicationRepository(db);
    const claims = await Promise.all(
      Array.from({ length: 8 }, () =>
        repository.createCanvasDelivery({ workflowId: "workflow-a", dedupKey: "event-1", requestJson: "{}" }),
      ),
    );

    expect(claims.filter((claim) => claim.created)).toHaveLength(1);
    expect(await repository.listPendingCanvasDeliveries()).toEqual([
      expect.objectContaining({
        workflow_id: "workflow-a",
        dedup_key: "event-1",
        request_json: "{}",
        status: "pending",
      }),
    ]);
    expect(
      await repository.createCanvasDelivery({ workflowId: "workflow-b", dedupKey: "event-1", requestJson: "{}" }),
    ).toEqual({
      created: true,
    });
  });

  it("allows one dispatcher to reserve and start a delivery without reclaiming it", async () => {
    const repository = createWorkflowIngressDeduplicationRepository(db);
    await repository.createCanvasDelivery({ workflowId: "workflow-a", dedupKey: "event-1", requestJson: "{}" });

    const reservations = await Promise.all(
      Array.from({ length: 4 }, () => repository.reserveQueued({ workflowId: "workflow-a", dedupKey: "event-1" })),
    );
    expect(reservations.filter(Boolean)).toHaveLength(1);
    expect(await repository.listPendingCanvasDeliveries()).toEqual([]);

    const starts = await Promise.all(
      Array.from({ length: 4 }, () => repository.markStarted({ workflowId: "workflow-a", dedupKey: "event-1" })),
    );
    expect(starts.filter(Boolean)).toHaveLength(1);
    expect(await repository.listPendingCanvasDeliveries()).toEqual([]);
  });

  it("releases rejected reservations and resets stale queued work during startup", async () => {
    const repository = createWorkflowIngressDeduplicationRepository(db);
    await repository.createCanvasDelivery({ workflowId: "workflow-a", dedupKey: "released", requestJson: "{}" });
    await repository.createCanvasDelivery({ workflowId: "workflow-b", dedupKey: "stale", requestJson: "{}" });
    await repository.reserveQueued({ workflowId: "workflow-a", dedupKey: "released" });
    await repository.reserveQueued({ workflowId: "workflow-b", dedupKey: "stale" });

    expect(await repository.releaseQueued({ workflowId: "workflow-a", dedupKey: "released" })).toBe(true);
    await repository.releaseQueuedForStartup();

    expect(await repository.listPendingCanvasDeliveries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          workflow_id: "workflow-a",
          dedup_key: "released",
          status: "pending",
          queued_at: null,
        }),
        expect.objectContaining({ workflow_id: "workflow-b", dedup_key: "stale", status: "pending", queued_at: null }),
      ]),
    );
  });

  it("removes durable deliveries when the workflow is deleted", async () => {
    const repository = createWorkflowIngressDeduplicationRepository(db);
    await repository.createCanvasDelivery({ workflowId: "workflow-a", dedupKey: "event-1", requestJson: "{}" });
    await db.deleteFrom("scheduled_tasks").where("id", "=", "workflow-a").execute();
    expect(await db.selectFrom("workflow_ingress_dedup_keys").selectAll().execute()).toEqual([]);
  });
});
