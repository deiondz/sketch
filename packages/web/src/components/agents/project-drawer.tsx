/**
 * ProjectDrawer — a project as a side sheet, reusing the **entity drawer** model
 * (a project *is* a graph entity). Two modes share one structure, because a
 * project's *anatomy* is the same whether you're reading it or defining it:
 *
 *   Company (internal / external) · People (person entities) · Active in (the
 *   chat groups it lives in) · Board (where to-dos track) · Code (the GitHub repo
 *   + the machines/folders it lives on — the deterministic part) · Agents.
 *
 * - **view** — an existing project, each part shown as set or "needs you".
 * - **create** — "New project": the same parts as a form. Most fields seed from
 *   the graph (company, people, active groups, a likely board); the part that
 *   *can't* be inferred — the repo + machines/folders — is called out as the
 *   deterministic step you must add.
 *
 * Visually mirrors {@link ../entity-drawer/entity-drawer.tsx}: accent top-border,
 * serif name, `entityAccent` color. Pure presentation over {@link fetchMockProject}.
 */
import { fetchMockProject } from "@/lib/agents-mock";
import type { AgentRole, AtlasProject, ClaudeRunner, ForgeSetup, Platform, Posting, Project } from "@/lib/agents-types";
import { chatDraftTarget } from "@/lib/chat-target";
import { EntityAvatar, type EntityIdentity, entityAccent } from "@/lib/entity-ui";
import {
  ArrowRightIcon,
  CheckIcon,
  DatabaseIcon,
  DesktopIcon,
  GithubLogoIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import { Badge } from "@sketch/ui/components/badge";
import { Button } from "@sketch/ui/components/button";
import { Input } from "@sketch/ui/components/input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@sketch/ui/components/sheet";
import { Skeleton } from "@sketch/ui/components/skeleton";
import { cn } from "@sketch/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ActivityLog } from "./activity-log";
import { StatusDot } from "./status-pill";
import { PlatformIcon, SourceBadge, platformLabel } from "./surface-badge";

export type DrawerTarget = { mode: "view"; id: string } | { mode: "create" } | null;

export function ProjectDrawer({
  target,
  onOpenChange,
}: {
  target: DrawerTarget;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={target !== null} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-[600px]">
        <SheetTitle className="sr-only">Project</SheetTitle>
        <SheetDescription className="sr-only">A project's company, people, board, code, and agents.</SheetDescription>
        {target?.mode === "create" ? (
          <ProjectCreate onDone={() => onOpenChange(false)} />
        ) : target?.mode === "view" ? (
          <ProjectView key={target.id} projectId={target.id} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

// --- View: an existing project's anatomy -----------------------------------

type ViewTab = "setup" | "activity";

function ProjectView({ projectId }: { projectId: string }) {
  const [tab, setTab] = useState<ViewTab>("setup");
  const navigate = useNavigate();
  const { data, isLoading } = useQuery({
    queryKey: ["agents", "project", projectId],
    queryFn: () => fetchMockProject(projectId),
  });

  if (isLoading) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (!data) return <div className="p-6 text-sm text-muted-foreground">No such project.</div>;

  const { project, channel, roles, atlasBinding } = data;
  const identity: EntityIdentity = { id: project.id, name: project.name, sourceType: "project" };
  const accent = entityAccent(identity);
  const external = Boolean(project.client);
  const code = codeState(project.forge);
  const board = boardState(atlasBinding);
  const needsYou = !board.set || !code.repo || code.runners.length === 0;

  return (
    <>
      <div className="border-b bg-background px-6 pb-4 pt-5" style={{ borderTopColor: accent, borderTopWidth: 3 }}>
        <div className="flex items-start gap-3">
          <EntityAvatar entity={identity} size="lg" />
          <div className="min-w-0 flex-1">
            <h2 className="font-serif text-[20px] leading-tight text-foreground">{project.name}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <Badge variant="outline" className="text-[10px] uppercase tracking-wider">
                {external ? "External" : "Internal"}
              </Badge>
              <Badge variant="secondary" className="text-[10px]">
                {project.origin === "defined" ? "Defined by you" : "From the graph"}
              </Badge>
              {needsYou ? (
                <span className="rounded-[4px] bg-brand-accent/15 px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#8B7A00] dark:text-brand-accent">
                  needs wiring
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
          <PlatformIcon platform={channel.platform} size={12} />
          {channel.name} · {platformLabel(channel.platform)} · {project.state}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mb-5 inline-flex rounded-lg border-[0.5px] border-border bg-card p-0.5 dark:bg-[#111110]">
          <SegButton active={tab === "setup"} onClick={() => setTab("setup")}>
            Setup
          </SegButton>
          <SegButton active={tab === "activity"} onClick={() => setTab("activity")}>
            Activity
          </SegButton>
        </div>

        {tab === "activity" ? (
          <ActivityLog events={project.activity} />
        ) : (
          <div className="flex flex-col gap-6">
            <Field label="Company" action="Change">
              <Chip identity={{ id: `co-${project.id}`, name: project.client ?? "Internal", sourceType: "company" }} />
            </Field>

            <Field label="People" action="Add">
              <div className="flex flex-wrap gap-1.5">
                {project.owner && project.owner !== "—" ? (
                  <Chip
                    identity={{ id: `pe-${project.id}`, name: project.owner, sourceType: "person" }}
                    note={external ? "external" : "internal"}
                  />
                ) : (
                  <Empty>No people linked yet</Empty>
                )}
              </div>
            </Field>

            <Field label="Active in" action="Add">
              {project.sources.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {project.sources.map((s) => (
                    <SourceBadge key={s.label} platform={s.platform} label={s.label} />
                  ))}
                </div>
              ) : (
                <Empty>No groups linked yet</Empty>
              )}
            </Field>

            <Field label="Board" hint="where to-dos track">
              <BindingRow
                icon={<DatabaseIcon size={17} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />}
                title={board.label ?? "No board yet"}
                set={board.set}
                action={board.set ? undefined : (board.action ?? "Add a board")}
                oneTap={board.proposed}
              />
            </Field>

            <Field label="Code" hint="the deterministic part — repo + where it lives">
              <div className="flex flex-col gap-2">
                <BindingRow
                  icon={
                    <GithubLogoIcon size={17} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />
                  }
                  title={code.repo ?? "No repo linked"}
                  set={Boolean(code.repo)}
                  action={code.repo ? undefined : "Link a repo"}
                  emphasize
                />
                {code.runners.map((r) => (
                  <MachineRow key={`${r.machine}-${r.path}`} runner={r} />
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
                >
                  <PlusIcon size={13} weight="bold" aria-hidden />
                  {code.runners.length === 0 ? "Pair a machine & folder" : "Add a machine"}
                </Button>
              </div>
            </Field>

            <Field label="Agents" hint="who works here">
              <div className="flex flex-col gap-2">
                {project.team.map((posting) => (
                  <AgentRow
                    key={posting.roleId}
                    posting={posting}
                    role={roles.find((r) => r.id === posting.roleId)}
                    project={project.name}
                    onBuild={(p) => void navigate(chatDraftTarget(p))}
                  />
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
                >
                  <PlusIcon size={13} weight="bold" aria-hidden />
                  Assign an agent
                </Button>
              </div>
            </Field>
          </div>
        )}
      </div>
    </>
  );
}

// --- Create: the same anatomy as a form ------------------------------------

const COMPANY_SUGGESTIONS = ["Meridian Partners", "FitFlow", "Helios"];
const PEOPLE_SUGGESTIONS = [
  { name: "Yasmin Farouk", external: true },
  { name: "Salma Nasser", external: true },
  { name: "Himanshu Kalra", external: false },
  { name: "Sameer", external: false },
];
const GROUP_SUGGESTIONS: { label: string; platform: Platform }[] = [
  { label: "#MP", platform: "slack" },
  { label: "FitFlow group", platform: "whatsapp" },
  { label: "MPxcanvas weekly", platform: "web" },
];
const BOARD_SUGGESTIONS = ["Notion · MP", "Linear · Sketch", "ClickUp · Delivery"];
const AGENT_SUGGESTIONS = [
  { id: "atlas", name: "Atlas", blurb: "to-dos" },
  { id: "forge", name: "Forge", blurb: "code" },
  { id: "scout", name: "Scout", blurb: "inbound" },
];

function ProjectCreate({ onDone }: { onDone: () => void }) {
  const [companyType, setCompanyType] = useState<"internal" | "external">("external");
  const [people, setPeople] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<Set<string>>(new Set());
  const [board, setBoard] = useState<string | null>(null);
  const [agents, setAgents] = useState<Set<string>>(new Set(["atlas"]));
  const [machines, setMachines] = useState<{ id: string; machine: string; path: string }[]>([]);

  const toggle = (set: Set<string>, update: (s: Set<string>) => void, key: string) => {
    const next = new Set(set);
    next.has(key) ? next.delete(key) : next.add(key);
    update(next);
  };

  return (
    <>
      <div
        className="border-b bg-background px-6 pb-4 pt-5"
        style={{ borderTopColor: "var(--brand-accent)", borderTopWidth: 3 }}
      >
        <h2 className="font-serif text-[20px] leading-tight text-foreground">New project</h2>
        <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
          Most of this seeds from the graph. The one part it can't infer — the repo and where the code lives — is the
          deterministic step you add.
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="flex flex-col gap-6">
          <Field label="Name">
            <Input placeholder="e.g. Helios + DMX CAPEX" autoFocus className="h-9" />
          </Field>

          <Field label="Company">
            <div className="mb-2 inline-flex rounded-lg border-[0.5px] border-border bg-card p-0.5 dark:bg-[#111110]">
              <SegButton active={companyType === "external"} onClick={() => setCompanyType("external")}>
                External company
              </SegButton>
              <SegButton active={companyType === "internal"} onClick={() => setCompanyType("internal")}>
                Internal
              </SegButton>
            </div>
            {companyType === "external" ? (
              <>
                <Input placeholder="Company name" className="h-9" />
                <SuggestRow label="From the graph">
                  {COMPANY_SUGGESTIONS.map((c) => (
                    <SuggestChip key={c} label={c} />
                  ))}
                </SuggestRow>
              </>
            ) : (
              <p className="text-[12.5px] text-muted-foreground">An internal project — no outside company.</p>
            )}
          </Field>

          <Field label="People" hint="internal & external — picked from your graph">
            <div className="flex flex-wrap gap-1.5">
              {PEOPLE_SUGGESTIONS.map((p) => (
                <SuggestChip
                  key={p.name}
                  label={p.name}
                  note={p.external ? "external" : "internal"}
                  selected={people.has(p.name)}
                  onClick={() => toggle(people, setPeople, p.name)}
                />
              ))}
              <SuggestChip label="Add person" add />
            </div>
          </Field>

          <Field label="Active in" hint="groups the graph sees this project in">
            <div className="flex flex-wrap gap-1.5">
              {GROUP_SUGGESTIONS.map((g) => (
                <SuggestChip
                  key={g.label}
                  label={g.label}
                  icon={<PlatformIcon platform={g.platform} size={12} />}
                  selected={groups.has(g.label)}
                  onClick={() => toggle(groups, setGroups, g.label)}
                />
              ))}
              <SuggestChip label="Add group" add />
            </div>
          </Field>

          <Field label="Board" hint="where to-dos track">
            <div className="flex flex-wrap gap-1.5">
              {BOARD_SUGGESTIONS.map((b) => (
                <SuggestChip
                  key={b}
                  label={b}
                  icon={<DatabaseIcon size={12} weight="fill" aria-hidden />}
                  selected={board === b}
                  onClick={() => setBoard(board === b ? null : b)}
                />
              ))}
              <SuggestChip label="Add board" add />
            </div>
          </Field>

          <div className="rounded-lg border border-brand-accent/40 bg-brand-accent/[0.04] p-4">
            <div className="mb-1 flex items-center gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.07em] text-[#8B7A00] dark:text-brand-accent">
                Code · deterministic
              </span>
            </div>
            <p className="mb-3 text-[12px] leading-relaxed text-muted-foreground">
              Can't be inferred — add the repo and the machine + folder it lives in.
            </p>
            <div className="flex items-center gap-2">
              <GithubLogoIcon size={17} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />
              <Input placeholder="owner/repo" className="h-9" />
            </div>
            <div className="mt-2 flex flex-col gap-2">
              {machines.map((m) => (
                <div key={m.id} className="flex items-center gap-2">
                  <DesktopIcon size={17} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />
                  <Input placeholder="Machine (e.g. Sameer · MBP)" className="h-9" />
                  <Input placeholder="~/path/to/repo" className="h-9" />
                  <button
                    type="button"
                    aria-label="Remove machine"
                    onClick={() => setMachines(machines.filter((x) => x.id !== m.id))}
                    className="shrink-0 text-muted-foreground/60 transition-colors hover:text-foreground"
                  >
                    <XIcon size={14} weight="bold" aria-hidden />
                  </button>
                </div>
              ))}
              <Button
                variant="ghost"
                size="sm"
                className="self-start gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
                onClick={() => setMachines([...machines, { id: crypto.randomUUID(), machine: "", path: "" }])}
              >
                <PlusIcon size={13} weight="bold" aria-hidden />
                Add a machine & folder
              </Button>
            </div>
          </div>

          <Field label="Agents" hint="the graph picks these — adjust as needed">
            <div className="flex flex-wrap gap-1.5">
              {AGENT_SUGGESTIONS.map((a) => (
                <SuggestChip
                  key={a.id}
                  label={a.name}
                  note={a.blurb}
                  selected={agents.has(a.id)}
                  onClick={() => toggle(agents, setAgents, a.id)}
                />
              ))}
            </div>
          </Field>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-6 py-3">
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" className="gap-1.5" onClick={onDone}>
          <CheckIcon size={13} weight="bold" aria-hidden />
          Create project
        </Button>
      </div>
    </>
  );
}

// --- Shared bits -----------------------------------------------------------

function boardState(atlas?: AtlasProject): { set: boolean; proposed: boolean; label?: string; action?: string } {
  if (!atlas) return { set: false, proposed: false, action: "Add a board" };
  const label = atlas.system ? (atlas.container ? `${atlas.system} · ${atlas.container}` : atlas.system) : undefined;
  if (atlas.state === "proposed")
    return { set: false, proposed: true, label: `Atlas proposes ${label}`, action: "Confirm board" };
  if (atlas.state === "light-store")
    return { set: false, proposed: false, label: "Tracking in Sketch's light store", action: "Link a board" };
  return { set: true, proposed: false, label: label ? `to-dos → ${label}` : undefined };
}

function codeState(forge?: ForgeSetup): { repo?: string; runners: ClaudeRunner[] } {
  return { repo: forge?.repo, runners: forge?.runners ?? [] };
}

function Field({
  label,
  hint,
  action,
  children,
}: {
  label: string;
  hint?: string;
  action?: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">{label}</span>
          {hint ? <span className="text-[11px] text-muted-foreground/60">{hint}</span> : null}
        </div>
        {action ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.07em] text-muted-foreground/70 transition-colors hover:text-foreground"
          >
            <PlusIcon size={11} weight="bold" aria-hidden />
            {action}
          </button>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function BindingRow({
  icon,
  title,
  set,
  action,
  oneTap,
  emphasize,
}: {
  icon: React.ReactNode;
  title: string;
  set: boolean;
  action?: string;
  oneTap?: boolean;
  emphasize?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-lg border bg-card px-4 py-3",
        emphasize && !set ? "border-brand-accent/40" : "border-border",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90">{title}</span>
      {set ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="size-2 rounded-full bg-success" aria-hidden />
          <span className="text-xs text-muted-foreground">Set</span>
        </span>
      ) : action ? (
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 gap-1.5 text-muted-foreground hover:bg-brand-accent/8 hover:text-foreground"
        >
          {oneTap ? (
            <CheckIcon size={13} weight="bold" aria-hidden />
          ) : (
            <PlusIcon size={13} weight="bold" aria-hidden />
          )}
          {action}
        </Button>
      ) : null}
    </div>
  );
}

function MachineRow({ runner }: { runner: ClaudeRunner }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-2.5">
      <DesktopIcon size={16} weight="fill" aria-hidden className="shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] text-foreground/90">{runner.machine}</p>
        <p className="truncate font-mono text-[10px] text-muted-foreground">{runner.path}</p>
      </div>
      <span
        className={cn("size-2 shrink-0 rounded-full", runner.online ? "bg-success" : "bg-muted-foreground/40")}
        aria-label={runner.online ? "online" : "offline"}
      />
    </div>
  );
}

function AgentRow({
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
    <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3">
      <Link
        to="/agents/role/$roleId"
        params={{ roleId: role.id }}
        className="group flex min-w-0 flex-1 items-start gap-2.5"
      >
        <StatusDot status={posting.status} className="mt-[5px]" />
        <div className="min-w-0 flex-1">
          <span className="text-[13px] font-medium text-foreground group-hover:underline group-hover:underline-offset-2">
            {role.name}
          </span>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{posting.job}</p>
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

function Chip({ identity, note }: { identity: EntityIdentity; note?: string }) {
  const accent = entityAccent(identity);
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs"
      style={{ borderColor: `${accent}40` }}
    >
      <EntityAvatar entity={identity} size="xs" />
      <span className="truncate font-medium" style={{ color: accent }}>
        {identity.name}
      </span>
      {note ? <span className="text-[10px] text-muted-foreground">· {note}</span> : null}
    </span>
  );
}

function SuggestChip({
  label,
  note,
  icon,
  selected,
  add,
  onClick,
}: {
  label: string;
  note?: string;
  icon?: React.ReactNode;
  selected?: boolean;
  add?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
        add
          ? "border-dashed border-border text-muted-foreground hover:border-foreground/30 hover:text-foreground"
          : selected
            ? "border-foreground/30 bg-muted/60 text-foreground"
            : "border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground",
      )}
    >
      {add ? <PlusIcon size={11} weight="bold" aria-hidden /> : icon}
      {selected && !add ? (
        <CheckIcon size={11} weight="bold" aria-hidden className="text-emerald-600 dark:text-emerald-400" />
      ) : null}
      {label}
      {note ? <span className="text-[10px] text-muted-foreground/70">· {note}</span> : null}
    </button>
  );
}

function SuggestRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/60">{label}</span>
      {children}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-[12.5px] text-muted-foreground">{children}</p>;
}

function SegButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "rounded-md px-3 py-1 text-xs transition-colors",
        active
          ? "bg-accent font-medium text-foreground dark:bg-[#1C1C1A]"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
