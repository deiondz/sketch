import type { EntityActivity, EvidenceFile, FileMeta } from "./evidence";
/**
 * Entity-section selection: the two contested sections (customer_updates,
 * active_projects) ranked by a signal score, gated by an evidence floor and a
 * per-file fan-out cap, with a bounded one-day carry for items with no new
 * activity.
 *
 * This replaces a reason-ladder ("new activity > carried+new > carried > hot
 * recent") that, validated hands-on against a production tenant, filled every
 * section to the cap every day for every reader — mostly engineering-ticket
 * name-drops, the reader's own company, or hot_recent filler with no activity
 * at all. This selector may leave a section short or empty; nothing is padded.
 */
import type { BriefItem, CarriedEntity, EvidenceRef, SectionKey } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Weight per evidence source. A meeting or a call is stronger evidence that
 * something real happened than a name inside a backlog ticket.
 */
export const EVIDENCE_TYPE_WEIGHT: Record<string, number> = {
  fireflies: 3,
  otter: 3,
  google_calendar: 3,
  gmail: 2,
  slack: 2,
  whatsapp: 2,
  linear: 1,
};
export const DEFAULT_EVIDENCE_TYPE_WEIGHT = 1;

/** Score multiplier when the reader personally touched the entity in this window. */
export const AFFINITY_MULTIPLIER = 2;

/** Max extra consecutive days an item with no new activity may be re-shown. */
export const MAX_CARRY_EXTRA_DAYS = 1;

export function weightForSource(source: string): number {
  return EVIDENCE_TYPE_WEIGHT[source] ?? DEFAULT_EVIDENCE_TYPE_WEIGHT;
}

/** Six-decimal rounding so float ties compare identically on every run. */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export type EntitySelectionReason = "new_activity_in_window" | "carried_with_new_activity" | "carried_no_change";

export interface ScoreBreakdown {
  evidenceWeightSum: number;
  distinctEvidenceFiles: number;
  bySource: Record<string, number>;
  daysSinceLatestActivity: number;
  recencyFactor: number;
  affinityMultiplier: number;
}

export interface EntityCandidate {
  activity: EntityActivity;
  reason: EntitySelectionReason;
  score: number;
  breakdown: ScoreBreakdown;
  /** Distinct evidence files whose activity falls inside (windowStart, windowEnd]. */
  inWindowFiles: EvidenceFile[];
  carryAgeDays: number;
  carriedLabel: string | null;
  /** Date the item last had real activity, for the "No change since" marker. */
  lastActivityDate: string;
  personallyTouched: boolean;
  affinitySignals: string[];
  touchedFileCount: number;
}

export type SuppressionStage =
  | "self_company"
  | "linear_name_drop"
  | "no_in_window_evidence"
  | "fanout_cap"
  | "carry_expired"
  | "over_cap"
  | "org_tier";

export interface Suppression {
  entityId: string;
  name: string;
  stage: SuppressionStage;
  detail: string;
}

export interface EntitySelection {
  items: EntityCandidate[];
  suppressed: Suppression[];
  /** Candidates that cleared the evidence floor, before the fan-out cap and cap. */
  scoredCount: number;
  /** Files that promoted an entity, in order of the entity that claimed them. */
  claimedFileCount: number;
  /**
   * requirePersonalTier only: entities with in-window evidence the reader is
   * not linked to. Rendered as one org-tier note, never as items.
   */
  orgActive: Array<{ name: string; fileCount: number }>;
}

export type AffinityLookup = (activity: EntityActivity) => {
  personallyTouched: boolean;
  signals: string[];
  touchedFileCount: number;
  /** Static relationship prior applied when there is no in-window touch. */
  priorMultiplier?: number;
};

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Signal score for one entity:
 *
 *   base    = SUM over distinct in-window evidence files f of weight(source(f))
 *   recency = 1 / (1 + floor((windowEnd - latestActivity) / 1 day))
 *   affinity = 2 if the reader personally touched the entity, else the prior
 *              multiplier (default 1)
 *   score   = round6(base * recency * affinity)
 */
