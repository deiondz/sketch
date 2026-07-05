/**
 * Persists the Claude Agent SDK session ID per workspace (and optionally per thread) in the DB.
 *
 * DMs and group chats use a workspace-level row (thread_key = '').
 * Channel mentions use per-thread rows (thread_key = threadTs) so threads don't
 * bleed into each other. The workspace_key is the directory name under workspaces/:
 * a user ID for DMs, "channel-{channelId}" for Slack channels, or "wa-group-{jid}"
 * for WhatsApp groups.
 *
 * Uses '' (empty string) as the sentinel for "no thread" instead of NULL so the
 * UNIQUE(workspace_key, thread_key) constraint works identically in SQLite and Postgres.
 */
import type { Kysely } from "kysely";
import { createAgentMessagesRepository } from "../db/repositories/agent-messages";
import type { DB } from "../db/schema";
import type { AgentRuntimeKind } from "./runtime/contracts";

const SDK_RUNTIME = "sdk";
const AI_SDK_RUNTIME = "aisdk";

export async function getSessionId(
  db: Kysely<DB>,
  workspaceKey: string,
  threadKey?: string,
): Promise<string | undefined> {
  return getSessionIdForRuntime(db, workspaceKey, threadKey, SDK_RUNTIME);
}

export async function getSessionIdForRuntime(
  db: Kysely<DB>,
  workspaceKey: string,
  threadKey: string | undefined,
  runtime: AgentRuntimeKind,
): Promise<string | undefined> {
  const row = await db
    .selectFrom("chat_sessions")
    .select("session_id")
    .where("workspace_key", "=", workspaceKey)
    .where("thread_key", "=", threadKey ?? "")
    .where("runtime", "=", runtime)
    .executeTakeFirst();
  return row?.session_id;
}

export async function saveSessionId(
  db: Kysely<DB>,
  workspaceKey: string,
  sessionId: string,
  threadKey?: string,
): Promise<void> {
  await saveSessionIdForRuntime(db, workspaceKey, sessionId, threadKey, SDK_RUNTIME);
}

export async function saveSessionIdForRuntime(
  db: Kysely<DB>,
  workspaceKey: string,
  sessionId: string,
  threadKey: string | undefined,
  runtime: AgentRuntimeKind,
): Promise<void> {
  await db
    .insertInto("chat_sessions")
    .values({ workspace_key: workspaceKey, thread_key: threadKey ?? "", runtime, session_id: sessionId })
    .onConflict((oc) =>
      oc.columns(["workspace_key", "thread_key", "runtime"]).doUpdateSet({
        session_id: sessionId,
      }),
    )
    .execute();
}

export class SessionWorkspaceConflictError extends Error {
  constructor(sessionId: string) {
    super(`Session id belongs to another workspace: ${sessionId}`);
    this.name = "SessionWorkspaceConflictError";
  }
}

/**
 * Caller-supplied AI SDK session ids are externally meaningful but agent_messages is still keyed only by session_id.
 * Until that table grows a workspace key, the run path must reserve each explicit id for exactly one workspace.
 */
export async function assertSessionIdBelongsToRuntimeWorkspace(
  db: Kysely<DB>,
  workspaceKey: string,
  sessionId: string,
  runtime: AgentRuntimeKind,
): Promise<void> {
  const rows = await db
    .selectFrom("chat_sessions")
    .select("workspace_key")
    .where("runtime", "=", runtime)
    .where("session_id", "=", sessionId)
    .execute();

  if (rows.some((row) => row.workspace_key !== workspaceKey)) {
    throw new SessionWorkspaceConflictError(sessionId);
  }
}

export async function deleteSessionId(db: Kysely<DB>, workspaceKey: string, threadKey?: string): Promise<void> {
  await db
    .deleteFrom("chat_sessions")
    .where("workspace_key", "=", workspaceKey)
    .where("thread_key", "=", threadKey ?? "")
    .where("runtime", "=", SDK_RUNTIME)
    .execute();
}

export async function resetRuntimeSessions(db: Kysely<DB>, workspaceKey: string, threadKey?: string): Promise<void> {
  const rows = await db
    .selectFrom("chat_sessions")
    .select(["session_id", "runtime"])
    .where("workspace_key", "=", workspaceKey)
    .where("thread_key", "=", threadKey ?? "")
    .execute();

  const aiSdkSessionIds = rows
    .filter((row) => row.runtime === AI_SDK_RUNTIME)
    .map((row) => row.session_id)
    .filter((sessionId): sessionId is string => Boolean(sessionId));
  const messages = createAgentMessagesRepository(db);

  for (const sessionId of aiSdkSessionIds) {
    await messages.deleteBySession(sessionId);
  }

  await db
    .deleteFrom("chat_sessions")
    .where("workspace_key", "=", workspaceKey)
    .where("thread_key", "=", threadKey ?? "")
    .execute();
}
