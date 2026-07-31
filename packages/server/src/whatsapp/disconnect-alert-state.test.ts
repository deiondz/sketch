import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { WhatsAppBot } from "./bot";
import { isBaileysDisconnected } from "./disconnect-alert-state";

function createConnectionSocket() {
  const handlers = new Map<string, (payload: unknown) => Promise<void>>();
  const socket = {
    ev: {
      on: (event: string, handler: (payload: unknown) => Promise<void>) => {
        handlers.set(event, handler);
      },
    },
    end: vi.fn(),
    /** Present from construction for any paired account — this is the field the old sensor read. */
    user: { id: "919876543210:12@s.whatsapp.net" },
  };
  return { socket, emit: async (payload: unknown) => handlers.get("connection.update")?.(payload) };
}

describe("isBaileysDisconnected", () => {
  let db: Kysely<DB>;
  const bots: WhatsAppBot[] = [];

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    for (const bot of bots) await bot.stop();
    bots.length = 0;
    await db.destroy();
  });

  function createBot() {
    const bot = new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: async () =>
        ({
          state: { creds: {}, keys: {} },
          saveCreds: vi.fn().mockResolvedValue(undefined),
          clearCreds: vi.fn().mockResolvedValue(undefined),
        }) as never,
    });
    bots.push(bot);
    return bot;
  }

  function attach(bot: WhatsAppBot, connection: ReturnType<typeof createConnectionSocket>, generation: number) {
    const internals = bot as unknown as {
      sock: unknown;
      activeSocketGeneration: number;
      setSocketState: (state: string, generation: number) => void;
      registerConnectionHandler: (socket: unknown, authState: unknown, generation: number) => void;
    };
    internals.sock = connection.socket;
    internals.activeSocketGeneration = generation;
    internals.setSocketState("connecting", generation);
    internals.registerConnectionHandler(
      connection.socket,
      { clearCreds: vi.fn().mockResolvedValue(undefined) },
      generation,
    );
  }

  async function seedCreds() {
    await db
      .insertInto("whatsapp_creds")
      .values({ id: "default", creds: JSON.stringify({ me: { id: "919876543210:12@s.whatsapp.net" } }) })
      .execute();
  }

  /**
   * Phase 1 acceptance from the plan: replay the incident shape — credentials present, socket never
   * opens — and assert the alert predicate reports the tenant as disconnected. On the old sensor
   * this was false, which is why the alert was discarded ~770 times over eight and a half hours.
   */
  it("reports a paired tenant whose socket never opens as disconnected", async () => {
    await seedCreds();
    const bot = createBot();

    for (let generation = 1; generation <= 5; generation += 1) {
      const connection = createConnectionSocket();
      attach(bot, connection, generation);
      await connection.emit({
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 405 }, message: "Connection Failure" } },
      });
    }

    await expect(isBaileysDisconnected({ bot })).resolves.toBe(true);
  });

  it("reports a live connection as healthy", async () => {
    await seedCreds();
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    await expect(isBaileysDisconnected({ bot })).resolves.toBe(false);
  });

  /** Otherwise an intentionally unpaired tenant holds a permanently active disconnected alert. */
  it("does not alert for a tenant that has no session on file", async () => {
    const bot = createBot();

    await expect(isBaileysDisconnected({ bot })).resolves.toBe(false);
  });

  it("stops alerting once the connection recovers", async () => {
    await seedCreds();
    const bot = createBot();
    const failing = createConnectionSocket();
    attach(bot, failing, 1);
    await failing.emit({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 405 } } },
    });
    await expect(isBaileysDisconnected({ bot })).resolves.toBe(true);

    const recovered = createConnectionSocket();
    attach(bot, recovered, 2);
    await recovered.emit({ connection: "open" });

    await expect(isBaileysDisconnected({ bot })).resolves.toBe(false);
  });

  it("defers to the supervisor in gateway mode", async () => {
    await expect(isBaileysDisconnected({ supervisor: { requiresPairing: false, isConnected: false } })).resolves.toBe(
      true,
    );
    await expect(isBaileysDisconnected({ supervisor: { requiresPairing: true, isConnected: true } })).resolves.toBe(
      true,
    );
    await expect(isBaileysDisconnected({ supervisor: { requiresPairing: false, isConnected: true } })).resolves.toBe(
      false,
    );
  });

  it("reports healthy when WhatsApp is not configured at all", async () => {
    await expect(isBaileysDisconnected({})).resolves.toBe(false);
  });
});
