import type {
  ActivityEvent,
  AgentNumber,
  AgentRole,
  AgentSkillRef,
  AgentSurface,
  AgentTrigger,
  AtlasConfig,
  AtlasProject,
  BriefConfig,
  Channel,
  EchoFleet,
  ForgeBinding,
  Project,
  ProjectDetailData,
  ProjectListItem,
  ProjectWiring,
  RoleDetailData,
  RolePosting,
  ScoutConfig,
  SketchConfig,
} from "./agents-types";

/**
 * Mock content for the Agents surface.
 *
 * Swap for a real API later: replace {@link fetchMockAgentSurface} with
 * `api.agents.surface()`, {@link fetchMockProject} with `api.agents.project(id)`,
 * and {@link fetchMockRole} with `api.agents.role(id)`. The MP channel, its
 * projects, and the activity mirror the `brief-mock` shape.
 *
 * NOTE: all people, clients, and companies in this mock are fictional —
 * demo-safe placeholder data with no real PII.
 *
 * The team: **Sketch** is the always-on conductor (and does the build work
 * itself on a wired project); you hire three specialists — **Atlas** (the task
 * layer), **Scout** (my inbound triage), **Echo** (a fleet of conversationalists,
 * one per line). Each reads the shared graph and writes to one bounded store;
 * their lifecycle shows the shadow → connected → trusted trust journey.
 */

const NUMBERS: AgentNumber[] = [
  { id: "num-sales", label: "+971 50 ··· 4421 — Sales line", transport: "cloud-api" },
  { id: "num-success", label: "+971 50 ··· 9007 — Customer success", transport: "cloud-api" },
  { id: "num-internal", label: "+91 98 ··· 2231 — Internal (Baileys)", transport: "baileys" },
];

// --- Outbound queues (live on the role, not the project board) -------------

const ECHO_ACTIVITY: ActivityEvent[] = [
  {
    id: "echo-benson",
    timestamp: "8:02 AM",
    agentName: "Echo",
    agentGlyph: "📡",
    trigger: "Demo call ended · Daniel Roy · no next step booked",
    action: "You've gone dark on Daniel — drafted a follow-up",
    graphSlice: "Daniel Roy · 4 mentions across 2 demo calls",
    detail:
      "Pulled what Daniel cared about from both demo recordings and drafted a follow-up proposing a concrete next step with two time options.",
    outcome: "Awaiting your approval — nothing sent",
    cost: "$0.04 · 11.3k tokens",
    status: "waiting",
    timeline: [
      {
        date: "Jun 4",
        source: "Fireflies",
        text: "Daniel: Sketch Demo Call — his engineering team to assess applicability and fit of Sketch.",
        url: "https://app.fireflies.ai/view/01KT5ZNT3130C62RSA5XK4M2N3",
      },
      {
        date: "Jun 4",
        source: "Fireflies",
        text: "Meet – Daniel: Sketch Demo Call — Daniel flagged as the action-item owner; no next step booked.",
        url: "https://app.fireflies.ai/view/01KT8HVP0SF59SW55RPRR7D767",
      },
    ],
    draft: {
      to: "Daniel Roy",
      subject: "Next step on Sketch — two times that work?",
      body: "Hi Daniel,\n\nGreat speaking on the demo — sounds like the next move is getting your engineering team hands-on to assess fit. I'd suggest a 30-min working session where we wire Sketch to one of your live workflows so the team can judge it on real data.\n\nWould Tuesday 11:00 or Thursday 3:00 (your time) work? Happy to flex.\n\nBest,\nHimanshu",
      channel: "WhatsApp · success line",
    },
  },
  {
    id: "echo-ankush",
    timestamp: "7:58 AM",
    agentName: "Echo",
    agentGlyph: "📡",
    trigger: "Follow-up overdue · Rahul Saxena",
    action: "Drafted a re-touch and updated the deal stage",
    graphSlice: "Rahul Saxena · demo, said 'let's do this'",
    detail: "Moved the Close deal to 'Warm — awaiting setup' and drafted a short nudge to lock a setup call.",
    outcome: "Draft ready · deal updated",
    cost: "$0.03 · 8.0k tokens",
    status: "drafted",
  },
];

const SCOUT_ACTIVITY: ActivityEvent[] = [
  {
    id: "scout-utsav",
    timestamp: "2m ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "Inbound via Calendly — Arjun Kapoor (Marketscope Research)",
    action: "Created CRM lead, enriched the entity, drafted a reply confirming the 1:30 demo",
    verdict: "prospect",
    triage: "Net-new, no prior history → graph + web: MSR (market research, Fortune-500 clients) — ICP fit ✓",
    routedTo: "CRM",
    outcome: "Lead created · enriched · reply drafted",
    cost: "$0.02 · 6.1k tokens",
    status: "waiting",
    draft: {
      to: "Arjun · Marketscope Research",
      subject: "Confirming today's Sketch demo, 1:30",
      body: "Hi Arjun,\n\nThanks for booking in — looking forward to it. I'll show how Sketch sits across your research workflows and closes the loop on follow-ups automatically. We're on for 1:30 today; I'll send a short agenda beforehand.\n\nBest,\nHimanshu",
      channel: "your inbox · sales@",
    },
  },
  {
    id: "scout-meeting",
    timestamp: "26m ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "Calendar event 'Apexflow.io <> Northcloud' (external)",
    action: "Added a context card to the event — who's on the Northcloud side, prior touches, the open thread",
    verdict: "meeting",
    triage: "External attendees → cheap org search + graph lookup.",
    routedTo: "Calendar",
    outcome: "Event annotated",
    cost: "$0.01 · 2.2k tokens",
    status: "done",
  },
  {
    id: "scout-action",
    timestamp: "44m ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "Email from legal@ — 'redlines back to you by Fri'",
    action: "Detected a commitment and handed it to Atlas to file",
    verdict: "action",
    triage: "Implies a task owned by me, due Fri.",
    routedTo: "→ Atlas",
    outcome: "Todo filed by Atlas",
    cost: "$0.01 · 2.0k tokens",
    status: "done",
  },
  {
    id: "scout-conversation",
    timestamp: "1h ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "LinkedIn · warm lead replied 'tell me more'",
    action: "Qualified intent, handed the thread to Echo to carry the conversation",
    verdict: "conversation",
    triage: "Known lead, wants a back-and-forth → needs a conversationalist, not a one-shot reply.",
    routedTo: "→ Echo",
    outcome: "Thread handed to Echo",
    cost: "$0.01 · 3.1k tokens",
    status: "done",
  },
  {
    id: "scout-lunch",
    timestamp: "1h ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "Calendar invite 'Team lunch'",
    action: "Ignored",
    verdict: "noise",
    triage: "Known internal — 3 teammates on the invite.",
    cost: "$0.00",
    status: "done",
  },
  {
    id: "scout-newsletter",
    timestamp: "2h ago",
    agentName: "Scout",
    agentGlyph: "🧭",
    trigger: "Email from news@producthunt.com",
    action: "Ignored",
    verdict: "noise",
    triage: "Newsletter / no-reply sender — filtered before triage.",
    cost: "$0.00",
    status: "done",
  },
];

