import type { Kysely } from "kysely";
import { sql } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../../db/schema";
import { getSharedPgDb } from "../../test-utils";
import { buildEntitySectionItems, selectEntities } from "./entity-selection";
import { MentionLoader, accumulateEntityActivity, loadFileMeta, loadTwoWayGmailFileIds } from "./evidence";
import { loadCorroboratedPriorEntityIds, loadReaderSignals } from "./reader-signals";
import { composeTodos } from "./todos";
import { filterDirectlyAccessibleFileIds } from "./visibility";

/**
 * Proves the selection engine's loaders run against real Postgres, not just
 * SQLite. Covers the two spots that needed dialect fixes during the port: the
 * todos "moved" column (CASE WHEN, not a raw boolean comparison selected as a
 * number) and reader-signal alias emails (metadata parsed in TS, not
 * json_extract). Runs against the worker-shared PGlite instance with
 * per-test BEGIN/ROLLBACK isolation — this suite is data-only.
 */
const CONNECTOR_ID = "cfg-selection-pg";
const NOW = "2026-07-29T00:00:00.000Z";
const WINDOW_START = "2026-07-28T00:00:00.000Z";
const WINDOW_END = NOW;

async function seedBaseline(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto("users")
    .values([
      { id: "admin-pg", name: "Admin", email: "admin@example.com", auth_role: "admin" },
      { id: "tenant-pg", name: "Tenant User", email: "me@tenant.example.com", type: "human", auth_role: "member" },
    ])
    .execute();
  await db
    .insertInto("connector_configs")
    .values({
      id: CONNECTOR_ID,
      connector_type: "gmail",
      auth_type: "oauth",
      credentials: "{}",
      created_by: "admin-pg",
    })
    .execute();
}

async function seedEntity(
  db: Kysely<DB>,
  params: { id: string; name: string; sourceType: string; aliases?: string[]; metadata?: Record<string, unknown> },
): Promise<void> {
  await db
    .insertInto("entities")
    .values({
      id: params.id,
      name: params.name,
      source_type: params.sourceType,
      subtype: null,
      aliases: params.aliases ? JSON.stringify(params.aliases) : null,
      metadata: params.metadata ? JSON.stringify(params.metadata) : null,
      source_ref_id: null,
      status: "confirmed",
      hotness: 0,
      created_at: NOW,
      updated_at: NOW,
      ai_brief: null,
    })
    .execute();
}

async function seedFile(
  db: Kysely<DB>,
  params: { id: string; source: string; sourceUpdatedAt: string },
): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id: params.id,
      connector_config_id: CONNECTOR_ID,
      provider_file_id: params.id,
      file_name: `${params.id}.md`,
      file_type: "message",
      content_category: "document",
      source: params.source,
      source_updated_at: params.sourceUpdatedAt,
      is_archived: 0,
      synced_at: NOW,
    })
    .execute();
}

async function seedMention(db: Kysely<DB>, params: { id: string; entityId: string; fileId: string }): Promise<void> {
  await db
    .insertInto("entity_mentions")
    .values({
      id: params.id,
      entity_id: params.entityId,
      indexed_file_id: params.fileId,
      chunk_index: null,
      context_snippet: null,
      confidence: "EXTRACTED",
      source: "test",
      relation: "mentioned",
      mentioned_at: NOW,
    })
    .execute();
}

