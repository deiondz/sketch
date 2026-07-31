import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WhatsAppSocketFacade } from "../whatsapp/facade-contract";
import { whatsappRoutes } from "./whatsapp";

function createApp(overrides: {
  connected: boolean;
  paired?: boolean;
  logout?: () => Promise<void>;
  cancel?: () => Promise<void>;
}) {
  const logout = overrides.logout ?? vi.fn().mockResolvedValue(undefined);
  const cancel = overrides.cancel ?? vi.fn().mockResolvedValue(undefined);
  const facade = {
    pairing: {
      status: vi.fn().mockResolvedValue({
        connected: overrides.connected,
        phoneNumber: overrides.connected ? "+10000000000" : null,
        lid: null,
        ...(overrides.paired === undefined ? {} : { paired: overrides.paired }),
      }),
      startQr: vi.fn().mockResolvedValue(undefined),
      cancel,
      logout,
    },
  } as unknown as WhatsAppSocketFacade;

  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("role", "admin");
    await next();
  });
  app.route("/", whatsappRoutes(facade));
  return { app, logout, cancel };
}

describe("GET /api/channels/whatsapp/pair", () => {
  it("stays closed for a paired tenant whose socket is down", async () => {
    const { app } = createApp({ connected: false, paired: true });

    const res = await app.request("/pair");

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("ALREADY_CONNECTED");
  });

  it("opens for a tenant that has never paired", async () => {
    const { app } = createApp({ connected: false, paired: false });

    const res = await app.request("/pair");

    expect(res.status).toBe(200);
  });

  it("falls back to connected when the gateway predates the paired field", async () => {
    const { app } = createApp({ connected: true });

    const res = await app.request("/pair");

    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/channels/whatsapp", () => {
  it("disconnects while the socket is down", async () => {
    const { app, logout } = createApp({ connected: false });

    const res = await app.request("/", { method: "DELETE" });

    expect(res.status).toBe(200);
    expect(logout).toHaveBeenCalledOnce();
  });

  it("disconnects while the socket is up", async () => {
    const { app, logout } = createApp({ connected: true });

    const res = await app.request("/", { method: "DELETE" });

    expect(res.status).toBe(200);
    expect(logout).toHaveBeenCalledOnce();
  });

  it("is idempotent across repeated calls", async () => {
    const { app, logout } = createApp({ connected: false });

    const first = await app.request("/", { method: "DELETE" });
    const second = await app.request("/", { method: "DELETE" });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(logout).toHaveBeenCalledTimes(2);
  });

  it("does not cancel pairing when none is in progress", async () => {
    const { app, cancel } = createApp({ connected: true });

    await app.request("/", { method: "DELETE" });

    expect(cancel).not.toHaveBeenCalled();
  });

  it("still reports success when the socket teardown reports nothing to do", async () => {
    const logout = vi.fn().mockResolvedValue(undefined);
    const { app } = createApp({ connected: false, logout });

    const res = await app.request("/", { method: "DELETE" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });

  it("rejects non-admins", async () => {
    const facade = {
      pairing: {
        status: vi.fn().mockResolvedValue({ connected: true, phoneNumber: null, lid: null }),
        logout: vi.fn().mockResolvedValue(undefined),
        cancel: vi.fn().mockResolvedValue(undefined),
      },
    } as unknown as WhatsAppSocketFacade;
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("role", "member");
      await next();
    });
    app.route("/", whatsappRoutes(facade));

    const res = await app.request("/", { method: "DELETE" });

    expect(res.status).toBe(403);
    expect(facade.pairing.logout).not.toHaveBeenCalled();
  });
});