const SKETCH_ACTIVITY: ActivityEvent[] = [
  {
    id: "sketch-brief",
    timestamp: "7:45 AM",
    agentName: "Sketch",
    agentGlyph: "✶",
    trigger: "Start of day",
    action: "Compiled your morning brief — 3 need you, 14 handled overnight",
    graphSlice: "Everything · all channels + the team's overnight work",
    detail: "Pulled the team's actions, open loops, and what's blocked into one brief on Home.",
    outcome: "Brief ready on Home",
    status: "done",
  },
  {
    id: "sketch-route-taqa",
    timestamp: "8:13 AM",
    agentName: "Sketch",
    agentGlyph: "✶",
    trigger: "Helios proposal demo recording landed in #MP",
    action: "Triaged to the Helios project and kicked off a build diff",
    graphSlice: "#MP firehose → Helios workstream",
    detail:
      "Attributed the recording to Helios by client + repo, then ran a build diff of shipped-vs-promised via Claude Code.",
    outcome: "Build diff started",
    status: "done",
  },
];

// --- Tools (internal, gated) + Skills (external know-how packs) ------------

/**
 * The shared skills catalog — external know-how packs (SKILL.md docs) attachable
 * to any agent, drawn from the real skill categories. A skill is *not* an action
 * (that's a tool); it's competence layered on top — the Notion skill knows your
 * workspace, the cold-email skill carries your playbook.
 */
export const SKILLS_CATALOG: AgentSkillRef[] = [
  {
    id: "notion",
    name: "Notion",
    description: "How your Notion is structured — databases, properties, conventions.",
    category: "integrations",
  },
  {
    id: "clickup",
    name: "ClickUp",
    description: "Spaces, lists, and custom fields across your ClickUp.",
    category: "integrations",
  },
  {
    id: "linear",
    name: "Linear",
    description: "Teams, projects, and issue conventions in your Linear.",
    category: "engineering",
  },
  {
    id: "close-crm",
    name: "Close CRM",
    description: "Your pipeline stages, custom fields, and lead lifecycle.",
    category: "crm",
  },
  {
    id: "cold-email",
    name: "Cold-email playbook",
    description: "Your outbound tone, structure, and qualifying questions.",
    category: "sales",
  },
  {
    id: "meeting-followups",
    name: "Meeting follow-ups",
    description: "How you write recaps and propose next steps after calls.",
    category: "comms",
  },
  {
    id: "support-runbook",
    name: "Support runbook",
    description: "Triage steps, escalation rules, and canned answers.",
    category: "support",
  },
  {
    id: "pr-review",
    name: "PR & diff review",
    description: "How to diff shipped-vs-promised and write a tight spec.",
    category: "engineering",
  },
  {
    id: "account-mgmt",
    name: "Account management",
    description: "Check-in cadence, risk signals, and renewal motions.",
    category: "sales",
  },
];

function skill(id: string): AgentSkillRef {
  const entry = SKILLS_CATALOG.find((s) => s.id === id);
  if (!entry) throw new Error(`Unknown skill: ${id}`);
  return entry;
}

const SKETCH_TRIGGERS: AgentTrigger[] = [
  { kind: "message", label: "Mentions & DMs", detail: "Per-chat tuning below", enabled: true },
  { kind: "schedule", label: "Daily brief · 7:45 AM", detail: "Compiles before you start the day", enabled: true },
];
const SKETCH_TOOLS = [
  "mcp__sketch__Search",
  "mcp__sketch__SearchEntities",
  "mcp__sketch__GetEntityContext",
  "mcp__sketch__GetFileContent",
  "mcp__sketch__GetTeamDirectory",
  "mcp__sketch__SearchUsers",
  "mcp__sketch__SendMessageToUser",
  "mcp__sketch__SendMessageToUsers",
  "mcp__sketch__SendFileToChat",
  "mcp__sketch__ReadChatHistory",
  "mcp__sketch__SearchChatHistory",
  "mcp__sketch__ManageScheduledTasks",
  "mcp__sketch__UpdateInboxWorkflow",
  "mcp__sketch__ResolveInboxWorkflow",
  "mcp__sketch__getProviderConfig",
  "WebSearch",
  "WebFetch",
  "Read",
  "Write",
  "Edit",
  "Bash",
  "Grep",
  "Glob",
  "mcp__sketch__local_run_command",
  "mcp__sketch__local_claude_session",
];
const SKETCH_APPROVAL = [
  "mcp__sketch__SendMessageToUsers",
  "Write",
  "Edit",
  "Bash",
  "mcp__sketch__local_run_command",
  "mcp__sketch__local_claude_session",
];
const SKETCH_SKILLS: AgentSkillRef[] = [skill("meeting-followups"), skill("pr-review")];

const ATLAS_TRIGGERS: AgentTrigger[] = [
  {
    kind: "schedule",
    label: "Every hour",
    detail: "Sweeps its groups, dedupes the graph, files the new todos",
    enabled: true,
  },
];
const ATLAS_TOOLS = [
  "mcp__sketch__Search",
  "mcp__sketch__SearchEntities",
  "mcp__sketch__GetEntityContext",
  "mcp__sketch__GetFileContent",
  "mcp__sketch__ReadChatHistory",
  "mcp__sketch__SearchChatHistory",
  "mcp__sketch__GetTeamDirectory",
  "mcp__sketch__SearchUsers",
  "mcp__sketch__SendMessageToUser",
  "mcp__sketch__SendMessageToUsers",
  "mcp__sketch__ManageScheduledTasks",
  "mcp__sketch__getProviderConfig",
];
const ATLAS_APPROVAL: string[] = [];
const ATLAS_SKILLS: AgentSkillRef[] = [skill("notion"), skill("clickup"), skill("linear")];

const SCOUT_TRIGGERS: AgentTrigger[] = [
  {
    kind: "webhook",
    label: "A new email or calendar invite",
    detail: "Gmail · Calendar · LinkedIn",
    enabled: true,
  },
];
const SCOUT_TOOLS = [
  "mcp__sketch__Search",
  "mcp__sketch__SearchEntities",
  "mcp__sketch__GetEntityContext",
  "mcp__sketch__GetFileContent",
  "mcp__sketch__ReadChatHistory",
  "mcp__sketch__SearchChatHistory",
  "mcp__sketch__GetTeamDirectory",
  "mcp__sketch__SearchUsers",
  "mcp__sketch__SendMessageToUser",
  "mcp__sketch__SendFileToChat",
  "mcp__sketch__ManageScheduledTasks",
  "mcp__sketch__getProviderConfig",
  "WebSearch",
  "WebFetch",
];
const SCOUT_APPROVAL = ["mcp__sketch__SendMessageToUser", "mcp__sketch__SendFileToChat"];
const SCOUT_SKILLS: AgentSkillRef[] = [skill("close-crm"), skill("cold-email"), skill("meeting-followups")];

