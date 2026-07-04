import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LanguageModel, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentMessagesRepository } from "../db/repositories/agent-messages";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { runAgent } from "./runner";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./runtime/pricing";
import type { AgentRuntimeProvider } from "./runtime/provider";

function usage(inputTokens: number, outputTokens: number) {
  return {
    inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
  };
}

function mockProvider(model: LanguageModel): AgentRuntimeProvider {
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

describe("runAgent AI SDK runtime path", () => {
  let db: Kysely<DB>;
  let workspace: string;

  beforeEach(async () => {
    db = await createTestDb();
    workspace = await mkdtemp(join(tmpdir(), "sketch-runner-aisdk-"));
    await mkdir(join(workspace, "notes"));
    await writeFile(join(workspace, "notes", "today.txt"), "alpha");
  });

  afterEach(async () => {
    await db.destroy();
    await rm(workspace, { recursive: true, force: true });
  });

  it("runs a workspace-tool loop through the main path and resumes the DB session on turn two", async () => {
    const model = new MockLanguageModelV4({
      provider: "mock-anthropic",
      modelId: "claude-sonnet-4-6",
      doStream: [
        {
          stream: simulateReadableStream({
            chunks: [
              { type: "tool-call", toolCallId: "tool-1", toolName: "Read", input: '{"file_path":"notes/today.txt"}' },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: undefined },
                usage: usage(20, 1),
              },
            ],
          }),
        },
        {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "text-1" },
              { type: "text-delta", id: "text-1", delta: "saw alpha" },
              { type: "text-end", id: "text-1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: usage(30, 3),
              },
            ],
          }),
        },
        {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "text-2" },
              { type: "text-delta", id: "text-2", delta: "resumed" },
              { type: "text-end", id: "text-2" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: usage(40, 2),
              },
            ],
          }),
        },
      ],
    });
    const onProgressEvent = vi.fn().mockResolvedValue(undefined);
    const onSessionId = vi.fn().mockResolvedValue(undefined);

    const turn1 = await runAgent({
      db,
      workspaceKey: "user-U1",
      userMessage: "read today's notes",
      workspaceDir: workspace,
      claudeConfigDir: workspace,
      userName: "Alice",
      logger: createTestLogger(),
      platform: "slack",
      onProgressEvent,
      onSessionId,
      agentRuntime: "aisdk",
      agentRuntimeProvider: mockProvider(model),
    });
    const turn2 = await runAgent({
      db,
      workspaceKey: "user-U1",
      userMessage: "continue",
      workspaceDir: workspace,
      claudeConfigDir: workspace,
      userName: "Alice",
      logger: createTestLogger(),
      platform: "slack",
      onProgressEvent: vi.fn().mockResolvedValue(undefined),
      agentRuntime: "aisdk",
      agentRuntimeProvider: mockProvider(model),
    });

    expect(turn1.trace.progressEvents).toEqual([
      { kind: "tool_use", toolName: "Read", input: { file_path: "notes/today.txt" } },
    ]);
    expect(turn1.trace.finalText).toBe("saw alpha");
    expect(turn2.sessionId).toBe(turn1.sessionId);
    expect(turn2.rawUsage.isResumedSession).toBe(true);
    expect(turn2.trace.finalText).toBe("resumed");
    expect(onSessionId).toHaveBeenCalledWith(turn1.sessionId);

    const rows = await createAgentMessagesRepository(db).loadBySession(turn1.sessionId);
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant", "tool", "assistant", "user", "assistant"]);
    expect(model.doStreamCalls.at(-1)?.prompt.length).toBeGreaterThan(2);
  });
});
