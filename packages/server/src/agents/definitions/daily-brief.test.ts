import { createHash } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentOutputItemInput,
  type AgentRoute,
  createAgentOutputRepository,
} from "../../db/repositories/agent-outputs";
import { createTaskRepository } from "../../db/repositories/tasks";
import { createUserRepository } from "../../db/repositories/users";
import type { DB, UsersTable } from "../../db/schema";
import { createTestConfig, createTestDb, createTestLogger } from "../../test-utils";
import type { BriefItem } from "../daily-brief-selection";
import {
  DAILY_BRIEF_AGENT_KEY,
  DAILY_BRIEF_AGENT_VERSION,
  DAILY_BRIEF_MEETINGS_SECTION_KEY,
  type TodaysMeeting,
  briefItemToOutputItem,
  buildDailyBriefSkeleton,
  buildTodaysMeetings,
  dailyBriefDefinition,
  enrichItems,
  resolveSelfCompanyEntityIds,
} from "./daily-brief";

const NOW = new Date("2026-06-25T08:00:00.000Z");

async function seedUser(
  db: Kysely<DB>,
  params: { id?: string; email?: string; authRole?: "member" | "admin" } = {},
): Promise<Selectable<UsersTable>> {
  const id = params.id ?? "user-1";
  await db
    .insertInto("users")
    .values({
      id,
      name: "Agent User",
      email: params.email ?? "agent@example.com",
      auth_role: params.authRole ?? "member",
    })
    .execute();
  return db.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
}

async function seedConnectorConfig(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto("connector_configs")
    .values({
      id: "config-1",
      connector_type: "fireflies",
      auth_type: "api_key",
      credentials: "{}",
      created_by: "user-1",
      scope_config: "{}",
    })
    .execute();
}

async function seedEntity(db: Kysely<DB>, params: { id: string; name: string; hotness?: number }): Promise<void> {
  const now = NOW.toISOString();
  await db
    .insertInto("entities")
    .values({
      id: params.id,
      name: params.name,
      source_type: "project",
      subtype: null,
      aliases: null,
      metadata: null,
      source_ref_id: null,
      status: "confirmed",
      hotness: params.hotness ?? 0,
      created_at: now,
      updated_at: now,
      ai_brief: null,
    })
    .execute();
}

async function seedIndexedFile(
  db: Kysely<DB>,
  params: { id: string; sourceUpdatedAt: string; restrictedTo?: string },
): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id: params.id,
      connector_config_id: "config-1",
      provider_file_id: `provider-${params.id}`,
      file_name: `${params.id}.md`,
      file_type: "meeting_transcript",
      content_category: "document",
      source: "fireflies",
      source_path: null,
      provider_url: null,
      content: "brief evidence",
      summary: null,
      context_note: null,
      access_scope_id: null,
      content_hash: null,
      source_updated_at: params.sourceUpdatedAt,
      source_created_at: null,
      synced_at: NOW.toISOString(),
      embedding_status: "pending",
    })
    .execute();

  if (params.restrictedTo) {
    await db.insertInto("file_access").values({ indexed_file_id: params.id, email: params.restrictedTo }).execute();
  }
}

async function seedMention(
  db: Kysely<DB>,
  params: { id: string; entityId: string; fileId: string; mentionedAt?: string },
): Promise<void> {
  await db
    .insertInto("entity_mentions")
    .values({
      id: params.id,
      entity_id: params.entityId,
      indexed_file_id: params.fileId,
      chunk_index: null,
      context_snippet: null,
      confidence: "EXTRACTED",
      source: "test",
      relation: "mentioned",
      mentioned_at: params.mentionedAt ?? NOW.toISOString(),
    })
    .execute();
}

describe("dailyBriefDefinition.buildInstructions", () => {
  it("is static and defers per-user values to the runtime context (prompt-cache safe)", () => {
    const instructions = dailyBriefDefinition.buildInstructions();

    expect(instructions).toContain("runtime context `sections`");
    expect(instructions).toContain("`focus` field");
    expect(instructions).toContain("briefSkeleton.customerUpdates");
    expect(instructions).toContain("briefSkeleton.activeProjects");
    expect(instructions).toContain("briefSkeleton.todos");
    expect(instructions).toContain("todaysMeetings");
    expect(instructions).toContain("identityId");
    expect(instructions).toContain("1-2 sentences");
    expect(instructions).toContain("Never add, drop, merge, or reorder items");
    expect(instructions).toContain("untracked_followups and looks_resolved are entirely server-resolved");

    /** Formatting-only run: no knowledge-graph exploration tools are available. */
    expect(instructions).not.toContain("GetEntityContext");
    expect(instructions).not.toContain("dailyBriefCandidateContext");
    expect(instructions).not.toContain("taskAttention");

    expect(instructions).not.toMatch(/at most \d+ items/);
  });
});

describe("dailyBriefDefinition.buildFallbackOutput", () => {
  function meeting(overrides: Partial<TodaysMeeting> = {}): TodaysMeeting {
    return {
      fileId: "file-meeting",
      startTime: "2026-06-25T09:00:00.000Z",
      title: "Standup",
      via: null,
      sourceUrl: null,
      attendees: [],
      ...overrides,
    };
  }

  it("reports the empty masthead only when the skeleton, meetings, and reminder are all empty", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({});
    expect(fallback?.masthead.summary).toBe("No new activity or open items found for this window.");
  });

  it("does not claim an empty window when the skeleton is empty but a meeting is scheduled", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["meetings"],
      todaysMeetings: [meeting()],
    });
    expect(fallback?.masthead.summary).not.toContain("No new activity or open items found for this window.");
    expect(fallback?.masthead.summary).toContain("1 item");
  });

  it("does not count a meeting when the meetings section is disabled", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["todos"],
      todaysMeetings: [meeting()],
    });
    expect(fallback?.masthead.summary).toBe("No new activity or open items found for this window.");
  });

  it("counts followupReminder pending/looksResolved/untracked items in the fallback total", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["todos", "looks_resolved", "untracked_followups"],
      followupReminder: {
        status: "ok",
        mode: "hybrid",
        pending: [{ taskId: "t1", title: "Follow up", priority: null, parentEntityId: null, assigneeEntityId: null }],
        looksResolved: [],
        untracked: [],
      },
    });
    expect(fallback?.masthead.summary).toContain("1 item");
  });

  it("falls back to the error-path count when the followup reminder read failed", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["untracked_followups"],
      followupReminder: {
        status: "error",
        code: "read_failed",
        retryable: true,
        fallback: [
          {
            candidateId: "c1",
            title: "Untracked item",
            summary: "",
            reviewCode: null,
            parentEntityId: null,
            assigneeEntityId: null,
          },
        ],
      },
    });
    expect(fallback?.masthead.summary).toContain("1 item");
  });

  /** sections deliberately excludes "todos" to prove it drops from the total. */
  it("excludes disabled sections from the total, even when the skeleton has items for them", () => {
    const skeletonWithTodos = {
      windowStart: "",
      windowEnd: "",
      customerUpdates: [],
      activeProjects: [],
      todos: [
        {
          sectionKey: "todos",
          title: "Ship the release",
          summary: "Summary",
          priority: "medium" as const,
          label: "todo",
          knowledgeRefs: { entityIds: [], fileIds: [] },
          sortOrder: 0,
        },
      ],
    };
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["customer_updates", "active_projects"],
      briefSkeleton: skeletonWithTodos,
    });
    expect(fallback?.masthead.summary).toBe("No new activity or open items found for this window.");
  });

  /**
   * "shared-task" is both a skeleton todo and a pending reminder task.
   * reconcileFollowupReminderItems renders it once (dropping the skeleton
   * copy in favor of the durable pending item) and, with a cap of 2 and 2
   * skeleton todos already filling the section, has no remaining slot for
   * "pending-task-2" either. The masthead count must land on the same total
   * the reconciler would actually render, not the raw pending list length.
   */
  it("mirrors the reconciler's cap and skeleton-overlap dedupe for the pending count", () => {
    const skeletonWithTodos = {
      windowStart: "",
      windowEnd: "",
      customerUpdates: [],
      activeProjects: [],
      todos: [
        {
          sectionKey: "todos",
          title: "Shared task, already in the skeleton",
          summary: "Summary",
          priority: "medium" as const,
          label: "todo",
          structuredPayload: { taskId: "shared-task" },
          knowledgeRefs: { entityIds: [], fileIds: [] },
          sortOrder: 0,
        },
        {
          sectionKey: "todos",
          title: "Unrelated skeleton todo",
          summary: "Summary",
          priority: "medium" as const,
          label: "todo",
          structuredPayload: { taskId: "own-task-1" },
          knowledgeRefs: { entityIds: [], fileIds: [] },
          sortOrder: 1,
        },
      ],
    };
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["todos"],
      maxItemsPerSection: 2,
      briefSkeleton: skeletonWithTodos,
      followupReminder: {
        status: "ok",
        mode: "hybrid",
        pending: [
          {
            taskId: "shared-task",
            title: "Shared task",
            priority: null,
            parentEntityId: null,
            assigneeEntityId: null,
          },
          {
            taskId: "pending-task-2",
            title: "New pending",
            priority: null,
            parentEntityId: null,
            assigneeEntityId: null,
          },
        ],
        looksResolved: [],
        untracked: [],
      },
    });
    expect(fallback?.masthead.summary).toContain("2 items");
  });

  /**
   * looksResolved and untracked each get their own section-limit cap in
   * reconcileFollowupReminderItems (`.slice(0, sectionLimit)`), independent
   * of the todos-section remaining-slots math. The fallback masthead count
   * must cap them the same way, not sum the raw list lengths.
   */
  it("caps looksResolved and untracked fallback counts at maxItemsPerSection, like the reconciler's own section slice", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["looks_resolved", "untracked_followups"],
      maxItemsPerSection: 1,
      followupReminder: {
        status: "ok",
        mode: "hybrid",
        pending: [],
        looksResolved: [
          {
            recommendationId: "r1",
            taskId: "t1",
            title: "One",
            rationale: "",
            reviewCode: "AB12",
            parentEntityId: null,
            assigneeEntityId: null,
          },
          {
            recommendationId: "r2",
            taskId: "t2",
            title: "Two",
            rationale: "",
            reviewCode: "CD34",
            parentEntityId: null,
            assigneeEntityId: null,
          },
        ],
        untracked: [
          {
            candidateId: "c1",
            title: "One",
            summary: "",
            reviewCode: null,
            parentEntityId: null,
            assigneeEntityId: null,
          },
          {
            candidateId: "c2",
            title: "Two",
            summary: "",
            reviewCode: null,
            parentEntityId: null,
            assigneeEntityId: null,
          },
        ],
      },
    });
    expect(fallback?.masthead.summary).toContain("2 items");
  });

  /**
   * The reconciler deduplicates untracked entries (uniqueUntracked, by
   * candidateId and source-scoped identity) before slicing to the section
   * cap, so the fallback masthead must count the deduplicated list - raw
   * lengths would overcount when the same untracked candidate appears twice.
   */
  it("counts deduplicated untracked entries, not raw list length", () => {
    const duplicate = {
      candidateId: "c-dup",
      title: "Same follow-up",
      summary: "",
      reviewCode: null,
      parentEntityId: null,
      assigneeEntityId: null,
    };
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["untracked_followups"],
      maxItemsPerSection: 5,
      followupReminder: {
        status: "ok",
        mode: "hybrid",
        pending: [],
        looksResolved: [],
        untracked: [duplicate, { ...duplicate }],
      },
    });
    expect(fallback?.masthead.summary).toContain("1 item");
  });

  /**
   * The reconciler's combined taskIds set (pending + looksResolved +
   * suppressed) removes a skeleton todo whose task id appears in ANY of
   * those states, so the fallback count must drop it too - looksResolved
   * renders that task in its own section, not twice.
   */
  it("drops a skeleton todo claimed by looksResolved from the todos count", () => {
    const fallback = dailyBriefDefinition.buildFallbackOutput?.({
      sections: ["todos", "looks_resolved"],
      maxItemsPerSection: 5,
      briefSkeleton: {
        windowStart: "2026-06-24T08:00:00.000Z",
        windowEnd: "2026-06-25T08:00:00.000Z",
        customerUpdates: [],
        activeProjects: [],
        todos: [
          {
            sectionKey: "todos",
            title: "Resolved already",
            summary: "s",
            priority: "medium",
            label: "todo",
            actionType: "generic",
            actionLabel: "Plan with Sketch",
            actionPrompt: "p",
            sourceUrl: null,
            structuredPayload: { identityKind: "task", identityId: "t-resolved", taskId: "t-resolved" },
            canonicalTaskId: "t-resolved",
            knowledgeRefs: {
              entityIds: [],
              fileIds: [],
              relationshipIds: [],
              mentionIds: [],
              sourceRefIds: [],
              factIds: [],
            },
            sortOrder: 0,
          },
        ],
      },
      followupReminder: {
        status: "ok",
        mode: "hybrid",
        pending: [],
        untracked: [],
        looksResolved: [
          {
            recommendationId: "r1",
            taskId: "t-resolved",
            title: "Resolved already",
            rationale: "",
            reviewCode: "AB12",
            parentEntityId: null,
            assigneeEntityId: null,
          },
        ],
      },
    });

    expect(fallback?.masthead.summary).toContain("1 item");
  });
});

