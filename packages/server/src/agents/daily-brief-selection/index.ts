/**
 * Deterministic Daily Brief selection engine (SKE-287).
 *
 * Consumed by the daily_brief agent definition: buildDailyBriefSkeleton in
 * agents/definitions/daily-brief.ts composes window, evidence, affinity,
 * reader signals, and selection into the customer_updates / active_projects /
 * todos skeleton the model formats.
 */
export type { AffinitySignal, EntityAffinity, ReaderAffinity } from "./affinity";
export { entityAffinity, loadReaderAffinity } from "./affinity";

export type {
  AffinityLookup,
  EntityCandidate,
  EntitySelection,
  EntitySelectionReason,
  ScoreBreakdown,
  Suppression,
  SuppressionStage,
} from "./entity-selection";
export {
  AFFINITY_MULTIPLIER,
  buildEntitySectionItems,
  buildOrgActiveNote,
  DEFAULT_EVIDENCE_TYPE_WEIGHT,
  EVIDENCE_TYPE_WEIGHT,
  isLinearNameDrop,
  MAX_CARRY_EXTRA_DAYS,
  scoreCandidate,
  selectEntities,
  weightForSource,
} from "./entity-selection";

export type { EntityActivity, EvidenceFile, FileMeta } from "./evidence";
export {
  accumulateEntityActivity,
  CUSTOMER_INTERACTION_RULES,
  ENTITY_SECTION_SOURCE_TYPES,
  EVIDENCE_WINDOW_DAYS,
  loadFileMeta,
  loadToolShadowEntityIds,
  loadTwoWayGmailFileIds,
  MentionLoader,
  PROJECT_WORK_RULES,
  restrictEvidenceSources,
} from "./evidence";

export type { ReaderSignals } from "./reader-signals";
export { loadCorroboratedPriorEntityIds, loadReaderSignals, PRIOR_MULTIPLIER } from "./reader-signals";

export type { BucketedTodo, BucketingResult, ComposedTodos, TodoBucket, TodoTaskRow } from "./todos";
export { bucketTodoTasks, buildStaleDigestNotes, composeTodos } from "./todos";

export type { BriefItem, CarriedEntity, EvidenceRef, SectionKey, TodoLane } from "./types";

export type { BriefWindow, BriefWindowSource, PreviousBriefAnchor } from "./window";
export { computeBriefWindow, resolveBriefWindow } from "./window";

export { filterDirectlyAccessibleFileIds } from "./visibility";
