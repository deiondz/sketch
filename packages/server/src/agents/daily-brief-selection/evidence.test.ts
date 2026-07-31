import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb } from "../../test-utils";
import { loadToolShadowEntityIds, loadTwoWayGmailFileIds, restrictEvidenceSources } from "./evidence";
import type { EntityActivity, EvidenceFile } from "./evidence";

const CONNECTOR_ID = "cfg-evidence";
const NOW = "2026-07-29T00:00:00.000Z";

async function seedConnector(db: Kysely<DB>, id = CONNECTOR_ID): Promise<void> {
  await db
    .insertInto("connector_configs")
    .values({ id, connector_type: "gmail", auth_type: "oauth", credentials: "{}", created_by: "admin" })
    .execute();
}

async function seedFile(db: Kysely<DB>, id: string): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id,
      connector_config_id: CONNECTOR_ID,
      provider_file_id: id,
      file_name: `${id}.eml`,
      file_type: "message",
      content_category: "document",
      source: "gmail",
      is_archived: 0,
      synced_at: NOW,
    })
    .execute();
}

/**
 * from_json mirrors what persistEnvelopeMetadata actually writes: a single
 * JSON-serialized `EmailAddr` object (`{ email, name? }`), never an array
 * and never a raw "Name <addr>" header string.
 */
async function seedEnvelope(
  db: Kysely<DB>,
  params: { fileId: string; threadId: string; fromEmail: string; fromName?: string; connectorConfigId?: string },
): Promise<void> {
  await db
    .insertInto("email_message_envelopes")
    .values({
      indexed_file_id: params.fileId,
      connector_config_id: params.connectorConfigId ?? CONNECTOR_ID,
      provider_file_id: params.fileId,
      provider_message_id: params.fileId,
      thread_id: params.threadId,
      subject: "hello",
      sent_at: NOW,
      from_json: JSON.stringify({ email: params.fromEmail, ...(params.fromName ? { name: params.fromName } : {}) }),
      to_json: "[]",
      cc_json: "[]",
      owner_email: null,
      provider_url: null,
    })
    .execute();
}

