import { ArrowLeftIcon } from "@/components/sketch/icons";
/**
 * The project detail — a first-class project worked by an agent team. Shows:
 * - the **team**: each project-scoped posting (its job + bound scope) with a
 *   "build mode" handoff that hands you directly to that teammate;
 * - the **activity log**: what the team did *on this project* (observability,
 *   the build → Claude Code delegation trace, and the Daniel moment);
 * - its **sources** (a project is many-to-many with channels).
 */
import type { AgentRole, AtlasProject, Posting, ProjectDetailData } from "@/lib/agents-types";
import { chatDraftTarget } from "@/lib/chat-target";
import {
  ArrowRightIcon,
  ArrowsClockwiseIcon,
  CheckIcon,
  DatabaseIcon,
  PlusIcon,
  SparkleIcon,
} from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ActivityLog } from "./activity-log";
import { AssignDialog, type AssignTarget } from "./assign-dialog";
import { ProjectBuildCard, buildReadiness } from "./project-build";
import { StatusPill } from "./status-pill";
import { PlatformIcon, SourceBadge, platformLabel } from "./surface-badge";

function roleOf(roles: AgentRole[], id: string): AgentRole | undefined {
  return roles.find((r) => r.id === id);
}

export function ProjectDetail({
  data,
  backTo = "/agents",
  backLabel = "All agents",
}: {
  data: ProjectDetailData;
  backTo?: "/agents" | "/projects";
  backLabel?: string;
}) {
  const { project, channel, roles, atlasBinding } = data;
  const [assign, setAssign] = useState<AssignTarget | null>(null);
  const wiringNote = projectWiringNote(data);

  return (
    <div className="mx-auto box-content max-w-3xl px-10 py-8">
      <Link
        to={backTo}
        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon size={13} weight="bold" aria-hidden />
        {backLabel}
      </Link>

      <header className="mt-5">
        <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
          <PlatformIcon platform={channel.platform} size={12} />
          {channel.name} · {platformLabel(channel.platform)}
        </div>
        <h1 className="mt-2 text-[22px] font-semibold leading-tight text-foreground">{project.name}</h1>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {[project.client, project.owner].filter((v) => v && v !== "—").join(" · ") || "Internal"}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <StatusPill status={project.status} detail={project.state} />
          <span className="rounded-full border-[0.5px] border-border bg-muted/40 px-2 py-[2px] font-mono text-[9px] uppercase tracking-[0.06em] text-muted-foreground">
            {project.origin === "defined" ? "Defined by you" : "Proposed from the graph"}
          </span>
        </div>
      </header>

      {project.sources.length > 0 ? (
        <div className="mt-5 flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">Fed by</span>
          {project.sources.map((source) => (
            <SourceBadge key={source.label} platform={source.platform} label={source.label} />
          ))}
        </div>
      ) : null}

      {wiringNote ? (
        <div className="mt-5 flex items-center gap-2.5 rounded-xl border-[0.5px] border-[#FEED01]/45 bg-[#FEED01]/10 px-4 py-3">
          <SparkleIcon size={15} weight="fill" aria-hidden className="shrink-0 text-[#9a7b00] dark:text-[#FEED01]" />
          <p className="text-[12.5px] text-foreground/80">
            <span className="font-medium text-foreground">Needs wiring — </span>
            {wiringNote}
          </p>
        </div>
      ) : null}

      <SectionLabel label="Team" note={`${project.team.length} posted`} />
      <div className="flex flex-col gap-2.5">
        {project.team.map((posting) => (
          <TeamMember
            key={posting.roleId}
            posting={posting}
            role={roleOf(roles, posting.roleId)}
            project={project.name}
          />
        ))}
        <button
          type="button"
          onClick={() => setAssign({ projectId: project.id, projectName: project.name, team: project.team })}
          className="inline-flex items-center gap-1.5 self-start rounded-full border border-dashed border-border px-3 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground"
        >
          <PlusIcon size={13} weight="bold" aria-hidden />
          Assign another agent
        </button>
      </div>

      {project.forge || atlasBinding ? (
        <>
          <SectionLabel label="Wiring" note="where this project's work lands" />
          <div className="flex flex-col gap-2.5">
            {atlasBinding ? <AtlasBindingCard binding={atlasBinding} /> : null}
            {project.forge ? <ProjectBuildCard setup={project.forge} projectName={project.name} /> : null}
          </div>
        </>
      ) : null}

      <SectionLabel label="Activity" note="what the team did here" />
      <ActivityLog events={project.activity} />

      <AssignDialog target={assign} roles={roles} onClose={() => setAssign(null)} />
    </div>
  );
}

