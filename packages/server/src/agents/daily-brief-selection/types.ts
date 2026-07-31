/**
 * Shared shapes for the deterministic Daily Brief selection engine (SKE-287).
 *
 * Ported from the validated PoC harness (poc/src/types.ts), trimmed to what
 * the production selector needs: the diagnostic-only fields the harness used
 * to compare rev3 vs rev4 vs rev5 selections are dropped.
 */

export type SectionKey = "customer_updates" | "active_projects" | "todos";

export type TodoLane = "pending_followup" | "attention" | "new_work";

export interface EvidenceRef {
  fileId: string;
  fileName: string;
  source: string;
  /** YYYY-MM-DD of the activity timestamp used for ranking. */
  date: string;
  providerUrl: string | null;
}

export interface BriefItem {
  sectionKey: SectionKey;
  /** Stable identity the server writes into structuredPayload. */
  identityKind: "entity" | "task";
  identityId: string;
  title: string;
  label: string;
  /** Primary (highest-ranked) reason. */
  reason: string;
  reasons: string[];
  /** Deterministic stand-in for the model's prose. */
  summary: string;
  actionLabel: string;
  actionPrompt: string;
  evidence: EvidenceRef[];
  /** Consecutive days carried with no new in-window activity. */
  carryAgeDays: number;
  sortOrder: number;
  knowledgeRefs: { entityIds: string[]; fileIds: string[] };
  lane?: TodoLane;
  diagnostics: Record<string, unknown>;
}

export interface SectionResult {
  key: SectionKey;
  /** "ok" | "partial" — mirrors the agent output's per-section sectionStatus. */
  status: "ok" | "partial";
  items: BriefItem[];
  notes: string[];
}

/** One entity carried from the previous brief into this section's selection. */
export interface CarriedEntity {
  carryAgeDays: number;
  label: string;
}

/** Per-section carry state, supplied by the caller (built from the previous output). */
export type CarriedEntities = Record<SectionKey, Map<string, CarriedEntity>>;

export function emptyCarriedEntities(): CarriedEntities {
  return {
    customer_updates: new Map(),
    active_projects: new Map(),
    todos: new Map(),
  };
}
