import type { DailyBrief } from "./brief-types";

/**
 * Mock content for "The Brief" homepage.
 *
 * All page content lives here so it is swappable for a real API later:
 * replace {@link fetchMockBrief} with `api.brief.today()` returning a
 * {@link DailyBrief}. `sourceUrl` / `todo.url` are real links from the Sketch
 * knowledge index and Linear; each `action.prompt` is the context-rich message
 * handed to the live Sketch chat when its button is clicked.
 *
 * NOTE: all people, clients, and companies in this mock are fictional —
 * demo-safe placeholder data with no real PII.
 */
export const MOCK_BRIEF: DailyBrief = {
  masthead: {
    title: "The Brief",
    date: "Friday, June 5",
    subtitle: "Five meetings, three of them Meridian Partners. A good day to look sharp.",
  },

  meetings: {
    source: "calendar",
    state: "present",
    nudge: "Connect a calendar to see your day.",
    note: "5 meetings",
    items: [
      {
        id: "mtg-ow-agents",
        time: "9:30 AM",
        title: "AI Agents for a Major Project — Canvasx & MP",
        via: "Teams · organised by MP",
        isNext: true,
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e4c01bbcd1738a",
        attendees: [
          {
            name: "Lena Hoffmann",
            role: "Partner @ Meridian Partners",
            note: "Leads AI & digital transformation across MENA. Organiser and key decision-maker on today's call.",
            emphasis: true,
            entityId: "eadf1170-760f-41db-bb29-2eea931fd908",
          },
          {
            name: "Marco Bauer",
            role: "Principal @ MP Digital + Financial Services, Singapore",
            note: "Authored MP's 8-point plan for AI in financial services.",
            entityId: "4051d217-978c-494e-9206-47203db2ef6e",
          },
          {
            name: "Deniz Arslan",
            role: "On the MP invite",
            note: "LinkedIn shows MD/Partner at Crestline — confirm if he engages.",
            entityId: "ebbed988-79cd-41c9-a3f9-8dc4d027e6cf",
          },
        ],
        context:
          "MP is a confirmed Labs client. New greenfield banking project with 15+ workstreams, looking to integrate AI agents from Day 1.",
        actions: [
          {
            type: "meeting",
            label: "Prep with Sketch",
            linkedEntity: { id: "mtg-ow-agents", name: "AI Agents — MP" },
            prompt:
              "Prep me for my 9:30 call 'AI Agents for a Major Project | Canvasx & MP' with Lena Hoffmann (Partner, MP), Marco Bauer (Principal, MP Digital + FS) and Deniz Arslan. Pull the latest context on the MP AI Agents engagement from the thread (https://mail.google.com/mail/u/0/#inbox/19e4c01bbcd1738a) and our recent MP standups. Summarise what they want (greenfield banking project, 15+ workstreams, AI agents from Day 1), then give me 3 sharp talking points and 2 questions to ask. Keep it to one screen.",
          },
        ],
      },
      {
        id: "mtg-esmat",
        time: "12:00 PM",
        title: "Omar <> Himanshu",
        via: "2 MP attendees",
        attendees: [
          {
            name: "Omar Haddad",
            role: "Consultant @ Meridian Partners, Oakville",
            note: "Appears in MP GCC health content; likely scoping you into a deal.",
          },
          {
            name: "Rohan Mehta",
            role: "Associate Partner @ MP IMEA, Dubai",
            note: "UAE HLS lead, MENA life-sciences, 15+ yrs. Senior stakeholder.",
            emphasis: true,
          },
        ],
        actions: [
          {
            type: "meeting",
            label: "Prep with Sketch",
            linkedEntity: { id: "mtg-esmat", name: "Omar <> Himanshu" },
            prompt:
              "Prep me for my 12:00 call with Omar Haddad (Consultant, Meridian Partners) and Rohan Mehta (Associate Partner, MP IMEA — UAE HLS / MENA life-sciences lead). Search our history with both, infer what this meeting is likely about (they may be scoping me into a deal), and give me talking points plus what I should ask to qualify it.",
          },
        ],
      },
      {
        id: "mtg-utsav",
        time: "1:30 PM",
        title: "Arjun Kapoor — Sketch Demo",
        via: "inbound via Calendly",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e3ef86974f8bd1",
        attendees: [
          {
            name: "Arjun Kapoor",
            role: "Founder / CEO @ Marketscope Research, Gurugram",
            note: "Multi-million-dollar research firm, Fortune-500 clients. Pure inbound, no prior history.",
            emphasis: true,
          },
        ],
        actions: [
          {
            type: "meeting",
            label: "Prep with Sketch",
            linkedEntity: { id: "mtg-utsav", name: "Arjun demo" },
            prompt:
              "Prep me for a 1:30 Sketch demo with Arjun Kapoor, Founder/CEO of Marketscope Research (Gurugram) — an inbound lead via Calendly, no prior history. Research the company and Arjun, figure out which Sketch use-cases would land best for a market-research firm, and give me a 3-point demo plan plus 2 discovery questions.",
          },
        ],
      },
      {
        id: "mtg-habuild",
        time: "3:00 PM",
        title: "FitFlow ORG AI (Sketch)",
        via: "organised by Karthik · live customer",
        sourceUrl: "https://app.fireflies.ai/view/01KSEK01BD4MC6FZBEAQ6E6QQ6",
        attendees: [
          {
            name: "Karthik Nair",
            role: "FitFlow implementation lead",
            note: "Running the 21-Day Challenge on Sketch — ClickUp + WhatsApp, voice notes, credit tracking, calendar setup.",
            emphasis: true,
            entityId: "c6228699-47e8-4703-a18e-ba171254204a",
          },
        ],
        context:
          "Live customer review. Last met May 25 — open items: deterministic automation, search precision, credit-usage tracking. Aditya also invited.",
        actions: [
          {
            type: "meeting",
            label: "Prep with Sketch",
            linkedEntity: { id: "habuild", name: "FitFlow" },
            prompt:
              "Prep me for the 3:00 FitFlow ORG AI review with Karthik Nair. Read our last meeting on May 25 (https://app.fireflies.ai/view/01KSEK01BD4MC6FZBEAQ6E6QQ6), summarise where we left off and the open items (deterministic automation, search precision, credit-usage tracking), and give me an agenda plus the status of each open item.",
          },
        ],
      },
      {
        id: "mtg-apperture",
        time: "4:30 PM",
        title: "Apexflow.io <> Northcloud",
        via: "Northcloud Zoom",
        attendees: [
          {
            name: "Priya Raman",
            role: "BD Associate @ Northcloud, Bengaluru",
            note: "Organiser.",
          },
          {
            name: "Divya Suresh",
            role: "Northcloud — role unclear",
          },
        ],
        context:
          "Apexflow × Northcloud, you're looped in (Sameer not on the invite — you may be the Canvas/Sketch rep). Possibly Marketplace / Foundry.",
        actions: [
          {
            type: "meeting",
            label: "Prep with Sketch",
            linkedEntity: { id: "mtg-apperture", name: "Apexflow × Northcloud" },
            prompt:
              "Prep me for a 4:30 Apexflow.io <> Northcloud call (organiser Priya Raman, BD Associate at Northcloud). Sameer isn't on the invite, so I may be repping Canvas/Sketch. Figure out the likely agenda (possibly Northcloud Marketplace / Foundry), and give me talking points for how Sketch/Canvas fits.",
          },
        ],
      },
    ],
  },

  todos: {
    source: "tasks",
    state: "present",
    nudge: "Connect a task tool (Linear, ClickUp, Jira, …) to see your to-dos.",
    note: "Linear · assigned to you",
    items: [
      {
        key: "SKE-180",
        title: "LinkedIn Connector",
        status: "In Progress",
        url: "https://linear.app/sketch-ai/issue/SKE-180/linkedin-connector",
        action: {
          type: "linear",
          label: "Ask Claude to continue",
          linkedEntity: { id: "SKE-180", name: "LinkedIn Connector" },
          prompt:
            "Continue working on Linear ticket SKE-180 — LinkedIn Connector (In Progress, https://linear.app/sketch-ai/issue/SKE-180/linkedin-connector). Check current progress on branch himanshu/ske-180-linkedin-connector, summarise what's done and what's left, and keep building.",
        },
      },
      {
        key: "SKE-162",
        title: "Gmail Connector",
        status: "In Review",
        url: "https://linear.app/sketch-ai/issue/SKE-162/gmail-connector",
        action: {
          type: "linear",
          label: "Review PR",
          linkedEntity: { id: "SKE-162", name: "Gmail Connector" },
          prompt:
            "Review the open PR for SKE-162 — Gmail Connector (In Review, https://linear.app/sketch-ai/issue/SKE-162/gmail-connector, branch himanshu/ske-162-gmail-connector). Summarise the diff, flag correctness or security issues, and tell me whether it's ready to merge.",
        },
      },
      {
        key: "SKE-156",
        title: "Zoho CRM Connector",
        status: "In Progress",
        url: "https://linear.app/sketch-ai/issue/SKE-156/zoho-crm-connector",
        action: {
          type: "linear",
          label: "Ask Claude",
          linkedEntity: { id: "SKE-156", name: "Zoho CRM Connector" },
          prompt:
            "Pick up Linear ticket SKE-156 — Zoho CRM Connector (In Progress, https://linear.app/sketch-ai/issue/SKE-156/zoho-crm-connector, branch himanshu/ske-156-zoho-crm-connector). Check the current state, then continue the implementation following our existing connector patterns.",
        },
      },
      {
        key: "SKE-155",
        title: "Teams Connector",
        status: "Todo",
        url: "https://linear.app/sketch-ai/issue/SKE-155/teams-connector",
        action: {
          type: "linear",
          label: "Ask Claude to start",
          linkedEntity: { id: "SKE-155", name: "Teams Connector" },
          prompt:
            "Start work on Linear ticket SKE-155 — Teams Connector (Todo, https://linear.app/sketch-ai/issue/SKE-155/teams-connector). Read the issue, study how our existing connectors are built (e.g. the Linear and Zoho connectors), propose an implementation plan, and begin the first PR on branch himanshu/ske-155-teams-connector.",
        },
      },
      {
        key: "SKE-154",
        title: "Outlook Connector",
        status: "Todo",
        url: "https://linear.app/sketch-ai/issue/SKE-154/outlook-connector",
        action: {
          type: "linear",
          label: "Ask Claude to start",
          linkedEntity: { id: "SKE-154", name: "Outlook Connector" },
          prompt:
            "Start work on Linear ticket SKE-154 — Outlook Connector (Todo, https://linear.app/sketch-ai/issue/SKE-154/outlook-connector). Read the issue, reuse patterns from the Gmail connector (SKE-162) where they apply, propose a plan, and begin the first PR on branch himanshu/ske-154-outlook-connector.",
        },
      },
    ],
  },

  pipeline: {
    source: "crm",
    state: "dormant",
    nudge: "Connect a CRM to track pipeline movement.",
    note: "18 demos in 30 days · ~9 with no follow-up logged",
    items: [
      {
        stage: "warm",
        prospect: "Daniel · Brightside",
        signal: "Demo'd Jun 3, no next step booked",
        sourceUrl: "https://app.fireflies.ai/view/01KT5ZD4ZMKTB2XB1CK2SRW8F2",
        entityId: "235d3748-cbcf-495c-af44-59dc6702a747",
        entityName: "Daniel Roy",
        action: {
          type: "email",
          label: "Draft follow-up",
          intent: "primary",
          linkedEntity: { id: "benson", name: "Daniel" },
          prompt:
            "Draft a follow-up email to Daniel (Brightside) after his Sketch demo on Jun 3 — we haven't booked a next step. Use the demo recording for context (https://app.fireflies.ai/view/01KT5ZD4ZMKTB2XB1CK2SRW8F2), reference what he cared about, and propose a concrete next step with two time options. Show me the draft before sending.",
        },
      },
      {
        stage: "warm",
        prospect: "Rahul Saxena",
        signal: "“Let's do this,” number coming — not booked",
        sourceUrl: "https://app.fireflies.ai/view/01KRZGKF8HM0NQ2801QK92E6BT",
        entityId: "5680ee85-588c-4721-90c2-75bd19dbebff",
        action: {
          type: "email",
          label: "Draft follow-up",
          intent: "primary",
          linkedEntity: { id: "ankush", name: "Rahul Saxena" },
          prompt:
            "Rahul Saxena said 'let's do this' on his Sketch demo (https://app.fireflies.ai/view/01KRZGKF8HM0NQ2801QK92E6BT) and was going to share his number, but nothing's booked. Draft a short, warm follow-up to lock a setup call with two time options. Show me the draft before sending.",
        },
      },
      {
        stage: "warm",
        prospect: "Ritesh Gupta · Capmobfinance",
        signal: "Signed NDA, no next step since",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e06de67757371c",
        entityId: "6b35c5ba-274d-457c-91ba-dd5105b33c18",
        entityName: "Ritesh Gupta",
        action: {
          type: "email",
          label: "Draft follow-up",
          intent: "primary",
          linkedEntity: { id: "ritesh", name: "Ritesh Gupta" },
          prompt:
            "Ritesh Gupta (Capmobfinance) signed the NDA (https://mail.google.com/mail/u/0/#inbox/19e06de67757371c) but we haven't booked a next step. Draft a follow-up that moves us to a working session / demo, referencing the signed NDA. Show me the draft before sending.",
        },
      },
      {
        stage: "owed",
        prospect: "Imran Qureshi",
        signal: "Demo'd May 29, no email since",
        sourceUrl: "https://app.fireflies.ai/view/01KSQHWM55X047HK6WD5JVNKZS",
        entityId: "f52e24ef-04ae-4e53-9d7e-b859674a08b9",
        action: {
          type: "email",
          label: "Draft follow-up",
          linkedEntity: { id: "adeeb", name: "Imran Qureshi" },
          prompt:
            "Draft a follow-up email to Imran Qureshi — he was demo'd on May 29 and hasn't heard from us since. Use the demo recording for context (https://app.fireflies.ai/view/01KSQHWM55X047HK6WD5JVNKZS), keep it short and specific to what he cared about, and propose a next step. Show me the draft before sending.",
        },
      },
      {
        stage: "owed",
        prospect: "Nikhil Pawar · Calm Lending",
        signal: "Demo, no next step",
        sourceUrl: "https://app.fireflies.ai/view/01KSSDRFXZ5NGCAXSET946ZMHX",
        entityId: "08eb50f4-3b7e-4f1f-a50f-f696133a5625",
        entityName: "Nikhil Pawar",
        action: {
          type: "email",
          label: "Draft follow-up",
          linkedEntity: { id: "mangesh", name: "Nikhil Pawar" },
          prompt:
            "Draft a follow-up email to Nikhil Pawar (Calm Lending) after his Sketch demo (https://app.fireflies.ai/view/01KSSDRFXZ5NGCAXSET946ZMHX). Reference that they're bootstrapped and profitable, propose a concrete next step, and show me the draft before sending.",
        },
      },
      {
        stage: "owed",
        prospect: "Varun Malhotra",
        signal: "Agency, no email",
        sourceUrl: "https://app.fireflies.ai/view/01KSM91DR6BZV1V9BDZAT497ZH",
        action: {
          type: "email",
          label: "Draft follow-up",
          linkedEntity: { id: "piyush", name: "Varun Malhotra" },
          prompt:
            "Draft a follow-up email to Varun Malhotra (agency) after his Sketch demo (https://app.fireflies.ai/view/01KSM91DR6BZV1V9BDZAT497ZH), focusing on the agency use-cases we covered (lead qualification, project management). Show me the draft before sending.",
        },
      },
      {
        stage: "warm",
        prospect: "Kabir Shah",
        signal: "Asked for Meta-ads automation",
        sourceUrl: "https://app.fireflies.ai/view/01KSJ9CZTDEV2998KK50VVBYZ7",
        action: {
          type: "reminder",
          label: "Book setup",
          linkedEntity: { id: "jay", name: "Kabir Shah" },
          prompt:
            "Kabir Shah (Brightcraft agency) asked for Meta-ads automation in his demo (https://app.fireflies.ai/view/01KSJ9CZTDEV2998KK50VVBYZ7). Draft a message to book a setup call and propose two time slots this week. Show me before sending.",
        },
      },
      {
        stage: "inbound",
        prospect: "Arjun · MSR",
        signal: "“Please See” threads — came to you",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e3ef86974f8bd1",
        action: {
          type: "email",
          label: "Reply / prep",
          linkedEntity: { id: "utsav", name: "Arjun Kapoor" },
          prompt:
            "Arjun (Marketscope Research) came to us inbound via the 'Please See' threads (https://mail.google.com/mail/u/0/#inbox/19e3ef86974f8bd1). Draft a reply that confirms today's 1:30 demo and sets expectations. Show me before sending.",
        },
      },
      {
        stage: "stuck",
        prospect: "Manoj Reddy",
        signal: "Signed up Apr 27, couldn't find builder",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19dce1e5c6fca922",
        action: {
          type: "email",
          label: "Re-onboard",
          linkedEntity: { id: "santosh", name: "Manoj Reddy" },
          prompt:
            "Manoj Reddy signed up Apr 27 but couldn't find the builder and stalled (thread: https://mail.google.com/mail/u/0/#inbox/19dce1e5c6fca922). Draft a friendly re-onboarding email that offers a quick setup call and a direct link to get started. Show me before sending.",
        },
      },
      {
        stage: "cold",
        prospect: "Zephyr × Canvas",
        signal: "Silent since Mar 7",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19cc930fb8396b80",
        entityId: "8e0f1431-752f-42a4-9887-e6eefef1f0b2",
        entityName: "Zephyr",
        entityType: "company",
        action: {
          type: "email",
          label: "Re-engage",
          linkedEntity: { id: "bola", name: "Zephyr" },
          prompt:
            "Zephyr × Canvas has been silent since Mar 7 (last thread: https://mail.google.com/mail/u/0/#inbox/19cc930fb8396b80). Draft a light re-engagement email referencing what's new in Sketch since then. Show me before sending.",
        },
      },
    ],
  },

  workstreams: {
    source: "projects",
    state: "present",
    nudge: "Connect your project sources to see active workstreams.",
    items: [
      {
        id: "ws-tourism",
        title: "MP · Tourism / GCC Dashboards",
        owner: "Salma Nasser",
        detail:
          "Standups every ~2 days. Traveller Segmentation + GCC Tourism dashboards. Focus: dummy-data removal, Global Tourism Board verified source.",
        sourceUrl: "https://app.fireflies.ai/view/01KT99WBQYFEP158GQ8WHRRV8H",
        entityId: "54409776-d6ef-42ab-b342-2cf75b08a211",
        entityName: "Salma Nasser",
        action: {
          type: "notes",
          label: "Catch me up",
          linkedEntity: { id: "ws-tourism", name: "Tourism / GCC" },
          prompt:
            "Catch me up on the MP Tourism / GCC Dashboards workstream with Salma Nasser. Read the latest standup (https://app.fireflies.ai/view/01KT99WBQYFEP158GQ8WHRRV8H), summarise progress, open items, and blockers (dummy-data removal, Global Tourism Board verified source), and tell me what to push on today.",
        },
      },
      {
        id: "ws-taqa",
        title: "MP · Helios + DMX CAPEX",
        owner: "Yasmin Farouk",
        detail: "Most active MP thread. Helios proposal, DMX CAPEX Command Center, Strategic Storage v3, GovCo sample.",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e5ad5e689499ef",
        entityId: "c433548d-ac56-4f39-bc4f-26622ed0915c",
        entityName: "Yasmin Farouk",
        action: {
          type: "notes",
          label: "Catch me up",
          linkedEntity: { id: "ws-taqa", name: "Helios + DMX CAPEX" },
          prompt:
            "Catch me up on the MP Helios + DMX CAPEX workstream with Yasmin Farouk (Helios proposal, DMX CAPEX Command Center, Strategic Storage v3, GovCo sample). Read the latest update (https://mail.google.com/mail/u/0/#inbox/19e5ad5e689499ef), summarise status, and list anything waiting on me.",
        },
      },
      {
        id: "ws-agents",
        title: "MP · AI Agents — Major Project",
        owner: "Lena → Nadia / Deniz / Marco",
        detail: "New escalating engagement. Greenfield banking project, 15+ workstreams. Today's 9:30 call.",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e4c01bbcd1738a",
        entityId: "eadf1170-760f-41db-bb29-2eea931fd908",
        entityName: "Lena Hoffmann",
        action: {
          type: "notes",
          label: "Catch me up",
          linkedEntity: { id: "ws-agents", name: "MP AI Agents" },
          prompt:
            "Catch me up on the MP AI Agents — Major Project workstream (Lena Hoffmann → Nadia / Deniz / Marco). Read the thread (https://mail.google.com/mail/u/0/#inbox/19e4c01bbcd1738a) and summarise the engagement, who's involved, and the state heading into today's 9:30 call.",
        },
      },
      {
        id: "ws-arco",
        title: "Vela · Design + Branding + App UX",
        owner: "Active services client",
        detail: "Recurring design huddles, app UX, and branding.",
        sourceUrl: "https://app.fireflies.ai/view/01KT1FVDHRDSMXBCNSJXNDBB46",
        entityId: "075e8815-992d-4b7c-b2c3-04767b825b0f",
        entityName: "Vela",
        entityType: "product",
        action: {
          type: "notes",
          label: "Catch me up",
          linkedEntity: { id: "ws-arco", name: "Vela" },
          prompt:
            "Catch me up on the Vela design + branding + app UX engagement. Read the latest design huddle (https://app.fireflies.ai/view/01KT1FVDHRDSMXBCNSJXNDBB46), summarise decisions and action items, and tell me what's owed from our side.",
        },
      },
    ],
  },

  admin: {
    source: "misc",
    state: "present",
    nudge: "Nothing to handle right now.",
    items: [
      {
        glyph: "💰",
        text: "Lumen owes 3 months of invoices (receivable); Farhan freelancer ₹45k to clear.",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e1674ab317d6a8",
        action: {
          type: "email",
          label: "Draft reminders",
          linkedEntity: { id: "epik", name: "Lumen" },
          prompt:
            "Lumen owes 3 months of invoices (Feb–Apr, receivable) — thread: https://mail.google.com/mail/u/0/#inbox/19e1674ab317d6a8. Our freelancer Farhan is also owed ₹45k. Draft a polite payment-reminder email to Lumen, and a short note to process Farhan's payment. Show me both before sending.",
        },
      },
      {
        glyph: "🧾",
        text: "Reimbursements pending: Tarun (revised OpenAI invoice w/ GSTN), Riya (ChatGPT docs), Sameer (Supabase-March stuck).",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19ddd78d019a1863",
        action: {
          type: "reminder",
          label: "Chase the team",
          linkedEntity: { id: "reimbursements", name: "reimbursements" },
          prompt:
            "Three reimbursements are pending: Tarun (revised OpenAI invoice with GSTN), Riya (ChatGPT docs), Sameer (Supabase March, stuck — closed books: https://mail.google.com/mail/u/0/#inbox/19ddd78d019a1863). Draft a short message to each person nudging for what's missing so I can clear them. Show me before sending.",
        },
      },
      {
        glyph: "📑",
        text: "Tax / compliance: GST LUT FY26-27 on export invoices; Ledger SOA for book-closing; Form-16 received.",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19cd6facf30e1561",
        action: {
          type: "generic",
          label: "Summarise",
          linkedEntity: { id: "tax", name: "Tax / compliance" },
          prompt:
            "Summarise my open tax / compliance items and what each needs from me: GST LUT FY26-27 on export invoices (LUT AD0000000000000, https://mail.google.com/mail/u/0/#inbox/19cd6facf30e1561), Ledger SOA for book-closing, and Form-16 (received). Give me a short checklist with next actions.",
        },
      },
      {
        glyph: "⚡",
        text: "Claude API switched off May 8 (out of credits) — confirm restored.",
        sourceUrl: "https://mail.google.com/mail/u/0/#inbox/19e06b9547fa0c8d",
        action: {
          type: "generic",
          label: "Check status",
          linkedEntity: { id: "claude-api", name: "Claude API" },
          prompt:
            "Our Claude API access was turned off on May 8 — Canvas Labs out of credits (https://mail.google.com/mail/u/0/#inbox/19e06b9547fa0c8d). Check whether it's been restored — look for any billing/credit confirmations — and tell me the current status and anything still needed.",
        },
      },
    ],
  },

  recent: {
    source: "activity",
    state: "present",
    nudge: "Activity will appear here as your graph fills in.",
    items: [
      {
        title: "Vantage Bi-weekly #2",
        date: "Jun 4",
        note: "Nova memory issue may delay beta; launch targeted next week.",
        sourceUrl: "https://app.fireflies.ai/view/01KKGFCRPFMQPZFKYH6E151WWQ",
        action: {
          type: "notes",
          label: "Summarise",
          linkedEntity: { id: "osai-2", name: "Vantage Bi-weekly #2" },
          prompt:
            "Summarise the Vantage Bi-weekly #2 (https://app.fireflies.ai/view/01KKGFCRPFMQPZFKYH6E151WWQ) — decisions, the Nova memory issue and beta risk, and any action items or follow-ups for me.",
        },
      },
      {
        title: "MP × Canvas standup",
        date: "Jun 4",
        note: "Latest with Salma — dummy-data removal; Global Tourism Board verified source.",
        sourceUrl: "https://app.fireflies.ai/view/01KT99WBQYFEP158GQ8WHRRV8H",
        entityId: "54409776-d6ef-42ab-b342-2cf75b08a211",
        entityName: "Salma Nasser",
        action: {
          type: "notes",
          label: "Summarise",
          linkedEntity: { id: "ow-standup", name: "MP × Canvas standup" },
          prompt:
            "Summarise the latest Jun 4 MP × Canvas standup with Salma Nasser (https://app.fireflies.ai/view/01KT99WBQYFEP158GQ8WHRRV8H) — key decisions (dummy-data removal, Global Tourism Board verified source) and what's owed from our side.",
        },
      },
      {
        title: "Helios proposal demo",
        date: "Jun 3",
        note: "Yasmin; data-privacy raised.",
        sourceUrl: "https://app.fireflies.ai/view/01KT66CSXP7HEPGWN9QMMRHFTF",
        action: {
          type: "notes",
          label: "Summarise",
          linkedEntity: { id: "taqa-demo", name: "Helios proposal demo" },
          prompt:
            "Summarise the Jun 3 Helios proposal demo with Yasmin (https://app.fireflies.ai/view/01KT66CSXP7HEPGWN9QMMRHFTF), including the data-privacy concern raised and the agreed next steps.",
        },
      },
      {
        title: "MPxcanvas weekly",
        date: "Jun 2",
        note: "RFP dashboard; simplify financials to yearly.",
        sourceUrl: "https://app.fireflies.ai/view/01KSH9DMQ9NF4CR16WSHKZDQ3T",
        action: {
          type: "notes",
          label: "Summarise",
          linkedEntity: { id: "owxcanvas", name: "MPxcanvas weekly" },
          prompt:
            "Summarise the Jun 2 MPxcanvas weekly (https://app.fireflies.ai/view/01KSH9DMQ9NF4CR16WSHKZDQ3T) — the RFP dashboard direction and the decision to simplify financials to yearly. List my action items.",
        },
      },
    ],
  },
};

/**
 * Backend wiring seam. Replace the body with `return api.brief.today()` once the
 * real endpoint exists; the {@link DailyBrief} shape is the contract.
 */
export async function fetchMockBrief(): Promise<DailyBrief> {
  return MOCK_BRIEF;
}
