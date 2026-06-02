import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createChannelRepository } from "../../db/repositories/channels";
import { createWhatsAppGroupRepository } from "../../db/repositories/whatsapp-groups";
import type { DB } from "../../db/schema";
import type { SlackBot } from "../../slack/bot";
import { createTestDb } from "../../test-utils";
import { handleSearchDeliveryTargets } from "./delivery-targets";

let db: Kysely<DB>;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await db.destroy();
});

function parseMatches(result: Awaited<ReturnType<typeof handleSearchDeliveryTargets>>) {
  return JSON.parse(result.content[0]?.text ?? "{}").matches as Array<{
    platform: string;
    targetType: string;
    targetId: string;
    label: string;
    canDeliver: boolean;
  }>;
}

describe("handleSearchDeliveryTargets", () => {
  it("lists deliverable Slack channels when no query is provided", async () => {
    const slack = {
      listChannels: async () => [
        { id: "CGENERAL", name: "general", type: "public_channel", isMember: true },
        { id: "CENG", name: "engineering", type: "public_channel", isMember: true },
        { id: "CRANDOM", name: "random", type: "public_channel", isMember: false },
      ],
    } as SlackBot;

    const matches = parseMatches(
      await handleSearchDeliveryTargets({ platform: "slack" }, { db, getSlack: () => slack }),
    );

    expect(matches).toEqual([
      {
        platform: "slack",
        targetType: "channel",
        targetId: "CGENERAL",
        label: "#general",
        canDeliver: true,
      },
      {
        platform: "slack",
        targetType: "channel",
        targetId: "CENG",
        label: "#engineering",
        canDeliver: true,
      },
    ]);
  });

  it("finds only deliverable Slack channels by name when Slack is connected", async () => {
    const channels = createChannelRepository(db);
    await channels.create({ slackChannelId: "CENG", name: "engineering", type: "public_channel" });
    await channels.create({ slackChannelId: "CENGPRIVATE", name: "engineering-private", type: "private_channel" });
    const slack = {
      listChannels: async () => [
        { id: "CENG", name: "engineering", type: "public_channel", isMember: true },
        { id: "CENGPRIVATE", name: "engineering-private", type: "private_channel", isMember: false },
      ],
    } as SlackBot;

    const matches = parseMatches(
      await handleSearchDeliveryTargets({ query: "#eng", platform: "slack" }, { db, getSlack: () => slack }),
    );

    expect(matches).toEqual([
      {
        platform: "slack",
        targetType: "channel",
        targetId: "CENG",
        label: "#engineering",
        canDeliver: true,
      },
    ]);
  });

  it("finds WhatsApp groups by name, description, or JID", async () => {
    const groups = createWhatsAppGroupRepository(db);
    await groups.upsert({
      jid: "120363000000001@g.us",
      name: "Ops Leadership",
      description: "incident room",
      updated_at: "2026-06-02T00:00:00.000Z",
    });

    const matches = parseMatches(
      await handleSearchDeliveryTargets({ query: "incident", platform: "whatsapp" }, { db }),
    );

    expect(matches).toEqual([
      {
        platform: "whatsapp",
        targetType: "group",
        targetId: "120363000000001@g.us",
        label: "Ops Leadership",
        canDeliver: true,
      },
    ]);
  });
});