export function scoreCandidate(input: {
  activity: EntityActivity;
  inWindowFiles: EvidenceFile[];
  windowEndMs: number;
  personallyTouched: boolean;
  priorMultiplier?: number;
}): { score: number; breakdown: ScoreBreakdown } {
  const bySource: Record<string, number> = {};
  let evidenceWeightSum = 0;
  for (const file of input.inWindowFiles) {
    bySource[file.source] = (bySource[file.source] ?? 0) + 1;
    evidenceWeightSum += weightForSource(file.source);
  }
  const latest = input.activity.latestInWindowMs ?? input.activity.latestActivityMs;
  const daysSinceLatestActivity = Math.max(0, Math.floor((input.windowEndMs - latest) / DAY_MS));
  const recencyFactor = 1 / (1 + daysSinceLatestActivity);
  const affinityMultiplier = input.personallyTouched ? AFFINITY_MULTIPLIER : (input.priorMultiplier ?? 1);
  return {
    score: round6(evidenceWeightSum * recencyFactor * affinityMultiplier),
    breakdown: {
      evidenceWeightSum,
      distinctEvidenceFiles: input.inWindowFiles.length,
      bySource: Object.fromEntries(Object.entries(bySource).sort(([a], [b]) => a.localeCompare(b))),
      daysSinceLatestActivity,
      recencyFactor: round6(recencyFactor),
      affinityMultiplier,
    },
  };
}

/** score desc -> latest activity desc -> entity id asc. Every tie ends in an id. */
function compareCandidates(a: EntityCandidate, b: EntityCandidate): number {
  const byScore = b.score - a.score;
  if (byScore !== 0) return byScore;
  const byActivity = b.activity.latestActivityMs - a.activity.latestActivityMs;
  if (byActivity !== 0) return byActivity;
  return a.activity.entityId.localeCompare(b.activity.entityId);
}

/**
 * Entities whose ONLY in-window evidence is Linear files and which were
 * mentioned exactly once in the window: the ticket name-drop shape, e.g. an
 * issue title mentioning four unrelated companies in passing.
 */
export function isLinearNameDrop(activity: EntityActivity, inWindowFiles: EvidenceFile[]): boolean {
  if (inWindowFiles.length === 0) return false;
  if (activity.mentionCountInWindow !== 1) return false;
  return inWindowFiles.every((file) => file.source === "linear");
}

