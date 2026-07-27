import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test-utils";
import type { DB } from "../schema";
import { createOrRebaseTaskChangeProposal } from "./task-change-proposal-store";
import { createTaskChangeProposalRepository } from "./task-change-proposals";

describe("task change proposal decisions sqlite", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await db.insertInto("users").values({ id: "owner", name: "Owner", email: "owner@example.com" }).execute();
    await db
      .insertInto("tasks")
      .values({
        id: "task-1",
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
        source_task_id: "task-1",
        status_changed_at: null,
        completed_at: null,
        valid_from: null,
        valid_to: null,
        created_by_user_id: "owner",
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("accepts atomically, keeps protection, and implements exact retry semantics", async () => {
    const proposalId = await createProposal();
    const repo = createTaskChangeProposalRepository(db);
    const input = {
      proposalId,
      decision: "accept" as const,
      userId: "owner",
      surface: "web" as const,
      now: "2026-07-27T03:00:00.000Z",
    };

    const accepted = await repo.decide(input);
    const replay = await repo.decide(input);
    const opposite = await repo.decide({ ...input, decision: "reject" });
    const task = await db.selectFrom("tasks").selectAll().where("id", "=", "task-1").executeTakeFirstOrThrow();
    const protections = await db
      .selectFrom("task_field_protections")
      .select("field")
      .where("task_id", "=", "task-1")
      .execute();
    const activity = await db
      .selectFrom("task_activity_events")
      .select("event_kind")
      .where("task_id", "=", "task-1")
      .execute();

    expect(accepted).toMatchObject({ status: "decided", idempotent: false, task: { title: "Agent title" } });
    expect(replay).toMatchObject({ status: "idempotent", idempotent: true });
    expect(opposite).toMatchObject({ status: "already_decided" });
    expect(task).toMatchObject({ title: "Agent title", normalized_title: "agent title", revision: 1 });
    expect(protections).toEqual([{ field: "title" }]);
    expect(activity).toEqual([{ event_kind: "fields_changed" }]);
  });

  it("allows unrelated revision changes but rejects a changed proposed field", async () => {
    const proposalId = await createProposal();
    await db.updateTable("tasks").set({ priority: "high", revision: 1 }).where("id", "=", "task-1").execute();
    const repo = createTaskChangeProposalRepository(db);
    const unrelated = await repo.decide({
      proposalId,
      decision: "accept",
      userId: "owner",
      surface: "web",
      now: "2026-07-27T03:00:00.000Z",
    });
    expect(unrelated).toMatchObject({
      status: "decided",
      task: { title: "Agent title", priority: "high", revision: 2 },
    });

    await db.updateTable("tasks").set({ title: "Later human title", revision: 3 }).where("id", "=", "task-1").execute();
    const secondProposalId = await createProposal("Later human title", "Second agent title");
    await db
      .updateTable("tasks")
      .set({ title: "Newest human title", revision: 4 })
      .where("id", "=", "task-1")
      .execute();
    const stale = await repo.decide({
      proposalId: secondProposalId,
      decision: "accept",
      userId: "owner",
      surface: "web",
      now: "2026-07-27T05:00:00.000Z",
    });
    expect(stale).toMatchObject({ status: "stale", task: { title: "Newest human title" } });
  });

  it("resolves simultaneous decisions without surfacing an untyped failure", async () => {
    const proposalId = await createProposal();
    const repo = createTaskChangeProposalRepository(db);
    const [accept, reject] = await Promise.all([
      repo.decide({
        proposalId,
        decision: "accept",
        userId: "owner",
        surface: "web",
        now: "2026-07-27T03:00:00.000Z",
      }),
      repo.decide({
        proposalId,
        decision: "reject",
        userId: "owner",
        surface: "web",
        now: "2026-07-27T03:00:01.000Z",
      }),
    ]);

    expect([accept.status, reject.status]).toContain("decided");
    expect([accept.status, reject.status]).toContain("already_decided");
    await expect(
      db.selectFrom("task_change_proposals").select("state").where("id", "=", proposalId).executeTakeFirstOrThrow(),
    ).resolves.toMatchObject({ state: expect.stringMatching(/accepted|rejected/) });
  });

  async function createProposal(baseValue = "Human title", proposedValue = "Agent title"): Promise<string> {
    const result = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(trx, {
        taskId: "task-1",
        currentValues: { title: baseValue, priority: "medium", due_at: null },
        fields: [
          {
            field: "title",
            observedRevision: 0,
            baseValue,
            proposedValue,
            rationale: "New evidence uses this wording.",
            sourceOccurredAt: "2026-07-27T02:00:00.000Z",
            originAgentOutputId: null,
            evidence: [{ kind: "conversation_message", refId: "101" }],
          },
        ],
        now: "2026-07-27T02:00:00.000Z",
      }),
    );
    return result.proposalId;
  }
});
