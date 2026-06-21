import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunAgentParams, RunAgentResult } from "../agent/runner";
import { type DailyBriefItemInput, createDailyBriefRepository } from "../db/repositories/daily-briefs";
import { createSettingsRepository } from "../db/repositories/settings";
import { createTaskRepository } from "../db/repositories/tasks";
import { createUserRepository } from "../db/repositories/users";
import type { DB } from "../db/schema";
import type { QueueManager } from "../queue";
import { createTestConfig, createTestDb, createTestLogger } from "../test-utils";
import { DailyBriefService } from "./service";

const BRIEF_DATE = "2026-06-15";
const NEXT_BRIEF_DATE = "2026-06-16";

describe("DailyBriefService durable brief tasks", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("suppresses done durable tasks and scrubs completed prior todos only with the flag on", async () => {
    const users = createUserRepository(db);
    const user = await users.create({ name: "Daily Brief User", email: "brief-owner@example.com" });
    await seedIndexedFile(db, "brief-file-1", user.id);
    await seedCompletedBrief(db, user.id, BRIEF_DATE);
    await seedCompletedBrief(db, user.id, "2026-06-14");
    const taskRepo = createTaskRepository(db);
    await taskRepo.promoteBriefTask({
      userId: user.id,
      todo: dailyBriefItem({ title: "Open durable task", label: "todo" }),
      knowledgeRefs: { entityIds: [], fileIds: ["brief-file-1"] },
    });
    await taskRepo.promoteBriefTask({
      userId: user.id,
      todo: dailyBriefItem({ title: "Done durable task", label: "done" }),
      knowledgeRefs: { entityIds: [], fileIds: ["brief-file-1"] },
    });

    const openDurableTasks = await taskRepo.loadOpenDurableTasksForBrief({
      userId: user.id,
      userEmails: ["brief-owner@example.com"],
    });
    await seedCompletedBrief(db, user.id, NEXT_BRIEF_DATE);
    const flagOn = await runBriefAndCaptureContext(db, user.id, true, NEXT_BRIEF_DATE);
    const taskCountBeforeFlagOff = await countTasks(db);
    const flagOff = await runBriefAndCaptureContext(db, user.id, false, BRIEF_DATE, [
      dailyBriefItem({
        title: "Flag-off emitted todo",
        knowledgeRefs: { entityIds: [], fileIds: ["brief-file-1"] },
      }),
    ]);
    const taskCountAfterFlagOff = await countTasks(db);

    expect(openDurableTasks.map((task) => task.title)).toEqual(["Open durable task"]);
    expect(flagOff.context).not.toHaveProperty("openDurableTasks");
    expect(flagOff.context.sameDayPreviousBrief.items.map((item: { title: string }) => item.title)).toEqual([
      "Completed prior todo",
      "Open prior todo",
    ]);
    expect(flagOff.context.previousDayBrief.items.map((item: { title: string }) => item.title)).toEqual([
      "Completed prior todo",
      "Open prior todo",
    ]);
    expect(flagOff.instructions).not.toContain("These tasks already exist with the shown status");
    expect(taskCountAfterFlagOff).toBe(taskCountBeforeFlagOff);
    expect(flagOn.context.openDurableTasks.map((task: { title: string }) => task.title)).toEqual(["Open durable task"]);
    expect(flagOn.context.sameDayPreviousBrief.items.map((item: { title: string }) => item.title)).toEqual([
      "Open prior todo",
    ]);
    expect(flagOn.context.previousDayBrief.items.map((item: { title: string }) => item.title)).toEqual([
      "Open prior todo",
    ]);
    expect(flagOn.instructions).toContain(
      "These tasks already exist with the shown status — render them as-is and only create todos for genuinely new work; do not duplicate an existing task.",
    );
  });
});

