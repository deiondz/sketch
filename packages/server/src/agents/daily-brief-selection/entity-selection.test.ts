import { describe, expect, it } from "vitest";
import { buildOrgActiveNote, selectEntities } from "./entity-selection";
import type { EntityActivity, EvidenceFile } from "./evidence";
import type { CarriedEntity } from "./types";

const WINDOW_START_MS = Date.parse("2026-07-28T00:00:00.000Z");
const WINDOW_END_MS = Date.parse("2026-07-29T00:00:00.000Z");

const noAffinity = () => ({ personallyTouched: false, signals: [], touchedFileCount: 0 });

function evidenceFile(fileId: string, source: string, hoursIntoWindow: number): EvidenceFile {
  return { fileId, activityMs: WINDOW_START_MS + hoursIntoWindow * 60 * 60 * 1000, source, fileType: null };
}

function activity(input: {
  entityId: string;
  name?: string;
  evidenceFiles?: EvidenceFile[];
  mentionCountInWindow?: number;
  latestActivityMs?: number;
  latestInWindowMs?: number | null;
}): EntityActivity {
  const evidenceFiles = input.evidenceFiles ?? [];
  return {
    entityId: input.entityId,
    name: input.name ?? input.entityId,
    sourceType: "company",
    subtype: null,
    status: "active",
    hotness: 0,
    latestActivityMs: input.latestActivityMs ?? WINDOW_END_MS,
    latestInWindowMs: input.latestInWindowMs === undefined ? WINDOW_END_MS : input.latestInWindowMs,
    mentionCountInWindow: input.mentionCountInWindow ?? evidenceFiles.length,
    mentionCountEvidenceWindow: evidenceFiles.length,
    evidenceFiles,
  };
}

describe("selectEntities: per-file fan-out cap", () => {
  it("suppresses a lower-scoring entity whose only in-window file was already claimed", () => {
    const sharedFile = evidenceFile("file-1", "gmail", 1);
    const winner = activity({
      entityId: "ent-winner",
      evidenceFiles: [sharedFile, evidenceFile("file-2", "gmail", 1)],
    });
    const loser = activity({ entityId: "ent-loser", evidenceFiles: [sharedFile] });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [winner, loser],
      carried: new Map(),
      cap: 10,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items.map((item) => item.activity.entityId)).toEqual(["ent-winner"]);
    expect(result.suppressed).toContainEqual(expect.objectContaining({ entityId: "ent-loser", stage: "fanout_cap" }));
  });

  it("admits a candidate that shares one file but has another unclaimed file", () => {
    const sharedFile = evidenceFile("file-1", "gmail", 1);
    const winner = activity({
      entityId: "ent-winner",
      evidenceFiles: [sharedFile, evidenceFile("file-2", "gmail", 1)],
    });
    const survivor = activity({
      entityId: "ent-survivor",
      evidenceFiles: [sharedFile, evidenceFile("file-3", "gmail", 1)],
    });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [winner, survivor],
      carried: new Map(),
      cap: 10,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items.map((item) => item.activity.entityId).sort()).toEqual(["ent-survivor", "ent-winner"]);
  });
});

describe("selectEntities: cap as ceiling", () => {
  it("never pads a section below the cap with lower-ranked candidates", () => {
    const a = activity({ entityId: "ent-a", evidenceFiles: [evidenceFile("file-a", "gmail", 1)] });
    const b = activity({ entityId: "ent-b", evidenceFiles: [evidenceFile("file-b", "gmail", 1)] });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [a, b],
      carried: new Map(),
      cap: 1,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items).toHaveLength(1);
    expect(result.suppressed).toContainEqual(expect.objectContaining({ stage: "over_cap" }));
  });

  it("leaves the section short rather than padding when nothing clears the evidence floor", () => {
    const noEvidence = activity({ entityId: "ent-quiet", evidenceFiles: [] });

    const result = selectEntities({
      sectionKey: "active_projects",
      activities: [noEvidence],
      carried: new Map(),
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items).toHaveLength(0);
  });
});

