import type { BriefAction } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { createWebChatConversationId } from "@/lib/chat-target";
import { useChatsStore } from "@/lib/chats-store";
import { cn } from "@sketch/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { resolveActionVisual } from "./action-registry";

/**
 * The single, type-aware action button used across the Brief. Clicking it starts
 * a Sketch chat seeded with `action.prompt` and opens it in the drawer over Home
 * (`/home?chat=:id`) — the chat is real the instant it starts, so it also appears
 * in the sidebar Recents. From the drawer the user can quick-verb (Draft it /
 * Echo takes it) or expand to the full chat. `intent: "primary"` is the yellow
 * accent style.
 */
export function ActionButton({
  action,
  className,
  stopPropagation = true,
}: {
  action: BriefAction;
  className?: string;
  stopPropagation?: boolean;
}) {
  const navigate = useNavigate();
  const ui = useBriefUi();
  const { startChat } = useChatsStore();
  const visual = resolveActionVisual(action);
  const Icon = visual.icon;
  const label = action.label ?? visual.defaultLabel;
  const isPrimary = action.intent === "primary";

  return (
    <button
      type="button"
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation();
        ui.close();
        const id = createWebChatConversationId();
        startChat({
          id,
          title: action.linkedEntity?.name ?? label,
          seedPrompt: action.prompt,
          entity: action.linkedEntity ? { name: action.linkedEntity.name } : undefined,
        });
        void navigate({ to: "/home", search: { chat: id } });
      }}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full text-[12px] font-medium",
        "transition-[background-color,border-color,color] duration-150 ease-out",
        isPrimary
          ? "bg-[#FEED01] px-3.5 py-1.5 text-[#412402] hover:bg-[#FEED01]/85"
          : cn(
              "border-[0.5px] border-border bg-transparent px-3 py-1 text-muted-foreground",
              "hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground",
            ),
        className,
      )}
    >
      <Icon size={13} weight="bold" aria-hidden />
      {label}
    </button>
  );
}
