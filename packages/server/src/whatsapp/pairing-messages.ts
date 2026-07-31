/**
 * Human-readable pairing failures.
 *
 * Baileys forwards raw stream-error text straight through, so the QR dialog rendered bare strings
 * like "Connection Failure" next to a Try Again button — during the canvas-ai incident that button
 * could not have worked, and using it while WhatsApp is refusing us may extend the refusal.
 */
export interface WhatsAppPairingFailure {
  message: string;
  /** False when retrying cannot help, so the surface can hide its retry affordance. */
  retryable: boolean;
}

export function whatsAppPairingFailure(statusCode: number | undefined, rawMessage: string): WhatsAppPairingFailure {
  if (rawMessage.includes("QR refs")) {
    return { message: "The QR code expired before it was scanned. Start again to get a new one.", retryable: true };
  }
  if (statusCode === 401) {
    return { message: "This WhatsApp account was unlinked. Scan again to reconnect.", retryable: true };
  }
  if (statusCode === 403 || statusCode === 405) {
    return {
      message:
        "WhatsApp is refusing new connections for this number right now. Sketch will keep retrying on its own — try again in an hour or two.",
      retryable: false,
    };
  }
  if (statusCode === 411) {
    return {
      message: "WhatsApp rejected this device pairing. Remove Sketch from your linked devices, then scan again.",
      retryable: true,
    };
  }
  if (statusCode === 440) {
    return { message: "Another session took over this WhatsApp connection. Scan again to reconnect.", retryable: true };
  }
  if (statusCode === 503 || statusCode === 500) {
    return { message: "WhatsApp is temporarily unavailable. Try again shortly.", retryable: true };
  }
  return { message: "WhatsApp could not complete pairing. Try again shortly.", retryable: true };
}
