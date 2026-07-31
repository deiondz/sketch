import { DisconnectReason } from "@whiskeysockets/baileys";

/**
 * How a socket close should be treated by the reconnect loop.
 *
 * - `terminal` — credentials are genuinely invalid. Clear them and stop. Only 401 qualifies.
 * - `fast` — a protocol-mandated reconnect. Must keep its short delay and never inherit backoff.
 * - `intentional` — we closed the socket ourselves. Never counts as a failure.
 * - `suspect` — WhatsApp refused or replaced us. Counts toward quarantine on a low threshold.
 * - `transient` — everything else. Counts toward quarantine on the ordinary threshold.
 */
export type WhatsAppDisconnectClass = "terminal" | "fast" | "intentional" | "suspect" | "transient";

/**
 * A single occurrence must never quarantine.
 *
 * 440 `connectionReplaced` is the sharp case: the most likely cause is our own watchdog close
 * racing a reconnect, so treating one as proof of a hostile takeover would put a healthy tenant
 * into a multi-hour outage. Suspect closes get a lower threshold than transient ones, not an
 * immediate one.
 */
export const SUSPECT_FAILURE_THRESHOLD = 3;
export const TRANSIENT_FAILURE_THRESHOLD = 8;

const SUSPECT_STATUS_CODES = new Set<number>([
  403,
  405,
  DisconnectReason.connectionReplaced,
  DisconnectReason.badSession,
  DisconnectReason.multideviceMismatch,
]);

export interface ClassifyParams {
  statusCode: number | undefined;
  /** True when this bot closed the socket on purpose, e.g. the idle watchdog. */
  intentional?: boolean;
}

export function classifyWhatsAppDisconnect(params: ClassifyParams): WhatsAppDisconnectClass {
  if (params.statusCode === DisconnectReason.loggedOut) return "terminal";
  /**
   * Checked after `loggedOut`: a real logout during a self-inflicted close is still a logout, and
   * treating it as intentional would leave invalid credentials on disk.
   */
  if (params.intentional) return "intentional";
  if (params.statusCode === DisconnectReason.restartRequired) return "fast";
  if (params.statusCode !== undefined && SUSPECT_STATUS_CODES.has(params.statusCode)) return "suspect";
  /**
   * `undefined` lands here. It is the most common close in practice — the watchdog's own close
   * carries no status code — but only the call site knows whether it was deliberate, so an
   * unattributed one is treated as an ordinary transient failure rather than ignored.
   */
  return "transient";
}

/** Whether a class's consecutive-failure count has earned a quarantine. */
export function shouldQuarantine(disconnectClass: WhatsAppDisconnectClass, consecutiveFailures: number): boolean {
  if (disconnectClass === "suspect") return consecutiveFailures >= SUSPECT_FAILURE_THRESHOLD;
  if (disconnectClass === "transient") return consecutiveFailures >= TRANSIENT_FAILURE_THRESHOLD;
  return false;
}

/** Whether a close should advance the consecutive-failure counter at all. */
export function countsAsFailure(disconnectClass: WhatsAppDisconnectClass): boolean {
  return disconnectClass === "suspect" || disconnectClass === "transient";
}