describe("dailyBriefDefinition.onOutputSaved task linking", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedUser(db);
    await db.updateTable("users").set({ email_verified_at: NOW.toISOString() }).where("id", "=", "user-1").execute();
    await db
      .insertInto("entities")
      .values({
        id: "person-1",
        name: "Agent User",
        source_type: "person",
        subtype: null,
        aliases: null,
        metadata: JSON.stringify({ email: "agent@example.com" }),
        source_ref_id: null,
        status: "confirmed",
        hotness: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ai_brief: null,
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function persistItems(items: AgentOutputItemInput[]) {
    const repo = createAgentOutputRepository(db);
    const running = await repo.createRunning({
      agentKey: "daily_brief",
      agentVersion: "test",
      userId: "user-1",
      outputDate: "2026-07-17",
      timezone: "UTC",
      triggerType: "manual",
    });
    const refs = await repo.completeOutput({
      outputId: running.row.id,
      masthead: { title: "Daily Brief", summary: "Summary" },
      rawPayload: {},
      items,
    });
    return {
      outputId: running.row.id,
      persistedItems: refs.map((ref, index) => ({ id: ref.id, item: items[index] })),
    };
  }

  function todo(
    title: string,
    options: {
      projectId?: string;
      fileIds?: string[];
      canonicalTaskId?: string;
      sortOrder?: number;
      priority?: "high" | "medium" | "low";
    } = {},
  ): AgentOutputItemInput {
    return {
      sectionKey: "todos",
      title,
      summary: `${title} snapshot`,
      priority: options.priority ?? "medium",
      label: "todo",
      canonicalTaskId: options.canonicalTaskId,
      structuredPayload: {
        assigneeEntityId: "person-1",
        assigneeName: "Agent User",
      },
      knowledgeRefs: {
        entityIds: options.projectId ? [options.projectId] : [],
        fileIds: options.fileIds ?? ["file-1"],
      },
      sortOrder: options.sortOrder ?? 0,
    };
  }

  async function runHook(params: {
    outputId: string;
    persistedItems: Array<{ id: string; item: AgentOutputItemInput }>;
    items?: AgentOutputItemInput[];
    logger?: ReturnType<typeof createTestLogger>;
  }) {
    await dailyBriefDefinition.onOutputSaved?.({
      db,
      config: createTestConfig(),
      logger: params.logger ?? createTestLogger(),
      userId: "user-1",
      outputId: params.outputId,
      items: params.items ?? params.persistedItems.map((entry) => entry.item),
      persistedItems: params.persistedItems,
      createTasks: true,
      runtimeContext: {},
    });
  }

  it("links an upserted task to the exact persisted item", async () => {
    await seedEntity(db, { id: "project-a", name: "Project A" });
    const item = todo("Prepare launch plan", { projectId: "project-a" });
    const persisted = await persistItems([item]);

    await runHook(persisted);

    const row = await db
      .selectFrom("agent_output_items")
      .innerJoin("tasks", "tasks.id", "agent_output_items.task_id")
      .select(["agent_output_items.id", "tasks.parent_entity_id"])
      .where("agent_output_items.id", "=", persisted.persistedItems[0].id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ id: persisted.persistedItems[0].id, parent_entity_id: "project-a" });
    const activity = await db
      .selectFrom("task_activity_events")
      .innerJoin("tasks", "tasks.id", "task_activity_events.task_id")
      .select([
        "task_activity_events.event_kind",
        "task_activity_events.actor_type",
        "task_activity_events.actor_key",
        "task_activity_events.surface",
        "task_activity_events.source_agent_output_id",
      ])
      .where("tasks.parent_entity_id", "=", "project-a")
      .execute();
    expect(activity).toHaveLength(2);
    expect(activity).toEqual(
      expect.arrayContaining([
        {
          event_kind: "created",
          actor_type: "agent",
          actor_key: "daily_brief",
          surface: "daily_brief",
          source_agent_output_id: persisted.outputId,
        },
        {
          event_kind: "evidence_added",
          actor_type: "agent",
          actor_key: "daily_brief",
          surface: "daily_brief",
          source_agent_output_id: persisted.outputId,
        },
      ]),
    );
  });

  it("records a meaningful Brief task field change once across re-emission", async () => {
    await seedEntity(db, { id: "project-a", name: "Project A" });
    const initial = await persistItems([todo("Prepare launch plan", { projectId: "project-a" })]);
    await runHook(initial);
    const changed = await persistItems([todo("Prepare launch plan", { projectId: "project-a", priority: "high" })]);

    await runHook(changed);
    await runHook(changed);

    const task = await db
      .selectFrom("tasks")
      .select(["id", "priority"])
      .where("parent_entity_id", "=", "project-a")
      .executeTakeFirstOrThrow();
    expect(task.priority).toBe("high");
    await expect(
      db
        .selectFrom("task_activity_events")
        .select(["event_kind", "changes_json", "source_agent_output_id"])
        .where("task_id", "=", task.id)
        .orderBy("event_kind")
        .execute(),
    ).resolves.toEqual([
      {
        event_kind: "created",
        changes_json: null,
        source_agent_output_id: initial.outputId,
      },
      {
        event_kind: "evidence_added",
        changes_json: null,
        source_agent_output_id: initial.outputId,
      },
      {
        event_kind: "fields_changed",
        changes_json: JSON.stringify({ priority: { before: "medium", after: "high" } }),
        source_agent_output_id: changed.outputId,
      },
    ]);
  });

  it("links a collated structural task", async () => {
    await seedEntity(db, { id: "project-a", name: "Project A" });
    await db
      .insertInto("tasks")
      .values({
        id: "structural-task",
        parent_entity_id: "project-a",
        source: "linear",
        title: "Prepare launch plan",
        normalized_title: "prepare launch plan",
        status: "open",
        status_authority: "external",
        provenance: "structural",
        source_task_id: "LIN-1",
      })
      .execute();
    const persisted = await persistItems([todo("Prepare launch plan", { projectId: "project-a" })]);

    await runHook(persisted);

    await expect(
      db
        .selectFrom("agent_output_items")
        .select("task_id")
        .where("id", "=", persisted.persistedItems[0].id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ task_id: "structural-task" });
    await expect(
      db
        .selectFrom("task_activity_events")
        .select(["task_id", "event_kind"])
        .where("task_id", "=", "structural-task")
        .execute(),
    ).resolves.toEqual([{ task_id: "structural-task", event_kind: "evidence_added" }]);
  });

  it("leaves skipped promotion unlinked", async () => {
    const persisted = await persistItems([todo("No evidence task", { fileIds: [] })]);

    await runHook(persisted);

    await expect(
      db
        .selectFrom("agent_output_items")
        .select("task_id")
        .where("id", "=", persisted.persistedItems[0].id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ task_id: null });
  });

  it("rolls back task creation and leaves the item unlinked when promotion fails", async () => {
    await seedEntity(db, { id: "project-a", name: "Project A" });
    const persisted = await persistItems([todo("Fail promotion", { projectId: "project-a" })]);
    await db.schema.dropTable("task_evidence").execute();
    const logger = createTestLogger();
    const warn = vi.spyOn(logger, "warn");

    await runHook({ ...persisted, logger });

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ outputId: persisted.outputId, userId: "user-1" }),
      "Daily Brief: task promotion failed",
    );
    await expect(db.selectFrom("tasks").select("id").execute()).resolves.toEqual([]);
    await expect(
      db
        .selectFrom("agent_output_items")
        .select("task_id")
        .where("id", "=", persisted.persistedItems[0].id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ task_id: null });
  });

  it("skips promotion for a server-linked durable item", async () => {
    await db
      .insertInto("tasks")
      .values({
        id: "durable-task",
        source: "summary",
        title: "Durable task",
        normalized_title: "durable task",
        status: "open",
        status_authority: "local",
        provenance: "summary",
        source_task_id: "durable-task",
        created_by_user_id: "user-1",
      })
      .execute();
    const persisted = await persistItems([todo("Durable task", { canonicalTaskId: "durable-task" })]);
    await db.schema.dropTable("task_evidence").execute();
    const logger = createTestLogger();
    const warn = vi.spyOn(logger, "warn");

    await runHook({ ...persisted, logger });

    expect(warn).not.toHaveBeenCalled();
    await expect(
      db
        .selectFrom("agent_output_items")
        .select("task_id")
        .where("id", "=", persisted.persistedItems[0].id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ task_id: "durable-task" });
  });

  it("attaches same-title todos to their exact persisted ids without title matching", async () => {
    await seedEntity(db, { id: "project-a", name: "Project A" });
    await seedEntity(db, { id: "project-b", name: "Project B" });
    const items = [
      todo("Send revised proposal", { projectId: "project-a", sortOrder: 0 }),
      todo("Send revised proposal", { projectId: "project-b", sortOrder: 1 }),
    ];
    const persisted = await persistItems(items);

    await runHook(persisted);

    const rows = await db
      .selectFrom("agent_output_items")
      .innerJoin("tasks", "tasks.id", "agent_output_items.task_id")
      .select(["agent_output_items.id", "tasks.parent_entity_id"])
      .where("agent_output_items.agent_output_id", "=", persisted.outputId)
      .orderBy("agent_output_items.sort_order", "asc")
      .execute();
    expect(rows).toEqual([
      { id: persisted.persistedItems[0].id, parent_entity_id: "project-a" },
      { id: persisted.persistedItems[1].id, parent_entity_id: "project-b" },
    ]);
  });
});

async function seedCalendarEvent(
  db: Kysely<DB>,
  params: {
    id: string;
    startTime: string;
    title?: string;
    sourcePath?: string | null;
    providerUrl?: string | null;
    archived?: boolean;
    restrictedTo?: string;
    connectorConfigId?: string;
    threadId?: string;
    allDay?: boolean;
  },
): Promise<void> {
  await db
    .insertInto("indexed_files")
    .values({
      id: params.id,
      connector_config_id: params.connectorConfigId ?? "cal-reader",
      provider_file_id: `cal-${params.id}`,
      thread_id: params.threadId ?? null,
      file_name: params.title ?? params.id,
      file_type: "calendar_event",
      content_category: "document",
      source: "google_calendar",
      source_path: params.sourcePath ?? "Google Calendar / Work",
      provider_url: params.providerUrl ?? `https://calendar.google.com/${params.id}`,
      content: "calendar event",
      is_archived: params.archived ? 1 : 0,
      is_all_day: params.allDay ? 1 : 0,
      source_updated_at: params.startTime,
      source_created_at: params.startTime,
      synced_at: NOW.toISOString(),
      embedding_status: "pending",
    })
    .execute();

  if (params.restrictedTo) {
    await db.insertInto("file_access").values({ indexed_file_id: params.id, email: params.restrictedTo }).execute();
  }
}

