/**
 * The Chats surface — the full-page index of web Sketch chats and the
 * conversation view. Same data as the sidebar Recents (the `Show all →` target),
 * expanded + searchable and status-grouped (Needs input / Working / Recent).
 *
 * Web-only: these are your conversations with Sketch in the browser. Slack /
 * WhatsApp threads and Echo's contact conversations do not appear here (those
 * live in Agents → Echo → Activity). Frontend-only over the in-session chats
 * store; backend seam is `api.chats.*`.
 */
import { type ChatStatus, type ChatSummary, STATUS_GROUP_LABEL, STATUS_ORDER } from "@/lib/chats-mock";
import { useChatsStore } from "@/lib/chats-store";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";
import { Link, createRoute, useParams } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { dashboardRoute } from "./dashboard";

export const chatsRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/chats",
  component: ChatsIndexPage,
});

export const chatDetailRoute = createRoute({
  getParentRoute: () => dashboardRoute,
  path: "/chats/$chatId",
  component: ChatDetailPage,
});

const STATUS_DOT: Record<ChatStatus, string> = {
  "needs-input": "bg-[#FEED01]",
  working: "bg-amber-500",
  recent: "bg-transparent border-[1.5px] border-muted-foreground/40",
};

function ChatsIndexPage() {
  const { recents } = useChatsStore();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return recents;
    return recents.filter(
      (chat) =>
        chat.title.toLowerCase().includes(q) ||
        chat.preview.toLowerCase().includes(q) ||
        chat.entity?.name.toLowerCase().includes(q),
    );
  }, [recents, query]);

  return (
    <div className="mx-auto box-content max-w-4xl px-10 py-8">
      <header>
        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Web · Sketch</p>
        <h1 className="mt-2 text-[22px] font-medium text-foreground">Chats</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">Your conversations with Sketch in the browser.</p>
      </header>

      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search chats…"
        className="mt-6 w-full rounded-[8px] border-[0.5px] border-border bg-transparent px-3 py-2 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-foreground/25"
      />

      <div className="mt-8 flex flex-col gap-8">
        {STATUS_ORDER.map((status) => {
          const chats = filtered.filter((chat) => chat.status === status);
          if (chats.length === 0) return null;
          return <ChatGroup key={status} status={status} chats={chats} />;
        })}
        {filtered.length === 0 && <p className="text-[13px] text-muted-foreground/70">No chats match “{query}”.</p>}
      </div>
    </div>
  );
}

function ChatGroup({ status, chats }: { status: ChatStatus; chats: ChatSummary[] }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <span className={cn("size-[7px] shrink-0 rounded-full", STATUS_DOT[status])} aria-hidden />
        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          {STATUS_GROUP_LABEL[status]}
        </span>
      </div>
      <div className="flex flex-col">
        {chats.map((chat, index) => (
          <ChatIndexRow key={chat.id} chat={chat} isLast={index === chats.length - 1} />
        ))}
      </div>
    </section>
  );
}

function ChatIndexRow({ chat, isLast }: { chat: ChatSummary; isLast: boolean }) {
  return (
    <Link
      to="/chats/$chatId"
      params={{ chatId: chat.id }}
      className={cn("group flex items-start gap-3 py-3 transition-colors", !isLast && "border-b border-border/50")}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-medium text-foreground">{chat.title}</span>
          {chat.entity ? (
            <span className="rounded-full bg-foreground/[0.06] px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.07em] text-muted-foreground">
              {chat.entity.name}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 truncate text-[12px] text-muted-foreground">{chat.preview}</p>
      </div>
      <span className="shrink-0 pt-0.5 text-[11px] text-muted-foreground/70">{chat.statusLabel}</span>
    </Link>
  );
}

function ChatDetailPage() {
  const { chatId } = useParams({ from: chatDetailRoute.id });
  const { getChat } = useChatsStore();
  const chat = getChat(chatId);

  if (!chat) {
    return (
      <div className="mx-auto box-content max-w-2xl px-10 py-16 text-center">
        <p className="text-[14px] text-muted-foreground">No such chat.</p>
        <Link to="/chats" className="mt-3 inline-block text-[13px] text-foreground underline underline-offset-4">
          Back to all chats
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto box-content max-w-2xl px-10 py-10">
      <Link
        to="/chats"
        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon size={13} aria-hidden /> All chats
      </Link>

      <header className="mt-4 flex items-center gap-2 border-b border-border/60 pb-4">
        <span className={cn("size-[8px] shrink-0 rounded-full", STATUS_DOT[chat.status])} aria-hidden />
        <h1 className="min-w-0 flex-1 truncate text-[18px] font-semibold text-foreground">{chat.title}</h1>
        <span className="shrink-0 text-[11px] text-muted-foreground">{chat.statusLabel}</span>
      </header>

      <div className="mt-6 flex flex-col gap-5">
        {chat.turns.map((turn) => (
          <div key={turn.id} className={cn("flex flex-col gap-1", turn.role === "you" ? "items-end" : "items-start")}>
            <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">
              {turn.role === "you" ? "You" : "Sketch"}
            </span>
            <p
              className={cn(
                "max-w-[85%] rounded-[12px] px-3.5 py-2.5 text-[13px] leading-relaxed",
                turn.role === "you"
                  ? "bg-foreground/[0.06] text-foreground"
                  : "border-[0.5px] border-border bg-transparent text-foreground/90",
              )}
            >
              {turn.text}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
