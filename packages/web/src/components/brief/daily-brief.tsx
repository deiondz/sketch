import type {
  BriefSection as BriefSectionData,
  BriefSource,
  DailyBrief as DailyBriefData,
  RecentItem,
} from "@/lib/brief-types";
import { BriefUiProvider, useBriefUi } from "@/lib/brief-ui";
import { HomeDiscoveryProvider, SOURCE_META, useHomeDiscovery } from "@/lib/home-discovery";
import { ArrowRightIcon, SparkleIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { ActionButton } from "./action-button";
import { BriefDrawer } from "./brief-drawer";
import { BriefSection } from "./brief-section";
import { ConnectModal } from "./connect-modal";
import { CONNECTOR_CATEGORIES } from "./connector-marks";
import { CountsStrip } from "./counts-strip";
import { DemoPipeline } from "./demo-pipeline";
import { EntityCard } from "./entity-card";
import { MeetingRow } from "./meeting-row";
import { QueryCard } from "./query-card";
import { RowButton } from "./row-button";
import { SetupTray } from "./setup-tray";
import { TodoRow } from "./todo-row";

/**
 * "The Brief" — an editorial, single-column daily briefing, and its day-zero
 * cold start. The Brief is a read over the graph, so each section gates on the
 * connector that feeds it. Day-zero shows the full shape of the brief: a welcome
 * masthead, a standing "Set up your Org Brain" banner (until every category is
 * connected), and every section rendered as a ghost preview of what will appear
 * there. (Connecting apps / adding skills lives in the sidebar "Add" action.)
 * Discovery plays inline
 * when a category connects (`dormant → connecting → scanning → live`): each
 * section flips from preview → shimmer → real rows, and a global climbing counts
 * strip + first insight play.
 *
 * Frontend + mock: the connect / climb / fill / insight are timer-driven by
 * {@link useHomeDiscovery}; the backend seams are documented there.
 */
export function DailyBrief({ brief }: { brief: DailyBriefData }) {
  return (
    <HomeDiscoveryProvider>
      <BriefUiProvider>
        {/* min-h-full so the sticky tray pins to the viewport bottom even when
         * the brief is short; pb leaves room so the footer clears the tray. */}
        <div className="relative flex min-h-full flex-col">
          <div className="flex-1 pb-4">
            <DailyBriefBody brief={brief} />
          </div>
          <SetupTray />
        </div>
        <ConnectModal />
      </BriefUiProvider>
    </HomeDiscoveryProvider>
  );
}

function DailyBriefBody({ brief }: { brief: DailyBriefData }) {
  const { connectedCount, counts, countsClimbing, stripVisible, firstInsight, reset, reopenConnect, lifecycleOf } =
    useHomeDiscovery();
  const cold = connectedCount === 0;

  const totalCats = CONNECTOR_CATEGORIES.length;
  const connectedCats = CONNECTOR_CATEGORIES.filter((c) => lifecycleOf(c.source) !== "dormant").length;
  // The Org Brain is "set up" once every connectable category has a source.
  const orgBrainComplete = connectedCats === totalCats;

  return (
    <div className="mx-auto box-content max-w-2xl px-10 py-10">
      <Masthead masthead={brief.masthead} cold={cold} />

      {/* Until the Org Brain is fully set up, a standing prompt to finish it stays
       * on the home page (the bottom tray's "Org Brain" step also reopens it). */}
      {!orgBrainComplete && <OrgBrainBanner connected={connectedCats} total={totalCats} onSetup={reopenConnect} />}

      {stripVisible && <CountsStrip counts={counts} climbing={countsClimbing} />}
      {firstInsight && <FirstInsightCard insight={firstInsight} />}

      {/* The sections are always present — a dormant one shows a ghost preview of
       * what will render there once its source is connected, so the empty page
       * still communicates the shape of the brief. */}
      <div className="mt-8 flex flex-col gap-8">
        <LifecycleSection label="Today's meetings" section={brief.meetings}>
          {(meetings) => (
            <div className="flex flex-col">
              {meetings.map((meeting, index) => (
                <MeetingRow key={meeting.id} meeting={meeting} isLast={index === meetings.length - 1} />
              ))}
            </div>
          )}
        </LifecycleSection>

        <LifecycleSection label="Top to-dos" section={brief.todos}>
          {(todos) => (
            <div className="flex flex-col">
              {todos.map((todo, index) => (
                <TodoRow key={todo.key} todo={todo} isLast={index === todos.length - 1} />
              ))}
            </div>
          )}
        </LifecycleSection>

        <LifecycleSection label="CRM updates" section={brief.pipeline}>
          {(rows) => <DemoPipeline rows={rows} />}
        </LifecycleSection>

        <LifecycleSection label="Active workstreams" section={brief.workstreams}>
          {(workstreams) => (
            <div className="flex flex-col">
              {workstreams.map((workstream, index) => (
                <EntityCard key={workstream.id} workstream={workstream} isLast={index === workstreams.length - 1} />
              ))}
            </div>
          )}
        </LifecycleSection>

        <LifecycleSection label="Admin / finance" section={brief.admin}>
          {(items) => <QueryCard items={items} />}
        </LifecycleSection>

        <LifecycleSection label="New since you last looked" section={brief.recent}>
          {(items) => (
            <div className="flex flex-col">
              {items.map((item, index) => (
                <RecentRow key={item.title} item={item} isLast={index === items.length - 1} />
              ))}
            </div>
          )}
        </LifecycleSection>
      </div>

      <footer className="mt-12 flex items-center justify-between border-t border-border/60 pt-5">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/70">
          {cold ? "Connect a source and your brief fills in." : "That's the brief — go look sharp."}
        </p>
        {!cold && (
          <button
            type="button"
            onClick={reset}
            className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground/50 transition-colors hover:text-foreground"
          >
            Reset to day zero
          </button>
        )}
      </footer>

      <BriefDrawer />
    </div>
  );
}

/**
 * Standing prompt to set up the Org Brain — the connectors that feed the
 * knowledge graph. Stays on the home page until every category is connected;
 * carries partial X/5 progress so a half-done setup still reads as in-progress.
 */
function OrgBrainBanner({ connected, total, onSetup }: { connected: number; total: number; onSetup: () => void }) {
  const started = connected > 0;
  return (
    <div className="mt-6 flex items-center gap-4 overflow-hidden rounded-[12px] border-[0.5px] border-[#FEED01]/60 bg-[#FEED01]/[0.07] px-4 py-3.5">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FEED01]/20" aria-hidden>
        <SparkleIcon size={17} weight="fill" className="text-[#caa800]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-semibold text-foreground">
          {started ? "Finish setting up your Org Brain" : "Set up your Org Brain"}
        </p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">
          Connect your tools and your brief assembles itself — one timeline per person, with drafts and reminders on
          top.
          {started ? ` ${connected}/${total} connected.` : ""}
        </p>
      </div>
      <button
        type="button"
        onClick={onSetup}
        className="group flex shrink-0 items-center gap-1.5 rounded-full bg-[#FEED01] px-4 py-2 text-[13px] font-medium text-[#412402] transition-all hover:bg-[#FEED01]/85"
      >
        {started ? "Continue" : "Set up"}
        <ArrowRightIcon
          size={13}
          weight="bold"
          className="transition-transform group-hover:translate-x-0.5"
          aria-hidden
        />
      </button>
    </div>
  );
}

