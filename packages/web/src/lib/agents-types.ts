/**
 * Types for the Agents surface — your AI team.
 *
 * **Sketch** is the always-on conductor (the brief, the everywhere-responder).
 * You *hire* four specialists — the horsemen: **Forge** (project/repo),
 * **Atlas** (the task layer), **Scout** (my inbound triage), **Echo** (the
 * outbound conversationalist). Each walks a trust journey (shadow → connected →
 * trusted), reads the shared graph for context, and writes to one bounded store.
 * Every agent fills in the same config *spine* (instructions · reads · writes ·
 * autonomy · its work surface), split into Configure | Activity. Sketch web is
 * for *configuring* and *observing*; time-bound approvals are pushed to chat.
 *
 * Today it is fed by {@link ./agents-mock.ts}; the backend wiring seam is to
 * replace `fetchMockAgentSurface()` / `fetchMockProject()` with `api.agents.*`.
 *
 * Maps onto the real backend: an agent *role* is a `users` row (`type='agent'`,
 * `description`=instructions, `allowed_tools`=toolbelt, `reports_to`=manager); a
 * *posting* is the channel/project binding (`channels.agent_user_id`,
 * `whatsapp_groups.agent_user_id`, `whatsapp_fallback_agent_id` = the Sketch
 * default); standing orders = `scheduled_tasks`.
 */

import type { SkillCategory } from "@sketch/shared";

/** Live status vocabulary — color + glyph, consistent across rows and chips. */
export type AgentStatus = "working" | "standing-by" | "waiting" | "paused" | "unstaffed";

/** The platform a channel lives on. Telegram + ClickUp are near-term surfaces. */
export type Platform = "slack" | "whatsapp" | "telegram" | "clickup" | "web";

/** WhatsApp transport tier — Cloud API (customer-facing) vs Baileys (internal). */
export type Transport = "cloud-api" | "baileys" | "none";

/**
 * A loose grouping of teammates (kept for the roster's section labels; the real
 * axis is read → write, not this):
 * - `chief`    — Sketch: the one you talk to, present everywhere, triages.
 * - `internal` — Atlas/Forge: triggered background workers, act inside your org.
 * - `outbound` — Scout (my inbound, acts on my behalf) / Echo (the outbound
 *   conversationalist) — both act as their own identity.
 */
export type RoleKind = "chief" | "internal" | "outbound";

/**
 * Where an agent sits on the trust journey:
 * - `always-on`  — Sketch: never hired, never off; the background conductor.
 * - `not-hired`  — available to hire; does nothing yet.
 * - `shadow`     — hired; reads the graph and *proposes*, but holds no write access.
 * - `connected`  — given its write target; *acts*, but still proposes first.
 * - `trusted`    — graduated; acts autonomously within its leash.
 */
export type AgentLifecycle = "always-on" | "not-hired" | "shadow" | "connected" | "trusted";

/**
 * The setup an agent needs to graduate from shadow → trusted. Only the *write*
 * side is configured — every agent reads the shared graph for free.
 */
export interface AgentSetup {
  /** The one substrate it binds to / writes into (repo, task store, CRM). */
  connect: string;
  /** Identity it acts as — only for agents that speak externally (Scout/Echo). */
  face?: string;
  /** Its current leash: what's automatic vs proposed, and the bounds. */
  leash: string;
}

/**
 * What wakes an agent — a *definitive* set of wake sources, intrinsic to the
 * role (not a list of toggles you tune). Every agent wakes on exactly one of:
 * - `sketch`   — Sketch hands it work (a message). Forge wakes only this way.
 * - `message`  — an inbound human message in a chat (Sketch's mentions & DMs).
 * - `webhook`  — an inbound external event: Gmail, calendar invite, LinkedIn (Scout).
 * - `whatsapp` — a WhatsApp message; the conversation is the hook (Echo).
 * - `schedule` — a clock: wake, run the loop, sleep (Atlas's hourly sweep).
 *
 * The *kind* is fixed per role; what's editable is the parameters (Atlas's
 * groups + frequency, Scout's which webhooks). Where a role has versions
 * (Scout, Echo), the kind stays constant — only the source/line + instructions
 * vary.
 */
export type TriggerKind = "sketch" | "message" | "webhook" | "whatsapp" | "schedule";

/** One trigger on an agent — the intrinsic wake source + a parameter summary. */
export interface AgentTrigger {
  kind: TriggerKind;
  /** The one-line statement, e.g. "When Sketch asks", "Every hour". */
  label: string;
  /** Editable-parameter summary, e.g. "Gmail · Calendar · LinkedIn", "sweeps 4 groups". */
  detail?: string;
  enabled: boolean;
}

