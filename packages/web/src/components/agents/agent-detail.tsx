/**
 * The **agent detail** — plain language, no icons. The shape depends on the kind:
 *
 * - **Sketch (chief)** has *no tabs*. It's one always-on assistant, so the page is
 *   its {@link SketchChats} control surface — model + responsiveness per room —
 *   with the rest (tools · skills) tucked into a collapsed "Advanced".
 * - **Fleets / instances** keep the two tabs: **Activity** (the work ledger) and
 *   **Config** (the calm summary — what it does · wakes on · tools · skills · leash,
 *   each editable in a drawer — then its instances).
 *
 * There is no setup wizard here: activation happens in the modal off the roster
 * (`activate-dialog.tsx`). This page is where a *running* agent is read and tuned.
 */
import { ArrowLeftIcon } from "@/components/sketch/icons";
import { AGENT_BLURB, FLEET_NOUN, agentClass, fleetInstances, isFleet } from "@/lib/agents-fleet";
import { SKILLS_CATALOG } from "@/lib/agents-mock";
import type {
  AgentRole,
  AgentSkillRef,
  AgentSurface,
  AgentTrigger,
  EchoInstance,
  RoleDetailData,
} from "@/lib/agents-types";
import { CaretDownIcon, CaretRightIcon, PencilSimpleIcon, PlusIcon } from "@phosphor-icons/react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@sketch/ui/components/sheet";
import { Switch } from "@sketch/ui/components/switch";
import { cn } from "@sketch/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ActivateDialog } from "./activate-dialog";
import { ActivityLog } from "./activity-log";
import { AgentSkillsLibrary } from "./agent-skills";
import { AgentToolsGate } from "./agent-tools";
import { BackgroundConfig } from "./background-config";
import { SketchChats } from "./sketch-chats";
import { StatusDot } from "./status-pill";

type Tab = "activity" | "config";
type Field = "brain" | "wakes" | "tools" | "skills" | "leash";

/** The fields the Config ledger reads — role-level, or an Echo instance's own. */
interface ConfigSource {
  instructions?: string;
  triggers: AgentTrigger[];
  toolNames: string[];
  approvalToolNames: string[];
  skills: AgentSkillRef[];
  leash: string;
}

