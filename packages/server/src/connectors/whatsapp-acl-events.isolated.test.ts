import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/schema";
import { createWhatsAppGroupAclChangeHandler } from "./whatsapp-salience";

function fakeDb(options: { blockConfig?: boolean } = {}) {
  const queries: string[] = [];
  let releaseConfig!: () => void;
  let configStarted!: () => void;
  const configGate = new Promise<void>((resolve) => {
    releaseConfig = resolve;
  });
  const configEntered = new Promise<void>((resolve) => {
    configStarted = resolve;
  });
  const db = {
    selectFrom(table: string) {
      queries.push(table);
      const builder = {
        select: () => builder,
        where: () => builder,
        execute: async () => [],
        executeTakeFirst: async () => {
          if (table !== "connector_configs") return undefined;
          configStarted();
          if (options.blockConfig) await configGate;
          return { id: "wa-config" };
        },
      };
      return builder;
    },
  } as unknown as Kysely<DB>;
  return { db, queries, configEntered, releaseConfig };
}

describe("WhatsApp ACL participant change handler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("trailing-debounces participant changes", async () => {
    vi.useFakeTimers();
    const { db, queries } = fakeDb();
    const handler = createWhatsAppGroupAclChangeHandler({
      db,
      logger: { info: vi.fn(), warn: vi.fn() } as never,
    });

    handler.onGroupParticipantsChanged();
    handler.onGroupParticipantsChanged();
    await vi.advanceTimersByTimeAsync(250);
    await handler.stop();

    expect(queries.filter((table) => table === "connector_configs")).toHaveLength(1);
  });

  it("stop waits for an in-flight reconcile", async () => {
    vi.useFakeTimers();
    const { db, configEntered, releaseConfig } = fakeDb({ blockConfig: true });
    const handler = createWhatsAppGroupAclChangeHandler({
      db,
      logger: { info: vi.fn(), warn: vi.fn() } as never,
    });

    handler.onGroupParticipantsChanged();
    await vi.advanceTimersByTimeAsync(250);
    await configEntered;
    let stopped = false;
    const stopping = handler.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    releaseConfig();
    await stopping;
    expect(stopped).toBe(true);
  });
});
