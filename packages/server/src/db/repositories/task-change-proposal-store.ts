import { createHash, randomUUID } from "node:crypto";
import type { Kysely, Selectable, Transaction } from "kysely";
import type {
  DB,
  TaskChangeProposalEvidenceKind,
  TaskChangeProposalField,
  TaskChangeProposalFieldsTable,
  TaskChangeProposalsTable,
} from "../schema";

export const TASK_CHANGE_PROPOSAL_MAX_FIELDS = 3;
export const TASK_CHANGE_PROPOSAL_MAX_EVIDENCE = 20;
export const TASK_CHANGE_PROPOSAL_EVIDENCE_RESPONSE_LIMIT = 5;
export const TASK_CHANGE_PROPOSAL_MAX_RATIONALE_CHARS_PER_FIELD = 1000;
export const TASK_CHANGE_PROPOSAL_MAX_RATIONALE_CHARS_TOTAL = 3000;
export const TASK_CHANGE_PROPOSAL_HYDRATION_LIMIT = 100;
export const TASK_CHANGE_PROPOSAL_ATTENTION_CANDIDATE_LIMIT = 101;
export const TASK_TITLE_MAX_CHARS = 240;

export type TaskChangeProposalScalar = string | null;

export interface TaskChangeProposalEvidenceInput {
  kind: TaskChangeProposalEvidenceKind;
  refId: string;
}

export interface TaskChangeProposalFieldInput {
  field: TaskChangeProposalField;
  observedRevision: number;
  baseValue: TaskChangeProposalScalar;
  proposedValue: TaskChangeProposalScalar;
  rationale: string;
  sourceOccurredAt: string;
  originAgentOutputId: string | null;
  evidence: TaskChangeProposalEvidenceInput[];
}

export interface CreateOrRebaseTaskChangeProposalInput {
  taskId: string;
  currentValues: Record<TaskChangeProposalField, TaskChangeProposalScalar>;
  fields: TaskChangeProposalFieldInput[];
  now: string;
}

export interface TaskChangeProposalCollisionTestHook {
  beforeConditionalWrite: (trx: Kysely<DB> | Transaction<DB>, predecessorId: string | null) => Promise<void>;
}

export type CreateOrRebaseTaskChangeProposalResult =
  | { status: "created"; proposalId: string }
  | { status: "reused"; proposalId: string }
  | { status: "suppressed"; proposalId: string };

export class TaskChangeProposalInputError extends Error {
  constructor(readonly code: "invalid_fields" | "insufficient_evidence" | "payload_too_large" | "ordering_conflict") {
    super(code);
  }
}

export interface TaskChangeProposalBundleField {
  field: TaskChangeProposalField;
  observedRevision: number;
  baseValue: TaskChangeProposalScalar;
  proposedValue: TaskChangeProposalScalar;
  rationale: string;
  sourceOccurredAt: string;
  originAgentOutputId: string | null;
  evidence: TaskChangeProposalEvidenceInput[];
}

export interface TaskChangeProposalBundle {
  proposal: Selectable<TaskChangeProposalsTable>;
  fields: TaskChangeProposalBundleField[];
}