export function AgentDetail({
  data,
  surface,
  instanceId,
}: {
  data: RoleDetailData;
  surface: AgentSurface;
  instanceId?: string;
}) {
  const { role } = data;
  const [tab, setTab] = useState<Tab>("activity");
  const [activating, setActivating] = useState(false);

  const echoInstance = role.id === "echo" ? data.echoFleet?.instances.find((i) => i.id === instanceId) : undefined;
  const instanceLabel = echoInstance?.name ?? (instanceId && role.id !== "echo" ? instanceId : undefined);

  const alwaysOn = role.id === "sketch";
  const [active, setActive] = useState(role.lifecycle !== "not-hired");

  const needsYou = data.activity.some((e) => e.status === "waiting");
  const blurb = AGENT_BLURB[role.id] ?? role.tagline;

  return (
    <div className="mx-auto box-content max-w-2xl px-10 py-8">
      <Link
        to="/agents"
        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon size={13} weight="bold" aria-hidden />
        Agents
      </Link>

      <header className="mt-5 flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 className="text-[19px] font-semibold text-foreground">{role.name}</h1>
            {instanceLabel ? (
              <span className="font-mono text-[11px] text-muted-foreground/70">· {instanceLabel}</span>
            ) : null}
            {needsYou ? (
              <span className="rounded-full bg-[#FEED01]/20 px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-[#9a7b00] dark:text-[#FEED01]">
                needs you
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{blurb}</p>
        </div>
        {alwaysOn ? (
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.06em] text-emerald-700 dark:text-emerald-400">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            On
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-2 text-[12px] font-medium text-muted-foreground">
            <Switch
              checked={active}
              onCheckedChange={setActive}
              aria-label={`${role.name} active`}
              className="data-[state=checked]:bg-emerald-500"
            />
            {active ? "On" : "Off"}
          </span>
        )}
      </header>

      {alwaysOn ? (
        <SketchHome data={data} />
      ) : (
        <>
          <div className="mt-6 flex items-center gap-1 border-b border-border/60">
            <TabButton active={tab === "activity"} onClick={() => setTab("activity")}>
              Activity
            </TabButton>
            <TabButton active={tab === "config"} onClick={() => setTab("config")}>
              Config
            </TabButton>
          </div>

          <div className="pt-5">
            {tab === "activity" ? (
              <ActivityLog events={data.activity} />
            ) : (
              <ConfigTab
                data={data}
                surface={surface}
                echoInstance={echoInstance}
                onActivate={() => setActivating(true)}
              />
            )}
          </div>
        </>
      )}

      <ActivateDialog roleId={role.id} roleName={role.name} open={activating} onOpenChange={setActivating} />
    </div>
  );
}

/**
 * The Sketch (chief) page — no tabs. The Chats control surface is the whole point;
 * tools & skills (incl. the build tools) sit in a collapsed "Advanced" so they're
 * reachable without competing with the thing teams actually came to set.
 */
function SketchHome({ data }: { data: RoleDetailData }) {
  const src = configSource(data.role);
  const [editing, setEditing] = useState<Field | null>(null);
  const [advanced, setAdvanced] = useState(false);

  return (
    <>
      {data.sketchConfig ? <SketchChats groups={data.sketchConfig.groups} /> : null}

      <div className="mt-8 border-t border-border/60 pt-3">
        <button
          type="button"
          onClick={() => setAdvanced((v) => !v)}
          className="flex w-full items-center gap-2 text-left"
        >
          <CaretDownIcon
            size={13}
            weight="bold"
            aria-hidden
            className={cn("text-muted-foreground/60 transition-transform", advanced && "rotate-180")}
          />
          <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Advanced</span>
          <span className="text-[11.5px] text-muted-foreground/70">
            {src.toolNames.length} tools · {src.skills.length} skills
          </span>
        </button>

        {advanced ? (
          <div className="mt-3 rounded-xl border-[0.5px] border-border bg-card px-4">
            <Row label="Tools" onEdit={() => setEditing("tools")}>
              <p className="text-[12.5px] text-foreground/85">
                {src.toolNames.length} on
                {src.approvalToolNames.length > 0 ? (
                  <span className="text-muted-foreground"> · {src.approvalToolNames.length} ask first</span>
                ) : null}
              </p>
            </Row>
            <Row label="Skills" onEdit={() => setEditing("skills")}>
              <p className="text-[12.5px] text-foreground/85">
                {src.skills.length > 0 ? src.skills.map((s) => s.name).join(" · ") : "None"}
              </p>
            </Row>
          </div>
        ) : null}
      </div>

      <EditDrawer field={editing} src={src} onClose={() => setEditing(null)} />
    </>
  );
}

function configSource(role: AgentRole, echoInstance?: EchoInstance): ConfigSource {
  if (echoInstance) {
    return {
      instructions: echoInstance.instructions,
      triggers: echoInstance.triggers ?? [],
      toolNames: echoInstance.toolNames ?? [],
      approvalToolNames: echoInstance.approvalToolNames ?? [],
      skills: echoInstance.skills ?? [],
      leash: echoInstance.handBack,
    };
  }
  return {
    instructions: role.instructions,
    triggers: role.triggers ?? [],
    toolNames: role.toolNames ?? [],
    approvalToolNames: role.approvalToolNames ?? [],
    skills: role.skills ?? [],
    leash: role.setup?.leash ?? "Proposes first — you approve.",
  };
}

function ConfigTab({
  data,
  surface,
  echoInstance,
  onActivate,
}: {
  data: RoleDetailData;
  surface: AgentSurface;
  echoInstance?: EchoInstance;
  onActivate: () => void;
}) {
  const { role } = data;
  const src = configSource(role, echoInstance);
  const [editing, setEditing] = useState<Field | null>(null);
  const showFleet = isFleet(role) && !echoInstance;
  const showBackground = agentClass(role) === "background";

  return (
    <>
      <div className="mt-4 rounded-xl border-[0.5px] border-border bg-card px-4">
        <Row label="What it does" onEdit={() => setEditing("brain")}>
          <p className="line-clamp-2 text-[12.5px] leading-relaxed text-foreground/85">
            {src.instructions ?? "It is the assistant — its own brain."}
          </p>
        </Row>
        <Row label="Wakes on" onEdit={() => setEditing("wakes")}>
          <WakesOn triggers={src.triggers} />
        </Row>
        <Row label="Tools" onEdit={() => setEditing("tools")}>
          <p className="text-[12.5px] text-foreground/85">
            {src.toolNames.length} on
            {src.approvalToolNames.length > 0 ? (
              <span className="text-muted-foreground"> · {src.approvalToolNames.length} ask first</span>
            ) : null}
          </p>
        </Row>
        <Row label="Skills" onEdit={() => setEditing("skills")}>
          <p className="text-[12.5px] text-foreground/85">
            {src.skills.length > 0 ? src.skills.map((s) => s.name).join(" · ") : "None"}
          </p>
        </Row>
        <Row label="Leash" onEdit={() => setEditing("leash")}>
          <p className="text-[12.5px] leading-relaxed text-foreground/85">{src.leash}</p>
        </Row>
      </div>

      {showFleet ? (
        <FleetSection role={role} surface={surface} onActivate={onActivate} />
      ) : showBackground ? (
        <BackgroundConfig data={data} />
      ) : null}

      <EditDrawer field={editing} src={src} onClose={() => setEditing(null)} />
    </>
  );
}

// --- Fleet section (instances under a role) --------------------------------

function FleetSection({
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

  return (
    <div className="mt-7">
      <div className="mb-2 flex items-baseline justify-between border-b border-border/60 pb-2">
        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
          {noun?.plural ?? "Instances"}
        </span>
        <button
          type="button"
          onClick={onActivate}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <PlusIcon size={12} weight="bold" aria-hidden />
          {noun?.addLabel ?? "New"}
        </button>
      </div>
      {instances.length > 0 ? (
        <div className="flex flex-col gap-2">
          {instances.map((inst) => (
            <Link
              key={inst.id}
              to="/agents/role/$roleId"
              params={{ roleId: role.id }}
              search={{ instance: inst.id }}
              className="group flex items-start gap-3 rounded-xl border-[0.5px] border-border bg-card px-4 py-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/30"
            >
              <StatusDot status={inst.status} className="mt-1" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="text-[13.5px] font-semibold text-foreground">{inst.label}</span>
                  <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-muted-foreground/70">
                    {inst.shape}
                  </span>
                </div>
                {inst.meta ? <p className="mt-1 text-[12.5px] text-muted-foreground">{inst.meta}</p> : null}
              </div>
              <CaretRightIcon
                size={14}
                aria-hidden
                className="mt-1 shrink-0 text-muted-foreground/40 group-hover:text-muted-foreground"
              />
            </Link>
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-border py-6 text-center text-[12.5px] text-muted-foreground">
          None yet — activate one to start.
        </p>
      )}
    </div>
  );
}

// --- Edit drawer ------------------------------------------------------------

const EDIT_META: Record<Field, { title: string; hint: string }> = {
  brain: { title: "What it does", hint: "Tell it what to change in a line — AI rewrites the brief." },
  wakes: { title: "Wakes on", hint: "Its wake source is fixed — tune the parameters." },
  tools: { title: "Tools", hint: "What it's allowed to use. Consequential ones ask first." },
  skills: { title: "Skills", hint: "Know-how packs it carries." },
  leash: { title: "Leash", hint: "How freely it acts." },
};

function EditDrawer({ field, src, onClose }: { field: Field | null; src: ConfigSource; onClose: () => void }) {
  const meta = field ? EDIT_META[field] : null;

  return (
    <Sheet open={field !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-[460px]">
        <SheetHeader>
          <SheetTitle>{meta?.title}</SheetTitle>
          <SheetDescription>{meta?.hint}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 px-4 py-2">
          {field === "brain" ? (
            <BrainEditor instructions={src.instructions ?? ""} />
          ) : field === "wakes" ? (
            <WakesOn triggers={src.triggers} />
          ) : field === "tools" ? (
            <AgentToolsGate toolNames={src.toolNames} approvalToolNames={src.approvalToolNames} />
          ) : field === "skills" ? (
            <AgentSkillsLibrary skills={src.skills} catalog={SKILLS_CATALOG} />
          ) : field === "leash" ? (
            <div className="flex flex-col gap-1.5">
              <LeashOption label="Propose only" detail="You approve everything." checked />
              <LeashOption label="Act on your tap" detail="Sends / files on a tap." />
              <LeashOption label="Autonomous" detail="Acts within its leash." />
            </div>
          ) : null}
        </div>

        <SheetFooter className="flex-row justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border-[0.5px] border-border px-4 py-1.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-foreground px-4 py-1.5 text-[12px] font-medium text-background transition-opacity hover:opacity-90"
          >
            Save
          </button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The brain editor — no raw system-prompt blob. The brief is read-only; you give
 * a line of intent and AI merges it in. Nobody hand-writes a system message.
 */
function BrainEditor({ instructions }: { instructions: string }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border-[0.5px] border-border bg-muted/20 px-3.5 py-3">
        <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">Current brief</p>
        <p className="mt-1.5 text-[12px] leading-relaxed text-foreground/80">{instructions}</p>
      </div>
      <div>
        <p className="mb-1.5 text-[12px] font-medium text-foreground">Adjust it</p>
        <textarea
          rows={3}
          placeholder="e.g. post results to #eng, and never write to main directly"
          className="w-full resize-none rounded-lg border-[0.5px] border-border bg-background px-3 py-2.5 text-[12.5px] leading-relaxed text-foreground/90 placeholder:text-muted-foreground/60 focus:border-foreground/30 focus:outline-none"
        />
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground/70">
          Say what to change in plain words — AI rewrites the brief and shows you the result before saving.
        </p>
      </div>
    </div>
  );
}

function LeashOption({ label, detail, checked }: { label: string; detail: string; checked?: boolean }) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-lg border-[0.5px] px-3 py-2.5 transition-colors",
        checked ? "border-foreground/30 bg-muted/40" : "border-border hover:bg-muted/30",
      )}
    >
      <input
        type="radio"
        name="leash"
        defaultChecked={checked}
        className="mt-0.5 size-3.5 shrink-0 accent-emerald-500"
      />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[12.5px] font-medium text-foreground">
          {label}
          {checked ? (
            <span className="rounded-full bg-emerald-500/15 px-1.5 py-[1px] text-[9px] font-medium text-emerald-700 dark:text-emerald-400">
              default
            </span>
          ) : null}
        </p>
        <p className="text-[11.5px] leading-relaxed text-muted-foreground">{detail}</p>
      </div>
    </label>
  );
}

// --- Shared bits ------------------------------------------------------------

function WakesOn({ triggers }: { triggers: AgentTrigger[] }) {
  const enabled = triggers.filter((t) => t.enabled);
  if (enabled.length === 0) return <p className="text-[12.5px] text-muted-foreground">Only when you ask.</p>;
  return (
    <div className="flex flex-col gap-0.5">
      {enabled.map((trigger) => (
        <p key={trigger.label} className="text-[12.5px] leading-relaxed text-foreground/85">
          {trigger.label}
          {trigger.detail ? <span className="text-muted-foreground"> · {trigger.detail}</span> : null}
        </p>
      ))}
    </div>
  );
}

function Row({ label, children, onEdit }: { label: string; children: React.ReactNode; onEdit: () => void }) {
  return (
    <button
      type="button"
      onClick={onEdit}
      className="group flex w-full items-start gap-3 border-b border-border/50 py-3.5 text-left last:border-0"
    >
      <span className="mt-[1px] w-[88px] shrink-0 font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/70">
        {label}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      <PencilSimpleIcon
        size={13}
        weight="bold"
        aria-hidden
        className="mt-[1px] shrink-0 text-muted-foreground/30 transition-colors group-hover:text-foreground"
      />
    </button>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13px] font-medium transition-colors",
        active ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