async function seedCalendarConnector(db: Kysely<DB>, params: { id: string; createdBy: string }): Promise<void> {
  await db
    .insertInto("connector_configs")
    .values({
      id: params.id,
      connector_type: "google_calendar",
      auth_type: "oauth",
      credentials: "{}",
      created_by: params.createdBy,
      scope_config: "{}",
    })
    .execute();
}

async function seedAttendeeFact(
  db: Kysely<DB>,
  params: { id: string; fileId: string; name: string; email?: string | null },
): Promise<void> {
  await db
    .insertInto("indexed_file_facts")
    .values({
      id: params.id,
      indexed_file_id: params.fileId,
      source: "google_calendar",
      fact_type: "attendee",
      relation: "attendee",
      subject_name: params.name,
      subject_email: params.email ?? null,
      fact_key: `${params.fileId}:${params.email ?? params.name}`,
    })
    .execute();
}

async function seedPerson(db: Kysely<DB>, params: { id: string; name: string; email: string }): Promise<void> {
  const now = NOW.toISOString();
  await db
    .insertInto("entities")
    .values({
      id: params.id,
      name: params.name,
      source_type: "person",
      subtype: null,
      aliases: null,
      metadata: null,
      source_ref_id: null,
      status: "confirmed",
      hotness: 0,
      created_at: now,
      updated_at: now,
      ai_brief: null,
    })
    .execute();
  await db
    .insertInto("entity_contact_points")
    .values({ id: `cp-${params.id}`, entity_id: params.id, kind: "email", value: params.email, source: "test" })
    .execute();
}

const MEETINGS_RUNTIME_PARAMS = {
  outputDate: "2026-06-25",
  timezone: "UTC",
  now: NOW,
  adminCanReadAllFiles: false,
  contentUserEmails: ["agent@example.com"],
};

