import { cn } from "@sketch/ui/lib/utils";
import type { ReactNode } from "react";

/**
 * A clickable row that may contain its own buttons (e.g. an action). Rendered as
 * a focusable div rather than a <button> so nested buttons stay valid HTML, while
 * keeping keyboard activation.
 */
export function RowButton({
  onClick,
  className,
  children,
}: {
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: row contains a nested action <button>, so it cannot itself be a <button>
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      className={cn("cursor-pointer outline-none focus-visible:bg-muted/40", className)}
    >
      {children}
    </div>
  );
}
