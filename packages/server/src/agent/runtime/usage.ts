import type { LanguageModelUsage } from "ai";
import type { AgentRuntimeModelUsage, AgentRuntimeUsage } from "./contracts";

function numberFrom(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function nestedNumber(value: unknown, path: readonly string[]): number {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== "object") return 0;
    current = (current as Record<string, unknown>)[key];
  }
  return numberFrom(current);
}

export function extractRuntimeModelUsage(usage: unknown): AgentRuntimeModelUsage {
  return {
    inputTokens:
      numberFrom((usage as LanguageModelUsage | undefined)?.inputTokens) ||
      nestedNumber(usage, ["inputTokens", "total"]) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.promptTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.prompt_tokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.input_tokens),
    outputTokens:
      numberFrom((usage as LanguageModelUsage | undefined)?.outputTokens) ||
      nestedNumber(usage, ["outputTokens", "total"]) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.completionTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.completion_tokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.output_tokens),
    cacheReadTokens:
      nestedNumber(usage, ["inputTokenDetails", "cacheReadTokens"]) ||
      nestedNumber(usage, ["inputTokenDetails", "cachedTokens"]) ||
      nestedNumber(usage, ["inputTokens", "cacheRead"]) ||
      nestedNumber(usage, ["promptTokensDetails", "cachedTokens"]) ||
      nestedNumber(usage, ["prompt_tokens_details", "cached_tokens"]) ||
      nestedNumber(usage, ["input_tokens_details", "cached_tokens"]) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cachedInputTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cacheReadInputTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cache_read_input_tokens),
    cacheWriteTokens:
      nestedNumber(usage, ["inputTokenDetails", "cacheWriteTokens"]) ||
      nestedNumber(usage, ["inputTokens", "cacheWrite"]) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cacheCreationInputTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cacheWriteInputTokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cache_creation_input_tokens) ||
      numberFrom((usage as Record<string, unknown> | undefined)?.cache_write_input_tokens),
  };
}

export function emptyRuntimeUsage(modelId: string): AgentRuntimeUsage {
  return usageForModel(modelId, {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  });
}

export function usageForModel(modelId: string, usage: AgentRuntimeModelUsage): AgentRuntimeUsage {
  return {
    byModel: { [modelId]: usage },
    totalInputTokens: usage.inputTokens,
    totalOutputTokens: usage.outputTokens,
    totalCacheReadTokens: usage.cacheReadTokens,
    totalCacheWriteTokens: usage.cacheWriteTokens,
  };
}

export function mergeRuntimeUsageByModel(usages: readonly AgentRuntimeUsage[]): AgentRuntimeUsage {
  const byModel: Record<string, AgentRuntimeModelUsage> = {};

  for (const usage of usages) {
    for (const [model, modelUsage] of Object.entries(usage.byModel)) {
      const current = byModel[model] ?? {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };
      byModel[model] = {
        inputTokens: current.inputTokens + modelUsage.inputTokens,
        outputTokens: current.outputTokens + modelUsage.outputTokens,
        cacheReadTokens: current.cacheReadTokens + modelUsage.cacheReadTokens,
        cacheWriteTokens: current.cacheWriteTokens + modelUsage.cacheWriteTokens,
      };
    }
  }

  const totals = Object.values(byModel).reduce(
    (acc, usage) => ({
      totalInputTokens: acc.totalInputTokens + usage.inputTokens,
      totalOutputTokens: acc.totalOutputTokens + usage.outputTokens,
      totalCacheReadTokens: acc.totalCacheReadTokens + usage.cacheReadTokens,
      totalCacheWriteTokens: acc.totalCacheWriteTokens + usage.cacheWriteTokens,
    }),
    { totalInputTokens: 0, totalOutputTokens: 0, totalCacheReadTokens: 0, totalCacheWriteTokens: 0 },
  );

  return { byModel, ...totals };
}
