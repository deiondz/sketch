/**
 * The **streamlined project detail** (full-page) — the deep-link / Agents-surface
 * rendering of a project. The primary interaction on the Projects index is the
 * {@link ProjectDrawer} side sheet; this page is the same content laid out full
 * width for a direct URL or the shared `/agents/$projectId` entry.
 *
 * Wiring is the shared {@link WiringList} (board · repo · team as set-or-not
 * rows); tabs (Overview · Activity) keep the activity ledger out of the default
 * view. Buttons use the minimal Add-integration ghost style; no emoji. Shared-
 * detail compatible (same `backTo`/`backLabel` props the Agents surface passes).
 */
import { ArrowLeftIcon } from "@/components/sketch/icons";
import type { AgentRole, Posting, ProjectDetailData } from "@/lib/agents-types";
import { chatDraftTarget } from "@/lib/chat-target";
import { ArrowRightIcon, PlusIcon } from "@phosphor-icons/react";
import { Button } from "@sketch/ui/components/button";
import { cn } from "@sketch/ui/lib/utils";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ActivityLog } from "./activity-log";
import { WiringList, wiringSteps } from "./project-wiring";
import { StatusDot, StatusPill } from "./status-pill";
import { PlatformIcon, SourceBadge, platformLabel } from "./surface-badge";

type Tab = "overview" | "activity";

function roleOf(roles: AgentRole[], id: string): AgentRole | undefined {
  return roles.find((r) => r.id === id);
}

export function ProjectDetailStreamlined({
  data,
  backTo = "/agents",
  backLabel = "All agents",
}: {
  data: ProjectDetailData;
  backTo?: "/agents" | "/projects";
  backLabel?: string;
}) {
  const { project, channel, roles, atlasBinding } = data;
  const [tab, setTab] = useState<Tab>("overview");
  const navigate = useNavigate();

  const steps = wiringSteps(project, atlasBinding);
  const pending = steps.filter((s) => !s.done).length;
  const wired = pending === 0;

  return (
    <div className="mx-auto box-content max-w-2xl px-10 py-8">
      <Link
        to={backTo}
        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon size={13} weight="bold" aria-hidden />
        {backLabel}
      </Link>

      <header className="mt-5">
        <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
          <PlatformIcon platform={channel.platform} size={12} />
          {channel.name} · {platformLabel(channel.platform)}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1 className="text-[20px] font-semibold leading-tight text-foreground">{project.name}</h1>
          {!wired ? (
            <span className="rounded-[4px] bg-brand-accent/15 px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#8B7A00] dark:text-brand-accent">
              needs wiring
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">
          {[project.client, project.owner].filter((v) => v && v !== "—").join(" · ") || "Internal"}
        </p>
        <div className="mt-3">
          <StatusPill status={project.status} detail={project.state} />
        </div>
      </header>

      <div className="mt-6 flex items-center gap-6 border-b border-border">
        <TabButton active={tab === "overview"} onClick={() => setTab("overview")}>
          Overview
        </TabButton>
        <TabButton active={tab === "activity"} onClick={() => setTab("activity")}>
          Activity
        </TabButton>
      </div>

      <div className="pt-6">
        {tab === "activity" ? (
          <ActivityLog events={project.activity} />
        ) : (
          <>
            {project.sources.length > 0 ? (
              <div className="mb-6 flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">Fed by</span>
                {project.sources.map((source) => (
                  <SourceBadge key={source.label} platform={source.platform} label={source.label} />
                ))}
              </div>
            ) : null}

            {steps.length > 0 ? (
              <section className="mb-8">
                <SectionLabel
                  label="Wiring"
                  note={
                    wired ? "where this project's work lands" : `${steps.length - pending} of ${steps.length} wired`
                  }
                />
                <WiringList steps={steps} />
              </section>
            ) : null}

            <section>
              <SectionLabel label="Team" note={`${project.team.length} posted`} />
              <div className="flex flex-col gap-2">
                {project.team.map((posting) => (
                  <TeamMember
                    key={posting.roleId}
                    posting={posting}
                    role={roleOf(roles, posting.roleId)}
                    project={project.name}
                    onBuild={(prompt) => void navigate(chatDraftTarget(prompt))}
                  />
                ))}
                <Button variant="ghost" size="sm" className="self-start gap-1.5 hover:bg-brand-accent/8">
                  <PlusIcon size={14} weight="bold" aria-hidden />
                  Assign an agent
                </Button>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function TeamMember({
  posting,
  role,
  project,
  onBuild,
}: {
  posting: Posting;
  role?: AgentRole;
  project: string;
  onBuild: (prompt: string) => void;
}) {
  if (!role) return null;

  return (
    <div className="flex items-center gap-4 rounded-lg border border-border bg-card px-4 py-3.5">
      <Link
        to="/agents/role/$roleId"
        params={{ roleId: role.id }}
        className="group flex min-w-0 flex-1 items-start gap-2.5"
      >
        <StatusDot status={posting.status} className="mt-[6px]" />
        <div className="min-w-0 flex-1">
          <span className="text-sm font-medium text-foreground group-hover:underline group-hover:underline-offset-2">
            {role.name}
          </span>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{posting.job}</p>
          {posting.scope ? (
            <p className="mt-1 font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/70">
              {posting.scope}
            </p>
          ) : null}
        </div>
      </Link>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
        onClick={() => onBuild(`Go into build mode with ${role.name} on ${project} — `)}
      >
        Build mode
        <ArrowRightIcon size={12} weight="bold" aria-hidden />
      </Button>
    </div>
  );
}

function SectionLabel({ label, note }: { label: string; note: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between">
      <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-muted-foreground">{label}</span>
      <span className="font-mono text-[10px] tracking-[0.04em] text-muted-foreground/70">{note}</span>
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "-mb-px border-b-2 pb-2.5 text-sm font-medium transition-colors",
        active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
