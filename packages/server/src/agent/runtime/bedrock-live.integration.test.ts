import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";
import { runAgentRuntimeCore } from "./core";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./pricing";
import { createAgentRuntimeProvider } from "./provider";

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
  it("streams text and reads cache on the second identical Sonnet 4.6 run", async () => {
    const missing = missingBedrockEnv();
    const region = bedrockRegion();
    if (!region) missing.push("AWS_REGION or AWS_DEFAULT_REGION");

    if (missing.length > 0) {
      console.log(`Skipping live Bedrock smoke: missing ${missing.join(", ")}`);
      return;
    }

    const provider = createAgentRuntimeProvider({
      provider: "bedrock",
      modelId: BEDROCK_SMOKE_MODEL_ID,
      region,
      awsAccessKeyId: process.env.AWS_ACCESS_KEY_ID,
      awsSecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      awsSessionToken: process.env.AWS_SESSION_TOKEN,
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });
    const systemPrompt = [
      "You are a concise smoke-test assistant. Reply with one short sentence.",
      ...Array.from(
        { length: 900 },
        (_, index) => `Stable cache anchor line ${index}: Sketch runtime Bedrock cache verification.`,
      ),
    ].join("\n");
    const prompt = "Reply with the words: Bedrock runtime smoke ok.";

    const turn1 = await runAgentRuntimeCore({
      provider,
      prompt,
      systemPrompt,
      maxTurns: 1,
      persistSession: false,
    });
    const turn2 = await runAgentRuntimeCore({
      provider,
      prompt,
      systemPrompt,
      maxTurns: 1,
      persistSession: false,
    });

    const turn1Usage = turn1.usage.byModel[BEDROCK_SMOKE_MODEL_ID];
    const turn2Usage = turn2.usage.byModel[BEDROCK_SMOKE_MODEL_ID];

    console.log(
      JSON.stringify(
        {
          model: BEDROCK_SMOKE_MODEL_ID,
          turn1Text: turn1.finalText,
          turn1InputTokens: turn1Usage?.inputTokens ?? 0,
          turn1OutputTokens: turn1Usage?.outputTokens ?? 0,
          turn1CacheReadTokens: turn1Usage?.cacheReadTokens ?? 0,
          turn1CacheWriteTokens: turn1Usage?.cacheWriteTokens ?? 0,
          turn2Text: turn2.finalText,
          turn2InputTokens: turn2Usage?.inputTokens ?? 0,
          turn2OutputTokens: turn2Usage?.outputTokens ?? 0,
          turn2CacheReadTokens: turn2Usage?.cacheReadTokens ?? 0,
          turn2CacheWriteTokens: turn2Usage?.cacheWriteTokens ?? 0,
        },
        null,
        2,
      ),
    );

    expect(turn1.finalText.trim().length).toBeGreaterThan(0);
    expect(turn2.finalText.trim().length).toBeGreaterThan(0);
    expect(turn2Usage?.cacheReadTokens ?? 0).toBeGreaterThan(0);
  }, 180_000);
});
