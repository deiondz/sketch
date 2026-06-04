import type { PipelineRow, PipelineStage } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { cn } from "@sketch/ui/lib/utils";
import { ActionButton } from "./action-button";
import { RowButton } from "./row-button";

const STAGE_META: Record<PipelineStage, { dot: string; label: string }> = {
  owed: { dot: "bg-red-500", label: "Owed follow-up" },
  warm: { dot: "bg-amber-400", label: "Warm" },
  inbound: { dot: "bg-emerald-500", label: "Inbound" },
  stuck: { dot: "bg-orange-400", label: "Stuck" },
  cold: { dot: "bg-sky-400", label: "Cold" },
};

/**
 * Demo pipeline as compact rows — a stage dot, prospect, and its action. Clicking
 * a row opens detail in the drawer; the action button drafts directly.
 */
export function DemoPipeline({ rows }: { rows: PipelineRow[] }) {
  const ui = useBriefUi();

  return (
    <div className="flex flex-col">
      {rows.map((row, index) => {
        const meta = STAGE_META[row.stage];
        return (
          <RowButton
            key={row.prospect}
            onClick={() => ui.openDetail({ kind: "pipeline", row })}
            className={cn(
              "group flex items-center gap-3 py-2.5",
              index !== rows.length - 1 && "border-b border-border/50",
            )}
          >
            <span className={cn("size-1.5 shrink-0 rounded-full", meta.dot)} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-foreground">{row.prospect}</p>
              <p className="truncate text-[11.5px] text-muted-foreground">{row.signal}</p>
            </div>
            <span className="hidden w-[110px] shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/80 sm:block">
              {meta.label}
            </span>
            <ActionButton action={row.action} className="shrink-0" />
          </RowButton>
        );
      })}
    </div>
  );
}