describe("loadTwoWayGmailFileIds", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insertInto("users")
      .values({ id: "admin", name: "Admin", email: "admin@example.com", auth_role: "admin" })
      .execute();
    await seedConnector(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("admits a thread with at least one outbound message from a tenant address", async () => {
    await db
      .insertInto("users")
      .values({
        id: "tenant-1",
        name: "Tenant User",
        email: "me@tenant.example.com",
        type: "human",
        auth_role: "member",
      })
      .execute();
    await seedFile(db, "file-inbound");
    await seedFile(db, "file-outbound");
    await seedEnvelope(db, { fileId: "file-inbound", threadId: "thread-1", fromEmail: "customer@acme.com" });
    await seedEnvelope(db, { fileId: "file-outbound", threadId: "thread-1", fromEmail: "me@tenant.example.com" });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-inbound", "file-outbound"]);

    expect(twoWay.has("file-inbound")).toBe(true);
    expect(twoWay.has("file-outbound")).toBe(true);
  });

  it("excludes an inbound-only thread (newsletter, automation) with no tenant sender", async () => {
    await db
      .insertInto("users")
      .values({
        id: "tenant-1",
        name: "Tenant User",
        email: "me@tenant.example.com",
        type: "human",
        auth_role: "member",
      })
      .execute();
    await seedFile(db, "file-newsletter");
    await seedEnvelope(db, { fileId: "file-newsletter", threadId: "thread-2", fromEmail: "noreply@newsletter.com" });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-newsletter"]);

    expect(twoWay.has("file-newsletter")).toBe(false);
  });

  /**
   * A substring match against the raw from_json would match "ann@example.com"
   * against sender "joann@example.com" - exactly the false positive that lets
   * an inbound-only newsletter thread pass the two-way gate.
   */
  it("does not treat a sender whose address merely contains a tenant address as outbound", async () => {
    await db
      .insertInto("users")
      .values({ id: "tenant-1", name: "Ann", email: "ann@example.com", type: "human", auth_role: "member" })
      .execute();
    await seedFile(db, "file-lookalike");
    await seedEnvelope(db, { fileId: "file-lookalike", threadId: "thread-3", fromEmail: "joann@example.com" });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-lookalike"]);

    expect(twoWay.has("file-lookalike")).toBe(false);
  });

  /**
   * A human user's Gmail connection can carry a different address than their
   * primary users.email (user_provider_identities.provider_email) - mail
   * sent from that address is still tenant-sent, not an inbound customer
   * message, so the gate must recognize it too.
   */
  it("admits a thread whose only outbound sender is a user's provider-identity email, not their primary email", async () => {
    await db
      .insertInto("users")
      .values({ id: "tenant-1", name: "Ann", email: "ann@primary.example.com", type: "human", auth_role: "member" })
      .execute();
    await db
      .insertInto("user_provider_identities")
      .values({
        id: "identity-1",
        user_id: "tenant-1",
        provider: "google",
        provider_user_id: "google-ann",
        provider_email: "ann@gmail-alias.example.com",
      })
      .execute();
    await seedFile(db, "file-provider-identity");
    await seedEnvelope(db, {
      fileId: "file-provider-identity",
      threadId: "thread-5",
      fromEmail: "ann@gmail-alias.example.com",
    });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-provider-identity"]);

    expect(twoWay.has("file-provider-identity")).toBe(true);
  });

  it("admits a real sender at the tenant address, including a display name", async () => {
    await db
      .insertInto("users")
      .values({ id: "tenant-1", name: "Ann", email: "ann@example.com", type: "human", auth_role: "member" })
      .execute();
    await seedFile(db, "file-real-sender");
    await seedEnvelope(db, {
      fileId: "file-real-sender",
      threadId: "thread-4",
      fromEmail: "ann@example.com",
      fromName: "Ann",
    });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-real-sender"]);

    expect(twoWay.has("file-real-sender")).toBe(true);
  });

  /**
   * Provider thread ids are per-mailbox: two connected Gmail accounts can
   * carry the same thread_id for unrelated threads, so outbound detection is
   * keyed by (connector, thread), never thread id alone.
   */
  it("does not let an outbound message in one connector mark the same thread id in another connector as two-way", async () => {
    await db
      .insertInto("users")
      .values({ id: "tenant-1", name: "Ann", email: "ann@example.com", type: "human", auth_role: "member" })
      .execute();
    await seedConnector(db, "cfg-second-account");
    await seedFile(db, "file-account-a");
    await seedFile(db, "file-account-b");
    await seedEnvelope(db, { fileId: "file-account-a", threadId: "thread-shared", fromEmail: "ann@example.com" });
    await seedEnvelope(db, {
      fileId: "file-account-b",
      threadId: "thread-shared",
      fromEmail: "newsletter@spam.example.com",
      connectorConfigId: "cfg-second-account",
    });

    const twoWay = await loadTwoWayGmailFileIds(db, ["file-account-a", "file-account-b"]);

    expect(twoWay.has("file-account-a")).toBe(true);
    expect(twoWay.has("file-account-b")).toBe(false);
  });
});

describe("loadToolShadowEntityIds", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function seedEntity(params: {
    id: string;
    name: string;
    sourceType: string;
    status?: string;
    deletedAt?: string | null;
    mergedInto?: string | null;
  }): Promise<void> {
    await db
      .insertInto("entities")
      .values({
        id: params.id,
        name: params.name,
        source_type: params.sourceType,
        subtype: null,
        aliases: null,
        metadata: null,
        source_ref_id: null,
        status: params.status ?? "confirmed",
        hotness: 0,
        created_at: NOW,
        updated_at: NOW,
        deleted_at: params.deletedAt ?? null,
        merged_into_entity_id: params.mergedInto ?? null,
      })
      .execute();
  }

  it("suppresses a product shadowed by a live tool, but not by an archived or merged tool", async () => {
    await seedEntity({ id: "prod-slack", name: "Slack", sourceType: "product" });
    await seedEntity({ id: "tool-slack", name: "Slack", sourceType: "tool" });
    await seedEntity({ id: "prod-atlas", name: "Atlas", sourceType: "product" });
    await seedEntity({ id: "tool-atlas", name: "Atlas", sourceType: "tool", status: "archived" });
    await seedEntity({ id: "prod-orbit", name: "Orbit", sourceType: "product" });
    await seedEntity({ id: "tool-orbit-target", name: "Orbit Tools", sourceType: "tool" });
    await seedEntity({ id: "tool-orbit", name: "Orbit", sourceType: "tool", mergedInto: "tool-orbit-target" });

    const shadowed = await loadToolShadowEntityIds(db);

    expect(shadowed.has("prod-slack")).toBe(true);
    expect(shadowed.has("prod-atlas")).toBe(false);
    expect(shadowed.has("prod-orbit")).toBe(false);
  });
});

