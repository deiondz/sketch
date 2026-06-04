import type { BriefMeeting, MeetingAttendee } from "@/lib/brief-types";
import { useBriefUi } from "@/lib/brief-ui";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@sketch/ui/lib/utils";

/**
 * A compact meeting row — time, title, attendee avatars. Clicking opens the full
 * prep detail in the drawer. The next meeting carries a yellow "Now / Next" pill.
 */
export function MeetingRow({ meeting, isLast }: { meeting: BriefMeeting; isLast: boolean }) {
  const ui = useBriefUi();

  return (
    <button
      type="button"
      onClick={() => ui.openDetail({ kind: "meeting", meeting })}
      className={cn("group flex w-full items-center gap-3 py-3 text-left", !isLast && "border-b border-border/50")}
    >
      <time className="w-[64px] shrink-0 font-mono text-[12px] font-medium tabular-nums text-foreground">
        {meeting.time}
      </time>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13.5px] font-medium text-foreground">{meeting.title}</span>
        </div>
        {meeting.via ? <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{meeting.via}</p> : null}
      </div>

      <AvatarStack attendees={meeting.attendees} />

      <CaretRightIcon
        size={14}
        className="shrink-0 text-muted-foreground/50 transition-colors group-hover:text-muted-foreground"
        aria-hidden
      />
    </button>
  );
}

function AvatarStack({ attendees }: { attendees: MeetingAttendee[] }) {
  const shown = attendees.slice(0, 3);
  const overflow = attendees.length - shown.length;

  return (
    <div className="hidden items-center sm:flex">
      {shown.map((attendee, index) => (
        <span
          key={attendee.name}
          className={cn(
            "flex size-[22px] items-center justify-center rounded-full text-[8px] font-medium ring-2 ring-background",
            index > 0 && "-ml-2",
            attendee.emphasis
              ? "bg-[#FEED01] text-[#412402]"
              : "border-[0.5px] border-border bg-muted text-muted-foreground dark:bg-muted/50",
          )}
          aria-hidden
        >
          {initialsOf(attendee.name)}
        </span>
      ))}
      {overflow > 0 ? (
        <span className="-ml-2 flex size-[22px] items-center justify-center rounded-full border-[0.5px] border-border bg-muted text-[8px] font-medium text-muted-foreground ring-2 ring-background dark:bg-muted/50">
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

function initialsOf(name: string): string {
  return name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
