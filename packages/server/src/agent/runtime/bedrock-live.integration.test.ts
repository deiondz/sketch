import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../../db/schema";
import { createTestDb, createTestLogger } from "../../test-utils";
import { runAgent } from "../runner";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./pricing";

function findEnvPath(): string | undefined {
  let currentPath = process.cwd();
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = resolve(currentPath, ".env");
    if (existsSync(candidate)) return candidate;

    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) return undefined;
    currentPath = parentPath;
  }

  return undefined;
}

const envPath = findEnvPath();

if (envPath) {
  loadDotenv({ path: envPath, override: false, quiet: true });
}

const LIVE_BEDROCK_ENABLED = process.env.AGENT_RUNTIME_LIVE_BEDROCK === "1";
const BEDROCK_SMOKE_MODEL_ID = "us.anthropic.claude-sonnet-4-6";

function missingBedrockEnv(): string[] {
  return ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"].filter((name) => !process.env[name]);
}

function bedrockRegion(): string | null {
  return process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || null;
}

describe.skipIf(!LIVE_BEDROCK_ENABLED)("agent runtime Bedrock live smoke", () => {
  let db: Kysely<DB>;
  let workspaceDir: string;

  beforeEach(async () => {
    db = await createTestDb();
    workspaceDir = await mkdtemp(join(tmpdir(), "sketch-bedrock-runtime-"));
    await mkdir(workspaceDir, { recursive: true });
  });

  afterEach(async () => {
    await db.destroy();
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it("runs two resumed turns through the main runAgent AI SDK path", async () => {
    const missing = missingBedrockEnv();
    const region = bedrockRegion();
    if (!region) missing.push("AWS_REGION or AWS_DEFAULT_REGION");

    if (missing.length > 0) {
      console.log(`Skipping live Bedrock smoke: missing ${missing.join(", ")}`);
      return;
    }

    const loadAgentRuntimeProviderConfig = vi.fn().mockResolvedValue({
      provider: "bedrock" as const,
      modelId: BEDROCK_SMOKE_MODEL_ID,
      region,
      awsAccessKeyId: process.env.AWS_ACCESS_KEY_ID,
      awsSecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      awsSessionToken: process.env.AWS_SESSION_TOKEN,
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });
    const stableContext = Array.from(
      { length: 900 },
      (_, index) => `Stable cache anchor line ${index}: Sketch runtime Bedrock cache verification.`,
    ).join("\n");
    const baseParams = {
      db,
      workspaceKey: "bedrock-live-user",
      workspaceDir,
      claudeConfigDir: workspaceDir,
      userName: "Bedrock Live",
      logger: createTestLogger(),
      platform: "slack" as const,
      onProgressEvent: vi.fn().mockResolvedValue(undefined),
      agentRuntime: "aisdk" as const,
      loadAgentRuntimeProviderConfig,
      maxTurns: 1,
      agentInstructions: stableContext,
    };

    const turn1 = await runAgent({
      ...baseParams,
      userMessage: "Reply with the words: Bedrock runtime main path turn one ok.",
    });
    const turn2 = await runAgent({
      ...baseParams,
      userMessage: "Reply with the words: Bedrock runtime resumed turn two ok.",
    });

    console.log(
      JSON.stringify(
        {
          model: BEDROCK_SMOKE_MODEL_ID,
          turn1SessionId: turn1.sessionId,
          turn1Text: turn1.trace.finalText,
          turn1InputTokens: turn1.rawUsage.inputTokens,
          turn1OutputTokens: turn1.rawUsage.outputTokens,
          turn1CacheReadTokens: turn1.rawUsage.cacheReadTokens,
          turn1CacheWriteTokens: turn1.rawUsage.cacheCreationTokens,
          turn2SessionId: turn2.sessionId,
          turn2Text: turn2.trace.finalText,
          turn2InputTokens: turn2.rawUsage.inputTokens,
          turn2OutputTokens: turn2.rawUsage.outputTokens,
          turn2CacheReadTokens: turn2.rawUsage.cacheReadTokens,
          turn2CacheWriteTokens: turn2.rawUsage.cacheCreationTokens,
          turn2Resumed: turn2.rawUsage.isResumedSession,
        },
        null,
        2,
      ),
    );

    expect(turn1.trace.finalText?.trim().length ?? 0).toBeGreaterThan(0);
    expect(turn2.trace.finalText?.trim().length ?? 0).toBeGreaterThan(0);
    expect(turn2.sessionId).toBe(turn1.sessionId);
    expect(turn2.rawUsage.isResumedSession).toBe(true);
    expect(turn2.rawUsage.cacheReadTokens).toBeGreaterThan(0);
  }, 180_000);
});
