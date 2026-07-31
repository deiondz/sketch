/**
 * Chat parity: an llm_extracted fact on a Slack or WhatsApp slice must mint its
 * entity_mentions row whenever the name resolves to a live confirmed entity,
 * and must stay OPEN (materialized_at NULL) whenever it could resolve later.
 * Entity creation from chat evidence stays gated.
 */
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SLACK_CONVERSATION_SLICE_FILE_TYPE, WHATSAPP_CONVERSATION_SLICE_FILE_TYPE } from "../connectors/types";
import { createEntityRepository } from "../db/repositories/entities";
import { createEntityReviewRepo } from "../db/repositories/entity-review";
import { createIndexedFileFactRepository } from "../db/repositories/indexed-file-facts";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { materializeUnmaterializedFacts } from "./materialize";
import type { ProposeEntityType } from "./propose";
import { confirmReview } from "./resolve";

const USER_ID = "chat-parity-user";
const CONNECTOR_ID = "chat-parity-connector";
const BIRTH_GATE_TYPES: Set<ProposeEntityType> = new Set(["project", "product", "team"]);
const LIVE_GATE_TYPES: Set<ProposeEntityType> = new Set(["product", "project", "team"]);

async function seedCorpus(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto("users")
    .values({ id: USER_ID, name: "Owner", email: "owner@example.com", auth_role: "admin" })
    .execute();
  await db
    .insertInto("connector_configs")
    .values({
      id: CONNECTOR_ID,
      connector_type: "slack",
      auth_type: "system",
      credentials: "{}",
      created_by: USER_ID,
    })
    .execute();
}

async function seedSliceFile(db: Kysely<DB>, id: string, platform: "slack" | "whatsapp" = "slack"): Promise<void> {
  await seedFile(db, id, {
    source: platform,
    fileType: platform === "slack" ? SLACK_CONVERSATION_SLICE_FILE_TYPE : WHATSAPP_CONVERSATION_SLICE_FILE_TYPE,
  });
}

async function seedFile(db: Kysely<DB>, id: string, opts: { source: string; fileType: string }): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id,
      connector_config_id: CONNECTOR_ID,
      provider_file_id: id,
      file_name: id,
      file_type: opts.fileType,
      content_category: "document",
      source: opts.source,
      content_hash: `hash-${id}`,
      is_archived: 0,
      synced_at: "2026-07-30T12:00:00.000Z",
    })
    .execute();
}

async function seedMention(db: Kysely<DB>, fileId: string, name: string, type: string): Promise<void> {
  await createIndexedFileFactRepository(db).upsertFact({
    indexedFileId: fileId,
    connectorConfigId: CONNECTOR_ID,
    createdByUserId: USER_ID,
    contentHash: `hash-${fileId}`,
    source: "llm_extraction",
    factType: "llm_extracted",
    relation: "mentioned",
    subjectName: name,
    subjectSource: "llm_extraction",
    subjectSourceId: `${fileId}:${name}`,
    raw: {
      contentHash: `hash-${fileId}`,
      promptVersion: "llm-extraction-v8",
      model: "gemini",
      mention: name,
      type,
      variations: [],
    },
  });
}

function sweep(db: Kysely<DB>) {
  return materializeUnmaterializedFacts(db, createTestLogger(), {
    llmPromotionThreshold: 1,
    birthGateTypes: BIRTH_GATE_TYPES,
    birthGateLiveTypes: LIVE_GATE_TYPES,
    birthGateDryRun: false,
  });
}

async function mentionsFor(db: Kysely<DB>, entityId: string) {
  return db
    .selectFrom("entity_mentions")
    .select(["indexed_file_id", "confidence", "relation", "source"])
    .where("entity_id", "=", entityId)
    .orderBy("indexed_file_id", "asc")
    .execute();
}

async function factState(db: Kysely<DB>, fileId: string) {
  return db
    .selectFrom("indexed_file_facts")
    .select(["materialized_at"])
    .where("indexed_file_id", "=", fileId)
    .where("fact_type", "=", "llm_extracted")
    .executeTakeFirstOrThrow();
}

