import { DisconnectReason } from "@whiskeysockets/baileys";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { WhatsAppBot } from "./bot";

/**
 * `user` is present from the moment the socket is constructed for any previously-paired account —
 * in Baileys it is a getter over persisted credentials, not live connection state. Modelling that
 * faithfully is what makes these tests discriminating: the old sensor read exactly this field.
 */
function createConnectionSocket() {
  const handlers = new Map<string, (payload: unknown) => Promise<void>>();
  const socket = {
    ev: {
      on: (event: string, handler: (payload: unknown) => Promise<void>) => {
        handlers.set(event, handler);
      },
    },
    end: vi.fn(),
    user: { id: "919876543210:12@s.whatsapp.net" },
  };
  return {
    socket,
    emit: async (payload: unknown) => handlers.get("connection.update")?.(payload),
  };
}

function createAuthState() {
  return {
    state: { creds: {}, keys: {} },
    saveCreds: vi.fn().mockResolvedValue(undefined),
    clearCreds: vi.fn().mockResolvedValue(undefined),
  };
}

describe("WhatsAppBot liveness", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    /** Failed closes arm a reconnect timer; leaving it running would fire against a destroyed DB. */
    for (const bot of bots) await bot.stop();
    bots.length = 0;
    await db.destroy();
  });

  const bots: WhatsAppBot[] = [];

  function createBot() {
    const bot = new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: async () => createAuthState() as never,
    });
    bots.push(bot);
    return bot;
  }

  /** Installs a socket the way createSocket would, so the connection handler's guard passes. */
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
    internals.registerConnectionHandler(connection.socket, createAuthState(), generation);
  }

  it("reports not connected while a socket is merely connecting", () => {
    const bot = createBot();
    attach(bot, createConnectionSocket(), 1);

    expect(bot.isConnected).toBe(false);
    expect(bot.liveSocketState).toBe("connecting");
  });

  it("reports connected only after the socket actually opens", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await connection.emit({ connection: "open" });

    expect(bot.isConnected).toBe(true);
    expect(bot.liveSocketState).toBe("open");
  });

  /**
   * The incident shape: credentials on file, socket repeatedly failing to open. The old sensor
   * read `sock.user` and reported connected throughout, which discarded every disconnect alert.
   */
  it("stays disconnected across repeated failed reconnects while credentials remain", async () => {
    await db
      .insertInto("whatsapp_creds")
      .values({ id: "default", creds: JSON.stringify({ me: { id: "1:1@s" } }) })
      .execute();
    const bot = createBot();

    for (let generation = 1; generation <= 5; generation += 1) {
      const connection = createConnectionSocket();
      attach(bot, connection, generation);
      await connection.emit({
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 405 }, message: "Connection Failure" } },
      });
      expect(bot.isConnected).toBe(false);
    }

    expect(await bot.isPaired()).toBe(true);
    expect(bot.lastClose.statusCode).toBe(405);
    expect(bot.lastClose.at).not.toBeNull();
  });

  it("goes disconnected the moment the socket closes", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    await connection.emit({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.connectionClosed } } },
    });

    expect(bot.isConnected).toBe(false);
    expect(bot.lastClose.statusCode).toBe(DisconnectReason.connectionClosed);
  });

  it("records a watchdog close, which carries no status code", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    await connection.emit({ connection: "close", lastDisconnect: undefined });

    expect(bot.isConnected).toBe(false);
    expect(bot.lastClose.statusCode).toBeUndefined();
  });

  it("goes disconnected synchronously on stop, with no Baileys event", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    await bot.stop();

    expect(bot.isConnected).toBe(false);
  });

  it("goes disconnected synchronously on disconnect", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    await bot.disconnect();

    expect(bot.isConnected).toBe(false);
  });

  it("goes disconnected synchronously on cancelPairing", async () => {
    const bot = createBot();
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    await connection.emit({ connection: "open" });

    bot.cancelPairing();

    expect(bot.isConnected).toBe(false);
  });

  it("does not let a superseded generation resurrect liveness", () => {
    const bot = createBot();
    attach(bot, createConnectionSocket(), 5);
    const internals = bot as unknown as { setSocketState: (state: string, generation: number) => void };

    internals.setSocketState("open", 2);

    expect(bot.isConnected).toBe(false);
  });
});
