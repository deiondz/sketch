export async function verifyAnthropicApiKey(apiKey: string): Promise<void> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-haiku-4-5",
      max_tokens: 1,
      messages: [{ role: "user", content: "Ping" }],
    }),
  });
  if (!response.ok) {
    throw new Error(response.status === 401 || response.status === 403 ? "invalid_auth" : "verification_failed");
  }
}

export async function verifyOpenRouterApiKey(apiKey: string): Promise<void> {
  const response = await fetch("https://openrouter.ai/api/v1/key", {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) {
    throw new Error(response.status === 401 || response.status === 403 ? "invalid_auth" : "verification_failed");
  }
}
