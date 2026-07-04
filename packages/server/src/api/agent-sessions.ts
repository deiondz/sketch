import { Hono } from "hono";
import type { Kysely } from "kysely";
import { createAgentMessagesRepository } from "../db/repositories/agent-messages";
import type { DB } from "../db/schema";

function badRequest(code: string, message: string) {
  return { error: { code, message } };
}

function notFound(code: string, message: string) {
  return { error: { code, message } };
}

export function agentSessionRoutes(db: Kysely<DB>) {
  const routes = new Hono();

  routes.get("/:sessionId/messages", async (c) => {
    const sessionId = c.req.param("sessionId");
    if (!sessionId) {
      return c.json(badRequest("VALIDATION_ERROR", "Session ID is required"), 400);
    }

    const session = await db
      .selectFrom("chat_sessions")
      .select(["runtime", "session_id"])
      .where("session_id", "=", sessionId)
      .executeTakeFirst();
    if (!session) {
      return c.json(notFound("SESSION_NOT_FOUND", "Session not found"), 404);
    }

    if (session.runtime === "aisdk") {
      const messages = await createAgentMessagesRepository(db).loadBySession(sessionId);
      return c.json({
        ok: true,
        version: 1,
        runtime: "aisdk",
        sessionId,
        messages: messages.map((message) => ({
          seq: message.seq,
          role: message.role,
          content: message.content,
          createdAt: message.created_at,
        })),
      });
    }

    const { getSessionMessages } = await import("@anthropic-ai/claude-agent-sdk");
    const messages = await getSessionMessages(sessionId);
    return c.json({ ok: true, version: 1, runtime: "sdk", sessionId, messages });
  });

  return routes;
}
