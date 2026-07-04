import type { Kysely } from "kysely";
import { type AgentMessageRow, createAgentMessagesRepository } from "../../db/repositories/agent-messages";
import type { DB } from "../../db/schema";
import type { AgentRuntimeMessage, AgentRuntimeSessionStore } from "./contracts";

function toRuntimeMessage(row: AgentMessageRow): AgentRuntimeMessage {
  return {
    seq: row.seq,
    role: row.role as AgentRuntimeMessage["role"],
    content: row.content,
  };
}

/** DB-backed Contract-3 session store over the agent_messages table. */
export function createDbAgentRuntimeSessionStore(db: Kysely<DB>): AgentRuntimeSessionStore {
  const messages = createAgentMessagesRepository(db);

  return {
    async load(sessionId) {
      return (await messages.loadBySession(sessionId)).map(toRuntimeMessage);
    },

    async appendTransactional(sessionId, batch) {
      await messages.appendBatch(
        batch.map((message) => ({
          sessionId,
          seq: message.seq,
          role: message.role,
          content: message.content,
        })),
      );
    },

    async reset(params) {
      if (params.sessionId) {
        await messages.deleteBySession(params.sessionId);
        return;
      }

      const rows = await db
        .selectFrom("chat_sessions")
        .select("session_id")
        .where("runtime", "=", params.runtime)
        .$if(params.workspaceKey !== undefined, (qb) => qb.where("workspace_key", "=", params.workspaceKey ?? ""))
        .$if(params.threadKey !== undefined, (qb) => qb.where("thread_key", "=", params.threadKey ?? ""))
        .execute();

      for (const row of rows) {
        await messages.deleteBySession(row.session_id);
      }
    },
  };
}
