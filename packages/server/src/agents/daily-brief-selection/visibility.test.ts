import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb } from "../../test-utils";
import { filterDirectlyAccessibleFileIds } from "./visibility";

const CONNECTOR_ID = "cfg-visibility";

async function seedConnector(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto("users")
    .values({ id: "admin-visibility", name: "Admin", email: "admin@example.com", auth_role: "admin" })
    .execute();
  await db
    .insertInto("connector_configs")
    .values({
      id: CONNECTOR_ID,
      connector_type: "gmail",
      auth_type: "oauth",
      credentials: "{}",
      created_by: "admin-visibility",
    })
    .execute();
}

async function seedFile(
  db: Kysely<DB>,
  params: { id: string; accessScopeId?: string | null; shareWithEveryone?: 0 | 1; archived?: 0 | 1 },
): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id: params.id,
      connector_config_id: CONNECTOR_ID,
      provider_file_id: params.id,
      file_name: `${params.id}.md`,
      file_type: "email",
      content_category: "document",
      source: "gmail",
      access_scope_id: params.accessScopeId ?? null,
      share_with_everyone: params.shareWithEveryone ?? 0,
      is_archived: params.archived ?? 0,
      synced_at: new Date().toISOString(),
    })
    .execute();
}

describe("filterDirectlyAccessibleFileIds", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedConnector(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  /**
   * This is the direct-visibility contract: entity-share propagation is not
   * consulted here, only the file's own ACL. A file scoped to someone else's
   * email must stay invisible to this reader.
   */
  it("excludes a file whose ACL does not include the reader, even though the mention pipeline surfaced it", async () => {
    await seedFile(db, { id: "file-restricted" });
    await db
      .insertInto("file_access")
      .values({ indexed_file_id: "file-restricted", email: "owner@example.com" })
      .execute();

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-restricted"], ["reader@example.com"]);

    expect(visible.has("file-restricted")).toBe(false);
  });

  it("admits a file the reader is directly on the ACL for", async () => {
    await seedFile(db, { id: "file-shared" });
    await db
      .insertInto("file_access")
      .values({ indexed_file_id: "file-shared", email: "reader@example.com" })
      .execute();

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-shared"], ["reader@example.com"]);

    expect(visible.has("file-shared")).toBe(true);
  });

  it("admits an unrestricted file with no scope and no per-file ACL", async () => {
    await seedFile(db, { id: "file-open" });

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-open"], ["reader@example.com"]);

    expect(visible.has("file-open")).toBe(true);
  });

  it("admits a share_with_everyone file regardless of ACL", async () => {
    await seedFile(db, { id: "file-everyone", shareWithEveryone: 1 });
    await db
      .insertInto("file_access")
      .values({ indexed_file_id: "file-everyone", email: "owner@example.com" })
      .execute();

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-everyone"], ["reader@example.com"]);

    expect(visible.has("file-everyone")).toBe(true);
  });

  it("excludes an archived file even if the ACL would otherwise admit it", async () => {
    await seedFile(db, { id: "file-archived", archived: 1 });
    await db
      .insertInto("file_access")
      .values({ indexed_file_id: "file-archived", email: "reader@example.com" })
      .execute();

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-archived"], ["reader@example.com"]);

    expect(visible.has("file-archived")).toBe(false);
  });

  it("admin read-all bypass still excludes archived files", async () => {
    await seedFile(db, { id: "file-live-admin" });
    await seedFile(db, { id: "file-archived-admin", archived: 1 });

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-live-admin", "file-archived-admin"], undefined);

    expect(visible.has("file-live-admin")).toBe(true);
    expect(visible.has("file-archived-admin")).toBe(false);
  });

  it("admits a file via scope membership", async () => {
    await db
      .insertInto("access_scopes")
      .values({ id: "scope-1", connector_config_id: CONNECTOR_ID, scope_type: "domain", provider_scope_id: "acme.com" })
      .execute();
    await db
      .insertInto("access_scope_members")
      .values({ access_scope_id: "scope-1", email: "reader@example.com" })
      .execute();
    await seedFile(db, { id: "file-scoped", accessScopeId: "scope-1" });

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-scoped"], ["reader@example.com"]);

    expect(visible.has("file-scoped")).toBe(true);
  });

  it("excludes a scoped file when the reader is not a scope member", async () => {
    await db
      .insertInto("access_scopes")
      .values({ id: "scope-2", connector_config_id: CONNECTOR_ID, scope_type: "domain", provider_scope_id: "acme.com" })
      .execute();
    await db
      .insertInto("access_scope_members")
      .values({ access_scope_id: "scope-2", email: "other@example.com" })
      .execute();
    await seedFile(db, { id: "file-scoped-out", accessScopeId: "scope-2" });

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-scoped-out"], ["reader@example.com"]);

    expect(visible.has("file-scoped-out")).toBe(false);
  });
});
