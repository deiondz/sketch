import { describe, expect, it } from "vitest";
import { computeRouteScopeKey } from "./summariser-config";

describe("computeRouteScopeKey", () => {
  it("keys a single-source route on the source itself", async () => {
    await expect(computeRouteScopeKey(["whatsapp:group:AAA@g.us"])).resolves.toBe("whatsapp:group:AAA@g.us");
    await expect(computeRouteScopeKey([])).resolves.toBeNull();
  });

  it("hashes combined routes independent of source order (mirrors the server sort)", async () => {
    const ordered = await computeRouteScopeKey(["slack:channel:A", "slack:channel:B"]);
    const reversed = await computeRouteScopeKey(["slack:channel:B", "slack:channel:A"]);

    expect(ordered).toBe(reversed);
    expect(ordered).toMatch(/^route:[0-9a-f]{12}$/);
  });
});