describe("selectEntities: carry expiry", () => {
  it("carries an entity one extra day when it was not carried before", () => {
    const carried = new Map<string, CarriedEntity>([["ent-quiet", { carryAgeDays: 0, label: "warm" }]]);
    const noNewActivity = activity({ entityId: "ent-quiet", evidenceFiles: [], latestInWindowMs: null });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [noNewActivity],
      carried,
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].reason).toBe("carried_no_change");
    expect(result.items[0].carryAgeDays).toBe(1);
  });

  it("drops an entity once it has already been carried for the max extra day", () => {
    const carried = new Map<string, CarriedEntity>([["ent-quiet", { carryAgeDays: 1, label: "warm" }]]);
    const noNewActivity = activity({ entityId: "ent-quiet", evidenceFiles: [], latestInWindowMs: null });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [noNewActivity],
      carried,
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items).toHaveLength(0);
    expect(result.suppressed).toContainEqual(
      expect.objectContaining({ entityId: "ent-quiet", stage: "carry_expired" }),
    );
  });
});

describe("selectEntities: org-tier gating", () => {
  it("moves entities with in-window evidence but no personal link into orgActive, not items", () => {
    const orgOnly = activity({ entityId: "ent-org", evidenceFiles: [evidenceFile("file-org", "gmail", 1)] });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [orgOnly],
      carried: new Map(),
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
      requirePersonalTier: true,
    });

    expect(result.items).toHaveLength(0);
    expect(result.orgActive).toEqual([{ name: "ent-org", fileCount: 1 }]);
  });

  it("admits an entity under requirePersonalTier when the reader has a corroborated prior", () => {
    const orgOnly = activity({ entityId: "ent-org", evidenceFiles: [evidenceFile("file-org", "gmail", 1)] });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [orgOnly],
      carried: new Map(),
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: () => ({ personallyTouched: false, signals: [], touchedFileCount: 0, priorMultiplier: 1.5 }),
      requirePersonalTier: true,
    });

    expect(result.items).toHaveLength(1);
    expect(result.orgActive).toHaveLength(0);
  });

  it("names the org-active entities in the note, and returns null when there are none", () => {
    expect(
      buildOrgActiveNote([
        { name: "Oliverwyman", fileCount: 4 },
        { name: "Sketch", fileCount: 2 },
      ]),
    ).toBe("Also active this week, not linked to you: Oliverwyman (4 file(s)), Sketch (2 file(s)).");
    expect(buildOrgActiveNote([])).toBeNull();
  });

  it("caps the named entities at 5 and folds the remainder into a +N more suffix", () => {
    const orgActive = Array.from({ length: 7 }, (_, i) => ({ name: `Entity ${i}`, fileCount: 1 }));

    const note = buildOrgActiveNote(orgActive);

    expect(note).toBe(
      "Also active this week, not linked to you: Entity 0 (1 file(s)), Entity 1 (1 file(s)), Entity 2 (1 file(s)), Entity 3 (1 file(s)), Entity 4 (1 file(s)), +2 more.",
    );
  });
});

describe("selectEntities: score tie-breaks", () => {
  it("breaks an equal score by latest activity, then by entity id", () => {
    const olderButAlpha = activity({
      entityId: "aaa-entity",
      evidenceFiles: [evidenceFile("file-a", "gmail", 1)],
      latestActivityMs: WINDOW_START_MS + 1 * 60 * 60 * 1000,
      latestInWindowMs: WINDOW_START_MS + 1 * 60 * 60 * 1000,
    });
    const newerZulu = activity({
      entityId: "zzz-entity",
      evidenceFiles: [evidenceFile("file-b", "gmail", 1)],
      latestActivityMs: WINDOW_START_MS + 5 * 60 * 60 * 1000,
      latestInWindowMs: WINDOW_START_MS + 5 * 60 * 60 * 1000,
    });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [olderButAlpha, newerZulu],
      carried: new Map(),
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items.map((item) => item.activity.entityId)).toEqual(["zzz-entity", "aaa-entity"]);
  });

  it("breaks a fully-equal score and activity tie by entity id ascending", () => {
    const b = activity({ entityId: "ent-b", evidenceFiles: [evidenceFile("file-b", "gmail", 1)] });
    const a = activity({ entityId: "ent-a", evidenceFiles: [evidenceFile("file-a", "gmail", 1)] });

    const result = selectEntities({
      sectionKey: "customer_updates",
      activities: [b, a],
      carried: new Map(),
      cap: 5,
      windowStartMs: WINDOW_START_MS,
      windowEndMs: WINDOW_END_MS,
      affinityFor: noAffinity,
    });

    expect(result.items.map((item) => item.activity.entityId)).toEqual(["ent-a", "ent-b"]);
  });
});
