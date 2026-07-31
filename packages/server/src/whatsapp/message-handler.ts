/**
 * Final message delivery helper for WhatsApp.
 *
 * In groups, the first message quotes the original mention message.
 */
import type { WhatsAppInboundMessage, WhatsAppSendResult, WhatsAppTarget } from "./provider";
import type { WhatsAppRuntime } from "./runtime";

/**
 * Thrown rather than returning null when the target is unreachable.
 *
 * This site used to swallow an unreachable target and report success. That was survivable only
 * because the old sensor lied in the other direction — it claimed connected during an outage, so
 * the send was attempted and threw, which at least surfaced "Agent run failed" and a failure
 * reaction. With honest per-target state the same `return null` would turn a visible failure into
 * a silent drop: no message sent, no error, run reported successful.
 */
export class WhatsAppNotDeliverableError extends Error {
  constructor(target: WhatsAppTarget) {
    super(
      target.kind === "group"
        ? `WhatsApp group ${target.groupId} is not reachable`
        : `WhatsApp DM to ${target.phoneE164} is not reachable`,
    );
    this.name = "WhatsAppNotDeliverableError";
  }
}

export function createWhatsAppMessageHandler(
  whatsapp: WhatsAppRuntime,
  target: WhatsAppTarget,
  quotedMessage?: WhatsAppInboundMessage,
): (text: string) => Promise<WhatsAppSendResult | null> {
  let isFirstMessage = true;
  return async (text: string) => {
    if (!whatsapp.isDeliverable(target)) throw new WhatsAppNotDeliverableError(target);
    let sent: WhatsAppSendResult | null;
    if (isFirstMessage && quotedMessage) {
      sent = await whatsapp.sendText(target, text, { quotedMessage });
      isFirstMessage = false;
    } else {
      sent = await whatsapp.sendText(target, text);
      isFirstMessage = false;
    }
    return sent;
  };
}
