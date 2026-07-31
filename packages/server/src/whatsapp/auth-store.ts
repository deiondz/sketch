import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  type SignalDataTypeMap,
  initAuthCreds,
  makeCacheableSignalKeyStore,
} from "@whiskeysockets/baileys";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "../db/schema";
import type { Logger } from "../logger";

/**
 * Why a credential clear happened. Required at every call site so an unpairing is always
 * attributable in the logs — after the 2026-07-29 canvas-ai incident we could not tell which
 * code path had deleted a tenant's credentials.
 */
export type WhatsAppCredentialClearReason =
  | "logged-out"
  | "pairing-logged-out"
  | "admin-disconnect"
  | "admin-disconnect-no-active-auth-state";

/**
 * Whether a WhatsApp session exists on file, and who it belongs to.
 *
 * Distinct from liveness: this survives an outage, a socket close, and a process restart,
 * because it is read from persisted credentials rather than from `sock.user`. Pairing gates and
 * the disconnect route need an answer that does not vanish the moment the socket drops.
 */
export interface WhatsAppStoredPairing {
  paired: boolean;
  phoneNumber: string | null;
  lid: string | null;
}

const UNPAIRED: WhatsAppStoredPairing = { paired: false, phoneNumber: null, lid: null };

/**
 * Shared by the in-process bot and by the gateway-mode parent, which cannot reach the child's
 * socket during an outage and would otherwise report a paired tenant as never-paired.
 */
export async function readStoredPairing(db: Kysely<DB>, logger?: Logger): Promise<WhatsAppStoredPairing> {
  const row = await db.selectFrom("whatsapp_creds").select("creds").where("id", "=", "default").executeTakeFirst();
  if (!row) return UNPAIRED;

  try {
    const creds = JSON.parse(row.creds, BufferJSON.reviver) as AuthenticationCreds;
    const id = creds.me?.id ?? null;
    return {
      paired: true,
      phoneNumber: id ? `+${id.split(":")[0].split("@")[0]}` : null,
      lid: creds.me?.lid ?? null,
    };
  } catch (err) {
    /** A credential row that will not parse is still a session on file — report paired, not absent. */
    logger?.warn({ err }, "Could not parse stored WhatsApp credentials");
    return { paired: true, phoneNumber: null, lid: null };
  }
}

/**
 * DB-backed Baileys credential and Signal key storage.
 * Replaces useMultiFileAuthState with Kysely/SQLite storage.
 * Auth keys update on every sent/received message -- DB is cleaner
 * than high-frequency file writes. Also consolidates all persistent
 * state in one place (backup = copy sketch.db).
 */
export async function createDbAuthState(
  db: Kysely<DB>,
  logger?: Logger,
  options: {
    withWriteFence?: <T>(callback: (executor: Kysely<DB> | Transaction<DB>) => Promise<T>) => Promise<T>;
  } = {},
): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clearCreds: (reason: WhatsAppCredentialClearReason) => Promise<void>;
}> {
  let cleared = false;
  const row = await db.selectFrom("whatsapp_creds").selectAll().where("id", "=", "default").executeTakeFirst();
  const creds: AuthenticationCreds = row ? JSON.parse(row.creds, BufferJSON.reviver) : initAuthCreds();
  const write = options.withWriteFence ?? (async (callback) => callback(db));

  const saveCreds = async () => {
    if (cleared) return;
    const json = JSON.stringify(creds, BufferJSON.replacer);
    await write(async (executor) => {
      const existing = await executor
        .selectFrom("whatsapp_creds")
        .select("id")
        .where("id", "=", "default")
        .executeTakeFirst();
      if (cleared) return;
      if (existing) {
        await executor.updateTable("whatsapp_creds").set({ creds: json }).where("id", "=", "default").execute();
      } else {
        await executor.insertInto("whatsapp_creds").values({ id: "default", creds: json }).execute();
      }
    });
  };

  const clearCreds = async (reason: WhatsAppCredentialClearReason) => {
    cleared = true;
    logger?.warn({ reason }, "Clearing WhatsApp credentials");
    await write(async (executor) => {
      await executor.deleteFrom("whatsapp_creds").execute();
      await executor.deleteFrom("whatsapp_keys").execute();
    });
  };

  const keys: AuthenticationState["keys"] = makeCacheableSignalKeyStore(
    {
      async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
        const rows = await db
          .selectFrom("whatsapp_keys")
          .selectAll()
          .where("type", "=", type)
          .where("key_id", "in", ids)
          .execute();

        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const row of rows) {
          result[row.key_id] = JSON.parse(row.value, BufferJSON.reviver);
        }
        return result;
      },
      async set(data: Record<string, Record<string, unknown>>) {
        if (cleared) return;
        await write(async (executor) => {
          for (const [type, entries] of Object.entries(data)) {
            for (const [id, value] of Object.entries(entries)) {
              if (cleared) return;
              if (value === null || value === undefined) {
                await executor.deleteFrom("whatsapp_keys").where("type", "=", type).where("key_id", "=", id).execute();
              } else {
                const json = JSON.stringify(value, BufferJSON.replacer);
                const existing = await executor
                  .selectFrom("whatsapp_keys")
                  .select("key_id")
                  .where("type", "=", type)
                  .where("key_id", "=", id)
                  .executeTakeFirst();
                if (cleared) return;
                if (existing) {
                  await executor
                    .updateTable("whatsapp_keys")
                    .set({ value: json })
                    .where("type", "=", type)
                    .where("key_id", "=", id)
                    .execute();
                } else {
                  await executor.insertInto("whatsapp_keys").values({ type, key_id: id, value: json }).execute();
                }
              }
            }
          }
        });
      },
    },
    logger as unknown as Parameters<typeof makeCacheableSignalKeyStore>[1],
  );

  return {
    state: { creds, keys },
    saveCreds,
    clearCreds,
  };
}
