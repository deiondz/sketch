/**
 * Mock content for the web Sketch chats — the data behind the sidebar Recents,
 * the `/chats` surface, and the drawer-over-Home conversation.
 *
 * A chat is ONE persistent object: Home, the sidebar Recents, and the Chats page
 * are three doors into the same conversation, never copies. Recents are
 * **web-only** — your conversations with Sketch in the browser. Slack / WhatsApp
 * threads and Echo's contact conversations deliberately do NOT appear here
 * (see the build brief §3.3–3.4).
 *
 * Backend seam: replace {@link fetchMockChats} with `api.chats.list()` returning
 * {@link ChatSummary}[] (mirror the `brief-mock.ts` pattern).
 */

/** Drives the Recents/Chats status grouping and the leading status dot. */
export type ChatStatus = "needs-input" | "working" | "recent";

export interface ChatTurn {
  id: string;
  role: "you" | "sketch";
  text: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  status: ChatStatus;
  /** Free-text status label, e.g. "needs input", "working", "ready → send". */
  statusLabel: string;
  /** ISO timestamp of the last activity — drives ordering. */
  updatedAt: string;
  /** One-line preview shown in the Chats index. */
  preview: string;
  /** The relationship this chat concerns, for entity-clustered grouping. */
  entity?: { name: string };
  /** The prompt that seeded this chat (present when spawned from a Home item). */
  seedPrompt?: string;
  turns: ChatTurn[];
}

export const STATUS_ORDER: ChatStatus[] = ["needs-input", "working", "recent"];

export const STATUS_GROUP_LABEL: Record<ChatStatus, string> = {
  "needs-input": "Needs input",
  working: "Working",
  recent: "Recent",
};

export const MOCK_CHATS: ChatSummary[] = [
  {
    id: "chat-ceren-ow",
    title: "Lena / MP",
    status: "needs-input",
    statusLabel: "needs input",
    updatedAt: "2025-06-05T09:10:00Z",
    preview: "Drafted the follow-up to Lena — needs your call on the timeline before it goes out.",
    entity: { name: "Meridian Partners" },
    turns: [
      { id: "t1", role: "you", text: "Follow up with Lena after the AI Agents call." },
      {
        id: "t2",
        role: "sketch",
        text: "I drafted a follow-up recapping the 15-workstream scope and proposing a Day-1 agent pilot. One open question: do you want to commit to a 6-week timeline, or keep it open? I'll send once you decide.",
      },
    ],
  },
  {
    id: "chat-projx-review",
    title: "Project X review",
    status: "working",
    statusLabel: "working",
    updatedAt: "2025-06-05T08:40:00Z",
    preview: "Pulling the latest on the 15 workstreams and flagging the three that slipped.",
    entity: { name: "Meridian Partners" },
    turns: [
      { id: "t1", role: "you", text: "Catch me up on Project X before standup." },
      {
        id: "t2",
        role: "sketch",
        text: "Working through the workstream tracker and the last three standup notes — I'll have the slipped items and owners in a moment.",
      },
    ],
  },
  {
    id: "chat-benson-followup",
    title: "Daniel follow-up",
    status: "recent",
    statusLabel: "ready → send",
    updatedAt: "2025-06-04T17:20:00Z",
    preview: "Reconnect note to Daniel is ready — review and send when you're happy.",
    entity: { name: "Daniel Roy" },
    turns: [
      { id: "t1", role: "you", text: "Reconnect with Daniel — it's been a while." },
      {
        id: "t2",
        role: "sketch",
        text: "Here's a short, warm reconnect note referencing your last conversation about the GCC dashboards. Want me to send it, or have Echo take the thread?",
      },
    ],
  },
  {
    id: "chat-invoice-q2",
    title: "Q2 invoice chase",
    status: "recent",
    statusLabel: "done",
    updatedAt: "2025-06-04T11:05:00Z",
    preview: "Sent the Q2 invoice reminder to the MP finance contact.",
    entity: { name: "Meridian Partners" },
    turns: [
      { id: "t1", role: "you", text: "Chase the outstanding Q2 invoice with MP." },
      { id: "t2", role: "sketch", text: "Sent a polite reminder to their finance contact with the invoice attached." },
    ],
  },
];

export function fetchMockChats(): Promise<ChatSummary[]> {
  return Promise.resolve(MOCK_CHATS);
}