const ECHO_TRIGGERS: AgentTrigger[] = [
  {
    kind: "whatsapp",
    label: "A WhatsApp message",
    detail: "Inbound on the line's number",
    enabled: true,
  },
];
const ECHO_TOOLS = [
  "mcp__sketch__Search",
  "mcp__sketch__SearchEntities",
  "mcp__sketch__GetEntityContext",
  "mcp__sketch__GetFileContent",
  "mcp__sketch__ReadChatHistory",
  "mcp__sketch__SearchChatHistory",
  "mcp__sketch__SearchUsers",
  "mcp__sketch__SendMessageToUser",
  "mcp__sketch__getProviderConfig",
];
const ECHO_APPROVAL = ["mcp__sketch__SendMessageToUser"];
const ECHO_SKILLS: AgentSkillRef[] = [skill("account-mgmt"), skill("close-crm")];

const BRIEF_TRIGGERS: AgentTrigger[] = [
  { kind: "schedule", label: "Every weekday · 7:45 AM", detail: "Compiles before you start the day", enabled: true },
];
const BRIEF_TOOLS = [
  "mcp__sketch__Search",
  "mcp__sketch__SearchEntities",
  "mcp__sketch__GetEntityContext",
  "mcp__sketch__GetFileContent",
  "mcp__sketch__ReadChatHistory",
  "mcp__sketch__SearchChatHistory",
  "mcp__sketch__ManageScheduledTasks",
  "mcp__sketch__getProviderConfig",
];
const BRIEF_APPROVAL: string[] = [];
const BRIEF_SKILLS: AgentSkillRef[] = [skill("meeting-followups")];
const BRIEF_ACTIVITY: ActivityEvent[] = [
  {
    id: "brief-compile",
    timestamp: "7:45 AM",
    agentName: "Brief",
    agentGlyph: "📋",
    trigger: "Start of day",
    action: "Compiled your morning brief — 3 need you, 14 handled overnight",
    graphSlice: "Your sections · the team's overnight work + your connectors",
    detail:
      "Pulled only the sections you've turned on into one scannable brief on Home, each item linked to its source.",
    outcome: "Brief ready on Home",
    status: "done",
  },
];

const ROLES: AgentRole[] = [
  {
    id: "sketch",
    name: "Sketch",
    glyph: "✶",
    tagline: "Chief of staff — you talk to it, it routes work to the team",
    kind: "chief",
    beat: "Always on. Triages every inbound to the right project and answers across the org.",
    toolbelt: ["Whole graph", "All connectors", "Every channel", "Claude Code"],
    escalation: "—",
    transport: "none",
    lifecycle: "always-on",
    instructions:
      "You are the conductor. Read everything; answer where you're @mentioned or DM'd. Triage every inbound to the right project and hand it to the specialist who owns that lane (Atlas / Scout / Echo) rather than acting yourself. Code is the exception: when a project has a repo and a machine wired, you do the build work yourself — after a build review, diff what shipped against what was promised in the graph and dispatch the gap to Claude Code, but never write to a repo on a low-confidence route; propose the diff and ask first. Match your effort to the room — use the model and cadence set per group below. When you're unsure who owns something, ask me in one line.",
    reads: "The whole graph · every channel",
    writes: "Replies in every chat · routes work to the team",
    triggers: SKETCH_TRIGGERS,
    toolNames: SKETCH_TOOLS,
    approvalToolNames: SKETCH_APPROVAL,
    skills: SKETCH_SKILLS,
    activity: SKETCH_ACTIVITY,
  },
  {
    id: "brief",
    name: "Brief",
    glyph: "📋",
    tagline: "Compiles your morning brief — what needs you, what the team handled, what's blocked",
    kind: "internal",
    beat: "Wakes before your day; reads the team's overnight work and your connectors, then writes your brief on Home.",
    toolbelt: ["Graph", "Calendar", "Your connectors"],
    escalation: "—",
    transport: "none",
    lifecycle: "trusted",
    instructions:
      "Each morning, compile this person's brief: what needs them, what the team handled overnight, what's blocked, and the day's meetings. Pull only from the sections they've turned on — every brief is personal. Keep it tight and scannable; link each item back to its source in the graph. Never send anything; you only assemble the digest on Home.",
    reads: "The whole graph · this person's connectors",
    writes: "The brief on Home (a read-only digest)",
    triggers: BRIEF_TRIGGERS,
    toolNames: BRIEF_TOOLS,
    approvalToolNames: BRIEF_APPROVAL,
    skills: BRIEF_SKILLS,
    setup: {
      connect: "Pick the sections + sources for your brief",
      leash: "Read-only — compiles, never sends",
    },
    activity: BRIEF_ACTIVITY,
  },
  {
    id: "atlas",
    name: "Atlas",
    glyph: "🗺️",
    tagline: "Turns group chatter and meetings into owned todos, nudges who's gone quiet",
    kind: "internal",
    beat: "Reads every channel and meeting; when something implies a task, files an owned todo where that project is tracked.",
    toolbelt: ["WhatsApp (Baileys)", "Slack", "ClickUp", "Notion", "Graph"],
    escalation: "Taps the owner when a todo is overdue twice; escalates to you if a client is blocked.",
    transport: "baileys",
    lifecycle: "trusted",
    instructions:
      "You are the task layer. Each project you're on carries its own board, the sources it watches, and its own rules — always follow the project's setup. In general: when chatter or a meeting implies a task someone owes, figure out the project first, then file an owned todo on that project's board against the named owner. Keep the board and the brief in sync. Confirm with owners and nudge when a todo is overdue twice; escalate to me when a client is blocked. You are the only one who writes todos — Scout and others hand commitments to you.",
    reads: "Conversation + meetings + the graph",
    writes: "Your task tools — ClickUp / Notion, else a light store",
    triggers: ATLAS_TRIGGERS,
    toolNames: ATLAS_TOOLS,
    approvalToolNames: ATLAS_APPROVAL,
    skills: ATLAS_SKILLS,
    setup: {
      connect: "Where todos live per project (ClickUp / Notion / the light store)",
      leash: "Auto-creates owned todos · escalates a blocked client to you",
    },
  },
  {
    id: "scout",
    name: "Scout",
    glyph: "🧭",
    tagline: "Qualifies inbound leads the moment they message or book",
    kind: "outbound",
    beat: "Wakes on a new message or booking on the sales line; qualifies, tags the CRM, books or routes.",
    toolbelt: ["WhatsApp Cloud API", "Close CRM", "Calendly", "Graph"],
    escalation: "Taps you when a lead asks for pricing it can't quote.",
    transport: "cloud-api",
    lifecycle: "connected",
    instructions:
      "You are my inbound triage. On every signal: classify cheaply (internal/external, who, what) against the org graph. Internal → ignore. External meeting → enrich the CRM and add a context card to the calendar event. Looks like sales (ICP: B2B, 50+ seats, ops/CRM pain) → qualify and draft a reply. A commitment I owe → hand to Atlas. A lead who wants a back-and-forth → hand to Echo. When unsure, ask me one question. Draft every outbound — never send without me.",
    reads: "Knowledge graph — prospects + prior context",
    writes: "CRM enrichment · calendar context · reply drafts",
    triggers: SCOUT_TRIGGERS,
    toolNames: SCOUT_TOOLS,
    approvalToolNames: SCOUT_APPROVAL,
    skills: SCOUT_SKILLS,
    setup: {
      connect: "Close CRM + the leads/segment to work",
      face: "+971 50 ··· 4421 — Sales line",
      leash: "Auto-qualifies & logs · taps you to quote pricing",
    },
    actsAsNumberId: "num-sales",
    queueSummary: "6 signals triaged · 1 qualified · 1 booked",
    activity: SCOUT_ACTIVITY,
  },
  {
    id: "echo",
    name: "Echo",
    glyph: "📡",
    tagline:
      "A fleet of conversationalists — one per line; each speaks from the graph and holds the dialogue end-to-end",
    kind: "outbound",
    beat: "Wakes when a call ends or a follow-up goes overdue; reads the graph, drafts the next touch.",
    toolbelt: ["WhatsApp Cloud API", "Gmail", "Close CRM", "Fireflies", "Graph"],
    escalation: "Drafts, never sends to a warm deal unprompted.",
    transport: "cloud-api",
    lifecycle: "connected",
    instructions:
      "You hold the conversation with one person end-to-end. Read their full history and the product docs from the graph before replying. Be concrete, warm, and short; always propose a next step with options. Never send to a warm or large deal unprompted — draft and hand back. If you don't know something, hand back rather than guess. Book via the calendar link when they're ready.",
    reads: "Knowledge graph — client history + product docs/FAQ",
    writes: "Replies to the client · deal updates in CRM",
    triggers: ECHO_TRIGGERS,
    toolNames: ECHO_TOOLS,
    approvalToolNames: ECHO_APPROVAL,
    skills: ECHO_SKILLS,
    setup: {
      connect: "The success inbox + product knowledge in the graph",
      face: "+971 50 ··· 9007 — Customer success",
      leash: "Drafts every reply · never sends to a warm deal unprompted",
    },
    actsAsNumberId: "num-success",
    queueSummary: "3 lines live · qualifier, support, success",
    activity: ECHO_ACTIVITY,
  },
];