describe("buildTodaysMeetings", () => {
  let db: Kysely<DB>;
  let user: Selectable<UsersTable>;

  beforeEach(async () => {
    db = await createTestDb();
    user = await seedUser(db);
    await seedConnectorConfig(db);
    await seedCalendarConnector(db, { id: "cal-reader", createdBy: "user-1" });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("builds today's meetings sorted by start, resolving attendees to person entities", async () => {
    await seedPerson(db, { id: "person-jane", name: "Jane Doe", email: "jane@example.com" });
    await seedCalendarEvent(db, { id: "evt-late", startTime: "2026-06-25T14:00:00.000Z", title: "Late sync" });
    await seedCalendarEvent(db, { id: "evt-early", startTime: "2026-06-25T09:00:00.000Z", title: "Early standup" });
    await seedAttendeeFact(db, { id: "f1", fileId: "evt-early", name: "Jane Doe", email: "JANE@example.com" });
    await seedAttendeeFact(db, { id: "f2", fileId: "evt-early", name: "Bob Stone", email: "bob@example.com" });

    const meetings = await buildTodaysMeetings({ db, user, ...MEETINGS_RUNTIME_PARAMS });

    expect(meetings.map((meeting) => meeting.fileId)).toEqual(["evt-early", "evt-late"]);
    expect(meetings[0]).toMatchObject({
      title: "Early standup",
      startTime: "2026-06-25T09:00:00.000Z",
      via: "Work",
      sourceUrl: "https://calendar.google.com/evt-early",
    });
    expect(meetings[0].attendees).toEqual([
      { name: "Jane Doe", email: "jane@example.com", entityId: "person-jane" },
      { name: "Bob Stone", email: "bob@example.com", entityId: null },
    ]);
    expect(meetings[1].attendees).toEqual([]);
  });

  it("excludes all-day events by flag but keeps timed meetings that start at UTC midnight", async () => {
    await seedCalendarEvent(db, {
      id: "evt-all-day",
      startTime: "2026-06-25T00:00:00.000Z",
      title: "Team offsite",
      allDay: true,
    });
    await seedCalendarEvent(db, {
      id: "evt-midnight-utc",
      startTime: "2026-06-25T00:00:00.000Z",
      title: "5:30 AM IST standup",
    });
    await seedCalendarEvent(db, { id: "evt-timed", startTime: "2026-06-25T09:00:00.000Z", title: "Standup" });

    const utcMeetings = await buildTodaysMeetings({ db, user, ...MEETINGS_RUNTIME_PARAMS });
    expect(utcMeetings.map((meeting) => meeting.fileId)).toEqual(["evt-midnight-utc", "evt-timed"]);

    const istMeetings = await buildTodaysMeetings({
      db,
      user,
      ...MEETINGS_RUNTIME_PARAMS,
      timezone: "Asia/Kolkata",
    });
    expect(istMeetings.map((meeting) => meeting.fileId)).toEqual(["evt-midnight-utc", "evt-timed"]);
  });

  it("excludes archived events, events outside the day, and files the reader cannot see", async () => {
    await seedCalendarEvent(db, { id: "evt-today", startTime: "2026-06-25T10:00:00.000Z" });
    await seedCalendarEvent(db, { id: "evt-archived", startTime: "2026-06-25T11:00:00.000Z", archived: true });
    await seedCalendarEvent(db, { id: "evt-tomorrow", startTime: "2026-06-26T10:00:00.000Z" });
    await seedCalendarEvent(db, {
      id: "evt-restricted",
      startTime: "2026-06-25T12:00:00.000Z",
      restrictedTo: "someone-else@example.com",
    });

    const meetings = await buildTodaysMeetings({ db, user, ...MEETINGS_RUNTIME_PARAMS });

    expect(meetings.map((meeting) => meeting.fileId)).toEqual(["evt-today"]);
  });

  it("collapses duplicate calendar copies of one event, keeping the reader-owned copy", async () => {
    await seedUser(db, { id: "coworker", email: "coworker@example.com" });
    await seedCalendarConnector(db, { id: "cal-coworker", createdBy: "coworker" });

    await seedCalendarEvent(db, {
      id: "evt-coworker-copy",
      startTime: "2026-06-25T09:00:00.000Z",
      title: "Shared sync",
      threadId: "shared-invite@google.com",
      connectorConfigId: "cal-coworker",
      restrictedTo: "agent@example.com",
    });
    await seedCalendarEvent(db, {
      id: "evt-reader-copy",
      startTime: "2026-06-25T09:00:00.000Z",
      title: "Shared sync",
      threadId: "shared-invite@google.com",
      connectorConfigId: "cal-reader",
      restrictedTo: "agent@example.com",
    });

    const meetings = await buildTodaysMeetings({ db, user, ...MEETINGS_RUNTIME_PARAMS });

    expect(meetings).toHaveLength(1);
    expect(meetings[0].fileId).toBe("evt-reader-copy");
  });

  it("drops a meeting visible only through a coworker's calendar copy (declined / not on my calendar)", async () => {
    await seedUser(db, { id: "coworker", email: "coworker@example.com" });
    await seedCalendarConnector(db, { id: "cal-coworker", createdBy: "coworker" });

    await seedCalendarEvent(db, {
      id: "evt-declined-coworker-copy",
      startTime: "2026-06-25T09:00:00.000Z",
      title: "Invite the reader declined",
      threadId: "declined-invite@google.com",
      connectorConfigId: "cal-coworker",
      restrictedTo: "agent@example.com",
    });

    const meetings = await buildTodaysMeetings({ db, user, ...MEETINGS_RUNTIME_PARAMS });

    expect(meetings).toEqual([]);
  });

  it("scopes an admin's meetings to their own calendar even with the read-all bypass", async () => {
    const admin = await seedUser(db, { id: "admin-1", email: "admin@example.com", authRole: "admin" });
    await seedCalendarConnector(db, { id: "cal-admin", createdBy: "admin-1" });
    await seedCalendarEvent(db, {
      id: "evt-mine",
      startTime: "2026-06-25T09:00:00.000Z",
      connectorConfigId: "cal-admin",
      restrictedTo: "admin@example.com",
    });
    await seedCalendarEvent(db, {
      id: "evt-someone-else",
      startTime: "2026-06-25T10:00:00.000Z",
      restrictedTo: "other-person@example.com",
    });

    const meetings = await buildTodaysMeetings({
      db,
      user: admin,
      outputDate: "2026-06-25",
      timezone: "UTC",
      now: NOW,
      adminCanReadAllFiles: true,
      contentUserEmails: undefined,
    });

    expect(meetings.map((meeting) => meeting.fileId)).toEqual(["evt-mine"]);
  });
});

describe("enrichItems", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await seedConnectorConfig(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function seedFileWithProviderUrl(id: string, providerUrl: string | null): Promise<void> {
    await db
      .insertInto("indexed_files")
      .values({
        id,
        connector_config_id: "config-1",
        provider_file_id: `provider-${id}`,
        file_name: `${id}.md`,
        file_type: "document",
        content_category: "document",
        source: "fireflies",
        source_path: null,
        provider_url: providerUrl,
        content: "brief evidence",
        summary: null,
        context_note: null,
        access_scope_id: null,
        content_hash: null,
        source_updated_at: NOW.toISOString(),
        source_created_at: null,
        synced_at: NOW.toISOString(),
        embedding_status: "pending",
      })
      .execute();
  }

  function todoWithSourceUrl(sourceUrl: string | undefined, fileIds: string[]): AgentOutputItemInput {
    return {
      sectionKey: "todos",
      title: "Brief todo",
      summary: "Summary",
      priority: "high",
      label: "todo",
      sourceUrl,
      knowledgeRefs: { entityIds: [], fileIds },
      sortOrder: 0,
    };
  }

  it("uses the referenced file's provider URL instead of an agent-provided source URL", async () => {
    await seedFileWithProviderUrl("safe-source-file", "https://docs.example.com/source");

    const [item] = await enrichItems(db, [todoWithSourceUrl("javascript:alert(1)", ["safe-source-file"])]);

    expect(item.sourceUrl).toBe("https://docs.example.com/source");
  });

  it("drops the agent-provided source URL when the referenced file has no provider URL", async () => {
    await seedFileWithProviderUrl("source-file-without-url", null);

    const [item] = await enrichItems(db, [
      todoWithSourceUrl("https://phishing.example.com/source", ["source-file-without-url"]),
    ]);

    expect(item.sourceUrl).toBeNull();
  });
});

describe("resolveSelfCompanyEntityIds", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  /**
   * A user can log in with a freemail address but connect their work account:
   * the corporate domain must then come from the provider identity, or the
   * tenant's own company slips into customer_updates for every reader.
   */
  it("resolves the corporate domain from a connected provider identity when the login email is freemail", async () => {
    await db
      .insertInto("users")
      .values({ id: "u-freemail", name: "Free", email: "free@gmail.com", type: "human", auth_role: "member" })
      .execute();
    await db
      .insertInto("user_provider_identities")
      .values({
        id: "upi-freemail",
        user_id: "u-freemail",
        provider: "google",
        provider_user_id: "gid-1",
        provider_email: "free@acme.com",
        access_token: null,
        refresh_token: null,
        token_expires_at: null,
      })
      .execute();
    await db
      .insertInto("entities")
      .values({
        id: "company-acme",
        name: "Acme",
        source_type: "company",
        subtype: null,
        aliases: null,
        metadata: null,
        source_ref_id: null,
        status: "confirmed",
        hotness: 0,
        created_at: "2026-06-24T08:00:00.000Z",
        updated_at: "2026-06-24T08:00:00.000Z",
      })
      .execute();
    await db
      .insertInto("entity_domains")
      .values({
        id: "dom-acme",
        entity_id: "company-acme",
        domain: "acme.com",
        kind: "corporate",
        is_primary: 1,
        confidence: 1,
        source: "test",
      })
      .execute();

    const selfCompanyIds = await resolveSelfCompanyEntityIds(db, null);

    expect(selfCompanyIds.has("company-acme")).toBe(true);
  });

  it("matches the org name only at a word boundary, never as a bare prefix", async () => {
    const seedCompany = async (id: string, name: string) => {
      await db
        .insertInto("entities")
        .values({
          id,
          name,
          source_type: "company",
          subtype: null,
          aliases: null,
          metadata: null,
          source_ref_id: null,
          status: "confirmed",
          hotness: 0,
          created_at: "2026-06-24T08:00:00.000Z",
          updated_at: "2026-06-24T08:00:00.000Z",
        })
        .execute();
    };
    await seedCompany("company-meta", "Meta");
    await seedCompany("company-meta-platforms", "Meta Platforms");
    await seedCompany("company-meta-inc", "Meta, Inc.");
    await seedCompany("company-metadata", "Metadata Inc");

    const selfCompanyIds = await resolveSelfCompanyEntityIds(db, "Meta");

    expect(selfCompanyIds.has("company-meta")).toBe(true);
    expect(selfCompanyIds.has("company-meta-platforms")).toBe(true);
    expect(selfCompanyIds.has("company-meta-inc")).toBe(true);
    expect(selfCompanyIds.has("company-metadata")).toBe(false);
  });
});

describe("buildDailyBriefSkeleton", () => {
  let db: Kysely<DB>;
  const WINDOW_START = "2026-06-24T08:00:00.000Z";
  const NOW_FOR_SKELETON = new Date("2026-06-25T08:00:00.000Z");

  beforeEach(async () => {
    db = await createTestDb();
    await seedConnectorConfig(db);
    await db
      .insertInto("entities")
      .values({
        id: "person-reader",
        name: "Reader Person",
        source_type: "person",
        subtype: null,
        aliases: null,
        metadata: null,
        source_ref_id: null,
        status: "confirmed",
        hotness: 0,
        created_at: WINDOW_START,
        updated_at: WINDOW_START,
        ai_brief: null,
      })
      .execute();
  });

  afterEach(async () => {
    await db.destroy();
  });

  /**
   * Structural tasks are minted from a connector file in production and
   * always carry evidence; seeds one visible to "agent@example.com" (the
   * reader in this describe block) so these fixtures pass the pool's
   * visible-evidence gate the same way a real structural task would. Dated
   * just before WINDOW_START (not `updatedAt`, which callers set inside the
   * window) so it grants visibility without also flipping the task into the
   * "moved" bucket ahead of its intended bucket (overdue, backlog, etc).
   */
  async function seedAssignedTask(id: string, updatedAt: string, dueAt: string | null = null): Promise<void> {
    await db
      .insertInto("tasks")
      .values({
        id,
        parent_entity_id: null,
        parent_source_ref: null,
        parent_name: null,
        source: "linear",
        external_ref: null,
        title: "Ship the release",
        normalized_title: "ship the release",
        status: "open",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: "person-reader",
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: dueAt,
        provenance: "structural",
        source_task_id: id,
        created_by_user_id: null,
        updated_at: updatedAt,
        status_changed_at: null,
        valid_from: NOW_FOR_SKELETON.toISOString(),
        valid_to: null,
        created_at: WINDOW_START,
      })
      .execute();
    const fileId = `${id}-evidence-file`;
    await db
      .insertInto("indexed_files")
      .values({
        id: fileId,
        connector_config_id: "config-1",
        provider_file_id: fileId,
        file_name: `${fileId}.md`,
        file_type: "message",
        content_category: "document",
        source: "linear",
        source_updated_at: "2026-06-23T18:00:00.000Z",
        is_archived: 0,
        synced_at: NOW_FOR_SKELETON.toISOString(),
      })
      .execute();
    await db.insertInto("file_access").values({ indexed_file_id: fileId, email: "agent@example.com" }).execute();
    await db.insertInto("task_evidence").values({ task_id: id, kind: "file", ref_id: fileId }).execute();
  }

  it("produces byte-identical structured items across two runs against the same frozen DB state", async () => {
    await seedAssignedTask("task-1", "2026-06-24T18:00:00.000Z");
    await seedAssignedTask("task-2", "2026-06-24T19:00:00.000Z");

    const input = {
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    };

    const first = await buildDailyBriefSkeleton(input);
    const second = await buildDailyBriefSkeleton(input);

    expect(first).toEqual(second);
    expect(first.todos.length).toBeGreaterThan(0);
  });

  /**
   * A connector write that lands after windowEnd (the run instant) but
   * before the evidence query executes must not count: recency would then
   * depend on when the query ran, not on the window, breaking same-anchor
   * determinism. A structural task whose only evidence is post-window has no
   * usable visible evidence and drops from the pool entirely.
   */
  it("ignores task evidence dated after windowEnd", async () => {
    await seedAssignedTask("task-late", "2026-06-24T18:00:00.000Z");
    await db
      .updateTable("indexed_files")
      .set({ source_updated_at: "2026-06-25T09:00:00.000Z" })
      .where("id", "=", "task-late-evidence-file")
      .execute();

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.todos.filter((item) => item.structuredPayload?.taskId === "task-late")).toEqual([]);
  });

  /** dueAt is 15 days before NOW_FOR_SKELETON, well past the 14-day overdue threshold. */
  it("appends composeTodos' stale-digest notes as a trailing todos item", async () => {
    await seedAssignedTask("task-overdue", "2026-06-24T18:00:00.000Z", "2026-06-10T00:00:00.000Z");

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const noteItem = skeleton.todos.find((item) => item.structuredPayload?.identityKind === "note");
    expect(noteItem?.summary).toContain("overdue");
  });

  async function seedCompanyEntity(id: string, name: string): Promise<void> {
    await db
      .insertInto("entities")
      .values({
        id,
        name,
        source_type: "company",
        subtype: null,
        aliases: null,
        metadata: null,
        source_ref_id: null,
        status: "confirmed",
        hotness: 0,
        created_at: WINDOW_START,
        updated_at: WINDOW_START,
        ai_brief: null,
      })
      .execute();
  }

  async function seedIndexedFile(id: string, source: string, sourceUpdatedAt: string): Promise<void> {
    await db
      .insertInto("indexed_files")
      .values({
        id,
        connector_config_id: "config-1",
        provider_file_id: id,
        file_name: `${id}.md`,
        file_type: "message",
        content_category: "document",
        source,
        source_updated_at: sourceUpdatedAt,
        is_archived: 0,
        synced_at: NOW_FOR_SKELETON.toISOString(),
      })
      .execute();
  }

  async function seedEntityMention(id: string, entityId: string, fileId: string, mentionedAt: string): Promise<void> {
    await db
      .insertInto("entity_mentions")
      .values({
        id,
        entity_id: entityId,
        indexed_file_id: fileId,
        chunk_index: null,
        context_snippet: null,
        confidence: "EXTRACTED",
        source: "test",
        relation: "mentioned",
        mentioned_at: mentionedAt,
      })
      .execute();
  }

  async function grantFileAccess(fileId: string, email: string): Promise<void> {
    await db.insertInto("file_access").values({ indexed_file_id: fileId, email }).execute();
  }

  async function seedPreviousBriefOutput(params: {
    id: string;
    generatedAt: string;
    sourceKey?: string;
    items: Array<{ sectionKey: string; label: string; identityId: string; carryAgeDays: number }>;
  }): Promise<void> {
    await db
      .insertInto("agent_outputs")
      .values({
        id: params.id,
        agent_key: DAILY_BRIEF_AGENT_KEY,
        user_id: "user-1",
        source_key: params.sourceKey ?? "",
        output_date: params.generatedAt.slice(0, 10),
        timezone: "UTC",
        status: "completed",
        trigger_type: "manual",
        agent_version: DAILY_BRIEF_AGENT_VERSION,
        generated_at: params.generatedAt,
        created_at: params.generatedAt,
        updated_at: params.generatedAt,
      })
      .execute();
    if (params.items.length === 0) return;
    await db
      .insertInto("agent_output_items")
      .values(
        params.items.map((item, index) => ({
          id: `${params.id}-item-${index}`,
          agent_output_id: params.id,
          section_key: item.sectionKey,
          title: "Prior item",
          summary: "Prior summary",
          priority: "medium",
          label: item.label,
          display_ref: null,
          action_type: null,
          action_label: null,
          action_prompt: null,
          knowledge_refs_json: JSON.stringify({ entityIds: [item.identityId], fileIds: [] }),
          source_url: null,
          structured_payload_json: JSON.stringify({
            identityKind: "entity",
            identityId: item.identityId,
            entityId: item.identityId,
            reason: "new_activity_in_window",
            carryAgeDays: item.carryAgeDays,
          }),
          sort_order: index,
        })),
      )
      .execute();
  }

  /**
   * Old evidence, before the window: a gmail file that never passes the
   * two-way check, so only carriedEntityIds keeps ent-acme in the pool.
   */
  it("carries an entity with no new activity as carried_no_change, aging it by one day", async () => {
    await seedCompanyEntity("ent-acme", "Acme Co");
    await seedIndexedFile("file-old", "gmail", "2026-06-20T08:00:00.000Z");
    await seedEntityMention("m-old", "ent-acme", "file-old", "2026-06-20T08:00:00.000Z");
    await grantFileAccess("file-old", "agent@example.com");
    await seedPreviousBriefOutput({
      id: "prev-output-1",
      generatedAt: WINDOW_START,
      items: [{ sectionKey: "customer_updates", label: "warm", identityId: "ent-acme", carryAgeDays: 0 }],
    });

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const carried = skeleton.customerUpdates.find((item) => item.structuredPayload?.identityId === "ent-acme");
    expect(carried?.structuredPayload?.reason).toBe("carried_no_change");
    expect(carried?.structuredPayload?.carryAgeDays).toBe(1);
    expect(carried?.summary).toContain("No change since");
  });

  it("suppresses an entity already carried once, instead of carrying it a second day", async () => {
    await seedCompanyEntity("ent-acme", "Acme Co");
    await seedIndexedFile("file-old", "gmail", "2026-06-20T08:00:00.000Z");
    await seedEntityMention("m-old", "ent-acme", "file-old", "2026-06-20T08:00:00.000Z");
    await grantFileAccess("file-old", "agent@example.com");
    /** Already carried once in the previous run: this run must expire it. */
    await seedPreviousBriefOutput({
      id: "prev-output-1",
      generatedAt: WINDOW_START,
      items: [{ sectionKey: "customer_updates", label: "warm", identityId: "ent-acme", carryAgeDays: 1 }],
    });

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.customerUpdates.some((item) => item.structuredPayload?.identityId === "ent-acme")).toBe(false);
  });

  /** In-window fireflies evidence: real new activity, no two-way gate needed. */
  it("resets carryAgeDays to 0 when a carried entity gets new in-window activity", async () => {
    await seedCompanyEntity("ent-acme", "Acme Co");
    await seedIndexedFile("file-new", "fireflies", "2026-06-24T20:00:00.000Z");
    await seedEntityMention("m-new", "ent-acme", "file-new", "2026-06-24T20:00:00.000Z");
    await grantFileAccess("file-new", "agent@example.com");
    await seedPreviousBriefOutput({
      id: "prev-output-1",
      generatedAt: WINDOW_START,
      items: [{ sectionKey: "customer_updates", label: "warm", identityId: "ent-acme", carryAgeDays: 1 }],
    });

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const carried = skeleton.customerUpdates.find((item) => item.structuredPayload?.identityId === "ent-acme");
    expect(carried?.structuredPayload?.reason).toBe("carried_with_new_activity");
    expect(carried?.structuredPayload?.carryAgeDays).toBe(0);
  });

  async function seedStructuralTask(params: {
    id: string;
    title: string;
    updatedAt: string;
    dueAt?: string | null;
  }): Promise<void> {
    await db
      .insertInto("tasks")
      .values({
        id: params.id,
        parent_entity_id: null,
        parent_source_ref: null,
        parent_name: null,
        source: "linear",
        external_ref: null,
        title: params.title,
        normalized_title: params.title.toLowerCase(),
        status: "open",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: "person-reader",
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: params.dueAt ?? null,
        provenance: "structural",
        source_task_id: params.id,
        created_by_user_id: null,
        updated_at: params.updatedAt,
        status_changed_at: null,
        valid_from: NOW_FOR_SKELETON.toISOString(),
        valid_to: null,
        created_at: WINDOW_START,
      })
      .execute();
  }

  async function seedTaskEvidence(taskId: string, fileId: string): Promise<void> {
    await db.insertInto("task_evidence").values({ task_id: taskId, kind: "file", ref_id: fileId }).execute();
  }

  /**
   * Evidence dated before WINDOW_START so it doesn't also land the task in
   * the "moved" bucket - the point under test is pool inclusion, not
   * bucketing.
   */
  it("excludes a structural todo whose only evidence is invisible to the reader, but includes it for admin bypass", async () => {
    await seedStructuralTask({
      id: "task-invisible",
      title: "Fix the invisible bug",
      updatedAt: "2026-06-24T18:00:00.000Z",
    });
    await seedIndexedFile("file-invisible", "gmail", "2026-06-23T18:00:00.000Z");
    await grantFileAccess("file-invisible", "someone-else@example.com");
    await seedTaskEvidence("task-invisible", "file-invisible");

    const forReader = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });
    expect(forReader.todos.some((item) => item.structuredPayload?.identityId === "task-invisible")).toBe(false);

    const forAdmin = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: undefined,
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });
    expect(forAdmin.todos.some((item) => item.structuredPayload?.identityId === "task-invisible")).toBe(true);
  });

  it("filters a structural todo's displayed evidence to files the reader can see", async () => {
    await seedStructuralTask({
      id: "task-mixed-evidence",
      title: "Review the mixed evidence task",
      updatedAt: "2026-06-24T18:00:00.000Z",
    });
    await seedIndexedFile("file-visible-evidence", "gmail", "2026-06-23T18:00:00.000Z");
    await grantFileAccess("file-visible-evidence", "agent@example.com");
    await seedIndexedFile("file-hidden-evidence", "gmail", "2026-06-23T19:00:00.000Z");
    await grantFileAccess("file-hidden-evidence", "someone-else@example.com");
    await seedTaskEvidence("task-mixed-evidence", "file-visible-evidence");
    await seedTaskEvidence("task-mixed-evidence", "file-hidden-evidence");

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const item = skeleton.todos.find((entry) => entry.structuredPayload?.identityId === "task-mixed-evidence");
    expect(item).toBeDefined();
    expect(item?.knowledgeRefs.fileIds).toEqual(["file-visible-evidence"]);
  });

  /**
   * Evidence dated before WINDOW_START on all three: satisfies the
   * visible-evidence pool gate without landing any of them in the "moved"
   * bucket, which would change which bucket each falls into. task-overdue's
   * dueAt is 15 days before NOW_FOR_SKELETON, well past the 14-day overdue
   * threshold, generating the stale-digest note.
   */
  it("trims a cap-full section to make room for its trailing note, keeping the total at cap", async () => {
    const CAP = 2;
    await seedStructuralTask({ id: "task-a", title: "Ship feature A", updatedAt: "2026-06-24T18:00:00.000Z" });
    await seedIndexedFile("task-a-evidence-file", "linear", "2026-06-23T18:00:00.000Z");
    await grantFileAccess("task-a-evidence-file", "agent@example.com");
    await seedTaskEvidence("task-a", "task-a-evidence-file");

    await seedStructuralTask({ id: "task-b", title: "Ship feature B", updatedAt: "2026-06-24T19:00:00.000Z" });
    await seedIndexedFile("task-b-evidence-file", "linear", "2026-06-23T19:00:00.000Z");
    await grantFileAccess("task-b-evidence-file", "agent@example.com");
    await seedTaskEvidence("task-b", "task-b-evidence-file");

    await seedStructuralTask({
      id: "task-overdue",
      title: "Ship feature overdue",
      updatedAt: "2026-06-24T18:00:00.000Z",
      dueAt: "2026-06-10T00:00:00.000Z",
    });
    await seedIndexedFile("task-overdue-evidence-file", "linear", "2026-06-23T20:00:00.000Z");
    await grantFileAccess("task-overdue-evidence-file", "agent@example.com");
    await seedTaskEvidence("task-overdue", "task-overdue-evidence-file");

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: CAP,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.todos).toHaveLength(CAP);
    expect(skeleton.todos.at(-1)?.structuredPayload?.identityKind).toBe("note");
    expect(skeleton.todos.at(-1)?.summary).toContain("overdue");
  });

  it("anchors the selection window and carry state on this route's own previous output, not another route's", async () => {
    await seedCompanyEntity("ent-route-a", "Route A Co");
    await seedIndexedFile("file-old-a", "gmail", "2026-06-20T08:00:00.000Z");
    await seedEntityMention("m-old-a", "ent-route-a", "file-old-a", "2026-06-20T08:00:00.000Z");
    await grantFileAccess("file-old-a", "agent@example.com");
    await seedPreviousBriefOutput({
      id: "prev-route-a",
      generatedAt: "2026-06-24T06:00:00.000Z",
      sourceKey: "route-a",
      items: [{ sectionKey: "customer_updates", label: "warm", identityId: "ent-route-a", carryAgeDays: 0 }],
    });
    await seedPreviousBriefOutput({
      id: "prev-route-b",
      generatedAt: "2026-06-24T18:00:00.000Z",
      sourceKey: "route-b",
      items: [],
    });

    const skeletonA = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "route-a",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });
    expect(skeletonA.windowStart).toBe("2026-06-24T06:00:00.000Z");
    expect(skeletonA.customerUpdates.some((item) => item.structuredPayload?.identityId === "ent-route-a")).toBe(true);

    const skeletonB = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "route-b",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });
    expect(skeletonB.windowStart).toBe("2026-06-24T18:00:00.000Z");
    expect(skeletonB.customerUpdates.some((item) => item.structuredPayload?.identityId === "ent-route-a")).toBe(false);
  });

  /**
   * file-new is unrestricted (no access_scope_id, no file_access rows) so
   * it's visible to the reader by default, isolating the affinity signal
   * below from content-visibility grants. The affinity signal itself comes
   * from the reader's alias email, discovered from their person entity's
   * metadata - not one of their login emails, and the only affinity signal
   * for this entity. requirePersonalTier drops any entity that isn't
   * personally touched and has no prior relationship, so the entity's
   * inclusion below proves the alias email counted as a touch, not just the
   * "You are on this" summary line.
   */
  it("treats reader activity under a person-entity alias email as personally touched, not gated out of the section", async () => {
    await seedCompanyEntity("ent-acme", "Acme Co");
    await seedIndexedFile("file-new", "fireflies", "2026-06-24T20:00:00.000Z");
    await seedEntityMention("m-new", "ent-acme", "file-new", "2026-06-24T20:00:00.000Z");
    await db
      .updateTable("entities")
      .set({ metadata: JSON.stringify({ email: "reader-alias@example.com" }) })
      .where("id", "=", "person-reader")
      .execute();
    await db
      .insertInto("indexed_file_facts")
      .values({
        id: "fact-alias-attendee",
        indexed_file_id: "file-new",
        source: "google_calendar",
        fact_type: "attendee",
        relation: "attendee",
        subject_name: "Reader Person",
        subject_email: "reader-alias@example.com",
        fact_key: "file-new:reader-alias@example.com",
      })
      .execute();

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const item = skeleton.customerUpdates.find((entry) => entry.structuredPayload?.identityId === "ent-acme");
    expect(item).toBeDefined();
    expect(item?.summary).toContain("You are on this");
  });

  it("keeps a creator-owned brief todo in the pool for a reader with no resolved person entity or name alias", async () => {
    await seedUser(db, { id: "user-1" });
    await db
      .insertInto("tasks")
      .values({
        id: "task-creator-owned",
        parent_entity_id: null,
        parent_source_ref: null,
        parent_name: null,
        source: "brief",
        external_ref: null,
        title: "Follow up on the proposal",
        normalized_title: "follow up on the proposal",
        status: "open",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: null,
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: null,
        provenance: "brief",
        source_task_id: "task-creator-owned",
        created_by_user_id: "user-1",
        updated_at: "2026-06-24T18:00:00.000Z",
        status_changed_at: null,
        valid_from: NOW_FOR_SKELETON.toISOString(),
        valid_to: null,
        created_at: WINDOW_START,
      })
      .execute();

    /**
     * personEntityIds is empty on purpose: a new user, or a failed
     * person-entity lookup, must still resolve their own brief-created
     * todos via created_by_user_id alone - the bug this test guards against
     * dropped the whole pool query whenever both assigneeEntityIds and
     * nameAliases were empty.
     */
    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: [],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.todos.some((item) => item.structuredPayload?.identityId === "task-creator-owned")).toBe(true);
  });

  /**
   * file-visible-old is stale (20 days before windowEnd): on its own this
   * task would collapse into the stale-backlog digest, not appear as an
   * item. file-hidden-new is fresh, in-window evidence the reader cannot
   * see, and must not leak into "moved" or recency - which would wrongly
   * make the task look freshly touched instead of stale.
   */
  it("does not mark a todo moved, or refresh its recency, from in-window evidence the reader cannot see", async () => {
    await seedStructuralTask({
      id: "task-hidden-movement",
      title: "Renew the vendor contract",
      updatedAt: "2026-06-05T00:00:00.000Z",
    });
    await seedIndexedFile("file-visible-old", "gmail", "2026-06-05T00:00:00.000Z");
    await grantFileAccess("file-visible-old", "agent@example.com");
    await seedTaskEvidence("task-hidden-movement", "file-visible-old");
    await seedIndexedFile("file-hidden-new", "gmail", "2026-06-24T20:00:00.000Z");
    await grantFileAccess("file-hidden-new", "someone-else@example.com");
    await seedTaskEvidence("task-hidden-movement", "file-hidden-new");

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.todos.some((item) => item.structuredPayload?.identityId === "task-hidden-movement")).toBe(false);
    const note = skeleton.todos.find((item) => item.structuredPayload?.identityKind === "note");
    expect(note?.summary).toContain("untouched for 2+ weeks");
  });

  it("still marks a todo moved from in-window evidence the reader can see", async () => {
    await seedStructuralTask({
      id: "task-visible-movement",
      title: "Prep the QBR deck",
      updatedAt: "2026-06-05T00:00:00.000Z",
    });
    await seedIndexedFile("file-visible-new", "gmail", "2026-06-24T20:00:00.000Z");
    await grantFileAccess("file-visible-new", "agent@example.com");
    await seedTaskEvidence("task-visible-movement", "file-visible-new");

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    const item = skeleton.todos.find((entry) => entry.structuredPayload?.identityId === "task-visible-movement");
    expect(item?.structuredPayload?.reason).toBe("moved");
  });

  /**
   * requirePersonalTier drops any entity that isn't personally touched and
   * has no prior relationship - a done task must not keep the entity
   * personal-tier-eligible forever.
   */
  it("does not treat a done task's parent entity as personally touched (task-link affinity requires a live task)", async () => {
    await seedCompanyEntity("ent-acme", "Acme Co");
    await seedIndexedFile("file-new", "fireflies", "2026-06-24T20:00:00.000Z");
    await seedEntityMention("m-new", "ent-acme", "file-new", "2026-06-24T20:00:00.000Z");
    await db
      .insertInto("tasks")
      .values({
        id: "task-done",
        parent_entity_id: "ent-acme",
        parent_source_ref: null,
        parent_name: null,
        source: "linear",
        external_ref: null,
        title: "Old done task",
        normalized_title: "old done task",
        status: "done",
        status_raw: null,
        status_authority: "source",
        assignee_entity_id: "person-reader",
        assignee_name: null,
        proposed_assignee_name: null,
        priority: null,
        due_at: null,
        provenance: "structural",
        source_task_id: "task-done",
        created_by_user_id: null,
        updated_at: WINDOW_START,
        status_changed_at: null,
        valid_from: NOW_FOR_SKELETON.toISOString(),
        valid_to: null,
        created_at: WINDOW_START,
      })
      .execute();

    const skeleton = await buildDailyBriefSkeleton({
      db,
      userId: "user-1",
      sourceKey: "",
      userEmails: ["agent@example.com"],
      personEntityIds: ["person-reader"],
      contentUserEmails: ["agent@example.com"],
      now: NOW_FOR_SKELETON,
      cap: 5,
      orgName: null,
      timezone: "UTC",
    });

    expect(skeleton.customerUpdates.some((item) => item.structuredPayload?.identityId === "ent-acme")).toBe(false);
  });
});