export function selectEntities(input: {
  sectionKey: SectionKey;
  activities: EntityActivity[];
  carried: Map<string, CarriedEntity>;
  cap: number;
  windowStartMs: number;
  windowEndMs: number;
  affinityFor: AffinityLookup;
  /** customer_updates only: entities removed as the tenant operator. */
  excludeEntityIds?: Set<string>;
  /** customer_updates only: drop single-mention Linear-only name-drops. */
  applyLinearNameDrop?: boolean;
  /**
   * Both sections: full items require the personal tier (in-window touch) or
   * a corroborated relationship prior. Org-visible activity the reader is not
   * linked to goes into the org-tier note instead — these sections surface
   * the reader's own customers and projects, not the org's news feed.
   */
  requirePersonalTier?: boolean;
}): EntitySelection {
  const suppressed: Suppression[] = [];
  const scored: EntityCandidate[] = [];
  const carryEligible: EntityCandidate[] = [];
  const orgActive: Array<{ name: string; fileCount: number }> = [];

  for (const activity of input.activities) {
    const inWindowFiles = activity.evidenceFiles.filter((file) => file.activityMs > input.windowStartMs);
    const carriedEntry = input.carried.get(activity.entityId);

    if (input.excludeEntityIds?.has(activity.entityId)) {
      suppressed.push({
        entityId: activity.entityId,
        name: activity.name,
        stage: "self_company",
        detail: "resolved as the tenant's own company by corporate domain",
      });
      continue;
    }
    if (input.applyLinearNameDrop === true && isLinearNameDrop(activity, inWindowFiles)) {
      suppressed.push({
        entityId: activity.entityId,
        name: activity.name,
        stage: "linear_name_drop",
        detail: "single mention in window, Linear-only evidence",
      });
      continue;
    }

    const affinity = input.affinityFor(activity);

    if (inWindowFiles.length === 0) {
      if (!carriedEntry) {
        suppressed.push({
          entityId: activity.entityId,
          name: activity.name,
          stage: "no_in_window_evidence",
          detail: `last activity ${isoDate(activity.latestActivityMs)}, nothing new in this window`,
        });
        continue;
      }
      const nextCarryAge = carriedEntry.carryAgeDays + 1;
      if (nextCarryAge > MAX_CARRY_EXTRA_DAYS) {
        suppressed.push({
          entityId: activity.entityId,
          name: activity.name,
          stage: "carry_expired",
          detail: `already carried ${carriedEntry.carryAgeDays} day(s) without new activity`,
        });
        continue;
      }
      carryEligible.push({
        activity,
        reason: "carried_no_change",
        score: 0,
        breakdown: {
          evidenceWeightSum: 0,
          distinctEvidenceFiles: 0,
          bySource: {},
          daysSinceLatestActivity: Math.max(0, Math.floor((input.windowEndMs - activity.latestActivityMs) / DAY_MS)),
          recencyFactor: 0,
          affinityMultiplier: affinity.personallyTouched ? AFFINITY_MULTIPLIER : 1,
        },
        inWindowFiles: [],
        carryAgeDays: nextCarryAge,
        carriedLabel: carriedEntry.label,
        lastActivityDate: isoDate(activity.latestActivityMs),
        personallyTouched: affinity.personallyTouched,
        affinitySignals: affinity.signals,
        touchedFileCount: affinity.touchedFileCount,
      });
      continue;
    }

    if (input.requirePersonalTier === true && !affinity.personallyTouched && affinity.priorMultiplier === undefined) {
      orgActive.push({ name: activity.name, fileCount: inWindowFiles.length });
      suppressed.push({
        entityId: activity.entityId,
        name: activity.name,
        stage: "org_tier",
        detail: `${inWindowFiles.length} in-window file(s) but the reader is not linked to this entity`,
      });
      continue;
    }

    const { score, breakdown } = scoreCandidate({
      activity,
      inWindowFiles,
      windowEndMs: input.windowEndMs,
      personallyTouched: affinity.personallyTouched,
      priorMultiplier: affinity.priorMultiplier,
    });
    scored.push({
      activity,
      reason: carriedEntry ? "carried_with_new_activity" : "new_activity_in_window",
      score,
      breakdown,
      inWindowFiles,
      carryAgeDays: 0,
      carriedLabel: carriedEntry?.label ?? null,
      lastActivityDate: isoDate(activity.latestActivityMs),
      personallyTouched: affinity.personallyTouched,
      affinitySignals: affinity.signals,
      touchedFileCount: affinity.touchedFileCount,
    });
  }

  scored.sort(compareCandidates);
  carryEligible.sort(compareCandidates);

  /**
   * Per-file fan-out cap: walking the scored list from the top, a candidate is
   * admitted only if at least one of its in-window evidence files has not
   * already promoted a higher-scoring entity in this section. One file can
   * therefore put at most one entity in a section on a given day.
   */
  const claimedFiles = new Map<string, string>();
  const admitted: EntityCandidate[] = [];
  for (const candidate of scored) {
    const unclaimed = candidate.inWindowFiles.filter((file) => !claimedFiles.has(file.fileId));
    if (unclaimed.length === 0) {
      const blocker = claimedFiles.get(candidate.inWindowFiles[0].fileId) ?? "";
      suppressed.push({
        entityId: candidate.activity.entityId,
        name: candidate.activity.name,
        stage: "fanout_cap",
        detail: `every evidence file already promoted another entity (first blocker: ${blocker})`,
      });
      continue;
    }
    for (const file of candidate.inWindowFiles) {
      if (!claimedFiles.has(file.fileId)) claimedFiles.set(file.fileId, candidate.activity.name);
    }
    admitted.push(candidate);
  }

  /**
   * Cap is a ceiling, never a floor: overflow and unclaimed carries are
   * suppressed rather than padded in to fill the section.
   */
  const items = admitted.slice(0, input.cap);
  for (const overflow of admitted.slice(input.cap)) {
    suppressed.push({
      entityId: overflow.activity.entityId,
      name: overflow.activity.name,
      stage: "over_cap",
      detail: `score ${overflow.score} did not make the top ${input.cap}`,
    });
  }
  for (const carry of carryEligible) {
    if (items.length >= input.cap) {
      suppressed.push({
        entityId: carry.activity.entityId,
        name: carry.activity.name,
        stage: "over_cap",
        detail: "carried item did not fit under the cap",
      });
      continue;
    }
    items.push(carry);
  }

  return {
    items,
    suppressed: suppressed.sort((a, b) => a.stage.localeCompare(b.stage) || a.entityId.localeCompare(b.entityId)),
    scoredCount: scored.length,
    claimedFileCount: claimedFiles.size,
    orgActive: orgActive.sort((a, b) => b.fileCount - a.fileCount || a.name.localeCompare(b.name)),
  };
}

const ORG_ACTIVE_NOTE_NAME_CAP = 5;

/**
 * One note naming the entities with real in-window activity that the reader
 * has no personal connection to (requirePersonalTier only). Naming them is
 * the point — a bare count is not actionable. Never rendered as items — these
 * sections surface the reader's own customers and projects, not the org feed.
 */
export function buildOrgActiveNote(orgActive: EntitySelection["orgActive"]): string | null {
  if (orgActive.length === 0) return null;
  const shown = orgActive
    .slice(0, ORG_ACTIVE_NOTE_NAME_CAP)
    .map((entry) => `${entry.name} (${entry.fileCount} file(s))`);
  const remainder = orgActive.length - shown.length;
  if (remainder > 0) shown.push(`+${remainder} more`);
  return `Also active this week, not linked to you: ${shown.join(", ")}.`;
}

