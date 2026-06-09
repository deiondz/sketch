/**
 * Connector marks + category map for the day-zero home.
 *
 * Each of the five Brief categories is fed by MULTIPLE connectors (e.g. Email =
 * Gmail + Outlook, Meetings = Fireflies + Teams, Tasks = Linear + ClickUp). We
 * render them as small overlapping logo tiles so the hero and flash cards show
 * "many sources → one category" at a glance. Real brand SVGs are used where we
 * have them (`connector-logos.tsx`); the rest fall back to a branded monogram
 * tile so the set stays visually consistent.
 */
import { ConnectorLogo } from "@/components/connector-logos";
import type { BriefSource } from "@/lib/brief-types";

type ConnectorMarkDef = { label: string; brand: string } & ({ logo: string } | { mono: string });

/**
 * Brand color + glyph per connector. `logo` uses a real brand SVG (rendered in
 * brand color on a white tile); `mono` a 1–2 letter tile (white on brand bg) for
 * connectors without a real SVG available (Fireflies, Granola, Fathom, Attio,
 * Folk, Pipedrive, PipesHub are too niche for Simple Icons).
 */
export const CONNECTORS: Record<string, ConnectorMarkDef> = {
  // Meetings
  fireflies: { label: "Fireflies", brand: "#6E56CF", mono: "Fi" },
  granola: { label: "Granola", brand: "#8B6F47", mono: "Gr" },
  fathom: { label: "Fathom", brand: "#2D7FF9", mono: "Fa" },
  teams: { label: "Teams", brand: "#6264A7", logo: "teams" },
  // Email
  gmail: { label: "Gmail", brand: "#EA4335", logo: "gmail" },
  outlook: { label: "Outlook", brand: "#0078D4", logo: "outlook" },
  // Tasks
  linear: { label: "Linear", brand: "#5E6AD2", logo: "linear" },
  clickup: { label: "ClickUp", brand: "#7B68EE", logo: "clickup" },
  asana: { label: "Asana", brand: "#F06A6A", logo: "asana" },
  todoist: { label: "Todoist", brand: "#E44332", logo: "todoist" },
  trello: { label: "Trello", brand: "#0052CC", logo: "trello" },
  airtable: { label: "Airtable", brand: "#18BFFF", logo: "airtable" },
  // CRM
  hubspot: { label: "HubSpot", brand: "#FF7A59", logo: "hubspot" },
  attio: { label: "Attio", brand: "#1C1C1C", mono: "At" },
  folk: { label: "Folk", brand: "#111827", mono: "Fo" },
  twenty: { label: "Twenty", brand: "#1B1B1B", logo: "twenty" },
  pipedrive: { label: "Pipedrive", brand: "#017737", mono: "Pd" },
  zoho: { label: "Zoho", brand: "#E42527", logo: "zoho_crm" },
  // Docs
  notion: { label: "Notion", brand: "#0F0F0F", logo: "notion" },
  drive: { label: "Drive", brand: "#1FA463", logo: "google_drive" },
  onedrive: { label: "OneDrive", brand: "#0364B8", logo: "onedrive" },
  pipeshub: { label: "PipesHub", brand: "#2563EB", mono: "Ph" },
};

export interface ConnectorCategory {
  source: BriefSource;
  label: string;
  /** Connector ids (keys of {@link CONNECTORS}) shown as the cluster. */
  connectors: string[];
}

/** The five connectable categories, each with its connector cluster. */
export const CONNECTOR_CATEGORIES: ConnectorCategory[] = [
  { source: "calendar", label: "Meetings", connectors: ["fireflies", "granola", "fathom", "teams"] },
  { source: "misc", label: "Email", connectors: ["gmail", "outlook"] },
  { source: "tasks", label: "Tasks", connectors: ["linear", "clickup", "asana", "todoist", "trello", "airtable"] },
  { source: "crm", label: "CRM", connectors: ["hubspot", "attio", "folk", "twenty", "pipedrive", "zoho"] },
  { source: "projects", label: "Docs", connectors: ["notion", "drive", "onedrive", "pipeshub"] },
];

export function ConnectorMark({ id, size = 18 }: { id: string; size?: number }) {
  const def = CONNECTORS[id];
  if (!def) return null;
  const real = "logo" in def;
  return (
    <span
      title={def.label}
      className="flex shrink-0 items-center justify-center rounded-[5px] ring-1 ring-background"
      style={{
        width: size,
        height: size,
        background: real ? "#ffffff" : def.brand,
      }}
    >
      {real ? (
        <ConnectorLogo type={def.logo} size={Math.round(size * 0.62)} style={{ color: def.brand }} />
      ) : (
        <span
          style={{
            color: "#ffffff",
            fontSize: size * (def.mono.length > 1 ? 0.4 : 0.5),
            fontWeight: 700,
            lineHeight: 1,
            letterSpacing: "-0.03em",
          }}
        >
          {def.mono}
        </span>
      )}
    </span>
  );
}

/** A row of overlapping connector tiles. */
export function ConnectorStack({ ids, size = 18 }: { ids: string[]; size?: number }) {
  return (
    <span className="flex items-center">
      {ids.map((id, i) => (
        <span key={id} className={i === 0 ? "" : "-ml-1.5"}>
          <ConnectorMark id={id} size={size} />
        </span>
      ))}
    </span>
  );
}