/**
 * An external **skill** attached to an agent — a know-how pack (a `SKILL.md`),
 * not an action. The Notion skill carries how your Notion is structured; the
 * cold-email skill carries your outbound playbook. Skills layer competence on
 * top of tools; they're authored, reusable, and live in the shared skills
 * catalog (external to the agent), unlike tools (internal runtime capabilities).
 */
export interface AgentSkillRef {
  /** Catalog id, e.g. "notion", "cold-email". */
  id: string;
  name: string;
  description: string;
  /** Real skill category from the shared taxonomy (crm, comms, engineering, …). */
  category: SkillCategory;
}

/** A reusable agent role — the "cast". Defined once, posted to many projects. */
export interface AgentRole {
  id: string;
  name: string;
  /** Single-character glyph (emoji) for avatars/chips. */
  glyph: string;
  /** One-line role description. */
  tagline: string;
  kind: RoleKind;
  /** Triggers / standing orders. */
  beat: string;
  toolbelt: string[];
  /** When it taps a human. */
  escalation: string;
  transport: Transport;
  /** Where it sits on the trust journey. */
  lifecycle: AgentLifecycle;
  /** The editable system message — the agent's brain. Every agent has one. */
  instructions?: string;
  /** What wakes the agent (the universal "when" axis). */
  triggers?: AgentTrigger[];
  /** Internal tools this agent is granted — canonical names from AGENT_TOOL_CATALOG. */
  toolNames?: string[];
  /** The consequential subset of toolNames that requires approval before acting. */
  approvalToolNames?: string[];
  /** External know-how packs (skills) attached to this agent. */
  skills?: AgentSkillRef[];
  /** Read surface — the shared context it draws on (the moat). */
  reads: string;
  /** Write target — the one operational store it acts into (its blast radius). */
  writes: string;
  /** What hiring + graduating it requires; absent for the always-on chief. */
  setup?: AgentSetup;
  /** Which registered number it acts as — for agents that speak externally. */
  actsAsNumberId?: string;
  /** A one-line live state, e.g. "Chasing 6 open loops · 1 needs you". */
  queueSummary?: string;
  /** The agent's own activity ledger — what it's done (read-only observability). */
  activity?: ActivityEvent[];
}

/** A registered send-from number (the "acts-as" registry for outbound roles). */
export interface AgentNumber {
  id: string;
  label: string;
  transport: Transport;
}

/**
 * A project-scoped posting of a role — "Forge-on-Helios". Binds one role to one
 * project's context (its repo / graph slice), with a live status of what that
 * posting is doing here. The same role can be posted to many projects.
 */
export interface Posting {
  roleId: string;
  status: AgentStatus;
  /** What this role does on this project, e.g. "Watches chatter → todos". */
  job: string;
  /** This posting's bound context, e.g. "repo canvasx/mp-helios" or an acts-as number. */
  scope?: string;
}

/** A source feeding a project — projects are many-to-many with channels. */
export interface ProjectSource {
  label: string;
  platform: Platform;
}

/**
 * A machine registered to run Forge for a project. Contributed *from the
 * machine* (via the desktop adapter) — the local path + auth can't be inferred
 * from chat or typed into a web form, so the UI shows runners, it doesn't
 * capture them.
 */
export interface ClaudeRunner {
  /** Whose machine, e.g. "Himanshu · MBP 16" — or "Cloud cowork" for a cloud runner. */
  machine: string;
  /** The local repo path on that machine, e.g. "~/projects/mp-helios" ("—" for cloud). */
  path: string;
  online: boolean;
  /** A registered local machine, or a cloud cowork environment (no local machine needed). */
  kind?: "local" | "cloud";
  /** The default runner Forge dispatches to. */
  isDefault?: boolean;
}

/**
 * Forge's per-project binding — what makes "Forge-on-Helios" real. Forge is the
 * one agent that instantiates per project, so this config lives on the project,
 * not on the agent. Ready when the repo, ≥1 runner, and a post-to are all set.
 */
export interface ForgeSetup {
  /** The GitHub remote, e.g. "canvasx/mp-helios". Undefined = not linked. */
  repo?: string;
  /** Machines that can execute — registered from each machine. */
  runners: ClaudeRunner[];
  /** Where Forge posts results, e.g. "#MP · Helios thread (via Sketch)". */
  postTo?: string;
}