export async function createOrRebaseTaskChangeProposal(
  trx: Kysely<DB> | Transaction<DB>,
  input: CreateOrRebaseTaskChangeProposalInput,
  collisionTestHook?: TaskChangeProposalCollisionTestHook,
  attempt = 0,
): Promise<CreateOrRebaseTaskChangeProposalResult> {
  const incoming = normalizeInputFields(input.fields);
  const pending = await loadPendingTaskChangeProposalBundle(trx, input.taskId);
  const carried = pending
    ? pending.fields.filter(
        (field) =>
          input.currentValues[field.field] === field.baseValue &&
          !incoming.some((candidate) => candidate.field === field.field),
      )
    : [];
  const overlap = pending
    ? incoming.map((field) => {
        const prior = pending.fields.find((candidate) => candidate.field === field.field);
        if (!prior || input.currentValues[field.field] !== prior.baseValue) return field;
        const winner = incomingWins(field, prior);
        if (winner === null) throw new TaskChangeProposalInputError("ordering_conflict");
        return winner ? field : prior;
      })
    : incoming;
  const fields = [...carried, ...overlap].sort((left, right) => left.field.localeCompare(right.field));
  if (fields.length === 0) throw new TaskChangeProposalInputError("invalid_fields");
  const fingerprint = logicalFingerprint(input.taskId, fields);
  if (pending?.proposal.logical_fingerprint === fingerprint) {
    return { status: "reused", proposalId: pending.proposal.id };
  }

  const rejected = await trx
    .selectFrom("task_change_proposals")
    .select("id")
    .where("task_id", "=", input.taskId)
    .where("state", "=", "rejected")
    .where("logical_fingerprint", "=", fingerprint)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .executeTakeFirst();
  if (rejected) return { status: "suppressed", proposalId: rejected.id };

  const proposalId = randomUUID();
  const predecessorId = pending?.proposal.id ?? null;
  if (attempt === 0) {
    await collisionTestHook?.beforeConditionalWrite(trx, predecessorId);
  }
  if (predecessorId) {
    const superseded = await trx
      .updateTable("task_change_proposals")
      .set({ state: "superseded", updated_at: input.now })
      .where("id", "=", predecessorId)
      .where("state", "=", "pending")
      .executeTakeFirst();
    if (Number(superseded.numUpdatedRows ?? 0) !== 1) {
      if (attempt === 0) return createOrRebaseTaskChangeProposal(trx, input, undefined, 1);
      throw new TaskChangeProposalInputError("ordering_conflict");
    }
  }

  const inserted = await trx
    .insertInto("task_change_proposals")
    .values({
      id: proposalId,
      task_id: input.taskId,
      state: "pending",
      logical_fingerprint: fingerprint,
      dedupe_key: proposalVersionKey(input.taskId, predecessorId, fingerprint),
      supersedes_proposal_id: predecessorId,
      reviewed_at: null,
      reviewed_by_user_id: null,
      review_surface: null,
      created_at: input.now,
      updated_at: input.now,
    })
    .onConflict((conflict) => conflict.doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!inserted) {
    if (!predecessorId && attempt === 0) return createOrRebaseTaskChangeProposal(trx, input, undefined, 1);
    throw new TaskChangeProposalInputError("ordering_conflict");
  }
  await trx
    .insertInto("task_change_proposal_fields")
    .values(
      fields.map((field) => ({
        proposal_id: proposalId,
        field: field.field,
        observed_revision: field.observedRevision,
        base_value_json: JSON.stringify(field.baseValue),
        proposed_value_json: JSON.stringify(field.proposedValue),
        rationale: field.rationale,
        source_occurred_at: field.sourceOccurredAt,
        origin_agent_output_id: field.originAgentOutputId,
      })),
    )
    .execute();
  await trx
    .insertInto("task_change_proposal_evidence")
    .values(
      fields.flatMap((field) =>
        field.evidence.map((evidence) => ({
          proposal_id: proposalId,
          field: field.field,
          kind: evidence.kind,
          ref_id: evidence.refId,
        })),
      ),
    )
    .execute();
  return { status: "created", proposalId };
}

export async function loadTaskChangeProposalBundle(
  db: Kysely<DB> | Transaction<DB>,
  proposalId: string,
): Promise<TaskChangeProposalBundle | null> {
  const proposal = await db
    .selectFrom("task_change_proposals")
    .selectAll()
    .where("id", "=", proposalId)
    .executeTakeFirst();
  if (!proposal) return null;
  const fields = await loadBundleFields(db, [proposalId]);
  return { proposal, fields: fields.get(proposalId) ?? [] };
}

export async function loadPendingTaskChangeProposalBundle(
  db: Kysely<DB> | Transaction<DB>,
  taskId: string,
): Promise<TaskChangeProposalBundle | null> {
  const proposal = await db
    .selectFrom("task_change_proposals")
    .selectAll()
    .where("task_id", "=", taskId)
    .where("state", "=", "pending")
    .executeTakeFirst();
  if (!proposal) return null;
  const fields = await loadBundleFields(db, [proposal.id]);
  return { proposal, fields: fields.get(proposal.id) ?? [] };
}

