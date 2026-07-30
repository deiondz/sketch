import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WhatsAppSocketFacade } from "../whatsapp/facade-contract";
import { whatsappRoutes } from "./whatsapp";

function createApp(overrides: {
  connected: boolean;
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
