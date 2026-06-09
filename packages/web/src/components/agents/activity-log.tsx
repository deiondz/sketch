/**
 * The Activity log — a read-only ledger of what the team did. It's pure
 * observability: each event reads as one line collapsed (timestamp · who ·
 * action · status) and expands to the full trace — the graph slice read, the
 * exact effect, any delegation hop (e.g. → Claude Code), the graph timeline
 * that fed it, and any draft it produced.
 *
 * There are no approve/act verbs here by design. A draft you *see*; acting on
 * it (approve/edit/send) is pushed to where you already are — Slack / WhatsApp.
 */
import type { ActivityDelegation, ActivityDraft, ActivityEvent, TimelineMention } from "@/lib/agents-types";
import { ArrowUpRightIcon, CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";
import { useState } from "react";

const STATUS_TAG: Record<ActivityEvent["status"], { label: string; className: string }> = {
  done: { label: "Done", className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  sent: { label: "Sent", className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" },
  drafted: { label: "Drafted", className: "bg-muted text-muted-foreground" },
  waiting: { label: "Needs you", className: "bg-[#FEED01]/20 text-[#9a7b00] dark:text-[#FEED01]" },
};

export function ActivityLog({ events }: { events: ActivityEvent[] }) {
  if (events.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border py-10 text-center text-[13px] text-muted-foreground">
        No activity yet — nothing's been routed to this project.
      </p>
    );
  }

  return (
    <ul className="flex flex-col">
      {events.map((event, index) => (
        <EventRow key={event.id} event={event} isLast={index === events.length - 1} />
      ))}
    </ul>
  );
}

function EventRow({ event, isLast }: { event: ActivityEvent; isLast: boolean }) {
  const [open, setOpen] = useState(event.status === "waiting");
  const tag = STATUS_TAG[event.status];

  return (
    <li className={cn(!isLast && "border-b border-border/50")}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group flex w-full items-start gap-3 py-3 text-left"
      >
        <CaretRightIcon
          size={12}
          weight="bold"
          aria-hidden
          className={cn("mt-1 shrink-0 text-muted-foreground/50 transition-transform", open && "rotate-90")}
        />
        <time className="mt-[1px] w-[54px] shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {event.timestamp}
        </time>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium leading-snug text-foreground">{event.action}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span aria-hidden>{event.agentGlyph}</span>
            <span className="font-medium text-foreground/70">{event.agentName}</span>
            <span className="truncate">· {event.trigger}</span>
          </p>
        </div>
        <span
          className={cn(
            "mt-[1px] shrink-0 rounded-full px-2 py-[2px] font-mono text-[9px] uppercase tracking-[0.06em]",
            tag.className,
          )}
        >
          {tag.label}
        </span>
      </button>

      {open ? (
        <div className="ml-[78px] flex flex-col gap-3 pb-4 pr-1">
          {event.graphSlice ? <TraceField label="Graph slice read" value={event.graphSlice} /> : null}
          {event.detail ? <TraceField label="What it did" value={event.detail} /> : null}
          {event.delegation ? <DelegationTrace delegation={event.delegation} /> : null}
          {event.timeline ? <TimelineProof mentions={event.timeline} /> : null}
          {event.draft ? <DraftPreview draft={event.draft} /> : null}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            {event.outcome ? <span className="text-foreground/75">{event.outcome}</span> : null}
            {event.cost ? <span className="font-mono tabular-nums text-muted-foreground/80">{event.cost}</span> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function TraceField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">{label}</p>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{value}</p>
    </div>
  );
}

/** A nested delegation hop — spec down, result up (e.g. Sketch → Claude Code). */
function DelegationTrace({ delegation }: { delegation: ActivityDelegation }) {
  return (
    <div className="rounded-md border-l-2 border-border bg-muted/30 py-2 pl-3 pr-2.5">
      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">
        Dispatched → {delegation.to}
      </p>
      <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
        <span className="text-foreground/60">spec ↓ </span>
        {delegation.spec}
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-foreground/80">
        <span className="text-foreground/60">result ↑ </span>
        {delegation.result}
      </p>
    </div>
  );
}

/** The graph timeline that fed the action — the "acting on the graph" proof. */
function TimelineProof({ mentions }: { mentions: TimelineMention[] }) {
  return (
    <div>
      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">From the graph</p>
      <ul className="mt-1.5 flex flex-col gap-1.5">
        {mentions.map((mention) => (
          <li
            key={`${mention.date}-${mention.text.slice(0, 12)}`}
            className="rounded-md border-[0.5px] border-border bg-muted/30 px-2.5 py-2"
          >
            <div className="flex items-center gap-2">
              <span className="font-mono text-[9px] uppercase tracking-[0.06em] text-muted-foreground">
                {mention.date} · {mention.source}
              </span>
              {mention.url ? (
                <a
                  href={mention.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
                >
                  Open
                  <ArrowUpRightIcon size={10} weight="bold" aria-hidden />
                </a>
              ) : null}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-foreground/80">{mention.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A draft the agent produced — shown so you can see its work. You don't act on
 * it here; the approval was pushed to chat (`draft.channel`), which is where
 * you approve, edit, or send.
 */
function DraftPreview({ draft }: { draft: ActivityDraft }) {
  return (
    <div className="rounded-lg border-[0.5px] border-border bg-card p-3">
      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/70">Drafted</p>
      <div className="mt-2 flex flex-col gap-0.5 border-b border-border/50 pb-2 text-[12px]">
        <p className="text-muted-foreground">
          To <span className="text-foreground">{draft.to}</span>
        </p>
        {draft.subject ? (
          <p className="text-muted-foreground">
            Subject <span className="text-foreground">{draft.subject}</span>
          </p>
        ) : null}
      </div>
      <p className="mt-2 whitespace-pre-line text-[12.5px] leading-relaxed text-foreground/85">{draft.body}</p>
      <div className="mt-3 flex items-center gap-1.5 rounded-md bg-muted/50 px-2.5 py-2 text-[11px] text-muted-foreground">
        <ArrowUpRightIcon size={12} weight="bold" aria-hidden className="shrink-0" />
        <span>
          Pushed to <span className="font-medium text-foreground/80">{draft.channel ?? "your phone"}</span> to approve —
          act on it there
        </span>
      </div>
    </div>
  );
}
