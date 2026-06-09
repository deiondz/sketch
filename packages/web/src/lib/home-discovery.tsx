/**
 * Day-zero home — mocked inline-discovery store.
 *
 * Drives the cold-start → inline-discovery experience on `/home` ENTIRELY on the
 * frontend, behind a timer, so the "graph coming alive" arc is reviewable with no
 * backend. Each Brief section's connector is a small lifecycle:
 *
 *   dormant → connecting → scanning → live
 *
 * plus a global "counts climbing" strip and a first-insight payoff. Connecting a
 * source is mocked (resolves in place); the real seams are flagged below.
 *
 * ── BACKEND SEAMS (spec §5 — flag, don't build here) ──────────────────────────
 *  1. TRIGGER SYNC IMMEDIATELY ON CONNECT — on the connect-return, hit the
 *     manual-trigger path in `connectors/sync.ts` instead of waiting for the
 *     ~30-min poll. (FE: `connect()` just starts the timer.)
 *  2. READ PROGRESS — poll a sync-status + counts endpoint (~2s) and animate the
 *     climb; the counts strip needs ONLY this. (FE: counts targets are mocked
 *     in {@link SOURCE_META}; swap for `api.entities.*` counts by type.)
 *  3. EXTRACT-FOR-SHOW-FIRST — seed recognizable entities early, enrich after, so
 *     a section can flip to `live` in seconds. (FE: SCAN_MS timer.)
 *
 * First-insight seam: a real "notable finding" derivation over the fresh graph
 * (gone-dark contact, stalled item, …). Mocked per source; must be real (the
 * user's own data) in production — never the cross-tenant demo cast.
 */
import type { BriefSource } from "@/lib/brief-types";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

export type SectionLifecycle = "dormant" | "connecting" | "scanning" | "live";

/** Per-source capability promise + connect CTA + mock extraction payload. */
interface SourceMeta {
  /** Human label used in copy ("scanning your {label}…"). */
  label: string;
  /** Connect CTA label. */
  connectLabel: string;
  /** Cold-start capability promise — "what Sketch will do", in Sketch's voice. */
  promise: string;
  /** Aggregate, NON-PII count contributions this source adds to the strip. */
  counts: { people: number; companies: number; projects: number };
  /** The single first-insight finding (clause; rendered after "Already spotted:"). */
  insight: string;
}

/**
 * MOCK. Promises are generic (no PII, no implied pre-connect access); counts are
 * aggregate; insights are neutral findings. Replace with real derivations.
 */
export const SOURCE_META: Record<BriefSource, SourceMeta> = {
  calendar: {
    label: "calendar",
    connectLabel: "Connect calendar",
    promise: "Your day, briefed — who's on each call and why they matter.",
    counts: { people: 18, companies: 4, projects: 5 },
    insight: "a standing weekly meeting with no notes captured in the last month",
  },
  tasks: {
    label: "task tool",
    connectLabel: "Connect a task tool",
    promise: "Every commitment from your tools, in one list.",
    counts: { people: 6, companies: 2, projects: 8 },
    insight: "an issue assigned to you that's been in review for over a week",
  },
  crm: {
    label: "CRM",
    connectLabel: "Connect a CRM",
    promise: "Sketch will flag deals that go quiet and draft the nudge.",
    counts: { people: 22, companies: 9, projects: 3 },
    insight: "a deal that's gone quiet — 18 days since the last touch",
  },
  projects: {
    label: "project sources",
    connectLabel: "Connect project sources",
    promise: "Your active workstreams, tracked and summarized.",
    counts: { people: 12, companies: 5, projects: 9 },
    insight: "a workstream with no update logged in two weeks",
  },
  misc: {
    label: "email",
    connectLabel: "Connect email",
    promise: "Invoices, reimbursements, and compliance — surfaced before they slip.",
    counts: { people: 8, companies: 3, projects: 0 },
    insight: "a few reimbursements pending longer than usual",
  },
  activity: {
    label: "your sources",
    connectLabel: "Connect a source",
    promise: "What changed across your world since you last looked.",
    counts: { people: 0, companies: 0, projects: 0 },
    insight: "several updates since you last looked",
  },
};

const CONNECTING_MS = 600;
const SCAN_MS = 3500;
const TICK_MS = 120;

export interface CountsEntry {
  label: string;
  value: number;
}

interface HomeDiscoveryValue {
  connectedCount: number;
  lifecycleOf: (source: BriefSource) => SectionLifecycle;
  connect: (source: BriefSource) => void;
  connectAll: () => void;
  reset: () => void;
  /** Whether the day-0 "Set up your Org Brain" connect modal is open. */
  connectOpen: boolean;
  /** Open the connect modal — day-0 auto-open + the bottom tray's "Apps" resume. */
  reopenConnect: () => void;
  /** Close the connect modal (finish / skip / done) — hands off to the day-1 home. */
  finishFlow: () => void;
  /** Aggregate, climbing, NON-PII counts for the strip. */
  counts: CountsEntry[];
  countsClimbing: boolean;
  /** Whether the climbing strip should show (hidden at day-zero and once fully live). */
  stripVisible: boolean;
  /** The first real finding, once any section reaches `live`. */
  firstInsight: string | null;
}

