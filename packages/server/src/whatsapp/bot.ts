import type { Boom } from "@hapi/boom";
/**
 * WhatsApp adapter using Baileys — connection management, message handling,
 * reconnection with exponential backoff, composing indicators, echo detection.
 *
 * Supports DMs (@s.whatsapp.net, @lid) and groups (@g.us).
 * Groups: mention-only activation (explicit @mention or reply-to-bot).
 * LID JIDs resolved to phone numbers via Baileys' signalRepository.lidMapping.
 * Auth state persisted in DB via createDbAuthState.
 * Group metadata cached in-memory (5-min TTL) and wired into cachedGroupMetadata
 * socket config to avoid re-fetching participant lists on every sendMessage.
 */
import {
  type ConnectionState,
  DisconnectReason,
  type GroupMetadata,
  type MiscMessageGenerationOptions,
  type WAMessage,
  type WASocket,
  type WAVersion,
  areJidsSameUser,
  fetchLatestBaileysVersion,
  getContentType,
  jidNormalizedUser,
  makeWASocket,
  type proto,
} from "@whiskeysockets/baileys";
import type { Kysely } from "kysely";
import type {
  WhatsAppGroupParticipantInput,
  WhatsAppGroupParticipantRefreshLogger,
} from "../db/repositories/whatsapp-groups";
import type { WhatsAppReconnectQuarantine } from "../db/repositories/whatsapp-session-lease";
import type { DB } from "../db/schema";
import type { Logger } from "../logger";
import { type WhatsAppStoredPairing, createDbAuthState, readStoredPairing } from "./auth-store";
import { WHATSAPP_TEXT_LIMIT, chunkText } from "./chunking";
import {
  type WhatsAppDisconnectClass,
  classifyWhatsAppDisconnect,
  countsAsFailure,
  shouldQuarantine,
} from "./disconnect-classifier";
import { collectWhatsAppGroupParticipants, toParticipantInputs } from "./group-participants";
import { whatsAppPairingFailure } from "./pairing-messages";
import type { WhatsAppGroupMetadata as ProviderWhatsAppGroupMetadata } from "./provider";

const ECHO_TTL_MS = 60_000;
const INBOUND_DEDUPE_TTL_MS = 60_000;
const COMPOSING_INTERVAL_MS = 5_000;
const COMPOSING_TTL_MS = 3 * 60_000;
const WATCHDOG_INTERVAL_MS = 60_000;
const WATCHDOG_STALE_MS = 30 * 60_000;
const RECONNECT_BASE_MS = 2000;
/**
 * Raised from 30s. The old ceiling settled at ~2 attempts/minute forever against a service that
 * rate-limits: 8.5 hours of outage produced ~770 attempts. At 5 minutes the same outage produces
 * ~100, and quarantine cuts it further.
 */
const RECONNECT_MAX_MS = 300_000;
/** How long a failed pause-clear may be trusted over the row. Long enough to reconnect, no longer. */
const PAUSE_OVERRIDE_TTL_MS = 5 * 60_000;
/** Slow self-resume probe. Nothing here ever requires a human to clear it. */
export const QUARANTINE_PAUSE_MS = 60 * 60_000;
const RECONNECT_FACTOR = 1.8;
const RECONNECT_JITTER = 0.25;
/** Matches the gateway's fast path so a protocol restart costs the same in either mode. */
const FAST_RECONNECT_MS = 1_000;
/** Consecutive protocol restarts tolerated at the fast delay before it is treated as a fault. */
const MAX_FAST_RECONNECTS = 5;
const GROUP_META_TTL_MS = 5 * 60_000;
const GROUP_SYNC_THROTTLE_MS = 5 * 60_000;

/** Cached WA version — fetched once from GitHub, reused for all subsequent connections. */
let cachedVersion: WAVersion | null = null;

/**
 * Refreshes only when the fetch succeeds.
 *
 * `fetchLatestBaileysVersion` resolves to a baked-in default rather than throwing when it cannot
 * reach the network, so assigning its result unconditionally on a forced refresh can replace a
 * good cached version with an older constant — the opposite of the intended repair. A stale
 * version is one of the two live theories for WhatsApp refusing us, so the refresh matters, but
 * only when it is genuinely fresher.
 */
async function getWaVersion(options: { forceRefresh?: boolean } = {}): Promise<WAVersion | undefined> {
  if (cachedVersion && !options.forceRefresh) return cachedVersion;
  try {
    const { version, isLatest } = await fetchLatestBaileysVersion();
    if (!cachedVersion || isLatest) cachedVersion = version as WAVersion;
  } catch {
    // Keep whatever is cached; a failed refresh must never downgrade a working version.
  }
  return cachedVersion ?? undefined;
}

export function resetWaVersionCacheForTests(): void {
  cachedVersion = null;
}

interface WhatsAppBaseMessage {
  text: string;
  jid: string;
  messageId: string;
  pushName: string;
  rawMessage: proto.IWebMessageInfo;
  mediaType?: string;
  quotedMessage?: WhatsAppQuotedMessage;
}

export interface WhatsAppQuotedMessage {
  providerMessageId: string;
  participantJid: string | null;
  text: string;
}

export interface WhatsAppDmMessage extends WhatsAppBaseMessage {
  type: "dm";
  phoneNumber: string;
}

export interface WhatsAppGroupMessage extends WhatsAppBaseMessage {
  type: "group";
  isMentioned: boolean;
  senderJid: string;
  senderPhone: string | null;
}

export type WhatsAppMessage = WhatsAppDmMessage | WhatsAppGroupMessage;

export interface WhatsAppCaptureMetadata {
  socketGeneration: number;
  upsertType?: "notify" | "append";
}

export type WhatsAppMessageHandler = (message: WhatsAppMessage, metadata: WhatsAppCaptureMetadata) => Promise<void>;

export interface WhatsAppHistoryBatchResult {
  persisted: number;
  skippedOld: number;
  skippedDup: number;
}

export interface WhatsAppHistoryBatchMetadata {
  socketGeneration: number;
  isLatest?: boolean;
  progress?: number | null;
  syncType?: proto.HistorySync.HistorySyncType | null;
  peerDataRequestSessionId?: string | null;
}

export type WhatsAppHistoryMessagesHandler = (
  messages: WhatsAppGroupMessage[],
  metadata: WhatsAppHistoryBatchMetadata,
) => Promise<WhatsAppHistoryBatchResult>;

/**
 * Live socket lifecycle, tracked locally rather than inferred from Baileys.
 *
 * `sock.user` is a getter over persisted credentials, so it reports a paired account as present
 * throughout a total outage — the sensor that kept the 2026-07-29 canvas-ai incident silent for
 * eight hours. Several lifecycle points (`stop`, `disconnect`, `cancelPairing`) also change
 * reality without producing a useful Baileys event, so state is assigned synchronously at each
 * one. Mirrors `setSocketState` in gateway/main.ts, whose liveness has always been honest.
 */
export type WhatsAppSocketLifecycleState = "connecting" | "open" | "closed";

/**
 * Persistence port for reconnect quarantine. Injected rather than reached for directly so the bot
 * stays testable and so the gateway child and the in-process bot share one implementation.
 */
export interface WhatsAppReconnectGuard {
  read(): Promise<WhatsAppReconnectQuarantine>;
  pause(params: { pausedUntil: string; lastError: string | null; consecutiveFailures: number }): Promise<void>;
  recordFailure(params: { consecutiveFailures: number; lastError: string | null }): Promise<void>;
  clear(): Promise<void>;
  recordProbe(at: string): Promise<void>;
}

export interface PairingCallbacks {
  onQr: (qr: string) => Promise<void>;
  onConnected: (phoneNumber: string) => Promise<void>;
  onError: (message: string) => Promise<void>;
}

export interface WhatsAppBotConfig {
  db: Kysely<DB>;
  logger: Logger;
  groupMetadataStore?: {
    upsert: (group: { jid: string; name: string; description: string | null; updated_at: string }) => Promise<unknown>;
    refreshParticipants?: (
      groupJid: string,
      participants: WhatsAppGroupParticipantInput[],
      lastSeenAt?: string,
      logger?: WhatsAppGroupParticipantRefreshLogger,
    ) => Promise<unknown>;
  };
  authStateFactory?: () => ReturnType<typeof createDbAuthState>;
  getMessage?: (key: proto.IMessageKey) => Promise<proto.IMessage | undefined>;
  reconnectDelayMs?: (statusCode: number | undefined, attempt: number) => number;
  onConnectionOpen?: (socketGeneration: number) => Promise<void> | void;
  onConnectionClose?: (statusCode: number | undefined, socketGeneration: number) => Promise<void> | void;
  onLoggedOut?: (socketGeneration: number) => Promise<void> | void;
  watchdogEnabled?: boolean;
  beforeSocketOpen?: () => Promise<void>;
  reconnectGuard?: WhatsAppReconnectGuard;
  /** Overridable so tests can drive quarantine timing without wall-clock waits. */
  quarantinePauseMs?: number;
  /**
   * Overridable so tests never reach the network.
   *
   * The forced refresh on the boot and resume probes calls `fetchLatestBaileysVersion`, which is a
   * real HTTP request to GitHub. Left un-stubbed it made the probe tests fail intermittently under
   * full-suite load — a timing flake with nothing to do with what they assert.
   */
  fetchWaVersion?: (options?: { forceRefresh?: boolean }) => Promise<WAVersion | undefined>;
}

