import type { Kysely } from "kysely";
import { sql } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getSharedPgDb } from "../../test-utils";
import type { DB } from "../schema";
import { createWorkflowIngressDeduplicationRepository } from "./workflow-ingress-deduplication";

async function createWorkflow(db: Kysely<DB>, id: string) {
  await sql`
    INSERT INTO scheduled_tasks (id, platform, context_type, delivery_target, prompt, schedule_type, schedule_value)
    VALUES (${id}, 'slack', 'channel', 'C123', 'prompt', 'cron', '0 9 * * *')
  `.execute(db);
}

describe("workflow ingress deduplication repository on Postgres", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    db = await getSharedPgDb();
  }, 30000);

  beforeEach(async () => {
    await sql`BEGIN`.execute(db);
    await createWorkflow(db, "workflow-a");
  });

  afterEach(async () => {
    await sql`ROLLBACK`.execute(db);
  });

  it("uses conflict-returning durable delivery creation without a dialect-specific uniqueness error", async () => {
    const repository = createWorkflowIngressDeduplicationRepository(db);
    const claims = await Promise.all(
      Array.from({ length: 4 }, () =>
        repository.createCanvasDelivery({ workflowId: "workflow-a", dedupKey: "event-1", requestJson: "{}" }),
      ),
    );

    expect(claims.filter((claim) => claim.created)).toHaveLength(1);
  });
});
