/**
 * Whether the Baileys connection is in a state an admin should be alerted about.
 *
 * Extracted from bootstrap so it can be tested against a real bot rather than a stubbed boolean.
 * This predicate is what the alert worker calls to decide whether a raised alert is still active,
 * and it silently resolves the alert when the answer is false — so during the 2026-07-29 canvas-ai
 * incident every one of ~770 consecutive failures raised an alert that was discarded immediately.
 */
export interface BaileysDisconnectSources {
  supervisor?: { requiresPairing: boolean; isConnected: boolean } | null;
  bot?: { isPaired(): Promise<boolean>; isConnected: boolean } | null;
}

export async function isBaileysDisconnected(sources: BaileysDisconnectSources): Promise<boolean> {
  if (sources.supervisor) {
    return sources.supervisor.requiresPairing || !sources.supervisor.isConnected;
  }
  if (!sources.bot) return false;
  /**
   * Paired *and* not live. Bare `!isLive` would hold a permanently active disconnected alert for a
   * tenant that is intentionally unpaired and has no session to lose.
   */
  return (await sources.bot.isPaired()) && !sources.bot.isConnected;
}