function evidenceFile(
  fileId: string,
  source: string,
  activityMs: number,
  fileType: string | null = null,
): EvidenceFile {
  return { fileId, source, activityMs, fileType };
}

function activity(entityId: string, evidenceFiles: EvidenceFile[]): EntityActivity {
  return {
    entityId,
    name: entityId,
    sourceType: "company",
    subtype: null,
    status: "active",
    hotness: 0,
    latestActivityMs: Math.max(...evidenceFiles.map((f) => f.activityMs), 0),
    latestInWindowMs: null,
    mentionCountInWindow: 0,
    mentionCountEvidenceWindow: evidenceFiles.length,
    evidenceFiles,
  };
}

describe("restrictEvidenceSources", () => {
  const windowStartMs = Date.parse("2026-07-28T00:00:00.000Z");

  it("drops a Linear file from customer_updates evidence (not a customer interaction)", () => {
    const [restricted] = restrictEvidenceSources({
      activities: [activity("ent-1", [evidenceFile("f-1", "linear", windowStartMs + 1000, "issue")])],
      section: "customer_updates",
      twoWayGmailFileIds: new Set(),
      windowStartMs,
      carriedEntityIds: new Set(),
    });

    expect(restricted).toBeUndefined();
  });

  it("keeps a Linear issue file for active_projects evidence", () => {
    const [restricted] = restrictEvidenceSources({
      activities: [activity("ent-1", [evidenceFile("f-1", "linear", windowStartMs + 1000, "issue")])],
      section: "active_projects",
      twoWayGmailFileIds: new Set(),
      windowStartMs,
      carriedEntityIds: new Set(),
    });

    expect(restricted.evidenceFiles.map((f) => f.fileId)).toEqual(["f-1"]);
  });

  it("gates gmail evidence in customer_updates behind the two-way gate", () => {
    const activityWithGmail = activity("ent-1", [evidenceFile("f-gmail", "gmail", windowStartMs + 1000)]);

    const [notTwoWay] = restrictEvidenceSources({
      activities: [activityWithGmail],
      section: "customer_updates",
      twoWayGmailFileIds: new Set(),
      windowStartMs,
      carriedEntityIds: new Set(),
    });
    expect(notTwoWay).toBeUndefined();

    const [isTwoWay] = restrictEvidenceSources({
      activities: [activityWithGmail],
      section: "customer_updates",
      twoWayGmailFileIds: new Set(["f-gmail"]),
      windowStartMs,
      carriedEntityIds: new Set(),
    });
    expect(isTwoWay.evidenceFiles.map((f) => f.fileId)).toEqual(["f-gmail"]);
  });

  it("keeps a carried entity with zero surviving evidence so the carry rules can retire it explicitly", () => {
    const [restricted] = restrictEvidenceSources({
      activities: [activity("ent-1", [evidenceFile("f-1", "linear", windowStartMs + 1000, "issue")])],
      section: "customer_updates",
      twoWayGmailFileIds: new Set(),
      windowStartMs,
      carriedEntityIds: new Set(["ent-1"]),
    });

    expect(restricted.evidenceFiles).toEqual([]);
    expect(restricted.latestInWindowMs).toBeNull();
  });
});
