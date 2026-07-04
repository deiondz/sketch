import { describe, expect, it } from "vitest";
import { extractRuntimeModelUsage, mergeRuntimeUsageByModel, usageForModel } from "./usage";

describe("agent runtime usage extraction", () => {
  it("reads cache token counts from the runtime inputTokenDetails shape observed in the AI SDK POC", () => {
    expect(
      extractRuntimeModelUsage({
        inputTokens: 512,
        inputTokenDetails: {
          noCacheTokens: 64,
          cacheReadTokens: 3901,
          cacheWriteTokens: 0,
        },
        outputTokens: 32,
      }),
    ).toEqual({
      inputTokens: 512,
      outputTokens: 32,
      cacheReadTokens: 3901,
      cacheWriteTokens: 0,
    });
  });

  it("falls back to raw nested provider usage shapes when standardized fields are absent", () => {
    expect(
      extractRuntimeModelUsage({
        inputTokens: { total: 90, cacheRead: 20, cacheWrite: 10 },
        outputTokens: { total: 7 },
      }),
    ).toEqual({
      inputTokens: 90,
      outputTokens: 7,
      cacheReadTokens: 20,
      cacheWriteTokens: 10,
    });
  });

  it("reads OpenRouter and OpenAI-compatible snake_case usage metadata", () => {
    expect(
      extractRuntimeModelUsage({
        prompt_tokens: 123,
        completion_tokens: 45,
        prompt_tokens_details: {
          cached_tokens: 67,
        },
      }),
    ).toEqual({
      inputTokens: 123,
      outputTokens: 45,
      cacheReadTokens: 67,
      cacheWriteTokens: 0,
    });
  });

  it("merges usage across model ids without assuming a single active model", () => {
    const usage = mergeRuntimeUsageByModel([
      usageForModel("claude-sonnet-4-6", {
        inputTokens: 10,
        outputTokens: 1,
        cacheReadTokens: 2,
        cacheWriteTokens: 3,
      }),
      usageForModel("claude-sonnet-4-6", {
        inputTokens: 5,
        outputTokens: 2,
        cacheReadTokens: 3,
        cacheWriteTokens: 4,
      }),
      usageForModel("claude-haiku-4-5", {
        inputTokens: 8,
        outputTokens: 9,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ]);

    expect(usage).toEqual({
      byModel: {
        "claude-sonnet-4-6": {
          inputTokens: 15,
          outputTokens: 3,
          cacheReadTokens: 5,
          cacheWriteTokens: 7,
        },
        "claude-haiku-4-5": {
          inputTokens: 8,
          outputTokens: 9,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      },
      totalInputTokens: 23,
      totalOutputTokens: 12,
      totalCacheReadTokens: 5,
      totalCacheWriteTokens: 7,
    });
  });
});
