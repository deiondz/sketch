import { Hono } from "hono";
import type { Kysely, Selectable } from "kysely";
import { fileVisibilityPredicate } from "../db/repositories/connectors";
import { entityVisibilityPredicate, whereLiveEntity } from "../db/repositories/entities";
import {
  TASK_CHANGE_PROPOSAL_EVIDENCE_RESPONSE_LIMIT,
  type TaskChangeProposalBundle,
  type TaskChangeProposalEvidenceInput,
  loadTaskChangeProposalBundle,
} from "../db/repositories/task-change-proposal-store";
import {
  type TaskChangeProposalDecision,
  createTaskChangeProposalRepository,
} from "../db/repositories/task-change-proposals";
import type { DB, TasksTable } from "../db/schema";
import {
  type TaskAccessContext,
  loadTaskCreators,
  loadTaskProtectedFields,
  resolveTaskAccessContext,
  toTaskDto,
} from "./task-access";

const PROPOSAL_DECISION_REQUEST_LIMIT = 1024;

export function taskChangeProposalRoutes(db: Kysely<DB>) {
  const routes = new Hono();
  const proposals = createTaskChangeProposalRepository(db);

  routes.put("/:proposalId/decision", async (c) => {
    const request = await readDecision(c.req.raw);
    if (!request.ok) {
      return c.json({ error: { code: request.code, message: request.message } }, request.status);
    }
    const access = await resolveTaskAccessContext(db, c);
    const result = await proposals.decide({
      proposalId: c.req.param("proposalId"),
      decision: request.decision,
      userId: access.userId,
      assigneeEntityIds: access.assigneeEntityIds,
      canEditAllLocalTasks: access.canEditAllLocalTasks,
      surface: "web",
      now: new Date().toISOString(),
    });
    if (result.status === "not_found") {
      return c.json({ error: { code: "NOT_FOUND", message: "Task Change Proposal not found" } }, 404);
    }
    if (result.status === "stale") {
      return c.json({ error: { code: "PROPOSAL_STALE", message: "The proposed task fields changed" } }, 409);
    }
    if (result.status === "already_decided") {
      return c.json(
        { error: { code: "PROPOSAL_ALREADY_DECIDED", message: "Task Change Proposal already has another decision" } },
        409,
      );
    }
    if (result.status === "superseded") {
      return c.json(
        { error: { code: "PROPOSAL_SUPERSEDED", message: "Task Change Proposal is no longer actionable" } },
        409,
      );
    }
    const bundle = await loadTaskChangeProposalBundle(db, c.req.param("proposalId"));
    if (!bundle) return c.json({ error: { code: "NOT_FOUND", message: "Task Change Proposal not found" } }, 404);
    const task = result.task;
    const [creators, protectedFields, proposal] = await Promise.all([
      loadTaskCreators(db, [task]),
      loadTaskProtectedFields(db, [task]),
      toProposalDto(db, bundle, task, access),
    ]);
    return c.json({
      proposal,
      task: toTaskDto(task, access, creators, protectedFields.get(task.id)),
      idempotent: result.idempotent,
    });
  });

  return routes;
}

async function readDecision(
  request: Request,
): Promise<
  | { ok: true; decision: TaskChangeProposalDecision }
  | { ok: false; status: 400 | 413; code: "BAD_REQUEST" | "PAYLOAD_TOO_LARGE"; message: string }
> {
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > PROPOSAL_DECISION_REQUEST_LIMIT) {
    return {
      ok: false,
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: "Task Change Proposal decision exceeds 1 KiB",
    };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, code: "BAD_REQUEST", message: "Invalid JSON" };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, code: "BAD_REQUEST", message: "Decision must be an object" };
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || !Object.hasOwn(record, "decision")) {
    return { ok: false, status: 400, code: "BAD_REQUEST", message: "Unknown decision field" };
  }
  if (record.decision !== "accept" && record.decision !== "reject") {
    return { ok: false, status: 400, code: "BAD_REQUEST", message: "Invalid decision" };
  }
  return { ok: true, decision: record.decision };
}

