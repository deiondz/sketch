import type { BriefAction, BriefMeeting, MeetingAttendee } from "@/lib/brief-types";
import { type BriefDrawerState, useBriefUi } from "@/lib/brief-ui";
import { EntityChip, type EntityIdentity, useEntityUiOptional } from "@/lib/entity-ui";
import { ArrowUpRightIcon } from "@phosphor-icons/react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@sketch/ui/components/sheet";
import { ActionButton } from "./action-button";

/**
 * Opens an entity's real cross-source timeline in the app-wide entity drawer,
 * closing the Brief drawer first so the two sheets don't stack.
 */
function useOpenTimeline() {
  const briefUi = useBriefUi();
  const entityUi = useEntityUiOptional();
  return (id: string) => {
    briefUi.close();
    entityUi?.openEntity(id);
  };
}

/** Build a one-entity list (or empty) for the timeline chips. */
function entityList(id: string | undefined, name: string, sourceType = "person"): EntityIdentity[] {
  return id ? [{ id, name, sourceType }] : [];
}

/** A row of entity timeline chips under a quiet "Timelines" label. */
function TimelineChips({ entities }: { entities: EntityIdentity[] }) {
  const openTimeline = useOpenTimeline();
  const entityUi = useEntityUiOptional();
  if (!entityUi || entities.length === 0) return null;

  return (
    <div>
      <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Timelines</p>
      <div className="flex flex-wrap gap-1.5">
        {entities.map((entity) => (
          <EntityChip key={entity.id} entity={entity} compact onClick={() => openTimeline(entity.id)} />
        ))}
      </div>
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = {
  owed: "Owed follow-up",
  warm: "Warm",
  inbound: "Inbound",
  stuck: "Stuck",
  cold: "Cold",
};

/**
 * The single right-hand drawer for the Brief. Compact rows open it; it shows the
 * full context plus exactly two affordances — a link to the original source file
 * and the one chat action that hands the task to Sketch.
 */
export function BriefDrawer() {
  const ui = useBriefUi();
  const state = ui.state;

  return (
    <Sheet open={state !== null} onOpenChange={(open) => !open && ui.close()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-[480px]">
        <SheetTitle className="sr-only">Brief detail</SheetTitle>
        <SheetDescription className="sr-only">Context and actions for the selected item.</SheetDescription>
        {state ? <DrawerBody key={drawerKey(state)} state={state} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function drawerKey(state: BriefDrawerState): string {
  switch (state.kind) {
    case "meeting":
      return `meeting-${state.meeting.id}`;
    case "workstream":
      return `workstream-${state.workstream.id}`;
    case "pipeline":
      return `pipeline-${state.row.prospect}`;
    case "todo":
      return `todo-${state.todo.key}`;
    case "recent":
      return `recent-${state.item.title}`;
    case "admin":
      return `admin-${state.item.text.slice(0, 16)}`;
  }
}

function DrawerBody({ state }: { state: BriefDrawerState }) {
  switch (state.kind) {
    case "meeting":
      return <MeetingDetail meeting={state.meeting} />;
    case "workstream":
      return (
        <DetailShell
          eyebrow="Workstream"
          title={state.workstream.title}
          sub={state.workstream.owner}
          action={state.workstream.action}
          sourceUrl={state.workstream.sourceUrl}
          entities={entityList(
            state.workstream.entityId,
            state.workstream.entityName ?? state.workstream.owner,
            state.workstream.entityType ?? "person",
          )}
        >
          <p className="text-[13px] leading-relaxed text-muted-foreground">{state.workstream.detail}</p>
        </DetailShell>
      );
    case "pipeline":
      return (
        <DetailShell
          eyebrow={STAGE_LABEL[state.row.stage] ?? "Pipeline"}
          title={state.row.prospect}
          sub="CRM updates"
          action={state.row.action}
          sourceUrl={state.row.sourceUrl}
          entities={entityList(
            state.row.entityId,
            state.row.entityName ?? state.row.prospect,
            state.row.entityType ?? "person",
          )}
        >
          <p className="text-[13px] leading-relaxed text-muted-foreground">{state.row.signal}</p>
        </DetailShell>
      );
    case "todo":
      return (
        <DetailShell
          eyebrow={`Linear · ${state.todo.status}`}
          title={`${state.todo.key} · ${state.todo.title}`}
          sub="Assigned to you"
          action={state.todo.action}
          sourceUrl={state.todo.url}
        >
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            Hand this ticket to Sketch and it will read the issue, plan the work, and start on the implementation.
          </p>
        </DetailShell>
      );
    case "recent":
      return (
        <DetailShell
          eyebrow={`New · ${state.item.date}`}
          title={state.item.title}
          sub="Recent meeting"
          action={state.item.action}
          sourceUrl={state.item.sourceUrl}
          entities={entityList(state.item.entityId, state.item.entityName ?? state.item.title)}
        >
          <p className="text-[13px] leading-relaxed text-muted-foreground">{state.item.note}</p>
        </DetailShell>
      );
    case "admin":
      return (
        <DetailShell
          eyebrow="Admin / finance"
          title={`${state.item.glyph}  To handle`}
          sub="Operations"
          action={state.item.action}
          sourceUrl={state.item.sourceUrl}
        >
          <p className="text-[13px] leading-relaxed text-foreground">{state.item.text}</p>
        </DetailShell>
      );
  }
}

function DetailShell({
  eyebrow,
  title,
  sub,
  action,
  sourceUrl,
  entities,
  children,
}: {
  eyebrow: string;
  title: string;
  sub?: string;
  action?: BriefAction;
  sourceUrl?: string;
  entities?: EntityIdentity[];
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5 overflow-y-auto px-6 pb-8 pt-12">
      <header>
        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{eyebrow}</p>
        <h2 className="mt-2 text-[18px] font-semibold leading-snug text-foreground">{title}</h2>
        {sub ? <p className="mt-1 text-[12px] text-muted-foreground">{sub}</p> : null}
      </header>
      {children}
      {entities && entities.length > 0 ? <TimelineChips entities={entities} /> : null}
      <ActionFooter action={action} sourceUrl={sourceUrl} />
    </div>
  );
}

/**
 * The two affordances for an item, sitting together as a matched pair: the chat
 * action and the link to the original source file.
 */
function ActionFooter({ action, sourceUrl }: { action?: BriefAction; sourceUrl?: string }) {
  if (!action && !sourceUrl) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
      {action ? <ActionButton action={action} stopPropagation={false} /> : null}
      {sourceUrl ? <SourceLink url={sourceUrl} /> : null}
    </div>
  );
}

/** A link out to the real source — Fireflies recording, Gmail thread, or Linear. */
function SourceLink({ url }: { url: string }) {
  const label = url.includes("fireflies")
    ? "Open in Fireflies"
    : url.includes("mail.google")
      ? "Open in Gmail"
      : url.includes("linear.app")
        ? "Open in Linear"
        : "Open source";

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1.5 rounded-full border-[0.5px] border-border bg-transparent px-3 py-1 text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted/50 hover:text-foreground"
    >
      <ArrowUpRightIcon size={13} weight="bold" aria-hidden />
      {label}
    </a>
  );
}

function MeetingDetail({ meeting }: { meeting: BriefMeeting }) {
  return (
    <div className="flex flex-col gap-5 overflow-y-auto px-6 pb-8 pt-12">
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[13px] font-medium tabular-nums text-foreground">{meeting.time}</span>
          {meeting.isNext ? (
            <span className="rounded-full bg-[#FEED01] px-2 py-[1px] font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-[#412402]">
              Now / Next
            </span>
          ) : null}
        </div>
        <h2 className="mt-2 text-[18px] font-semibold leading-snug text-foreground">{meeting.title}</h2>
        {meeting.via ? <p className="mt-1 text-[12px] text-muted-foreground">{meeting.via}</p> : null}
      </header>

      <div>
        <p className="mb-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Attendees</p>
        <ul className="flex flex-col gap-3.5">
          {meeting.attendees.map((attendee) => (
            <AttendeeRow key={attendee.name} attendee={attendee} />
          ))}
        </ul>
      </div>

      {meeting.context ? (
        <div>
          <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">Context</p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">{meeting.context}</p>
        </div>
      ) : null}

      <TimelineChips
        entities={meeting.attendees
          .filter((attendee) => attendee.entityId)
          .map((attendee) => ({ id: attendee.entityId as string, name: attendee.name, sourceType: "person" }))}
      />

      <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        {meeting.actions.map((action) => (
          <ActionButton key={`${action.type}-${action.label}`} action={action} stopPropagation={false} />
        ))}
        {meeting.sourceUrl ? <SourceLink url={meeting.sourceUrl} /> : null}
      </div>
    </div>
  );
}

function AttendeeRow({ attendee }: { attendee: MeetingAttendee }) {
  const initials = attendee.name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <li className="flex gap-3">
      <div
        className={`mt-[1px] flex size-[28px] shrink-0 items-center justify-center rounded-full text-[10px] font-medium ${
          attendee.emphasis
            ? "bg-[#FEED01] text-[#412402]"
            : "border-[0.5px] border-border bg-muted text-muted-foreground dark:bg-muted/50"
        }`}
        aria-hidden
      >
        {initials}
      </div>
      <div className="min-w-0">
        <p className="text-[13px] leading-tight text-foreground">
          <span className="font-medium">{attendee.name}</span>
          <span className="text-muted-foreground"> — {attendee.role}</span>
        </p>
        {attendee.note ? (
          <p className="mt-0.5 text-[12px] leading-relaxed text-muted-foreground">{attendee.note}</p>
        ) : null}
      </div>
    </li>
  );
}