describe("daily-brief-selection loaders on Postgres", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    db = await getSharedPgDb();
  }, 30000);

  beforeEach(async () => {
    await sql`BEGIN`.execute(db);
  }, 30000);

  afterEach(async () => {
    await sql`ROLLBACK`.execute(db);
  });

  it("accumulates entity activity, scores it, and selects a section item", async () => {
    await seedBaseline(db);
    await seedEntity(db, { id: "ent-acme", name: "Acme Co", sourceType: "company" });
    await seedFile(db, { id: "file-acme", source: "gmail", sourceUpdatedAt: "2026-07-28T12:00:00.000Z" });
    await seedMention(db, { id: "m-acme", entityId: "ent-acme", fileId: "file-acme" });
    await db.insertInto("file_access").values({ indexed_file_id: "file-acme", email: "reader@example.com" }).execute();

    const loader = new MentionLoader(db);
    const activities = await accumulateEntityActivity({
      db,
      loader,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      contentUserEmails: ["reader@example.com"],
      visibleFileCache: new Map(),
      cacheKey: "reader@example.com",
    });

    expect(activities.has("ent-acme")).toBe(true);
    const activity = activities.get("ent-acme");
    if (!activity) throw new Error("expected activity");

    const selection = selectEntities({
      sectionKey: "customer_updates",
      activities: [activity],
      carried: new Map(),
      cap: 5,
      windowStartMs: Date.parse(WINDOW_START),
      windowEndMs: Date.parse(WINDOW_END),
      affinityFor: () => ({ personallyTouched: false, signals: [], touchedFileCount: 0 }),
    });
    expect(selection.items).toHaveLength(1);

    const fileMeta = await loadFileMeta(db, ["file-acme"]);
    const items = buildEntitySectionItems({ sectionKey: "customer_updates", candidates: selection.items, fileMeta });
    expect(items[0].identityId).toBe("ent-acme");
    expect(items[0].evidence[0].fileId).toBe("file-acme");
  });

  it("filters directly accessible files by ACL, not entity-share propagation", async () => {
    await seedBaseline(db);
    await seedFile(db, { id: "file-restricted", source: "gmail", sourceUpdatedAt: NOW });
    await db
      .insertInto("file_access")
      .values({ indexed_file_id: "file-restricted", email: "owner@example.com" })
      .execute();

    const visible = await filterDirectlyAccessibleFileIds(db, ["file-restricted"], ["reader@example.com"]);
    expect(visible.has("file-restricted")).toBe(false);
  });

  it("resolves reader alias emails from entity metadata without SQLite's json_extract", async () => {
    await seedBaseline(db);
    await seedEntity(db, {
      id: "person-pg",
      name: "Priya Rao",
      sourceType: "person",
      metadata: { email: "priya@example.com" },
    });

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-pg"] });
    expect(signals.aliasEmails).toContain("priya@example.com");
  });

  it("corroborates a project via co-mention under the widened variant", async () => {
    await seedBaseline(db);
    await seedEntity(db, { id: "person-pg", name: "Reader Person", sourceType: "person" });
    await seedEntity(db, { id: "project-pg", name: "Migration", sourceType: "project" });
    await seedFile(db, { id: "file-pg", source: "linear", sourceUpdatedAt: "2026-07-25T00:00:00.000Z" });
    await seedMention(db, { id: "m-project", entityId: "project-pg", fileId: "file-pg" });
    await seedMention(db, { id: "m-person", entityId: "person-pg", fileId: "file-pg" });

    const corroborated = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["project-pg"],
      aliasEmails: ["reader@example.com"],
      windowEnd: WINDOW_END,
      personEntityIds: ["person-pg"],
    });
    expect(corroborated.has("project-pg")).toBe(true);
  });

  it("gates gmail evidence behind the two-way outbound check", async () => {
    await seedBaseline(db);
    await seedFile(db, { id: "file-inbound", source: "gmail", sourceUpdatedAt: NOW });
    await db
      .insertInto("email_message_envelopes")
      .values({
        indexed_file_id: "file-inbound",
        connector_config_id: CONNECTOR_ID,
        provider_file_id: "file-inbound",
        provider_message_id: "file-inbound",
        thread_id: "thread-pg",
        subject: "hello",
        sent_at: NOW,
        from_json: JSON.stringify({ email: "customer@acme.com" }),
        to_json: "[]",
        cc_json: "[]",
        owner_email: null,
        provider_url: null,
      })
      .execute();

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-inbound"]);
    expect(twoWay.has("file-inbound")).toBe(false);
  });

  /**
   * Structural tasks always carry evidence in production; seeds one dated
   * before WINDOW_START (not `updatedAt`) so the visible-evidence gate is
   * satisfied without also flipping the task into the "moved" bucket ahead
   * of the bucket assignment under test. contentUserEmails: undefined in
   * these tests is admin bypass, so no file_access grant is needed.
   */
  async function seedTask(
    db: Kysely<DB>,
    params: { id: string; updatedAt: string; dueAt?: string | null },
  ): Promise<void> {
    await db
      .insertInto("tasks")
      .values({
        id: params.id,
        parent_entity_id: null,
        parent_source_ref: null,
        parent_name: null,
        source: "linear",
        external_ref: null,
        title: "Ship the release",
        normalized_title: "ship the release",
        status: "open",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: "person-pg",
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: params.dueAt ?? null,
        provenance: "structural",
        source_task_id: params.id,
        created_by_user_id: null,
        updated_at: params.updatedAt,
        status_changed_at: null,
        valid_from: NOW,
        valid_to: null,
        created_at: WINDOW_START,
      })
      .execute();
    const fileId = `${params.id}-evidence-file`;
    await seedFile(db, { id: fileId, source: "linear", sourceUpdatedAt: "2026-07-27T18:00:00.000Z" });
    await db.insertInto("task_evidence").values({ task_id: params.id, kind: "file", ref_id: fileId }).execute();
  }

  it("composes a todos section: a real task_activity_events row in-window is 'moved'", async () => {
    await seedBaseline(db);
    await seedEntity(db, { id: "person-pg", name: "Reader Person", sourceType: "person" });
    await seedTask(db, { id: "task-pg", updatedAt: "2026-07-28T18:00:00.000Z" });
    await db
      .insertInto("task_activity_events")
      .values({
        id: "event-pg",
        task_id: "task-pg",
        event_kind: "status_changed",
        actor_type: "user",
        actor_user_id: "tenant-pg",
        actor_key: null,
        surface: "web",
        source_agent_output_id: null,
        changes_json: null,
        evidence_json: null,
        dedupe_key: "event-pg",
        occurred_at: "2026-07-28T18:00:00.000Z",
      })
      .execute();

    const composed = await composeTodos({
      db,
      cap: 5,
      userId: "tenant-pg",
      assigneeEntityIds: ["person-pg"],
      nameAliases: [],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      timezone: "UTC",
      contentUserEmails: undefined,
    });

    expect(composed.items).toHaveLength(1);
    expect(composed.items[0].reason).toBe("moved");
  });

  /**
   * updated_at falls inside the window (simulating a bulk re-extraction
   * sweep), but there is no task_activity_events row and no in-window task
   * evidence, so this must NOT be classified as "moved" - it falls through
   * to the plain backlog bucket instead. The fix under test is the bucket
   * assignment, not whether updated_at is later used as a recency fallback
   * for bucketing.
   */
  it("does NOT mark a task 'moved' from updated_at alone (bulk re-extraction stamp, not real movement)", async () => {
    await seedBaseline(db);
    await seedEntity(db, { id: "person-pg", name: "Reader Person", sourceType: "person" });
    await seedTask(db, { id: "task-pg", updatedAt: "2026-07-28T18:00:00.000Z" });

    const composed = await composeTodos({
      db,
      cap: 5,
      userId: "tenant-pg",
      assigneeEntityIds: ["person-pg"],
      nameAliases: [],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      timezone: "UTC",
      contentUserEmails: undefined,
    });

    expect(composed.items).toHaveLength(1);
    expect(composed.items[0].reason).toBe("backlog");
  });
});
