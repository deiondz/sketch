import { createHash } from "node:crypto";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models/user";
const CATALOG_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

export interface OpenRouterModel {
  id: string;
  name: string;
  description: string | null;
  contextLength: number | null;
  promptPrice: string | null;
  completionPrice: string | null;
  compatible: boolean;
  compatibilityIssues: string[];
}

export interface OpenRouterModelCatalog {
  models: OpenRouterModel[];
  stale: boolean;
}

interface CacheEntry {
  catalog: OpenRouterModelCatalog;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();

function cacheKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseModel(value: unknown): OpenRouterModel | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  const architecture =
    record.architecture && typeof record.architecture === "object"
      ? (record.architecture as Record<string, unknown>)
      : {};
  const pricing =
    record.pricing && typeof record.pricing === "object" ? (record.pricing as Record<string, unknown>) : {};
  const inputModalities = stringArray(architecture.input_modalities);
  const outputModalities = stringArray(architecture.output_modalities);
  const supportedParameters = stringArray(record.supported_parameters);
  const compatibilityIssues = [
    ...(!inputModalities.includes("text") ? ["No text input"] : []),
    ...(!outputModalities.includes("text") ? ["No text output"] : []),
    ...(!supportedParameters.includes("tools") ? ["No tool calling"] : []),
  ];

  return {
    id: record.id,
    name: typeof record.name === "string" && record.name.length > 0 ? record.name : record.id,
    description: nullableString(record.description),
    contextLength: nullableNumber(record.context_length),
    promptPrice: nullableString(pricing.prompt),
    completionPrice: nullableString(pricing.completion),
    compatible: compatibilityIssues.length === 0,
    compatibilityIssues,
  };
}

export async function listOpenRouterModels(
  apiKey: string,
  options: { fetch?: typeof fetch; now?: number } = {},
): Promise<OpenRouterModelCatalog> {
  const key = cacheKey(apiKey);
  const now = options.now ?? Date.now();
  const cached = cache.get(key);
  if (cached && now - cached.fetchedAt < CATALOG_TTL_MS) return cached.catalog;

  try {
    const response = await (options.fetch ?? fetch)(OPENROUTER_MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!response.ok) throw new Error(`OpenRouter model catalog failed with HTTP ${response.status}`);
    const body = (await response.json()) as { data?: unknown[] };
    const models = (body.data ?? []).map(parseModel).filter((model): model is OpenRouterModel => model !== null);
    const catalog = { models, stale: false };
    if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, { catalog, fetchedAt: now });
    return catalog;
  } catch (error) {
    if (cached) return { ...cached.catalog, stale: true };
    throw error;
  }
}
