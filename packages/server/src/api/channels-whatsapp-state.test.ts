import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "../auth/password";
import { createSettingsRepository } from "../db/repositories/settings";
import { createUserRepository } from "../db/repositories/users";
import type { DB } from "../db/schema";
import { createApp } from "../http";
import { createTestConfig, createTestDb, createTestLogger } from "../test-utils";
import type { WhatsAppSocketFacade } from "../whatsapp/facade-contract";

const ADMIN_EMAIL = "admin@test.com";
const PASSWORD = "testpassword123";

const config = createTestConfig();
const logger = createTestLogger();

async function seedAdmin(db: Kysely<DB>) {
  const settings = createSettingsRepository(db);
  const users = createUserRepository(db);
  await settings.create();
  await users.create({
    name: "admin",
    email: ADMIN_EMAIL,
    emailVerified: true,
    passwordHash: await hashPassword(PASSWORD),
    authRole: "admin",
  });
  await settings.update({ onboardingCompletedAt: new Date().toISOString() });
}

/**
 * The four states the channels card renders. Before this the derivation had no coverage at all,
 * and reporting "connected" through a dead socket is precisely what kept the 2026-07-29 incident
 * invisible for eight hours.
 */
describe("WhatsApp channel state", () => {
  let db: Kysely<DB>;
  let cookie: string;

  function makeApp(options: { paired: boolean; live: boolean; pausedUntil?: string | null }) {
    const whatsapp = {
      pairing: {
        status: vi.fn(async () => ({
          connected: options.live,
          paired: options.paired,
          phoneNumber: options.paired ? "+15555550100" : null,
        })),
      },
      syncAllGroups: vi.fn().mockResolvedValue({ synced: 0 }),
    } as unknown as WhatsAppSocketFacade;

    return createApp(db, config, {
      logger,
      whatsapp,
      whatsappReconnectState: async () => ({ pausedUntil: options.pausedUntil ?? null }),
    });
  }

  async function readState(app: ReturnType<typeof createApp>): Promise<string | undefined> {
    const res = await app.request("/api/channels/status", { headers: { Cookie: cookie } });
    const body = (await res.json()) as { channels: { platform: string; state?: string }[] };
    return body.channels.find((channel) => channel.platform === "whatsapp")?.state;
  }

  beforeEach(async () => {
    db = await createTestDb();
    await seedAdmin(db);
    const app = makeApp({ paired: false, live: false });
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: PASSWORD }),
    });
    cookie = res.headers.get("set-cookie") ?? "";
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("reports needs-pairing when no number is on file", async () => {
    await expect(readState(makeApp({ paired: false, live: false }))).resolves.toBe("needs-pairing");
  });

  it("reports connected when the socket is live", async () => {
    await expect(readState(makeApp({ paired: true, live: true }))).resolves.toBe("connected");
  });

  /** Paired but not live is recoverable on its own, so the admin is told to do nothing. */
  it("reports reconnecting when a paired socket is down with no pause on file", async () => {
    await expect(readState(makeApp({ paired: true, live: false }))).resolves.toBe("reconnecting");
  });

  it("reports paused while a quarantine is live", async () => {
    const pausedUntil = new Date(Date.now() + 60 * 60_000).toISOString();
    await expect(readState(makeApp({ paired: true, live: false, pausedUntil }))).resolves.toBe("paused");
  });

  /** An expired pause is not a pause — otherwise the card sticks on "paused" after recovery. */
  it("falls back to reconnecting once the pause has expired", async () => {
    const pausedUntil = new Date(Date.now() - 1_000).toISOString();
    await expect(readState(makeApp({ paired: true, live: false, pausedUntil }))).resolves.toBe("reconnecting");
  });

  /** Credentials on file must never read as needs-pairing, however broken the connection is. */
  it("never asks a paired tenant to re-pair while quarantined", async () => {
    const pausedUntil = new Date(Date.now() + 60 * 60_000).toISOString();
    await expect(readState(makeApp({ paired: true, live: false, pausedUntil }))).resolves.not.toBe("needs-pairing");
  });
});
