import { randomUUID } from "node:crypto";
import type { Kysely, Selectable, Transaction } from "kysely";
import { sql } from "kysely";
import { normalizeName } from "../../connectors/name-normalize";
import type { DB, TaskActivitySurface, TaskProtectedField, TasksTable } from "../schema";
import { createTaskActivityRepository } from "./task-activity";
import {
  type TaskChangeProposalEvidenceInput,
  TaskChangeProposalInputError,
  createOrRebaseTaskChangeProposal,
  supersedePendingTaskChangeProposal,
} from "./task-change-proposal-store";
import type { TaskStatus } from "./tasks";

export interface HumanTaskChanges {
  title?: string;
  priority?: "high" | "medium" | "low" | null;
  dueAt?: string | null;
  status?: TaskStatus;
}

export interface HumanTaskMutationInput {
  taskId: string;
  userId: string;
  assigneeEntityIds?: string[];
  canEditAllLocalTasks?: boolean;
  expectedRevision?: number;
  requiredCurrentValues?: Partial<{
    title: string;
    priority: string | null;
    dueAt: string | null;
  }>;
  requireActionable?: boolean;
  changes: HumanTaskChanges;
  surface: TaskActivitySurface;
  mutationId?: string;
  now?: string;
}

export type HumanTaskMutationResult =
  | { status: "unchanged"; task: Selectable<TasksTable> }
  | { status: "applied"; task: Selectable<TasksTable> }
  | { status: "conflict"; task: Selectable<TasksTable> }
  | { status: "not_editable" };

export interface AgentTaskChanges {
  title?: string;
  priority?: string | null;
  dueAt?: string | null;
  parentEntityId?: string | null;
  assigneeEntityId?: string | null;
  assigneeName?: string | null;
  proposedAssigneeName?: string | null;
}

export interface AgentTaskMutationInput {
  taskId: string;
  userId: string;
  authorizedAssigneeEntityIds?: string[];
  observedRevision: number;
  observedValues: Record<keyof AgentTaskChanges, string | null>;
  changes: AgentTaskChanges;
  actorKey: string;
  surface: TaskActivitySurface;
  originAgentOutputId: string | null;
  sourceOccurredAt: string;
  mutationId: string;
  rationale: Partial<Record<keyof AgentTaskChanges, string>>;
  evidence: TaskChangeProposalEvidenceInput[];
  now: string;
}

export type AgentTaskMutationResult =
  | { status: "unchanged"; task: Selectable<TasksTable> }
  | { status: "applied"; task: Selectable<TasksTable> }
  | { status: "applied_with_proposal"; task: Selectable<TasksTable>; proposalId: string }
  | { status: "proposal_only"; task: Selectable<TasksTable>; proposalId: string }
  | { status: "conflict"; task: Selectable<TasksTable> }
  | { status: "insufficient_evidence"; task: Selectable<TasksTable> }
  | { status: "not_editable" };

export function createLocalTaskMutationPolicy(db: Kysely<DB>) {
  return {
    mutateHumanTask(input: HumanTaskMutationInput): Promise<HumanTaskMutationResult> {
      return db.transaction().execute((trx) => mutateHumanTaskInTransaction(trx, input));
    },
    async mutateAgentTask(input: AgentTaskMutationInput): Promise<AgentTaskMutationResult> {
      try {
        return await db.transaction().execute((trx) => mutateAgentTaskInTransaction(trx, input));
      } catch (error) {
        if (error instanceof AgentTaskMutationAbort) return error.result;
        throw error;
      }
    },
  };
}

class AgentTaskMutationAbort extends Error {
  constructor(readonly result: Extract<AgentTaskMutationResult, { status: "conflict" | "insufficient_evidence" }>) {
    super(result.status);
  }
}

