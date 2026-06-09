/**
 * Floating dev switcher for the Projects surface (classic ↔ streamlined).
 *
 * Mounted only on the `/projects` routes (so it doesn't clutter the rest of the
 * app), it flips between the original dense index + scroll detail and the
 * fresh-lens streamlined pass. A comparison affordance for the Projects UX
 * task, not a shipping control. Sits above the nav switcher's corner so the two
 * don't overlap.
 */
import { type ProjectView, setProjectView, useProjectView } from "@/lib/project-view";
import { cn } from "@sketch/ui/lib/utils";

const OPTIONS: { id: ProjectView; label: string }[] = [
  { id: "streamlined", label: "New" },
  { id: "classic", label: "Classic" },
];

export function ProjectViewSwitcher() {
  const view = useProjectView();

  return (
    <fieldset
      className="fixed bottom-16 right-4 z-50 m-0 flex items-center gap-1 rounded-full border border-border bg-background/95 p-1 pl-3 shadow-md backdrop-blur"
      aria-label="Projects view"
    >
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">projects</span>
      {OPTIONS.map((option) => {
        const active = option.id === view;
        return (
          <button
            key={option.id}
            type="button"
            onClick={() => setProjectView(option.id)}
            aria-pressed={active}
            className={cn(
              "rounded-full px-3 py-[5px] text-[12px] font-medium transition-colors duration-100",
              active
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </fieldset>
  );
}