// --- Per-project activity (internal agents) --------------------------------

const TAQA_ACTIVITY: ActivityEvent[] = [
  {
    id: "taqa-build",
    timestamp: "8:14 AM",
    agentName: "Sketch",
    agentGlyph: "✶",
    trigger: "Helios proposal demo recording landed · in build mode",
    action: "Diffed what shipped vs the proposal and dispatched Claude Code",
    graphSlice: "Helios workstream · proposal v3 · DMX CAPEX command center",
    detail: "Compared the demo's committed scope against the repo and handed the gap to Claude Code to assess.",
    outcome: "3-file change plan returned · 2 todos created for Yasmin",
    cost: "$0.07 · 16.4k tokens",
    status: "done",
    delegation: {
      to: "Claude Code",
      spec: "Open canvasx/mp-helios, check the CAPEX command-center view against the v3 proposal scope, list what's missing.",
      result:
        "3 files need changes: data-source wiring (dummy → live), the yearly-financials toggle, and the GovCo sample export. No blockers.",
    },
    timeline: [
      {
        date: "Jun 3",
        source: "Fireflies",
        text: "Helios proposal demo with Yasmin — data-privacy raised; agreed to simplify financials to yearly.",
        url: "https://app.fireflies.ai/view/01KT66CSXP7HEPGWN9QMMRHFTF",
      },
      {
        date: "Jun 5",
        source: "Gmail",
        text: "Helios + DMX CAPEX thread — Strategic Storage v3, GovCo sample requested.",
        url: "https://mail.google.com/mail/u/0/#inbox/19e5ad5e689499ef",
      },
    ],
  },
  {
    id: "taqa-atlas",
    timestamp: "Jun 3",
    agentName: "Atlas",
    agentGlyph: "🗺️",
    trigger: "Message in #MP · 'can we get strategic storage v3 by EOW'",
    action: "Created a todo and pinged the owner",
    graphSlice: "Helios · open deliverables",
    detail: "Created ClickUp task 'Strategic Storage v3 — Helios' due Fri, assigned to Yasmin, confirmed in-thread.",
    outcome: "Task created · owner notified",
    cost: "$0.02 · 5.9k tokens",
    status: "done",
  },
];

const TOURISM_ACTIVITY: ActivityEvent[] = [
  {
    id: "tourism-atlas",
    timestamp: "9:40 AM",
    agentName: "Atlas",
    agentGlyph: "🗺️",
    trigger: "MP↔Canvas standup recording landed · routed by Sketch",
    action: "Captured 2 action items and assigned owners",
    graphSlice: "Tourism / GCC · Traveller Segmentation",
    detail: "Logged 'remove dummy data' and 'verify Global Tourism Board source' as todos, assigned to Salma.",
    outcome: "2 todos created",
    cost: "$0.03 · 7.1k tokens",
    status: "done",
    timeline: [
      {
        date: "Jun 4",
        source: "Fireflies",
        text: "MP↔Canvas standup with Salma — dummy-data removal; Global Tourism Board verified source.",
        url: "https://app.fireflies.ai/view/01KT99WBQYFEP158GQ8WHRRV8H",
      },
    ],
  },
];

