import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { WhatsAppBot } from "./bot";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createAuthState() {
  return {
    state: { creds: {}, keys: {} },
    saveCreds: vi.fn().mockResolvedValue(undefined),
    clearCreds: vi.fn().mockResolvedValue(undefined),
  };
}

describe("WhatsAppBot.disconnect", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
  });

  afterEach(async () => {
    await db.destroy();
  });

  function createBot(authStateFactory: () => Promise<ReturnType<typeof createAuthState>>) {
    return new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: authStateFactory as never,
    });
  }

  it("clears credentials with the admin-disconnect reason when an auth state is active", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);
    (bot as unknown as { authState: unknown }).authState = authState;

    await bot.disconnect();

    expect(authState.clearCreds).toHaveBeenCalledWith("admin-disconnect");
    expect((bot as unknown as { authState: unknown }).authState).toBeNull();
  });

  it("builds a fresh auth state and records the distinct reason when none is active", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);

    await bot.disconnect();

    expect(authState.clearCreds).toHaveBeenCalledWith("admin-disconnect-no-active-auth-state");
  });

  it("succeeds when nothing was ever connected", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);

    await expect(bot.disconnect()).resolves.toBeUndefined();
    expect(authState.clearCreds).toHaveBeenCalledOnce();
  });

  it("is safe to call repeatedly", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);

    await bot.disconnect();
    await bot.disconnect();

    expect(authState.clearCreds).toHaveBeenCalledTimes(2);
  });

  it("marks the bot as stopping so an in-flight reconnect cannot reinstall a socket", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);

    await bot.disconnect();

    expect((bot as unknown as { stopping: boolean }).stopping).toBe(true);
  });

  it("clears a pending reconnect timer", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);
    const internals = bot as unknown as { reconnectTimer: ReturnType<typeof setTimeout> | null };
    const pending = setTimeout(() => {}, 60_000);
    internals.reconnectTimer = pending;

    await bot.disconnect();

    expect(internals.reconnectTimer).toBeNull();
    clearTimeout(pending);
  });

  /**
   * Plan test 3. `createSocket` used to clear `stopping` on entry and never re-check it, so an
   * attempt already past its first await could reinstall a socket after a completed disconnect and
   * silently undo it — leaving a tenant the admin believed was unpaired still connected.
   */
  it("survives a disconnect landing mid-flight and reinstalls nothing", async () => {
    const authState = createAuthState();
    /** Stands in for the lease wait: createSocket is parked past its first await. */
    const lease = deferred();
    const enteredLeaseWait = deferred();

    const bot = new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      authStateFactory: async () => authState as never,
      beforeSocketOpen: async () => {
        enteredLeaseWait.resolve();
        await lease.promise;
      },
    });

    const creating = (bot as unknown as { createSocket: () => Promise<void> }).createSocket();
    await enteredLeaseWait.promise;

    await bot.disconnect();
    lease.resolve();
    await creating;

    expect((bot as unknown as { sock: unknown }).sock).toBeNull();
    expect(bot.isConnected).toBe(false);
    expect(authState.clearCreds).toHaveBeenCalled();
  });

  it("ends and releases the live socket", async () => {
    const authState = createAuthState();
    const bot = createBot(async () => authState);
    const end = vi.fn();
    const internals = bot as unknown as { sock: unknown };
    internals.sock = { end };

    await bot.disconnect();

    expect(end).toHaveBeenCalledOnce();
    expect(internals.sock).toBeNull();
  });
});
