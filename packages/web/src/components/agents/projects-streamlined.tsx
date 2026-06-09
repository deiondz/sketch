/**
 * The **streamlined Projects index** — a fresh-lens pass.
 *
 * The load-bearing idea, taken at face value: a project's identity *is* its
 * place in the lifecycle — **born → needs wiring → active**. So the page is built
 * on that spine and nothing else. Everything that didn't earn its place at a
 * glance (serif title, "Your work" eyebrow, origin badge, emoji team avatars,
 * the triple-expressed wiring callout) is gone.
 *
 * Two calm groups:
 * - **Needs you** — projects born but not plumbed (a board to confirm, a repo to
 *   link, no agent posted). One quiet signal: a brand-accent dot + the one-line
 *   reason. No filled cards.
 * - **Active** — wired and running. Whisper-quiet rows: name · who · state · a
 *   muted line of where its todos land and what repo it builds.
 *
 * A row doesn't navigate — it opens the {@link ProjectDrawer}, the same side
 * sheet the graph uses for any entity, where the board / repo / team get set.
 * Pure presentation over {@link fetchMockProjects}; the backend seam is unchanged.
 */
import type { ProjectListItem, ProjectWiring } from "@/lib/agents-types";
import { CaretRightIcon, PlusIcon } from "@phosphor-icons/react";
import { Button } from "@sketch/ui/components/button";
import { PageHeader } from "@sketch/ui/components/page-header";
import { useState } from "react";
import { type DrawerTarget, ProjectDrawer } from "./project-drawer";

const NEEDS_YOU: ProjectWiring[] = ["needs-wiring", "unstaffed"];

export function ProjectsStreamlined({ projects }: { projects: ProjectListItem[] }) {
  const [target, setTarget] = useState<DrawerTarget>(null);
  const needsYou = projects.filter((p) => NEEDS_YOU.includes(p.wiring));
  const active = projects.filter((p) => !NEEDS_YOU.includes(p.wiring));
  const openProject = (id: string) => setTarget({ mode: "view", id });

  return (
    <div className="mx-auto box-content max-w-4xl px-10 py-8">
      <PageHeader
        className="mb-7"
        title="Projects"
        description="Each project is a slice of the graph your agents work inside. Born from the graph or defined by you — then wired to where its code and to-dos live."
        actions={
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1.5 hover:bg-brand-accent/8"
            onClick={() => setTarget({ mode: "create" })}
          >
            <PlusIcon size={14} weight="bold" aria-hidden />
            New project
          </Button>
        }
      />

      {needsYou.length > 0 ? (
        <section>
          <GroupLabel label="Needs you" note={`${needsYou.length} born · not wired yet`} accent />
          <div className="flex flex-col gap-1">
            {needsYou.map((project) => (
              <NeedsYouRow key={project.id} project={project} onOpen={openProject} />
            ))}
          </div>
        </section>
      ) : null}

      <section>
        <GroupLabel label="Active" note={`${active.length} wired · running`} />
        {active.length > 0 ? (
          <div className="flex flex-col gap-1">
            {active.map((project) => (
              <ActiveRow key={project.id} project={project} onOpen={openProject} />
            ))}
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-border py-8 text-center text-[12.5px] text-muted-foreground">
            Nothing running yet — wire up a project above to put your team on it.
          </p>
        )}
      </section>

      <ProjectDrawer target={target} onOpenChange={(o) => !o && setTarget(null)} />
    </div>
  );
}

/**
 * A born-but-unplumbed project. Minimal: a brand-accent dot is the only "needs
 * you" signal; the subtitle is the reason. No filled card, no accent bar.
 */
function NeedsYouRow({ project, onOpen }: { project: ProjectListItem; onOpen: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(project.id)}
      className="group flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left transition-colors hover:bg-muted/40"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-brand-accent" />
      <div className="min-w-0 flex-1">
        <span className="text-[14px] font-medium text-foreground">{project.name}</span>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">
          {project.wiringNote ?? "Needs wiring"}
          {project.client ? <span className="text-muted-foreground/60"> · {project.client}</span> : null}
        </p>
      </div>
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.07em] text-muted-foreground/60 group-hover:text-foreground">
        Wire up
      </span>
      <CaretRightIcon
        size={14}
        aria-hidden
        className="shrink-0 text-muted-foreground/30 group-hover:text-muted-foreground"
      />
    </button>
  );
}

/** A wired, running project — whisper-quiet. Name · who · state · where work lands. */
function ActiveRow({ project, onOpen }: { project: ProjectListItem; onOpen: (id: string) => void }) {
  const who = [project.client, project.owner].filter((v) => v && v !== "—").join(" · ");
  const lands = [
    project.taskTarget ? `to-dos → ${project.taskTarget}` : null,
    project.repo ? `repo ${project.repo}` : null,
  ].filter(Boolean);

  return (
    <button
      type="button"
      onClick={() => onOpen(project.id)}
      className="group flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left transition-colors hover:bg-muted/40"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className="text-[14px] font-medium text-foreground">{project.name}</span>
          {who ? <span className="text-[12px] text-muted-foreground">{who}</span> : null}
        </div>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground/90">{project.state}</p>
        {lands.length > 0 ? (
          <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted-foreground/60">
            {lands.join("  ·  ")}
          </p>
        ) : null}
      </div>
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/70">
        {project.team.length} {project.team.length === 1 ? "agent" : "agents"}
      </span>
      <CaretRightIcon
        size={14}
        aria-hidden
        className="shrink-0 text-muted-foreground/30 group-hover:text-muted-foreground"
      />
    </button>
  );
}

function GroupLabel({ label, note, accent }: { label: string; note: string; accent?: boolean }) {
  return (
    <div className="mb-3 mt-9 flex items-baseline justify-between border-b border-border/60 pb-2 first:mt-0">
      <span
        className={[
          "font-mono text-[11px] uppercase tracking-[0.12em]",
          accent ? "text-[#8B7A00] dark:text-brand-accent" : "text-muted-foreground",
        ].join(" ")}
      >
        {label}
      </span>
      <span className="font-mono text-[10px] tracking-[0.04em] text-muted-foreground/70">{note}</span>
    </div>
  );
}
