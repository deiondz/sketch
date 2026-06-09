import type { TodoItem } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { cn } from "@sketch/ui/lib/utils";
import { ActionButton } from "./action-button";
import { RowButton } from "./row-button";

const STATUS_DOT: Record<string, string> = {
  "In Progress": "bg-amber-400",
  "In Review": "bg-violet-400",
  Todo: "bg-muted-foreground/40",
};

/**
 * A to-do row — issue key, title, status, from whatever task tool feeds the
 * graph. Clicking opens detail; the action button hands the ticket to Sketch
 * ("Ask Claude to start / continue").
 */
export function TodoRow({ todo, isLast }: { todo: TodoItem; isLast: boolean }) {
  const ui = useBriefUi();

  return (
    <RowButton
      onClick={() => ui.openDetail({ kind: "todo", todo })}
      className={cn("group flex items-center gap-3 py-2.5", !isLast && "border-b border-border/50")}
    >
      <span className="w-[58px] shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{todo.key}</span>
      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{todo.title}</p>
      <span className="hidden items-center gap-1.5 sm:flex">
        <span
          className={cn("size-1.5 rounded-full", STATUS_DOT[todo.status] ?? "bg-muted-foreground/40")}
          aria-hidden
        />
        <span className="w-[78px] font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/80">
          {todo.status}
        </span>
      </span>
      <ActionButton action={todo.action} className="shrink-0" />
    </RowButton>
  );
}