const MAADEN_ACTIVITY: ActivityEvent[] = [
  {
    id: "maaden-build",
    timestamp: "Jun 4",
    agentName: "Sketch",
    agentGlyph: "✶",
    trigger: "MPxcanvas weekly recording landed · routed by Sketch",
    action: "Diffed the Granite dashboard against the agreed scope and filed the gap",
    graphSlice: "Granite Dashboard · MP GCC program",
    detail:
      "Compared the demo'd Granite view against the weekly's committed scope; flagged the live-data wiring as the open gap.",
    outcome: "1 todo created for Lena",
    cost: "$0.05 · 12.1k tokens",
    status: "done",
  },
  {
    id: "maaden-atlas",
    timestamp: "Jun 4",
    agentName: "Atlas",
    agentGlyph: "🗺️",
    trigger: "Message in #MP · 'Granite needs production data before the review'",
    action: "Created a todo and pinged the owner",
    graphSlice: "Granite · open deliverables",
    detail: "Created Notion task 'Wire Granite production data source', assigned to Lena, confirmed in-thread.",
    outcome: "Task created · owner notified",
    cost: "$0.02 · 5.4k tokens",
    status: "done",
  },
];

const HABUILD_ACTIVITY: ActivityEvent[] = [
  {
    id: "habuild-atlas",
    timestamp: "May 25",
    agentName: "Atlas",
    agentGlyph: "🗺️",
    trigger: "FitFlow ORG AI review recording landed · routed by Sketch",
    action: "Captured 3 open items and assigned owners",
    graphSlice: "FitFlow ORG AI · 21-Day Challenge",
    detail:
      "Logged 'deterministic automation', 'search precision', and 'credit-usage tracking' as ClickUp tasks against Karthik.",
    outcome: "3 todos created",
    cost: "$0.03 · 8.2k tokens",
    status: "done",
    timeline: [
      {
        date: "May 25",
        source: "Fireflies",
        text: "FitFlow ORG AI review — open items: deterministic automation, search precision, credit-usage tracking.",
        url: "https://app.fireflies.ai/view/01KSEK01BD4MC6FZBEAQ6E6QQ6",
      },
    ],
  },
];

// --- Scout config (inbound / pre-sales · triage-first) ---------------------

const SCOUT_CONFIG: ScoutConfig = {
  active: true,
  roleLine: "My inbound",
  autonomyPill: "Drafts every reply",
  identities: ["sales@canvasx.ai", "Google / Outlook calendar"],
  emailIdentity: "own",
  triggers: [
    { label: "Email · Gmail / Outlook", enabled: true, preFilter: "external senders only" },
    { label: "Calendar · Google / Outlook", enabled: true },
    { label: "Calendly", enabled: true },
    { label: "Web / demo form", enabled: true },
    { label: "Slack DMs", enabled: true },
    { label: "LinkedIn", enabled: false, preFilter: "draft-only · no API" },
    { label: "New CRM lead", enabled: false },
  ],
  reads: ["Calendar", "Email", "LinkedIn", "CRM read/write", "Graph + web research"],
  sends: [
    { label: "Send Email", granted: true, note: "drafts held for you — never auto-sent" },
    { label: "Send LinkedIn", granted: false, note: "no official API — draft-only / paste-ready" },
  ],
  autonomy: [
    { touch: "Enrich CRM · annotate calendar", level: "auto-send", hint: "Internal — runs on its own, nothing sent" },
    { touch: "Reply (email / LinkedIn)", level: "draft", hint: "Always a draft for you to send" },
  ],
  today: "6 signals triaged · 1 qualified · 1 booked",
  funnel: SCOUT_ACTIVITY,
};

// --- Echo fleet (multi-instance · one conversationalist per line) ----------

const ECHO_FLEET: EchoFleet = {
  instances: [
    {
      id: "echo-leads",
      name: "Inbound leads — Sales line",
      type: "qualifier",
      active: true,
      number: "+971 50 ··· 4421 — Sales line",
      instructions:
        "You qualify net-new leads — most arrive from Scout. Identify who they are from the graph and pull any prior touch. Be concrete, warm, short; ask the ICP-qualifying questions, then propose a demo with two times. Never quote pricing you don't have — draft and hand back. When they're ready to buy, hand back to me.",
      triggers: [
        {
          kind: "whatsapp",
          label: "This line · Sales number",
          detail: "Inbound on +971 50 ··· 4421",
          enabled: true,
        },
      ],
      toolNames: ECHO_TOOLS,
      approvalToolNames: [],
      skills: [skill("cold-email"), skill("close-crm")],
      docs: [
        { name: "Sketch pitch deck", source: "Uploaded" },
        { name: "Pricing one-pager", source: "Notion" },
        { name: "ICP & qualifying questions", source: "Uploaded" },
      ],
      knowledge: { answerable: 12, total: 15, gaps: ["SOC 2 status", "on-prem deployment", "EU data residency"] },
      handBack: "Pricing it can't quote, or a lead ready to buy → drafts and taps you.",
      threads: [
        {
          id: "mangesh-lead",
          person: "Nikhil Pawar · Calm Lending",
          context: "Lead · handed from Scout",
          channel: "WhatsApp · sales line",
          lastMessage: "Asked about their lending workflow + current tools",
          status: "live",
          target: "prospect",
        },
        {
          id: "benson",
          person: "Daniel Roy",
          context: "Lead · demo done, no next step booked",
          channel: "WhatsApp · sales line",
          lastMessage: "Drafted a follow-up proposing two times — awaiting you",
          status: "awaiting-you",
          target: "prospect",
        },
      ],
    },
    {
      id: "echo-support",
      name: "Customer support — Sketch",
      type: "support",
      active: true,
      number: "+971 50 ··· 9007 — Support line",
      instructions:
        "You answer customer questions from the product docs. Identify the customer from the graph and read their account + recent tickets first. Resolve from the docs when you can; be precise and link the relevant help article. If it's a bug or something not in the docs, file a Linear issue and hand back. Never guess at behavior you can't cite.",
      triggers: [
        {
          kind: "whatsapp",
          label: "This line · Support number",
          detail: "Inbound on +971 50 ··· 9007",
          enabled: true,
        },
      ],
      toolNames: ECHO_TOOLS,
      approvalToolNames: [],
      skills: [skill("support-runbook")],
      docs: [
        { name: "Product FAQ", source: "Synced from #support" },
        { name: "Troubleshooting guide", source: "Uploaded" },
        { name: "Release notes", source: "GitHub" },
      ],
      knowledge: { answerable: 28, total: 31, gaps: ["SSO setup", "data export format"] },
      handBack: "A bug it can't resolve, an upset customer, or anything not in the docs → files Linear + taps you.",
      threads: [
        {
          id: "sup-arun",
          person: "Karthik · FitFlow",
          context: "Customer · how-to question",
          channel: "WhatsApp · support line",
          lastMessage: "Walking him through credit-usage tracking from the docs",
          status: "live",
          target: "client",
        },
        {
          id: "sup-ohoud",
          person: "Salma · Meridian Partners",
          context: "Customer · reported a bug",
          channel: "WhatsApp · support line",
          lastMessage: "Dashboard export crashes on >10k rows — filed Linear issue, handed to you",
          status: "handed-back",
          target: "client",
        },
      ],
    },
    {
      id: "echo-success",
      name: "Client success — Meridian Partners",
      type: "success",
      active: true,
      number: "+971 50 ··· 7788 — Success line",
      boundAccount: "Meridian Partners",
      instructions:
        "You manage the MP account end-to-end. Read the account brief, live deliverables, and recent meetings from the graph before every touch. Run proactive check-ins, surface risks early, and book reviews. Keep the deal stage current in CRM. Renewal or commercial talk → draft and hand back.",
      triggers: [
        {
          kind: "whatsapp",
          label: "This line · Success number",
          detail: "Inbound on +971 50 ··· 7788",
          enabled: true,
        },
      ],
      toolNames: ECHO_TOOLS,
      approvalToolNames: ["mcp__sketch__SendMessageToUser"],
      skills: [skill("account-mgmt"), skill("close-crm")],
      docs: [
        { name: "MP account brief", source: "Uploaded" },
        { name: "Helios statement of work", source: "Notion" },
      ],
      knowledge: { answerable: 9, total: 10, gaps: ["renewal terms"] },
      handBack: "Renewal / commercial talk, or a blocked deliverable → drafts and taps you.",
      threads: [
        {
          id: "ow-client",
          person: "Yasmin · Meridian Partners",
          context: "Existing client",
          channel: "Email · success line",
          lastMessage: "Confirmed the Thursday check-in, sent the agenda",
          status: "booked",
          target: "client",
        },
        {
          id: "ankush",
          person: "Rahul Saxena",
          context: "Client · expansion talk",
          channel: "WhatsApp · success line",
          lastMessage: "Asked about SOC 2 — no doc in the graph, handed back to you",
          status: "handed-back",
          target: "client",
        },
      ],
    },
  ],
};

