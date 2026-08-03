import { NoObjectGeneratedError, NoOutputGeneratedError, Output, generateText } from "ai";
import { z } from "zod";
import { extractRuntimeModelUsage } from "../../agent/runtime/usage";
import { automationAuthoringOutputSchema } from "./schema";
import {
  AutomationAuthoringGeneratedOutputError,
  type StructuredAutomationAuthoringGeneration,
  type StructuredAutomationAuthoringGenerator,
} from "./service";

interface GenerateTextInput {
  model: Parameters<typeof generateText>[0]["model"];
  instructions: string;
  prompt: string;
  output: ReturnType<typeof Output.object>;
  providerOptions: NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;
  maxRetries: 0;
  timeout: { totalMs: number };
  maxOutputTokens: number;
  include: { requestBody: false; requestMessages: false; responseBody: false };
}

interface GenerateTextResultLike {
  output: unknown;
  response: { modelId: string };
  usage: unknown;
}

type GenerateTextLike = (input: GenerateTextInput) => Promise<GenerateTextResultLike>;

const OPENROUTER_AUTHORING_PROVIDER_OPTIONS = {
  openrouter: {
    provider: { require_parameters: true },
  },
} as const;

interface NoObjectGeneratedLike {
  response?: { modelId?: string };
  usage?: unknown;
}

function sdkCostFromUsage(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const raw = (usage as { raw?: unknown }).raw;
  if (!raw || typeof raw !== "object") return 0;
  const cost = (raw as { cost?: unknown }).cost;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : 0;
}

function generationFrom(params: {
  output: unknown;
  model: string;
  usage: unknown;
}): StructuredAutomationAuthoringGeneration {
  return {
    output: params.output,
    model: params.model,
    usage: extractRuntimeModelUsage(params.usage),
    sdkCostUsd: sdkCostFromUsage(params.usage),
  };
}

function decodeDefinitionJson(definitionJson: string): unknown {
  const trimmed = definitionJson.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\s*```$/i.exec(trimmed);
  return JSON.parse(fenced?.[1] ?? trimmed);
}

export function createAiSdkAutomationAuthoringGenerator(
  deps: {
    generateText?: GenerateTextLike;
    isNoObjectGeneratedError?: (error: unknown) => boolean;
    isNoOutputGeneratedError?: (error: unknown) => boolean;
  } = {},
): StructuredAutomationAuthoringGenerator {
  const runGenerateText: GenerateTextLike =
    deps.generateText ??
    ((input) => generateText(input as Parameters<typeof generateText>[0]) as Promise<GenerateTextResultLike>);
  const isNoObjectGeneratedError = deps.isNoObjectGeneratedError ?? NoObjectGeneratedError.isInstance;
  const isNoOutputGeneratedError = deps.isNoOutputGeneratedError ?? NoOutputGeneratedError.isInstance;

  return {
    async generate(params) {
      try {
        const result = await runGenerateText({
          model: params.provider.model,
          instructions: `${params.instructions}

Return exactly one transport JSON object with the keys kind, definitionJson, and question.
- For kind "definition", set definitionJson to the JSON-encoded definition object, without Markdown code fences, and question to an empty string.
- For kind "clarification", set definitionJson to an empty string and question to the clarification question.

The decoded semantic output must conform exactly to this schema:
${JSON.stringify(z.toJSONSchema(automationAuthoringOutputSchema))}`,
          prompt: params.prompt,
          output: Output.object({ schema: params.outputSchema }),
          providerOptions: OPENROUTER_AUTHORING_PROVIDER_OPTIONS,
          maxRetries: params.maxRetries,
          timeout: { totalMs: params.timeoutMs },
          maxOutputTokens: params.maxOutputTokens,
          include: { requestBody: false, requestMessages: false, responseBody: false },
        });
        const generation = generationFrom({
          output: result.output,
          model: result.response.modelId || params.provider.modelId,
          usage: result.usage,
        });
        try {
          const transport = params.outputSchema.parse(result.output);
          return {
            ...generation,
            output:
              transport.kind === "definition"
                ? { kind: "definition", definition: decodeDefinitionJson(transport.definitionJson) }
                : { kind: "clarification", question: transport.question },
          };
        } catch {
          throw new AutomationAuthoringGeneratedOutputError(undefined, generation);
        }
      } catch (error) {
        if (!isNoObjectGeneratedError(error) && !isNoOutputGeneratedError(error)) throw error;
        const structuredError = error as NoObjectGeneratedLike;
        throw new AutomationAuthoringGeneratedOutputError(
          undefined,
          generationFrom({
            output: null,
            model: structuredError.response?.modelId || params.provider.modelId,
            usage: structuredError.usage,
          }),
        );
      }
    },
  };
}
