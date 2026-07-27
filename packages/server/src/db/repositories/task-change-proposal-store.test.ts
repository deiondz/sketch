import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test-utils";
import type { DB } from "../schema";
import { createOrRebaseTaskChangeProposal, loadTaskChangeProposalBundle } from "./task-change-proposal-store";

describe("task change proposal store sqlite", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insertInto("users").values({ id: "agent-owner", name: "Agent Owner" }).execute();
    await db
      .insertInto("agent_outputs")
      .values(
        ["output-a", "output-b", "output-c", "output-z"].map((id) => ({
          id,
          agent_key: "conversation_summary",
          user_id: "agent-owner",
          output_date: "2026-07-27",
          source_label: null,
          timezone: "UTC",
          status: "completed",
          trigger_type: "manual",
          agent_version: "test",
          agent_run_id: null,
          masthead_json: null,
          raw_payload_json: null,
          error_message: null,
          generated_at: "2026-07-27T00:00:00.000Z",
        })),
      )
      .execute();
    await db
      .insertInto("tasks")
      .values({
        id: "task-1",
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
        source_task_id: "task-1",
        status_changed_at: null,
        completed_at: null,
        valid_from: null,
        valid_to: null,
        created_by_user_id: null,
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("reuses a logical replay and preserves typed null evidence semantics", async () => {
    const input = proposalInput([
      {
        field: "due_at" as const,
        observedRevision: 0,
        baseValue: null,
        proposedValue: "2026-08-15",
        rationale: "The source states a deadline.",
        sourceOccurredAt: "2026-07-27T01:00:00.000Z",
        originAgentOutputId: "output-a",
        evidence: [{ kind: "conversation_message" as const, refId: "101" }],
      },
    ]);

    const first = await db.transaction().execute((trx) => createOrRebaseTaskChangeProposal(trx, input));
    const replay = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(trx, {
        ...input,
        fields: input.fields.map((field) => ({ ...field, rationale: "Different wording only." })),
      }),
    );
    const bundle = await loadTaskChangeProposalBundle(db, first.proposalId);

    expect(first).toMatchObject({ status: "created", proposalId: expect.any(String) });
    expect(replay).toEqual({ status: "reused", proposalId: first.proposalId });
    expect(bundle?.fields).toEqual([
      expect.objectContaining({
        field: "due_at",
        baseValue: null,
        proposedValue: "2026-08-15",
        evidence: [{ kind: "conversation_message", refId: "101" }],
      }),
    ]);
  });

  it("re-reads and rebases after losing a root proposal insert collision", async () => {
    let winnerId = "";
    const loser = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(
        trx,
        proposalInput([field("title", "Original title", "Concurrent title", "2026-07-27T02:00:00.000Z", "output-b")]),
        {
          beforeConditionalWrite: async (collisionTrx, predecessorId) => {
            expect(predecessorId).toBeNull();
            const winner = await createOrRebaseTaskChangeProposal(
              collisionTrx,
              proposalInput([field("priority", "medium", "high", "2026-07-27T01:00:00.000Z", "output-a")]),
            );
            winnerId = winner.proposalId;
          },
        },
      ),
    );
    const bundle = await loadTaskChangeProposalBundle(db, loser.proposalId);

    expect(loser).toMatchObject({ status: "created", proposalId: expect.not.stringContaining(winnerId) });
    expect(bundle?.proposal.supersedes_proposal_id).toBe(winnerId);
    expect(bundle?.fields.map((entry) => entry.field)).toEqual(["priority", "title"]);
  });

  it("rebases non-overlapping fields and resolves overlaps by source occurrence then output identity", async () => {
    const first = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([field("title", "Original title", "Title A", "2026-07-27T02:00:00.000Z", "output-b")]),
        ),
      );
    const successor = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([
            field("title", "Original title", "Older title", "2026-07-27T01:00:00.000Z", "output-z"),
            field("priority", "medium", "high", "2026-07-27T03:00:00.000Z", "output-c"),
          ]),
        ),
      );
    const bundle = await loadTaskChangeProposalBundle(db, successor.proposalId);
    const predecessor = await db
      .selectFrom("task_change_proposals")
      .select(["state", "supersedes_proposal_id"])
      .where("id", "=", first.proposalId)
      .executeTakeFirstOrThrow();

    expect(successor).toMatchObject({ status: "created", proposalId: expect.not.stringContaining(first.proposalId) });
    expect(predecessor.state).toBe("superseded");
    expect(bundle?.proposal.supersedes_proposal_id).toBe(first.proposalId);
    expect(bundle?.fields.map((entry) => [entry.field, entry.proposedValue])).toEqual([
      ["priority", "high"],
      ["title", "Title A"],
    ]);
  });

  it("allows a superseded field set to become a later successor without reusing version identity", async () => {
    const first = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([field("title", "Original title", "Title A", "2026-07-27T01:00:00.000Z", "output-a")]),
        ),
      );
    const second = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([field("priority", "medium", "high", "2026-07-27T02:00:00.000Z", "output-b")]),
        ),
      );
    const third = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(trx, {
        ...proposalInput([field("title", "Original title", "Title A", "2026-07-27T01:00:00.000Z", "output-a")]),
        currentValues: { title: "Original title", priority: "low", due_at: null },
      }),
    );
    const bundle = await loadTaskChangeProposalBundle(db, third.proposalId);

    expect(new Set([first.proposalId, second.proposalId, third.proposalId]).size).toBe(3);
    expect(bundle?.proposal.supersedes_proposal_id).toBe(second.proposalId);
    expect(bundle?.fields.map((entry) => entry.field)).toEqual(["title"]);
  });

  it("fails closed when overlapping ordering has no stable output identity", async () => {
    await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(
        trx,
        proposalInput([
          {
            ...field("title", "Original title", "Title A", "2026-07-27T01:00:00.000Z", "output-a"),
            originAgentOutputId: null,
          },
        ]),
      ),
    );

    await expect(
      db.transaction().execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([
            {
              ...field("title", "Original title", "Title B", "2026-07-27T01:00:00.000Z", "output-b"),
              originAgentOutputId: null,
            },
          ]),
        ),
      ),
    ).rejects.toMatchObject({ code: "ordering_conflict" });
    await expect(
      db
        .selectFrom("task_change_proposals")
        .select(["state", "logical_fingerprint"])
        .where("task_id", "=", "task-1")
        .execute(),
    ).resolves.toEqual([{ state: "pending", logical_fingerprint: expect.any(String) }]);
  });

  it("suppresses a rejected logical suggestion only while its recorded base remains current", async () => {
    const first = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([field("title", "Original title", "Title A", "2026-07-27T01:00:00.000Z", "output-a")]),
        ),
      );
    await db
      .updateTable("task_change_proposals")
      .set({ state: "rejected" })
      .where("id", "=", first.proposalId)
      .execute();
    const suppressed = await db
      .transaction()
      .execute((trx) =>
        createOrRebaseTaskChangeProposal(
          trx,
          proposalInput([field("title", "Original title", "Title A", "2026-07-27T02:00:00.000Z", "output-b")]),
        ),
      );
    const changedBase = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(trx, {
        ...proposalInput([field("title", "Later title", "Title A", "2026-07-27T03:00:00.000Z", "output-c")]),
        currentValues: { title: "Later title", priority: "medium", due_at: null },
      }),
    );

    expect(suppressed).toEqual({ status: "suppressed", proposalId: first.proposalId });
    expect(changedBase).toMatchObject({ status: "created", proposalId: expect.not.stringContaining(first.proposalId) });
  });

  it.each([
    field("title", "Original title", "   ", "2026-07-27T01:00:00.000Z", "output-a"),
    field("priority", "medium", "urgent", "2026-07-27T01:00:00.000Z", "output-a"),
    field("due_at", null, "2026-02-30", "2026-07-27T01:00:00.000Z", "output-a"),
  ])("rejects invalid typed proposal values for $field", async (invalidField) => {
    await expect(
      db.transaction().execute((trx) => createOrRebaseTaskChangeProposal(trx, proposalInput([invalidField]))),
    ).rejects.toMatchObject({ code: "invalid_fields" });
  });
});

function proposalInput(fields: Array<ReturnType<typeof field>>) {
  return {
    taskId: "task-1",
    currentValues: { title: "Original title", priority: "medium", due_at: null },
    fields,
    now: "2026-07-27T04:00:00.000Z",
  };
}

function field(
  proposalField: "title" | "priority" | "due_at",
  baseValue: string | null,
  proposedValue: string | null,
  sourceOccurredAt: string,
  originAgentOutputId: string | null,
) {
  return {
    field: proposalField,
    observedRevision: 0,
    baseValue,
    proposedValue,
    rationale: `Change ${proposalField}.`,
    sourceOccurredAt,
    originAgentOutputId,
    evidence: [{ kind: "conversation_message" as const, refId: "101" }],
  };
}
