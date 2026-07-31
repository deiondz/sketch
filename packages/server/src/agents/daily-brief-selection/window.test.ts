import { describe, expect, it } from "vitest";
import { resolveBriefWindow } from "./window";

const NOW = new Date("2026-07-29T09:00:00.000Z");

describe("resolveBriefWindow", () => {
  it("falls back to a 24h window when there is no previous output", () => {
    const window = resolveBriefWindow(null, NOW);
    expect(window).toEqual({
      start: "2026-07-28T09:00:00.000Z",
      end: "2026-07-29T09:00:00.000Z",
      source: "fallback_24h",
      partial: true,
    });
  });

  it("prefers the generationStartedAt watermark from the raw payload", () => {
    const window = resolveBriefWindow(
      {
        generatedAt: "2026-07-28T10:00:00.000Z",
        rawPayloadJson: JSON.stringify({ generationStartedAt: "2026-07-28T09:55:00.000Z" }),
      },
      NOW,
    );
    expect(window).toEqual({
      start: "2026-07-28T09:55:00.000Z",
      end: "2026-07-29T09:00:00.000Z",
      source: "previous_output_watermark",
      partial: false,
    });
  });

  it("falls back to generated_at when the raw payload has no watermark", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-28T10:00:00.000Z", rawPayloadJson: null }, NOW);
    expect(window).toEqual({
      start: "2026-07-28T10:00:00.000Z",
      end: "2026-07-29T09:00:00.000Z",
      source: "previous_output_generated_at",
      partial: false,
    });
  });

  it("falls back to generated_at when the raw payload is unparseable", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-28T10:00:00.000Z", rawPayloadJson: "{not json" }, NOW);
    expect(window.source).toBe("previous_output_generated_at");
    expect(window.start).toBe("2026-07-28T10:00:00.000Z");
  });

  it("falls back to generated_at when generationStartedAt is not a string", () => {
    const window = resolveBriefWindow(
      { generatedAt: "2026-07-28T10:00:00.000Z", rawPayloadJson: JSON.stringify({ generationStartedAt: 12345 }) },
      NOW,
    );
    expect(window.source).toBe("previous_output_generated_at");
  });

  it("falls back to a 24h window when the anchor is not before windowEnd", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-29T09:00:00.000Z", rawPayloadJson: null }, NOW);
    expect(window).toEqual({
      start: "2026-07-28T09:00:00.000Z",
      end: "2026-07-29T09:00:00.000Z",
      source: "fallback_24h",
      partial: true,
    });
  });

  it("falls back to a 24h window when the anchor is after windowEnd", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-30T09:00:00.000Z", rawPayloadJson: null }, NOW);
    expect(window.source).toBe("fallback_24h");
    expect(window.partial).toBe(true);
  });

  it("clamps windowStart to at most 7 days before windowEnd", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-01T00:00:00.000Z", rawPayloadJson: null }, NOW);
    expect(window).toEqual({
      start: "2026-07-22T09:00:00.000Z",
      end: "2026-07-29T09:00:00.000Z",
      source: "previous_output_generated_at",
      partial: true,
    });
  });

  it("does not clamp an anchor exactly 7 days before windowEnd", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-22T09:00:00.000Z", rawPayloadJson: null }, NOW);
    expect(window.start).toBe("2026-07-22T09:00:00.000Z");
    expect(window.partial).toBe(false);
  });

  it("clamps an anchor one millisecond past the 7-day cap", () => {
    const window = resolveBriefWindow({ generatedAt: "2026-07-22T08:59:59.999Z", rawPayloadJson: null }, NOW);
    expect(window.start).toBe("2026-07-22T09:00:00.000Z");
    expect(window.partial).toBe(true);
  });
});