/** A single mention in the graph timeline that fed an action (the Daniel moment). */
export interface TimelineMention {
  date: string;
  source: string;
  text: string;
  url?: string;
}

/**
 * A pre-drafted message, shown expanded in an event so you can *see* what the
 * agent produced. Acting on it (approve/edit/send) happens where you already
 * are — `channel` names the chat it was pushed to, not a button on this surface.
 */
export interface ActivityDraft {
  to: string;
  subject?: string;
  body: string;
  /** Where the approval was pushed for you to act, e.g. "WhatsApp · success line". */
  channel?: string;
}

/** A delegation hop — e.g. Forge dispatching Claude Code: spec down, result up. */
export interface ActivityDelegation {
  to: string;
  spec: string;
  result: string;
}

/**
 * A single observability event (the Activity log). Reads as one line collapsed
 * (timestamp · trigger · action · status) and expands to the full trace: which
 * teammate acted, the graph slice read, the exact effect, any delegation hop,
 * the graph timeline that fed it, and any draft awaiting approval.
 */
export interface ActivityEvent {
  id: string;
  timestamp: string;
  /** Which teammate acted (a project's activity is multi-agent). */
  agentName: string;
  agentGlyph: string;
  /** What woke the agent. */
  trigger: string;
  /** Headline action. */
  action: string;
  graphSlice?: string;
  detail?: string;
  outcome?: string;
  cost?: string;
  status: "done" | "sent" | "drafted" | "waiting";
  /** Scout's triage funnel: the category of an inbound signal. */
  verdict?: "prospect" | "meeting" | "action" | "conversation" | "noise" | "ambiguous";
  /** Scout's triage reasoning (graph), e.g. "net-new external domain → ICP fit ✓". */
  triage?: string;
  /** Where Scout sent it — its own action or a hand-off, e.g. "CRM", "→ Atlas", "→ Echo". */
  routedTo?: string;
  /** A nested delegation (e.g. → Claude Code). */
  delegation?: ActivityDelegation;
  /** Graph timeline that fed the action — the "acting on the graph" proof. */
  timeline?: TimelineMention[];
  /** A pre-drafted message awaiting approval. */
  draft?: ActivityDraft;
}

/**
 * A first-class project. Born two ways — `derived` (the graph proposes it from
 * a workstream) or `defined` (you create it explicitly) — but either way a
 * canonical record you can name, open, and configure. The graph enriches it; it
 * no longer solely owns it.
 */
export interface Project {
  id: string;
  name: string;
  /** How the project came to exist. */
  origin: "derived" | "defined";
  /** Client / account, e.g. "Meridian Partners". */
  client?: string;
  /** Owner / point of contact, e.g. "Yasmin Farouk". */
  owner?: string;
  /** Human state line, e.g. "Proposal out, awaiting feedback". */
  state: string;
  /** Rollup status across the team (unstaffed when the team is empty). */
  status: AgentStatus;
  team: Posting[];
  sources: ProjectSource[];
  /** Forge's per-project binding, when Forge is on this project. */
  forge?: ForgeSetup;
  activity: ActivityEvent[];
}

/** A connected channel/group, manned by Sketch, holding many projects. */
export interface Channel {
  id: string;
  name: string;
  platform: Platform;
  /** Triage line, e.g. "Sketch routes inbound to 4 projects". */
  triageLine: string;
  projects: Project[];
}

/** The full payload for the Agents surface. */
export interface AgentSurface {
  channels: Channel[];
  roles: AgentRole[];
  numbers: AgentNumber[];
  /** Echo's fleet — so the roster can list each line (number) directly. */
  echoFleet?: EchoFleet;
  /** Atlas's per-project bindings — its projects are config, not separate instances. */
  atlasConfig?: AtlasConfig;
  /** Scout's intake config — its surfaces are config, not separate instances. */
  scoutConfig?: ScoutConfig;
  /** The Brief agent's per-user section/source config. */
  briefConfig?: BriefConfig;
}

/** Bundle for the project detail page — project + breadcrumb + role lookup. */
export interface ProjectDetailData {
  project: Project;
  channel: Pick<Channel, "id" | "name" | "platform">;
  roles: AgentRole[];
  numbers: AgentNumber[];
  /** Atlas's per-project task binding, when Atlas runs here — feeds the Wiring panel. */
  atlasBinding?: AtlasProject;
}