async function runBriefAndCaptureContext(
  db: Kysely<DB>,
  userId: string,
  experimentalFlag: boolean,
  briefDate: string,
  items: DailyBriefItemInput[] = [],
) {
  const tasks: Array<() => Promise<void>> = [];
  const capturedParams: RunAgentParams[] = [];
  const service = new DailyBriefService({
    db,
    config: createTestConfig({ EXPERIMENTAL_FLAG: experimentalFlag }),
    logger: createTestLogger(),
    users: createUserRepository(db),
    settings: createSettingsRepository(db),
    runAgent: async (params) => {
      capturedParams.push(params);
      if (!params.dailyBriefWriter) throw new Error("dailyBriefWriter missing");
      await params.dailyBriefWriter.write({
        briefDate,
        timezone: "UTC",
        masthead: { title: "Daily Brief", summary: "Summary" },
        rawPayload: {
          briefDate,
          timezone: "UTC",
          masthead: { title: "Daily Brief", summary: "Summary" },
          todos: [],
          customerUpdates: [],
          activeProjects: [],
        },
        items,
      });
      return runResult();
    },
    queueManager: createPausedQueueManager(tasks),
  });

  const row = await service.requestGenerationForUser({
    userId,
    briefDate,
    triggerType: "manual",
  });
  if (!row) throw new Error("Expected a running brief");
  await tasks.at(-1)?.();
  const params = capturedParams[0];
  if (!params) throw new Error("runAgent was not called");
  return {
    context: parseRuntimeContext(params.userMessage),
    instructions: params.agentInstructions ?? "",
  };
}

async function countTasks(db: Kysely<DB>): Promise<number> {
  const row = await db
    .selectFrom("tasks")
    .select((eb) => eb.fn.countAll<number>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

function createPausedQueueManager(tasks: Array<() => Promise<void>>): QueueManager {
  return {
    getQueue: () => ({
      enqueue: (task: () => Promise<void>) => {
        tasks.push(task);
      },
    }),
  } as unknown as QueueManager;
}

async function seedCompletedBrief(db: Kysely<DB>, userId: string, briefDate: string): Promise<void> {
  const repo = createDailyBriefRepository(db);
  const running = await repo.createRunning({ userId, briefDate, timezone: "UTC", triggerType: "manual" });
  await repo.completeBrief({
    briefId: running.row.id,
    masthead: { title: "Daily Brief", summary: "Summary" },
    rawPayload: {},
    items: [
      dailyBriefItem({ title: "Completed prior todo", label: "done", sortOrder: 0 }),
      dailyBriefItem({ title: "Open prior todo", label: "todo", sortOrder: 1 }),
    ],
  });
}

async function seedIndexedFile(db: Kysely<DB>, id: string, userId: string): Promise<void> {
  await db
    .insertInto("connector_configs")
    .values({
      id: `connector-${id}`,
      connector_type: "google-drive",
      auth_type: "oauth",
      credentials: "{}",
      created_by: userId,
    })
    .execute();
  await db
    .insertInto("indexed_files")
    .values({
      id,
      connector_config_id: `connector-${id}`,
      provider_file_id: `provider-${id}`,
      file_name: `${id}.md`,
      file_type: "document",
      content_category: "document",
      source: "google-drive",
      source_path: null,
      provider_url: null,
      content: "Task source",
      summary: null,
      context_note: null,
      access_scope_id: null,
      content_hash: null,
      source_updated_at: null,
      source_created_at: null,
      synced_at: new Date().toISOString(),
      embedding_status: "pending",
    })
    .execute();
}

function dailyBriefItem(overrides: Partial<DailyBriefItemInput> = {}): DailyBriefItemInput {
  return {
    sectionKey: "todos",
    title: "Brief todo",
    summary: "Summary",
    priority: "high",
    label: "todo",
    knowledgeRefs: { entityIds: [], fileIds: [] },
    sortOrder: 0,
    ...overrides,
  };
}

function parseRuntimeContext(userMessage: string) {
  const marker = "Runtime context:\n";
  const index = userMessage.lastIndexOf(marker);
  if (index === -1) throw new Error("Runtime context marker not found");
  return JSON.parse(userMessage.slice(index + marker.length));
}

function runResult(): RunAgentResult {
  return {
    messageSent: true,
    sessionId: "daily-brief-session",
    costUsd: 0,
    auxCostUsd: 0,
    pendingUploads: [],
    rawUsage: {
      model: null,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      webSearchRequests: 0,
      webFetchRequests: 0,
      durationApiMs: 0,
      numTurns: 0,
      stopReason: null,
      errorSubtype: null,
      isResumedSession: false,
      totalAttachments: 0,
      imageCount: 0,
      nonImageCount: 0,
      mimeTypes: [],
      fileSizes: [],
      promptMode: "text",
      toolCalls: [],
      auxLlmCalls: [],
      sdkCostUsd: 0,
    },
    trace: { progressEvents: [], finalText: "Done" },
  };
}