export async function loadPendingTaskChangeProposalBundles(
  db: Kysely<DB> | Transaction<DB>,
  taskIds: string[],
): Promise<Map<string, TaskChangeProposalBundle>> {
  const ids = [...new Set(taskIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  if (ids.length > TASK_CHANGE_PROPOSAL_HYDRATION_LIMIT) {
    throw new TaskChangeProposalInputError("payload_too_large");
  }
  const proposals = await db
    .selectFrom("task_change_proposals")
    .selectAll()
    .where("task_id", "in", ids)
    .where("state", "=", "pending")
    .limit(TASK_CHANGE_PROPOSAL_HYDRATION_LIMIT)
    .execute();
  const fields = await loadBundleFields(
    db,
    proposals.map((proposal) => proposal.id),
  );
  return new Map(proposals.map((proposal) => [proposal.task_id, { proposal, fields: fields.get(proposal.id) ?? [] }]));
}

export async function supersedePendingTaskChangeProposal(
  trx: Transaction<DB>,
  taskId: string,
  now: string,
): Promise<string | null> {
  const pending = await trx
    .selectFrom("task_change_proposals")
    .select("id")
    .where("task_id", "=", taskId)
    .where("state", "=", "pending")
    .executeTakeFirst();
  if (!pending) return null;
  const result = await trx
    .updateTable("task_change_proposals")
    .set({ state: "superseded", updated_at: now })
    .where("id", "=", pending.id)
    .where("state", "=", "pending")
    .executeTakeFirst();
  return Number(result.numUpdatedRows ?? 0) === 1 ? pending.id : null;
}

export async function reconcileNonActionableTaskChangeProposals(
  db: Kysely<DB>,
  input: { now: string; limit?: number },
): Promise<{ superseded: number; partial: boolean }> {
  const limit = input.limit ?? TASK_CHANGE_PROPOSAL_HYDRATION_LIMIT;
  const rows = await db
    .selectFrom("task_change_proposals as proposal")
    .innerJoin("tasks as task", "task.id", "proposal.task_id")
    .select(["proposal.id", "proposal.task_id"])
    .where("proposal.state", "=", "pending")
    .where((eb) =>
      eb.or([
        eb("task.valid_to", "is not", null),
        eb("task.status_authority", "!=", "local"),
        eb("task.provenance", "not in", ["brief", "summary"]),
        eb("task.status", "not in", ["open", "in_progress"]),
      ]),
    )
    .orderBy("proposal.created_at")
    .orderBy("proposal.id")
    .limit(limit + 1)
    .execute();
  const selected = rows.slice(0, limit);
  if (selected.length === 0) return { superseded: 0, partial: rows.length > limit };
  const superseded = await db.transaction().execute(async (trx) => {
    let count = 0;
    for (const row of selected) {
      const result = await trx
        .updateTable("task_change_proposals")
        .set({ state: "superseded", updated_at: input.now })
        .where("id", "=", row.id)
        .where("state", "=", "pending")
        .executeTakeFirst();
      count += Number(result.numUpdatedRows ?? 0);
    }
    return count;
  });
  return { superseded, partial: rows.length > limit };
}

async function loadBundleFields(
  db: Kysely<DB> | Transaction<DB>,
  proposalIds: string[],
): Promise<Map<string, TaskChangeProposalBundleField[]>> {
  if (proposalIds.length === 0) return new Map();
  const fieldRows = await db
    .selectFrom("task_change_proposal_fields")
    .selectAll()
    .where("proposal_id", "in", proposalIds)
    .orderBy("field")
    .execute();
  const evidenceRows = await db
    .selectFrom("task_change_proposal_evidence")
    .selectAll()
    .where("proposal_id", "in", proposalIds)
    .orderBy("field")
    .orderBy("kind")
    .orderBy("ref_id")
    .execute();
  const fields = new Map<string, TaskChangeProposalBundleField[]>();
  for (const row of fieldRows) {
    const entries = fields.get(row.proposal_id) ?? [];
    entries.push({
      field: row.field,
      observedRevision: row.observed_revision,
      baseValue: parseScalar(row, "base_value_json"),
      proposedValue: parseScalar(row, "proposed_value_json"),
      rationale: row.rationale,
      sourceOccurredAt: row.source_occurred_at,
      originAgentOutputId: row.origin_agent_output_id,
      evidence: evidenceRows
        .filter((evidence) => evidence.proposal_id === row.proposal_id && evidence.field === row.field)
        .map((evidence) => ({ kind: evidence.kind, refId: evidence.ref_id })),
    });
    fields.set(row.proposal_id, entries);
  }
  return fields;
}

function normalizeInputFields(fields: TaskChangeProposalFieldInput[]): TaskChangeProposalBundleField[] {
  if (fields.length === 0 || fields.length > TASK_CHANGE_PROPOSAL_MAX_FIELDS) {
    throw new TaskChangeProposalInputError("invalid_fields");
  }
  const normalized = fields
    .map((field) => ({
      field: field.field,
      observedRevision: field.observedRevision,
      baseValue: field.baseValue,
      proposedValue: field.proposedValue,
      rationale: field.rationale.trim(),
      sourceOccurredAt: field.sourceOccurredAt,
      originAgentOutputId: field.originAgentOutputId,
      evidence: normalizeEvidence(field.evidence),
    }))
    .filter((field) => field.baseValue !== field.proposedValue);
  if (new Set(normalized.map((field) => field.field)).size !== normalized.length) {
    throw new TaskChangeProposalInputError("invalid_fields");
  }
  if (
    normalized.some(
      (field) =>
        !Number.isSafeInteger(field.observedRevision) ||
        field.observedRevision < 0 ||
        !isValidTaskChangeProposalFieldValue(field.field, field.baseValue, true) ||
        !isValidTaskChangeProposalFieldValue(field.field, field.proposedValue, false),
    )
  ) {
    throw new TaskChangeProposalInputError("invalid_fields");
  }
  if (normalized.some((field) => field.evidence.length === 0)) {
    throw new TaskChangeProposalInputError("insufficient_evidence");
  }
  const evidenceCount = normalized.reduce((count, field) => count + field.evidence.length, 0);
  const rationaleTotal = normalized.reduce((count, field) => count + [...field.rationale].length, 0);
  if (
    evidenceCount > TASK_CHANGE_PROPOSAL_MAX_EVIDENCE ||
    rationaleTotal > TASK_CHANGE_PROPOSAL_MAX_RATIONALE_CHARS_TOTAL ||
    normalized.some(
      (field) => !field.rationale || [...field.rationale].length > TASK_CHANGE_PROPOSAL_MAX_RATIONALE_CHARS_PER_FIELD,
    )
  ) {
    throw new TaskChangeProposalInputError("payload_too_large");
  }
  return normalized.sort((left, right) => left.field.localeCompare(right.field));
}

export function isValidTaskChangeProposalFieldValue(
  field: TaskChangeProposalField,
  value: TaskChangeProposalScalar,
  base: boolean,
): boolean {
  if (field === "title") {
    return typeof value === "string" && Boolean(value.trim()) && [...value].length <= TASK_TITLE_MAX_CHARS;
  }
  if (field === "priority") {
    if (value === null) return true;
    return typeof value === "string" && (base || value === "high" || value === "medium" || value === "low");
  }
  if (value === null) return true;
  return typeof value === "string" && isValidDateOnly(value);
}

function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function normalizeEvidence(evidence: TaskChangeProposalEvidenceInput[]): TaskChangeProposalEvidenceInput[] {
  return [
    ...new Map(
      evidence
        .filter((entry) => entry.refId.trim())
        .map((entry) => [`${entry.kind}\u001f${entry.refId.trim()}`, { kind: entry.kind, refId: entry.refId.trim() }]),
    ).values(),
  ].sort((left, right) => `${left.kind}\u001f${left.refId}`.localeCompare(`${right.kind}\u001f${right.refId}`));
}

function incomingWins(
  incoming: TaskChangeProposalBundleField,
  existing: TaskChangeProposalBundleField,
): boolean | null {
  if (incoming.sourceOccurredAt !== existing.sourceOccurredAt) {
    return incoming.sourceOccurredAt > existing.sourceOccurredAt;
  }
  if (!incoming.originAgentOutputId || !existing.originAgentOutputId) {
    return logicalFieldIdentity(incoming) === logicalFieldIdentity(existing) ? false : null;
  }
  if (incoming.originAgentOutputId === existing.originAgentOutputId) {
    return logicalFieldIdentity(incoming) === logicalFieldIdentity(existing) ? false : null;
  }
  return incoming.originAgentOutputId > existing.originAgentOutputId;
}

function logicalFieldIdentity(field: TaskChangeProposalBundleField): string {
  return JSON.stringify({
    field: field.field,
    baseValue: field.baseValue,
    proposedValue: field.proposedValue,
    evidence: field.evidence,
  });
}

function logicalFingerprint(taskId: string, fields: TaskChangeProposalBundleField[]): string {
  const logical = fields.map((field) => ({
    field: field.field,
    baseValue: field.baseValue,
    proposedValue: field.proposedValue,
    evidence: field.evidence.map((entry) => [entry.kind, entry.refId]),
  }));
  return createHash("sha256")
    .update(JSON.stringify([taskId, logical]))
    .digest("hex");
}

function proposalVersionKey(taskId: string, predecessorId: string | null, fingerprint: string): string {
  return createHash("sha256")
    .update(JSON.stringify([taskId, predecessorId ?? "root", fingerprint]))
    .digest("hex");
}

function parseScalar(
  row: Selectable<TaskChangeProposalFieldsTable>,
  field: "base_value_json" | "proposed_value_json",
): TaskChangeProposalScalar {
  const value: unknown = JSON.parse(row[field]);
  if (value === null || typeof value === "string") return value;
  throw new Error(`Invalid task change proposal scalar in ${field}`);
}
