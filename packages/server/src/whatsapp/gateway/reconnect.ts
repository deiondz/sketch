import { DisconnectReason } from "@whiskeysockets/baileys";

/**
 * Gateway reconnect backoff.
 *
 * This used to return a flat 3000–3750ms with no growth at all, so gateway mode reproduced the
 * canvas-ai retry storm roughly ten times faster than the in-process path that actually caused it.
 * It now grows on the same curve as the in-process loop, and quarantine still applies on top —
 * the pause lives on the shared lease row, so it survives a child respawn.
 */
const GATEWAY_BASE_MS = 3_000;
const GATEWAY_MAX_MS = 300_000;
const GATEWAY_FACTOR = 1.8;
const GATEWAY_JITTER = 0.25;

export function whatsappGatewayReconnectDelayMs(
  statusCode: number | undefined,
  attempt = 1,
  random: () => number = Math.random,
): number {
  /** Protocol-mandated restart. Routine, and must never inherit the long backoff. */
  if (statusCode === DisconnectReason.restartRequired) return 1_000;
  const exponent = Math.max(0, attempt - 1);
  const base = Math.min(GATEWAY_BASE_MS * GATEWAY_FACTOR ** exponent, GATEWAY_MAX_MS);
  return Math.floor(base + base * GATEWAY_JITTER * random());
}
