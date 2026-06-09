/**
 * The **agents landing** — the team, split into the two classes (see
 * `agents-fleet.ts`):
 *
 * - **Active** — the agents you talk to. **Sketch** is pinned (the always-on
 *   conductor); **Echo** is an active fleet that opens into its lines, each with
 *   a "+ New line" that fires the activation modal.
 * - **Background** — defined, single-purpose, opt-in jobs (**Brief · Scout ·
 *   Atlas**). Each is one row with an on/off switch and a click-through to its
 *   config. They're never "activated" — you switch them on and tune them.
 */
import { ACTIVATION_SHAPES, AGENT_BLURB, FLEET_NOUN, agentClass, fleetInstances, isFleet } from "@/lib/agents-fleet";
import type { AgentRole, AgentSurface } from "@/lib/agents-types";
import { CaretRightIcon, PlusIcon } from "@phosphor-icons/react";
import { PageHeader } from "@sketch/ui/components/page-header";
import { Switch } from "@sketch/ui/components/switch";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ActivateDialog } from "./activate-dialog";
import { StatusDot } from "./status-pill";

const BACKGROUND_ORDER = ["brief", "scout", "atlas"];

export function AgentRoster({ surface }: { surface: AgentSurface }) {
  const sketch = surface.roles.find((r) => r.id === "sketch");
  const activeFleets = surface.roles.filter((r) => agentClass(r) === "active" && isFleet(r));
  const background = surface.roles
    .filter((r) => agentClass(r) === "background")
    .sort((a, b) => BACKGROUND_ORDER.indexOf(a.id) - BACKGROUND_ORDER.indexOf(b.id));
  const [activating, setActivating] = useState<AgentRole | null>(null);

  return (
    <div className="mx-auto box-content max-w-4xl px-10 py-8">
      <PageHeader
        className="mb-6"
        title="Agents"
        description="The ones you talk to, and the ones that run in the background on their own."
      />

      <GroupHeader title="Active" note="you talk to these" />
      {sketch ? <SketchCard role={sketch} /> : null}
      <div className="mt-5 flex flex-col gap-5">
        {activeFleets.map((role) => (
          <FleetGroup key={role.id} role={role} surface={surface} onActivate={() => setActivating(role)} />
        ))}
      </div>

      <GroupHeader title="Background" note="defined jobs · switch on what you need" className="mt-9" />
      <div className="flex flex-col">
        {background.map((role) => (
          <BackgroundRow key={role.id} role={role} />
        ))}
      </div>

      <ActivateDialog
        roleId={activating?.id ?? ""}
        roleName={activating?.name ?? ""}
        open={activating !== null}
        onOpenChange={(open) => !open && setActivating(null)}
      />
    </div>
  );
}

function GroupHeader({ title, note, className }: { title: string; note: string; className?: string }) {
  return (
    <div className={`mb-2 flex items-baseline justify-between border-b border-border/60 pb-2 ${className ?? ""}`}>
      <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{title}</span>
      <span className="text-[11px] text-muted-foreground/70">{note}</span>
    </div>
  );
}

function SketchCard({ role }: { role: AgentRole }) {
  return (
    <Link
      to="/agents/role/$roleId"
      params={{ roleId: role.id }}
      className="group flex items-center gap-3 rounded-xl border-[0.5px] border-foreground/15 bg-gradient-to-b from-muted/50 to-card px-4 py-3.5 transition-colors hover:border-foreground/30"
    >
      <div className="min-w-0 flex-1">
        <span className="text-[14px] font-semibold text-foreground">{role.name}</span>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">{AGENT_BLURB[role.id] ?? role.tagline}</p>
      </div>
      <OnChip />
    </Link>
  );
}

/** A single background agent — name + blurb, an on/off switch, and a click-through. */
function BackgroundRow({ role }: { role: AgentRole }) {
  const [on, setOn] = useState(role.lifecycle !== "not-hired");

  return (
    <div className="group flex items-center gap-3 rounded-xl px-4 py-3.5 transition-colors hover:bg-muted/40">
      <Link to="/agents/role/$roleId" params={{ roleId: role.id }} className="min-w-0 flex-1">
        <span className="text-[14px] font-medium text-foreground">{role.name}</span>
        <p className="mt-0.5 text-[12.5px] text-muted-foreground">{AGENT_BLURB[role.id] ?? role.tagline}</p>
      </Link>
      <Switch
        checked={on}
        onCheckedChange={setOn}
        aria-label={`${role.name} on`}
        className="data-[state=checked]:bg-emerald-500"
      />
      <Link to="/agents/role/$roleId" params={{ roleId: role.id }} aria-label={`Open ${role.name}`}>
        <CaretRightIcon
          size={14}
          aria-hidden
          className="shrink-0 text-muted-foreground/30 group-hover:text-muted-foreground"
        />
      </Link>
    </div>
  );
}

function FleetGroup({
  role,
  surface,
  onActivate,
}: {
  role: AgentRole;
  surface: AgentSurface;
  onActivate: () => void;
}) {
  const instances = fleetInstances(role.id, surface);
  const noun = FLEET_NOUN[role.id];
  const canActivate = (ACTIVATION_SHAPES[role.id]?.length ?? 0) > 0;

  return (
    <div>
      <div className="flex items-center gap-3 px-4">
        <Link to="/agents/role/$roleId" params={{ roleId: role.id }} className="group min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[14px] font-medium text-foreground">{role.name}</span>
            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/60">
              {instances.length} {(noun?.plural ?? "instances").toLowerCase()}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">{AGENT_BLURB[role.id] ?? role.tagline}</p>
        </Link>
        {canActivate ? (
          <button
            type="button"
            onClick={onActivate}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border-[0.5px] border-border px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
          >
            <PlusIcon size={12} weight="bold" aria-hidden />
            {noun?.addLabel ?? "New"}
          </button>
        ) : null}
      </div>

      <div className="mt-2 ml-4 flex flex-col gap-1 border-l border-border/60 pl-3.5">
        {instances.length > 0 ? (
          instances.map((inst) => (
            <Link
              key={inst.id}
              to="/agents/role/$roleId"
              params={{ roleId: role.id }}
              search={{ instance: inst.id }}
              className="group flex items-center gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-muted/40"
            >
              <StatusDot status={inst.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-[13px] font-medium text-foreground">{inst.label}</span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/60">
                    {inst.shape}
                  </span>
                  {inst.needsYou ? <NeedsYou /> : null}
                </div>
                {inst.meta ? (
                  <p className="mt-0.5 font-mono text-[10.5px] tracking-[0.02em] text-muted-foreground/70">
                    {inst.meta}
                  </p>
                ) : null}
              </div>
              <CaretRightIcon
                size={13}
                aria-hidden
                className="shrink-0 text-muted-foreground/30 group-hover:text-muted-foreground"
              />
            </Link>
          ))
        ) : (
          <p className="px-2.5 py-2 text-[12px] text-muted-foreground">None yet — activate one to start.</p>
        )}
      </div>
    </div>
  );
}

function OnChip() {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.06em] text-emerald-600 dark:text-emerald-400">
      <span className="size-1.5 rounded-full bg-emerald-500" />
      on
    </span>
  );
}

function NeedsYou() {
  return (
    <span className="rounded-full bg-[#FEED01]/20 px-1.5 py-[1px] font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#9a7b00] dark:text-[#FEED01]">
      needs you
    </span>
  );
}
