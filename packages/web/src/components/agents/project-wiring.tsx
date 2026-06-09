/**
 * Shared **wiring** model + list for a project — used by both the project drawer
 * and the standalone detail page so the "is this plumbed?" logic lives in one
 * place.
 *
 * A project's operational bindings (its team, its to-do board, its repo) each
 * show up as one row: done rows read "Set"; pending rows carry a single minimal
 * action (the Add-integration ghost-button style). Same list whether the project
 * is freshly born or fully wired.
 */
import type { AtlasProject, Project } from "@/lib/agents-types";
import { CheckIcon, DatabaseIcon, GithubLogoIcon, PlusIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { Button } from "@sketch/ui/components/button";
import { cn } from "@sketch/ui/lib/utils";
import { buildReadiness } from "./project-build";

/** One binding in the wiring list — either set (`done`) or awaiting an action. */
export interface WiringStep {
  key: "team" | "board" | "repo";
  /** Stable noun shown on the left: "Team" · "Board" · "Repo". */
  title: string;
  /** Done: the bound value. Pending: what it needs. */
  detail: string;
  done: boolean;
  /** Atlas's rationale on a proposed board — shown as a muted second line. */
  rationale?: string;
  /** Pending action button label. */
  action?: string;
  /** A one-tap confirm of a graph-proposed binding (✓) vs. opening a setup flow (+). */
  oneTap?: boolean;
}

/**
 * Derive the wiring list from the project's bindings. Team appears only while
 * unstaffed (the Team roster covers it once posted); Board appears when Atlas
 * runs here; Repo when the project has build wiring (so Sketch can build here).
 */
export function wiringSteps(project: Project, atlas?: AtlasProject): WiringStep[] {
  const steps: WiringStep[] = [];

  if (project.team.length === 0) {
    steps.push({ key: "team", title: "Team", detail: "No agent posted yet", done: false, action: "Assign an agent" });
  }

  if (atlas) {
    const board = atlas.system
      ? atlas.container
        ? `${atlas.system} · ${atlas.container}`
        : atlas.system
      : "Light store";
    if (atlas.state === "proposed") {
      steps.push({
        key: "board",
        title: "Board",
        detail: `Atlas proposes ${board}`,
        done: false,
        rationale: atlas.rationale,
        action: "Confirm board",
        oneTap: true,
      });
    } else if (atlas.state === "light-store") {
      steps.push({
        key: "board",
        title: "Board",
        detail: "Tracking in Sketch's light store",
        done: false,
        action: "Link a board",
      });
    } else {
      steps.push({ key: "board", title: "Board", detail: `to-dos → ${board}`, done: true });
    }
  }

  if (project.forge) {
    const { ready, missing } = buildReadiness(project.forge);
    steps.push({
      key: "repo",
      title: "Repo",
      detail: ready ? `code → ${project.forge?.repo}` : `build needs ${missing.join(" · ").toLowerCase()}`,
      done: ready,
      action: ready ? undefined : missing.includes("Repo") ? "Link a repo" : "Pair a machine",
    });
  }

  return steps;
}

export function WiringList({ steps }: { steps: WiringStep[] }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      {steps.map((step, i) => (
        <WiringRow key={step.key} step={step} isLast={i === steps.length - 1} />
      ))}
    </div>
  );
}

function WiringRow({ step, isLast }: { step: WiringStep; isLast: boolean }) {
  const Icon = step.key === "repo" ? GithubLogoIcon : step.key === "board" ? DatabaseIcon : UsersThreeIcon;

  return (
    <div className={cn("flex items-center gap-3 px-4 py-3", isLast ? "" : "border-b border-border")}>
      <Icon size={17} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{step.title}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{step.detail}</p>
        {step.rationale ? <p className="mt-1 text-xs italic text-muted-foreground/80">{step.rationale}</p> : null}
      </div>
      {step.done ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="size-2 rounded-full bg-success" aria-hidden />
          <span className="text-xs text-muted-foreground">Set</span>
        </span>
      ) : step.action ? (
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
        >
          {step.oneTap ? (
            <CheckIcon size={13} weight="bold" aria-hidden />
          ) : (
            <PlusIcon size={13} weight="bold" aria-hidden />
          )}
          {step.action}
        </Button>
      ) : null}
    </div>
  );
}
