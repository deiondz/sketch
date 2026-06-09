/**
 * The per-agent config block for the three **background agents**. Each is a single
 * defined agent, so its multiplicity lives here as *config* (not fleet instances):
 *
 * - **Brief** — the sections of your personal brief (toggle, connector-gated).
 * - **Scout** — the inbound surfaces it listens on (toggle).
 * - **Atlas** — the projects it files to-dos for (each with its own board + rules).
 */
import type { AtlasConfig, BriefConfig, RoleDetailData, ScoutConfig } from "@/lib/agents-types";
import { Switch } from "@sketch/ui/components/switch";
import { cn } from "@sketch/ui/lib/utils";
import { useState } from "react";

export function BackgroundConfig({ data }: { data: RoleDetailData }) {
  const id = data.role.id;
  if (id === "brief" && data.briefConfig) return <BriefSections config={data.briefConfig} />;
  if (id === "scout" && data.scoutConfig) return <ScoutSurfaces config={data.scoutConfig} />;
  if (id === "atlas" && data.atlasConfig) return <AtlasProjects config={data.atlasConfig} />;
  return null;
}

function SectionLabel({ label, note }: { label: string; note: string }) {
  return (
    <div className="mb-3 mt-7 flex items-baseline justify-between border-b border-border/60 pb-2">
      <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
      <span className="text-[11px] text-muted-foreground/70">{note}</span>
    </div>
  );
}

// --- Brief: the sections of your personal brief ----------------------------

function BriefSections({ config }: { config: BriefConfig }) {
  return (
    <>
      <SectionLabel label="Sections" note={`${config.schedule} → ${config.destination}`} />
      <p className="mb-3 text-[11.5px] leading-relaxed text-muted-foreground">
        Every brief is personal — turn on only what you want in yours. Connector-gated sections need that source
        connected first.
      </p>
      <div className="flex flex-col gap-2">
        {config.sections.map((s) => (
          <ToggleRow
            key={s.label}
            title={s.label}
            sub={s.source}
            chip={s.connector}
            on={s.enabled}
            locked={Boolean(s.connector) && !s.enabled}
          />
        ))}
      </div>
    </>
  );
}

// --- Scout: the inbound surfaces it listens on -----------------------------

function ScoutSurfaces({ config }: { config: ScoutConfig }) {
  return (
    <>
      <SectionLabel label="Surfaces" note="where it listens" />
      <p className="mb-3 text-[11.5px] leading-relaxed text-muted-foreground">
        The inbound Scout triages. Turn on a surface and it qualifies, enriches, and drafts the reply.
      </p>
      <div className="flex flex-col gap-2">
        {config.triggers.map((t) => (
          <ToggleRow key={t.label} title={t.label} sub={t.preFilter} on={t.enabled} />
        ))}
      </div>
    </>
  );
}

// --- Atlas: the projects it files to-dos for -------------------------------

const ATLAS_STATE: Record<string, { label: string; className: string }> = {
  confirmed: { label: "Tracking", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
  proposed: { label: "Needs you", className: "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]" },
  "light-store": { label: "Light store", className: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
};

function AtlasProjects({ config }: { config: AtlasConfig }) {
  return (
    <>
      <SectionLabel label="Projects" note="where it files" />
      <p className="mb-3 text-[11.5px] leading-relaxed text-muted-foreground">
        Each project Atlas tracks carries its own board and rules. To-dos for a new project land in the default store (
        {config.defaultSystem}) until you bind one.
      </p>
      <div className="flex flex-col gap-2">
        {config.projects.map((p) => {
          const state = ATLAS_STATE[p.state] ?? ATLAS_STATE.confirmed;
          const board = p.system ? (p.container ? `${p.system} · ${p.container}` : p.system) : "Light store";
          return (
            <div
              key={p.projectId}
              className="flex items-center gap-3 rounded-xl border-[0.5px] border-border bg-card px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-foreground">{p.projectName}</p>
                <p className="mt-0.5 text-[11.5px] text-muted-foreground">{board}</p>
              </div>
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-[2px] font-mono text-[9px] font-semibold uppercase tracking-[0.07em]",
                  state.className,
                )}
              >
                {state.label}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

// --- Shared toggle row ------------------------------------------------------

function ToggleRow({
  title,
  sub,
  chip,
  on,
  locked,
}: {
  title: string;
  sub?: string;
  chip?: string;
  on: boolean;
  locked?: boolean;
}) {
  const [enabled, setEnabled] = useState(on);

  return (
    <div className="flex items-center gap-3 rounded-xl border-[0.5px] border-border bg-card px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-medium text-foreground">
          {title}
          {chip ? (
            <span className="rounded-full bg-muted/60 px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.06em] text-muted-foreground">
              {chip}
            </span>
          ) : null}
        </p>
        {sub ? <p className="mt-0.5 text-[11.5px] text-muted-foreground">{locked ? `Connect ${chip}` : sub}</p> : null}
      </div>
      <Switch
        checked={enabled}
        onCheckedChange={setEnabled}
        aria-label={title}
        className="data-[state=checked]:bg-emerald-500"
      />
    </div>
  );
}
