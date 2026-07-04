import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type LanguageModel, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentMessagesRepository } from "../db/repositories/agent-messages";
import { createSettingsRepository } from "../db/repositories/settings";
import type { DB } from "../db/schema";
import { createApp } from "../http";
import { createTestConfig, createTestDb, createTestLogger } from "../test-utils";
import { type RunAgentParams, runAgent } from "./runner";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./runtime/pricing";
import type { AgentRuntimeProvider } from "./runtime/provider";

const API_KEY = "sk_live_aisdk_test_key";

function usage(inputTokens: number, outputTokens: number) {
  return {
    inputTokens: { total: inputTokens, noCache: inputTokens, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTokens, text: outputTokens, reasoning: undefined },
  };
}

function textModel(text = "done"): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    provider: "mock-anthropic",
    modelId: "claude-sonnet-4-6",
    doStream: {
      stream: simulateReadableStream({
        chunks: [
          { type: "text-start", id: "text-1" },
          { type: "text-delta", id: "text-1", delta: text },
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

function calledToolNames(model: MockLanguageModelV4): string[] {
  return (model.doStreamCalls[0]?.tools ?? []).map((tool) => String(tool.name)).sort();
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

  function makeRunParams(model: LanguageModel, overrides: Partial<RunAgentParams> = {}): RunAgentParams {
    return {
      db,
      workspaceKey: "user-U1",
      userMessage: "hello",
      workspaceDir: workspace,
      claudeConfigDir: workspace,
      userName: "Alice",
      logger: createTestLogger(),
      platform: "slack",
      onProgressEvent: vi.fn().mockResolvedValue(undefined),
      agentRuntime: "aisdk",
      agentRuntimeProvider: mockProvider(model),
      ...overrides,
    };
  }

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

  it("upserts explicit AI SDK resume session ids so transcript lookup can find them", async () => {
    const explicitSessionId = "agent-runtime-explicit-resume";
    const settings = createSettingsRepository(db);
    await settings.create();
    await settings.update({ onboardingCompletedAt: new Date().toISOString(), sketchApiKey: API_KEY });

    await runAgent(
      makeRunParams(textModel("resumed explicit session"), {
        resumeSessionId: explicitSessionId,
        threadTs: "thread-1",
      }),
    );

    const session = await db
      .selectFrom("chat_sessions")
      .select(["workspace_key", "thread_key", "runtime", "session_id"])
      .where("session_id", "=", explicitSessionId)
      .executeTakeFirst();
    expect(session).toEqual({
      workspace_key: "user-U1",
      thread_key: "thread-1",
      runtime: "aisdk",
      session_id: explicitSessionId,
    });

    const app = createApp(db, createTestConfig({ DATA_DIR: workspace }), { logger: createTestLogger() });
    const res = await app.request(`/api/agent-sessions/${explicitSessionId}/messages`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      ok: true,
      runtime: "aisdk",
      sessionId: explicitSessionId,
      messages: [
        { seq: 1, role: "user", content: { role: "user", content: "hello" } },
        {
          seq: 2,
          role: "assistant",
          content: { role: "assistant", content: [{ type: "text", text: "resumed explicit session" }] },
        },
      ],
    });
  });

  it("exposes default workspace tools when agentAllowedTools is null", async () => {
    const model = textModel();

    await runAgent(makeRunParams(model, { agentAllowedTools: null }));

    expect(calledToolNames(model)).toEqual(["Bash", "Edit", "Glob", "Grep", "Read", "Write"]);
  });

  it("exposes only explicit allowlist tools that exist in the AI SDK runtime", async () => {
    const model = textModel();

    await runAgent(makeRunParams(model, { agentAllowedTools: ["Read", "Grep", "WebSearch"] }));

    expect(calledToolNames(model)).toEqual(["Grep", "Read"]);
  });

  it("does not register Bash when the persona allowlist excludes it", async () => {
    const model = textModel();

    await runAgent(makeRunParams(model, { agentAllowedTools: ["Read", "Write", "Edit", "Glob", "Grep"] }));

    expect(calledToolNames(model)).toEqual(["Edit", "Glob", "Grep", "Read", "Write"]);
  });

  it("rejects VisualAnalysis image handling instead of sending native image parts in the AI SDK runtime", async () => {
    const imagePath = join(workspace, "diagram.png");
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await expect(
      runAgent(
        makeRunParams(textModel(), {
          attachments: [
            {
              originalName: "diagram.png",
              mimeType: "image/png",
              localPath: imagePath,
              sizeBytes: 4,
            },
          ],
          visionConfig: {
            apiKey: "sk-or-vision",
            model: "xiaomi/mimo-v2.5",
            source: "env",
            providerMode: "env",
          },
        }),
      ),
    ).rejects.toThrow("AI SDK runtime does not support VisualAnalysis yet");
  });
});