describe("chat-slice llm mentions", () => {
  let db!: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedCorpus(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it.each([
    { type: "company", name: "Arco Holdings" },
    { type: "tool", name: "Metabase" },
    { type: "product", name: "Arco App" },
    { type: "team", name: "Platform Team" },
  ])("mints an INFERRED mention for an existing confirmed $type", async ({ type, name }) => {
    const existing = await createEntityRepository(db).upsertEntity({
      name,
      sourceType: type,
      subtype: "external",
      status: "confirmed",
      provenanceTier: "declared",
    });
    await seedSliceFile(db, "slice-1");
    await seedMention(db, "slice-1", name, type);

    await sweep(db);

    expect(await mentionsFor(db, existing.id)).toEqual([
      { indexed_file_id: "slice-1", confidence: "INFERRED", relation: "mentioned", source: "llm_extraction" },
    ]);
    expect((await factState(db, "slice-1")).materialized_at).not.toBeNull();
  });

  it("mints a mention for an existing product whose name also matches a company", async () => {
    const entityRepo = createEntityRepository(db);
    await entityRepo.upsertEntity({ name: "Arco", sourceType: "company", subtype: "external", status: "confirmed" });
    const product = await entityRepo.upsertEntity({
      name: "Arco",
      sourceType: "product",
      subtype: "external",
      status: "confirmed",
      provenanceTier: "declared",
    });
    await seedSliceFile(db, "slice-collide");
    await seedMention(db, "slice-collide", "Arco", "product");

    await sweep(db);

    expect(await mentionsFor(db, product.id)).toEqual([
      { indexed_file_id: "slice-collide", confidence: "INFERRED", relation: "mentioned", source: "llm_extraction" },
    ]);
  });

  it("still suppresses and stamps a NEW product name that collides with a vendor", async () => {
    await createEntityRepository(db).upsertEntity({
      name: "Vendorly",
      sourceType: "company",
      subtype: "external",
      status: "confirmed",
    });
    await seedSliceFile(db, "slice-new-collide");
    await seedMention(db, "slice-new-collide", "Vendorly", "product");

    await sweep(db);

    const products = await db.selectFrom("entities").select("id").where("source_type", "=", "product").execute();
    expect(products).toEqual([]);
    await expect(db.selectFrom("entity_review_queue").select("id").execute()).resolves.toEqual([]);
    expect((await factState(db, "slice-new-collide")).materialized_at).not.toBeNull();
  });

  it("keeps a gated team fact open and mints the mention once the team exists", async () => {
    await seedSliceFile(db, "slice-team", "whatsapp");
    await seedMention(db, "slice-team", "Growth Pod", "team");

    await sweep(db);

    const teams = await db.selectFrom("entities").select("id").where("source_type", "=", "team").execute();
    expect(teams).toEqual([]);
    await expect(db.selectFrom("entity_review_queue").select("id").execute()).resolves.toEqual([]);
    expect((await factState(db, "slice-team")).materialized_at).toBeNull();

    const team = await createEntityRepository(db).upsertEntity({
      name: "Growth Pod",
      sourceType: "team",
      subtype: "internal",
      status: "confirmed",
    });
    await sweep(db);

    expect(await mentionsFor(db, team.id)).toEqual([
      { indexed_file_id: "slice-team", confidence: "INFERRED", relation: "mentioned", source: "llm_extraction" },
    ]);
    expect((await factState(db, "slice-team")).materialized_at).not.toBeNull();
  });

  it.each(["person", "company", "tool"])(
    "keeps a chat-only %s fact open instead of stamping it, and mints once the entity exists",
    async (type) => {
      await seedSliceFile(db, "slice-open");
      await seedMention(db, "slice-open", "Nadia Rahman", type);

      await sweep(db);

      const created = await db.selectFrom("entities").select("id").where("name", "=", "Nadia Rahman").execute();
      expect(created).toEqual([]);
      await expect(db.selectFrom("entity_review_queue").select("id").execute()).resolves.toEqual([]);
      expect((await factState(db, "slice-open")).materialized_at).toBeNull();

      const entityRepo = createEntityRepository(db);
      const entity =
        type === "person"
          ? await entityRepo.upsertPersonEntity({
              name: "Nadia Rahman",
              email: "nadia@example.com",
              subtype: "external",
              source: "team",
              sourceId: "nadia",
            })
          : await entityRepo.upsertEntity({
              name: "Nadia Rahman",
              sourceType: type,
              subtype: "external",
              status: "confirmed",
            });

      await sweep(db);

      expect((await mentionsFor(db, entity.id)).map((row) => row.indexed_file_id)).toEqual(["slice-open"]);
      expect((await factState(db, "slice-open")).materialized_at).not.toBeNull();
    },
  );

  it("keeps the terminal stamp for a gated team fact with non-chat evidence", async () => {
    await seedFile(db, "file-gmail-team", { source: "gmail", fileType: "email" });
    await seedMention(db, "file-gmail-team", "Growth Pod", "team");

    await sweep(db);

    const teams = await db.selectFrom("entities").select("id").where("source_type", "=", "team").execute();
    expect(teams).toEqual([]);
    expect((await factState(db, "file-gmail-team")).materialized_at).not.toBeNull();
  });

  async function seedTeamRelation(db2: Kysely<DB>, fileId: string): Promise<void> {
    await createIndexedFileFactRepository(db2).upsertFact({
      indexedFileId: fileId,
      connectorConfigId: CONNECTOR_ID,
      createdByUserId: USER_ID,
      contentHash: `hash-${fileId}`,
      source: "llm_extraction",
      factType: "llm_relation",
      relation: "member_of",
      subjectName: "Priya Patel",
      subjectSource: "llm_extraction",
      subjectSourceId: `${fileId}:relation:Priya Patel:Growth Pod`,
      raw: {
        contentHash: `hash-${fileId}`,
        promptVersion: "llm-extraction-v8",
        model: "gemini",
        relationType: "member_of",
        confidence: 0.99,
        sourceConfidence: 0.99,
        targetConfidence: 0.99,
        source: { name: "Priya Patel", type: "person", variations: [] },
        target: { name: "Growth Pod", type: "team", variations: [] },
      },
    });
  }

  it("keeps a chat team relation open until both endpoints exist, then writes the relationship", async () => {
    await seedSliceFile(db, "slice-rel");
    await seedTeamRelation(db, "slice-rel");

    await sweep(db);

    const relationFact = () =>
      db
        .selectFrom("indexed_file_facts")
        .select("materialized_at")
        .where("fact_type", "=", "llm_relation")
        .executeTakeFirstOrThrow();
    expect((await relationFact()).materialized_at).toBeNull();
    await expect(db.selectFrom("entity_relationships").select("id").execute()).resolves.toEqual([]);

    const entityRepo = createEntityRepository(db);
    await entityRepo.upsertPersonEntity({
      name: "Priya Patel",
      email: "priya@example.com",
      subtype: "external",
      source: "team",
      sourceId: "priya",
    });
    await entityRepo.upsertEntity({
      name: "Growth Pod",
      sourceType: "team",
      subtype: "internal",
      status: "confirmed",
    });
    await sweep(db);

    const relationships = await db.selectFrom("entity_relationships").select(["relationship_type"]).execute();
    expect(relationships.map((row) => row.relationship_type)).toEqual(["member_of"]);
    expect((await relationFact()).materialized_at).not.toBeNull();
  });

  it("keeps the terminal stamp for a gated team relation with non-chat evidence", async () => {
    await seedFile(db, "file-gmail-rel", { source: "gmail", fileType: "email" });
    await seedTeamRelation(db, "file-gmail-rel");

    await sweep(db);

    await expect(db.selectFrom("entity_relationships").select("id").execute()).resolves.toEqual([]);
    const fact = await db
      .selectFrom("indexed_file_facts")
      .select("materialized_at")
      .where("fact_type", "=", "llm_relation")
      .executeTakeFirstOrThrow();
    expect(fact.materialized_at).not.toBeNull();
  });

  it("releases a queued chat product fact when its review is confirmed", async () => {
    /**
     * Two slice files: the release path rebuilds its deps with the default
     * promotion threshold (2), so a single-file mention would defer instead of
     * exercising the confirm-then-mint behaviour under test.
     */
    await seedSliceFile(db, "slice-queued");
    await seedSliceFile(db, "slice-queued-2");
    await seedMention(db, "slice-queued", "Copilot Studio", "product");
    await seedMention(db, "slice-queued-2", "Copilot Studio", "product");

    await sweep(db);

    const queued = await db.selectFrom("entity_review_queue").selectAll().executeTakeFirstOrThrow();
    expect(queued.entity_type).toBe("product");
    expect(queued.candidate_reason).toBe("birth-gated");
    expect((await factState(db, "slice-queued")).materialized_at).toBeNull();

    const result = await confirmReview({ db, userId: USER_ID }, queued.id, {
      candidateGeneratedAt: queued.candidate_generated_at as string,
    });

    expect((await mentionsFor(db, result.targetEntityId)).map((row) => row.indexed_file_id)).toEqual([
      "slice-queued",
      "slice-queued-2",
    ]);
    expect((await factState(db, "slice-queued")).materialized_at).not.toBeNull();
    const reviewRepo = createEntityReviewRepo(db);
    expect((await reviewRepo.getById(queued.id))?.status).toBe("confirmed");
  });
});
