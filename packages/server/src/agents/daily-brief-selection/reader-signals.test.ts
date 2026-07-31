import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb } from "../../test-utils";
import { loadCorroboratedPriorEntityIds, loadReaderSignals } from "./reader-signals";

const CONNECTOR_ID = "cfg-reader-signals";
const NOW = "2026-07-29T00:00:00.000Z";

async function seedConnector(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto("users")
    .values({ id: "admin-rs", name: "Admin", email: "admin@example.com", auth_role: "admin" })
    .execute();
  await db
    .insertInto("connector_configs")
    .values({
      id: CONNECTOR_ID,
      connector_type: "gmail",
      auth_type: "oauth",
      credentials: "{}",
      created_by: "admin-rs",
    })
    .execute();
}

async function seedEntity(
  db: Kysely<DB>,
  params: {
    id: string;
    name: string;
    sourceType: string;
    aliases?: string[];
    metadata?: Record<string, unknown>;
    status?: string;
  },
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
      status: params.status ?? "confirmed",
      hotness: 0,
      created_at: NOW,
      updated_at: NOW,
      ai_brief: null,
    })
    .execute();
}

async function seedFile(db: Kysely<DB>, params: { id: string; sourceUpdatedAt: string }): Promise<void> {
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

describe("loadReaderSignals: alias identity", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("collects the metadata email and alias emails alongside the login email", async () => {
    await seedEntity(db, {
      id: "person-1",
      name: "Priya Rao",
      sourceType: "person",
      aliases: ["priya.rao@work.example.com", "Priya"],
      metadata: { email: "priya@example.com" },
    });

    const signals = await loadReaderSignals({
      db,
      loginEmails: ["priya.login@example.com"],
      personEntityIds: ["person-1"],
    });

    expect(signals.aliasEmails).toEqual(
      expect.arrayContaining(["priya.login@example.com", "priya@example.com", "priya.rao@work.example.com"]),
    );
  });

  it("drops a name alias that ambiguously matches two live people", async () => {
    await seedEntity(db, { id: "person-1", name: "Saurabh Mehta", sourceType: "person", aliases: ["Saurabh"] });
    await seedEntity(db, { id: "person-2", name: "Saurabh Gupta", sourceType: "person", aliases: ["Saurabh"] });

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-1"] });

    expect(signals.nameAliases).not.toContain("saurabh");
  });

  it("keeps an unambiguous name alias for assignee_name matching", async () => {
    await seedEntity(db, { id: "person-1", name: "Priya Rao", sourceType: "person" });

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-1"] });

    expect(signals.nameAliases).toContain("priya rao");
  });

  it("collects an email recorded only in entity_contact_points", async () => {
    await seedEntity(db, { id: "person-1", name: "Priya Rao", sourceType: "person" });
    await db
      .insertInto("entity_contact_points")
      .values({
        id: "cp-1",
        entity_id: "person-1",
        kind: "email",
        value: "priya.secondary@example.com",
        display_value: null,
        label: null,
        source: "test",
        connector_config_id: null,
        created_by_user_id: null,
        verified_at: null,
        last_contacted_at: null,
      })
      .execute();

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-1"] });

    expect(signals.aliasEmails).toContain("priya.secondary@example.com");
  });

  it("does not treat an archived duplicate person as an alias owner", async () => {
    await seedEntity(db, { id: "person-1", name: "Priya Rao", sourceType: "person" });
    await seedEntity(db, { id: "person-old", name: "Priya Rao", sourceType: "person", status: "archived" });

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-1"] });

    expect(signals.nameAliases).toContain("priya rao");
  });

  it("splits engaged_with (customers) from contributes_to/builds/leads (projects)", async () => {
    await seedEntity(db, { id: "person-1", name: "Priya Rao", sourceType: "person" });
    await seedEntity(db, { id: "customer-1", name: "Acme Co", sourceType: "company" });
    await seedEntity(db, { id: "project-1", name: "Migration", sourceType: "project" });
    await db
      .insertInto("entity_relationships")
      .values([
        {
          id: "rel-1",
          source_entity_id: "person-1",
          target_entity_id: "customer-1",
          relationship_type: "engaged_with",
          confidence: "high",
          confidence_score: 1,
          source: "test",
          valid_to: null,
        },
        {
          id: "rel-2",
          source_entity_id: "person-1",
          target_entity_id: "project-1",
          relationship_type: "contributes_to",
          confidence: "high",
          confidence_score: 1,
          source: "test",
          valid_to: null,
        },
      ])
      .execute();

    const signals = await loadReaderSignals({ db, loginEmails: [], personEntityIds: ["person-1"] });

    expect(signals.engagedEntityIds.has("customer-1")).toBe(true);
    expect(signals.contributesEntityIds.has("project-1")).toBe(true);
    expect(signals.engagedEntityIds.has("project-1")).toBe(false);
  });
});

