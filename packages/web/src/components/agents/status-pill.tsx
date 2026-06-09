/**
 * The status vocabulary rendered as a consistent visual language — color +
 * glyph — used on project rows, agent chips, and the project header.
 *
 *   ● Working      (emerald, pulses)   — acting right now
 *   ○ Standing by  (muted)             — idle, woken on its triggers
 *   ⚠ Waiting on you (brand yellow)    — needs a human tap
 *   ⏸ Paused       (muted)
 *   ⚠ Unstaffed    (dashed yellow)     — no agent owns this project yet
 */
import type { AgentStatus } from "@/lib/agents-types";
import { cn } from "@sketch/ui/lib/utils";

interface StatusMeta {
  label: string;
  dotClass: string;
  textClass: string;
}

const STATUS_META: Record<AgentStatus, StatusMeta> = {
  working: { label: "Working", dotClass: "bg-emerald-500", textClass: "text-emerald-600 dark:text-emerald-400" },
  "standing-by": { label: "Standing by", dotClass: "bg-muted-foreground/50", textClass: "text-muted-foreground" },
  waiting: { label: "Waiting on you", dotClass: "bg-[#FEED01]", textClass: "text-[#9a7b00] dark:text-[#FEED01]" },
  paused: { label: "Paused", dotClass: "bg-muted-foreground/40", textClass: "text-muted-foreground" },
  unstaffed: { label: "Unstaffed", dotClass: "bg-transparent", textClass: "text-[#9a7b00] dark:text-[#FEED01]" },
};

export function statusLabel(status: AgentStatus): string {
  return STATUS_META[status].label;
}

/** Just the status dot — for compact chips. */
export function StatusDot({ status, className }: { status: AgentStatus; className?: string }) {
  const meta = STATUS_META[status];
  if (status === "working") {
    return (
      <span className={cn("relative inline-flex size-[7px] shrink-0", className)} role="img" aria-label="Working">
        <span
          className="absolute inset-0 rounded-full bg-emerald-500"
          style={{
            boxShadow: "0 0 0 3px rgba(16, 185, 129, 0.18)",
            animation: "sketch-pulse 1.4s ease-in-out infinite",
          }}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-[7px] shrink-0 rounded-full",
        meta.dotClass,
        status === "unstaffed" && "border border-dashed border-[#9a7b00]/60 dark:border-[#FEED01]/60",
        className,
      )}
    />
  );
}

export function StatusPill({
  status,
  detail,
  className,
}: {
  status: AgentStatus;
  detail?: string;
  className?: string;
}) {
  const meta = STATUS_META[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[12px]", className)}>
      <StatusDot status={status} />
      <span className={cn("font-medium", meta.textClass)}>{meta.label}</span>
      {detail ? <span className="truncate text-muted-foreground">· {detail}</span> : null}
    </span>
  );
}
