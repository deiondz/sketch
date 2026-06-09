/**
 * SketchShell — the layout wrapper around the data-driven sidebar.
 *
 * Renders the Variant F sidebar (wrapped in its own collapse-state provider) on
 * the left and the main pane on the right, with an optional sticky top banner
 * slot. The variant-E top-right workspace toolbar is gone — every navigational
 * destination lives in the sidebar again (the config cluster behind `More`).
 */
import { SketchSidebar, type SketchSidebarProps } from "@/components/sketch/sidebar";
import { SidebarStateProvider } from "@/components/sketch/sidebar-context";
import { cn } from "@sketch/ui/lib/utils";
import type { ReactNode } from "react";

interface SketchShellProps extends SketchSidebarProps {
  /** Optional top banner rendered at the top of the main pane. */
  banner?: ReactNode;
  /** Main pane content. */
  children: ReactNode;
  /** Optional extra classes on the main scroll container. */
  mainClassName?: string;
}

export function SketchShell({ banner, children, mainClassName, ...sidebarProps }: SketchShellProps) {
  return (
    <SidebarStateProvider>
      <div className="flex h-screen w-full bg-background text-foreground">
        <SketchSidebar {...sidebarProps} />
        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {banner && <div className="sticky top-0 z-20 bg-background">{banner}</div>}
          {/* Block-mode scroll container (not flex) so children with
           * `mx-auto max-w-4xl` stretch to the parent width instead of
           * shrinking to their content. */}
          <div className={cn("relative min-h-0 flex-1 overflow-y-auto", mainClassName)}>{children}</div>
        </main>
      </div>
    </SidebarStateProvider>
  );
}