/**
 * How a project is plumbed, rolled up across its agent bindings — the "is this
 * project ready to be worked?" status the Projects index sorts on:
 * - `wired`        — agents posted and their write targets (board / repo) set.
 * - `needs-wiring` — born but unplumbed: a proposed board to confirm, or a repo
 *                    not linked. The "big deal" backlog.
 * - `light-store`  — tracked in Sketch's built-in store; no real board linked yet.
 * - `unstaffed`    — no agent posted yet.
 */
export type ProjectWiring = "wired" | "needs-wiring" | "light-store" | "unstaffed";

/**
 * A project flattened across channels for the **Projects index** — the
 * destination that would sit behind a "Projects" tab. Carries the derived
 * {@link ProjectWiring} rollup so the index can pin what needs you.
 */
export interface ProjectListItem {
  id: string;
  name: string;
  origin: "derived" | "defined";
  client?: string;
  owner?: string;
  state: string;
  status: AgentStatus;
  channelName: string;
  platform: Platform;
  wiring: ProjectWiring;
  /** One-line reason on an unwired project, e.g. "Repo not linked" / "Confirm the board". */
  wiringNote?: string;
  /** The agents posted here — glyph + name, for avatar chips. */
  team: { id: string; glyph: string; name: string }[];
  /** Where todos land when wired, e.g. "Notion · MP / Helios". */
  taskTarget?: string;
  /** Forge's repo, when bound. */
  repo?: string;
}

/** Where an internal agent is posted — derived from the project teams. */
export interface RolePosting {
  projectId: string;
  projectName: string;
  channelName: string;
  status: AgentStatus;
  job: string;
  scope?: string;
}

/** A Forge instance bound to one project — the project's setup + display fields. */
export interface ForgeBinding extends ForgeSetup {
  projectId: string;
  projectName: string;
  channelName: string;
  status: AgentStatus;
  /** Forge's activity *on this project* — activity is per project, not generic. */
  activity: ActivityEvent[];
}

/**
 * The state of an Atlas project binding — where one project's todos land. A
 * destination is two levels: the **system** (Notion) and the **container**
 * within it (the "MP / Helios" database). States:
 * - `confirmed`   — you've okayed this binding.
 * - `proposed`    — Atlas inferred it for a new project; awaits one-tap confirm.
 * - `light-store` — no task tool linked; using Sketch's built-in store.
 */
export type RoutingState = "confirmed" | "proposed" | "light-store";

/**
 * How far Atlas syncs with the task board:
 * - `two-way`     — chat ↔ board; closes from either side, reflects done in the brief.
 * - `write-back`  — marks done from chat, but doesn't watch the board.
 * - `create-only` — files and forgets; status lives on the board.
 */
export type AtlasSync = "two-way" | "write-back" | "create-only";

/** Where Atlas confirms a tracked todo + chases overdue ones — DM, in-thread, or both. */
export type AtlasConfirmChannel = "dm" | "thread";

/**
 * When Atlas files vs asks:
 * - `auto-clear`  — auto-files unambiguous commitments, proposes the fuzzy ones.
 * - `propose-all` — one-tap confirm on every todo.
 * - `auto-all`    — files everything; fix mistakes after.
 */
export type AtlasAutonomy = "auto-clear" | "propose-all" | "auto-all";

/**
 * Atlas's per-project binding — the task-layer analog of Forge's repo binding.
 * Atlas instantiates *per project*: each one carries its own board, what it
 * watches, clearly-laid-down instructions, and its own behavior (sync, confirm,
 * autonomy) — so different clients can run by different rules. Atlas evolves
 * these bindings over time; you confirm the proposals.
 */
export interface AtlasProject {
  projectId: string;
  projectName: string;
  /** The channel it surfaced from, when it's a channel project. */
  channelName?: string;
  state: RoutingState;
  /** Board tool, e.g. "Notion", "Linear", "GitHub Projects". Undefined = light store. */
  system?: string;
  /** The specific list/board/database within that system. */
  container?: string;
  /** Sources this project captures commitments from (channels / meetings). */
  captures: string[];
  /** Why Atlas proposed this binding (shown on `proposed` projects). */
  rationale?: string;
  /** This project's operating instructions — clearly laid down, like Scout's. */
  instructions: string;
  /** How far this project syncs with its board. */
  sync: AtlasSync;
  /** Confirm + nudge channels for this project — DM, in-thread, or both. */
  confirmChannels: AtlasConfirmChannel[];
  /** Filing autonomy for this project. */
  autonomy: AtlasAutonomy;
  /** A peek at the last todo Atlas filed here — activity is per project. */
  lastTodo?: { timestamp: string; action: string; system: string };
}

