import type { Kysely, Selectable, Transaction } from "kysely";
import { sql } from "kysely";
import type { DB, TasksTable } from "../schema";
import { type HumanTaskChanges, mutateHumanTaskInTransaction } from "./local-task-mutations";
import {
  isValidTaskChangeProposalFieldValue,
  loadTaskChangeProposalBundle,
  supersedePendingTaskChangeProposal,
} from "./task-change-proposal-store";

export type TaskChangeProposalDecision = "accept" | "reject";

export interface DecideTaskChangeProposalInput {
  proposalId: string;
  decision: TaskChangeProposalDecision;
  userId: string;
  assigneeEntityIds?: string[];
  canEditAllLocalTasks?: boolean;
  surface: "web";
  now: string;
}

export type DecideTaskChangeProposalResult =
  | { status: "decided"; task: Selectable<TasksTable>; idempotent: false }
  | { status: "idempotent"; task: Selectable<TasksTable>; idempotent: true }
  | { status: "not_found" }
  | { status: "stale"; task: Selectable<TasksTable> }
  | { status: "already_decided"; task: Selectable<TasksTable> }
  | { status: "superseded"; task: Selectable<TasksTable> };

export function createTaskChangeProposalRepository(db: Kysely<DB>) {
  return {
    decide(input: DecideTaskChangeProposalInput): Promise<DecideTaskChangeProposalResult> {
      return db.transaction().execute((trx) => decideTaskChangeProposalInTransaction(trx, input));
    },
  };
}

export async function decideTaskChangeProposalInTransaction(
  db: Kysely<DB> | Transaction<DB>,
  input: DecideTaskChangeProposalInput,
): Promise<DecideTaskChangeProposalResult> {
  const trx = db as Transaction<DB>;
  const bundle = await loadTaskChangeProposalBundle(trx, input.proposalId);
  if (!bundle) return { status: "not_found" };
  await trx
    .updateTable("tasks")
    .set({ updated_at: sql`updated_at` })
    .where("id", "=", bundle.proposal.task_id)
    .where("valid_to", "is", null)
    .executeTakeFirst();
  const task = await trx
    .selectFrom("tasks")
    .selectAll()
    .where("id", "=", bundle.proposal.task_id)
    .where("valid_to", "is", null)
    .executeTakeFirst();
  if (!task || !canReviewTask(task, input)) return { status: "not_found" };

  const decidedState = input.decision === "accept" ? "accepted" : "rejected";
  if (bundle.proposal.state === decidedState) return { status: "idempotent", task, idempotent: true };
  if (bundle.proposal.state === "accepted" || bundle.proposal.state === "rejected") {
    return { status: "already_decided", task };
  }
  if (bundle.proposal.state === "superseded") return { status: "superseded", task };
  if (!isActionableTask(task)) {
    await supersedePendingTaskChangeProposal(trx, task.id, input.now);
    return { status: "superseded", task };
  }

  if (input.decision === "reject") {
    const updated = await transitionProposal(trx, input, "rejected");
    return updated ? { status: "decided", task, idempotent: false } : resolveDecisionRace(trx, input, task);
  }

  if (
    bundle.fields.some((field) => {
      const current = field.field === "due_at" ? task.due_at : task[field.field];
      return current !== field.baseValue;
    })
  ) {
    return { status: "stale", task };
  }
  const changes: HumanTaskChanges = {};
  const requiredCurrentValues: NonNullable<
    Parameters<typeof mutateHumanTaskInTransaction>[1]["requiredCurrentValues"]
  > = {};
  for (const field of bundle.fields) {
    if (
      !isValidTaskChangeProposalFieldValue(field.field, field.baseValue, true) ||
      !isValidTaskChangeProposalFieldValue(field.field, field.proposedValue, false)
    ) {
      return { status: "stale", task };
    }
    if (field.field === "title") {
      changes.title = field.proposedValue as string;
      requiredCurrentValues.title = field.baseValue as string;
    } else if (field.field === "priority") {
      changes.priority = field.proposedValue as "high" | "medium" | "low" | null;
      requiredCurrentValues.priority = field.baseValue;
    } else {
      changes.dueAt = field.proposedValue;
      requiredCurrentValues.dueAt = field.baseValue;
    }
  }
  const claimed = await transitionProposal(trx, input, "accepted");
  if (!claimed) return resolveDecisionRace(trx, input, task);
  const mutation = await mutateHumanTaskInTransaction(trx, {
    taskId: task.id,
    userId: input.userId,
    assigneeEntityIds: input.assigneeEntityIds,
    canEditAllLocalTasks: input.canEditAllLocalTasks,
    requiredCurrentValues,
    requireActionable: true,
    changes,
    surface: input.surface,
    mutationId: `task-change-proposal:${input.proposalId}:accept`,
    now: input.now,
  });
  if (mutation.status === "not_editable") {
    await releaseAcceptedProposal(trx, input);
    return { status: "not_found" };
  }
  if (mutation.status === "conflict") {
    await releaseAcceptedProposal(trx, input);
    if (!isActionableTask(mutation.task)) {
      await supersedePendingTaskChangeProposal(trx, mutation.task.id, input.now);
      return { status: "superseded", task: mutation.task };
    }
    return { status: "stale", task: mutation.task };
  }
  return { status: "decided", task: mutation.task, idempotent: false };
}