describe("loadCorroboratedPriorEntityIds: customer strict vs project widened", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedConnector(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("corroborates a customer via an attendee fact on the entity's file", async () => {
    await seedEntity(db, { id: "customer-1", name: "Acme Co", sourceType: "company" });
    await seedFile(db, { id: "file-1", sourceUpdatedAt: "2026-07-25T00:00:00.000Z" });
    await seedMention(db, { id: "m-1", entityId: "customer-1", fileId: "file-1" });
    await db
      .insertInto("indexed_file_facts")
      .values({
        id: "fact-1",
        indexed_file_id: "file-1",
        connector_config_id: CONNECTOR_ID,
        created_by_user_id: "admin-rs",
        source: "gmail",
        fact_type: "attendee",
        relation: "attended",
        subject_email: "reader@example.com",
        fact_key: "fact-1-key",
      })
      .execute();

    const corroborated = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["customer-1"],
      aliasEmails: ["reader@example.com"],
      windowEnd: NOW,
    });

    expect(corroborated.has("customer-1")).toBe(true);
  });

  it("does NOT corroborate a customer from a bare co-mention (name-drop, not participation)", async () => {
    await seedEntity(db, { id: "person-1", name: "Reader Person", sourceType: "person" });
    await seedEntity(db, { id: "customer-1", name: "Acme Co", sourceType: "company" });
    await seedFile(db, { id: "file-1", sourceUpdatedAt: "2026-07-25T00:00:00.000Z" });
    await seedMention(db, { id: "m-customer", entityId: "customer-1", fileId: "file-1" });
    await seedMention(db, { id: "m-person", entityId: "person-1", fileId: "file-1" });

    const withoutPersonVariant = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["customer-1"],
      aliasEmails: ["reader@example.com"],
      windowEnd: NOW,
    });

    expect(withoutPersonVariant.has("customer-1")).toBe(false);
  });

  it("DOES corroborate a project via co-mention when personEntityIds (the widened variant) is passed", async () => {
    await seedEntity(db, { id: "person-1", name: "Reader Person", sourceType: "person" });
    await seedEntity(db, { id: "project-1", name: "Migration", sourceType: "project" });
    await seedFile(db, { id: "file-1", sourceUpdatedAt: "2026-07-25T00:00:00.000Z" });
    await seedMention(db, { id: "m-project", entityId: "project-1", fileId: "file-1" });
    await seedMention(db, { id: "m-person", entityId: "person-1", fileId: "file-1" });

    const widened = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["project-1"],
      aliasEmails: ["reader@example.com"],
      windowEnd: NOW,
      personEntityIds: ["person-1"],
    });

    expect(widened.has("project-1")).toBe(true);
  });

  it("corroborates a project via a live open task on the entity assigned to the reader", async () => {
    await seedEntity(db, { id: "person-1", name: "Reader Person", sourceType: "person" });
    await seedEntity(db, { id: "project-1", name: "Migration", sourceType: "project" });
    await db
      .insertInto("tasks")
      .values({
        id: "task-1",
        parent_entity_id: "project-1",
        parent_source_ref: null,
        parent_name: "Migration",
        source: "linear",
        external_ref: null,
        title: "Ship the migration",
        normalized_title: "ship the migration",
        status: "open",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: "person-1",
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: null,
        provenance: "structural",
        source_task_id: "task-1",
        created_by_user_id: null,
        valid_from: NOW,
        valid_to: null,
        created_at: NOW,
      })
      .execute();

    const corroborated = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["project-1"],
      aliasEmails: ["reader@example.com"],
      windowEnd: NOW,
      personEntityIds: ["person-1"],
    });

    expect(corroborated.has("project-1")).toBe(true);
  });

  it("excludes participation older than the 14-day corroboration window", async () => {
    await seedEntity(db, { id: "customer-1", name: "Acme Co", sourceType: "company" });
    await seedFile(db, { id: "file-old", sourceUpdatedAt: "2026-06-01T00:00:00.000Z" });
    await seedMention(db, { id: "m-old", entityId: "customer-1", fileId: "file-old" });
    await db
      .insertInto("indexed_file_facts")
      .values({
        id: "fact-old",
        indexed_file_id: "file-old",
        connector_config_id: CONNECTOR_ID,
        created_by_user_id: "admin-rs",
        source: "gmail",
        fact_type: "attendee",
        relation: "attended",
        subject_email: "reader@example.com",
        fact_key: "fact-old-key",
      })
      .execute();

    const corroborated = await loadCorroboratedPriorEntityIds({
      db,
      entityIds: ["customer-1"],
      aliasEmails: ["reader@example.com"],
      windowEnd: NOW,
    });

    expect(corroborated.has("customer-1")).toBe(false);
  });
});
