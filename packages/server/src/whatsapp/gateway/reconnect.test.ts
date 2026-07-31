import { DisconnectReason } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import { whatsappGatewayReconnectDelayMs } from "./reconnect";

describe("WhatsApp gateway reconnect policy", () => {
  it("keeps restart-required on its fast path regardless of attempt count", () => {
    expect(whatsappGatewayReconnectDelayMs(DisconnectReason.restartRequired, 1, () => 0.9)).toBe(1_000);
    expect(whatsappGatewayReconnectDelayMs(DisconnectReason.restartRequired, 20, () => 0.9)).toBe(1_000);
  });

  it("starts at three seconds with bounded jitter", () => {
    expect(whatsappGatewayReconnectDelayMs(500, 1, () => 0)).toBe(3_000);
    expect(whatsappGatewayReconnectDelayMs(undefined, 1, () => 1)).toBe(3_750);
  });

  /** The old policy was flat, so gateway mode reproduced the incident faster than in-process did. */
  it("grows with consecutive attempts instead of staying flat", () => {
    const first = whatsappGatewayReconnectDelayMs(500, 1, () => 0);
    const third = whatsappGatewayReconnectDelayMs(500, 3, () => 0);
    const tenth = whatsappGatewayReconnectDelayMs(500, 10, () => 0);

    expect(third).toBeGreaterThan(first);
    expect(tenth).toBeGreaterThan(third);
  });

  it("caps at five minutes rather than growing without bound", () => {
    expect(whatsappGatewayReconnectDelayMs(500, 100, () => 0)).toBe(300_000);
    expect(whatsappGatewayReconnectDelayMs(500, 100, () => 1)).toBe(375_000);
  });

  it("defaults to the first attempt when no attempt is supplied", () => {
    expect(whatsappGatewayReconnectDelayMs(500, undefined, () => 0)).toBe(3_000);
  });
});
