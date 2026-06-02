import { tool } from "@anthropic-ai/claude-agent-sdk";
import { sql } from "kysely";
import { z } from "zod/v4";
import type { SketchMcpDeps, ToolResult } from "./types";

const searchDeliveryTargetsSchema = {
  query: z
    .string()
    .optional()
    .describe("Optional target name to search, such as 'engineering' or 'ops'. Omit to list deliverable targets."),
  platform: z.enum(["slack", "whatsapp"]).optional(),
  targetType: z.enum(["channel", "group"]).optional(),
};

interface DeliveryTargetMatch {
  platform: "slack" | "whatsapp";
  targetType: "channel" | "group";
  targetId: string;
  label: string;
  canDeliver: boolean;
}

function normalizeQuery(query: string | undefined): string {
  return query?.trim().replace(/^#/, "").toLowerCase() ?? "";
}

function matchesQuery(value: string, query: string): boolean {
  return !query || value.toLowerCase().includes(query);
}

export async function handleSearchDeliveryTargets(
  params: { query?: string; platform?: "slack" | "whatsapp"; targetType?: "channel" | "group" },
  deps: Pick<SketchMcpDeps, "db" | "getSlack">,
): Promise<ToolResult> {
  if (!deps.db) {
    return { content: [{ type: "text", text: "Delivery target search is not available in this context." }] };
  }

  const query = normalizeQuery(params.query);
  const matches: DeliveryTargetMatch[] = [];

  if ((!params.platform || params.platform === "slack") && (!params.targetType || params.targetType === "channel")) {
    const slack = deps.getSlack?.() ?? null;
    if (slack) {
      const channels = await slack.listChannels();
      for (const channel of channels) {
        if (!channel.isMember || !matchesQuery(channel.name, query)) continue;
        matches.push({
          platform: "slack",
          targetType: "channel",
          targetId: channel.id,
          label: `#${channel.name}`,
          canDeliver: true,
        });
        if (matches.length >= 25) break;
      }
    } else {
      const rows = await deps.db
        .selectFrom("channels")
        .select(["slack_channel_id", "name", "type"])
        .where(sql`lower(name)`, "like", `%${query}%`)
        .orderBy("name", "asc")
        .limit(25)
        .execute();

      for (const row of rows) {
        matches.push({
          platform: "slack",
          targetType: "channel",
          targetId: row.slack_channel_id,
          label: `#${row.name}`,
          canDeliver: true,
        });
      }
    }
  }

  if ((!params.platform || params.platform === "whatsapp") && (!params.targetType || params.targetType === "group")) {
    const rows = await deps.db
      .selectFrom("whatsapp_groups")
      .select(["jid", "name", "description"])
      .where((eb) =>
        eb.or([
          eb(sql`lower(name)`, "like", `%${query}%`),
          eb(sql`lower(coalesce(description, ''))`, "like", `%${query}%`),
          eb(sql`lower(jid)`, "like", `%${query}%`),
        ]),
      )
      .orderBy("name", "asc")
      .limit(25)
      .execute();

    for (const row of rows) {
      matches.push({
        platform: "whatsapp",
        targetType: "group",
        targetId: row.jid,
        label: row.name,
        canDeliver: true,
      });
    }
  }

  return { content: [{ type: "text", text: JSON.stringify({ matches }, null, 2) }] };
}

export function createSearchDeliveryTargetsTool(deps: SketchMcpDeps) {
  return tool(
    "SearchDeliveryTargets",
    "Search or list deliverable Slack channels and WhatsApp groups. Omit query to list targets. Use this for delivery-target selection and for questions about which Slack channels or WhatsApp groups the bot can deliver to.",
    searchDeliveryTargetsSchema,
    async (params) => handleSearchDeliveryTargets(params, deps),
  );
}