const SECTION_DEFAULT_LABEL: Record<SectionKey, string> = {
  customer_updates: "warm",
  active_projects: "active",
  todos: "todo",
};

function sourceMix(files: EvidenceFile[]): string {
  const counts = new Map<string, number>();
  for (const file of files) counts.set(file.source, (counts.get(file.source) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([source, count]) => `${count} ${source}`)
    .join(", ");
}

/**
 * Deterministic stand-in for the model's prose. States the evidence that
 * earned the slot, so a reader can tell a real conversation from a name-drop
 * without opening anything.
 */
function summaryFor(candidate: EntityCandidate, evidence: EvidenceRef[]): string {
  if (candidate.reason === "carried_no_change") {
    const parts = [
      `No change since ${candidate.lastActivityDate}.`,
      "Carried one extra day; it drops tomorrow unless something new lands.",
    ];
    if (evidence.length > 0) {
      parts.push(`Last evidence: ${evidence.map((file) => `"${file.fileName}" (${file.date})`).join(", ")}.`);
    }
    return parts.join(" ");
  }
  const parts: string[] = [];
  parts.push(
    candidate.reason === "carried_with_new_activity"
      ? "Carried from the previous brief, with new activity."
      : "New activity since the previous brief.",
  );
  parts.push(
    `${candidate.inWindowFiles.length} new evidence file${candidate.inWindowFiles.length === 1 ? "" : "s"} (${sourceMix(candidate.inWindowFiles)}), ${candidate.activity.mentionCountInWindow} mention${candidate.activity.mentionCountInWindow === 1 ? "" : "s"}.`,
  );
  if (candidate.personallyTouched) {
    parts.push(`You are on this: ${candidate.affinitySignals.join(", ")}.`);
  }
  if (evidence.length > 0) {
    parts.push(`Latest evidence: ${evidence.map((file) => `"${file.fileName}" (${file.date})`).join(", ")}.`);
  }
  parts.push(`Signal score ${candidate.score}.`);
  return parts.join(" ");
}

export function buildEntitySectionItems(input: {
  sectionKey: SectionKey;
  candidates: EntityCandidate[];
  fileMeta: Map<string, FileMeta>;
}): BriefItem[] {
  return input.candidates.map((candidate, index) => {
    const files = candidate.reason === "carried_no_change" ? candidate.activity.evidenceFiles : candidate.inWindowFiles;
    const evidence: EvidenceRef[] = files.slice(0, 3).flatMap((entry) => {
      const meta = input.fileMeta.get(entry.fileId);
      if (!meta) return [];
      return [
        {
          fileId: entry.fileId,
          fileName: meta.fileName,
          source: meta.source,
          date: isoDate(entry.activityMs),
          providerUrl: meta.providerUrl,
        },
      ];
    });
    return {
      sectionKey: input.sectionKey,
      identityKind: "entity" as const,
      identityId: candidate.activity.entityId,
      title: candidate.activity.name,
      label: candidate.carriedLabel ?? SECTION_DEFAULT_LABEL[input.sectionKey],
      reason: candidate.reason,
      reasons: [candidate.reason],
      summary: summaryFor(candidate, evidence),
      actionLabel: input.sectionKey === "customer_updates" ? "Plan next step" : "Catch me up",
      actionPrompt: `Catch me up on ${candidate.activity.name} and suggest the next step.`,
      evidence,
      carryAgeDays: candidate.carryAgeDays,
      sortOrder: index,
      knowledgeRefs: {
        entityIds: [candidate.activity.entityId],
        fileIds: evidence.map((file) => file.fileId),
      },
      diagnostics: {
        sourceType: candidate.activity.sourceType,
        subtype: candidate.activity.subtype,
        status: candidate.activity.status,
        hotness: candidate.activity.hotness,
        latestActivityAt: new Date(candidate.activity.latestActivityMs).toISOString(),
        latestInWindowAt:
          candidate.activity.latestInWindowMs === null
            ? null
            : new Date(candidate.activity.latestInWindowMs).toISOString(),
        mentionCountInWindow: candidate.activity.mentionCountInWindow,
        mentionCountEvidenceWindow: candidate.activity.mentionCountEvidenceWindow,
        evidenceFileCount: candidate.activity.evidenceFiles.length,
        inWindowEvidenceFileCount: candidate.inWindowFiles.length,
        visibleEvidenceFileCount: evidence.length,
        personallyTouched: candidate.personallyTouched,
        affinitySignals: candidate.affinitySignals,
        touchedFileCount: candidate.touchedFileCount,
        score: candidate.score,
        scoreBreakdown: candidate.breakdown,
        lastActivityDate: candidate.lastActivityDate,
      },
    };
  });
}
