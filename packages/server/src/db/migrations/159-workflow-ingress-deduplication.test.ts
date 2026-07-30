import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import type { DB } from "../schema";
import { down, up } from "./159-workflow-ingress-deduplication";

describe("159-workflow-ingress-deduplication", () => {
  const database = new Database(":memory:");
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database }) });

  afterEach(async () => {
    await db.schema.dropTable("workflow_ingress_dedup_keys").ifExists().execute();
    await db.schema.dropTable("scheduled_tasks").ifExists().execute();
  });

  it("creates a workflow-scoped, cascading durable delivery table and drops it on rollback", async () => {
    await db.schema
      .createTable("scheduled_tasks")
      .addColumn("id", "text", (col) => col.primaryKey())
      .execute();
    await up(db as unknown as Kysely<unknown>);

    await db
      .insertInto("scheduled_tasks")
      .values({ id: "workflow-a" } as never)
      .execute();
    await db
      .insertInto("workflow_ingress_dedup_keys")
      .values({ workflow_id: "workflow-a", dedup_key: "key", request_json: "{}" })
      .execute();
    await expect(
      db
        .insertInto("workflow_ingress_dedup_keys")
        .values({ workflow_id: "workflow-a", dedup_key: "key", request_json: "{}" })
        .execute(),
    ).rejects.toThrow();
    await db.deleteFrom("scheduled_tasks").where("id", "=", "workflow-a").execute();
    expect(await db.selectFrom("workflow_ingress_dedup_keys").selectAll().execute()).toEqual([]);

    await down(db as unknown as Kysely<unknown>);
    expect(await db.introspection.getTables()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "workflow_ingress_dedup_keys" })]),
    );
  });
});
