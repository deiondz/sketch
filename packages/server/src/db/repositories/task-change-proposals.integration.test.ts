import { type Kysely, sql } from "kysely";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestPgDb, getSharedPgDb } from "../../test-utils";
import type { DB } from "../schema";
import { createOrRebaseTaskChangeProposal } from "./task-change-proposal-store";
import { decideTaskChangeProposalInTransaction } from "./task-change-proposals";

describe("task change proposals postgres", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    db = await getSharedPgDb();
  }, 30000);

  beforeEach(async () => {
    await sql`BEGIN`.execute(db);
    await db
      .insertInto("users")
      .values({ id: "pg-proposal-owner", name: "PG Proposal Owner", email: "pg-proposal-owner@example.com" })
      .execute();
    await db
      .insertInto("tasks")
      .values({
        id: "pg-proposal-task",
        parent_entity_id: null,
        parent_source_ref: null,
        parent_name: null,
        source: "summary",
        external_ref: null,
        title: "Human title",
        normalized_title: "human title",
        status: "open",
        status_raw: "open",
        status_authority: "local",
        assignee_entity_id: null,
        priority: "medium",
        due_at: null,
        provenance: "summary",
        source_task_id: "pg-proposal-task",
        status_changed_at: null,
        completed_at: null,
        valid_from: null,
        valid_to: null,
        created_by_user_id: "pg-proposal-owner",
      })
      .execute();
  });

  afterEach(async () => {
    await sql`ROLLBACK`.execute(db);
  });

  it("persists and accepts typed proposal state atomically", async () => {
    const proposal = await createOrRebaseTaskChangeProposal(db, {
      taskId: "pg-proposal-task",
      currentValues: { title: "Human title", priority: "medium", due_at: null },
      fields: [
        {
          field: "title",
          observedRevision: 0,
          baseValue: "Human title",
          proposedValue: "Agent title",
          rationale: "The evidence uses this title.",
          sourceOccurredAt: "2026-07-27T02:00:00.000Z",
          originAgentOutputId: null,
          evidence: [{ kind: "conversation_message", refId: "101" }],
        },
      ],
      now: "2026-07-27T02:00:00.000Z",
    });
    const decided = await decideTaskChangeProposalInTransaction(db, {
      proposalId: proposal.proposalId,
      decision: "accept",
      userId: "pg-proposal-owner",
      surface: "web",
      now: "2026-07-27T03:00:00.000Z",
    });
    const row = await db
      .selectFrom("task_change_proposals")
      .innerJoin(
        "task_change_proposal_evidence",
        "task_change_proposal_evidence.proposal_id",
        "task_change_proposals.id",
      )
      .innerJoin("tasks", "tasks.id", "task_change_proposals.task_id")
      .select(["task_change_proposals.state", "task_change_proposal_evidence.kind", "tasks.title", "tasks.revision"])
      .where("task_change_proposals.id", "=", proposal.proposalId)
      .executeTakeFirstOrThrow();

    expect(decided).toMatchObject({ status: "decided", task: { title: "Agent title", revision: 1 } });
    expect(row).toEqual({
      state: "accepted",
      kind: "conversation_message",
      title: "Agent title",
      revision: 1,
    });
  });
});

describe("task change proposal postgres collisions", () => {
  it("re-reads and rebases after losing a predecessor transition collision", async () => {
    const db = await createTestPgDb();
    try {
      await db.insertInto("users").values({ id: "pg-collision-owner", name: "Collision Owner" }).execute();
      await db
        .insertInto("tasks")
        .values({
          id: "pg-collision-task",
          parent_entity_id: null,
          parent_source_ref: null,
          parent_name: null,
          source: "summary",
          external_ref: null,
          title: "Original title",
          normalized_title: "original title",
          status: "open",
          status_raw: "open",
          status_authority: "local",
          assignee_entity_id: null,
          priority: "medium",
          due_at: null,
          provenance: "summary",
          source_task_id: "pg-collision-task",
          status_changed_at: null,
          completed_at: null,
          valid_from: null,
          valid_to: null,
          created_by_user_id: "pg-collision-owner",
        })
        .execute();
      const initial = await db.transaction().execute((trx) =>
        createOrRebaseTaskChangeProposal(trx, {
          taskId: "pg-collision-task",
          currentValues: { title: "Original title", priority: "medium", due_at: null },
          fields: [proposalField("title", "Original title", "First title", "2026-07-27T01:00:00.000Z")],
          now: "2026-07-27T01:00:00.000Z",
        }),
      );
      let collisionWinnerId = "";
      const successor = await db.transaction().execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          {
            taskId: "pg-collision-task",
            currentValues: { title: "Original title", priority: "medium", due_at: null },
            fields: [proposalField("priority", "medium", "high", "2026-07-27T02:00:00.000Z")],
            now: "2026-07-27T02:00:00.000Z",
          },
          {
            beforeConditionalWrite: async (collisionTrx, predecessorId) => {
              expect(predecessorId).toBe(initial.proposalId);
              const winner = await createOrRebaseTaskChangeProposal(collisionTrx, {
                taskId: "pg-collision-task",
                currentValues: { title: "Original title", priority: "medium", due_at: null },
                fields: [proposalField("title", "Original title", "Later title", "2026-07-27T03:00:00.000Z")],
                now: "2026-07-27T03:00:00.000Z",
              });
              collisionWinnerId = winner.proposalId;
            },
          },
        ),
      );
      const pending = await db
        .selectFrom("task_change_proposals")
        .innerJoin("task_change_proposal_fields", "task_change_proposal_fields.proposal_id", "task_change_proposals.id")
        .select([
          "task_change_proposals.id",
          "task_change_proposals.state",
          "task_change_proposal_fields.field",
          "task_change_proposal_fields.proposed_value_json",
        ])
        .where("task_change_proposals.task_id", "=", "pg-collision-task")
        .where("task_change_proposals.state", "=", "pending")
        .orderBy("task_change_proposal_fields.field")
        .execute();

      expect(new Set([initial.proposalId, collisionWinnerId, successor.proposalId]).size).toBe(3);
      expect(pending).toEqual([
        expect.objectContaining({ field: "priority", proposed_value_json: JSON.stringify("high"), state: "pending" }),
        expect.objectContaining({
          field: "title",
          proposed_value_json: JSON.stringify("Later title"),
          state: "pending",
        }),
      ]);
      expect(new Set(pending.map((row) => row.id)).size).toBe(1);
    } finally {
      await db.destroy();
    }
  }, 30000);
});

function proposalField(
  field: "title" | "priority" | "due_at",
  baseValue: string | null,
  proposedValue: string | null,
  sourceOccurredAt: string,
) {
  return {
    field,
    observedRevision: 0,
    baseValue,
    proposedValue,
    rationale: `Change ${field}.`,
    sourceOccurredAt,
    originAgentOutputId: null,
    evidence: [{ kind: "conversation_message" as const, refId: "101" }],
  };
}
