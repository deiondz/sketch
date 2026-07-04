import type { RunAgentParams } from "../runner";

/** Runtime persisted in chat_sessions.runtime. */
export type AgentRuntimeKind = "sdk" | "aisdk";

/** Provider families the in-process runtime must create without mutating process.env. */
export type AgentRuntimeProviderKind = "anthropic" | "bedrock" | "openrouter" | "vertex" | "openai-compatible";

/** Built-in workspace tools the runtime owns directly once the SDK loop is replaced. */
export type AgentRuntimeWorkspaceToolName = "Bash" | "Read" | "Write" | "Edit" | "Glob" | "Grep";

/** Stop reasons normalized by the runtime boundary. */
export type AgentRuntimeStopReason =
  | "end_turn"
  | "max_tokens"
  | "stop_sequence"
  | "tool_use"
  | "aborted"
  | "error"
  | "unknown";

/** Main chat run contract remains the public runner contract while runtime selection is flag-gated inside runner.ts. */
export type AgentRuntimeRunParams = RunAgentParams;

/**
 * Lightweight workflow steps are a first-class runtime entry point, but they do not inherit chat sessions,
 * MCP integrations, skills, or the main runner prompt stack.
 */
export interface WorkflowLightStepRuntimeParams {
  prompt: string;
  input: unknown;
  workspaceDir: string;
  outputPlatform: "slack" | "whatsapp";
  formattingOnlySystemPrompt: string;
  maxTurns: 10;
  model?: string | null;
  abortSignal?: AbortSignal;
  tools: readonly AgentRuntimeWorkspaceToolName[];
  persistSession: false;
  mcpServers?: never;
  skillsEnabled: false;
}

/** Tool lifecycle data captured before a tool handler runs. */
export interface AgentRuntimeToolStart {
  name: string;
  input: Record<string, unknown>;
}

/** Tool lifecycle data captured after a tool handler settles. */
export interface AgentRuntimeToolEnd {
  name: string;
  input: Record<string, unknown>;
  result: unknown;
  durationMs: number;
  error?: { message: string; name?: string };
}

/**
 * Stream and side-effect hooks the runtime emits. onToolStart/onToolEnd are internal hooks for upload draining,
 * integration-card capture, skill-name attribution, and auxiliary LLM cost accounting.
 */
export interface AgentRuntimeEvents {
  onSessionId?: (sessionId: string) => void | Promise<void>;
  onTextDelta?: (text: string) => void | Promise<void>;
  onToolStart?: (event: AgentRuntimeToolStart) => void | Promise<void>;
  onToolEnd?: (event: AgentRuntimeToolEnd) => void | Promise<void>;
}

/** Token usage for one provider model id. */
export interface AgentRuntimeModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** Usage is keyed by exact provider model id because pricing and cache semantics are provider-specific. */
export interface AgentRuntimeUsage {
  byModel: Record<string, AgentRuntimeModelUsage>;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
}

/** Pricing table entry owned by Sketch rather than provider-reported SDK totals. */
export interface AgentRuntimeModelPricing {
  inputUsdPerMillionTokens: number;
  outputUsdPerMillionTokens: number;
  cacheReadUsdPerMillionTokens: number;
  cacheWriteUsdPerMillionTokens: number;
}

/** Runtime cost table keyed by provider and model id. */
export type AgentRuntimeCostTable = Record<string, Record<string, AgentRuntimeModelPricing>>;

/** Cost result for one model after applying the configured pricing table. */
export interface AgentRuntimeModelCost {
  provider: AgentRuntimeProviderKind;
  model: string;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  totalUsd: number;
}

/** Fully computed cost payload returned with every runtime result. */
export interface AgentRuntimeCostSummary {
  totalUsd: number;
  byModel: Record<string, AgentRuntimeModelCost>;
  pricing: AgentRuntimeCostTable;
}

/** Runtime wall-clock and provider-call timing. */
export interface AgentRuntimeDurations {
  totalMs: number;
  providerMs: number;
}

/** Normalized result shape consumed by queues, telemetry, adapters, and workflow delivery. */
export interface AgentRuntimeResult {
  sessionId: string;
  finalText: string;
  stopReason: AgentRuntimeStopReason;
  num_turns: number;
  durations: AgentRuntimeDurations;
  usage: AgentRuntimeUsage;
  cost: AgentRuntimeCostSummary;
}

/** Message role persisted in agent_messages.role. */
export type AgentRuntimeMessageRole = "system" | "user" | "assistant" | "tool";

/** Persisted ModelMessage JSON before it is serialized into agent_messages.content. */
export interface AgentRuntimeMessage {
  seq: number;
  role: AgentRuntimeMessageRole;
  content: unknown;
}

/** Session store contract for the in-process runtime. */
export interface AgentRuntimeSessionStore {
  load(sessionId: string): Promise<AgentRuntimeMessage[]>;
  appendTransactional(sessionId: string, messages: readonly AgentRuntimeMessage[]): Promise<void>;
  reset(params: {
    sessionId?: string;
    workspaceKey?: string;
    threadKey?: string;
    runtime: AgentRuntimeKind;
  }): Promise<void>;
}

/** Explicit provider construction input resolved from settings/env before the runtime starts. */
export interface AgentRuntimeProviderFactoryConfig {
  provider: AgentRuntimeProviderKind;
  modelId: string;
  apiKey?: string | null;
  baseUrl?: string | null;
  region?: string | null;
  headers?: Record<string, string>;
  providerOptions?: Record<string, unknown>;
  costTable: AgentRuntimeCostTable;
}