/**
 * A section that follows its connector's lifecycle. A dormant section renders a
 * ghost preview — the label plus a faint skeleton and a one-line description of
 * what will appear there — so the empty day-zero page still shows the shape of
 * the brief. Connecting/scanning shows a shimmer; live shows the real rows.
 */
function LifecycleSection<T>({
  label,
  section,
  children,
}: {
  label: string;
  section: BriefSectionData<T[]>;
  children: (items: T[]) => ReactNode;
}) {
  const { lifecycleOf } = useHomeDiscovery();
  const lifecycle = lifecycleOf(section.source);

  if (lifecycle === "dormant") {
    return <DormantPreview label={label} source={section.source} />;
  }
  if (lifecycle === "connecting" || lifecycle === "scanning") {
    return <ScanningSection label={label} source={section.source} />;
  }
  if (section.items.length === 0) {
    return (
      <BriefSection label={label}>
        <p className="py-1.5 text-[12.5px] text-muted-foreground/70">Nothing here yet.</p>
      </BriefSection>
    );
  }
  return (
    <BriefSection label={label} note={section.note}>
      {children(section.items)}
    </BriefSection>
  );
}

/**
 * Dormant treatment — the section's source isn't connected yet. Shows what will
 * render here (the source's promise) over a faint skeleton, so day-zero reads as
 * a preview of the assembled brief rather than a blank page.
 */
