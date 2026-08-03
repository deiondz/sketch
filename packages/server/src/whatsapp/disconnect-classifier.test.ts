import { DisconnectReason } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import {
  SUSPECT_FAILURE_THRESHOLD,
  TRANSIENT_FAILURE_THRESHOLD,
  classifyWhatsAppDisconnect,
  countsAsFailure,
  shouldQuarantine,
} from "./disconnect-classifier";

describe("classifyWhatsAppDisconnect", () => {
  it("treats only a real logout as terminal", () => {
    expect(classifyWhatsAppDisconnect({ statusCode: DisconnectReason.loggedOut })).toBe("terminal");
    expect(classifyWhatsAppDisconnect({ statusCode: 405 })).not.toBe("terminal");
    expect(classifyWhatsAppDisconnect({ statusCode: 403 })).not.toBe("terminal");
  });

  /** A logout arriving during a self-inflicted close is still a logout; invalid creds must not persist. */
  it("keeps a logout terminal even when the close was intentional", () => {
    expect(classifyWhatsAppDisconnect({ statusCode: DisconnectReason.loggedOut, intentional: true })).toBe("terminal");
  });

  it("marks a deliberate close intentional so a quiet tenant cannot drift into quarantine", () => {
    expect(classifyWhatsAppDisconnect({ statusCode: undefined, intentional: true })).toBe("intentional");
    expect(countsAsFailure("intentional")).toBe(false);
  });

  it("keeps restart-required on its own fast path", () => {
    expect(classifyWhatsAppDisconnect({ statusCode: DisconnectReason.restartRequired })).toBe("fast");
    expect(countsAsFailure("fast")).toBe(false);
  });

  it("treats refusals and takeovers as suspect", () => {
    for (const statusCode of [403, 405, DisconnectReason.connectionReplaced, DisconnectReason.badSession, 411]) {
      expect(classifyWhatsAppDisconnect({ statusCode })).toBe("suspect");
    }
  });

  it("treats an unattributed close without a status code as transient", () => {
    expect(classifyWhatsAppDisconnect({ statusCode: undefined })).toBe("transient");
  });
});

describe("shouldQuarantine", () => {
  /**
   * The plan's sharpest case: a single 440 is most likely our own watchdog close racing a
   * reconnect, so quarantining on one would put a healthy tenant into a multi-hour outage.
   */
  it("never quarantines on a first occurrence", () => {
    expect(shouldQuarantine("suspect", 1)).toBe(false);
    expect(shouldQuarantine("transient", 1)).toBe(false);
  });

  /**
   * Pinned to literals on purpose. Every other assertion here is written in terms of the constants,
   * so a drift in either number would sail through green — and these two numbers are the whole
   * difference between a bounded outage and the multi-hour retry storm this branch exists to end.
   * Changing them should mean editing this line, deliberately, in review.
   */
  it("holds the thresholds the plan specified", () => {
    expect(SUSPECT_FAILURE_THRESHOLD).toBe(3);
    expect(TRANSIENT_FAILURE_THRESHOLD).toBe(8);
  });

  it("quarantines suspect closes sooner than transient ones", () => {
    expect(shouldQuarantine("suspect", SUSPECT_FAILURE_THRESHOLD)).toBe(true);
    expect(shouldQuarantine("transient", SUSPECT_FAILURE_THRESHOLD)).toBe(false);
    expect(shouldQuarantine("transient", TRANSIENT_FAILURE_THRESHOLD)).toBe(true);
    expect(SUSPECT_FAILURE_THRESHOLD).toBeLessThan(TRANSIENT_FAILURE_THRESHOLD);
  });

  it("never quarantines classes that are not failures", () => {
    expect(shouldQuarantine("intentional", 99)).toBe(false);
    expect(shouldQuarantine("fast", 99)).toBe(false);
    expect(shouldQuarantine("terminal", 99)).toBe(false);
  });
});
