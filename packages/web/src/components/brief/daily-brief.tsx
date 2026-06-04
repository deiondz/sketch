import type { DailyBrief as DailyBriefData, RecentItem } from "@/lib/brief-types";
import { BriefUiProvider, useBriefUi } from "@/lib/brief-ui";
import { ActionButton } from "./action-button";
import { BriefDrawer } from "./brief-drawer";
import { BriefSection } from "./brief-section";
import { DemoPipeline } from "./demo-pipeline";
import { EntityCard } from "./entity-card";
import { MeetingRow } from "./meeting-row";
import { QueryCard } from "./query-card";
import { RowButton } from "./row-button";
import { TodoRow } from "./todo-row";

/**
 * "The Brief" — an editorial, single-column daily briefing. Every section is a
 * set of compact rows; clicking a row opens its full detail in the right-hand
 * drawer, and "Draft" actions open an Email / WhatsApp composer there. The page
 * itself stays short and scannable. Pure presentation over a {@link DailyBriefData}.
 */
export function DailyBrief({ brief }: { brief: DailyBriefData }) {
  return (
    <BriefUiProvider>
      <div className="mx-auto box-content max-w-2xl px-10 py-10">
        <Masthead masthead={brief.masthead} />

        <div className="mt-10 flex flex-col gap-8">
          <BriefSection label="Today's meetings" note={`${brief.meetings.length} meetings`}>
            <div className="flex flex-col">
              {brief.meetings.map((meeting, index) => (
                <MeetingRow key={meeting.id} meeting={meeting} isLast={index === brief.meetings.length - 1} />
              ))}
            </div>
          </BriefSection>

          <BriefSection label="Top to-dos" note="Linear · assigned to you">
            <div className="flex flex-col">
              {brief.todos.map((todo, index) => (
                <TodoRow key={todo.key} todo={todo} isLast={index === brief.todos.length - 1} />
              ))}
            </div>
          </BriefSection>

          <BriefSection label="CRM updates" note={brief.pipelineSummary}>
            <DemoPipeline rows={brief.pipeline} />
          </BriefSection>

          <BriefSection label="Active workstreams">
            <div className="flex flex-col">
              {brief.workstreams.map((workstream, index) => (
                <EntityCard
                  key={workstream.id}
                  workstream={workstream}
                  isLast={index === brief.workstreams.length - 1}
                />
              ))}
            </div>
          </BriefSection>

          <BriefSection label="Admin / finance">
            <QueryCard items={brief.admin} />
          </BriefSection>

          <BriefSection label="New since you last looked">
            <div className="flex flex-col">
              {brief.recent.map((item, index) => (
                <RecentRow key={item.title} item={item} isLast={index === brief.recent.length - 1} />
              ))}
            </div>
          </BriefSection>
        </div>

        <footer className="mt-12 border-t border-border/60 pt-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground/70">
            That's the brief — go look sharp.
          </p>
        </footer>
      </div>

      <BriefDrawer />
    </BriefUiProvider>
  );
}

function Masthead({ masthead }: { masthead: DailyBriefData["masthead"] }) {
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
