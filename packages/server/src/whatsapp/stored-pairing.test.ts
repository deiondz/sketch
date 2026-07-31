import { BufferJSON } from "@whiskeysockets/baileys";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import type { Logger } from "../logger";
import { createTestDb } from "../test-utils";
import { readStoredPairing } from "./auth-store";
import { isWhatsAppPaired } from "./facade-contract";

let db: Kysely<DB>;

beforeEach(async () => {
  db = await createTestDb();
});

afterEach(async () => {
  await db.destroy();
});

async function seedCreds(creds: unknown): Promise<void> {
  await db
    .insertInto("whatsapp_creds")
    .values({ id: "default", creds: JSON.stringify(creds, BufferJSON.replacer) })
    .execute();
}

describe("readStoredPairing", () => {
  it("reports unpaired when no credential row exists", async () => {
    expect(await readStoredPairing(db)).toEqual({ paired: false, phoneNumber: null, lid: null });
  });

  it("reports paired with the identity from persisted credentials", async () => {
    await seedCreds({ me: { id: "919876543210:12@s.whatsapp.net", lid: "86702773280883@lid" } });

    expect(await readStoredPairing(db)).toEqual({
      paired: true,
      phoneNumber: "+919876543210",
      lid: "86702773280883@lid",
    });
  });

  it("reports paired even when credentials carry no identity yet", async () => {
    await seedCreds({ registrationId: 42 });

    expect(await readStoredPairing(db)).toEqual({ paired: true, phoneNumber: null, lid: null });
  });

  it("treats an unparseable credential row as paired rather than absent", async () => {
    await db.insertInto("whatsapp_creds").values({ id: "default", creds: "{not json" }).execute();
    const warn = vi.fn();
    const logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;

    const result = await readStoredPairing(db, logger);

    expect(result.paired).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it("reports unpaired again once credentials are deleted", async () => {
    await seedCreds({ me: { id: "919876543210:12@s.whatsapp.net" } });
    await db.deleteFrom("whatsapp_creds").execute();

    expect((await readStoredPairing(db)).paired).toBe(false);
  });
});

describe("isWhatsAppPaired", () => {
  it("uses the explicit paired field when the facade reports one", () => {
    expect(isWhatsAppPaired({ connected: false, paired: true })).toBe(true);
    expect(isWhatsAppPaired({ connected: true, paired: false })).toBe(false);
  });

  it("falls back to connected for a gateway predating the field", () => {
    expect(isWhatsAppPaired({ connected: true })).toBe(true);
    expect(isWhatsAppPaired({ connected: false })).toBe(false);
  });

  it("reports unpaired when there is no status at all", () => {
    expect(isWhatsAppPaired(undefined)).toBe(false);
  });
});