export class WhatsAppBot {
  private db: Kysely<DB>;
  private logger: Logger;
  private groupMetadataStore?: WhatsAppBotConfig["groupMetadataStore"];
  private authStateFactory: () => ReturnType<typeof createDbAuthState>;
  private getMessage?: WhatsAppBotConfig["getMessage"];
  private reconnectDelayMs?: WhatsAppBotConfig["reconnectDelayMs"];
  private onConnectionOpen?: WhatsAppBotConfig["onConnectionOpen"];
  private onConnectionClose?: WhatsAppBotConfig["onConnectionClose"];
  private onLoggedOut?: WhatsAppBotConfig["onLoggedOut"];
  private watchdogEnabled: boolean;
  private beforeSocketOpen?: () => Promise<void>;
  private reconnectGuard?: WhatsAppReconnectGuard;
  private quarantinePauseMs: number;
  private fetchWaVersion: (options?: { forceRefresh?: boolean }) => Promise<WAVersion | undefined>;
  /** Socket generation whose next close we caused ourselves, so it is not counted as a failure. */
  private intentionalCloseGeneration: number | null = null;
  /** Bumped by every teardown so an in-flight createSocket can tell it has been superseded. */
  private socketEpoch = 0;
  private consecutiveFailures = 0;
  /** False until the persisted failure count has been loaded, so a restart cannot reset progress. */
  private failureCountLoaded = false;
  /** Consecutive protocol-restart closes with no successful open in between. */
  private fastReconnects = 0;
  /** When clearing the persisted pause last failed, so this process stops obeying a row it knows is void. */
  private pauseClearFailedAt: number | null = null;
  private sock: WASocket | null = null;
  private handler: WhatsAppMessageHandler | null = null;
  private historyHandler: WhatsAppHistoryMessagesHandler | null = null;
  private recentlySent = new Set<string>();
  private recentlyReceived = new Set<string>();
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSocketGeneration = 0;
  private socketState: WhatsAppSocketLifecycleState = "closed";
  private socketStateGeneration = 0;
  private lastCloseStatusCode: number | undefined;
  private lastCloseAt: string | null = null;
  private stopping = false;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private lastGroupSyncAt = 0;
  private lastGroupSyncSocketGeneration = 0;
  private authState: Awaited<ReturnType<typeof createDbAuthState>> | null = null;
  private composingTimers = new Map<
    string,
    { interval: ReturnType<typeof setInterval>; ttl: ReturnType<typeof setTimeout> }
  >();
  private groupMetaCache = new Map<string, { meta: GroupMetadata; expires: number }>();

  constructor(config: WhatsAppBotConfig) {
    this.db = config.db;
    this.logger = config.logger;
    this.groupMetadataStore = config.groupMetadataStore;
    this.authStateFactory = config.authStateFactory ?? (() => createDbAuthState(this.db, this.logger));
    this.getMessage = config.getMessage;
    this.reconnectDelayMs = config.reconnectDelayMs;
    this.onConnectionOpen = config.onConnectionOpen;
    this.onConnectionClose = config.onConnectionClose;
    this.onLoggedOut = config.onLoggedOut;
    this.watchdogEnabled = config.watchdogEnabled ?? true;
    this.beforeSocketOpen = config.beforeSocketOpen;
    this.reconnectGuard = config.reconnectGuard;
    this.quarantinePauseMs = config.quarantinePauseMs ?? QUARANTINE_PAUSE_MS;
    this.fetchWaVersion = config.fetchWaVersion ?? getWaVersion;
  }

  onMessage(handler: WhatsAppMessageHandler): void {
    this.handler = handler;
  }

  onHistoryMessages(handler: WhatsAppHistoryMessagesHandler): void {
    this.historyHandler = handler;
  }

  /**
   * Launches a socket when a session is on file, otherwise waits for /whatsapp/pair.
   *
   * Returns whether the tenant is *paired*, not whether the socket opened — it returns as soon as
   * the socket is launched, and opening happens asynchronously. Callers wanting liveness must read
   * `isConnected`; treating this return value as "connected" is what produced a startup log
   * claiming success while nothing had connected.
   */
  async start(): Promise<boolean> {
    if (!(await this.isPaired())) {
      this.logger.info("No WhatsApp creds in DB — waiting for pairing");
      return false;
    }

    if (await this.blockedByQuarantine("start", { allowBootProbe: true })) return true;

    /**
     * `createSocket` abandons itself while `stopping` is set, and only clears the flag once past
     * those checks — so without this a bot that had been stopped would report a successful start
     * and silently never open a socket. `startPairing` already does the same.
     */
    this.stopping = false;

    /**
     * A socket that cannot be built must not take boot down with it. Lease contention or a failing
     * auth-state factory is a WhatsApp-shaped problem, and the tenant's Slack, HTTP and scheduler
     * surfaces have no reason to die with it — `safeCreateSocket` logs and arms a retry instead.
     */
    await this.safeCreateSocket();
    return true;
  }

  /**
   * Whether a session is on file, independent of whether the socket is up. Unlike `isConnected`
   * this stays true through an outage, which is what pairing gates and the disconnect route need.
   */
  async isPaired(): Promise<boolean> {
    return (await readStoredPairing(this.db, this.logger)).paired;
  }

  /**
   * Pairing identity that outlives the socket. `phoneNumber` reads `sock.user` and goes null the
   * moment the connection drops, so a paired-but-not-live tenant needs the persisted answer.
   */
  async storedPairing(): Promise<WhatsAppStoredPairing> {
    return readStoredPairing(this.db, this.logger);
  }

