/**
 * The global "graph coming alive" counts strip (day-zero spec §3.2).
 *
 * Appears near the masthead on first connect and climbs live, then fades once
 * the graph is fully connected. AGGREGATE, NON-PII only — never a named entity.
 */
import type { CountsEntry } from "@/lib/home-discovery";
import { ArrowUpIcon } from "@phosphor-icons/react";

export function CountsStrip({ counts, climbing }: { counts: CountsEntry[]; climbing: boolean }) {
  const parts = counts.filter((c) => c.value > 0);
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] border-[0.5px] border-border bg-muted/30 px-3.5 py-2.5">
      <span className="text-[12px] font-medium text-foreground">
        {climbing ? "Sketch is reading your world…" : "Sketch read your world."}
      </span>
      <span className="flex items-center gap-1.5 font-mono text-[12px] tabular-nums text-muted-foreground">
        {parts.length === 0 ? (
          <span>starting…</span>
        ) : (
          parts.map((c, i) => (
            <span key={c.label}>
              <span className="font-semibold text-foreground">{c.value.toLocaleString()}</span> {c.label}
              {i < parts.length - 1 ? " · " : ""}
            </span>
          ))
        )}
        {climbing && <ArrowUpIcon size={11} weight="bold" className="text-emerald-500" aria-hidden />}
      </span>
    </div>
  );
}