export async function mutateHumanTaskInTransaction(
  trx: Transaction<DB>,
  input: HumanTaskMutationInput,
): Promise<HumanTaskMutationResult> {
  const existing = await trx
    .selectFrom("tasks")
    .selectAll()
    .where("id", "=", input.taskId)
    .where("valid_to", "is", null)
    .executeTakeFirst();
  if (!existing || !canHumanEditLocalTask(existing, input)) return { status: "not_editable" };

  const changes = logicalChanges(existing, input.changes);
  if (Object.keys(changes).length === 0) return { status: "unchanged", task: existing };
  if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
    return { status: "conflict", task: existing };
  }
  if (!matchesRequiredCurrentValues(existing, input.requiredCurrentValues)) {
    return { status: "conflict", task: existing };
  }

  const now = mutationTime(existing, input.now);
  const values = taskUpdateValues(existing, input.changes, now);
  let update = trx
    .updateTable("tasks")
    .set({
      ...values,
      revision: sql<number>`revision + 1`,
      updated_at: now,
    })
    .where("id", "=", input.taskId)
    .where("valid_to", "is", null)
    .where("status_authority", "=", "local")
    .where("provenance", "in", ["brief", "summary"]);
  if (input.requireActionable) {
    update = update.where("status", "in", ["open", "in_progress"]);
  }
  if (input.requiredCurrentValues) {
    if (Object.hasOwn(input.requiredCurrentValues, "title")) {
      update = update.where("title", "=", input.requiredCurrentValues.title as string);
    }
    if (Object.hasOwn(input.requiredCurrentValues, "priority")) {
      update =
        input.requiredCurrentValues.priority === null
          ? update.where("priority", "is", null)
          : update.where("priority", "=", input.requiredCurrentValues.priority as string);
    }
    if (Object.hasOwn(input.requiredCurrentValues, "dueAt")) {
      update =
        input.requiredCurrentValues.dueAt === null
          ? update.where("due_at", "is", null)
          : update.where("due_at", "=", input.requiredCurrentValues.dueAt as string);
    }
  } else {
    update = update.where("revision", "=", existing.revision);
  }
  if (input.canEditAllLocalTasks !== true) {
    const assigneeEntityIds = [...new Set(input.assigneeEntityIds ?? [])].filter(Boolean);
    update = update.where((eb) =>
      eb.or([
        eb("created_by_user_id", "=", input.userId),
        ...(assigneeEntityIds.length > 0 ? [eb("assignee_entity_id", "in", assigneeEntityIds)] : []),
      ]),
    );
  }
  const updated = await update.executeTakeFirst();
  if (Number(updated.numUpdatedRows ?? 0) === 0) {
    const current = await trx
      .selectFrom("tasks")
      .selectAll()
      .where("id", "=", input.taskId)
      .where("valid_to", "is", null)
      .executeTakeFirst();
    if (!current || !canHumanEditLocalTask(current, input)) return { status: "not_editable" };
    if (Object.keys(logicalChanges(current, input.changes)).length === 0) {
      return { status: "unchanged", task: current };
    }
    return { status: "conflict", task: current };
  }

  const eventKind = Object.keys(changes).length === 1 && changes.status ? "status_changed" : "fields_changed";
  const activity = await createTaskActivityRepository(trx).append({
    taskId: existing.id,
    eventKind,
    actorType: "user",
    actorUserId: input.userId,
    surface: input.surface,
    changes,
    identityParts: [existing.id, input.mutationId ?? randomUUID()],
    occurredAt: now,
  });
  const protectedFields = Object.keys(changes).map(logicalFieldToProtectedField);
  for (const field of protectedFields) {
    await trx
      .insertInto("task_field_protections")
      .values({
        task_id: existing.id,
        field,
        protected_by_user_id: input.userId,
        activity_event_id: activity.id,
        protected_at: now,
      })
      .onConflict((oc) =>
        oc.columns(["task_id", "field"]).doUpdateSet({
          protected_by_user_id: input.userId,
          activity_event_id: activity.id,
          protected_at: now,
        }),
      )
      .execute();
  }
  const proposalBaseChanged = protectedFields.some((field) => field !== "status");
  if (proposalBaseChanged || input.changes.status === "done" || input.changes.status === "dropped") {
    await supersedePendingTaskChangeProposal(trx, existing.id, now);
  }

  const task = await trx.selectFrom("tasks").selectAll().where("id", "=", existing.id).executeTakeFirstOrThrow();
  return { status: "applied", task };
}