describe("carry state round-trip through the skeleton and reconciler", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("survives briefItemToOutputItem -> parseBriefSkeleton -> reconcileSkeletonSectionItems", async () => {
    const skeletonItem = briefItemToOutputItem(
      {
        sectionKey: "customer_updates",
        identityKind: "entity",
        identityId: "ent-carry",
        title: "Acme Co",
        label: "warm",
        reason: "carried_no_change",
        reasons: ["carried_no_change"],
        summary: "No change since 2026-06-20. Carried one extra day; it drops tomorrow unless something new lands.",
        actionLabel: "Plan next step",
        actionPrompt: "Catch me up on Acme Co and suggest the next step.",
        evidence: [],
        carryAgeDays: 1,
        sortOrder: 0,
        knowledgeRefs: { entityIds: ["ent-carry"], fileIds: [] },
        diagnostics: {},
      } satisfies BriefItem,
      0,
    );

    /**
     * Simulates persistence: the skeleton is stored as JSON in
     * runtimeContext and read back the same way parseBriefSkeleton reads
     * agent_outputs.raw_payload_json.
     */
    const persisted = JSON.parse(
      JSON.stringify({
        windowStart: "",
        windowEnd: "",
        customerUpdates: [skeletonItem],
        activeProjects: [],
        todos: [],
      }),
    );

    const result = await dailyBriefDefinition.reconcileItems?.({
      db,
      items: [],
      runtimeContext: { sections: ["customer_updates"], briefSkeleton: persisted },
    });

    const item = result?.find((entry) => entry.sectionKey === "customer_updates");
    expect(item?.structuredPayload?.carryAgeDays).toBe(1);
    expect(item?.structuredPayload?.identityId).toBe("ent-carry");
  });
});

