import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "../auth/password";
import { createSettingsRepository } from "../db/repositories/settings";
import { createOrRebaseTaskChangeProposal } from "../db/repositories/task-change-proposal-store";
import { createUserRepository } from "../db/repositories/users";
import type { DB } from "../db/schema";
import { createApp } from "../http";
import { createTestConfig, createTestDb, createTestLogger } from "../test-utils";

const PASSWORD = "testpassword123";

describe("PUT /api/task-change-proposals/:proposalId/decision", () => {
  let db: Kysely<DB>;
  let app: ReturnType<typeof createApp>;
  let ownerId: string;
  let ownerCookie: string;
  let otherCookie: string;

  beforeEach(async () => {
    db = await createTestDb();
    const settings = createSettingsRepository(db);
    const users = createUserRepository(db);
    await settings.create();
    const passwordHash = await hashPassword(PASSWORD);
    await users.create({
      name: "Owner",
      email: "proposal-owner@test.com",
      emailVerified: true,
      passwordHash,
      authRole: "admin",
    });
    await users.create({
      name: "Other",
      email: "proposal-other@test.com",
      emailVerified: true,
      passwordHash,
      authRole: "member",
    });
    await settings.update({ onboardingCompletedAt: new Date().toISOString() });
    ownerId = (await users.findByEmail("proposal-owner@test.com"))?.id ?? "";
    app = createApp(db, createTestConfig(), { logger: createTestLogger() });
    ownerCookie = await login("proposal-owner@test.com");
    otherCookie = await login("proposal-other@test.com");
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
        created_by_user_id: ownerId,
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("accepts by exact identity, returns the task DTO, and preserves non-disclosure", async () => {
    const proposalId = await createProposal();
    const hydrated = await app.request("/api/tasks/task-1", { headers: { Cookie: ownerCookie } });
    const accepted = await decide(proposalId, "accept", ownerCookie);
    const retry = await decide(proposalId, "accept", ownerCookie);
    const opposite = await decide(proposalId, "reject", ownerCookie);
    const hidden = await decide(proposalId, "accept", otherCookie);

    expect(hydrated.status).toBe(200);
    await expect(hydrated.json()).resolves.toMatchObject({
      task: {
        id: "task-1",
        pendingProposal: {
          id: proposalId,
          state: "pending",
          canReview: true,
          evidenceCount: 1,
          evidenceTruncated: true,
        },
        proposalContextPartial: false,
      },
    });
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toMatchObject({
      proposal: {
        id: proposalId,
        taskId: "task-1",
        state: "accepted",
        changes: {
          title: {
            before: "Human title",
            proposed: "Agent title",
            rationale: "New evidence uses this wording.",
          },
        },
        canReview: false,
      },
      task: { id: "task-1", title: "Agent title", revision: 1, protectedFields: ["title"] },
      idempotent: false,
    });
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({ idempotent: true });
    expect(opposite.status).toBe(409);
    await expect(opposite.json()).resolves.toEqual({
      error: {
        code: "PROPOSAL_ALREADY_DECIDED",
        message: "Task Change Proposal already has another decision",
      },
    });
    expect(hidden.status).toBe(404);
  });

  it("rejects unknown keys, oversized bodies, stale fields, and superseded versions", async () => {
    const proposalId = await createProposal();
    const unknown = await app.request(`/api/task-change-proposals/${proposalId}/decision`, {
      method: "PUT",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "accept", taskId: "task-1" }),
    });
    const oversized = await app.request(`/api/task-change-proposals/${proposalId}/decision`, {
      method: "PUT",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ decision: "accept", padding: "x".repeat(1100) }),
    });
    await db.updateTable("tasks").set({ title: "Later title", revision: 1 }).where("id", "=", "task-1").execute();
    const stale = await decide(proposalId, "accept", ownerCookie);
    await db.updateTable("tasks").set({ status: "done", revision: 2 }).where("id", "=", "task-1").execute();
    const superseded = await decide(proposalId, "reject", ownerCookie);

    expect(unknown.status).toBe(400);
    expect(oversized.status).toBe(413);
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ error: { code: "PROPOSAL_STALE" } });
    expect(superseded.status).toBe(409);
    await expect(superseded.json()).resolves.toMatchObject({ error: { code: "PROPOSAL_SUPERSEDED" } });
  });

  it("rejects without task activity and accepts the same reject retry idempotently", async () => {
    const proposalId = await createProposal();
    const rejected = await decide(proposalId, "reject", ownerCookie);
    const retry = await decide(proposalId, "reject", ownerCookie);
    const task = await db
      .selectFrom("tasks")
      .select(["title", "revision"])
      .where("id", "=", "task-1")
      .executeTakeFirst();
    const activity = await db.selectFrom("task_activity_events").select("id").where("task_id", "=", "task-1").execute();

    expect(rejected.status).toBe(200);
    await expect(rejected.json()).resolves.toMatchObject({
      proposal: { id: proposalId, state: "rejected", canReview: false },
      task: { title: "Human title", revision: 0 },
      idempotent: false,
    });
    expect(retry.status).toBe(200);
    await expect(retry.json()).resolves.toMatchObject({ idempotent: true });
    expect(task).toEqual({ title: "Human title", revision: 0 });
    expect(activity).toEqual([]);
  });

  async function createProposal(): Promise<string> {
    const proposal = await db.transaction().execute((trx) =>
      createOrRebaseTaskChangeProposal(trx, {
        taskId: "task-1",
        currentValues: { title: "Human title", priority: "medium", due_at: null },
        fields: [
          {
            field: "title",
            observedRevision: 0,
            baseValue: "Human title",
            proposedValue: "Agent title",
            rationale: "New evidence uses this wording.",
            sourceOccurredAt: "2026-07-27T02:00:00.000Z",
            originAgentOutputId: null,
            evidence: [{ kind: "conversation_message", refId: "101" }],
          },
        ],
        now: "2026-07-27T02:00:00.000Z",
      }),
    );
    return proposal.proposalId;
  }

  function decide(proposalId: string, decision: "accept" | "reject", cookie: string) {
    return app.request(`/api/task-change-proposals/${proposalId}/decision`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
  }

  async function login(email: string): Promise<string> {
    const response = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    return response.headers.get("set-cookie") ?? "";
  }
});