export async function toProposalDto(
  db: Kysely<DB>,
  bundle: TaskChangeProposalBundle,
  task: Selectable<TasksTable>,
  access: TaskAccessContext,
) {
  const evidence = bundle.fields.flatMap((field) => field.evidence.map((entry) => ({ field: field.field, ...entry })));
  const authorizedKeys = await loadAuthorizedEvidenceKeys(db, evidence, task, access);
  const authorizedEvidence = evidence
    .filter((entry) => authorizedKeys.has(evidenceKey(entry)))
    .slice(0, TASK_CHANGE_PROPOSAL_EVIDENCE_RESPONSE_LIMIT);
  const successor = await db
    .selectFrom("task_change_proposals")
    .select("id")
    .where("supersedes_proposal_id", "=", bundle.proposal.id)
    .executeTakeFirst();
  const actionable =
    bundle.proposal.state === "pending" &&
    task.valid_to === null &&
    task.status_authority === "local" &&
    (task.provenance === "brief" || task.provenance === "summary") &&
    (task.status === "open" || task.status === "in_progress");
  return {
    id: bundle.proposal.id,
    taskId: bundle.proposal.task_id,
    state: bundle.proposal.state,
    createdAt: bundle.proposal.created_at,
    supersededByProposalId: successor?.id ?? null,
    changes: Object.fromEntries(
      bundle.fields.map((field) => [
        field.field === "due_at" ? "dueAt" : field.field,
        { before: field.baseValue, proposed: field.proposedValue, rationale: field.rationale },
      ]),
    ),
    evidence: authorizedEvidence.map((entry) => ({
      field: entry.field === "due_at" ? "dueAt" : entry.field,
      kind: entry.kind,
      refId: entry.refId,
    })),
    evidenceCount: evidence.length,
    evidenceTruncated: authorizedEvidence.length < evidence.length,
    canReview: actionable,
  };
}

async function loadAuthorizedEvidenceKeys(
  db: Kysely<DB>,
  evidence: Array<TaskChangeProposalEvidenceInput & { field: string }>,
  task: Selectable<TasksTable>,
  access: TaskAccessContext,
): Promise<Set<string>> {
  const keys = new Set<string>();
  const values = (kind: TaskChangeProposalEvidenceInput["kind"]) => [
    ...new Set(evidence.filter((entry) => entry.kind === kind).map((entry) => entry.refId)),
  ];
  const fileIds = values("file");
  if (fileIds.length > 0) {
    let query = db.selectFrom("indexed_files").select("id").where("id", "in", fileIds);
    if (!access.viewer.isAdmin) query = query.where(fileVisibilityPredicate(access.viewer));
    for (const row of await query.execute()) keys.add(`file\u001f${row.id}`);
  }
  const entityIds = values("entity");
  if (entityIds.length > 0) {
    let query = db.selectFrom("entities").select("id").where("id", "in", entityIds).where(whereLiveEntity());
    if (!access.viewer.isAdmin) query = query.where(entityVisibilityPredicate(access.viewer));
    for (const row of await query.execute()) keys.add(`entity\u001f${row.id}`);
  }
  const factIds = values("fact");
  if (factIds.length > 0) {
    let query = db
      .selectFrom("indexed_file_facts")
      .leftJoin("indexed_files", "indexed_files.id", "indexed_file_facts.indexed_file_id")
      .select(["indexed_file_facts.id", "indexed_file_facts.created_by_user_id"])
      .where("indexed_file_facts.id", "in", factIds)
      .where("indexed_file_facts.deleted_at", "is", null);
    if (!access.viewer.isAdmin) {
      query = query.where((eb) =>
        eb.or([
          eb("indexed_file_facts.created_by_user_id", "=", access.userId),
          eb.and([eb("indexed_file_facts.indexed_file_id", "is not", null), fileVisibilityPredicate(access.viewer)]),
        ]),
      );
    }
    for (const row of await query.execute()) keys.add(`fact\u001f${row.id}`);
  }
  const mentionIds = values("mention");
  if (mentionIds.length > 0) {
    let query = db
      .selectFrom("entity_mentions")
      .innerJoin("indexed_files", "indexed_files.id", "entity_mentions.indexed_file_id")
      .select("entity_mentions.id")
      .where("entity_mentions.id", "in", mentionIds);
    if (!access.viewer.isAdmin) query = query.where(fileVisibilityPredicate(access.viewer));
    for (const row of await query.execute()) keys.add(`mention\u001f${row.id}`);
  }
  if (access.viewer.isAdmin || task.created_by_user_id === access.userId) {
    const messageIds = values("conversation_message").map(Number).filter(Number.isSafeInteger);
    if (messageIds.length > 0) {
      let query = db.selectFrom("conversation_messages").select("id").where("id", "in", messageIds);
      if (!access.viewer.isAdmin && task.source_conversation_id !== null) {
        query = query.where("conversation_id", "=", task.source_conversation_id);
      } else if (!access.viewer.isAdmin) {
        return keys;
      }
      for (const row of await query.execute()) keys.add(`conversation_message\u001f${row.id}`);
    }
  }
  return keys;
}

function evidenceKey(entry: TaskChangeProposalEvidenceInput): string {
  return `${entry.kind}\u001f${entry.refId}`;
}
