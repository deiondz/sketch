import { ResizableSheetContent, useDrawerWidth } from "@/components/side-drawer";
/**
 * The chat-over-Home drawer.
 *
 * Clicking a Home line item's action opens its Sketch chat in a right-hand
 * drawer over the Brief (you stay on `/home`), seeded with the item's
 * `action.prompt`. The drawer is built on the standardized `side-drawer.tsx`
 * (440px, resizable 360–720). A chat is real the instant it starts, so it
 * appears in the sidebar Recents immediately.
 *
 * Two ways to act:
 *   • Quick verb — chips inside the drawer (~2 taps): pick a channel, then
 *     `[Draft it]` or `[Echo takes it]` (Echo is the only secondary hand-off —
 *     it reaches contacts via Sketch's WhatsApp number). The item reflects the
 *     new state on close.
 *   • Deep / workstream — the expand ⤢ promotes the chat to the full Chats
 *     surface (`/chats/:id`).
 *
 * URL: drawer = `/home?chat=:id` (close stays on `/home`); expand navigates to
 * `/chats/:id` (browser back returns to Home).
 */
import { useChatsStore } from "@/lib/chats-store";
import { ArrowsOutSimpleIcon } from "@phosphor-icons/react";
import { Sheet, SheetDescription, SheetTitle } from "@sketch/ui/components/sheet";
import { cn } from "@sketch/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

const CHANNELS = ["WhatsApp", "Email", "LinkedIn"] as const;
type Channel = (typeof CHANNELS)[number];

export function HomeChatDrawer({ chatId }: { chatId?: string }) {
  const navigate = useNavigate();
  const open = Boolean(chatId);

  return (
    <Sheet open={open} onOpenChange={(next) => !next && navigate({ to: "/home", search: {} })}>
      <DrawerSurface key={chatId}>{chatId ? <DrawerBody chatId={chatId} /> : null}</DrawerSurface>
    </Sheet>
  );
}

/** The resizable right-drawer shell (only mounted while open). */
function DrawerSurface({ children }: { children: React.ReactNode }) {
  const { width, startResize } = useDrawerWidth();
  return (
    <ResizableSheetContent width={width} onResizeStart={startResize}>
      <SheetTitle className="sr-only">Sketch chat</SheetTitle>
      <SheetDescription className="sr-only">Your conversation with Sketch for this item.</SheetDescription>
      {children}
    </ResizableSheetContent>
  );
}

type Step = "channel" | "handoff" | "done";

function DrawerBody({ chatId }: { chatId: string }) {
  const navigate = useNavigate();
  const { getChat, appendTurn, setStatus } = useChatsStore();
  const chat = getChat(chatId);
  const [step, setStep] = useState<Step>("channel");
  const [channel, setChannel] = useState<Channel | null>(null);
  const [confirmation, setConfirmation] = useState<string>("");

  if (!chat) {
    return <p className="px-5 py-12 text-[13px] text-muted-foreground">This chat is no longer available.</p>;
  }

  const pickChannel = (next: Channel) => {
    setChannel(next);
    appendTurn(chat.id, { id: `you-${next}`, role: "you", text: `Follow up via ${next}.` });
    setStep("handoff");
  };

  const draftIt = () => {
    appendTurn(chat.id, {
      id: "sketch-draft",
      role: "sketch",
      text: `Drafting your ${channel} follow-up now — I'll have it ready for you to review and send.`,
    });
    setStatus(chat.id, "needs-input", "draft ready");
    setConfirmation("Draft ready — review it here, or expand to the full chat to edit and send.");
    setStep("done");
  };

  const echoTakes = () => {
    appendTurn(chat.id, {
      id: "sketch-echo",
      role: "sketch",
      text: "Handed to Echo. Echo will reach out from Sketch's WhatsApp number and loop you in the moment there's a reply to approve.",
    });
    setStatus(chat.id, "working", "Echo took it");
    setConfirmation("Echo took it — you'll see the moment it needs you back in your Brief.");
    setStep("done");
  };

  return (
    <>
      {/* Header — title + expand-to-full-surface. */}
      <div className="flex items-center gap-2 p-4">
        <h2 className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">{chat.title}</h2>
        <button
          type="button"
          aria-label="Expand to full chat"
          onClick={() => navigate({ to: "/chats/$chatId", params: { chatId: chat.id } })}
          className="shrink-0 rounded-[6px] p-1.5 text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <ArrowsOutSimpleIcon size={15} aria-hidden />
        </button>
      </div>

      {/* Conversation journey. */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-6">
        {chat.turns.map((turn) => (
          <div key={turn.id} className={cn("flex flex-col gap-1", turn.role === "you" ? "items-end" : "items-start")}>
            <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">
              {turn.role === "you" ? "You" : "Sketch"}
            </span>
            <p
              className={cn(
                "max-w-[90%] rounded-[12px] px-3.5 py-2.5 text-[13px] leading-relaxed",
                turn.role === "you"
                  ? "bg-foreground/[0.06] text-foreground"
                  : "border-[0.5px] border-border bg-transparent text-foreground/90",
              )}
            >
              {turn.text}
            </p>
          </div>
        ))}

        {/* Quick-verb chips. */}
        {step === "channel" && (
          <QuickVerb label="Where?">
            {CHANNELS.map((c) => (
              <Chip key={c} onClick={() => pickChannel(c)}>
                {c}
              </Chip>
            ))}
          </QuickVerb>
        )}

        {step === "handoff" && (
          <QuickVerb label={`Via ${channel}`}>
            <Chip onClick={draftIt} primary>
              Draft it
            </Chip>
            <Chip onClick={echoTakes}>Echo takes it</Chip>
          </QuickVerb>
        )}

        {step === "done" && (
          <p className="rounded-[10px] border-[0.5px] border-border bg-muted/30 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
            {confirmation}
          </p>
        )}
      </div>
    </>
  );
}

function QuickVerb({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-border/60 pt-4">
      <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

function Chip({ onClick, primary, children }: { onClick: () => void; primary?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors",
        primary
          ? "bg-[#FEED01] text-[#412402] hover:bg-[#FEED01]/85"
          : "border-[0.5px] border-border bg-transparent text-muted-foreground hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
