import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { createConnectorRepository } from "../db/repositories/connectors";
import type { DB } from "../db/schema";
import { createTestDb } from "../test-utils";
import { getSyncIdentity, syncIdentityKey } from "./sync-identity";
import { loadExistingContentHashes, processSyncedItem } from "./sync-item";
import type { SyncedItem } from "./types";

describe("loadExistingContentHashes config scoping", () => {
  let db: Kysely<DB> | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  async function insertConfig(id: string, connectorType: string): Promise<void> {
    await db
      ?.insertInto("connector_configs")
      .values({
        id,
        connector_type: connectorType,
        auth_type: "oauth",
        credentials: "{}",
        created_by: "owner",
      })
      .execute();
  }

  async function insertFile(row: {
    id: string;
    connectorConfigId: string;
    source: string;
    providerFileId: string;
    providerMessageId: string | null;
  }): Promise<void> {
    const now = new Date().toISOString();
    await db
      ?.insertInto("indexed_files")
      .values({
        id: row.id,
        connector_config_id: row.connectorConfigId,
        provider_file_id: row.providerFileId,
        provider_message_id: row.providerMessageId,
        source: row.source,
        file_name: row.id,
        file_type: "doc",
        content_category: "document",
        content_hash: `hash-${row.id}`,
        synced_at: now,
        source_updated_at: now,
      })
      .execute();
  }

  it("excludes another config's message-keyed rows from the map", async () => {
    db = await createTestDb();
    await insertConfig("cfg-a", "outlook");
    await insertConfig("cfg-b", "outlook");
    await insertFile({
      id: "file-a",
      connectorConfigId: "cfg-a",
      source: "outlook",
      providerFileId: "graph-a",
      providerMessageId: "<msg-a@example.com>",
    });
    await insertFile({
      id: "file-b",
      connectorConfigId: "cfg-b",
      source: "outlook",
      providerFileId: "graph-b",
      providerMessageId: "<msg-b@example.com>",
    });

    const map = await loadExistingContentHashes(db, "outlook", "cfg-b");

    const ownKey = syncIdentityKey(
      getSyncIdentity({
        connectorConfigId: "cfg-b",
        connectorType: "outlook",
        providerFileId: "graph-b",
        providerMessageId: "<msg-b@example.com>",
      }),
    );
    const otherKey = syncIdentityKey(
      getSyncIdentity({
        connectorConfigId: "cfg-a",
        connectorType: "outlook",
        providerFileId: "graph-a",
        providerMessageId: "<msg-a@example.com>",
      }),
    );
    expect(map.get(ownKey)?.id).toBe("file-b");
    expect(map.has(otherKey)).toBe(false);
  });

  it("retains another config's globally-deduped provider_file_id rows for cross-config dedup", async () => {
    db = await createTestDb();
    await insertConfig("cfg-a", "google_drive");
    await insertConfig("cfg-b", "google_drive");
    await insertFile({
      id: "file-shared",
      connectorConfigId: "cfg-a",
      source: "google_drive",
      providerFileId: "shared-pf",
      providerMessageId: null,
    });

    const map = await loadExistingContentHashes(db, "google_drive", "cfg-b");

    const sharedKey = syncIdentityKey(
      getSyncIdentity({
        connectorConfigId: "cfg-b",
        connectorType: "google_drive",
        providerFileId: "shared-pf",
        providerMessageId: null,
      }),
    );
    expect(map.get(sharedKey)?.id).toBe("file-shared");
  });
});