const HomeDiscoveryContext = createContext<HomeDiscoveryValue | null>(null);

const ALL_SOURCES: BriefSource[] = ["calendar", "tasks", "crm", "projects", "misc", "activity"];

export function HomeDiscoveryProvider({ children }: { children: ReactNode }) {
  // source → elapsed-ms offset (since the first connect) at which it was connected.
  const [connected, setConnected] = useState<Partial<Record<BriefSource, number>>>({});
  const [now, setNow] = useState(0);
  // Day-0 opens the "Set up your Org Brain" modal automatically.
  const [connectOpen, setConnectOpen] = useState(true);
  const startRef = useRef<number | null>(null);

  const finishFlow = useCallback(() => setConnectOpen(false), []);
  const reopenConnect = useCallback(() => setConnectOpen(true), []);

  const connect = useCallback((source: BriefSource) => {
    setConnected((prev) => {
      if (prev[source] != null) return prev;
      if (startRef.current == null) startRef.current = performance.now();
      return { ...prev, [source]: performance.now() - startRef.current };
    });
  }, []);

  const connectAll = useCallback(() => {
    setConnected((prev) => {
      if (startRef.current == null) startRef.current = performance.now();
      const offset = performance.now() - startRef.current;
      const next = { ...prev };
      ALL_SOURCES.forEach((source, i) => {
        if (next[source] == null) next[source] = offset + i * 250;
      });
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    startRef.current = null;
    setConnected({});
    setNow(0);
    setConnectOpen(true);
  }, []);

  // Single interval drives the counts climb + lifecycle transitions; it stops
  // itself once every connected source has reached `live`.
  useEffect(() => {
    if (Object.keys(connected).length === 0) return;
    const id = window.setInterval(() => {
      const elapsed = startRef.current != null ? performance.now() - startRef.current : 0;
      setNow(elapsed);
      const allLive = Object.values(connected).every((offset) => elapsed - (offset ?? 0) >= SCAN_MS);
      if (allLive) window.clearInterval(id);
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [connected]);

  const lifecycleOf = useCallback(
    (source: BriefSource): SectionLifecycle => {
      const offset = connected[source];
      if (offset == null) return "dormant";
      const elapsed = now - offset;
      if (elapsed < CONNECTING_MS) return "connecting";
      if (elapsed < SCAN_MS) return "scanning";
      return "live";
    },
    [connected, now],
  );

  const value = useMemo<HomeDiscoveryValue>(() => {
    const entries = Object.entries(connected) as [BriefSource, number][];
    const connectedCount = entries.length;

    const people = entries.reduce(
      (sum, [source, offset]) => sum + Math.round(SOURCE_META[source].counts.people * progress(now, offset)),
      0,
    );
    const companies = entries.reduce(
      (sum, [source, offset]) => sum + Math.round(SOURCE_META[source].counts.companies * progress(now, offset)),
      0,
    );
    const projects = entries.reduce(
      (sum, [source, offset]) => sum + Math.round(SOURCE_META[source].counts.projects * progress(now, offset)),
      0,
    );

    const countsClimbing = entries.some(([, offset]) => now - offset < SCAN_MS);
    const allLive = entries.length > 0 && entries.every(([, offset]) => now - offset >= SCAN_MS);
    const stripVisible = connectedCount > 0 && !(connectedCount === ALL_SOURCES.length && allLive);

    // First insight = the earliest-connected source that has reached `live`.
    const firstLive = entries.filter(([, offset]) => now - offset >= SCAN_MS).sort((a, b) => a[1] - b[1])[0];
    const firstInsight = firstLive ? SOURCE_META[firstLive[0]].insight : null;

    return {
      connectedCount,
      lifecycleOf,
      connect,
      connectAll,
      reset,
      connectOpen,
      finishFlow,
      reopenConnect,
      counts: [
        { label: "people", value: people },
        { label: "companies", value: companies },
        { label: "projects", value: projects },
      ],
      countsClimbing,
      stripVisible,
      firstInsight,
    };
  }, [connected, now, connectOpen, lifecycleOf, connect, connectAll, reset, finishFlow, reopenConnect]);

  return <HomeDiscoveryContext.Provider value={value}>{children}</HomeDiscoveryContext.Provider>;
}

function progress(now: number, offset: number): number {
  return Math.min(1, Math.max(0, (now - offset) / SCAN_MS));
}

export function useHomeDiscovery(): HomeDiscoveryValue {
  const ctx = useContext(HomeDiscoveryContext);
  if (!ctx) throw new Error("useHomeDiscovery must be used within a HomeDiscoveryProvider");
  return ctx;
}
