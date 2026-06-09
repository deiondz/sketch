/**
 * The **Projects index** — a discovery prototype for "should Projects be its own
 * tab?". Renders projects as a first-class destination: the work-unit that the
 * graph and the agent team organize around.
 *
 * The load-bearing idea: a project is *born* (the graph clusters it, or you
 * define it) and then *needs wiring* — a board for its todos, a repo for its
 * code. So the index pins the **Needs wiring** backlog on top (the "big deal"
 * step a new project demands) and lists the wired, running ones below.
 *
 * Pure presentation over {@link fetchMockProjects}; clicking a project opens the
 * existing project detail (the convergence surface: slice · team · wiring ·
 * activity).
 */
import type { ProjectListItem, ProjectWiring } from "@/lib/agents-types";
import { CaretRightIcon, GithubLogoIcon, PlusIcon, SparkleIcon } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { StatusPill } from "./status-pill";
import { PlatformIcon, platformLabel } from "./surface-badge";

const NEEDS_YOU: ProjectWiring[] = ["needs-wiring", "unstaffed"];

export function ProjectsIndex({ projects }: { projects: ProjectListItem[] }) {
  const needsWiring = projects.filter((p) => NEEDS_YOU.includes(p.wiring));
  const active = projects.filter((p) => !NEEDS_YOU.includes(p.wiring));

  return (
    <div className="mx-auto box-content max-w-4xl px-10 py-8">
      <header className="mb-7 flex items-start justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted-foreground">Your work</p>
          <h1 className="mt-3 font-serif text-[30px] font-medium leading-[1.1] tracking-[-0.01em] text-foreground">
            Projects
          </h1>
          <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-muted-foreground">
            Each project is a slice of the graph your agents work inside. The graph proposes one when a workstream
            emerges; you confirm where its code lives and where its todos land.
          </p>
        </div>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border-[0.5px] border-border bg-card px-3.5 py-2 text-[12.5px] font-medium text-foreground transition-colors hover:border-foreground/25 hover:bg-muted/40"
        >
          <PlusIcon size={14} weight="bold" aria-hidden />
          New project
        </button>
      </header>

      {needsWiring.length > 0 ? (
        <>
          <SectionLabel label="Needs wiring" note={`${needsWiring.length} born · not plumbed yet`} accent />
          <div className="flex flex-col gap-2.5">
            {needsWiring.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </div>
        </>
      ) : null}

      <SectionLabel label="Active" note={`${active.length} wired · running`} />
      <div className="flex flex-col gap-2.5">
        {active.map((project) => (
          <ProjectRow key={project.id} project={project} />
        ))}
      </div>
    </div>
  );
}

const WIRING_META: Record<ProjectWiring, { label: string; className: string }> = {
  wired: { label: "Wired", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
  "needs-wiring": { label: "Needs wiring", className: "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]" },
  "light-store": { label: "Light store", className: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
  unstaffed: { label: "Unstaffed", className: "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]" },
};

function ProjectRow({ project }: { project: ProjectListItem }) {
  const needsYou = NEEDS_YOU.includes(project.wiring);
  const wiring = WIRING_META[project.wiring];

  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: project.id }}
      className={cn(
        "group rounded-xl border-[0.5px] bg-card p-4 transition-colors hover:bg-muted/30",
        needsYou ? "border-[#FEED01]/45 hover:border-[#FEED01]/70" : "border-border hover:border-foreground/20",
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-[14.5px] font-semibold text-foreground">{project.name}</span>
            <span className="rounded-full border-[0.5px] border-border bg-muted/40 px-2 py-[2px] font-mono text-[9px] uppercase tracking-[0.06em] text-muted-foreground">
              {project.origin === "defined" ? "Defined" : "From the graph"}
            </span>
            <span
              className={cn(
                "ml-auto inline-flex shrink-0 items-center rounded-full px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.07em]",
                wiring.className,
              )}
            >
              {wiring.label}
            </span>
          </div>

          <p className="mt-1 text-[12.5px] text-muted-foreground">
            {[project.client, project.owner].filter((v) => v && v !== "—").join(" · ") || "Internal"}
          </p>

          <div className="mt-2">
            <StatusPill status={project.status} detail={project.state} />
          </div>

          {needsYou ? (
            <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-[#FEED01]/10 px-3 py-2">
              <SparkleIcon
                size={13}
                weight="fill"
                aria-hidden
                className="shrink-0 text-[#9a7b00] dark:text-[#FEED01]"
              />
              <span className="text-[12px] text-foreground/80">{project.wiringNote}</span>
              <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-[#FEED01] px-2.5 py-[3px] text-[11.5px] font-medium text-[#412402]">
                Wire up
                <CaretRightIcon size={11} weight="bold" aria-hidden />
              </span>
            </div>
          ) : (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.05em] text-muted-foreground/70">
              <span className="inline-flex items-center gap-1">
                <PlatformIcon platform={project.platform} size={11} />
                {project.channelName} · {platformLabel(project.platform)}
              </span>
              {project.taskTarget ? (
                <>
                  <span className="text-muted-foreground/30">·</span>
                  <span>todos → {project.taskTarget}</span>
                </>
              ) : null}
              {project.repo ? (
                <>
                  <span className="text-muted-foreground/30">·</span>
                  <span className="inline-flex items-center gap-1">
                    <GithubLogoIcon size={11} weight="fill" aria-hidden />
                    {project.repo}
                  </span>
                </>
              ) : null}
            </p>
          )}
        </div>

        {project.team.length > 0 ? (
          <div className="flex shrink-0 -space-x-1.5">
            {project.team.map((member) => (
              <span
                key={member.id}
                title={member.name}
                aria-label={member.name}
                className="flex size-[26px] items-center justify-center rounded-full border-[0.5px] border-border bg-background text-[13px]"
              >
                {member.glyph}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </Link>
  );
}

function SectionLabel({ label, note, accent }: { label: string; note: string; accent?: boolean }) {
  return (
    <div className="mb-3 mt-9 flex items-baseline justify-between border-b border-border/60 pb-2 first:mt-0">
      <span
        className={cn(
          "font-mono text-[11px] uppercase tracking-[0.12em]",
          accent ? "text-[#9a7b00] dark:text-[#FEED01]" : "text-muted-foreground",
        )}
      >
        {label}
      </span>
      <span className="font-mono text-[10px] tracking-[0.04em] text-muted-foreground/80">{note}</span>
    </div>
  );
}