describe("processSyncedItem access", () => {
  let db: Kysely<DB> | undefined;

  afterEach(async () => {
    await db?.destroy();
    db = undefined;
  });

  function sliceItem(overrides: Partial<SyncedItem> = {}): SyncedItem {
    return {
      providerFileId: "slice-1",
      providerUrl: null,
      fileName: "Slack: #private",
      fileType: "slack_conversation_slice",
      contentCategory: "document",
      content: "Channel: #private\n\ntranscript",
      sourcePath: "slack://slice/slice-1",
      contentHash: "hash-slice-1",
      sourceCreatedAt: "2026-07-30T09:00:00.000Z",
      sourceUpdatedAt: "2026-07-30T10:00:00.000Z",
      accessScope: {
        scopeType: "slack_channel",
        providerScopeId: "C1",
        label: "#private",
        memberEmails: ["teammate@example.com"],
      },
      accessEmails: ["teammate@example.com", "counterpart@client.com"],
      ...overrides,
    } as SyncedItem;
  }

  async function seed(): Promise<Kysely<DB>> {
    const created = await createTestDb();
    await created.insertInto("users").values({ id: "owner", name: "Owner", email: "owner@example.com" }).execute();
    await created
      .insertInto("connector_configs")
      .values({
        id: "cfg-slack",
        connector_type: "slack",
        auth_type: "system",
        credentials: "{}",
        created_by: "owner",
      })
      .execute();
    return created;
  }

  it("writes both the access scope and the per-file membership emails", async () => {
    db = await seed();
    const repo = createConnectorRepository(db);

    const result = await processSyncedItem({
      db,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem(),
      existingHashes: new Map(),
    });

    const file = await db
      .selectFrom("indexed_files")
      .select("access_scope_id")
      .where("id", "=", result.kind === "skipped_empty" ? "" : result.indexedFileId)
      .executeTakeFirstOrThrow();
    expect(file.access_scope_id).not.toBeNull();

    const access = await db
      .selectFrom("file_access")
      .select("email")
      .where("indexed_file_id", "=", result.kind === "skipped_empty" ? "" : result.indexedFileId)
      .orderBy("email", "asc")
      .execute();
    expect(access.map((row) => row.email)).toEqual(["counterpart@client.com", "teammate@example.com"]);
  });

  it("revokes all rows on an explicit empty membership record and leaves rows alone when absent", async () => {
    const database = await seed();
    db = database;
    const repo = createConnectorRepository(database);

    const first = await processSyncedItem({
      db: database,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem(),
      existingHashes: new Map(),
    });
    const indexedFileId = first.kind === "skipped_empty" ? "" : first.indexedFileId;
    const rowsFor = () =>
      database.selectFrom("file_access").select("email").where("indexed_file_id", "=", indexedFileId).execute();
    expect((await rowsFor()).length).toBe(2);

    await processSyncedItem({
      db: database,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem({ accessEmails: undefined }),
      existingHashes: await loadExistingContentHashes(database, "slack", "cfg-slack"),
    });
    expect((await rowsFor()).length).toBe(2);

    await processSyncedItem({
      db: database,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem({ accessEmails: null }),
      existingHashes: await loadExistingContentHashes(database, "slack", "cfg-slack"),
    });
    expect((await rowsFor()).length).toBe(2);

    await processSyncedItem({
      db: database,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem({ accessEmails: [] }),
      existingHashes: await loadExistingContentHashes(database, "slack", "cfg-slack"),
    });
    expect(await rowsFor()).toEqual([]);
  });

  it("refreshes membership on re-emission of unchanged content", async () => {
    db = await seed();
    const repo = createConnectorRepository(db);

    const first = await processSyncedItem({
      db,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem(),
      existingHashes: new Map(),
    });
    const indexedFileId = first.kind === "skipped_empty" ? "" : first.indexedFileId;

    await processSyncedItem({
      db,
      repo,
      connectorConfigId: "cfg-slack",
      connectorType: "slack",
      item: sliceItem({ accessEmails: ["teammate@example.com"] }),
      existingHashes: await loadExistingContentHashes(db, "slack", "cfg-slack"),
    });

    const access = await db
      .selectFrom("file_access")
      .select("email")
      .where("indexed_file_id", "=", indexedFileId)
      .execute();
    expect(access.map((row) => row.email)).toEqual(["teammate@example.com"]);
  });
});
