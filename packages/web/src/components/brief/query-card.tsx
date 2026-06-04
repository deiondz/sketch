import type { AdminItem } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { cn } from "@sketch/ui/lib/utils";
import { ActionButton } from "./action-button";
import { RowButton } from "./row-button";

/**
 * Compact admin / finance rows — a leading glyph and a single truncated line.
 * Clicking opens the full text in the drawer; the action button acts directly.
 */
export function QueryCard({ items }: { items: AdminItem[] }) {
  const ui = useBriefUi();

  return (
    <div className="flex flex-col">
      {items.map((item, index) => (
        <RowButton
          key={item.text}
          onClick={() => ui.openDetail({ kind: "admin", item })}
          className={cn(
            "group flex items-center gap-3 py-2.5",
            index !== items.length - 1 && "border-b border-border/50",
          )}
        >
          <span className="shrink-0 text-[14px] leading-none" aria-hidden>
            {item.glyph}
          </span>
          <p className="min-w-0 flex-1 truncate text-[12.5px] text-foreground">{item.text}</p>
          {item.action ? <ActionButton action={item.action} className="shrink-0" /> : null}
        </RowButton>
      ))}
    </div>
  );
}