async function releaseAcceptedProposal(trx: Transaction<DB>, input: DecideTaskChangeProposalInput): Promise<void> {
  const released = await trx
    .updateTable("task_change_proposals")
    .set({
      state: "pending",
      reviewed_at: null,
      reviewed_by_user_id: null,
      review_surface: null,
      updated_at: input.now,
    })
    .where("id", "=", input.proposalId)
    .where("state", "=", "accepted")
    .where("reviewed_at", "=", input.now)
    .where("reviewed_by_user_id", "=", input.userId)
    .where("review_surface", "=", input.surface)
    .executeTakeFirst();
  if (Number(released.numUpdatedRows ?? 0) !== 1) {
    throw new Error("Accepted Task Change Proposal could not be released.");
  }
}

async function transitionProposal(
  trx: Transaction<DB>,
  input: DecideTaskChangeProposalInput,
  state: "accepted" | "rejected",
): Promise<boolean> {
  const result = await trx
    .updateTable("task_change_proposals")
    .set({
      state,
      reviewed_at: input.now,
      reviewed_by_user_id: input.userId,
      review_surface: input.surface,
      updated_at: input.now,
    })
    .where("id", "=", input.proposalId)
    .where("state", "=", "pending")
    .executeTakeFirst();
  return Number(result.numUpdatedRows ?? 0) === 1;
}

async function resolveDecisionRace(
  trx: Transaction<DB>,
  input: DecideTaskChangeProposalInput,
  task: Selectable<TasksTable>,
): Promise<DecideTaskChangeProposalResult> {
  const current = await trx
    .selectFrom("task_change_proposals")
    .select("state")
    .where("id", "=", input.proposalId)
    .executeTakeFirst();
  const decidedState = input.decision === "accept" ? "accepted" : "rejected";
  if (current?.state === decidedState) return { status: "idempotent", task, idempotent: true };
  if (current?.state === "superseded") return { status: "superseded", task };
  return { status: "already_decided", task };
}

function canReviewTask(
  task: Selectable<TasksTable>,
  input: Pick<DecideTaskChangeProposalInput, "userId" | "assigneeEntityIds" | "canEditAllLocalTasks">,
): boolean {
  if (input.canEditAllLocalTasks) return true;
  if (task.created_by_user_id === input.userId) return true;
  return Boolean(task.assignee_entity_id && input.assigneeEntityIds?.includes(task.assignee_entity_id));
}

function isActionableTask(task: Selectable<TasksTable>): boolean {
  return (
    task.valid_to === null &&
    task.status_authority === "local" &&
    (task.provenance === "brief" || task.provenance === "summary") &&
    (task.status === "open" || task.status === "in_progress")
  );
}
