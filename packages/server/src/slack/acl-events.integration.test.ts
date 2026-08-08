import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConnectorRepository } from "../db/repositories/connectors";
import { createUserRepository } from "../db/repositories/users";
import type { DB } from "../db/schema";
import { createTestDb } from "../test-utils";
import { createSlackAclEventService } from "./acl-events";

describe("Slack ACL events", () => {
  let db!: Kysely<DB>;
  let scopeId!: string;
  const logger = { info: vi.fn(), warn: vi.fn() };

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insertInto("users")
      .values([
        { id: "admin", name: "Admin", email: "admin@example.com", auth_role: "admin" },
        {
          id: "teammate",
          name: "Teammate",
          email: "account@example.com",
          auth_role: "member",
          slack_user_id: "U-LEAVE",
        },
      ])
      .execute();
    await db
      .insertInto("user_provider_identities")
      .values({
        id: "provider-identity",
        user_id: "teammate",
        provider: "slack",
        provider_user_id: "U-LEAVE",
        provider_email: "profile@example.com",
      })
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
    scopeId = await createConnectorRepository(db).upsertAccessScope("slack-config", {
      scopeType: "slack_channel",
      providerScopeId: "C-LEAVE",
      label: "#leave",
      members: [
        { type: "slack_user", value: "U-LEAVE" },
        { type: "email", value: "account@example.com" },
        { type: "email", value: "profile@example.com" },
      ],
    });
    logger.info.mockClear();
    logger.warn.mockClear();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("removes the Slack and every email door for a leaving teammate", async () => {
    const service = createSlackAclEventService({
      db,
      users: createUserRepository(db),
      logger,
      enabled: true,
    });

    await service.handleMemberLeftChannel({ channelId: "C-LEAVE", slackUserId: "U-LEAVE" });

    await expect(
      db.selectFrom("access_scope_members").selectAll().where("access_scope_id", "=", scopeId).execute(),
    ).resolves.toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        deleted: expect.objectContaining({ slack_user: 1, email: 2 }),
      }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain("account@example.com");
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain("profile@example.com");
  });

  it("finds the scope under a later active Slack config", async () => {
    await db
      .insertInto("connector_configs")
      .values({
        id: "disabled-slack-config",
        connector_type: "slack",
        auth_type: "system",
        credentials: "{}",
        sync_status: "disabled",
        created_by: "admin",
      })
      .execute();
    await db
      .updateTable("access_scopes")
      .set({ connector_config_id: "disabled-slack-config" })
      .where("id", "=", scopeId)
      .execute();
    await db
      .insertInto("connector_configs")
      .values({
        id: "later-slack-config",
        connector_type: "slack",
        auth_type: "system",
        credentials: "{}",
        sync_status: "active",
        created_by: "admin",
      })
      .execute();
    const laterScopeId = await createConnectorRepository(db).upsertAccessScope("later-slack-config", {
      scopeType: "slack_channel",
      providerScopeId: "C-LEAVE",
      label: "#leave",
      members: [{ type: "slack_user", value: "U-LEAVE" }],
    });

    await createSlackAclEventService({
      db,
      users: createUserRepository(db),
      logger,
      enabled: true,
    }).handleMemberLeftChannel({
      channelId: "C-LEAVE",
      slackUserId: "U-LEAVE",
    });

    await expect(
      db.selectFrom("access_scope_members").selectAll().where("access_scope_id", "=", laterScopeId).execute(),
    ).resolves.toEqual([]);
  });

  it("does nothing when ACL events are disabled", async () => {
    await createSlackAclEventService({
      db,
      users: createUserRepository(db),
      logger,
      enabled: false,
    }).handleMemberLeftChannel({
      channelId: "C-LEAVE",
      slackUserId: "U-LEAVE",
    });

    await expect(
      db.selectFrom("access_scope_members").selectAll().where("access_scope_id", "=", scopeId).execute(),
    ).resolves.toHaveLength(3);
  });

  it("does not fail when the leaving Slack user has no Sketch account", async () => {
    await expect(
      createSlackAclEventService({
        db,
        users: createUserRepository(db),
        logger,
        enabled: true,
      }).handleMemberLeftChannel({
        channelId: "C-LEAVE",
        slackUserId: "U-BOT",
      }),
    ).resolves.toBeUndefined();
  });

  it("keeps a scope non-empty when an event insert races a member replacement", async () => {
    const repo = createConnectorRepository(db);

    await expect(
      Promise.all([
        repo.upsertAccessScope("slack-config", {
          scopeType: "slack_channel",
          providerScopeId: "C-LEAVE",
          label: "#leave",
          members: [{ type: "slack_user", value: "U-KEEP" }],
        }),
        repo.insertAccessScopeMembers(scopeId, [{ type: "slack_user", value: "U-EVENT" }]),
      ]),
    ).resolves.toBeDefined();
    await expect(
      db.selectFrom("access_scope_members").selectAll().where("access_scope_id", "=", scopeId).execute(),
    ).resolves.not.toEqual([]);
  });
});
