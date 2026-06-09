import type { ReactNode } from "react";

import { cn } from "@sketch/ui/lib/utils";

interface PageHeaderProps {
  /** Page title. Rendered at the standard tab-title scale. */
  title: string;
  /** Optional one-line description under the title. */
  description?: ReactNode;
  /** Optional right-aligned slot for primary actions or summary stats. */
  actions?: ReactNode;
  /** Extra classes on the header wrapper. */
  className?: string;
}

/**
 * PageHeader — the standard masthead for a data tab.
 *
 * This is the single source of truth for tab-level title treatment, matched to
 * the Usage tab (the canonical reference): a `text-[22px] font-medium` title
 * over a `text-[13px]` muted description, with an optional right-aligned actions
 * slot for the tab's primary control or summary stats. Keeping this in one place
 * is what stops per-tab headers from drifting in weight, size, and spacing.
 */
export function PageHeader({ title, description, actions, className }: PageHeaderProps) {
  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <div className="min-w-0">
        <h1 className="text-[22px] font-medium text-foreground">{title}</h1>
        {description ? <p className="mt-1 text-[13px] text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-3">{actions}</div> : null}
    </div>
  );
}
