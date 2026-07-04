import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb, createTestLogger } from "../../test-utils";
import type { RunAgentParams } from "../runner";
import {
  createAgentRuntimeCustomToolEffects,
  createDefaultAgentRuntimeCustomToolProvider,
} from "./custom-tools";

describe("AI SDK custom Sketch tool provider", () => {
  let workspace: string;
  let db: Kysely<DB>;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "sketch-runtime-custom-tools-"));
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
    await rm(workspace, { recursive: true, force: true });
  });

  function params(overrides: Partial<RunAgentParams> = {}): RunAgentParams {
    return {
      db,
      workspaceKey: "user-U1",
      userMessage: "hello",
      workspaceDir: workspace,
      userName: "Alice",
      logger: createTestLogger(),
      platform: "slack",
      onProgressEvent: vi.fn().mockResolvedValue(undefined),
      agentRuntime: "aisdk",
      ...overrides,
    };
  }

  it("registers namespaced custom tools and applies the persona allowlist", async () => {
    const effects = createAgentRuntimeCustomToolEffects();
    const provider = createDefaultAgentRuntimeCustomToolProvider({
      effects,
      transcriptionEnabled: false,
      visionAnalysisEnabled: false,
      visionConfig: null,
    });

    const tools = await provider.createTools(params({ agentAllowedTools: ["mcp__sketch__SendFileToChat", "Read"] }));

    expect(Object.keys(tools)).toEqual(["mcp__sketch__SendFileToChat"]);
  });

  it("exposes the conditional media tools only when enabled", async () => {
    const effects = createAgentRuntimeCustomToolEffects();
    const provider = createDefaultAgentRuntimeCustomToolProvider({
      effects,
      transcriptionEnabled: true,
      visionAnalysisEnabled: true,
      visionConfig: { apiKey: "sk-or-vision", model: "vision-model", source: "env", providerMode: "env" },
    });

    const tools = await provider.createTools(params());

    expect(tools.mcp__sketch__TranscribeAudio).toBeDefined();
    expect(tools.mcp__sketch__VisualAnalysis).toBeDefined();
  });

  it("invokes the wrapped SDK handler and preserves upload side effects", async () => {
    const filePath = join(workspace, "report.txt");
    await writeFile(filePath, "done");
    const effects = createAgentRuntimeCustomToolEffects();
    const provider = createDefaultAgentRuntimeCustomToolProvider({
      effects,
      transcriptionEnabled: false,
      visionAnalysisEnabled: false,
      visionConfig: null,
    });
    const tools = await provider.createTools(params());

    const result = await tools.mcp__sketch__SendFileToChat.execute?.({ file_path: filePath }, {} as never);

    expect(result).toEqual({ content: [{ type: "text", text: `File queued for upload: ${filePath}` }] });
    expect(effects.uploadCollector.drain()).toEqual([filePath]);
  });
});
