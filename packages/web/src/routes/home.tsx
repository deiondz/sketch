import { DailyBrief } from "@/components/brief/daily-brief";
import { HomeChatDrawer } from "@/components/brief/home-chat-drawer";
import type { ConversationRowProps } from "@/components/sketch/conversation-row";
import { DEFAULT_TILES, type TileDef } from "@/components/sketch/tile-grid";
import type { WebChatConversationSummary, WorkspaceSummary } from "@/lib/api";
import { fetchMockBrief } from "@/lib/brief-mock";
import { useQuery } from "@tanstack/react-query";
import { createRoute, useSearch } from "@tanstack/react-router";
import { dashboardRoute } from "./dashboard";

export { chatTargetFromPrompt, createWebChatConversationId } from "@/lib/chat-target";

const NEXT_RUN_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function plural(value: number, singular: string, pluralLabel = `${singular}s`): string {
  return `${value} ${value === 1 ? singular : pluralLabel}`;
}

function formatNextRun(nextRunAt: string | null): string {
  if (!nextRunAt) return "no upcoming runs";
  return `next ${NEXT_RUN_FORMATTER.format(new Date(nextRunAt))}`;
}

function formatIntegrationApps(summary: WorkspaceSummary["integrations"]): string {
  const visibleApps = summary.appNames.slice(0, 3);
  if (visibleApps.length === 0) return "No connected apps";

  const overflow = Math.max(0, summary.appNames.length - visibleApps.length);
  return `${visibleApps.join(", ")}${overflow > 0 ? ` +${overflow}` : ""}`;
}

export function buildSummaryTiles(summary: WorkspaceSummary): TileDef[] {
  return [
    {
      ...DEFAULT_TILES[0],
      primary: plural(summary.automations.running, "running", "running"),
      secondary: `${plural(summary.automations.total, "total", "total")} · ${formatNextRun(summary.automations.nextRunAt)}`,
    },
    {
      ...DEFAULT_TILES[1],
      primary: `${summary.skills.total} in library`,
      secondary: `${summary.skills.yours} yours · ${summary.skills.shared} shared`,
    },
    {
      ...DEFAULT_TILES[2],
      primary: plural(summary.integrations.connected, "connected", "connected"),
      secondary: formatIntegrationApps(summary.integrations),
    },
    {
      ...DEFAULT_TILES[3],
      primary: plural(summary.team.total, "member"),
      secondary: `${plural(summary.team.humans, "person", "people")} · ${plural(summary.team.agents, "agent")}`,
    },
  ];
}

export function buildWebChatRecents(conversations: WebChatConversationSummary[]): ConversationRowProps[] {
  return conversations.slice(0, 5).map((conversation) => ({
    id: conversation.id,
    title: conversation.title,
    channel: conversation.channel,
    occurredAt: conversation.updatedAt,
  }));
}

export interface HomeSearch {
  /** When set, opens that chat in the drawer over the Brief (`/home?chat=:id`). */
  chat?: string;
}

function validateHomeSearch(search: Record<string, unknown>): HomeSearch {
  return typeof search.chat === "string" && search.chat ? { chat: search.chat } : {};
}

export const homeRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/home",
  validateSearch: validateHomeSearch,
  component: HomePage,
});

/**
 * Home renders "The Brief" — the editorial daily briefing. Content is mock data
 * served through a single React Query; swap `fetchMockBrief` for `api.brief.today()`
 * to wire the real backend. A Home item's action opens its Sketch chat in the
 * drawer over the Brief (`?chat=:id`). The exported `build*`/`chatTargetFromPrompt`
 * helpers remain available for the web chat composer that lives elsewhere.
 */
export function HomePage() {
  const search = useSearch({ from: homeRoute.id });
  const briefQuery = useQuery({
    queryKey: ["brief", "today"],
    queryFn: fetchMockBrief,
  });

  if (!briefQuery.data) return null;

  return (
    <>
      <DailyBrief brief={briefQuery.data} />
      <HomeChatDrawer chatId={search.chat} />
    </>
  );
}
