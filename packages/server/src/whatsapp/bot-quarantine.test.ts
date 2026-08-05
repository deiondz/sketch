import { DisconnectReason } from "@whiskeysockets/baileys";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhatsAppReconnectQuarantine } from "../db/repositories/whatsapp-session-lease";
import type { DB } from "../db/schema";
import { createTestDb, createTestLogger } from "../test-utils";
import { QUARANTINE_PAUSE_MS, WhatsAppBot, type WhatsAppReconnectGuard } from "./bot";
import { TRANSIENT_FAILURE_THRESHOLD } from "./disconnect-classifier";

const PAUSE_MS = 60_000;

function createConnectionSocket() {
  const handlers = new Map<string, (payload: unknown) => Promise<void>>();
  return {
    socket: {
      ev: {
        on: (event: string, handler: (payload: unknown) => Promise<void>) => {
          handlers.set(event, handler);
        },
      },
      end: vi.fn(),
      user: { id: "919876543210:12@s.whatsapp.net" },
    },
    emit: async (payload: unknown) => handlers.get("connection.update")?.(payload),
  };
}

/** In-memory stand-in for the lease-backed guard, so quarantine can be driven without wall-clock waits. */
function createGuard(): WhatsAppReconnectGuard & { state: WhatsAppReconnectQuarantine } {
  const state: WhatsAppReconnectQuarantine = {
    pausedUntil: null,
    lastError: null,
    consecutiveFailures: 0,
    lastProbeAt: null,
  };
  return {
    state,
    read: async () => ({ ...state }),
    /** Mirrors the repository: a pause leaves `last_probe_at` alone, so the probe clock survives it. */
    pause: async (params) => {
      state.pausedUntil = params.pausedUntil;
      state.lastError = params.lastError;
      state.consecutiveFailures = params.consecutiveFailures;
    },
    recordFailure: async (params) => {
      state.consecutiveFailures = params.consecutiveFailures;
      state.lastError = params.lastError;
    },
    clear: async () => {
      state.pausedUntil = null;
      state.lastError = null;
      state.consecutiveFailures = 0;
      state.lastProbeAt = null;
    },
    recordProbe: async (at) => {
      state.lastProbeAt = at;
    },
  };
}