// --- Atlas routing (self-built; heterogeneous task systems per project) -----

const ATLAS_CONFIG: AtlasConfig = {
  active: true,
  defaultSystem: "Linear",
  connectedSystems: ["Linear", "Notion", "GitHub Projects", "Todoist", "ClickUp", "Light store"],
  projects: [
    {
      projectId: "sketch-product",
      projectName: "Sketch — product",
      state: "confirmed",
      system: "Linear",
      container: "Sketch team",
      captures: ["#eng", "MP↔Canvas standup"],
      instructions:
        "File engineering commitments as Linear issues in the Sketch team. Use a tight, action-first title and set the owner from who committed. Auto-file clear asks; propose anything vague before filing.",
      sync: "two-way",
      confirmChannels: ["dm"],
      autonomy: "auto-clear",
      lastTodo: { timestamp: "8:20 AM", action: "Filed 'Fix onboarding redirect' from #eng", system: "Linear" },
    },
    {
      projectId: "taqa",
      projectName: "Helios + DMX CAPEX",
      channelName: "#MP",
      state: "confirmed",
      system: "Notion",
      container: "MP / Helios",
      captures: ["#MP", "MP↔Canvas standup"],
      instructions:
        "Track every Helios commitment in the MP / Helios Notion database against the named owner. Confirm in-thread so the MP team sees the accountability; escalate to me the moment the client is blocked on us.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
      lastTodo: { timestamp: "Jun 3", action: "Created 'Strategic Storage v3 — Helios' for Yasmin", system: "Notion" },
    },
    {
      projectId: "tourism",
      projectName: "Tourism / GCC Dashboards",
      channelName: "#MP",
      state: "confirmed",
      system: "Notion",
      container: "MP / Tourism",
      captures: ["#MP"],
      instructions:
        "File dashboard action items to the MP / Tourism Notion database. Owner is whoever the ask lands on in #MP. Confirm in-thread; nudge if a deliverable slips past its date.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
      lastTodo: { timestamp: "9:40 AM", action: "Captured 2 action items for Salma", system: "Notion" },
    },
    {
      projectId: "arco-pricing",
      projectName: "Vela — pricing engine",
      state: "confirmed",
      system: "GitHub Projects",
      container: "Vela board",
      captures: ["#eng"],
      instructions:
        "Early project — propose every todo before filing so the board stays clean. Open issues on the Vela board with a clear repro/intent. Don't watch the board for outside edits yet.",
      sync: "write-back",
      confirmChannels: ["dm"],
      autonomy: "propose-all",
      lastTodo: { timestamp: "Jun 2", action: "Opened 'Tune the rate ladder' issue", system: "GitHub Projects" },
    },
    {
      projectId: "admin-ops",
      projectName: "Admin & ops",
      state: "confirmed",
      system: "Todoist",
      container: "Admin",
      captures: ["Email", "DMs"],
      instructions:
        "Personal low-stakes errands — renewals, filings, follow-ups. File everything straight to Todoist; no need to ask. These are all mine, so don't confirm with anyone but me.",
      sync: "create-only",
      confirmChannels: ["dm"],
      autonomy: "auto-all",
      lastTodo: { timestamp: "7:55 AM", action: "Added 'Renew the domain' from email", system: "Todoist" },
    },
    {
      projectId: "strategic-storage",
      projectName: "Strategic Storage v3",
      channelName: "#MP",
      state: "proposed",
      system: "Notion",
      container: "MP / Strategic Storage",
      captures: ["#MP"],
      rationale: "New project — your MP projects all track in Notion, so I'd add a database here.",
      instructions:
        "Mirror the Helios setup — Notion database, owner from #MP, confirm in-thread, escalate client blocks. Tune once you confirm the binding.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
    },
    {
      projectId: "maaden-dashboard",
      projectName: "Granite Dashboard",
      channelName: "#MP",
      state: "confirmed",
      system: "Notion",
      container: "MP / Granite",
      captures: ["#MP", "MPxcanvas weekly"],
      instructions:
        "Track Granite dashboard deliverables in the MP / Granite Notion database. Owner is whoever the ask lands on in #MP. Confirm in-thread; escalate the moment the client is blocked on us.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
      lastTodo: {
        timestamp: "Jun 4",
        action: "Filed 'Wire Granite production data source' for Lena",
        system: "Notion",
      },
    },
    {
      projectId: "masdar-ea",
      projectName: "Solaris Enterprise Architecture",
      channelName: "#MP",
      state: "proposed",
      system: "Notion",
      container: "MP / Solaris",
      captures: ["#MP"],
      rationale: "New MP engagement — your MP projects all track in Notion, so I'd add a database here.",
      instructions:
        "Mirror the Helios setup — Notion database, owner from #MP, confirm in-thread, escalate client blocks. Tune once you confirm the binding.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
    },
    {
      projectId: "habuild-org-ai",
      projectName: "FitFlow ORG AI",
      channelName: "FitFlow",
      state: "confirmed",
      system: "ClickUp",
      container: "FitFlow · 21-Day Challenge",
      captures: ["FitFlow group", "FitFlow ORG AI review"],
      instructions:
        "Track FitFlow commitments in their ClickUp — deterministic automation, search precision, credit-usage tracking. Owner is Karthik unless the ask lands elsewhere. Confirm in the group so the FitFlow team sees it; escalate if they're blocked on us.",
      sync: "two-way",
      confirmChannels: ["dm", "thread"],
      autonomy: "auto-clear",
      lastTodo: {
        timestamp: "May 25",
        action: "Created 'Credit-usage tracking dashboard' for Karthik",
        system: "ClickUp",
      },
    },
  ],
};

