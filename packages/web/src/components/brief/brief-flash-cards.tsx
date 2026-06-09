/**
 * Day-zero payoff showcase — the "A peek at what you'll get" surface that sits
 * under the connect stepper. It carries the cold-start outcome story (meeting
 * prep, a to-do handed to Claude, a follow-up draft, a unified timeline) so the
 * empty page sells the payoff instead of showing empty section stubs.
 *
 * Liveliness: cards lift and brighten on hover, a faint sheen sweeps in, the
 * connector tiles scale, and the faux-action pill's arrow nudges — so the
 * showcase reads as "alive" the way the integrations banner does.
 *
 * Honesty (spec §7): these are ILLUSTRATIVE EXAMPLES with a fictional cast —
 * clearly labelled, never implying pre-connect access and never the cross-tenant
 * demo people. The whole surface disappears once every category is connected.
 */
import { ArrowRightIcon } from "@phosphor-icons/react";
import { ConnectorStack } from "./connector-marks";

interface FlashCard {
  category: string;
  connectors: string[];
  title: string;
  detail: string;
  action: string;
}

const FLASH_CARDS: FlashCard[] = [
  {
    category: "Meetings",
    connectors: ["fireflies", "teams"],
    title: "10:00 — Quarterly review, Northwind",
    detail: "3 attendees researched · last call's open items pulled in",
    action: "Prep with Sketch",
  },
  {
    category: "To-dos",
    connectors: ["linear", "clickup"],
    title: "Ship the CSV export",
    detail: "In review · assigned to you across Linear + ClickUp",
    action: "Ask Claude to continue",
  },
  {
    category: "CRM",
    connectors: ["hubspot", "attio"],
    title: "Acme — gone quiet, 18 days",
    detail: "Deal stalled after the demo · follow-up drafted",
    action: "Draft follow-up",
  },
  {
    category: "Timelines",
    connectors: ["gmail", "fireflies"],
    title: "One timeline per person",
    detail: "Email + meetings, deduped into a single view of Jordan Rivera",
    action: "Open timeline",
  },
];

export function BriefFlashCards({ compact = false }: { compact?: boolean } = {}) {
  return (
    <section className={compact ? "mt-4" : "mt-6"}>
      <div className={`flex items-baseline gap-2 ${compact ? "mb-2" : "mb-3"}`}>
        <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
          A peek at what you'll get
        </p>
        <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground/50">illustrative</span>
        <span className="ml-auto text-[11.5px] text-muted-foreground/70">Connect to make these real.</span>
      </div>
      <div className={`grid grid-cols-1 sm:grid-cols-2 ${compact ? "gap-2" : "gap-2.5"}`}>
        {FLASH_CARDS.map((card) => (
          <FlashCardView key={card.title} card={card} compact={compact} />
        ))}
      </div>
    </section>
  );
}

function FlashCardView({ card, compact }: { card: FlashCard; compact: boolean }) {
  return (
    <div
      className={`group relative flex flex-col overflow-hidden rounded-[12px] border-[0.5px] border-border bg-muted/15 transition-all duration-300 hover:-translate-y-0.5 hover:border-foreground/15 hover:bg-muted/30 hover:shadow-[0_8px_24px_-12px_rgba(0,0,0,0.25)] ${
        compact ? "gap-1 p-2.5" : "gap-2 p-3.5"
      }`}
    >
      {/* sheen sweep on hover */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-[#FEED01]/[0.08] to-transparent transition-transform duration-700 ease-out group-hover:translate-x-full"
      />
      <div className="relative flex items-center gap-2">
        <span className="transition-transform duration-300 group-hover:scale-110">
          <ConnectorStack ids={card.connectors} size={compact ? 14 : 16} />
        </span>
        <span className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted-foreground">{card.category}</span>
      </div>
      <p className={`relative font-medium leading-snug text-foreground ${compact ? "text-[12px]" : "text-[13px]"}`}>
        {card.title}
      </p>
      {!compact && <p className="relative text-[11.5px] leading-relaxed text-muted-foreground">{card.detail}</p>}
      <span
        className={`relative inline-flex w-fit items-center gap-1 rounded-full border-[0.5px] border-border px-2.5 font-medium text-muted-foreground transition-colors group-hover:border-foreground/20 group-hover:text-foreground ${
          compact ? "mt-0.5 py-0.5 text-[10.5px]" : "mt-0.5 py-1 text-[11px]"
        }`}
      >
        {card.action}
        <ArrowRightIcon
          size={11}
          weight="bold"
          className="transition-transform duration-200 group-hover:translate-x-0.5"
          aria-hidden
        />
      </span>
    </div>
  );
}