/**
 * Atlas's config — global brain (instructions on the role) plus the projects it
 * runs. Like Forge, the real configuration lives *per project*; the agent level
 * only holds the default board for new projects and the systems it may write to.
 */
export interface AtlasConfig {
  active: boolean;
  /** Where todos go when Atlas has no better signal for a new project. */
  defaultSystem: string;
  /** Task systems Atlas is allowed to write to. */
  connectedSystems: string[];
  /** Per-project bindings — board + captures + instructions + behavior. */
  projects: AtlasProject[];
}

/** An intake trigger Scout watches — from the pre-built catalog, with a cheap pre-filter. */
export interface ScoutTrigger {
  label: string;
  enabled: boolean;
  /** The cheap noise gate before graph/web triage, e.g. "external senders only". */
  preFilter?: string;
}

/** A gated send permission — the consequential half of the read/send split. */
export interface ScoutSendPermission {
  label: string;
  granted: boolean;
  /** Caveat, e.g. "no official API — draft-only / paste-ready". */
  note?: string;
}

/** The autonomy dial for one touch type — drafts vs auto-sends. */
export interface ScoutAutonomy {
  touch: string;
  level: "draft" | "auto-send";
  hint: string;
}

/**
 * Scout's config — the inbound/pre-sales agent. Triage-first: it gates every
 * inbound signal for relevance before qualifying. Read access is ungated; send
 * is gated per connector (the read/send split). The dial is split by touch type.
 */
export interface ScoutConfig {
  active: boolean;
  /** "My inbound" — Scout's job line. */
  roleLine: string;
  /** The current dial summary, e.g. "Drafts · you send". */
  autonomyPill: string;
  /** Acts-as identities — number, email identity, calendar. */
  identities: string[];
  /** Email identity: its own `sales@` (freer to send) vs your inbox (draft-first). */
  emailIdentity: "own" | "inbox";
  triggers: ScoutTrigger[];
  /** Ungated read & enrich grants. */
  reads: string[];
  /** Gated send toggles (the consequential permissions). */
  sends: ScoutSendPermission[];
  autonomy: ScoutAutonomy[];
  /** Today's funnel summary, e.g. "6 signals triaged · 1 qualified · 1 booked". */
  today: string;
  /** A config-level graduation suggestion earned from the approval history. */
  graduationNudge?: string;
  /** The triage funnel — one event per inbound signal. */
  funnel: ActivityEvent[];
}

/** One conversation Echo is holding — per-person, stateful (the conversationalist shape). */
export interface EchoThread {
  id: string;
  person: string;
  /** Who they are, e.g. "Existing client · Meridian Partners" or "Lead · Acme (from Scout)". */
  context: string;
  channel: string;
  lastMessage: string;
  status: "live" | "awaiting-you" | "booked" | "handed-back";
  target: "prospect" | "client";
}

/** Echo's product-knowledge readiness — it can only speak as well as the graph it reads. */
export interface EchoKnowledge {
  answerable: number;
  total: number;
  /** Common questions with no doc in the graph yet. */
  gaps: string[];
}

/**
 * The kind of conversation an Echo instance runs — presets its system message,
 * tools, and hand-back rules. All three identify who they're talking to and
 * fetch history from the shared graph; they differ in voice + intent:
 * - `qualifier` — inbound lead qualification (prospects Scout hands over).
 * - `support`   — reactive customer support, answers from product docs.
 * - `success`   — proactive client / account management, end-to-end.
 */
export type EchoType = "qualifier" | "support" | "success";

/**
 * A document attached to an Echo instance. Attaching it is an *ingestion*
 * action — the doc lands in the shared graph (tagged to this instance's domain),
 * so every agent can then read it. Echo doesn't write the graph; you feed it.
 */
export interface EchoDoc {
  name: string;
  /** How it was added, e.g. "Uploaded", "Notion", "Synced from #support". */
  source: string;
}

/**
 * One Echo instance — Echo is the one *multi-instance* horseman: a fleet, one
 * per line. Each instance binds a number (its face) + a doc set + a type, and
 * holds its own conversations. The shared engine: identify the person from the
 * graph, pull their history, converse.
 */
