import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEntityRepository } from "../db/repositories/entities";
import { createEntityDomainsRepository } from "../db/repositories/entity-domains";
import { createIndexedFileFactRepository, upsertLlmTaskFact } from "../db/repositories/indexed-file-facts";
import type { DB } from "../db/schema";
import { createTestDb } from "../test-utils";
import { emitFactsForSyncedItem } from "./sync-facts";
import type { Connector, ConnectorCredentials, SyncedItem } from "./types";

const testConnector: Connector = {
  type: "google_drive",
  perUserAuth: true,
  requiresOAuthClientSetup: true,
  promotableFileTypes: [],
  async validateCredentials(_credentials: ConnectorCredentials): Promise<void> {},
  async *sync(): AsyncGenerator<SyncedItem> {},
  async getCursor(): Promise<string | null> {
    return null;
  },
};

const baseItem: SyncedItem = {
  providerFileId: "email-1",
  providerUrl: "https://mail.example/email-1",
  fileName: "Email",
  fileType: "email_message",
  contentCategory: "document",
  content: "Subject: Hello",
  sourcePath: null,
  contentHash: "hash-1",
  sourceCreatedAt: null,
  sourceUpdatedAt: null,
};

describe("emitFactsForSyncedItem", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedIndexedFile(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("emits contact point facts from synced items", async () => {
    const factRepo = createIndexedFileFactRepository(db);

    await emitFactsForSyncedItem({
      factRepo,
      connector: testConnector,
      connectorType: "google_drive",
      factContext: {
        connectorConfigId: "connector-1",
        createdByUserId: "user-1",
        lastSeenSyncRunId: "run-1",
      },
      indexedFileId: "file-1",
      item: {
        ...baseItem,
        contactPoints: [
          {
            subjectName: "Simran Suri",
            subjectEmail: "simran@example.com",
            subjectSource: "google_drive",
            subjectSourceId: "email-1:simran@example.com",
            kind: "email",
            value: "simran@example.com",
            source: "google_drive",
          },
        ],
      },
    });

    const fact = await db.selectFrom("indexed_file_facts").selectAll().executeTakeFirstOrThrow();
    expect(fact).toMatchObject({
      indexed_file_id: "file-1",
      connector_config_id: "connector-1",
      source: "google_drive",
      fact_type: "contact_point",
      relation: "contactable",
      subject_name: "Simran Suri",
      subject_email: "simran@example.com",
      subject_source: "google_drive",
      subject_source_id: "email-1:simran@example.com",
    });
    expect(JSON.parse(fact.raw ?? "{}").contactPoint.value).toBe("simran@example.com");
  });

  it("emits email correspondents without attendee or author facts when opted in", async () => {
    const factRepo = createIndexedFileFactRepository(db);

    await emitFactsForSyncedItem({
      factRepo,
      connector: testConnector,
      connectorType: "google_drive",
      factContext: {
        connectorConfigId: "connector-1",
        createdByUserId: "user-1",
        lastSeenSyncRunId: "run-1",
      },
      item: {
        ...baseItem,
        authorEmail: "jane.doe@example.com",
        attendees: [{ email: "bob.smith@example.com" }, { name: "Alice Sender", email: "alice@example.com" }],
      },
      indexedFileId: "file-1",
      emitCorrespondentFacts: true,
    });

    const rows = await db
      .selectFrom("indexed_file_facts")
      .select(["fact_type", "relation", "subject_name", "subject_email", "subject_source_id"])
      .orderBy("subject_email")
      .execute();

    expect(rows).toEqual([
      {
        fact_type: "correspondent",
        relation: "corresponded",
        subject_name: "Alice Sender",
        subject_email: "alice@example.com",
        subject_source_id: "email-1:alice@example.com",
      },
      {
        fact_type: "correspondent",
        relation: "corresponded",
        subject_name: "Bob Smith",
        subject_email: "bob.smith@example.com",
        subject_source_id: "email-1:bob.smith@example.com",
      },
      {
        fact_type: "correspondent",
        relation: "corresponded",
        subject_name: "Jane Doe",
        subject_email: "jane.doe@example.com",
        subject_source_id: "email-1:jane.doe@example.com",
      },
    ]);
  });

  it("derives attendee names from email-only participants", async () => {
    const factRepo = createIndexedFileFactRepository(db);

    await emitFactsForSyncedItem({
      factRepo,
      connector: testConnector,
      connectorType: "google_drive",
      factContext: {
        connectorConfigId: "connector-1",
        createdByUserId: "user-1",
        lastSeenSyncRunId: "run-1",
      },
      item: {
        ...baseItem,
        attendees: [{ email: "email.only@example.com" }, { name: "Named Attendee", email: "named@example.com" }],
      },
      indexedFileId: "file-1",
    });

    const rows = await db
      .selectFrom("indexed_file_facts")
      .select(["fact_type", "relation", "subject_name", "subject_email"])
      .orderBy("subject_email")
      .execute();

    expect(rows).toEqual([
      {
        fact_type: "attendee",
        relation: "attended",
        subject_name: "Email Only",
        subject_email: "email.only@example.com",
      },
      {
        fact_type: "attendee",
        relation: "attended",
        subject_name: "Named Attendee",
        subject_email: "named@example.com",
      },
    ]);
  });

  it("leaves legacy LLM task facts untouched until the file content refreshes", async () => {
    const factRepo = createIndexedFileFactRepository(db);
    await upsertLlmTaskFact(db, {
      indexedFileId: "file-1",
      connectorConfigId: "connector-1",
      createdByUserId: "user-1",
      lastSeenSyncRunId: "run-1",
      contentHash: "hash-1",
      source: "google_drive",
      candidate: {
        title: "Ship Slack capture",
        owner: { name: "Jane Doe" },
        hasOwnerVerbObject: true,
      },
      corroborationKey: "ship-slack-capture",
      evidence: { fileIds: ["file-1"], entityIds: [] },
      promptVersion: "llm-task-v1",
    });

    await emitFactsForSyncedItem({
      db,
      factRepo,
      connector: testConnector,
      connectorType: "google_drive",
      factContext: {
        connectorConfigId: "connector-1",
        createdByUserId: "user-1",
        lastSeenSyncRunId: "run-2",
      },
      item: baseItem,
      indexedFileId: "file-1",
      contentChanged: false,
    });

    const fact = await db
      .selectFrom("indexed_file_facts")
      .select(["last_seen_sync_run_id", "deleted_at"])
      .where("fact_type", "=", "llm_task")
      .executeTakeFirstOrThrow();
    expect(fact).toEqual({ last_seen_sync_run_id: "run-1", deleted_at: null });
  });

  it("retires chat attendee facts and rebuilds mentions when a sender identity changes", async () => {
    const factRepo = createIndexedFileFactRepository(db);
    const emit = (attendees: Array<{ name: string; email: string }>) =>
      emitFactsForSyncedItem({
        db,
        factRepo,
        connector: testConnector,
        connectorType: "slack",
        factContext: {
          connectorConfigId: "connector-1",
          createdByUserId: "user-1",
          lastSeenSyncRunId: "run-1",
        },
        item: { ...baseItem, attendees },
        indexedFileId: "file-1",
        contentChanged: false,
      });

    await emit([{ name: "Old Identity", email: "old@example.com" }]);
    await db
      .updateTable("indexed_file_facts")
      .set({ materialized_at: new Date().toISOString() })
      .where("fact_type", "=", "attendee")
      .execute();
    const entityRepo = createEntityRepository(db);
    const oldEntity = await entityRepo.upsertPersonEntity({
      name: "Old Identity",
      email: "old@example.com",
      subtype: "external",
      source: "slack",
      sourceId: "old-identity",
    });
    await db
      .insertInto("entity_mentions")
      .values({
        id: "mention-old",
        entity_id: oldEntity.id,
        indexed_file_id: "file-1",
        confidence: "EXTRACTED",
        source: "slack_attendee",
        relation: "attended",
        mentioned_at: new Date().toISOString(),
      })
      .execute();
    const oldCompany = await entityRepo.upsertEntity({
      name: "Old Company",
      sourceType: "company",
      subtype: "external",
      status: "confirmed",
    });
    const domainsRepo = createEntityDomainsRepository(db);
    const relationshipId = await domainsRepo.upsertWorksAt({
      personEntityId: oldEntity.id,
      companyEntityId: oldCompany.id,
      confidence: "INFERRED",
      confidenceScore: 0.9,
      source: "email_domain",
    });
    await domainsRepo.addEvidence({
      relationshipId,
      indexedFileId: "file-1",
      note: "email_domain:example.com",
    });
    const sharedCompany = await entityRepo.upsertEntity({
      name: "Shared Corp",
      sourceType: "company",
      subtype: "external",
      status: "confirmed",
    });
    const sharedRelationshipId = await domainsRepo.upsertWorksAt({
      personEntityId: oldEntity.id,
      companyEntityId: sharedCompany.id,
      confidence: "INFERRED",
      confidenceScore: 0.9,
      source: "email_domain",
    });
    await db
      .insertInto("entity_mentions")
      .values({
        id: "mention-old-company",
        entity_id: oldCompany.id,
        indexed_file_id: "file-1",
        confidence: "INFERRED",
        source: "email_domain",
        relation: "mentioned",
        mentioned_at: new Date().toISOString(),
      })
      .execute();
    await db
      .insertInto("indexed_files")
      .values({
        id: "file-2",
        connector_config_id: "connector-1",
        provider_file_id: "file-2",
        file_name: "file-2",
        file_type: "meeting_transcript",
        content_category: "document",
        source: "fireflies",
        synced_at: new Date().toISOString(),
      })
      .execute();
    await domainsRepo.addEvidence({
      relationshipId: sharedRelationshipId,
      indexedFileId: "file-1",
      note: "domain_promotion:shared.com",
    });
    await domainsRepo.addEvidence({
      relationshipId: sharedRelationshipId,
      indexedFileId: "file-2",
      note: "email_domain:shared.com",
    });
    await domainsRepo.upsertDomainObservation({
      domain: "onlyhere.com",
      proposedCompanyName: "Onlyhere",
      observedPersonEntityId: oldEntity.id,
      evidenceFileId: "file-1",
    });
    await domainsRepo.upsertDomainObservation({
      domain: "shared.com",
      proposedCompanyName: "Shared",
      observedPersonEntityId: oldEntity.id,
      evidenceFileId: "file-1",
    });
    await domainsRepo.upsertDomainObservation({
      domain: "shared.com",
      proposedCompanyName: "Shared",
      observedPersonEntityId: oldEntity.id,
      evidenceFileId: "file-2",
    });
    await db
      .insertInto("entity_mentions")
      .values({
        id: "mention-old-file-2",
        entity_id: oldEntity.id,
        indexed_file_id: "file-2",
        confidence: "EXTRACTED",
        source: "fireflies_attendee",
        relation: "attended",
        mentioned_at: new Date().toISOString(),
      })
      .execute();
    await factRepo.upsertFact({
      connectorConfigId: "connector-1",
      createdByUserId: "user-1",
      lastSeenSyncRunId: "run-1",
      indexedFileId: "file-2",
      contentHash: "hash-file-2",
      source: "fireflies",
      factType: "attendee",
      relation: "attended",
      subjectName: "Old Identity",
      subjectEmail: "old@example.com",
      subjectSource: "fireflies",
      subjectSourceId: "file-2:old@example.com",
      contextSnippet: "Attended file-2",
      raw: { providerFileId: "file-2", attendee: { name: "Old Identity", email: "old@example.com" } },
    });
    const chatOnlyEntity = await entityRepo.upsertPersonEntity({
      name: "Chat Only",
      email: "chatonly@shared.com",
      subtype: "external",
      source: "slack",
      sourceId: "chat-only",
    });
    await db
      .insertInto("entity_mentions")
      .values({
        id: "mention-chat-only",
        entity_id: chatOnlyEntity.id,
        indexed_file_id: "file-1",
        confidence: "EXTRACTED",
        source: "slack_attendee",
        relation: "attended",
        mentioned_at: new Date().toISOString(),
      })
      .execute();
    await db
      .insertInto("entity_mentions")
      .values({
        id: "mention-chat-only-llm",
        entity_id: chatOnlyEntity.id,
        indexed_file_id: "file-2",
        confidence: "INFERRED",
        source: "llm_extraction",
        relation: "mentioned",
        mentioned_at: new Date().toISOString(),
      })
      .execute();
    await domainsRepo.upsertDomainObservation({
      domain: "shared.com",
      proposedCompanyName: "Shared",
      observedPersonEntityId: chatOnlyEntity.id,
      evidenceFileId: "file-1",
    });
    await factRepo.upsertFact({
      indexedFileId: "file-1",
      connectorConfigId: "connector-1",
      createdByUserId: "user-1",
      contentHash: "hash-1",
      source: "llm_extraction",
      factType: "llm_extracted",
      relation: "mentioned",
      subjectName: "Shared Corp",
      subjectSource: "llm_extraction",
      subjectSourceId: "file-1:hash-1:v1:Shared Corp",
      raw: {
        contentHash: "hash-1",
        promptVersion: "v1",
        model: "gemini",
        mention: "Shared Corp",
        type: "company",
        variations: [],
        confidence: 0.9,
      },
    });
    await db
      .updateTable("indexed_file_facts")
      .set({ materialized_at: new Date().toISOString(), materialization_attempts: 2 })
      .where("fact_type", "=", "llm_extracted")
      .execute();

    await emit([{ name: "New Identity", email: "new@example.com" }]);

    const facts = await db
      .selectFrom("indexed_file_facts")
      .select(["indexed_file_id", "subject_email", "deleted_at", "materialized_at"])
      .where("fact_type", "=", "attendee")
      .orderBy("subject_email", "asc")
      .orderBy("indexed_file_id", "asc")
      .execute();
    expect(facts.map((f) => [f.indexed_file_id, f.subject_email, f.deleted_at !== null, f.materialized_at])).toEqual([
      ["file-1", "new@example.com", false, null],
      ["file-1", "old@example.com", true, null],
      ["file-2", "old@example.com", false, null],
    ]);
    const llmFact = await db
      .selectFrom("indexed_file_facts")
      .select(["materialized_at", "materialization_attempts"])
      .where("fact_type", "=", "llm_extracted")
      .executeTakeFirstOrThrow();
    expect(llmFact).toEqual({ materialized_at: null, materialization_attempts: 0 });
    await expect(
      db.selectFrom("entity_mentions").select("id").where("source", "=", "slack_attendee").execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("entity_mentions").select("id").where("source", "=", "email_domain").execute(),
    ).resolves.toEqual([]);
    const remainingEvidence = await db
      .selectFrom("entity_relationship_evidence")
      .select(["relationship_id", "indexed_file_id"])
      .execute();
    expect(remainingEvidence).toEqual([{ relationship_id: sharedRelationshipId, indexed_file_id: "file-2" }]);
    const relationships = await db.selectFrom("entity_relationships").select("id").execute();
    expect(relationships.map((row) => row.id)).toEqual([sharedRelationshipId]);
    const observations = await db
      .selectFrom("entity_candidates")
      .select(["domain", "evidence_file_ids", "observed_person_entity_ids", "observed_person_file_pairs", "seen_count"])
      .where("type", "=", "domain_observation")
      .execute();
    expect(
      observations.map((row) => [
        row.domain,
        row.evidence_file_ids,
        row.observed_person_entity_ids,
        row.observed_person_file_pairs,
        row.seen_count,
      ]),
    ).toEqual([
      [
        "shared.com",
        JSON.stringify(["file-2"]),
        JSON.stringify([oldEntity.id]),
        JSON.stringify([[oldEntity.id, "file-2"]]),
        1,
      ],
    ]);
  });

  it("leaves attendee facts of snapshot connectors alone when identities shift", async () => {
    const factRepo = createIndexedFileFactRepository(db);
    const emit = (attendees: Array<{ name: string; email: string }>) =>
      emitFactsForSyncedItem({
        db,
        factRepo,
        connector: testConnector,
        connectorType: "fireflies",
        factContext: {
          connectorConfigId: "connector-1",
          createdByUserId: "user-1",
          lastSeenSyncRunId: "run-1",
        },
        item: { ...baseItem, attendees },
        indexedFileId: "file-1",
        contentChanged: false,
      });

    await emit([{ name: "Old Identity", email: "old@example.com" }]);
    await emit([{ name: "New Identity", email: "new@example.com" }]);

    const facts = await db
      .selectFrom("indexed_file_facts")
      .select(["subject_email", "deleted_at"])
      .where("fact_type", "=", "attendee")
      .execute();
    expect(facts.every((f) => f.deleted_at === null)).toBe(true);
    expect(facts).toHaveLength(2);
  });
});

async function seedIndexedFile(db: Kysely<DB>): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insertInto("users")
    .values({
      id: "user-1",
      name: "Admin",
      email: "admin@example.com",
      email_verified_at: now,
      password_hash: "hash",
      auth_role: "admin",
    })
    .execute();
  await db
    .insertInto("connector_configs")
    .values({
      id: "connector-1",
      connector_type: "google_drive",
      auth_type: "oauth",
      credentials: "{}",
      created_by: "user-1",
    })
    .execute();
  await db
    .insertInto("indexed_files")
    .values({
      id: "file-1",
      connector_config_id: "connector-1",
      provider_file_id: "email-1",
      file_name: "Email",
      file_type: "email_message",
      content_category: "document",
      source: "google_drive",
      content_hash: "hash-1",
      synced_at: now,
    })
    .execute();
}