function DormantPreview({ label, source }: { label: string; source: BriefSource }) {
  const meta = SOURCE_META[source];
  return (
    <BriefSection label={label}>
      <p className="mb-2.5 text-[12.5px] leading-relaxed text-muted-foreground/80">{meta.promise}</p>
      <div className="flex flex-col gap-1.5 opacity-40" aria-hidden>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[13px] rounded bg-muted/60" style={{ width: `${78 - i * 16}%` }} />
        ))}
      </div>
    </BriefSection>
  );
}

/** Scanning treatment — connected, extracting; honest "reading…" with shimmer rows. */
function ScanningSection({ label, source }: { label: string; source: BriefSource }) {
  const meta = SOURCE_META[source];
  return (
    <BriefSection label={label}>
      <div className="flex items-center gap-2 py-1.5">
        <SparkleIcon size={13} weight="fill" className="animate-pulse text-[#caa800]" aria-hidden />
        <p className="text-[12.5px] text-muted-foreground">Connected ✓ — scanning your {meta.label}…</p>
      </div>
      <div className="mt-2 flex flex-col gap-1.5" aria-hidden>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-[14px] animate-pulse rounded bg-muted/50" style={{ width: `${80 - i * 15}%` }} />
        ))}
      </div>
    </BriefSection>
  );
}

function FirstInsightCard({ insight }: { insight: string }) {
  return (
    <div className="mt-5 flex gap-2 rounded-[10px] border-[0.5px] border-[#FEED01]/60 bg-[#FEED01]/10 px-3.5 py-3">
      <SparkleIcon size={15} weight="fill" className="mt-0.5 shrink-0 text-[#caa800]" aria-hidden />
      <p className="text-[12.5px] leading-relaxed text-foreground">
        <span className="font-medium">Already spotted:</span> {insight}. This is the kind of thing I'll put in your
        brief.
      </p>
    </div>
  );
}

function Masthead({ masthead, cold }: { masthead: DailyBriefData["masthead"]; cold: boolean }) {
  if (cold) {
    return (
      <header>
        <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted-foreground">{masthead.title}</p>
        <h1 className="mt-3 text-[32px] font-medium leading-[1.1] tracking-[-0.01em] text-foreground">
          Welcome to Sketch
        </h1>
        <p className="mt-2.5 max-w-xl text-[16px] italic leading-relaxed text-muted-foreground">
          “Connect a source and your brief assembles itself.”
        </p>
      </header>
    );
  }
  return (
    <header>
      <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-muted-foreground">{masthead.title}</p>
      <h1 className="mt-3 font-serif text-[32px] font-medium leading-[1.1] tracking-[-0.01em] text-foreground">
        {masthead.date}
      </h1>
      <p className="mt-2.5 max-w-xl font-serif text-[16px] italic leading-relaxed text-muted-foreground">
        “{masthead.subtitle}”
      </p>
    </header>
  );
}

function RecentRow({ item, isLast }: { item: RecentItem; isLast: boolean }) {
  const ui = useBriefUi();

  return (
    <RowButton
      onClick={() => ui.openDetail({ kind: "recent", item })}
      className={`group flex items-center gap-3 py-2.5${isLast ? "" : " border-b border-border/50"}`}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-foreground">
          {item.title}
          <span className="ml-2 font-mono text-[10px] font-normal tabular-nums uppercase tracking-[0.06em] text-muted-foreground">
            {item.date}
          </span>
        </p>
        <p className="truncate text-[11.5px] text-muted-foreground">{item.note}</p>
      </div>
      <ActionButton action={item.action} className="shrink-0" />
    </RowButton>
  );
}