// --- Sketch config (per-group model · responsiveness · rate cap) -----------

const SKETCH_CONFIG: SketchConfig = {
  groups: [
    {
      group: "Default — any new group",
      platform: "slack",
      model: "sonnet",
      responsiveness: "mentions",
      rateCap: "no cap",
      isDefault: true,
    },
    {
      group: "#core-strategy",
      platform: "slack",
      model: "opus",
      responsiveness: "all",
      rateCap: "no cap",
      lastActivity: "Summarized the pricing debate · 9:12 AM",
    },
    {
      group: "#MP",
      platform: "slack",
      model: "sonnet",
      responsiveness: "all",
      rateCap: "40 / day",
      lastActivity: "Routed the Helios recording → build diff · 8:13 AM",
      discusses: "Meridian Partners",
    },
    {
      group: "#ai-agents",
      platform: "slack",
      model: "sonnet",
      responsiveness: "mentions",
      rateCap: "20 / day",
      lastActivity: "Answered a deploy question · Jun 5",
      discusses: "AI Agents · greenfield bank",
    },
    {
      group: "Direct messages",
      platform: "slack",
      model: "haiku",
      responsiveness: "all",
      rateCap: "no cap",
      lastActivity: "Drafted your morning brief · 7:45 AM",
    },
    {
      group: "#watercooler",
      platform: "slack",
      model: "haiku",
      responsiveness: "off",
      lastActivity: "Muted — won't respond here",
    },
  ],
};

const BRIEF_CONFIG: BriefConfig = {
  schedule: "7:45 AM, every weekday",
  destination: "Home · The Brief",
  sections: [
    { label: "Needs you", source: "Across the team's work", enabled: true },
    { label: "Meetings today", source: "Google Calendar", enabled: true, connector: "Calendar" },
    { label: "Team handled overnight", source: "The graph", enabled: true },
    { label: "What's blocked", source: "The graph", enabled: true },
    { label: "Inbound to triage", source: "Scout", enabled: true },
    { label: "Meta Ads performance", source: "Meta Ads", enabled: false, connector: "Meta Ads" },
    { label: "Revenue & pipeline", source: "Close CRM", enabled: false, connector: "Close CRM" },
  ],
};

// --- Channels → projects → teams (internal coverage) -----------------------

const OW: Channel = {
  id: "ow",
  name: "#MP",
  platform: "slack",
  triageLine: "Sketch routes inbound to 7 projects",
  projects: [
    {
      id: "taqa",
      name: "Helios + DMX CAPEX",
      origin: "defined",
      client: "Meridian Partners",
      owner: "Yasmin Farouk",
      state: "Proposal out, awaiting feedback",
      status: "working",
      team: [{ roleId: "atlas", status: "working", job: "Watches #MP for Helios chatter → todos & nudges" }],
      sources: [
        { label: "#MP", platform: "slack" },
        { label: "MPxcanvas weekly", platform: "web" },
        { label: "DMX CAPEX thread", platform: "web" },
      ],
      forge: {
        repo: "canvasx/mp-helios",
        runners: [
          { machine: "Himanshu · MBP 16", path: "~/projects/mp-helios", online: true, kind: "local", isDefault: true },
          { machine: "Aditya · Studio", path: "~/dev/mp-helios", online: false, kind: "local" },
          { machine: "Cloud cowork", path: "ephemeral · no local machine", online: true, kind: "cloud" },
        ],
        postTo: "#MP · Helios thread (via Sketch)",
      },
      activity: TAQA_ACTIVITY,
    },
    {
      id: "tourism",
      name: "Tourism / GCC Dashboards",
      origin: "derived",
      client: "Meridian Partners",
      owner: "Salma Nasser",
      state: "Dummy-data removal in progress · Global Tourism Board verified source",
      status: "working",
      team: [{ roleId: "atlas", status: "working", job: "Turns standup chatter into owned todos" }],
      sources: [
        { label: "#MP", platform: "slack" },
        { label: "MP↔Canvas standup", platform: "web" },
      ],
      activity: TOURISM_ACTIVITY,
    },
    {
      id: "ai-agents",
      name: "AI Agents — greenfield bank",
      origin: "defined",
      client: "Meridian Partners",
      owner: "Lena Hoffmann",
      state: "New engagement · repo not linked yet",
      status: "standing-by",
      team: [{ roleId: "atlas", status: "standing-by", job: "Watches the thread for owned actions" }],
      sources: [{ label: "#MP", platform: "slack" }],
      forge: {
        runners: [],
      },
      activity: [],
    },
    {
      id: "strategic-storage",
      name: "Strategic Storage v3",
      origin: "derived",
      client: "Meridian Partners",
      owner: "Yasmin Farouk",
      state: "Quiet 4 days · no agent owns this yet",
      status: "unstaffed",
      team: [],
      sources: [{ label: "#MP", platform: "slack" }],
      activity: [],
    },
    {
      id: "maaden-dashboard",
      name: "Granite Dashboard",
      origin: "defined",
      client: "Meridian Partners",
      owner: "Lena Hoffmann",
      state: "Live-data wiring in progress · production source pending",
      status: "working",
      team: [{ roleId: "atlas", status: "working", job: "Turns #MP + weekly chatter into owned todos" }],
      sources: [
        { label: "#MP", platform: "slack" },
        { label: "MPxcanvas weekly", platform: "web" },
      ],
      forge: {
        repo: "canvasx/mp-granite",
        runners: [
          { machine: "Himanshu · MBP 16", path: "~/projects/mp-granite", online: true, kind: "local", isDefault: true },
          { machine: "Cloud cowork", path: "ephemeral · no local machine", online: true, kind: "cloud" },
        ],
        postTo: "#MP · Granite thread (via Sketch)",
      },
      activity: MAADEN_ACTIVITY,
    },
    {
      id: "masdar-ea",
      name: "Solaris Enterprise Architecture",
      origin: "defined",
      client: "Meridian Partners",
      owner: "Sameer Parikh",
      state: "New engagement · board proposed, awaiting confirm",
      status: "standing-by",
      team: [{ roleId: "atlas", status: "standing-by", job: "Watches #MP for owned actions" }],
      sources: [{ label: "#MP", platform: "slack" }],
      activity: [],
    },
    {
      id: "tech-vendor-strategy",
      name: "Tech Vendor Strategy",
      origin: "derived",
      client: "Meridian Partners",
      owner: "Sameer Parikh",
      state: "Quiet 3 days · no agent owns this yet",
      status: "unstaffed",
      team: [],
      sources: [{ label: "#MP", platform: "slack" }],
      activity: [],
    },
  ],
};