export async function mutateAgentTaskInTransaction(
  trx: Transaction<DB>,
  input: AgentTaskMutationInput,
): Promise<AgentTaskMutationResult> {
  const existing = await trx
    .selectFrom("tasks")
    .selectAll()
    .where("id", "=", input.taskId)
    .where("valid_to", "is", null)
    .executeTakeFirst();
  if (
    !existing ||
    existing.status_authority !== "local" ||
    (existing.provenance !== "brief" && existing.provenance !== "summary") ||
    (existing.status !== "open" && existing.status !== "in_progress") ||
    (existing.created_by_user_id !== input.userId &&
      (!existing.assignee_entity_id || !input.authorizedAssigneeEntityIds?.includes(existing.assignee_entity_id)))
  ) {
    return { status: "not_editable" };
  }

  const protections = new Set(
    (
      await trx
        .selectFrom("task_field_protections")
        .select("field")
        .where("task_id", "=", existing.id)
        .where("field", "in", ["title", "priority", "due_at"])
        .execute()
    ).map((row) => row.field),
  );
  const currentValues = {
    title: existing.title,
    priority: existing.priority,
    dueAt: existing.due_at,
    parentEntityId: existing.parent_entity_id,
    assigneeEntityId: existing.assignee_entity_id,
    assigneeName: existing.assignee_name,
    proposedAssigneeName: existing.proposed_assignee_name,
  };
  const direct: AgentTaskChanges = {};
  const blocked: Array<{
    field: "title" | "priority" | "due_at";
    baseValue: string | null;
    proposedValue: string | null;
    rationale: string;
  }> = [];
  for (const field of [
    "title",
    "priority",
    "dueAt",
    "parentEntityId",
    "assigneeEntityId",
    "assigneeName",
    "proposedAssigneeName",
  ] as const) {
    if (!Object.hasOwn(input.changes, field)) continue;
    const proposed = input.changes[field] ?? null;
    const current = currentValues[field];
    if (proposed === current) continue;
    const protectedField =
      field === "title" || field === "priority" || field === "dueAt" ? logicalFieldToProtectedField(field) : null;
    if (current !== input.observedValues[field]) return { status: "conflict", task: existing };
    if (protectedField && protections.has(protectedField)) {
      blocked.push({
        field: protectedField as "title" | "priority" | "due_at",
        baseValue: current,
        proposedValue: proposed,
        rationale: input.rationale[field] ?? "",
      });
      continue;
    }
    Object.assign(direct, { [field]: proposed });
  }
  if (Object.keys(direct).length === 0 && blocked.length === 0) {
    return { status: "unchanged", task: existing };
  }

  if (Object.keys(direct).length > 0) {
    const values = {
      ...(direct.title !== undefined ? { title: direct.title, normalized_title: normalizeName(direct.title) } : {}),
      ...(Object.hasOwn(direct, "priority") ? { priority: direct.priority ?? null } : {}),
      ...(Object.hasOwn(direct, "dueAt") ? { due_at: direct.dueAt ?? null } : {}),
      ...(Object.hasOwn(direct, "parentEntityId") ? { parent_entity_id: direct.parentEntityId ?? null } : {}),
      ...(Object.hasOwn(direct, "assigneeEntityId") ? { assignee_entity_id: direct.assigneeEntityId ?? null } : {}),
      ...(Object.hasOwn(direct, "assigneeName") ? { assignee_name: direct.assigneeName ?? null } : {}),
      ...(Object.hasOwn(direct, "proposedAssigneeName")
        ? { proposed_assignee_name: direct.proposedAssigneeName ?? null }
        : {}),
      revision: sql<number>`revision + 1`,
      updated_at: input.now,
    };
    const updated = await trx
      .updateTable("tasks")
      .set(values)
      .where("id", "=", existing.id)
      .where("revision", "=", existing.revision)
      .where("valid_to", "is", null)
      .where("status", "in", ["open", "in_progress"])
      .where("status_authority", "=", "local")
      .where("provenance", "in", ["brief", "summary"])
      .executeTakeFirst();
    if (Number(updated.numUpdatedRows ?? 0) !== 1) {
      const current = await trx.selectFrom("tasks").selectAll().where("id", "=", existing.id).executeTakeFirstOrThrow();
      return { status: "conflict", task: current };
    }
    await createTaskActivityRepository(trx).append({
      taskId: existing.id,
      eventKind: "fields_changed",
      actorType: "agent",
      actorKey: input.actorKey,
      surface: input.surface,
      sourceAgentOutputId: input.originAgentOutputId,
      changes: agentTaskFieldChanges(existing, direct),
      identityParts: [existing.id, input.mutationId],
      occurredAt: input.now,
    });
  }

  let proposalId: string | null = null;
  if (blocked.length > 0) {
    try {
      const proposal = await createOrRebaseTaskChangeProposal(trx, {
        taskId: existing.id,
        currentValues: {
          title: direct.title ?? existing.title,
          priority: Object.hasOwn(direct, "priority") ? (direct.priority ?? null) : existing.priority,
          due_at: Object.hasOwn(direct, "dueAt") ? (direct.dueAt ?? null) : existing.due_at,
        },
        fields: blocked.map((field) => ({
          field: field.field,
          observedRevision: input.observedRevision,
          baseValue: field.baseValue,
          proposedValue: field.proposedValue,
          rationale: field.rationale,
          sourceOccurredAt: input.sourceOccurredAt,
          originAgentOutputId: input.originAgentOutputId,
          evidence: input.evidence,
        })),
        now: input.now,
      });
      if (proposal.status !== "suppressed") proposalId = proposal.proposalId;
    } catch (error) {
      if (error instanceof TaskChangeProposalInputError && error.code === "insufficient_evidence") {
        const task = await trx.selectFrom("tasks").selectAll().where("id", "=", existing.id).executeTakeFirstOrThrow();
        throw new AgentTaskMutationAbort({ status: "insufficient_evidence", task });
      }
      if (error instanceof TaskChangeProposalInputError && error.code === "ordering_conflict") {
        const task = await trx.selectFrom("tasks").selectAll().where("id", "=", existing.id).executeTakeFirstOrThrow();
        throw new AgentTaskMutationAbort({ status: "conflict", task });
      }
      throw error;
    }
  }

  const task = await trx.selectFrom("tasks").selectAll().where("id", "=", existing.id).executeTakeFirstOrThrow();
  if (proposalId && Object.keys(direct).length > 0) {
    return { status: "applied_with_proposal", task, proposalId };
  }
  if (proposalId) return { status: "proposal_only", task, proposalId };
  return Object.keys(direct).length > 0 ? { status: "applied", task } : { status: "unchanged", task };
}

