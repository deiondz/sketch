import { CaretDownIcon, LockSimpleIcon, WrenchIcon } from "@phosphor-icons/react";
/**
 * The shared **Tools** gate — an agent's *internal* runtime capabilities, drawn
 * from the real `AGENT_TOOL_CATALOG` (the same names `canUseTool` gates on).
 * Tools are a permission surface, not a creative one: binary allow/deny, bounded,
 * system-defined. So this renders low-emphasis — a collapsed summary that opens
 * to a grouped checklist (Built-in · Sketch).
 *
 * Tools have no autonomy dial (they're allow/deny). The *consequential* ones —
 * those that leave the building (send a message, write, run code) — carry a
 * "needs approval" flag instead; that's where the leash lives, matching the
 * runtime (autonomy is otherwise a posture in the instructions).
 */
import { AGENT_TOOL_CATALOG, type AgentToolCatalogEntry } from "@sketch/shared";
import { cn } from "@sketch/ui/lib/utils";
import { useState } from "react";

const CATEGORY_LABELS: Record<AgentToolCatalogEntry["category"], string> = {
  builtin: "Built-in",
  sketch: "Sketch",
};

const ENTRIES_BY_CATEGORY = AGENT_TOOL_CATALOG.reduce<Record<string, AgentToolCatalogEntry[]>>((acc, entry) => {
  if (!acc[entry.category]) acc[entry.category] = [];
  acc[entry.category].push(entry);
  return acc;
}, {});

export function AgentToolsGate({
  toolNames,
  approvalToolNames = [],
}: { toolNames: string[]; approvalToolNames?: string[] }) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState<Set<string>>(new Set(toolNames));
  const approval = new Set(approvalToolNames);
  const total = AGENT_TOOL_CATALOG.length;

  const toggle = (name: string) =>
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const enabledLabels = AGENT_TOOL_CATALOG.filter((e) => enabled.has(e.name)).map((e) => e.label);
  const approvalOn = AGENT_TOOL_CATALOG.filter((e) => enabled.has(e.name) && approval.has(e.name)).length;

  return (
    <div className="overflow-hidden rounded-xl border-[0.5px] border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted/50 text-muted-foreground">
          <WrenchIcon size={15} weight="bold" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-foreground">
            {enabled.size} of {total} tools on
            {approvalOn > 0 ? (
              <span className="ml-2 font-normal text-muted-foreground">· {approvalOn} need approval</span>
            ) : null}
          </p>
          <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{enabledLabels.join(" · ")}</p>
        </div>
        <CaretDownIcon
          size={14}
          weight="bold"
          aria-hidden
          className={cn("shrink-0 text-muted-foreground/60 transition-transform", open && "rotate-180")}
        />
      </button>

      {open ? (
        <div className="space-y-3 border-t border-border/50 px-4 py-3">
          {(Object.entries(ENTRIES_BY_CATEGORY) as [AgentToolCatalogEntry["category"], AgentToolCatalogEntry[]][]).map(
            ([category, entries]) => (
              <div key={category} className="space-y-1">
                <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">
                  {CATEGORY_LABELS[category]}
                </p>
                {entries.map((entry) => {
                  const on = enabled.has(entry.name);
                  const needsApproval = approval.has(entry.name);
                  return (
                    <label
                      key={entry.name}
                      className="flex cursor-pointer items-start gap-2.5 rounded-md px-1 py-1.5 transition-colors hover:bg-muted/40"
                    >
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggle(entry.name)}
                        className="mt-0.5 size-3.5 shrink-0 rounded border-border accent-emerald-500"
                      />
                      <div className={cn("min-w-0 flex-1", !on && "opacity-55")}>
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] font-medium text-foreground">
                          {entry.label}
                          {needsApproval ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-[1px] text-[9px] font-medium text-amber-700 dark:text-amber-400">
                              <LockSimpleIcon size={9} weight="fill" aria-hidden />
                              needs approval
                            </span>
                          ) : null}
                        </p>
                        <p className="text-[11px] leading-relaxed text-muted-foreground">{entry.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