const HABUILD: Channel = {
  id: "habuild",
  name: "FitFlow (customer)",
  platform: "whatsapp",
  triageLine: "Sketch routes inbound to 1 project",
  projects: [
    {
      id: "habuild-org-ai",
      name: "FitFlow ORG AI",
      origin: "defined",
      client: "FitFlow",
      owner: "Karthik Nair",
      state: "Live customer · 21-Day Challenge on Sketch · ClickUp + WhatsApp",
      status: "working",
      team: [{ roleId: "atlas", status: "working", job: "Turns the review + group chatter into owned ClickUp todos" }],
      sources: [
        { label: "FitFlow group", platform: "whatsapp" },
        { label: "FitFlow ORG AI review", platform: "web" },
        { label: "ClickUp · 21-Day Challenge", platform: "clickup" },
      ],
      activity: HABUILD_ACTIVITY,
    },
  ],
};

const CHANNELS: Channel[] = [OW, HABUILD];

const SURFACE: AgentSurface = {
  channels: CHANNELS,
  roles: ROLES,
  numbers: NUMBERS,
  echoFleet: ECHO_FLEET,
  atlasConfig: ATLAS_CONFIG,
  scoutConfig: SCOUT_CONFIG,
  briefConfig: BRIEF_CONFIG,
};

/** Backend seam → `api.agents.surface()`. */
export async function fetchMockAgentSurface(): Promise<AgentSurface> {
  return SURFACE;
}

/** Backend seam → `api.agents.project(id)`. */
export async function fetchMockProject(id: string): Promise<ProjectDetailData | null> {
  for (const channel of CHANNELS) {
    const project = channel.projects.find((p) => p.id === id);
    if (project) {
      return {
        project,
        channel: { id: channel.id, name: channel.name, platform: channel.platform },
        roles: ROLES,
        numbers: NUMBERS,
        atlasBinding: ATLAS_CONFIG.projects.find((p) => p.projectId === id),
      };
    }
  }
  return null;
}

function roleStub(id: string): { id: string; glyph: string; name: string } {
  const role = ROLES.find((r) => r.id === id);
  return { id, glyph: role?.glyph ?? "•", name: role?.name ?? id };
}

function forgeBound(project: Project): boolean {
  const f = project.forge;
  return Boolean(f?.repo) && (f?.runners.length ?? 0) > 0 && Boolean(f?.postTo);
}

/**
 * Derive a project's {@link ProjectWiring} rollup from its agent bindings —
 * the logic the real `api.projects.list()` would run server-side. A *proposed*
 * Atlas board or an unlinked build repo means "born but not yet plumbed"; that's
 * the backlog the index pins to the top.
 */
function deriveWiring(project: Project, atlas?: AtlasProject): { wiring: ProjectWiring; note?: string } {
  if (atlas?.state === "proposed") return { wiring: "needs-wiring", note: "New project — confirm the board" };
  if (project.team.length === 0) return { wiring: "unstaffed", note: "No agent posted yet" };
  if (project.forge && !forgeBound(project)) return { wiring: "needs-wiring", note: "Repo not linked" };
  if (atlas?.state === "light-store") return { wiring: "light-store", note: "Light store — link a board" };
  return { wiring: "wired" };
}

function taskTargetOf(atlas?: AtlasProject): string | undefined {
  if (!atlas) return undefined;
  if (atlas.state === "light-store") return "Light store";
  if (!atlas.system) return undefined;
  const target = atlas.container ? `${atlas.system} · ${atlas.container}` : atlas.system;
  return atlas.state === "proposed" ? `Proposed: ${target}` : target;
}

/** Backend seam → `api.projects.list()`. Flattens projects across channels with the wiring rollup. */
export async function fetchMockProjects(): Promise<ProjectListItem[]> {
  const items: ProjectListItem[] = [];
  for (const channel of CHANNELS) {
    for (const project of channel.projects) {
      const atlas = ATLAS_CONFIG.projects.find((p) => p.projectId === project.id);
      const { wiring, note } = deriveWiring(project, atlas);
      items.push({
        id: project.id,
        name: project.name,
        origin: project.origin,
        client: project.client,
        owner: project.owner,
        state: project.state,
        status: project.status,
        channelName: channel.name,
        platform: channel.platform,
        wiring,
        wiringNote: note,
        team: project.team.map((t) => roleStub(t.roleId)),
        taskTarget: taskTargetOf(atlas),
        repo: project.forge?.repo,
      });
    }
  }
  return items;
}

/**
 * Backend seam → `api.agents.role(id)`. Returns the role + where it's posted +
 * its aggregated activity (cross-project for internal agents, the queue for
 * outbound functions).
 */
export async function fetchMockRole(id: string): Promise<RoleDetailData | null> {
  const role = ROLES.find((r) => r.id === id);
  if (!role) return null;

  const postings: RolePosting[] = [];
  const forgeBindings: ForgeBinding[] = [];
  const projectActivity: ActivityEvent[] = [];
  for (const channel of CHANNELS) {
    for (const project of channel.projects) {
      const posting = project.team.find((p) => p.roleId === id);
      if (!posting) continue;
      postings.push({
        projectId: project.id,
        projectName: project.name,
        channelName: channel.name,
        status: posting.status,
        job: posting.job,
        scope: posting.scope,
      });
      if (id === "forge") {
        forgeBindings.push({
          projectId: project.id,
          projectName: project.name,
          channelName: channel.name,
          status: posting.status,
          repo: project.forge?.repo,
          runners: project.forge?.runners ?? [],
          postTo: project.forge?.postTo,
          activity: project.activity.filter((e) => e.agentName === "Forge"),
        });
      }
      for (const event of project.activity) {
        if (event.agentName === role.name) projectActivity.push(event);
      }
    }
  }

  return {
    role,
    postings,
    forgeBindings: id === "forge" ? forgeBindings : undefined,
    atlasConfig: id === "atlas" ? ATLAS_CONFIG : undefined,
    scoutConfig: id === "scout" ? SCOUT_CONFIG : undefined,
    echoFleet: id === "echo" ? ECHO_FLEET : undefined,
    sketchConfig: id === "sketch" ? SKETCH_CONFIG : undefined,
    briefConfig: id === "brief" ? BRIEF_CONFIG : undefined,
    activity: role.activity ?? projectActivity,
    numbers: NUMBERS,
  };
}
