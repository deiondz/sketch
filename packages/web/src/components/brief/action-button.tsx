import type { BriefAction } from "@/lib/brief-types";
import { chatDraftTarget } from "@/lib/chat-target";
import { cn } from "@sketch/ui/lib/utils";
import { useNavigate } from "@tanstack/react-router";
import { resolveActionVisual } from "./action-registry";

/**
 * The single, type-aware action button used across the Brief. Clicking it opens
 * the real Sketch chat with `action.prompt` pre-filled in the composer — the user
 * can tweak it, then hit send to hand the task to the agent (draft an email,
 * message a teammate, ask Claude to start a ticket, …). `intent: "primary"` is
 * the yellow accent style.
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
  const visual = resolveActionVisual(action);
  const Icon = visual.icon;
  const label = action.label ?? visual.defaultLabel;
  const isPrimary = action.intent === "primary";

  return (
    <button
      type="button"
      onClick={(event) => {
        if (stopPropagation) event.stopPropagation();
        void navigate(chatDraftTarget(action.prompt));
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
