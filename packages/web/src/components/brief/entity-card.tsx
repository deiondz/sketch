import type { Workstream } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { cn } from "@sketch/ui/lib/utils";
import { ActionButton } from "./action-button";
import { RowButton } from "./row-button";

/**
 * A compact workstream row — title + owner on one line. Clicking opens the full
 * detail in the drawer; the action button acts directly.
 */
export function EntityCard({ workstream, isLast }: { workstream: Workstream; isLast: boolean }) {
  const ui = useBriefUi();

  return (
    <RowButton
      onClick={() => ui.openDetail({ kind: "workstream", workstream })}
      className={cn("group flex w-full items-center gap-3 py-2.5", !isLast && "border-b border-border/50")}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-foreground">{workstream.title}</p>
        <p className="truncate text-[11.5px] text-muted-foreground">{workstream.owner}</p>
      </div>
      <ActionButton action={workstream.action} className="shrink-0" />
    </RowButton>
  );
}
