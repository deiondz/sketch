import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import type { DB } from "../schema";
import { down, up } from "./160-workflow-ingress-queued-reservations";

describe("160-workflow-ingress-queued-reservations", () => {
  const database = new Database(":memory:");
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database }) });

  afterEach(async () => {
    await db.schema.dropTable("workflow_ingress_dedup_keys").ifExists().execute();
  });

  it("adds a queued reservation timestamp and index", async () => {
    await db.schema
      .createTable("workflow_ingress_dedup_keys")
      .addColumn("workflow_id", "text", (col) => col.notNull())
      .addColumn("dedup_key", "text", (col) => col.notNull())
      .addColumn("request_json", "text", (col) => col.notNull())
      .addColumn("status", "text", (col) => col.notNull())
      .addColumn("created_at", "text", (col) => col.notNull())
      .addColumn("started_at", "text")
      .execute();

    await up(db as unknown as Kysely<unknown>);
    await db
      .insertInto("workflow_ingress_dedup_keys")
      .values({
        workflow_id: "workflow-a",
        dedup_key: "event-a",
        request_json: "{}",
        status: "queued",
        created_at: "2026-01-01T00:00:00.000Z",
        queued_at: "2026-01-01T00:00:01.000Z",
      })
      .execute();
    expect(await db.selectFrom("workflow_ingress_dedup_keys").select(["queued_at"]).execute()).toEqual([
      { queued_at: "2026-01-01T00:00:01.000Z" },
    ]);

    await down(db as unknown as Kysely<unknown>);
    expect(await db.introspection.getTables()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          columns: expect.not.arrayContaining([expect.objectContaining({ name: "queued_at" })]),
        }),
      ]),
    );
  });
});
