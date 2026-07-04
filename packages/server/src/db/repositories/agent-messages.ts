import type { Insertable, Kysely, Selectable } from "kysely";
import type { AgentMessagesTable, DB } from "../schema";

export type AgentMessageRow = Omit<Selectable<AgentMessagesTable>, "content"> & { content: unknown };
export type AgentMessageRole = "system" | "user" | "assistant" | "tool";

export interface AgentMessageInsert {
  sessionId: string;
  seq: number;
  role: AgentMessageRole;
  content: unknown;
  createdAt?: string;
}

function serializeContent(content: unknown): string {
  return JSON.stringify(content) ?? "null";
}

function parseContent(content: string): unknown {
  return JSON.parse(content) as unknown;
}

function toRow(row: Selectable<AgentMessagesTable>): AgentMessageRow {
  return { ...row, content: parseContent(row.content) };
}

function toInsert(message: AgentMessageInsert): Insertable<AgentMessagesTable> {
  return {
    session_id: message.sessionId,
    seq: message.seq,
    role: message.role,
    content: serializeContent(message.content),
    ...(message.createdAt ? { created_at: message.createdAt } : {}),
  };
}

export function createAgentMessagesRepository(db: Kysely<DB>) {
  return {
    async appendBatch(messages: readonly AgentMessageInsert[]): Promise<void> {
      if (messages.length === 0) return;

      await db.transaction().execute(async (trx) => {
        await trx.insertInto("agent_messages").values(messages.map(toInsert)).execute();
      });
    },

    async loadBySession(sessionId: string): Promise<AgentMessageRow[]> {
      const rows = await db
        .selectFrom("agent_messages")
        .selectAll()
        .where("session_id", "=", sessionId)
        .orderBy("seq", "asc")
        .execute();
      return rows.map(toRow);
    },

    async deleteBySession(sessionId: string): Promise<void> {
      await db.deleteFrom("agent_messages").where("session_id", "=", sessionId).execute();
    },
  };
}