  /**
   * Start a fresh pairing session with SSE-friendly callbacks.
   * Emits multiple QR codes (each ~20-30s lifetime), a connected event on success,
   * or an error event on failure. Returns a promise that resolves when pairing
   * completes (connected or failed) — keeps the SSE stream alive until then.
   */
  async startPairing(callbacks: PairingCallbacks): Promise<void> {
    /**
     * A quarantined tenant must not be able to bypass the pause by repeatedly attempting to pair —
     * scanning while WhatsApp is refusing us is what may extend a block. Pairing still *clears* a
     * pause when it succeeds; only the attempt is gated.
     */
    if (await this.blockedByQuarantine("pairing")) {
      await callbacks.onError("WhatsApp is temporarily unavailable. Sketch will retry automatically.");
      return;
    }
    await this.beforeSocketOpen?.();
    this.clearReconnectTimer();
    this.stopping = false;
    this.socketEpoch += 1;
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
    this.stopWatchdog();

    const authState = await this.authStateFactory();
    this.authState = authState;
    const version = await this.fetchWaVersion();

    const socket = makeWASocket({
      version: version as WAVersion,
      auth: {
        creds: authState.state.creds,
        keys: authState.state.keys,
      },
      logger: this.logger as unknown as Parameters<typeof makeWASocket>[0]["logger"],
      printQRInTerminal: false,
      syncFullHistory: true,
      fireInitQueries: false,
      markOnlineOnConnect: false,
      ...(this.getMessage ? { getMessage: this.getMessage } : {}),
    });
    this.sock = socket;
    this.activeSocketGeneration += 1;
    const socketGeneration = this.activeSocketGeneration;
    this.setSocketState("connecting", socketGeneration);

    /**
     * The last listener in this family that could still take the process down. Baileys does not
     * await it either, and `saveCreds` writes to the same SQLite file a reconnect storm leaves
     * busy — and it fires precisely at open and at pairing, which is when that storm peaks.
     */
    socket.ev.on("creds.update", async () => {
      try {
        await authState.saveCreds();
      } catch (err) {
        this.logger.error({ err, socketGeneration }, "Could not persist WhatsApp credentials");
      }
    });
    this.registerGroupEventHandlers(socket, socketGeneration);

    return new Promise<void>((resolve) => {
      /**
       * Callers await this promise to know pairing is over, so every exit path must settle it —
       * including supersession by a newer socket. A stale handler that returned without settling
       * would strand the SSE stream and hang any disconnect waiting on it.
       */
      let settled = false;
      let handedOff = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const handlePairingUpdate = async (update: Partial<ConnectionState>): Promise<void> => {
        if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
          this.logger.debug({ socketGeneration }, "Ignoring WhatsApp pairing update from stale socket");
          if (!settled && !handedOff) {
            await callbacks.onError("Pairing was superseded by a newer connection");
            settle();
          }
          return;
        }

        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          await callbacks.onQr(qr);
        }

        if (connection === "open") {
          this.setSocketState("open", socketGeneration);
          this.logger.info({ socketGeneration }, "WhatsApp connected after pairing");
          this.reconnectAttempt = 0;
          this.consecutiveFailures = 0;
          this.fastReconnects = 0;
          /**
           * Handlers first, and the pause cleared in a way that cannot throw. Clearing before
           * registering meant a busy database left the socket open but deaf — no message handler,
           * no watchdog — while the admin was told pairing had failed.
           */
          this.registerMessageHandler(socket, socketGeneration);
          this.registerHistoryHandler(socket, socketGeneration);
          this.startWatchdog();
          void this.syncAllGroups();
          await this.clearReconnectGuardSafely("paired");
          await this.onConnectionOpen?.(socketGeneration);
          await callbacks.onConnected(this.phoneNumber ?? "unknown");
          settle();
        }

        if (connection === "close") {
          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
          const errorMsg = lastDisconnect?.error?.message ?? "";
          this.setSocketState("closed", socketGeneration, { statusCode });
          if (!this.stopping) await this.onConnectionClose?.(statusCode, socketGeneration);

          if (statusCode === DisconnectReason.restartRequired) {
            this.logger.info("WhatsApp restart required after pairing — reconnecting");
            handedOff = true;
            const reconnectDelayMs = this.reconnectDelayMs;
            if (reconnectDelayMs) {
              await new Promise((resolve) => setTimeout(resolve, reconnectDelayMs(statusCode, 1)));
            }
            try {
              await this.createSocket();
            } catch (err) {
              /**
               * `handedOff` tells the outer catch this branch owns settling, so a throw here would
               * strand the SSE stream on a promise nobody resolves. Own it.
               */
              this.logger.error({ err, socketGeneration }, "WhatsApp reconnect after pairing failed");
              await callbacks.onError("Connection failed after pairing");
              settle();
              return;
            }
            /**
             * Superseded creation returns without installing a socket, so there is nothing left to
             * wait on and the caller would wait forever.
             */
            if (!this.sock) {
              await callbacks.onError("Connection failed after pairing");
              settle();
              return;
            }
            // Wait for the reconnected socket to open before sending the connected event.
            // Without this, the SSE stream closes before the frontend receives "connected".
            /** Separately registered, so the handler-level guard above does not cover it. */
            this.sock.ev.on("connection.update", async (reconnectUpdate) => {
              try {
                if (reconnectUpdate.connection === "open") {
                  await callbacks.onConnected(this.phoneNumber ?? "unknown");
                  settle();
                }
                if (reconnectUpdate.connection === "close") {
                  await callbacks.onError("Connection failed after pairing");
                  settle();
                }
              } catch (err) {
                this.logger.error({ err, socketGeneration }, "WhatsApp post-pairing handoff handler failed");
                settle();
              }
            });
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            this.logger.warn({ socketGeneration }, "WhatsApp logged out during pairing");
            await authState.clearCreds("pairing-logged-out");
            this.stopWatchdog();
            await this.onLoggedOut?.(socketGeneration);
            await callbacks.onError("Logged out — please try again");
            settle();
            return;
          }

          if (errorMsg.includes("QR refs")) {
            this.logger.info({ socketGeneration }, "WhatsApp QR expired");
            this.endPairingSocket(socket);
            await callbacks.onError(whatsAppPairingFailure(statusCode, errorMsg).message);
            settle();
            return;
          }

          this.logger.info({ statusCode, error: errorMsg, socketGeneration }, "WhatsApp disconnected during pairing");
          this.endPairingSocket(socket);
          await callbacks.onError(whatsAppPairingFailure(statusCode, errorMsg).message);
          settle();
        }
      };

      /**
       * Baileys does not await this listener, so a throw here is an unhandled rejection and the
       * process exits — the pairing path awaits credential and quarantine writes against a SQLite
       * file a reconnect storm leaves busy, so this is reachable rather than theoretical. Settling
       * matters as much as surviving: the SSE stream and any disconnect await this promise, and a
       * handler that died without resolving would hang both.
       */
      socket.ev.on("connection.update", async (update) => {
        try {
          await handlePairingUpdate(update);
        } catch (err) {
          this.logger.error({ err, socketGeneration }, "WhatsApp pairing update handler failed");
          if (settled || handedOff) return;
          await callbacks
            .onError("Pairing could not be completed. Try again shortly.")
            .catch((notifyErr) =>
              this.logger.error({ err: notifyErr }, "Could not report the WhatsApp pairing failure"),
            );
          settle();
        }
      });
    });
  }

  /**
   * Ends a pairing socket without disturbing a newer socket. The pairing handler can still
   * be running when the reconnect loop has already installed its own socket, so clearing
   * `this.sock` unconditionally would strand the live connection with no owner.
   */
  private endPairingSocket(socket: WASocket): void {
    socket.end(undefined);
    if (socket === this.sock) {
      this.sock = null;
    }
  }

  cancelPairing(): void {
    this.socketEpoch += 1;
    this.setSocketState("closed", this.activeSocketGeneration);
    try {
      this.sock?.ws?.close();
    } catch {
      // Socket may already be closed
    }
  }

  /**
   * Whether reconnects are currently paused, and for how long.
   *
   * Read from the lease row rather than memory because in-memory-only enforcement is bypassed by
   * any restart — a crash-looping gateway child respawns with fresh counters and would resume
   * hammering immediately.
   */
  private async readPause(now: number): Promise<{ paused: boolean; remainingMs: number; pausedUntil: string | null }> {
    if (!this.reconnectGuard) return { paused: false, remainingMs: 0, pausedUntil: null };
    /**
     * A pause whose clear failed is void, whatever the row still says. The socket opening is the
     * proof the pause is over; trusting a row we already know is stale blocked reconnects for the
     * rest of that hour on a tenant that had just proven itself healthy.
     *
     * Deliberately short-lived. This only has to cover the gap between opening and getting the
     * clear to land; leaving it latched would let a failed write make this process ignore a
     * legitimate pause written by another owner, which is the far worse direction to be wrong in.
     */
    if (this.pauseClearFailedAt !== null && now - this.pauseClearFailedAt < PAUSE_OVERRIDE_TTL_MS) {
      return { paused: false, remainingMs: 0, pausedUntil: null };
    }
    const state = await this.reconnectGuard.read();
    if (!state.pausedUntil) return { paused: false, remainingMs: 0, pausedUntil: null };
    const remainingMs = Date.parse(state.pausedUntil) - now;
    if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
      return { paused: false, remainingMs: 0, pausedUntil: state.pausedUntil };
    }
    return { paused: true, remainingMs, pausedUntil: state.pausedUntil };
  }

  /**
   * Gate for every path that opens a socket. Returns true when the caller must not proceed.
   *
   * A restart stays a cure, but rate-limited by a persisted `last_probe_at` rather than keyed to
   * process start: in gateway mode every respawned child calls `start()`, so keying on that would
   * let a crash-looping child fire an "immediate" probe on every restart, each with a forced
   * version fetch. `allowBootProbe` is therefore only passed by boot.
   *
   * The bound is elapsed time, not the presence of a value. Keying it on `last_probe_at === null`
   * was self-defeating: a failed probe re-enters quarantine, and clearing the column on every
   * pause re-armed the probe that had just failed, so a restart loop still got one probe and one
   * version fetch per restart — the exact behaviour this is meant to prevent.
   */
  private async blockedByQuarantine(reason: string, options: { allowBootProbe?: boolean } = {}): Promise<boolean> {
    const now = Date.now();
    const pause = await this.readPause(now);
    if (!pause.paused) return false;

    if (options.allowBootProbe && this.reconnectGuard) {
      const state = await this.reconnectGuard.read();
      const lastProbeMs = state.lastProbeAt ? Date.parse(state.lastProbeAt) : Number.NaN;
      /**
       * Unparseable or absent means no probe is on record, which is a genuine first boot into this
       * quarantine. Otherwise one probe per pause window, however often the process restarts.
       */
      const sinceLastProbeMs = Number.isFinite(lastProbeMs) ? now - lastProbeMs : Number.POSITIVE_INFINITY;
      if (sinceLastProbeMs >= this.quarantinePauseMs) {
        this.logger.info(
          { reason, sinceLastProbeMs: Number.isFinite(sinceLastProbeMs) ? sinceLastProbeMs : null },
          "WhatsApp quarantined — running one boot probe with a forced version refresh",
        );
        await this.reconnectGuard.recordProbe(new Date(now).toISOString());
        await this.fetchWaVersion({ forceRefresh: true });
        return false;
      }
      this.logger.info(
        { reason, sinceLastProbeMs },
        "WhatsApp quarantined — skipping the boot probe, one already ran in this pause window",
      );
    }

    this.logger.info(
      { reason, pausedUntil: pause.pausedUntil, remainingMs: pause.remainingMs },
      "WhatsApp reconnect paused — quarantined",
    );
    this.scheduleResumeProbe(pause.remainingMs);
    return true;
  }

  /**
   * Quarantine always self-resumes. Nothing in this design requires human action to leave, because
   * a fleet-wide refusal would otherwise turn one WhatsApp outage into per-tenant manual recovery.
   */
  private scheduleResumeProbe(delayMs: number): void {
    if (this.reconnectTimer) return;
    const roundedDelay = Math.max(0, Math.round(delayMs));
    this.logger.info({ delayMs: roundedDelay }, "WhatsApp resume probe scheduled");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runResumeProbe();
    }, roundedDelay);
    this.reconnectTimer.unref?.();
  }

  /**
   * Shares the scheduled-reconnect path's hygiene: cleared by disconnect/stop, and re-checks
   * credentials first so a probe firing after a credential clear cannot register a fresh device.
   */
  private async runResumeProbe(): Promise<void> {
    /**
     * Fired from a timer, so nothing is awaiting it and any throw would surface as an unhandled
     * rejection — fatal under Node's default behaviour. A probe that cannot even read its own
     * state is logged and retried, never propagated.
     */
    try {
      if (this.stopping) return;
      if (!(await this.isPaired())) {
        this.logger.info("WhatsApp resume probe aborted — no credentials on file");
        return;
      }
      if (await this.blockedByQuarantine("resume-probe")) return;
      if (this.reconnectGuard) await this.reconnectGuard.recordProbe(new Date().toISOString());
      await this.fetchWaVersion({ forceRefresh: true });
      await this.safeCreateSocket();
    } catch (err) {
      if (this.stopping) return;
      this.logger.error({ err }, "WhatsApp resume probe failed");
      /**
       * This timer is the only thing that resumes a quarantined tenant — the watchdog is stopped
       * while paused. Dropping it on a failed probe stranded the tenant until someone restarted the
       * process, which is the one outcome this design promises never to require.
       */
      this.scheduleResumeProbe(this.quarantinePauseMs);
    }
  }

  /**
   * `createSocket` is fired from timers, where an unhandled rejection would terminate the process
   * under Node's default behaviour: the main app installs no `unhandledRejection` handler, so a
   * throw from `beforeSocketOpen` or the auth-state factory could take down the whole server.
   */
  private async safeCreateSocket(): Promise<void> {
    try {
      await this.createSocket();
    } catch (err) {
      this.logger.error({ err }, "WhatsApp socket creation failed");
      if (this.stopping) return;
      await this.recordConnectionFailure();
    }
  }

  /**
   * Decides what a close means and how hard to back off. Returns the delay to use, or null when
   * the socket must not be reopened.
   */
  private async handleDisconnectClass(
    disconnectClass: WhatsAppDisconnectClass,
    statusCode: number | undefined,
    socketGeneration: number,
  ): Promise<number | null> {
    await this.loadPersistedFailureCount();

    /**
     * A protocol restart is routine exactly once, as part of pairing. Repeating without ever
     * opening is a fault — a rejected protocol version is one of the live theories for the
     * incident — and the fixed one-second delay turned that into an attempt every second
     * indefinitely, a heavier storm than the one this change exists to stop. Past the budget it
     * stops being treated as routine and earns the ordinary transient handling.
     */
    let effectiveClass = disconnectClass;
    if (disconnectClass === "fast") {
      this.fastReconnects += 1;
      if (this.fastReconnects > MAX_FAST_RECONNECTS) {
        this.logger.warn(
          { socketGeneration, statusCode, fastReconnects: this.fastReconnects },
          "WhatsApp protocol restart is looping — backing off instead of retrying immediately",
        );
        effectiveClass = "transient";
      }
    }

    if (!countsAsFailure(effectiveClass)) {
      /** Watchdog closes and protocol restarts are not failures, so a quiet tenant cannot drift into quarantine. */
      this.consecutiveFailures = 0;
      /**
       * Keeps a short fixed delay and drops the attempt counter rather than inheriting the failure
       * backoff. The gateway path already did this; without it the in-process path made first
       * pairing look hung for minutes once a few earlier attempts had grown the curve.
       */
      if (effectiveClass === "fast") {
        this.reconnectAttempt = 0;
        return this.reconnectDelayMs?.(statusCode, 1) ?? FAST_RECONNECT_MS;
      }
      return this.reconnectDelayMs?.(statusCode, this.reconnectAttempt + 1) ?? this.backoffDelay();
    }

    this.consecutiveFailures += 1;
    const lastError = statusCode === undefined ? "close-without-status" : `status-${statusCode}`;

    if (shouldQuarantine(effectiveClass, this.consecutiveFailures)) {
      await this.enterQuarantine(lastError, { socketGeneration, statusCode });
      return null;
    }

    await this.reconnectGuard?.recordFailure({ consecutiveFailures: this.consecutiveFailures, lastError });
    return this.reconnectDelayMs?.(statusCode, this.reconnectAttempt + 1) ?? this.backoffDelay();
  }

  /**
   * Pauses reconnects, stops the watchdog, and arms the self-resume probe.
   *
   * Shared by the close path and by socket-creation failures so both are accounted for identically.
   * The pause write is allowed to fail: the armed probe still throttles this process, and letting
   * the write propagate would abandon the caller with no probe scheduled at all.
   */
  private async enterQuarantine(lastError: string, context: Record<string, unknown> = {}): Promise<void> {
    const pausedUntil = new Date(Date.now() + this.quarantinePauseMs).toISOString();
    /** A fresh pause supersedes any earlier knowledge that a pause had been cleared. */
    this.pauseClearFailedAt = null;
    this.logger.warn(
      { ...context, consecutiveFailures: this.consecutiveFailures, pausedUntil },
      "WhatsApp quarantined after sustained reconnect failures — credentials preserved",
    );
    try {
      /** Written before the lease can be lost, so a racing release cannot leave the pause unrecorded. */
      await this.reconnectGuard?.pause({
        pausedUntil,
        lastError,
        consecutiveFailures: this.consecutiveFailures,
      });
    } catch (err) {
      this.logger.error({ err }, "Could not persist the WhatsApp reconnect pause — pausing this process only");
    }
    /** Otherwise it keeps logging "forcing reconnect" every 30 minutes while reconnect is deliberately paused. */
    this.stopWatchdog();
    this.scheduleResumeProbe(this.quarantinePauseMs);
  }

  /**
   * A socket that cannot even be constructed is a failure like any other.
   *
   * Scheduling a fixed probe without counting it let a persistent local fault — an auth-state read
   * that keeps throwing, a lease that never arrives — retry roughly twelve times an hour forever,
   * which is the runaway loop quarantine exists to stop. Counted as `suspect` because the fault is
   * ours rather than a verdict from WhatsApp, so it reaches the pause after the shorter threshold.
   */
  private async recordConnectionFailure(lastError = "socket-creation-failed"): Promise<void> {
    await this.loadPersistedFailureCount();
    this.consecutiveFailures += 1;

    /**
     * Counted as `transient`, not `suspect`. The commonest cause is another process still holding
     * the lease — a rolling deploy — and at the shorter threshold three bounded lease waits would
     * quarantine the incoming instance for an hour while the outgoing one drained. WhatsApp has
     * refused us nothing here, so this earns the patient threshold.
     */
    if (shouldQuarantine("transient", this.consecutiveFailures)) {
      await this.enterQuarantine(lastError);
      return;
    }

    try {
      await this.reconnectGuard?.recordFailure({ consecutiveFailures: this.consecutiveFailures, lastError });
    } catch (err) {
      this.logger.warn({ err }, "Could not record a WhatsApp socket creation failure");
    }
    /** Advanced so the curve actually grows; without it every retry sat at the first delay forever. */
    this.reconnectAttempt += 1;
    this.scheduleResumeProbe(this.backoffDelay());
  }

  /**
   * Restores the consecutive-failure count from the lease row once per process.
   *
   * Without this the counter is memory-only, and a gateway child that crashes on every connection
   * attempt respawns at zero, never reaches the quarantine threshold, and retries forever — the
   * precise bypass Decision 8 warns about. Persisting the pause alone is not sufficient, because
   * a tenant that never accumulates failures never gets a pause to persist.
   */
  private async loadPersistedFailureCount(): Promise<void> {
    if (this.failureCountLoaded || !this.reconnectGuard) {
      this.failureCountLoaded = true;
      return;
    }
    this.failureCountLoaded = true;
    try {
      const state = await this.reconnectGuard.read();
      if (state.consecutiveFailures > this.consecutiveFailures) {
        this.consecutiveFailures = state.consecutiveFailures;
        this.logger.info(
          { consecutiveFailures: this.consecutiveFailures },
          "Restored WhatsApp consecutive failure count from the session lease",
        );
      }
    } catch (err) {
      this.logger.warn({ err }, "Could not restore WhatsApp failure count — starting from zero");
    }
  }

  private backoffDelay(): number {
    const nextAttempt = this.reconnectAttempt + 1;
    const base = Math.min(RECONNECT_BASE_MS * RECONNECT_FACTOR ** (nextAttempt - 1), RECONNECT_MAX_MS);
    return base + base * RECONNECT_JITTER * Math.random();
  }

  /**
   * Records live socket state, ignoring writes from a socket the bot no longer owns so a late
   * event from a superseded generation cannot resurrect stale liveness.
   */
  private setSocketState(
    next: WhatsAppSocketLifecycleState,
    socketGeneration: number,
    details: { statusCode?: number } = {},
  ): void {
    if (socketGeneration < this.socketStateGeneration) {
      this.logger.debug({ socketGeneration, next }, "Ignoring WhatsApp socket state from stale generation");
      return;
    }
    this.socketStateGeneration = socketGeneration;
    this.socketState = next;
    if (next === "closed") {
      this.lastCloseStatusCode = details.statusCode;
      this.lastCloseAt = new Date().toISOString();
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.socketEpoch += 1;
    this.clearReconnectTimer();
    this.stopWatchdog();
    this.setSocketState("closed", this.activeSocketGeneration);
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
  }

  /**
   * Admin-initiated unpair. Safe to call when nothing is connected: the recovery path must not
   * depend on the connection being healthy, which is exactly when an admin reaches for it.
   */
  async disconnect(): Promise<void> {
    this.logger.info({ socketGeneration: this.activeSocketGeneration }, "Disconnecting WhatsApp");
    this.stopping = true;
    this.socketEpoch += 1;
    this.clearReconnectTimer();
    this.stopWatchdog();
    this.setSocketState("closed", this.activeSocketGeneration);
    if (this.sock) {
      this.sock.end(undefined);
      this.sock = null;
    }
    if (this.authState) {
      await this.authState.clearCreds("admin-disconnect");
      this.authState = null;
    } else {
      const authState = await this.authStateFactory();
      await authState.clearCreds("admin-disconnect-no-active-auth-state");
    }
    /** Re-pairing after a disconnect must not inherit the old session's pause. */
    this.consecutiveFailures = 0;
    await this.reconnectGuard?.clear();
  }

  get isConfigured(): boolean {
    return this.sock !== null;
  }

  /**
   * True only while the socket is actually open. Previously read `sock.user`, which is a getter
   * over persisted credentials and therefore reported a paired account as connected throughout an
   * outage. For "is a session on file?" use `isPaired`.
   */
  get isConnected(): boolean {
    return this.socketState === "open";
  }

  get liveSocketState(): WhatsAppSocketLifecycleState {
    return this.socketState;
  }

  /** Status code and time of the most recent close, for classifying failures and for diagnosis. */
  get lastClose(): { statusCode: number | undefined; at: string | null } {
    return { statusCode: this.lastCloseStatusCode, at: this.lastCloseAt };
  }

  get phoneNumber(): string | null {
    if (!this.sock?.user?.id) return null;
    return `+${this.sock.user.id.split(":")[0].split("@")[0]}`;
  }

  get accountLid(): string | null {
    return this.sock?.user?.lid ?? null;
  }

  get socket(): WASocket | null {
    return this.sock;
  }

  async fetchMessageHistory(input: {
    count: number;
    oldestMessageKey: { remoteJid: string; id: string; fromMe: boolean };
    oldestMessageTimestamp: number;
  }): Promise<string> {
    if (!this.sock) throw new Error("WhatsApp socket is unavailable for history sync");
    return this.sock.fetchMessageHistory(input.count, input.oldestMessageKey, input.oldestMessageTimestamp);
  }

  // --- Sending ---

  async sendText(jid: string, text: string, options?: MiscMessageGenerationOptions): Promise<WAMessage | null> {
    if (!this.sock) return null;
    const chunks = chunkText(text, WHATSAPP_TEXT_LIMIT);
    let firstSent: WAMessage | null = null;
    for (let i = 0; i < chunks.length; i++) {
      // Only apply options (e.g. quoted reply) to the first chunk
      const sent = await this.sock.sendMessage(jid, { text: chunks[i] }, i === 0 ? options : undefined);
      if (i === 0) firstSent = sent ?? null;
      this.trackSentMessageId(sent?.key?.id);
    }
    return firstSent;
  }

  async editText(jid: string, targetKey: proto.IMessageKey, text: string): Promise<WAMessage | null> {
    if (!this.sock) return null;
    const sent = await this.sock.sendMessage(jid, { text, edit: targetKey });
    this.trackSentMessageId(sent?.key?.id);
    return sent ?? null;
  }

  async addReaction(jid: string, targetKey: proto.IMessageKey, emoji: string): Promise<WAMessage | null> {
    if (!this.sock) return null;
    const sent = await this.sock.sendMessage(jid, { react: { text: emoji, key: targetKey } });
    this.trackSentMessageId(sent?.key?.id);
    return sent ?? null;
  }

  async removeReaction(jid: string, targetKey: proto.IMessageKey): Promise<WAMessage | null> {
    if (!this.sock) return null;
    const sent = await this.sock.sendMessage(jid, { react: { text: "", key: targetKey } });
    this.trackSentMessageId(sent?.key?.id);
    return sent ?? null;
  }

  async sendFile(jid: string, filePath: string, mimeType: string, fileName: string): Promise<WAMessage | null> {
    if (!this.sock) return null;
    const isImage = mimeType.startsWith("image/");

    if (isImage) {
      const sent = await this.sock.sendMessage(jid, {
        image: { url: filePath },
        caption: fileName,
      });
      this.trackSentMessageId(sent?.key?.id);
      return sent ?? null;
    }

    const sent = await this.sock.sendMessage(jid, {
      document: { url: filePath },
      mimetype: mimeType,
      fileName,
    });
    this.trackSentMessageId(sent?.key?.id);
    return sent ?? null;
  }

  startComposing(jid: string): void {
    this.stopComposing(jid);
    if (!this.sock) return;

    this.sock.sendPresenceUpdate("composing", jid).catch(() => {});

    const interval = setInterval(() => {
      this.sock?.sendPresenceUpdate("composing", jid).catch(() => {});
    }, COMPOSING_INTERVAL_MS);

    const ttl = setTimeout(() => this.stopComposing(jid), COMPOSING_TTL_MS);

    this.composingTimers.set(jid, { interval, ttl });
  }

  stopComposing(jid: string): void {
    const timer = this.composingTimers.get(jid);
    if (!timer) return;

    clearInterval(timer.interval);
    clearTimeout(timer.ttl);
    this.composingTimers.delete(jid);
    this.sock?.sendPresenceUpdate("paused", jid).catch(() => {});
  }

  // --- Group metadata ---

  async getGroupMetadata(groupJid: string): Promise<GroupMetadata | undefined> {
    const cached = this.groupMetaCache.get(groupJid);
    if (cached && cached.expires > Date.now()) return cached.meta;

    return this.refreshGroupMetadata(groupJid);
  }

  async getGroupName(groupJid: string): Promise<string> {
    const meta = await this.getGroupMetadata(groupJid);
    return meta?.subject ?? "Unknown Group";
  }

  async getProviderGroupMetadata(
    groupJid: string,
    opts: { refresh?: boolean } = {},
  ): Promise<ProviderWhatsAppGroupMetadata | undefined> {
    const meta = opts.refresh ? await this.refreshGroupMetadata(groupJid) : await this.getGroupMetadata(groupJid);
    return meta ? this.toProviderGroupMetadata(groupJid, meta) : undefined;
  }

  async syncAllGroups(opts: { force?: boolean } = {}): Promise<number> {
    const socket = this.sock;
    const store = this.groupMetadataStore;
    if (!socket || !store) return 0;

    const now = Date.now();
    const socketGeneration = this.activeSocketGeneration;
    if (
      !opts.force &&
      this.lastGroupSyncSocketGeneration === socketGeneration &&
      this.lastGroupSyncAt > 0 &&
      now - this.lastGroupSyncAt < GROUP_SYNC_THROTTLE_MS
    ) {
      return 0;
    }

    this.lastGroupSyncAt = now;
    this.lastGroupSyncSocketGeneration = socketGeneration;
    let syncedCount = 0;

    try {
      const groups = await socket.groupFetchAllParticipating();
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        if (this.lastGroupSyncAt === now && this.lastGroupSyncSocketGeneration === socketGeneration) {
          this.lastGroupSyncAt = 0;
          this.lastGroupSyncSocketGeneration = 0;
        }
        return 0;
      }

      for (const [jid, meta] of Object.entries(groups)) {
        this.groupMetaCache.set(jid, { meta, expires: Date.now() + GROUP_META_TTL_MS });
        await this.persistGroupMetadata(jid, meta, new Date().toISOString());
        syncedCount += 1;
      }

      return syncedCount;
    } catch (err) {
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        if (this.lastGroupSyncAt === now && this.lastGroupSyncSocketGeneration === socketGeneration) {
          this.lastGroupSyncAt = 0;
          this.lastGroupSyncSocketGeneration = 0;
        }
      }
      this.logger.warn({ err, syncedCount }, "Failed to sync WhatsApp groups");
      return syncedCount;
    }
  }

  async resolveJidToPhone(jid: string): Promise<string | null> {
    if (jid.endsWith("@lid")) return this.resolveLidToPhone(jid);
    if (jid.endsWith("@s.whatsapp.net")) return jidToPhoneNumber(jid);
    return null;
  }

  // --- Internal ---

  /**
   * Opens a socket, abandoning the attempt if a shutdown or disconnect lands mid-flight.
   *
   * `stopping` used to be cleared on entry and never re-checked, so an in-flight `createSocket`
   * could reinstall a socket after a completed `disconnect()` and silently undo it. Each await
   * here can take arbitrarily long — the lease acquisition in particular waits on another owner —
   * so every one of them is a point where the caller's intent may have changed.
   */
  private async createSocket(): Promise<void> {
    const startGeneration = this.socketEpoch;
    const superseded = () => this.stopping || this.socketEpoch !== startGeneration;

    await this.beforeSocketOpen?.();
    if (superseded()) {
      this.logger.info("Abandoning WhatsApp socket creation — superseded during lease acquisition");
      return;
    }
    this.clearReconnectTimer();
    const authState = await this.authStateFactory();
    if (superseded()) {
      this.logger.info("Abandoning WhatsApp socket creation — superseded during auth state load");
      return;
    }
    this.authState = authState;
    const version = await this.fetchWaVersion();
    if (superseded()) {
      this.logger.info("Abandoning WhatsApp socket creation — superseded during version lookup");
      return;
    }
    this.stopping = false;
    const socketGeneration = this.activeSocketGeneration + 1;
    this.logger.info({ socketGeneration, waVersion: version ? version.join(".") : null }, "Opening WhatsApp socket");

    const socket = makeWASocket({
      version: version as WAVersion,
      auth: {
        creds: authState.state.creds,
        keys: authState.state.keys,
      },
      logger: this.logger as unknown as Parameters<typeof makeWASocket>[0]["logger"],
      printQRInTerminal: false,
      syncFullHistory: true,
      fireInitQueries: false,
      markOnlineOnConnect: false,
      cachedGroupMetadata: async (jid) => {
        const cached = this.groupMetaCache.get(jid);
        if (cached && cached.expires > Date.now()) return cached.meta;
        return undefined;
      },
      ...(this.getMessage ? { getMessage: this.getMessage } : {}),
    });

    this.activeSocketGeneration = socketGeneration;
    this.sock = socket;
    this.intentionalCloseGeneration = null;
    this.setSocketState("connecting", socketGeneration);
    /**
     * The last listener in this family that could still take the process down. Baileys does not
     * await it either, and `saveCreds` writes to the same SQLite file a reconnect storm leaves
     * busy — and it fires precisely at open and at pairing, which is when that storm peaks.
     */
    socket.ev.on("creds.update", async () => {
      try {
        await authState.saveCreds();
      } catch (err) {
        this.logger.error({ err, socketGeneration }, "Could not persist WhatsApp credentials");
      }
    });
    this.registerConnectionHandler(socket, authState, socketGeneration);
    this.registerMessageHandler(socket, socketGeneration);
    this.registerHistoryHandler(socket, socketGeneration);
    this.registerGroupEventHandlers(socket, socketGeneration);
    this.startWatchdog();
  }

  private registerConnectionHandler(
    socket: WASocket,
    authState: Awaited<ReturnType<typeof createDbAuthState>>,
    socketGeneration: number,
  ): void {
    socket.ev.on("connection.update", async (update) => {
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        this.logger.debug({ socketGeneration }, "Ignoring WhatsApp connection update from stale socket");
        return;
      }

      /**
       * Baileys does not await this listener, so an escaping rejection is fatal under Node's
       * default behaviour — the main app installs no `unhandledRejection` handler. A transient
       * SQLITE_BUSY from the quarantine bookkeeping must not take the tenant's whole server down
       * with it; losing one connection event is recoverable, losing the process is not.
       */
      try {
        await this.handleConnectionUpdate(update, socket, authState, socketGeneration);
      } catch (err) {
        const connection = update.connection;
        this.logger.error({ err, socketGeneration, connection }, "WhatsApp connection update handler failed");
        if (connection !== "close" || this.stopping) return;
        /**
         * The close branch owns reconnect scheduling, so a throw part-way through it would leave
         * the tenant dark until a restart. Routed through the same accounting rather than a bare
         * reschedule: a handler that throws on every close would otherwise reconnect at the capped
         * delay forever, counting nothing and never reaching the pause.
         */
        await this.recordConnectionFailure("close-handler-failed").catch((accountingErr) =>
          this.logger.error({ err: accountingErr, socketGeneration }, "WhatsApp close accounting failed"),
        );
      }
    });
  }

  /**
   * Clearing the persisted pause is bookkeeping, not a precondition for being connected.
   *
   * The clear runs a write against a SQLite file that a reconnect storm has usually left busy, and
   * `SQLITE_BUSY` can outlast its retry budget. Letting that throw would skip the liveness
   * callback and the group sync that follow it, leaving the tenant connected but still reported as
   * down — the same dishonest state this class exists to remove, only inverted. A stale row is the
   * cheaper failure: it self-heals on the next successful clear, and `pauseClearFailedAt` keeps
   * this process from briefly obeying a pause it already knows is void.
   */
  private async clearReconnectGuardSafely(reason: string): Promise<void> {
    if (!this.reconnectGuard) return;
    try {
      await this.reconnectGuard.clear();
      this.pauseClearFailedAt = null;
    } catch (err) {
      this.pauseClearFailedAt = Date.now();
      this.logger.warn({ err, reason }, "Could not clear the WhatsApp reconnect pause — ignoring it in memory");
    }
  }

  private async handleConnectionUpdate(
    update: Partial<ConnectionState>,
    socket: WASocket,
    authState: Awaited<ReturnType<typeof createDbAuthState>>,
    socketGeneration: number,
  ): Promise<void> {
    const { connection, lastDisconnect } = update;

    if (connection === "open") {
      this.clearReconnectTimer();
      this.setSocketState("open", socketGeneration);
      this.logger.info({ socketGeneration }, "WhatsApp connected");
      this.reconnectAttempt = 0;
      /** A working connection is the proof that whatever caused the pause is over. */
      this.consecutiveFailures = 0;
      this.fastReconnects = 0;
      this.failureCountLoaded = true;
      /**
       * Every step here is independent, and each one writes to the same database a reconnect storm
       * has left busy. None of them may abort the others: this branch is the only place the socket
       * is reported live, so a partial run is how a connected tenant keeps reading as down.
       */
      try {
        await this.onConnectionOpen?.(socketGeneration);
      } catch (err) {
        this.logger.warn({ err, socketGeneration }, "Could not report the WhatsApp socket as live — continuing anyway");
      }
      await this.clearReconnectGuardSafely("connected");
      void this.syncAllGroups();
    }

    if (connection === "close") {
      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
      const intentional = this.intentionalCloseGeneration === socketGeneration;
      this.intentionalCloseGeneration = null;
      this.setSocketState("closed", socketGeneration, { statusCode });
      if (!this.stopping) await this.onConnectionClose?.(statusCode, socketGeneration);

      /**
       * Generation was checked on entry, but `onConnectionClose` is awaited above and a newer
       * socket can be installed while it runs. Everything below mutates state shared with that
       * successor — credentials most of all — so a superseded close must stop here. A missed
       * logout is self-correcting, because a session that is really unlinked refuses the live
       * socket too; deleting a working tenant's credentials is not.
       */
      if (socketGeneration !== this.activeSocketGeneration) {
        this.logger.debug({ socketGeneration }, "Ignoring WhatsApp close from a superseded socket");
        return;
      }

      const disconnectClass = classifyWhatsAppDisconnect({ statusCode, intentional });
      this.logger.info({ socketGeneration, statusCode, disconnectClass, intentional }, "WhatsApp socket closed");

      if (disconnectClass === "terminal") {
        this.clearReconnectTimer();
        this.logger.warn({ socketGeneration }, "WhatsApp logged out — clearing credentials");
        await authState.clearCreds("logged-out");
        this.stopWatchdog();
        if (socket === this.sock) {
          this.sock = null;
        }
        /** A cleared session must not inherit the previous one's pause when it is re-paired. */
        await this.clearReconnectGuardSafely("logged-out");
        this.consecutiveFailures = 0;
        await this.onLoggedOut?.(socketGeneration);
        return;
      }

      if (this.stopping) {
        this.logger.info({ socketGeneration }, "WhatsApp socket closed during shutdown");
        return;
      }

      const delay = await this.handleDisconnectClass(disconnectClass, statusCode, socketGeneration);
      if (delay === null) return;

      const nextAttempt = this.reconnectAttempt + 1;
      if (this.scheduleReconnect(delay, socketGeneration, nextAttempt)) {
        this.reconnectAttempt = nextAttempt;
      }
    }
  }

  private registerHistoryHandler(
    socket: WASocket = this.sock as WASocket,
    socketGeneration = this.activeSocketGeneration,
  ): void {
    socket.ev.on(
      "messaging-history.set",
      async ({ messages, isLatest, progress, syncType, peerDataRequestSessionId }) => {
        if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
          return;
        }

        let skippedNontext = 0;
        let skippedNonGroup = 0;
        let skippedNoSender = 0;
        const groupMessages: WhatsAppGroupMessage[] = [];

        for (const msg of messages) {
          if (!msg.message) {
            skippedNontext += 1;
            continue;
          }

          const jid = msg.key.remoteJid;
          if (!jid?.endsWith("@g.us")) {
            skippedNonGroup += 1;
            continue;
          }

          const messageType = getContentType(msg.message);
          const text = extractText(msg);
          const hasMedia = hasMediaContent(messageType);

          if (!text && !hasMedia) {
            skippedNontext += 1;
            continue;
          }

          const groupMessage = await this.buildGroupMessage(msg, jid, text, messageType, hasMedia);
          if (groupMessage) {
            groupMessages.push(groupMessage);
          } else {
            skippedNoSender += 1;
          }
        }

        let result: WhatsAppHistoryBatchResult = { persisted: 0, skippedOld: 0, skippedDup: 0 };
        try {
          if ((groupMessages.length > 0 || peerDataRequestSessionId) && this.historyHandler) {
            result = await this.historyHandler(groupMessages, {
              socketGeneration,
              isLatest,
              progress,
              syncType,
              peerDataRequestSessionId,
            });
          }
        } catch (err) {
          this.logger.warn(
            {
              err,
              total: messages.length,
              candidates: groupMessages.length,
              skippedNontext,
              skippedNonGroup,
              skippedNoSender,
            },
            "Failed to persist WhatsApp history batch",
          );
          return;
        }

        this.logger.info(
          {
            total: messages.length,
            candidates: groupMessages.length,
            persisted: result.persisted,
            skippedOld: result.skippedOld,
            skippedDup: result.skippedDup,
            skippedNontext,
            skippedNonGroup,
            skippedNoSender,
            isLatest,
            progress,
            syncType,
            peerDataRequestSessionId,
          },
          "WhatsApp history batch processed",
        );
      },
    );
  }

  private registerMessageHandler(
    socket: WASocket = this.sock as WASocket,
    socketGeneration = this.activeSocketGeneration,
  ): void {
    socket.ev.on("messages.upsert", async ({ messages, type }) => {
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        return;
      }

      if (type !== "notify" && type !== "append") return;
      const metadata: WhatsAppCaptureMetadata = { socketGeneration, upsertType: type };

      for (const msg of messages) {
        if (!msg.message) continue;
        if (msg.key.fromMe) continue;

        const jid = msg.key.remoteJid;
        if (!jid) continue;

        const isStandardDm = jid.endsWith("@s.whatsapp.net");
        const isLidDm = jid.endsWith("@lid");
        const isGroup = jid.endsWith("@g.us");
        if (!isStandardDm && !isLidDm && !isGroup) continue;

        if (msg.key.id && this.recentlySent.has(msg.key.id)) continue;

        const messageType = getContentType(msg.message);
        const text = extractText(msg);
        const hasMedia = hasMediaContent(messageType);

        if (!text && !hasMedia) continue;

        if (isGroup) {
          await this.handleGroupMessage(msg, jid, text, messageType, hasMedia, metadata);
        } else {
          await this.handleDmMessage(msg, jid, isStandardDm, text, messageType, hasMedia, metadata);
        }
      }
    });
  }

  private async handleDmMessage(
    msg: proto.IWebMessageInfo,
    jid: string,
    isStandardDm: boolean,
    text: string | null,
    messageType: string | undefined,
    hasMedia: boolean,
    metadata: WhatsAppCaptureMetadata,
  ): Promise<void> {
    let phoneNumber: string | null = null;

    if (isStandardDm) {
      phoneNumber = jidToPhoneNumber(jid);
    } else {
      phoneNumber = await this.resolveLidToPhone(jid);
      if (!phoneNumber) {
        this.logger.warn({ lid: jid }, "Could not resolve LID to phone number — dropping message");
        return;
      }
    }

    if (this.handler) {
      const quotedMessage = extractQuotedMessage(msg.message ? extractContextInfo(msg.message) : undefined);
      await this.dispatchInboundOnce(msg, async () => {
        this.lastMessageAt = Date.now();
        await this.handler?.(
          {
            type: "dm",
            text: text ?? "",
            phoneNumber,
            jid,
            messageId: msg.key?.id ?? "",
            pushName: msg.pushName ?? "Unknown",
            rawMessage: msg,
            mediaType: hasMedia ? (messageType ?? undefined) : undefined,
            ...(quotedMessage ? { quotedMessage } : {}),
          },
          metadata,
        );
      });
    }
  }

  private async handleGroupMessage(
    msg: proto.IWebMessageInfo,
    groupJid: string,
    text: string | null,
    messageType: string | undefined,
    hasMedia: boolean,
    metadata: WhatsAppCaptureMetadata,
  ): Promise<void> {
    const groupMessage = await this.buildGroupMessage(msg, groupJid, text, messageType, hasMedia);
    if (groupMessage && this.handler) {
      await this.dispatchInboundOnce(msg, async () => {
        this.lastMessageAt = Date.now();
        await this.handler?.(groupMessage, metadata);
      });
    }
  }

  private async dispatchInboundOnce(msg: proto.IWebMessageInfo, dispatch: () => Promise<void>): Promise<void> {
    const providerMessageId = msg.key?.id;
    const providerConversationId = msg.key?.remoteJid;
    if (!providerMessageId || !providerConversationId) {
      await dispatch();
      return;
    }
    const key = `${providerConversationId}\u001f${providerMessageId}\u001f${String(Boolean(msg.key?.fromMe))}`;
    if (this.recentlyReceived.has(key)) return;
    this.recentlyReceived.add(key);
    try {
      await dispatch();
    } catch (error) {
      this.recentlyReceived.delete(key);
      throw error;
    }
    const expiry = setTimeout(() => this.recentlyReceived.delete(key), INBOUND_DEDUPE_TTL_MS);
    expiry.unref?.();
  }

  /**
   * Historical group sync keeps messages sent by the authenticated account
   * because they are part of the group's context. If Baileys omits participant
   * on those rows, the socket user id is the closest provider identity.
   */
  private async buildGroupMessage(
    msg: proto.IWebMessageInfo,
    groupJid: string,
    text: string | null,
    messageType: string | undefined,
    hasMedia: boolean,
  ): Promise<WhatsAppGroupMessage | null> {
    const senderJid = this.resolveGroupSenderJid(msg);
    if (!senderJid) return null;

    if (!msg.message) return null;
    const contextInfo = extractContextInfo(msg.message);
    const isMentioned = this.isBotMentioned(contextInfo);

    let cleanText = text;
    if (cleanText && isMentioned && contextInfo?.mentionedJid?.length) {
      cleanText = stripBotMention(cleanText, this.sock?.user?.name);
    }

    const senderPhone = await this.resolveJidToPhone(senderJid);
    const quotedMessage = extractQuotedMessage(contextInfo);

    return {
      type: "group",
      text: cleanText ?? "",
      jid: groupJid,
      messageId: msg.key?.id ?? "",
      pushName: msg.pushName ?? "Unknown",
      rawMessage: msg,
      mediaType: hasMedia ? (messageType ?? undefined) : undefined,
      isMentioned,
      senderJid,
      senderPhone,
      ...(quotedMessage ? { quotedMessage } : {}),
    };
  }

  private resolveGroupSenderJid(msg: proto.IWebMessageInfo): string | null {
    const senderJid = msg.key?.participant ?? msg.participant ?? (msg.key?.fromMe ? this.sock?.user?.id : undefined);
    return senderJid ? jidNormalizedUser(senderJid) : null;
  }

  /**
   * Check if the bot is mentioned in a message — either explicitly via @mention
   * in mentionedJid, or implicitly by replying to a bot message.
   */
  private isBotMentioned(contextInfo: proto.IContextInfo | undefined): boolean {
    const botId = this.sock?.user?.id;
    if (!botId) return false;

    const botLid = this.sock?.user?.lid;

    // Explicit @mention — check mentionedJid array
    const mentionedJids = contextInfo?.mentionedJid;
    if (mentionedJids?.length) {
      const hasBotMention = mentionedJids.some(
        (mentionJid) => areJidsSameUser(mentionJid, botId) || (botLid && areJidsSameUser(mentionJid, botLid)),
      );
      if (hasBotMention) return true;
    }

    // Implicit mention — reply to a bot message
    const quotedParticipant = contextInfo?.participant;
    if (quotedParticipant) {
      if (areJidsSameUser(quotedParticipant, botId)) return true;
      if (botLid && areJidsSameUser(quotedParticipant, botLid)) return true;
    }

    return false;
  }

  /**
   * Refresh group metadata cache on group changes so cachedGroupMetadata
   * stays fresh and Baileys doesn't re-fetch on every sendMessage.
   */
  private registerGroupEventHandlers(
    socket: WASocket = this.sock as WASocket,
    socketGeneration = this.activeSocketGeneration,
  ): void {
    socket.ev.on("groups.update", async (updates) => {
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        return;
      }

      for (const update of updates) {
        if (!update.id) continue;
        await this.refreshGroupMetadata(update.id);
      }
    });

    socket.ev.on("group-participants.update", async (event) => {
      if (socketGeneration !== this.activeSocketGeneration || socket !== this.sock) {
        return;
      }

      await this.refreshGroupMetadata(event.id);
    });
  }

  private async refreshGroupMetadata(groupJid: string): Promise<GroupMetadata | undefined> {
    try {
      const meta = await this.sock?.groupMetadata(groupJid);
      if (meta) {
        this.groupMetaCache.set(groupJid, { meta, expires: Date.now() + GROUP_META_TTL_MS });
        await this.persistGroupMetadata(groupJid, meta, new Date().toISOString());
      }
      return meta;
    } catch (err) {
      this.logger.warn({ err, groupJid }, "Failed to fetch group metadata");
      return undefined;
    }
  }

  private async toProviderGroupMetadata(groupJid: string, meta: GroupMetadata): Promise<ProviderWhatsAppGroupMetadata> {
    const collected = await collectWhatsAppGroupParticipants(meta, (jid) => this.resolveLidToPhone(jid));
    if (collected.skippedCount > 0) {
      this.logger.warn(
        { groupJid, skippedCount: collected.skippedCount },
        "Skipped unrecognized WhatsApp group participants",
      );
    }
    return {
      id: groupJid,
      subject: meta.subject ?? "Unknown Group",
      desc: meta.desc ?? null,
      participants: collected.participants,
    };
  }

  private async persistGroupMetadata(groupJid: string, meta: GroupMetadata, updatedAt: string): Promise<void> {
    const providerMetadata = await this.toProviderGroupMetadata(groupJid, meta);
    await this.groupMetadataStore?.upsert({
      jid: groupJid,
      name: providerMetadata.subject,
      description: providerMetadata.desc ?? null,
      updated_at: updatedAt,
    });
    await this.groupMetadataStore?.refreshParticipants?.(
      groupJid,
      toParticipantInputs(providerMetadata.participants),
      updatedAt,
      this.logger,
    );
  }

  /**
   * Resolve a LID JID to an E.164 phone number using Baileys' in-memory mapping.
   * Returns null if the mapping is unavailable.
   */
  private async resolveLidToPhone(lidJid: string): Promise<string | null> {
    try {
      const pnJid = await this.sock?.signalRepository?.lidMapping?.getPNForLID(lidJid);
      if (pnJid) {
        return jidToPhoneNumber(pnJid);
      }
    } catch (err) {
      this.logger.debug({ lid: lidJid, err }, "LID mapping lookup failed");
    }
    return null;
  }

  private trackSentMessage(messageId: string): void {
    this.recentlySent.add(messageId);
    setTimeout(() => this.recentlySent.delete(messageId), ECHO_TTL_MS);
  }

  private trackSentMessageId(messageId: string | null | undefined): void {
    if (!messageId) return;
    this.trackSentMessage(messageId);
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    if (!this.watchdogEnabled) return;
    this.lastMessageAt = Date.now();
    this.watchdogTimer = setInterval(() => {
      if (Date.now() - this.lastMessageAt > WATCHDOG_STALE_MS) {
        this.logger.warn("WhatsApp watchdog — no messages in 30 minutes, forcing reconnect");
        if (this.sock) {
          /**
           * Self-inflicted, so the resulting close must not advance the failure counter. Scoped to
           * the generation being closed: a socket that never emits its close would otherwise leave
           * the flag armed and mask the next genuine failure on that same generation.
           */
          this.intentionalCloseGeneration = this.activeSocketGeneration;
          this.sock.end(undefined);
        }
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private scheduleReconnect(delayMs: number, socketGeneration: number, attempt: number): boolean {
    if (this.reconnectTimer) {
      this.logger.debug({ socketGeneration }, "WhatsApp reconnect already scheduled");
      return false;
    }

    const roundedDelay = Math.round(delayMs);
    this.logger.info({ attempt, delayMs: roundedDelay, socketGeneration }, "WhatsApp reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      /**
       * Nothing awaits this, so an escaping rejection is fatal under Node's default behaviour —
       * the main app installs no `unhandledRejection` handler, so a throw from the credential
       * re-check or the quarantine read could take down the tenant's whole server.
       */
      void (async () => {
        try {
          await this.attemptScheduledReconnect(socketGeneration);
        } catch (err) {
          if (this.stopping) return;
          this.logger.error({ err, socketGeneration }, "WhatsApp scheduled reconnect failed");
          /**
           * This timer was the only thing still trying. The watchdog cannot cover for it — it only
           * ends an existing socket, so it has nothing to end once a reconnect is lost, and the
           * tenant would stay down until someone restarted the process. Routed through the failure
           * accounting so a cause that never clears still reaches the pause instead of retrying at
           * a fixed delay forever.
           */
          await this.recordConnectionFailure("scheduled-reconnect-failed").catch((accountingErr) =>
            this.logger.error({ err: accountingErr, socketGeneration }, "WhatsApp reconnect accounting failed"),
          );
        }
      })();
    }, delayMs);
    this.reconnectTimer.unref?.();
    return true;
  }

  private async attemptScheduledReconnect(socketGeneration: number): Promise<void> {
    if (this.stopping || socketGeneration !== this.activeSocketGeneration) {
      this.logger.debug({ socketGeneration }, "Skipping WhatsApp reconnect from stale socket");
      return;
    }
    /**
     * Scoped to this path and the resume probe only. An unconditional check inside
     * `createSocket` would abort pairing at the moment it succeeds, because no credential row
     * exists until `saveCreds` runs and pairing calls `createSocket` on `restartRequired`.
     * Without it, a reconnect after a credential clear opens a fresh unregistered session and
     * registers a brand-new device on every attempt.
     */
    if (!(await this.isPaired())) {
      this.logger.info({ socketGeneration }, "Skipping WhatsApp reconnect — no credentials on file");
      return;
    }
    if (await this.blockedByQuarantine("scheduled-reconnect")) return;
    await this.safeCreateSocket();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

// --- Pure utility functions (exported for testing) ---

export function extractText(msg: proto.IWebMessageInfo): string | null {
  return msg.message ? extractTextFromMessage(msg.message) : null;
}

export function extractTextFromMessage(message: proto.IMessage): string | null {
  if (message.conversation) return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;
  if (message.imageMessage?.caption) return message.imageMessage.caption;
  if (message.videoMessage?.caption) return message.videoMessage.caption;
  if (message.documentMessage?.caption) return message.documentMessage.caption;

  return null;
}

export function hasMediaContent(messageType: string | undefined): boolean {
  if (!messageType) return false;
  return ["imageMessage", "videoMessage", "audioMessage", "documentMessage", "stickerMessage"].includes(messageType);
}

export function jidToPhoneNumber(jid: string): string {
  const raw = jid.replace("@s.whatsapp.net", "").replace("@lid", "");
  const number = raw.includes(":") ? raw.split(":")[0] : raw;
  return `+${number}`;
}

/**
 * Extract contextInfo from any message type — mentions and reply-to context
 * can live on extendedTextMessage, imageMessage, videoMessage, etc.
 */
export function extractContextInfo(message: proto.IMessage): proto.IContextInfo | undefined {
  return (
    message.extendedTextMessage?.contextInfo ??
    message.imageMessage?.contextInfo ??
    message.videoMessage?.contextInfo ??
    message.audioMessage?.contextInfo ??
    message.documentMessage?.contextInfo ??
    message.stickerMessage?.contextInfo ??
    undefined
  );
}

export function extractQuotedMessage(contextInfo: proto.IContextInfo | undefined): WhatsAppQuotedMessage | undefined {
  const providerMessageId = contextInfo?.stanzaId;
  if (!providerMessageId) return undefined;

  const quotedMessage = contextInfo?.quotedMessage;
  return {
    providerMessageId,
    participantJid: contextInfo?.participant ?? null,
    text: quotedMessage ? (extractTextFromMessage(quotedMessage) ?? "") : "",
  };
}

/**
 * Strip the bot's @mention text from a message. WhatsApp renders mentions as
 * @DisplayName in the text. We remove the first @-prefixed token that looks
 * like a bot mention so the agent sees a clean message.
 */
export function stripBotMention(text: string, botName?: string | null): string {
  if (botName) {
    // Try exact match first: @BotName (possibly with unicode zero-width chars)
    const escaped = botName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const namePattern = new RegExp(`@[\\u200B-\\u200F\\uFEFF]*${escaped}\\b`, "i");
    const stripped = text.replace(namePattern, "").trim();
    if (stripped !== text) return stripped.replace(/\s{2,}/g, " ");
  }
  // Fallback: strip the first @mention token (WhatsApp inserts mention at the position)
  return text
    .replace(/@[\u200B-\u200F\uFEFF]*\S+/, "")
    .trim()
    .replace(/\s{2,}/g, " ");
}