describe("dailyBriefDefinition.reconcileItems", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  const skeleton: TodaysMeeting[] = [
    {
      fileId: "evt-1",
      startTime: "2026-06-25T09:00:00.000Z",
      title: "Standup",
      via: "Work",
      sourceUrl: "https://calendar.google.com/evt-1",
      attendees: [{ name: "Jane Doe", email: "jane@example.com", entityId: "person-jane" }],
    },
    {
      fileId: "evt-2",
      startTime: "2026-06-25T14:00:00.000Z",
      title: "Customer call",
      via: null,
      sourceUrl: null,
      attendees: [],
    },
  ];

  function meetingItem(fileId: string, payload: AgentOutputItemInput["structuredPayload"]): AgentOutputItemInput {
    return {
      sectionKey: DAILY_BRIEF_MEETINGS_SECTION_KEY,
      title: "Model title",
      summary: "model summary",
      priority: "medium",
      label: "meeting",
      structuredPayload: payload,
      knowledgeRefs: { entityIds: [], fileIds: [fileId] },
      sortOrder: 0,
    };
  }

  it("uses the skeleton as truth: enriches matches, backfills skipped, drops invented meetings", async () => {
    const items: AgentOutputItemInput[] = [
      meetingItem("evt-1", {
        context: "Kickoff for the new sprint.",
        attendees: [{ entityId: "person-jane", role: "EM", note: "Owns delivery", emphasis: true }],
      }),
      meetingItem("ghost", { context: "Invented meeting." }),
    ];

    const result =
      (await dailyBriefDefinition.reconcileItems?.({
        db,
        items,
        runtimeContext: { sections: ["meetings"], todaysMeetings: skeleton },
      })) ?? [];

    const meetings = result.filter((item) => item.sectionKey === DAILY_BRIEF_MEETINGS_SECTION_KEY);
    expect(meetings.map((item) => item.title)).toEqual(["Standup", "Customer call"]);
    expect(meetings.map((item) => item.knowledgeRefs.fileIds)).toEqual([["evt-1"], ["evt-2"]]);

    expect(meetings[0].summary).toBe("Kickoff for the new sprint.");
    expect(meetings[0].sourceUrl).toBe("https://calendar.google.com/evt-1");
    expect(meetings[0].structuredPayload).toMatchObject({
      startTime: "2026-06-25T09:00:00.000Z",
      via: "Work",
      attendees: [{ name: "Jane Doe", entityId: "person-jane", role: "EM", note: "Owns delivery", emphasis: true }],
    });
    expect(meetings[0].knowledgeRefs.entityIds).toEqual(["person-jane"]);

    expect(meetings[1].structuredPayload).toMatchObject({ startTime: "2026-06-25T14:00:00.000Z", attendees: [] });
    expect(meetings[1].summary).toBe("On your calendar today.");

    expect(result.some((item) => item.knowledgeRefs.fileIds.includes("ghost"))).toBe(false);
  });

  it("drops all meeting items when the skeleton is empty", async () => {
    const result =
      (await dailyBriefDefinition.reconcileItems?.({
        db,
        items: [meetingItem("evt-1", null)],
        runtimeContext: { sections: ["meetings"], todaysMeetings: [] },
      })) ?? [];

    expect(result).toEqual([]);
  });

  it("leaves items untouched when the meetings section is disabled", async () => {
    const items = [meetingItem("evt-1", null)];
    const result = await dailyBriefDefinition.reconcileItems?.({
      db,
      items,
      runtimeContext: { sections: ["todos"], todaysMeetings: skeleton },
    });

    expect(result).toEqual(items);
  });

  function todoSkeletonItem(identityId: string, taskId: string, title: string): AgentOutputItemInput {
    return {
      sectionKey: "todos",
      title,
      summary: title,
      priority: "medium",
      label: "todo",
      structuredPayload: { identityId, taskId },
      canonicalTaskId: taskId,
      knowledgeRefs: { entityIds: [], fileIds: [] },
      sortOrder: 0,
    };
  }

  it("rewrites skeleton todos summaries from matching model prose and drops items the model didn't touch", async () => {
    const result =
      (await dailyBriefDefinition.reconcileItems?.({
        db,
        items: [
          {
            sectionKey: "todos",
            title: "Model title (ignored)",
            summary: "Polished prose for the Jira ticket.",
            priority: "medium",
            label: "todo",
            structuredPayload: { identityId: "task-jira" },
            knowledgeRefs: { entityIds: [], fileIds: [] },
            sortOrder: 0,
          },
          {
            sectionKey: "todos",
            title: "Invented todo",
            summary: "The model made this up.",
            priority: "medium",
            label: "todo",
            structuredPayload: { identityId: "task-ghost" },
            knowledgeRefs: { entityIds: [], fileIds: [] },
            sortOrder: 1,
          },
        ],
        runtimeContext: {
          sections: ["todos"],
          todaysMeetings: [],
          briefSkeleton: {
            windowStart: "2026-06-24T00:00:00.000Z",
            windowEnd: "2026-06-25T00:00:00.000Z",
            customerUpdates: [],
            activeProjects: [],
            todos: [
              todoSkeletonItem("task-jira", "task-jira", "File the Jira ticket"),
              todoSkeletonItem("task-gmail", "task-gmail", "Reply to the gmail thread"),
            ],
          },
        },
      })) ?? [];

    expect(result.map((item) => [item.title, item.summary])).toEqual([
      ["File the Jira ticket", "Polished prose for the Jira ticket."],
      ["Reply to the gmail thread", "Reply to the gmail thread"],
    ]);
    expect(result.some((item) => item.title === "Invented todo")).toBe(false);
  });

  it("dedupes server-composed todos against followupReminder-resolved tasks and appends the looks_resolved review item", async () => {
    const result =
      (await dailyBriefDefinition.reconcileItems?.({
        db,
        items: [],
        runtimeContext: {
          sections: ["todos", "looks_resolved", "untracked_followups"],
          todaysMeetings: [],
          briefSkeleton: {
            windowStart: "2026-06-24T00:00:00.000Z",
            windowEnd: "2026-06-25T00:00:00.000Z",
            customerUpdates: [],
            activeProjects: [],
            todos: [
              todoSkeletonItem("task-jira", "task-jira", "File the Jira ticket"),
              todoSkeletonItem("task-gmail", "task-gmail", "Reply to the gmail thread"),
              todoSkeletonItem("task-1", "task-1", "Send revised proposal"),
            ],
          },
          followupReminder: {
            status: "ok",
            mode: "durable_only",
            pending: [],
            looksResolved: [
              {
                recommendationId: "recommendation-1",
                taskId: "task-1",
                title: "Send revised proposal",
                rationale: "Completion was reported.",
                reviewCode: "R7K2",
                parentEntityId: "project-1",
                assigneeEntityId: "person-1",
                sourceKey: "slack:channel:C_MATCH",
                sourceAnchorKey: "slack:42:root",
              },
            ],
            untracked: [],
          },
        },
      })) ?? [];

    expect(result.map((item) => [item.sectionKey, item.title])).toEqual([
      ["todos", "File the Jira ticket"],
      ["todos", "Reply to the gmail thread"],
      ["looks_resolved", "Send revised proposal"],
    ]);
  });
});

