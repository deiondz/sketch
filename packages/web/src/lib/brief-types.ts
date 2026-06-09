/**
 * Types for "The Brief" — the editorial daily chief-of-staff homepage.
 *
 * This is the single data contract for the page. Today it is fed by
 * {@link ./brief-mock.ts}; the backend wiring seam is to replace `fetchMockBrief()`
 * with a real `api.brief.today()` call that returns a {@link DailyBrief}.
 *
 * Action buttons are agent-emitted, not connector-bound: the agent decides the
 * next action and tags it with a `type`; the frontend maps `type` → button via
 * the action registry. New types = one registry entry; unknown types degrade.
 *
 * Every actionable item carries exactly two affordances: a link to the original
 * source file (`sourceUrl`) and one action button. The action button opens the
 * real Sketch chat seeded with `action.prompt`, handing the task to the agent
 * (draft an email, message a teammate, ask Claude to start a ticket, etc.).
 */

export type ActionType = "linear" | "email" | "reminder" | "meeting" | "deal" | "thread" | "notes" | "generic";

export interface LinkedEntity {
  id: string;
  name: string;
}

export interface BriefAction {
  type: ActionType;
  /** Optional label override; falls back to the registry default for the type. */
  label?: string;
  /** The entity this action operates on — present on every real item. */
  linkedEntity?: LinkedEntity;
  /** Visual emphasis. Defaults to "secondary"; "primary" is the yellow accent. */
  intent?: "primary" | "secondary";
  /**
   * The message handed to Sketch chat when the button is clicked. Should contain
   * the full context the agent needs plus the desired outcome.
   */
  prompt: string;
}

export interface MeetingAttendee {
  name: string;
  /** One-line role, e.g. "Partner @ Meridian Partners". */
  role: string;
  /** Optional one-line context about why they matter today. */
  note?: string;
  /** Emphasise as the key person on the call. */
  emphasis?: boolean;
  /** Real Sketch entity id — links to this person's cross-source timeline. */
  entityId?: string;
}

export interface BriefMeeting {
  id: string;
  /** Display time, e.g. "9:30 AM". */
  time: string;
  title: string;
  /** Channel + organiser line, e.g. "Teams · organised by MP". */
  via?: string;
  /** Marks the next/current meeting. */
  isNext?: boolean;
  attendees: MeetingAttendee[];
  /** One-line situational context shown under the attendees. */
  context?: string;
  /** Real Sketch source link surfaced in the detail drawer. */
  sourceUrl?: string;
  actions: BriefAction[];
}

export type PipelineStage = "owed" | "warm" | "inbound" | "stuck" | "cold";

export interface PipelineRow {
  stage: PipelineStage;
  prospect: string;
  signal: string;
  /** Real Sketch source link (the demo recording or thread). */
  sourceUrl?: string;
  /** Real Sketch entity id — links to the prospect's cross-source timeline. */
  entityId?: string;
  /** Display name for the timeline chip (defaults to the prospect). */
  entityName?: string;
  /** Entity kind for the timeline chip accent. Defaults to "person". */
  entityType?: "person" | "company";
  action: BriefAction;
}

export interface Workstream {
  id: string;
  /** Title, e.g. "MP · Tourism / GCC Dashboards". */
  title: string;
  /** Owner / point of contact, e.g. "Salma Nasser". */
  owner: string;
  detail: string;
  /** Real Sketch source link surfaced in the detail drawer. */
  sourceUrl?: string;
  /** Real Sketch entity id for the owner/topic — links to its timeline. */
  entityId?: string;
  /** Display name for the timeline chip (defaults to the owner). */
  entityName?: string;
  /** Entity source type for the chip accent (e.g. "person", "product"). Defaults to "person". */
  entityType?: string;
  action: BriefAction;
}

export interface AdminItem {
  /** Leading emoji glyph, kept editorial. */
  glyph: string;
  text: string;
  /** Real Sketch source link surfaced in the detail drawer. */
  sourceUrl?: string;
  action?: BriefAction;
}

export interface RecentItem {
  title: string;
  /** Short date, e.g. "Jun 4". */
  date: string;
  note: string;
  /** Real Sketch source link surfaced in the detail drawer. */
  sourceUrl?: string;
  /** Real Sketch entity id for a key person — links to their timeline. */
  entityId?: string;
  /** Display name for the timeline chip (defaults to the item title). */
  entityName?: string;
  action: BriefAction;
}

/**
 * A task assigned to you — its action asks Claude to work on it. Tool-agnostic:
 * `key`/`title`/`status`/`url` come from whatever task connector(s) feed the
 * graph (Linear, ClickUp, Jira, …), not a hardcoded tool. The section header
 * reflects the connected tool(s) via {@link BriefSection.note}.
 */
export interface TodoItem {
  /** Issue identifier, e.g. "SKE-180". */
  key: string;
  title: string;
  /** Workflow state, e.g. "In Progress", "In Review", "Todo". */
  status: string;
  /** Real issue URL in the source task tool. */
  url: string;
  action: BriefAction;
}

/**
 * The connector that feeds a Brief section. The Brief is a read over the graph,
 * so each section renders only when its source is connected + has data; a
 * dormant section degrades to a slim connect-nudge.
 */
export type BriefSource = "calendar" | "tasks" | "crm" | "projects" | "misc" | "activity";

export type BriefSectionState = "present" | "dormant";

/**
 * A connector-gated Brief section: its payload plus the source it reads from and
 * whether that source is `present` (connected + has data) or `dormant` (render
 * the slim {@link nudge} instead).
 */
export interface BriefSection<T> {
  source: BriefSource;
  state: BriefSectionState;
  /** Slim one-line connect-nudge shown when the section is dormant. */
  nudge: string;
  /** Header note — e.g. the connected task tool(s), or a pipeline summary. */
  note?: string;
  items: T;
}

export interface DailyBrief {
  masthead: {
    title: string;
    date: string;
    subtitle: string;
  };
  meetings: BriefSection<BriefMeeting[]>;
  todos: BriefSection<TodoItem[]>;
  pipeline: BriefSection<PipelineRow[]>;
  workstreams: BriefSection<Workstream[]>;
  admin: BriefSection<AdminItem[]>;
  recent: BriefSection<RecentItem[]>;
}
