import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";

const { makeWASocketMock, fetchLatestBaileysVersionMock } = vi.hoisted(() => ({
  makeWASocketMock: vi.fn(),
  fetchLatestBaileysVersionMock: vi.fn(),
}));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return {
    ...actual,
    default: makeWASocketMock,
    makeWASocket: makeWASocketMock,
    fetchLatestBaileysVersion: fetchLatestBaileysVersionMock,
  };
});

const { WhatsAppBot } = await import("./bot");

interface FakeSocket {
  ev: { on: (event: string, handler: (payload: unknown) => Promise<void> | void) => void };
  end: ReturnType<typeof vi.fn>;
  user: { id: string } | undefined;
  emitConnectionUpdate: (payload: unknown) => Promise<void>;
}

function createFakeSocket(): FakeSocket {
  const handlers = new Map<string, Array<(payload: unknown) => Promise<void> | void>>();
  return {
    ev: {
      on: (event, handler) => {
        const existing = handlers.get(event) ?? [];
        existing.push(handler);
        handlers.set(event, existing);
      },
    },
    end: vi.fn(),
    user: { id: "10000000000:1@s.whatsapp.net" },
    emitConnectionUpdate: async (payload) => {
      for (const handler of handlers.get("connection.update") ?? []) await handler(payload);
    },
  };
}

function createAuthState() {
  return {
    state: { creds: {}, keys: {} },
    saveCreds: vi.fn().mockResolvedValue(undefined),
    clearCreds: vi.fn().mockResolvedValue(undefined),
  };
}

describe("WhatsAppBot pairing socket ownership", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    fetchLatestBaileysVersionMock.mockResolvedValue({ version: [2, 3000, 1], isLatest: true });
    makeWASocketMock.mockReset();
  });

  afterEach(async () => {
    await db.destroy();
    vi.restoreAllMocks();
  });

  function createBot(authState = createAuthState()) {
    return new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: async () => authState as never,
    });
  }

  it("ignores pairing close events once a newer socket owns the connection", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onError = vi.fn().mockResolvedValue(undefined);

    void bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    const reconnectSocket = createFakeSocket();
    const internals = bot as unknown as { sock: unknown; activeSocketGeneration: number };
    internals.sock = reconnectSocket;
    internals.activeSocketGeneration += 1;

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 500 }, message: "stale pairing close" } },
    });

    expect(internals.sock).toBe(reconnectSocket);
    expect(pairingSocket.end).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalledWith("stale pairing close");
  });

  it("clears only its own socket when pairing fails while still current", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onError = vi.fn().mockResolvedValue(undefined);

    void bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 500 }, message: "Connection Failure" } },
    });

    expect(onError).toHaveBeenCalledWith(expect.stringContaining("temporarily unavailable"));
    expect(onError).not.toHaveBeenCalledWith("Connection Failure");
    expect(pairingSocket.end).toHaveBeenCalledOnce();
    expect((bot as unknown as { sock: unknown }).sock).toBeNull();
  });

  it("settles the pairing promise when a newer socket supersedes it", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onError = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    const internals = bot as unknown as { sock: unknown; activeSocketGeneration: number };
    internals.sock = createFakeSocket();
    internals.activeSocketGeneration += 1;

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 500 }, message: "superseded" } },
    });

    await expect(pairing).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith("Pairing was superseded by a newer connection");
  });

  it("does not fire the QR callback from a stale pairing socket", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onQr = vi.fn().mockResolvedValue(undefined);

    void bot.startPairing({
      onQr,
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    const internals = bot as unknown as { sock: unknown; activeSocketGeneration: number };
    internals.sock = createFakeSocket();
    internals.activeSocketGeneration += 1;

    await pairingSocket.emitConnectionUpdate({ qr: "stale-qr-payload" });

    expect(onQr).not.toHaveBeenCalled();
  });

  it("forwards QR codes from the current pairing socket", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onQr = vi.fn().mockResolvedValue(undefined);

    void bot.startPairing({
      onQr,
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({ qr: "live-qr-payload" });

    expect(onQr).toHaveBeenCalledWith("live-qr-payload");
  });

  it("reports the paired phone number when the socket opens", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onConnected = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected,
      onError: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({ connection: "open" });

    await expect(pairing).resolves.toBeUndefined();
    expect(onConnected).toHaveBeenCalledWith("+10000000000");
  });

  it("attributes a logout during pairing and does not strand the promise", async () => {
    const authState = createAuthState();
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot(authState);
    const onError = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 401 }, message: "device_removed" } },
    });

    await expect(pairing).resolves.toBeUndefined();
    expect(authState.clearCreds).toHaveBeenCalledWith("pairing-logged-out");
    expect(onError).toHaveBeenCalledWith("Logged out — please try again");
  });

  it("surfaces an expired QR without clearing credentials", async () => {
    const authState = createAuthState();
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot(authState);
    const onError = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { message: "QR refs attempts ended" } },
    });

    await expect(pairing).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("QR code expired"));
    expect(authState.clearCreds).not.toHaveBeenCalled();
    expect((bot as unknown as { sock: unknown }).sock).toBeNull();
  });

  it("does not clear credentials on a 405 refusal", async () => {
    const authState = createAuthState();
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot(authState);
    const onError = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await pairingSocket.emitConnectionUpdate({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 405 }, message: "Connection Failure" } },
    });

    await expect(pairing).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("refusing new connections"));
    expect(authState.clearCreds).not.toHaveBeenCalled();
  });

  /**
   * Baileys does not await this listener, so a throw escaping it is an unhandled rejection and the
   * process exits — and the pairing path clears the reconnect pause against a SQLite file that a
   * reconnect storm leaves busy, so this is reachable rather than theoretical. Clearing the pause
   * is bookkeeping: a tenant that just paired successfully must be told so, not handed a failure
   * for a socket that is plainly open.
   */
  it("still completes pairing when the quarantine write fails", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: async () => createAuthState() as never,
      reconnectGuard: {
        read: async () => ({ pausedUntil: null, lastError: null, consecutiveFailures: 0, lastProbeAt: null }),
        pause: async () => {},
        recordFailure: async () => {},
        recordProbe: async () => {},
        clear: async () => {
          throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
        },
      },
    });
    const onError = vi.fn().mockResolvedValue(undefined);
    const onConnected = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected,
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    await expect(pairingSocket.emitConnectionUpdate({ connection: "open" })).resolves.toBeUndefined();
    await expect(pairing).resolves.toBeUndefined();
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
    expect(bot.isConnected).toBe(true);
  });

  it("settles once even when the socket closes repeatedly", async () => {
    const pairingSocket = createFakeSocket();
    makeWASocketMock.mockReturnValue(pairingSocket);
    const bot = createBot();
    const onError = vi.fn().mockResolvedValue(undefined);

    const pairing = bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });
    await vi.waitFor(() => expect(makeWASocketMock).toHaveBeenCalledOnce());

    const close = {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: 500 }, message: "Connection Failure" } },
    };
    await pairingSocket.emitConnectionUpdate(close);
    await pairingSocket.emitConnectionUpdate(close);

    await expect(pairing).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