describe("dailyBriefDefinition.augmentRuntimeContext", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  async function seedSummarizerConfig(routes: AgentRoute[], createTasks = true): Promise<void> {
    await db
      .insertInto("agent_user_configs")
      .values({
        agent_key: "conversation_summary",
        user_id: "user-1",
        enabled: 1,
        schedule_hour: 8,
        schedule_minute: 0,
        timezone: "UTC",
        max_items_per_section: 5,
        prefs_json: JSON.stringify({ routes, createTasks }),
      })
      .execute();
  }

  async function seedSummaryOutput(
    sourceKey: string,
    items: Array<{ title: string; messageIds: number[] }>,
    generatedAt = "2026-06-25T07:00:00.000Z",
  ): Promise<string> {
    const repo = createAgentOutputRepository(db);
    const running = await repo.createRunning({
      agentKey: "conversation_summary",
      agentVersion: "test",
      userId: "user-1",
      outputDate: "2026-06-25",
      timezone: "UTC",
      triggerType: "manual",
      sourceKey,
      sourceLabel: sourceKey,
    });
    await repo.completeOutput({
      outputId: running.row.id,
      masthead: { title: "Summary", summary: "Summary" },
      rawPayload: { items: [] },
      items: items.map((item, index) => ({
        sectionKey: "action_items",
        title: item.title,
        summary: `${item.title} summary`,
        priority: "medium",
        label: "action_item",
        knowledgeRefs: { entityIds: [], fileIds: [] },
        structuredPayload: { messageIds: item.messageIds, sourceLabels: [sourceKey] },
        sortOrder: index,
      })),
    });
    await db
      .updateTable("agent_outputs")
      .set({ generated_at: generatedAt, updated_at: generatedAt })
      .where("id", "=", running.row.id)
      .execute();
    return running.row.id;
  }

  async function seedConversationMessage(
    providerConversationId: string,
    providerMessageId: string,
    options: { platform?: "slack" | "whatsapp"; kind?: "channel" | "group" | "dm" } = {},
  ): Promise<{
    conversationId: number;
    messageId: number;
  }> {
    const conversation = await db
      .insertInto("conversations")
      .values({
        platform: options.platform ?? "slack",
        kind: options.kind ?? "channel",
        provider_conversation_id: providerConversationId,
        display_name: providerConversationId,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const message = await db
      .insertInto("conversation_messages")
      .values({
        conversation_id: conversation.id,
        provider_message_id: providerMessageId,
        sender_jid: "sender",
        sender_name: "Sender",
        sender_user_id: "user-1",
        addressed_to_sketch: 0,
        text: providerMessageId,
        provider_thread_id: null,
        is_thread_reply: 0,
        received_at: NOW.toISOString(),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    return { conversationId: conversation.id, messageId: message.id };
  }

  function summaryRoute(id: string, sources: AgentRoute["sources"], enabled = true): AgentRoute {
    return {
      id,
      sources,
      focus: null,
      sections: null,
      maxItemsPerSection: null,
      schedule: null,
      destination: { kind: "off" },
      enabled,
    };
  }

  async function seedTopologyTaskOwner(): Promise<string> {
    await seedUser(db);
    await db.updateTable("users").set({ email_verified_at: NOW.toISOString() }).where("id", "=", "user-1").execute();
    await db
      .insertInto("entities")
      .values({
        id: "person-topology-owner",
        name: "Agent User",
        source_type: "person",
        subtype: null,
        aliases: JSON.stringify(["agent@example.com"]),
        metadata: JSON.stringify({ email: "agent@example.com" }),
        source_ref_id: null,
        status: "active",
        hotness: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ai_brief: null,
      })
      .execute();
    return "person-topology-owner";
  }

  it("exposes the shared looks-resolved reminder state and transition mode", async () => {
    await seedUser(db);
    await db.updateTable("users").set({ email_verified_at: NOW.toISOString() }).where("id", "=", "user-1").execute();
    await seedSummarizerConfig([
      {
        id: "route-1",
        sources: ["whatsapp:group:goosebumps"],
        focus: null,
        sections: null,
        maxItemsPerSection: null,
        schedule: null,
        destination: { kind: "off" },
        enabled: true,
      },
    ]);
    const conversation = await db
      .insertInto("conversations")
      .values({
        platform: "whatsapp",
        kind: "group",
        provider_conversation_id: "goosebumps",
        display_name: "Goosebumps",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("entities")
      .values({
        id: "person-followup",
        name: "Agent User",
        source_type: "person",
        subtype: null,
        aliases: JSON.stringify(["agent@example.com"]),
        metadata: JSON.stringify({ email: "agent@example.com" }),
        source_ref_id: null,
        status: "active",
        hotness: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ai_brief: null,
      })
      .execute();
    const task = await createTaskRepository(db).upsertTask({
      parentEntityId: null,
      parentSourceRef: null,
      parentName: null,
      source: "summary",
      externalRef: null,
      title: "Send revised proposal",
      status: "open",
      statusRaw: "open",
      statusAuthority: "local",
      assigneeEntityId: "person-followup",
      assigneeName: "Agent User",
      priority: "high",
      dueAt: null,
      provenance: "summary",
      sourceTaskId: "followup-task",
      createdByUserId: "user-1",
    });
    await db
      .updateTable("tasks")
      .set({
        source_platform: "whatsapp",
        source_conversation_id: conversation.id,
        source_anchor_key: `whatsapp:${conversation.id}:root`,
      })
      .where("id", "=", task.taskId)
      .execute();
    await db
      .insertInto("task_completion_recommendations")
      .values({
        id: "recommendation-followup",
        task_id: task.taskId,
        proposed_status: "done",
        review_state: "pending",
        review_code: "R7K2",
        evidence_fingerprint: "fingerprint-followup",
        origin_agent_output_id: null,
        rationale: "Ashish reported that this is fixed.",
        delivery_count: 0,
        expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .execute();
    await db
      .insertInto("task_durability_route_state")
      .values({
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "route-1",
        source_key: "whatsapp:group:goosebumps",
        mode: "hybrid",
        seed_state: "reviewed",
        seed_started_at: NOW.toISOString(),
        seed_reviewed_at: NOW.toISOString(),
        incremental_success_at: null,
        last_error: null,
      })
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      pending: [],
      looksResolved: [
        {
          recommendationId: "recommendation-followup",
          taskId: task.taskId,
          title: "Send revised proposal",
          reviewCode: "R7K2",
        },
      ],
    });
  });

  it("keeps the brief runnable with an explicit fallback when transition state cannot be read", async () => {
    await seedUser(db);
    await seedSummarizerConfig([]);
    await db.schema.dropTable("task_durability_route_state").execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toEqual({
      status: "error",
      code: "durable_transition_failed",
      retryable: true,
      fallback: [],
    });
  });

  it("retains explicit legacy untracked fallback before an active route has transition state", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_ACTIVE";
    await seedSummarizerConfig([
      {
        id: "route-active",
        sources: [sourceKey],
        focus: null,
        sections: null,
        maxItemsPerSection: null,
        schedule: null,
        destination: { kind: "off" },
        enabled: true,
      },
    ]);
    const evidence = await seedConversationMessage("C_ACTIVE", "active-message");
    await seedSummaryOutput(sourceKey, [{ title: "Follow up with Acme", messageIds: [evidence.messageId] }]);

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      untracked: [
        {
          title: "Follow up with Acme",
          reviewCode: null,
        },
      ],
    });
  });

  it("does not read transition state when Summarizer task creation is disabled", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_DISABLED";
    await seedSummarizerConfig(
      [
        {
          id: "route-disabled",
          sources: [sourceKey],
          focus: null,
          sections: null,
          maxItemsPerSection: null,
          schedule: null,
          destination: { kind: "off" },
          enabled: true,
        },
      ],
      false,
    );
    const evidence = await seedConversationMessage("C_DISABLED", "disabled-message");
    await seedSummaryOutput(sourceKey, [{ title: "Follow up without durability", messageIds: [evidence.messageId] }]);
    await db.schema.dropTable("task_durability_route_state").execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toBeUndefined();
  });

  it.each([
    {
      name: "single to combined",
      activeRoutes: [summaryRoute("route-combined", ["slack:channel:C_TOPOLOGY", "slack:channel:C_SECONDARY"])],
      historicalSourceKey: "slack:channel:C_TOPOLOGY",
      currentSourceKey: `route:${createHash("sha256")
        .update(["slack:channel:C_TOPOLOGY", "slack:channel:C_SECONDARY"].sort().join("|"))
        .digest("hex")
        .slice(0, 12)}`,
    },
    {
      name: "combined to single",
      activeRoutes: [summaryRoute("route-single", ["slack:channel:C_TOPOLOGY"])],
      historicalSourceKey: `route:${createHash("sha256")
        .update(["slack:channel:C_TOPOLOGY", "slack:channel:C_SECONDARY"].sort().join("|"))
        .digest("hex")
        .slice(0, 12)}`,
      currentSourceKey: "slack:channel:C_TOPOLOGY",
    },
  ])(
    "keeps summary tasks active across $name topology changes",
    async ({ activeRoutes, historicalSourceKey, currentSourceKey }) => {
      const assigneeEntityId = await seedTopologyTaskOwner();
      await seedSummarizerConfig(activeRoutes);
      const evidence = await seedConversationMessage("C_TOPOLOGY", `topology-${historicalSourceKey}`);
      const historicalOutputId = await seedSummaryOutput(historicalSourceKey, [
        { title: "Durable topology follow-up", messageIds: [evidence.messageId] },
      ]);
      await seedSummaryOutput(currentSourceKey, [{ title: "Current topology summary", messageIds: [] }]);
      const task = await createTaskRepository(db).upsertTask({
        parentEntityId: null,
        parentSourceRef: null,
        parentName: null,
        source: "summary",
        externalRef: null,
        title: "Durable topology follow-up",
        status: "open",
        statusRaw: "open",
        statusAuthority: "local",
        assigneeEntityId,
        assigneeName: "Agent User",
        priority: "medium",
        dueAt: null,
        provenance: "summary",
        sourceTaskId: `topology-task-${historicalSourceKey}`,
        createdByUserId: "user-1",
      });
      await db
        .updateTable("tasks")
        .set({
          source_platform: "slack",
          source_conversation_id: evidence.conversationId,
          source_anchor_key: `slack:${evidence.conversationId}:root`,
          origin_agent_output_id: historicalOutputId,
          updated_at: "2026-06-25T07:30:00.000Z",
        })
        .where("id", "=", task.taskId)
        .execute();

      const context = await dailyBriefDefinition.augmentRuntimeContext?.({
        db,
        config: createTestConfig(),
        users: createUserRepository(db),
        userId: "user-1",
        maxItemsPerSection: 5,
        baseContext: {
          outputDate: "2026-06-25",
          timezone: "UTC",
          sameDayPreviousOutput: null,
          previousDayOutput: null,
        },
      });

      expect(context?.followupReminder).toMatchObject({
        status: "ok",
        pending: [expect.objectContaining({ taskId: task.taskId, title: "Durable topology follow-up" })],
      });
    },
  );

  it("keeps a DM summary task active when its route changes from single to combined", async () => {
    const assigneeEntityId = await seedTopologyTaskOwner();
    const evidence = await seedConversationMessage("opaque-slack-dm", "dm-topology", { kind: "dm" });
    const dmSource = `slack:dm:${evidence.conversationId}` as const;
    const currentSourceKey = `route:${createHash("sha256")
      .update([dmSource, "slack:channel:C_SECONDARY"].sort().join("|"))
      .digest("hex")
      .slice(0, 12)}`;
    await seedSummarizerConfig([summaryRoute("route-dm-combined", [dmSource, "slack:channel:C_SECONDARY"])]);
    const historicalOutputId = await seedSummaryOutput(dmSource, [
      { title: "DM topology follow-up", messageIds: [evidence.messageId] },
    ]);
    await seedSummaryOutput(currentSourceKey, [{ title: "Current DM topology summary", messageIds: [] }]);
    const task = await createTaskRepository(db).upsertTask({
      parentEntityId: null,
      parentSourceRef: null,
      parentName: null,
      source: "summary",
      externalRef: null,
      title: "DM topology follow-up",
      status: "open",
      statusRaw: "open",
      statusAuthority: "local",
      assigneeEntityId,
      assigneeName: "Agent User",
      priority: "medium",
      dueAt: null,
      provenance: "summary",
      sourceTaskId: "dm-topology-task",
      createdByUserId: "user-1",
    });
    await db
      .updateTable("tasks")
      .set({
        source_platform: "slack",
        source_conversation_id: evidence.conversationId,
        source_anchor_key: `slack:${evidence.conversationId}:root`,
        origin_agent_output_id: historicalOutputId,
        updated_at: "2026-06-25T07:30:00.000Z",
      })
      .where("id", "=", task.taskId)
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      pending: [expect.objectContaining({ taskId: task.taskId, title: "DM topology follow-up" })],
    });
  });

  it("keeps a task assigned to the user when it originated outside the user's own Summarizer routes", async () => {
    const assigneeEntityId = await seedTopologyTaskOwner();
    await seedUser(db, { id: "user-other", email: "other@example.com" });
    await seedSummarizerConfig([summaryRoute("route-own", ["slack:channel:C_OWN"])]);
    const evidence = await seedConversationMessage("C_OTHER_OWNER", "assigned-from-other-route");
    const task = await createTaskRepository(db).upsertTask({
      parentEntityId: null,
      parentSourceRef: null,
      parentName: null,
      source: "summary",
      externalRef: null,
      title: "Assigned from another route",
      status: "open",
      statusRaw: "open",
      statusAuthority: "local",
      assigneeEntityId,
      assigneeName: "Agent User",
      priority: "medium",
      dueAt: null,
      provenance: "summary",
      sourceTaskId: "assigned-from-other-route",
      createdByUserId: "user-other",
    });
    await db
      .updateTable("tasks")
      .set({
        source_platform: "slack",
        source_conversation_id: evidence.conversationId,
        source_anchor_key: `slack:${evidence.conversationId}:root`,
      })
      .where("id", "=", task.taskId)
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      pending: [expect.objectContaining({ taskId: task.taskId, title: "Assigned from another route" })],
    });
  });

  it("keeps historical fallback visible immediately after a single route becomes combined", async () => {
    await seedUser(db);
    const memberSource = "slack:channel:C_TOPOLOGY_FALLBACK";
    await seedSummarizerConfig([summaryRoute("route-combined-fallback", [memberSource, "slack:channel:C_SECONDARY"])]);
    const evidence = await seedConversationMessage("C_TOPOLOGY_FALLBACK", "historical-topology-fallback");
    await seedSummaryOutput(memberSource, [
      { title: "Historical topology fallback", messageIds: [evidence.messageId] },
    ]);

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      untracked: [expect.objectContaining({ title: "Historical topology fallback" })],
    });
  });

  it("keeps up to ten hybrid fallback outputs per active route", async () => {
    await seedUser(db);
    const firstSource = "slack:channel:C_ROUTE_FIRST";
    const secondSource = "slack:channel:C_ROUTE_SECOND";
    await seedSummarizerConfig([
      summaryRoute("route-first", [firstSource]),
      summaryRoute("route-second", [secondSource]),
    ]);
    const firstEvidence = await seedConversationMessage("C_ROUTE_FIRST", "route-first-message");
    const secondEvidence = await seedConversationMessage("C_ROUTE_SECOND", "route-second-message");
    await seedSummaryOutput(
      firstSource,
      [{ title: "First route fallback", messageIds: [firstEvidence.messageId] }],
      "2026-06-25T06:00:00.000Z",
    );
    for (let index = 0; index < 10; index += 1) {
      await seedSummaryOutput(
        secondSource,
        [{ title: `Second route fallback ${index}`, messageIds: [secondEvidence.messageId] }],
        `2026-06-25T07:${String(index).padStart(2, "0")}:00.000Z`,
      );
    }

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 20,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({ status: "ok", mode: "hybrid" });
    const untracked = (context?.followupReminder as { untracked: Array<{ title: string }> }).untracked;
    expect(untracked).toContainEqual(expect.objectContaining({ title: "First route fallback" }));
    expect(untracked.filter((item) => item.title.startsWith("Second route fallback"))).toHaveLength(10);
  });

  it("marks reminder context non-authoritative when a bounded historical summary page may be incomplete", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_HISTORY_OVERFLOW";
    await seedSummarizerConfig([summaryRoute("route-history-overflow", [sourceKey])]);
    const evidence = await seedConversationMessage("C_HISTORY_OVERFLOW", "history-overflow-message");
    for (let index = 0; index < 50; index += 1) {
      await seedSummaryOutput(
        sourceKey,
        [{ title: `History overflow ${index}`, messageIds: [evidence.messageId] }],
        `2026-06-25T06:${String(index).padStart(2, "0")}:00.000Z`,
      );
    }

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "error",
      code: "reminder_history_overflow",
      retryable: true,
    });
  });

  it("does not let inactive summary history consume the active-route scan cap", async () => {
    await seedUser(db);
    const activeSource = "slack:channel:C_ACTIVE_HISTORY";
    const inactiveSource = "slack:channel:C_INACTIVE_HISTORY";
    await seedSummarizerConfig([summaryRoute("route-active-history", [activeSource])]);
    const activeEvidence = await seedConversationMessage("C_ACTIVE_HISTORY", "active-history");
    const inactiveEvidence = await seedConversationMessage("C_INACTIVE_HISTORY", "inactive-history");
    await seedSummaryOutput(
      activeSource,
      [{ title: "Active historical follow-up", messageIds: [activeEvidence.messageId] }],
      "2026-06-25T06:00:00.000Z",
    );
    for (let index = 0; index < 50; index += 1) {
      await seedSummaryOutput(
        inactiveSource,
        [{ title: `Inactive historical follow-up ${index}`, messageIds: [inactiveEvidence.messageId] }],
        `2026-06-25T07:${String(index).padStart(2, "0")}:00.000Z`,
      );
    }

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      untracked: [expect.objectContaining({ title: "Active historical follow-up" })],
    });
    expect(JSON.stringify(context)).not.toContain("Inactive historical follow-up");
  });

  it("caps fallback reminder items when transition reads fail", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_TRANSITION_FALLBACK_CAP";
    await seedSummarizerConfig([summaryRoute("route-transition-fallback-cap", [sourceKey])]);
    const evidence = await seedConversationMessage("C_TRANSITION_FALLBACK_CAP", "transition-fallback-cap");
    await seedSummaryOutput(
      sourceKey,
      Array.from({ length: 30 }, (_, index) => ({
        title: `Transition fallback ${index}`,
        messageIds: [evidence.messageId],
      })),
    );
    await db.schema.dropTable("task_durability_route_state").execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "error",
      code: "durable_transition_failed",
      fallback: expect.any(Array),
    });
    expect((context?.followupReminder as { fallback: unknown[] }).fallback).toHaveLength(25);
  });

  it("keeps exact suppression identities when completed tasks are the only reminder state", async () => {
    await seedUser(db);
    const task = await createTaskRepository(db).upsertTask({
      parentEntityId: null,
      parentSourceRef: null,
      parentName: null,
      source: "summary",
      externalRef: null,
      title: "Send revised proposal",
      status: "done",
      statusRaw: "done",
      statusAuthority: "local",
      assigneeEntityId: null,
      assigneeName: null,
      priority: "medium",
      dueAt: null,
      provenance: "summary",
      sourceTaskId: "completed-only-task",
      createdByUserId: "user-1",
    });
    await db
      .updateTable("tasks")
      .set({ source_anchor_key: "slack:42:root", updated_at: "2026-06-20T08:00:00.000Z" })
      .where("id", "=", task.taskId)
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      suppressed: [
        {
          taskId: task.taskId,
          title: "Send revised proposal",
          sourceAnchorKey: "slack:42:root",
        },
      ],
    });
  });

  it("does not duplicate a pending seed proposal as a legacy untracked item", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_SEED";
    await seedSummarizerConfig([
      {
        id: "route-seed",
        sources: [sourceKey],
        focus: null,
        sections: null,
        maxItemsPerSection: null,
        schedule: null,
        destination: { kind: "off" },
        enabled: true,
      },
    ]);
    const evidence = await seedConversationMessage("C_SEED", "seed-message");
    const outputId = await seedSummaryOutput(sourceKey, [
      { title: "Follow up with Acme", messageIds: [evidence.messageId] },
    ]);
    const sourceAnchorKey = `slack:${evidence.conversationId}:root`;
    const evidenceFingerprint = createHash("sha256")
      .update(JSON.stringify(["follow up with acme", sourceAnchorKey, [evidence.messageId]]))
      .digest("hex");
    await db
      .insertInto("task_durability_route_state")
      .values({
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "route-seed",
        source_key: sourceKey,
        mode: "hybrid",
        seed_state: "pending",
        seed_started_at: NOW.toISOString(),
        seed_reviewed_at: null,
        incremental_success_at: null,
        last_error: null,
      })
      .execute();
    await db
      .insertInto("task_seed_candidates")
      .values({
        id: "pending-seed",
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "route-seed",
        source_key: sourceKey,
        origin_agent_output_id: outputId,
        origin_agent_output_item_id: null,
        title: "Follow up with Acme",
        normalized_title: "follow up with acme",
        proposed_assignee_name: null,
        source_platform: "slack",
        source_conversation_id: evidence.conversationId,
        source_provider_thread_id: null,
        source_anchor_key: sourceAnchorKey,
        evidence_fingerprint: evidenceFingerprint,
        review_code: "SEED1234",
        review_state: "pending",
        accepted_task_id: null,
        reviewed_at: null,
        reviewed_by_user_id: null,
      })
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      untracked: [
        {
          candidateId: "pending-seed",
          title: "Follow up with Acme",
          reviewCode: "SEED1234",
          sourceKey,
          sourceAnchorKey,
        },
      ],
    });
    expect((context?.followupReminder as { untracked: unknown[] }).untracked).toHaveLength(1);
  });

  it("uses recent-summary candidates as explicit fallback when a durable-only reminder query fails", async () => {
    await seedUser(db);
    const sourceKey = "slack:channel:C_FALLBACK";
    await seedSummarizerConfig([
      {
        id: "route-fallback",
        sources: [sourceKey],
        focus: null,
        sections: null,
        maxItemsPerSection: null,
        schedule: null,
        destination: { kind: "off" },
        enabled: true,
      },
    ]);
    const evidence = await seedConversationMessage("C_FALLBACK", "fallback-message");
    const outputId = await seedSummaryOutput(sourceKey, [
      { title: "Recover this follow-up", messageIds: [evidence.messageId] },
    ]);
    await db
      .insertInto("task_durability_route_state")
      .values({
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "route-fallback",
        source_key: sourceKey,
        mode: "durable_only",
        seed_state: "reviewed",
        seed_started_at: NOW.toISOString(),
        seed_reviewed_at: NOW.toISOString(),
        incremental_success_at: NOW.toISOString(),
        last_error: null,
      })
      .execute();
    const task = await createTaskRepository(db).upsertTask({
      parentEntityId: null,
      parentSourceRef: null,
      parentName: null,
      source: "summary",
      externalRef: null,
      title: "Existing durable task",
      status: "open",
      statusRaw: "open",
      statusAuthority: "local",
      assigneeEntityId: null,
      assigneeName: null,
      priority: "medium",
      dueAt: null,
      provenance: "summary",
      sourceTaskId: "fallback-task",
      createdByUserId: "user-1",
    });
    await db
      .updateTable("tasks")
      .set({
        source_platform: "slack",
        source_conversation_id: evidence.conversationId,
        source_anchor_key: `slack:${evidence.conversationId}:root`,
        origin_agent_output_id: outputId,
      })
      .where("id", "=", task.taskId)
      .execute();
    await db.schema.dropTable("task_completion_recommendations").execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "error",
      code: "durable_query_failed",
      fallback: [
        {
          title: "Recover this follow-up",
          sourceKey,
          sourceAnchorKey: `slack:${evidence.conversationId}:root`,
        },
      ],
    });
  });

  it("suppresses only the dismissed member anchor for same-title combined-route summaries", async () => {
    await seedUser(db);
    const firstSource = "slack:channel:C_FIRST";
    const secondSource = "slack:channel:C_SECOND";
    const routeSourceKey = `route:${createHash("sha256")
      .update([firstSource, secondSource].sort().join("|"))
      .digest("hex")
      .slice(0, 12)}`;
    await seedSummarizerConfig([
      {
        id: "combined-route",
        sources: [firstSource, secondSource],
        focus: null,
        sections: null,
        maxItemsPerSection: null,
        schedule: null,
        destination: { kind: "off" },
        enabled: true,
      },
    ]);
    const first = await seedConversationMessage("C_FIRST", "first-message");
    const second = await seedConversationMessage("C_SECOND", "second-message");
    const outputId = await seedSummaryOutput(routeSourceKey, [
      { title: "Send revised proposal", messageIds: [first.messageId] },
      { title: "Send revised proposal", messageIds: [second.messageId] },
    ]);
    await db
      .insertInto("task_durability_route_state")
      .values({
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "combined-route",
        source_key: routeSourceKey,
        mode: "hybrid",
        seed_state: "reviewed",
        seed_started_at: NOW.toISOString(),
        seed_reviewed_at: NOW.toISOString(),
        incremental_success_at: null,
        last_error: null,
      })
      .execute();
    await db
      .insertInto("task_seed_candidates")
      .values({
        id: "dismissed-first-anchor",
        agent_key: "conversation_summary",
        user_id: "user-1",
        route_id: "combined-route",
        source_key: routeSourceKey,
        origin_agent_output_id: outputId,
        origin_agent_output_item_id: null,
        title: "Send revised proposal",
        normalized_title: "send revised proposal",
        proposed_assignee_name: null,
        source_platform: "slack",
        source_conversation_id: first.conversationId,
        source_provider_thread_id: null,
        source_anchor_key: `slack:${first.conversationId}:root`,
        evidence_fingerprint: "dismissed-first-fingerprint",
        review_code: "DISM1234",
        review_state: "dismissed",
        accepted_task_id: null,
        reviewed_at: NOW.toISOString(),
        reviewed_by_user_id: "user-1",
      })
      .execute();

    const context = await dailyBriefDefinition.augmentRuntimeContext?.({
      db,
      config: createTestConfig(),
      users: createUserRepository(db),
      userId: "user-1",
      maxItemsPerSection: 5,
      baseContext: {
        outputDate: "2026-06-25",
        timezone: "UTC",
        sameDayPreviousOutput: null,
        previousDayOutput: null,
      },
    });

    expect(context?.followupReminder).toMatchObject({
      status: "ok",
      mode: "hybrid",
      untracked: [
        {
          title: "Send revised proposal",
          reviewCode: null,
        },
      ],
    });
  });
});