function canHumanEditLocalTask(
  task: Selectable<TasksTable>,
  input: Pick<HumanTaskMutationInput, "userId" | "assigneeEntityIds" | "canEditAllLocalTasks">,
): boolean {
  if (task.status_authority !== "local" || (task.provenance !== "brief" && task.provenance !== "summary")) {
    return false;
  }
  if (input.canEditAllLocalTasks === true) return true;
  if (task.created_by_user_id === input.userId) return true;
  return Boolean(task.assignee_entity_id && input.assigneeEntityIds?.includes(task.assignee_entity_id));
}

function matchesRequiredCurrentValues(
  task: Selectable<TasksTable>,
  required: HumanTaskMutationInput["requiredCurrentValues"],
): boolean {
  if (!required) return true;
  if (Object.hasOwn(required, "title") && task.title !== required.title) return false;
  if (Object.hasOwn(required, "priority") && task.priority !== required.priority) return false;
  if (Object.hasOwn(required, "dueAt") && task.due_at !== required.dueAt) return false;
  return true;
}

function logicalChanges(task: Selectable<TasksTable>, requested: HumanTaskChanges) {
  const entries: Array<[string, { before: unknown; after: unknown }]> = [];
  if (requested.title !== undefined && requested.title !== task.title) {
    entries.push(["title", { before: task.title, after: requested.title }]);
  }
  if (Object.hasOwn(requested, "priority") && requested.priority !== task.priority) {
    entries.push(["priority", { before: task.priority, after: requested.priority }]);
  }
  if (Object.hasOwn(requested, "dueAt") && requested.dueAt !== task.due_at) {
    entries.push(["dueAt", { before: task.due_at, after: requested.dueAt }]);
  }
  if (requested.status !== undefined && requested.status !== task.status) {
    entries.push(["status", { before: task.status, after: requested.status }]);
  }
  return Object.fromEntries(entries);
}

function taskUpdateValues(task: Selectable<TasksTable>, changes: HumanTaskChanges, now: string) {
  const values: Partial<{
    title: string;
    normalized_title: string;
    priority: string | null;
    due_at: string | null;
    status: TaskStatus;
    status_raw: TaskStatus;
    status_authority: "local";
    status_changed_at: string;
    completed_at: string | null;
  }> = {};
  if (changes.title !== undefined) {
    values.title = changes.title;
    values.normalized_title = normalizeName(changes.title);
  }
  if (Object.hasOwn(changes, "priority")) values.priority = changes.priority ?? null;
  if (Object.hasOwn(changes, "dueAt")) values.due_at = changes.dueAt ?? null;
  if (changes.status !== undefined && changes.status !== task.status) {
    values.status = changes.status;
    values.status_raw = changes.status;
    values.status_authority = "local";
    values.status_changed_at = now;
    values.completed_at = changes.status === "done" ? now : null;
  }
  return values;
}

function mutationTime(task: Selectable<TasksTable>, requested: string | undefined): string {
  if (requested) return requested;
  const previousStatusChangedAt = Date.parse(task.status_changed_at ?? "");
  return new Date(
    Number.isFinite(previousStatusChangedAt) ? Math.max(Date.now(), previousStatusChangedAt + 1) : Date.now(),
  ).toISOString();
}

function logicalFieldToProtectedField(field: string): TaskProtectedField {
  if (field === "dueAt") return "due_at";
  if (field === "title" || field === "priority" || field === "status") return field;
  throw new Error(`Unsupported task field: ${field}`);
}

function agentTaskFieldChanges(
  task: Selectable<TasksTable>,
  changes: AgentTaskChanges,
): Record<string, { before: unknown; after: unknown }> {
  return Object.fromEntries(
    [
      ["title", task.title, changes.title],
      ["priority", task.priority, changes.priority],
      ["dueAt", task.due_at, changes.dueAt],
      ["parentEntityId", task.parent_entity_id, changes.parentEntityId],
      ["assigneeEntityId", task.assignee_entity_id, changes.assigneeEntityId],
      ["assigneeName", task.assignee_name, changes.assigneeName],
      ["proposedAssigneeName", task.proposed_assignee_name, changes.proposedAssigneeName],
    ].flatMap(([field, before, after]) =>
      after !== undefined && before !== after ? [[field, { before, after }]] : [],
    ),
  );
}
