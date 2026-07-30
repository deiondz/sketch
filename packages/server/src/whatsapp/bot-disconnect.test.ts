import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { WhatsAppBot } from "./bot";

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