function TeamMember({ posting, role, project }: { posting: Posting; role?: AgentRole; project: string }) {
  const navigate = useNavigate();
  if (!role) return null;

  return (
    <div className="flex items-start gap-3 rounded-xl border-[0.5px] border-border bg-card p-3.5">
      <Link
        to="/agents/role/$roleId"
        params={{ roleId: role.id }}
        className="group flex min-w-0 flex-1 items-start gap-3"
      >
        <span
          aria-hidden
          className="flex size-[34px] shrink-0 items-center justify-center rounded-[10px] border-[0.5px] border-border bg-muted/50 text-[17px]"
        >
          {role.glyph}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[13.5px] font-semibold text-foreground group-hover:underline group-hover:underline-offset-2">
              {role.name}
            </span>
            <StatusPill status={posting.status} />
          </div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{posting.job}</p>
          {posting.scope ? (
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/70">
              {posting.scope}
            </p>
          ) : null}
        </div>
      </Link>
      <button
        type="button"
        onClick={() => void navigate(chatDraftTarget(`Go into build mode with ${role.name} on ${project} — `))}
        className="inline-flex shrink-0 items-center gap-1.5 self-center rounded-full border-[0.5px] border-border px-3 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground"
      >
        Build mode
        <ArrowRightIcon size={12} weight="bold" aria-hidden />
      </button>
    </div>
  );
}

function SectionLabel({ label, note }: { label: string; note: string }) {
  return (
    <div className="mb-3 mt-8 flex items-baseline justify-between border-b border-border/60 pb-2">
      <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
      <span className="font-mono text-[10px] tracking-[0.04em] text-muted-foreground/80">{note}</span>
    </div>
  );
}

/**
 * The one-line "this project isn't fully plumbed" reason, shown as a banner.
 * Mirrors the index's wiring rollup: a proposed board, an unlinked repo, or an
 * empty team. Returns undefined when the project is wired.
 */
function projectWiringNote(data: ProjectDetailData): string | undefined {
  const { project, atlasBinding } = data;
  if (atlasBinding?.state === "proposed")
    return `confirm where its todos should track${atlasBinding.system ? ` — Atlas suggests ${atlasBinding.system}.` : "."}`;
  if (project.forge && !buildReadiness(project.forge).ready)
    return "build isn't wired — link the repo and pair a machine so Sketch can build here.";
  if (project.team.length === 0) return "no agent is posted here yet — assign one to start.";
  return undefined;
}

const ATLAS_SYNC_LABEL = { "two-way": "Two-way", "write-back": "Write-back", "create-only": "Create-only" } as const;
const ATLAS_AUTONOMY_LABEL = {
  "auto-clear": "Auto-clear",
  "propose-all": "Propose all",
  "auto-all": "Auto-file all",
} as const;

/**
 * Atlas's task binding for this project, rendered next to Forge's repo binding
 * so the **Wiring** panel reads as one place: "where does this project's work
 * land?" A proposed binding (the new-project case) shows a confirm affordance.
 */
function AtlasBindingCard({ binding }: { binding: AtlasProject }) {
  const proposed = binding.state === "proposed";
  const lightStore = binding.state === "light-store";

  return (
    <div className={cn("rounded-xl border-[0.5px] bg-card p-4", proposed ? "border-[#FEED01]/50" : "border-border")}>
      <div className="flex items-center gap-2 border-b border-border/50 pb-2.5">
        <span aria-hidden className="text-[15px]">
          🗺️
        </span>
        <span className="text-[13px] font-semibold text-foreground">Atlas · tasks</span>
        <span
          className={cn(
            "ml-auto inline-flex shrink-0 items-center rounded-full px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.07em]",
            proposed
              ? "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]"
              : lightStore
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
          )}
        >
          {proposed ? "Needs you" : lightStore ? "Light store" : "Tracking"}
        </span>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px]">
        <DatabaseIcon
          size={14}
          weight="fill"
          aria-hidden
          className={cn("shrink-0", lightStore ? "text-muted-foreground/50" : "text-muted-foreground")}
        />
        <span className="text-foreground/85">
          {lightStore ? "Sketch light store" : binding.system}
          {binding.container ? <span className="text-muted-foreground"> · {binding.container}</span> : null}
        </span>
        {binding.captures.length > 0 ? (
          <span className="text-muted-foreground/70">· watches {binding.captures.join(", ")}</span>
        ) : null}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Knob
          icon={<ArrowsClockwiseIcon size={11} weight="bold" aria-hidden />}
          label={ATLAS_SYNC_LABEL[binding.sync]}
        />
        <Knob
          icon={<SparkleIcon size={11} weight="fill" aria-hidden />}
          label={ATLAS_AUTONOMY_LABEL[binding.autonomy]}
        />
      </div>

      {proposed && binding.rationale ? (
        <div className="mt-2.5 rounded-lg bg-[#FEED01]/10 px-3 py-2.5">
          <p className="flex items-start gap-1.5 text-[12px] leading-relaxed text-foreground/80">
            <SparkleIcon
              size={13}
              weight="fill"
              aria-hidden
              className="mt-0.5 shrink-0 text-[#9a7b00] dark:text-[#FEED01]"
            />
            {binding.rationale}
          </p>
          <button
            type="button"
            className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-[#FEED01] px-3 py-1 text-[12px] font-medium text-[#412402] transition-colors hover:bg-[#FEED01]/85"
          >
            <CheckIcon size={12} weight="bold" aria-hidden />
            Confirm binding
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Knob({ icon, label }: { icon?: React.ReactNode; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border-[0.5px] border-border bg-muted/30 px-2.5 py-[3px] text-[11.5px] font-medium text-foreground/85">
      {icon ? <span className="text-muted-foreground">{icon}</span> : null}
      {label}
    </span>
  );
}