export interface EchoInstance {
  id: string;
  /** Human label, e.g. "Inbound leads — Sales line". */
  name: string;
  type: EchoType;
  active: boolean;
  /** The WhatsApp Cloud API number this instance speaks from. */
  number: string;
  /**
   * The account/project this line is tied to — bounds the graph slice it may
   * read (default-deny). Undefined = not tied to one account (e.g. an inbound
   * leads or all-customers line that answers from its attached files only).
   */
  boundAccount?: string;
  /** The editable operating prompt — this instance's voice (its brain). */
  instructions: string;
  /** What wakes this line (Listen on its number) — the universal "when" axis. */
  triggers?: AgentTrigger[];
  /** Internal tools this line is granted (canonical names from AGENT_TOOL_CATALOG). */
  toolNames?: string[];
  /** The consequential subset that requires approval before acting. */
  approvalToolNames?: string[];
  /** External know-how packs (skills) attached to this line. */
  skills?: AgentSkillRef[];
  /** Docs attached to this instance (ingested to the shared graph, tagged here). */
  docs: EchoDoc[];
  knowledge: EchoKnowledge;
  /** When this instance stops and hands the thread back to you. */
  handBack: string;
  threads: EchoThread[];
}

/** Echo's fleet — the roster of instances under the one Echo role. */
export interface EchoFleet {
  instances: EchoInstance[];
}

/**
 * One row in Sketch's per-group policy — *where* Sketch is present and *how
 * expensive / chatty* it is there. The design-partner ask: Opus in the core
 * strategy room, a cheap model in DMs. `isDefault` marks the org-default row new
 * groups inherit; per-group rows override it.
 */
export interface GroupPolicy {
  group: string;
  platform: Platform;
  /** Which model Sketch runs in this room. */
  model: "opus" | "sonnet" | "haiku";
  /** How Sketch engages — every message, only when @mentioned, or muted. */
  responsiveness: "all" | "mentions" | "off";
  /** Message budget for chatty / cost-sensitive rooms, e.g. "20 / day". Undefined = no cap. */
  rateCap?: string;
  /** A peek at the last thing Sketch did here. */
  lastActivity?: string;
  /** The org-default row — applies to any group without its own override. */
  isDefault?: boolean;
  /**
   * What this chat mostly discusses, inferred from the knowledge graph — the
   * entity it binds to, e.g. "Meridian Partners". Read-only context, not a setting.
   */
  discusses?: string;
}

/**
 * Sketch's config — the always-on conductor. Its work surface is the per-group
 * policy table (model · responsiveness · rate cap), with an org-default row.
 */
export interface SketchConfig {
  groups: GroupPolicy[];
}

/**
 * One section of a user's daily brief. Sections are toggleable per person and
 * often connector-gated — one user wants Meta Ads in their brief, another
 * doesn't — which is why the Brief is its own (per-user) background agent.
 */
export interface BriefSection {
  /** e.g. "Needs you", "Meetings today", "Meta Ads performance". */
  label: string;
  /** Where it's sourced from, e.g. "The graph", "Google Calendar", "Meta Ads". */
  source: string;
  enabled: boolean;
  /** A connector this section depends on; absent = a core section, always available. */
  connector?: string;
}

/**
 * The Brief agent's config — per user. Everyone's brief is different (different
 * sources, different sections), so this is owned by the individual. An org-level
 * brief is a later stage.
 */
export interface BriefConfig {
  /** When the brief is compiled, e.g. "7:45 AM, every weekday". */
  schedule: string;
  /** Where it lands, e.g. "Home · The Brief". */
  destination: string;
  sections: BriefSection[];
}

/** Bundle for the agent config page — the role + where it works + its activity. */
export interface RoleDetailData {
  role: AgentRole;
  /** Projects this agent is posted to (internal agents). */
  postings: RolePosting[];
  /** Forge only: its per-project bindings, each with repo/runners/post-to. */
  forgeBindings?: ForgeBinding[];
  /** Atlas only: its full task-layer config (capture · routing · sync · nudge · autonomy). */
  atlasConfig?: AtlasConfig;
  /** Scout only: its triage funnel + intake/permissions/autonomy config. */
  scoutConfig?: ScoutConfig;
  /** Echo only: the fleet of conversationalist instances (one per line). */
  echoFleet?: EchoFleet;
  /** Sketch only: its per-group model / responsiveness / rate-cap policy. */
  sketchConfig?: SketchConfig;
  /** Brief only: its per-user section/source config. */
  briefConfig?: BriefConfig;
  /** Aggregated activity — cross-project for internal, the queue for outbound. */
  activity: ActivityEvent[];
  numbers: AgentNumber[];
}
