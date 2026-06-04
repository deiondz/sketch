/**
 * Helpers for opening the web chat. Two modes:
 * - `chatTargetFromPrompt` sets `search.message`, which the chat route auto-sends
 *   to the real `/api/web-chat` agent (used by the home composer).
 * - `chatDraftTarget` sets `search.draft`, which the chat route pre-fills into the
 *   input but does NOT send — the user can edit the prompt, then hit send. This is
 *   what the Brief's action buttons use.
 */
export function createWebChatConversationId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return `chat-${uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}

export function chatTargetFromPrompt(value: string, createId = createWebChatConversationId) {
  return {
    to: "/chat/$conversationId" as const,
    params: { conversationId: createId() },
    search: { message: value.trim() },
  };
}

export function chatDraftTarget(value: string, createId = createWebChatConversationId) {
  return {
    to: "/chat/$conversationId" as const,
    params: { conversationId: createId() },
    search: { draft: value.trim() },
  };
}
