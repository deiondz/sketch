import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb } from "../../test-utils";
import { runAgentRuntimeCore } from "./core";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./pricing";
import type { AgentRuntimeProvider } from "./provider";
import { createDbAgentRuntimeSessionStore } from "./session-store";

function usage(inputTokens: number, outputTokens: number) {
  return {
    inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
  };
}

function mockProvider(model: MockLanguageModelV4): AgentRuntimeProvider {
  return {
    provider: "anthropic",
    modelId: "claude-sonnet-4-6",
    model,
    costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    preparePrompt: (input) => ({
      instructions: input.systemPrompt,
      messages: input.messages ?? [{ role: "user", content: input.prompt }],
    }),
  };
}

describe("DB-backed agent runtime session store", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("round-trips messages ordered by seq", async () => {
    const store = createDbAgentRuntimeSessionStore(db);

    await store.appendTransactional("sess-ai", [
      { role: "user", content: { role: "user", content: "one" } },
      { role: "assistant", content: { role: "assistant", content: "two" } },
    ]);

    await expect(store.load("sess-ai")).resolves.toEqual([
      { seq: 1, role: "user", content: { role: "user", content: "one" } },
      { seq: 2, role: "assistant", content: { role: "assistant", content: "two" } },
    ]);
  });

  it("allocates monotonic seq values across appends to the same session", async () => {
    const store = createDbAgentRuntimeSessionStore(db);

    await store.appendTransactional("sess-ai", [{ role: "user", content: { role: "user", content: "one" } }]);
    await store.appendTransactional("sess-ai", [
      { role: "assistant", content: { role: "assistant", content: "two" } },
      { role: "user", content: { role: "user", content: "three" } },
    ]);

    const rows = await store.load("sess-ai");
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(rows.map((row) => row.content)).toEqual([
      { role: "user", content: "one" },
      { role: "assistant", content: "two" },
      { role: "user", content: "three" },
    ]);
  });

  it("does not append a partially failed provider run", async () => {
    const store = createDbAgentRuntimeSessionStore(db);
    const model = new MockLanguageModelV4({
      provider: "mock-anthropic",
      modelId: "claude-sonnet-4-6",
      doStream: {
        stream: simulateReadableStream({
          chunks: [{ type: "error", error: new Error("provider failed before a completed run") }],
        }),
      },
    });

    await expect(
      runAgentRuntimeCore({
        provider: mockProvider(model),
        prompt: "hello",
        systemPrompt: "system",
        maxTurns: 1,
        persistSession: true,
        sessionId: "sess-crash",
        sessionStore: store,
      }),
    ).rejects.toThrow("Agent runtime provider failed");

    await expect(store.load("sess-crash")).resolves.toEqual([]);
  });

  it("appends the user turn and response messages at run end, then resets", async () => {
    const store = createDbAgentRuntimeSessionStore(db);
    const model = new MockLanguageModelV4({
      provider: "mock-anthropic",
      modelId: "claude-sonnet-4-6",
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "text-1" },
            { type: "text-delta", id: "text-1", delta: "done" },
            { type: "text-end", id: "text-1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: usage(10, 2),
            },
          ],
        }),
      },
    });

    await runAgentRuntimeCore({
      provider: mockProvider(model),
      prompt: "hello",
      systemPrompt: "system",
      maxTurns: 1,
      persistSession: true,
      sessionId: "sess-complete",
      sessionStore: store,
    });

    const rows = await store.load("sess-complete");
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(rows[0].content).toEqual({ role: "user", content: "hello" });

    await store.reset({ sessionId: "sess-complete", runtime: "aisdk" });
    await expect(store.load("sess-complete")).resolves.toEqual([]);
  });

  it("resets rows by runtime session lookup", async () => {
    const store = createDbAgentRuntimeSessionStore(db);
    await db
      .insertInto("chat_sessions")
      .values({ workspace_key: "user-U1", thread_key: "", runtime: "aisdk", session_id: "sess-ai" })
      .execute();
    await db
      .insertInto("chat_sessions")
      .values({ workspace_key: "user-U1", thread_key: "", runtime: "sdk", session_id: "sess-sdk" })
      .execute();
    await store.appendTransactional("sess-ai", [{ role: "user", content: { role: "user", content: "ai" } }]);
    await store.appendTransactional("sess-sdk", [{ role: "user", content: { role: "user", content: "sdk" } }]);

    await store.reset({ workspaceKey: "user-U1", threadKey: "", runtime: "aisdk" });

    await expect(store.load("sess-ai")).resolves.toEqual([]);
    await expect(store.load("sess-sdk")).resolves.toHaveLength(1);
  });
});