describe("WhatsAppBot reconnect quarantine", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    db = await createTestDb();
    await db
      .insertInto("whatsapp_creds")
      .values({ id: "default", creds: JSON.stringify({ me: { id: "919876543210:12@s.whatsapp.net" } }) })
      .execute();
  });

  afterEach(async () => {
    /** Quarantine schedules a resume probe; leaving it armed would fire against a destroyed DB. */
    for (const bot of bots) await bot.stop();
    bots.length = 0;
    await db.destroy();
  });

  const bots: WhatsAppBot[] = [];

  function createBot(
    guard: WhatsAppReconnectGuard,
    overrides: {
      onConnectionOpen?: (generation: number) => Promise<void>;
      onConnectionClose?: (statusCode: number | undefined, generation: number) => Promise<void>;
      authStateFactory?: () => Promise<never>;
    } = {},
  ) {
    const bot = new WhatsAppBot({
      db,
      logger: createTestLogger(),
      watchdogEnabled: false,
      reconnectGuard: guard,
      quarantinePauseMs: PAUSE_MS,
      /** The probes force a version refresh, which is a real HTTP call — stubbed so nothing here is timing-dependent. */
      fetchWaVersion: async () => undefined,
      authStateFactory: async () =>
        ({
          state: { creds: {}, keys: {} },
          saveCreds: vi.fn().mockResolvedValue(undefined),
          clearCreds: vi.fn().mockResolvedValue(undefined),
        }) as never,
      ...overrides,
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

  async function driveCloses(bot: WhatsAppBot, statusCode: number | undefined, times: number) {
    for (let generation = 1; generation <= times; generation += 1) {
      const connection = createConnectionSocket();
      attach(bot, connection, generation);
      await connection.emit({
        connection: "close",
        lastDisconnect: { error: { output: { statusCode }, message: "refused" } },
      });
    }
  }

  /**
   * The plan's central guarantee: sustained failure must pause, never delete. Deleting credentials
   * on a transient fleet-wide refusal would force every tenant to re-scan a QR by hand.
   */
  it("quarantines after sustained refusals without deleting credentials", async () => {
    const guard = createGuard();
    const bot = createBot(guard);

    await driveCloses(bot, 405, 3);

    expect(guard.state.pausedUntil).not.toBeNull();
    expect(guard.state.lastError).toBe("status-405");
    const creds = await db.selectFrom("whatsapp_creds").selectAll().execute();
    expect(creds).toHaveLength(1);
    expect(await bot.isPaired()).toBe(true);
  });

  /**
   * The suspect threshold is the one every other test here drives, so the ordinary path had no
   * coverage below the pure classifier function: nothing proved the bot itself counts transient
   * closes to eight and only then stops. A silent drift in that number is the difference between
   * a bounded outage and the retry storm this branch exists to end.
   */
  it("rides out transient closes to the ordinary threshold before quarantining", async () => {
    const guard = createGuard();
    const bot = createBot(guard);

    await driveCloses(bot, undefined, TRANSIENT_FAILURE_THRESHOLD - 1);

    expect(guard.state.consecutiveFailures).toBe(TRANSIENT_FAILURE_THRESHOLD - 1);
    expect(guard.state.pausedUntil).toBeNull();

    await driveCloses(bot, undefined, 1);

    expect(guard.state.consecutiveFailures).toBe(TRANSIENT_FAILURE_THRESHOLD);
    expect(guard.state.pausedUntil).not.toBeNull();
    expect(await bot.isPaired()).toBe(true);
  });

  it("does not quarantine on a single connectionReplaced", async () => {
    const guard = createGuard();
    const bot = createBot(guard);

    await driveCloses(bot, DisconnectReason.connectionReplaced, 1);

    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(1);
  });

  it("does not count a watchdog close against a quiet but healthy tenant", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    const connection = createConnectionSocket();
    attach(bot, connection, 1);
    (bot as unknown as { intentionalCloseGeneration: number | null }).intentionalCloseGeneration = 1;

    await connection.emit({ connection: "close", lastDisconnect: undefined });

    expect(guard.state.consecutiveFailures).toBe(0);
    expect(guard.state.pausedUntil).toBeNull();
  });

  it("blocks a scheduled reconnect while the pause is live", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();

    const blocked = await (
      bot as unknown as { blockedByQuarantine: (reason: string) => Promise<boolean> }
    ).blockedByQuarantine("test");

    expect(blocked).toBe(true);
  });

  it("stops blocking once the pause has expired", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() - 1_000).toISOString();

    const blocked = await (
      bot as unknown as { blockedByQuarantine: (reason: string) => Promise<boolean> }
    ).blockedByQuarantine("test");

    expect(blocked).toBe(false);
  });

  /** A restart must remain a cure — it is what actually rescued canvas-ai. */
  it("runs exactly one boot probe per pause, not one per restart", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    const gate = (
      bot as unknown as {
        blockedByQuarantine: (reason: string, options?: { allowBootProbe?: boolean }) => Promise<boolean>;
      }
    ).blockedByQuarantine.bind(bot);

    const first = await gate("start", { allowBootProbe: true });
    const second = await gate("start", { allowBootProbe: true });

    expect(first).toBe(false);
    expect(second).toBe(true);
    expect(guard.state.lastProbeAt).not.toBeNull();
  });

  /**
   * The failure this guard exists for. A boot probe that fails re-enters quarantine, so if the
   * pause cleared `last_probe_at` the probe re-armed itself and a restart loop got one probe — and
   * one forced version fetch — per restart, which is precisely what Decision 9 forbids.
   */
  it("does not re-arm the boot probe when a failed probe re-enters quarantine", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    const gate = (
      bot as unknown as {
        blockedByQuarantine: (reason: string, options?: { allowBootProbe?: boolean }) => Promise<boolean>;
      }
    ).blockedByQuarantine.bind(bot);

    expect(await gate("start", { allowBootProbe: true })).toBe(false);
    const firstProbeAt = guard.state.lastProbeAt;
    expect(firstProbeAt).not.toBeNull();

    /** The probe fails and quarantine is entered again with a fresh deadline. */
    await guard.pause({
      pausedUntil: new Date(Date.now() + PAUSE_MS).toISOString(),
      lastError: "status-408",
      consecutiveFailures: 9,
    });

    expect(await gate("start", { allowBootProbe: true })).toBe(true);
    expect(guard.state.lastProbeAt).toBe(firstProbeAt);
  });

  /** Rate-limited, not disabled — a restart still has to be a cure once the window has passed. */
  it("allows another boot probe once a full pause window has elapsed", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    guard.state.lastProbeAt = new Date(Date.now() - PAUSE_MS - 1_000).toISOString();
    const gate = (
      bot as unknown as {
        blockedByQuarantine: (reason: string, options?: { allowBootProbe?: boolean }) => Promise<boolean>;
      }
    ).blockedByQuarantine.bind(bot);

    expect(await gate("start", { allowBootProbe: true })).toBe(false);
    expect(Date.parse(guard.state.lastProbeAt as string)).toBeGreaterThan(Date.now() - PAUSE_MS);
  });

  it("clears the pause when the socket opens again", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    await driveCloses(bot, 405, 3);
    expect(guard.state.pausedUntil).not.toBeNull();

    const connection = createConnectionSocket();
    attach(bot, connection, 10);
    await connection.emit({ connection: "open" });

    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(0);
  });

  /**
   * Without this a freshly re-paired, healthy tenant goes dark again at the next watchdog close,
   * for however long the stale pause had left to run.
   */
  it("clears the pause on disconnect so a re-paired tenant stays back", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    await driveCloses(bot, 405, 3);
    expect(guard.state.pausedUntil).not.toBeNull();

    await bot.disconnect();

    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(0);
  });

  it("clears the pause on a real logout", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    await driveCloses(bot, 405, 3);

    const connection = createConnectionSocket();
    attach(bot, connection, 20);
    await connection.emit({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } },
    });

    expect(guard.state.pausedUntil).toBeNull();
  });

  /**
   * The failure counter must survive a process restart. A gateway child that crashes on every
   * connection attempt respawns with fresh memory, and if the count restarted at zero it would
   * never reach the threshold and never quarantine — retrying forever, which is the bypass
   * Decision 8 warns about and the exact behaviour this whole change exists to stop.
   */
  it("resumes counting failures across a restart instead of starting over", async () => {
    const guard = createGuard();
    const crashed = createBot(guard);
    await driveCloses(crashed, 405, 2);
    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(2);

    /** A fresh instance stands in for the respawned child: same lease row, empty memory. */
    const respawned = createBot(guard);
    await driveCloses(respawned, 405, 1);

    expect(guard.state.pausedUntil).not.toBeNull();
  });

  /**
   * Quarantine → disconnect → re-pair → open → watchdog close. Without the pause being cleared,
   * a freshly paired healthy tenant goes dark again at the first quiet period, for as long as the
   * stale pause had left to run.
   */
  it("comes back and stays back after a quarantined tenant re-pairs", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    await driveCloses(bot, 405, 3);
    expect(guard.state.pausedUntil).not.toBeNull();

    await bot.disconnect();

    const repaired = createConnectionSocket();
    attach(bot, repaired, 50);
    await repaired.emit({ connection: "open" });
    expect(guard.state.pausedUntil).toBeNull();

    (bot as unknown as { intentionalCloseGeneration: number | null }).intentionalCloseGeneration = 50;
    await repaired.emit({ connection: "close", lastDisconnect: undefined });

    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(0);
    await expect(
      (bot as unknown as { blockedByQuarantine: (reason: string) => Promise<boolean> }).blockedByQuarantine("test"),
    ).resolves.toBe(false);
  });

  /**
   * Baileys does not await this listener, so a rejection escaping it is an unhandled rejection, and
   * the main app installs no `unhandledRejection` handler — the process dies. A transient
   * SQLITE_BUSY while writing quarantine bookkeeping took the whole server down exactly this way.
   */
  it("survives a quarantine write failing while the connection opens", async () => {
    const guard = createGuard();
    guard.clear = async () => {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    };
    const bot = createBot(guard);
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await expect(connection.emit({ connection: "open" })).resolves.toBeUndefined();
    expect(bot.isConnected).toBe(true);
  });

  /** The close branch owns reconnect scheduling, so a throw inside it must not leave the tenant dark. */
  it("still schedules a reconnect when the failure write fails on a close", async () => {
    const guard = createGuard();
    guard.recordFailure = async () => {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    };
    const bot = createBot(guard);
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await expect(
      connection.emit({
        connection: "close",
        lastDisconnect: { error: { output: { statusCode: 405 } } },
      }),
    ).resolves.toBeUndefined();

    expect((bot as unknown as { reconnectTimer: unknown }).reconnectTimer).not.toBeNull();
  });

  it("refuses to start pairing while quarantined and says so in plain language", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    const onError = vi.fn().mockResolvedValue(undefined);

    await bot.startPairing({
      onQr: vi.fn().mockResolvedValue(undefined),
      onConnected: vi.fn().mockResolvedValue(undefined),
      onError,
    });

    expect(onError).toHaveBeenCalledWith(expect.stringContaining("temporarily unavailable"));
  });

  /**
   * Observed live: a reconnect storm leaves SQLite busy past the clear's retry budget, so the
   * bookkeeping write throws on the open path. Reporting liveness must not be collateral damage —
   * skipping it leaves the tenant connected while the alert and the UI still say they are down.
   */
  it("still reports liveness when clearing the persisted pause fails", async () => {
    const guard = createGuard();
    guard.clear = async () => {
      throw new Error("database is locked");
    };
    const onConnectionOpen = vi.fn().mockResolvedValue(undefined);
    const bot = createBot(guard, { onConnectionOpen });
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await expect(connection.emit({ connection: "open" })).resolves.toBeUndefined();

    expect(onConnectionOpen).toHaveBeenCalledWith(1);
  });

  /** The mirror of the case above: the two writes race the same busy file, so either can be first to fail. */
  it("still clears the persisted pause when reporting liveness fails", async () => {
    const guard = createGuard();
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    guard.state.consecutiveFailures = 4;
    const bot = createBot(guard, {
      onConnectionOpen: async () => {
        throw new Error("database is locked");
      },
    });
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await expect(connection.emit({ connection: "open" })).resolves.toBeUndefined();

    expect(guard.state.pausedUntil).toBeNull();
    expect(guard.state.consecutiveFailures).toBe(0);
  });

  /**
   * The pause length is the whole point of the design — it is what turns a runaway loop into one
   * attempt an hour. Nothing asserted it, so an edit could have quietly restored the old cadence.
   */
  it("pauses for exactly one hour", () => {
    expect(QUARANTINE_PAUSE_MS).toBe(60 * 60_000);
  });

  /**
   * A socket that will not construct never reaches a close, so it never touched the failure
   * counter. It just re-armed a fixed probe — roughly twelve attempts an hour, forever, which is
   * the runaway loop this whole change exists to stop.
   */
  it("quarantines when the socket cannot even be constructed", async () => {
    const guard = createGuard();
    const bot = createBot(guard, {
      authStateFactory: async () => {
        throw new Error("database is locked");
      },
    });
    const internals = bot as unknown as {
      safeCreateSocket: () => Promise<void>;
      reconnectTimer: ReturnType<typeof setTimeout> | null;
    };

    for (let attempt = 0; attempt < TRANSIENT_FAILURE_THRESHOLD; attempt += 1) {
      internals.reconnectTimer = null;
      await internals.safeCreateSocket();
    }

    expect(guard.state.consecutiveFailures).toBe(TRANSIENT_FAILURE_THRESHOLD);
    expect(guard.state.pausedUntil).not.toBeNull();
    expect(guard.state.lastError).toBe("socket-creation-failed");
  });

  /**
   * The commonest reason a socket will not build is that another process still holds the lease —
   * a rolling deploy. At the shorter threshold the incoming instance quarantined itself for an
   * hour while the outgoing one drained, turning a routine deploy into an outage.
   */
  it("does not quarantine an incoming instance while a deploy drains", async () => {
    const guard = createGuard();
    const bot = createBot(guard, {
      authStateFactory: async () => {
        throw new Error("timed out waiting for the WhatsApp session lease");
      },
    });
    const internals = bot as unknown as {
      safeCreateSocket: () => Promise<void>;
      reconnectTimer: ReturnType<typeof setTimeout> | null;
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      internals.reconnectTimer = null;
      await internals.safeCreateSocket();
    }

    expect(guard.state.pausedUntil).toBeNull();
  });

  /** Each retry must sit further out than the last; a flat delay is a storm with extra steps. */
  it("grows the delay between failed socket builds", async () => {
    const guard = createGuard();
    const delays: number[] = [];
    const bot = createBot(guard, {
      authStateFactory: async () => {
        throw new Error("nope");
      },
    });
    const internals = bot as unknown as {
      safeCreateSocket: () => Promise<void>;
      reconnectTimer: ReturnType<typeof setTimeout> | null;
      scheduleResumeProbe: (delayMs: number) => void;
    };
    const realSchedule = internals.scheduleResumeProbe.bind(bot);
    internals.scheduleResumeProbe = (delayMs: number) => {
      delays.push(delayMs);
      realSchedule(delayMs);
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      internals.reconnectTimer = null;
      await internals.safeCreateSocket();
    }

    expect(delays).toHaveLength(3);
    expect(delays[1]).toBeGreaterThan(delays[0]);
    expect(delays[2]).toBeGreaterThan(delays[1]);
  });

  /**
   * The resume probe is the only thing that ends a quarantine — the watchdog is deliberately
   * stopped while paused. A probe that threw used to drop its own timer and strand the tenant
   * until someone restarted the process.
   */
  it("re-arms itself when a resume probe fails", async () => {
    const guard = createGuard();
    guard.recordProbe = async () => {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    };
    await db
      .insertInto("whatsapp_creds")
      .values({ id: "probe", creds: JSON.stringify({ me: { id: "919876543210:12@s.whatsapp.net" } }) })
      .execute()
      .catch(() => undefined);
    const bot = createBot(guard);
    const internals = bot as unknown as {
      runResumeProbe: () => Promise<void>;
      reconnectTimer: ReturnType<typeof setTimeout> | null;
    };

    await internals.runResumeProbe();

    expect(internals.reconnectTimer).not.toBeNull();
  });

  /**
   * The worst outcome in the whole design: a socket the bot no longer owns reporting a logout and
   * deleting the credentials of the live session, forcing every user to re-scan a QR by hand. The
   * generation can change while `onConnectionClose` is awaited, so entry-time ownership is not
   * enough. A missed logout is self-correcting — a session that is really unlinked refuses the
   * live socket too.
   */
  it("does not delete credentials when a superseded socket reports a logout", async () => {
    const guard = createGuard();
    const clearCreds = vi.fn().mockResolvedValue(undefined);
    const bot = createBot(guard, {
      onConnectionClose: async () => {
        /** A newer socket lands while the close callback is in flight. */
        (bot as unknown as { activeSocketGeneration: number }).activeSocketGeneration = 99;
      },
    });
    const connection = createConnectionSocket();
    const internals = bot as unknown as {
      sock: unknown;
      activeSocketGeneration: number;
      setSocketState: (state: string, generation: number) => void;
      registerConnectionHandler: (socket: unknown, authState: unknown, generation: number) => void;
    };
    internals.sock = connection.socket;
    internals.activeSocketGeneration = 1;
    internals.setSocketState("connecting", 1);
    internals.registerConnectionHandler(connection.socket, { clearCreds }, 1);

    await connection.emit({
      connection: "close",
      lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } },
    });

    expect(clearCreds).not.toHaveBeenCalled();
    const creds = await db.selectFrom("whatsapp_creds").selectAll().execute();
    expect(creds).toHaveLength(1);
  });

  /**
   * A protocol restart is how pairing completes, so it is deliberately not a failure. Repeating
   * forever is a fault, and the fixed one-second delay made that an attempt every second — a
   * heavier storm than the incident this change exists to stop.
   */
  it("stops retrying a looping protocol restart every second", async () => {
    const guard = createGuard();
    const bot = createBot(guard);
    const internals = bot as unknown as {
      handleDisconnectClass: (
        disconnectClass: string,
        statusCode: number | undefined,
        generation: number,
      ) => Promise<number | null>;
    };

    const delays: (number | null)[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      delays.push(await internals.handleDisconnectClass("fast", DisconnectReason.restartRequired, 1));
    }

    expect(delays.slice(0, 5).every((delay) => delay === 1_000)).toBe(true);
    expect(delays[5]).toBeGreaterThan(1_000);
  });

  /**
   * A pause we could not clear is void — the socket opened, which is the proof it is over.
   * Obeying the row anyway blocked reconnects for the rest of the hour on a healthy tenant.
   */
  it("ignores a pause whose clear failed rather than blocking a healthy tenant", async () => {
    const guard = createGuard();
    guard.state.pausedUntil = new Date(Date.now() + PAUSE_MS).toISOString();
    guard.clear = async () => {
      throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    };
    const bot = createBot(guard);
    const connection = createConnectionSocket();
    attach(bot, connection, 1);

    await connection.emit({ connection: "open" });
    expect(bot.isConnected).toBe(true);

    await expect(
      (bot as unknown as { blockedByQuarantine: (reason: string) => Promise<boolean> }).blockedByQuarantine(
        "scheduled-reconnect",
      ),
    ).resolves.toBe(false);
  });
});
