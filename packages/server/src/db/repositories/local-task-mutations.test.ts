import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb } from "../../test-utils";
import type { DB } from "../schema";
import { createLocalTaskMutationPolicy } from "./local-task-mutations";
import { createTaskActivityRepository } from "./task-activity";

describe("createLocalTaskMutationPolicy sqlite", () => {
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
        source: "daily-brief",
        external_ref: null,
        title: "Ship notes",
        normalized_title: "ship notes",
        status: "open",
        status_raw: "open",
        status_authority: "local",
        assignee_entity_id: null,
        priority: null,
        due_at: null,
        provenance: "brief",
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

  it("rolls back the task, activity, and protections when an atomic side effect fails", async () => {
    const policy = createLocalTaskMutationPolicy(db);

    await expect(
      policy.mutateHumanTask({
        taskId: "task-1",
        userId: "missing-user",
        canEditAllLocalTasks: true,
        expectedRevision: 0,
        changes: { status: "done" },
        surface: "web",
        mutationId: "rollback-proof",
      }),
    ).rejects.toThrow();

    const task = await db.selectFrom("tasks").selectAll().where("id", "=", "task-1").executeTakeFirstOrThrow();
    const activity = await db.selectFrom("task_activity_events").selectAll().where("task_id", "=", "task-1").execute();
    const protections = await db
      .selectFrom("task_field_protections")
      .selectAll()
      .where("task_id", "=", "task-1")
      .execute();

    expect(task).toMatchObject({ status: "open", revision: 0 });
    expect(activity).toEqual([]);
    expect(protections).toEqual([]);
  });

  it("returns the canonical activity identifier when an append is replayed", async () => {
    const activity = createTaskActivityRepository(db);
    const input = {
      taskId: "task-1",
      eventKind: "fields_changed" as const,
      actorType: "user" as const,
      actorUserId: "owner",
      surface: "web" as const,
      changes: { title: { before: "Ship notes", after: "Publish notes" } },
      identityParts: ["task-1", "same-edit"],
      occurredAt: "2026-07-27T00:00:00.000Z",
    };

    const first = await activity.append(input);
    const replay = await activity.append(input);
    const rows = await db.selectFrom("task_activity_events").select("id").where("task_id", "=", "task-1").execute();

    expect(first).toEqual({ id: expect.any(String), created: true });
    expect(replay).toEqual({ id: first.id, created: false });
    expect(rows).toEqual([{ id: first.id }]);
  });

  it("applies unprotected agent fields while proposing protected fields in one revision", async () => {
    const policy = createLocalTaskMutationPolicy(db);
    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      expectedRevision: 0,
      changes: { title: "Human title" },
      surface: "web",
      mutationId: "human-title",
    });

    const result = await policy.mutateAgentTask({
      taskId: "task-1",
      userId: "owner",
      observedRevision: 1,
      observedValues: {
        title: "Human title",
        priority: null,
        dueAt: null,
        parentEntityId: null,
        assigneeEntityId: null,
        assigneeName: null,
        proposedAssigneeName: null,
      },
      changes: { title: "Agent title", priority: "high" },
      actorKey: "conversation_summary",
      surface: "summarizer",
      originAgentOutputId: null,
      sourceOccurredAt: "2026-07-27T02:00:00.000Z",
      mutationId: "agent-mixed",
      rationale: {
        title: "The task wording changed.",
        priority: "The owner marked this urgent.",
      },
      evidence: [{ kind: "conversation_message", refId: "101" }],
      now: "2026-07-27T03:00:00.000Z",
    });
    const task = await db.selectFrom("tasks").selectAll().where("id", "=", "task-1").executeTakeFirstOrThrow();
    const proposal = await db
      .selectFrom("task_change_proposals")
      .innerJoin("task_change_proposal_fields", "task_change_proposal_fields.proposal_id", "task_change_proposals.id")
      .select([
        "task_change_proposals.state",
        "task_change_proposal_fields.field",
        "task_change_proposal_fields.base_value_json",
        "task_change_proposal_fields.proposed_value_json",
      ])
      .where("task_change_proposals.task_id", "=", "task-1")
      .execute();

    expect(result).toMatchObject({ status: "applied_with_proposal", task: { revision: 2 } });
    expect(task).toMatchObject({ title: "Human title", priority: "high", revision: 2 });
    expect(proposal).toEqual([
      {
        state: "pending",
        field: "title",
        base_value_json: JSON.stringify("Human title"),
        proposed_value_json: JSON.stringify("Agent title"),
      },
    ]);
  });

  it("rejects stale protected-field observations before creating a proposal", async () => {
    const policy = createLocalTaskMutationPolicy(db);
    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      changes: { title: "Human title" },
      surface: "web",
      mutationId: "protect-title",
    });

    const result = await policy.mutateAgentTask({
      taskId: "task-1",
      userId: "owner",
      observedRevision: 0,
      observedValues: {
        title: "Original",
        priority: null,
        dueAt: null,
        parentEntityId: null,
        assigneeEntityId: null,
        assigneeName: null,
        proposedAssigneeName: null,
      },
      changes: { title: "Stale agent title" },
      actorKey: "conversation_summary",
      surface: "summarizer",
      originAgentOutputId: null,
      sourceOccurredAt: "2026-07-27T02:00:00.000Z",
      mutationId: "stale-agent-title",
      rationale: { title: "The old source used different wording." },
      evidence: [{ kind: "conversation_message", refId: "101" }],
      now: "2026-07-27T03:00:00.000Z",
    });
    const proposals = await db.selectFrom("task_change_proposals").select("id").execute();

    expect(result).toMatchObject({ status: "conflict", task: { title: "Human title", revision: 1 } });
    expect(proposals).toEqual([]);
  });

  it("supersedes a pending proposal when a human changes one of its base fields", async () => {
    const policy = createLocalTaskMutationPolicy(db);
    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      changes: { title: "Human title" },
      surface: "web",
      mutationId: "protect-title",
    });
    await policy.mutateAgentTask({
      taskId: "task-1",
      userId: "owner",
      observedRevision: 1,
      observedValues: {
        title: "Human title",
        priority: null,
        dueAt: null,
        parentEntityId: null,
        assigneeEntityId: null,
        assigneeName: null,
        proposedAssigneeName: null,
      },
      changes: { title: "Agent title" },
      actorKey: "conversation_summary",
      surface: "summarizer",
      originAgentOutputId: null,
      sourceOccurredAt: "2026-07-27T02:00:00.000Z",
      mutationId: "agent-title",
      rationale: { title: "The source uses new wording." },
      evidence: [{ kind: "conversation_message", refId: "101" }],
      now: "2026-07-27T03:00:00.000Z",
    });

    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      expectedRevision: 1,
      changes: { title: "Newest human title" },
      surface: "web",
      mutationId: "newer-human-title",
      now: "2026-07-27T04:00:00.000Z",
    });
    const proposal = await db
      .selectFrom("task_change_proposals")
      .select("state")
      .where("task_id", "=", "task-1")
      .executeTakeFirstOrThrow();

    expect(proposal.state).toBe("superseded");
  });

  it("supersedes a pending metadata proposal when a human makes the task terminal", async () => {
    const policy = createLocalTaskMutationPolicy(db);
    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      changes: { title: "Human title" },
      surface: "web",
      mutationId: "protect-title",
    });
    await policy.mutateAgentTask({
      taskId: "task-1",
      userId: "owner",
      observedRevision: 1,
      observedValues: {
        title: "Human title",
        priority: null,
        dueAt: null,
        parentEntityId: null,
        assigneeEntityId: null,
        assigneeName: null,
        proposedAssigneeName: null,
      },
      changes: { title: "Agent title" },
      actorKey: "conversation_summary",
      surface: "summarizer",
      originAgentOutputId: null,
      sourceOccurredAt: "2026-07-27T02:00:00.000Z",
      mutationId: "agent-title",
      rationale: { title: "The source uses new wording." },
      evidence: [{ kind: "conversation_message", refId: "101" }],
      now: "2026-07-27T03:00:00.000Z",
    });

    await policy.mutateHumanTask({
      taskId: "task-1",
      userId: "owner",
      expectedRevision: 1,
      changes: { status: "done" },
      surface: "web",
      mutationId: "finish-task",
      now: "2026-07-27T04:00:00.000Z",
    });
    const proposal = await db
      .selectFrom("task_change_proposals")
      .select("state")
      .where("task_id", "=", "task-1")
      .executeTakeFirstOrThrow();

    expect(proposal.state).toBe("superseded");
  });
});
