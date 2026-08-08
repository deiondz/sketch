import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnectorRepository } from "../db/repositories/connectors";
import type { DB } from "../db/schema";
import { createTestDb } from "../test-utils";
import { type SlackEntitySyncFacade, createSlackEntitySync } from "./entity-sync";
import type { SlackIndexingUser } from "./indexing-facade";

function profile(overrides: Partial<SlackIndexingUser> = {}): SlackIndexingUser {
  return {
    slackUserId: "U-JOIN",
    name: "Joined User",
    realName: "Joined User",
    email: "profile@example.com",
    phone: null,
    profileTeamId: "T1",
    isBot: false,
    isGuest: false,
    isStranger: false,
    isRestricted: false,
    isUltraRestricted: false,
    deleted: false,
    providerUpdatedAt: "100",
    ...overrides,
  };
}

function facade(getUserInfo: SlackEntitySyncFacade["getUserInfo"]): SlackEntitySyncFacade {
  return {
    listUsersPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    listChannelsPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    listChannelMembersPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    getUserInfo,
  };
}

describe("Slack entity sync ACL join events", () => {
  let db!: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insertInto("users")
      .values({ id: "admin", name: "Admin", email: "admin@example.com", auth_role: "admin" })
      .execute();
    await db
      .insertInto("connector_configs")
      .values({
        id: "slack-config",
        connector_type: "slack",
        auth_type: "system",
        credentials: "{}",
        sync_status: "active",
        created_by: "admin",
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function createScope(providerScopeId = "C-JOIN"): Promise<string> {
    return createConnectorRepository(db).upsertAccessScope("slack-config", {
      scopeType: "slack_channel",
      providerScopeId,
      label: `#${providerScopeId.toLowerCase()}`,
      members: [],
    });
  }

  function createSync(getUserInfo: SlackEntitySyncFacade["getUserInfo"]) {
    return createSlackEntitySync({
      db,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      enabled: true,
      publicChannelsEnabled: true,
      getActiveConnection: async () => ({ botToken: "token", teamId: "T1" }),
      createFacade: () => facade(getUserInfo),
    });
  }

  async function members(scopeId: string) {
    return db
      .selectFrom("access_scope_members")
      .select(["principal_type", "principal_value"])
      .where("access_scope_id", "=", scopeId)
      .orderBy("principal_type")
      .orderBy("principal_value")
      .execute();
  }

  it("grants both doors immediately after a teammate joins", async () => {
    await db
      .insertInto("users")
      .values({ id: "teammate", name: "Teammate", email: "account@example.com", slack_user_id: "U-JOIN" })
      .execute();
    const scopeId = await createScope();

    await createSync(async () => profile()).handleMemberJoinedChannel({
      teamId: "T1",
      channelId: "C-JOIN",
      slackUserId: "U-JOIN",
    });

    await expect(members(scopeId)).resolves.toEqual([
      { principal_type: "email", principal_value: "account@example.com" },
      { principal_type: "slack_user", principal_value: "U-JOIN" },
    ]);
  });

  it("grants only the Slack door to an external join", async () => {
    const scopeId = await createScope();

    await createSync(async () => profile({ slackUserId: "U-EXTERNAL" })).handleMemberJoinedChannel({
      teamId: "T1",
      channelId: "C-JOIN",
      slackUserId: "U-EXTERNAL",
    });

    await expect(members(scopeId)).resolves.toEqual([{ principal_type: "slack_user", principal_value: "U-EXTERNAL" }]);
  });

  it("does not grant a bot or a null-email teammate", async () => {
    const botScopeId = await createScope("C-BOT");
    await createSync(async () => profile({ slackUserId: "U-BOT", isBot: true })).handleMemberJoinedChannel({
      teamId: "T1",
      channelId: "C-BOT",
      slackUserId: "U-BOT",
    });
    await expect(members(botScopeId)).resolves.toEqual([]);

    const nullEmailScopeId = await createScope("C-NULL");
    await db
      .insertInto("users")
      .values({ id: "null-email", name: "Null Email", email: null, slack_user_id: "U-NULL" })
      .execute();
    await createSync(async () => profile({ slackUserId: "U-NULL", email: null })).handleMemberJoinedChannel({
      teamId: "T1",
      channelId: "C-NULL",
      slackUserId: "U-NULL",
    });

    await expect(members(nullEmailScopeId)).resolves.toEqual([
      { principal_type: "slack_user", principal_value: "U-NULL" },
    ]);
  });

  it("fails open with only the Slack door when profile fetch fails", async () => {
    const scopeId = await createScope();

    await createSync(async () => {
      throw new Error("profile unavailable");
    }).handleMemberJoinedChannel({ teamId: "T1", channelId: "C-JOIN", slackUserId: "U-FAILED" });

    await expect(members(scopeId)).resolves.toEqual([{ principal_type: "slack_user", principal_value: "U-FAILED" }]);
  });
});
