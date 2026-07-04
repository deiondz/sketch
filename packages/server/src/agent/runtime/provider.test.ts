import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_RUNTIME_COST_TABLE } from "./pricing";
import { createAgentRuntimeProvider, resolveAgentRuntimeProviderConfigFromSettings } from "./provider";

describe("agent runtime provider factory", () => {
  it("constructs direct Anthropic models and anchors cache breakpoints on instructions and last message", () => {
    const provider = createAgentRuntimeProvider({
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      apiKey: "sk-ant-test",
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });

    const prompt = provider.preparePrompt({
      systemPrompt: "format like Sketch",
      prompt: "summarize this",
      cacheBreakpoints: true,
    });

    expect(provider.provider).toBe("anthropic");
    expect(provider.modelId).toBe("claude-sonnet-4-6");
    expect(prompt.instructions).toMatchObject({
      role: "system",
      content: "format like Sketch",
      providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    });
    expect(prompt.messages).toEqual([
      {
        role: "user",
        content: "summarize this",
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
      },
    ]);
  });

  it("constructs Bedrock models and puts the cache point on the system instructions payload", () => {
    const provider = createAgentRuntimeProvider({
      provider: "bedrock",
      modelId: "us.anthropic.claude-sonnet-4-6",
      region: "us-east-1",
      awsAccessKeyId: "AKIATEST",
      awsSecretAccessKey: "secret",
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });

    const prompt = provider.preparePrompt({
      systemPrompt: "format like Sketch",
      prompt: "summarize this",
      cacheBreakpoints: true,
    });

    expect(provider.provider).toBe("bedrock");
    expect(provider.modelId).toBe("us.anthropic.claude-sonnet-4-6");
    expect(prompt.instructions).toMatchObject({
      role: "system",
      content: "format like Sketch",
      providerOptions: { bedrock: { cachePoint: { type: "default" } } },
    });
    expect(prompt.messages).toEqual([
      {
        role: "user",
        content: "summarize this",
        providerOptions: { bedrock: { cachePoint: { type: "default" } } },
      },
    ]);
  });

  it("constructs arbitrary OpenRouter models through the OpenAI-compatible provider without cache markers", () => {
    const provider = createAgentRuntimeProvider({
      provider: "openrouter",
      modelId: "vendor/non-claude-live-model",
      apiKey: "or-test",
      baseUrl: "https://openrouter.ai/api/v1",
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });

    expect(provider.provider).toBe("openrouter");
    expect(provider.modelId).toBe("vendor/non-claude-live-model");
    expect(provider.preparePrompt({ systemPrompt: "sys", prompt: "user", cacheBreakpoints: true })).toEqual({
      instructions: "sys",
      messages: [{ role: "user", content: "user" }],
    });
  });

  it("constructs Vertex models from explicit project settings", () => {
    const provider = createAgentRuntimeProvider({
      provider: "vertex",
      modelId: "claude-sonnet-4-6",
      vertexProject: "sketch-prod",
      vertexLocation: "us-east5",
      costTable: DEFAULT_AGENT_RUNTIME_COST_TABLE,
    });

    expect(provider.provider).toBe("vertex");
    expect(provider.modelId).toBe("claude-sonnet-4-6");
  });

  it("derives provider config from settings without mutating Claude SDK env resolution", () => {
    const config = resolveAgentRuntimeProviderConfigFromSettings(
      {
        llm_provider: "bedrock",
        anthropic_api_key: null,
        aws_access_key_id: "settings-key",
        aws_secret_access_key: "settings-secret",
        aws_region: "ap-south-1",
        model_id: "us.anthropic.claude-sonnet-4-6",
      },
      {},
    );

    expect(config).toMatchObject({
      provider: "bedrock",
      modelId: "us.anthropic.claude-sonnet-4-6",
      awsAccessKeyId: "settings-key",
      awsSecretAccessKey: "settings-secret",
      region: "ap-south-1",
    });
  });
});
