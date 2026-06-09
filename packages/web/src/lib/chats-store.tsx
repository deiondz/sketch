/**
 * In-session store for web Sketch chats.
 *
 * A chat is real the instant it starts, so a chat spawned from a Home line item
 * must appear in Recents and on the `/chats` surface immediately. This provider
 * seeds from {@link fetchMockChats} and layers chats started this session on top,
 * giving the sidebar Recents, the drawer-over-Home, and `/chats` one shared
 * source of truth (frontend-only mock — no backend).
 *
 * Lives at the dashboard level so a chat promoted from the Home drawer to the
 * `/chats/:id` surface is the same object in both places.
 */
import { type ChatStatus, type ChatSummary, type ChatTurn, MOCK_CHATS } from "@/lib/chats-mock";
import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from "react";

export interface StartChatInput {
  /** Stable id; reuse the same id to re-open an already-started chat. */
  id: string;
  title: string;
  /** The seed prompt handed to Sketch (from a Home item's `action.prompt`). */
  seedPrompt: string;
  entity?: { name: string };
}

interface ChatsStoreValue {
  chats: ChatSummary[];
  /** Chats ordered newest-first, for the sidebar Recents + Chats index. */
  recents: ChatSummary[];
  getChat: (id: string) => ChatSummary | undefined;
  /** Start (or re-open) a chat seeded with a prompt; returns the chat. */
  startChat: (input: StartChatInput) => ChatSummary;
  appendTurn: (id: string, turn: ChatTurn) => void;
  setStatus: (id: string, status: ChatStatus, statusLabel: string) => void;
}

const ChatsStoreContext = createContext<ChatsStoreValue | null>(null);

/**
 * The opening assistant turn for a freshly-spawned chat — a short
 * acknowledgement so the journey reads as a real conversation in the drawer.
 */
function seedTurns(seedPrompt: string): ChatTurn[] {
  return [
    { id: "seed-you", role: "you", text: seedPrompt },
    {
      id: "seed-sketch",
      role: "sketch",
      text: "On it. I'm pulling the context from your graph now — tell me how you'd like to take it forward.",
    },
  ];
}

export function ChatsStoreProvider({ children }: { children: ReactNode }) {
  const [chats, setChats] = useState<ChatSummary[]>(() => MOCK_CHATS);

  const startChat = useCallback((input: StartChatInput): ChatSummary => {
    let result!: ChatSummary;
    setChats((prev) => {
      const existing = prev.find((chat) => chat.id === input.id);
      if (existing) {
        result = existing;
        return prev;
      }
      result = {
        id: input.id,
        title: input.title,
        status: "working",
        statusLabel: "working",
        updatedAt: new Date().toISOString(),
        preview: input.seedPrompt,
        entity: input.entity,
        seedPrompt: input.seedPrompt,
        turns: seedTurns(input.seedPrompt),
      };
      return [result, ...prev];
    });
    return result;
  }, []);

  const getChat = useCallback((id: string) => chats.find((chat) => chat.id === id), [chats]);

  const appendTurn = useCallback((id: string, turn: ChatTurn) => {
    setChats((prev) =>
      prev.map((chat) =>
        chat.id === id ? { ...chat, turns: [...chat.turns, turn], updatedAt: new Date().toISOString() } : chat,
      ),
    );
  }, []);

  const setStatus = useCallback((id: string, status: ChatStatus, statusLabel: string) => {
    setChats((prev) => prev.map((chat) => (chat.id === id ? { ...chat, status, statusLabel } : chat)));
  }, []);

  const recents = useMemo(() => [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [chats]);

  const value = useMemo<ChatsStoreValue>(
    () => ({ chats, recents, getChat, startChat, appendTurn, setStatus }),
    [chats, recents, getChat, startChat, appendTurn, setStatus],
  );

  return <ChatsStoreContext.Provider value={value}>{children}</ChatsStoreContext.Provider>;
}

export function useChatsStore(): ChatsStoreValue {
  const ctx = useContext(ChatsStoreContext);
  if (!ctx) throw new Error("useChatsStore must be used within a ChatsStoreProvider");
  return ctx;
}
