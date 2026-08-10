import type { BrowseResult } from "@/lib/api";
import { describe, expect, it } from "vitest";
import { buildScopeFromSelection, computeSelectedFromScope } from "./scope-picker";

const groups: BrowseResult = {
  type: "flat",
  items: [
    { id: "shown-on@g.us", name: "Shown on" },
    { id: "shown-off@g.us", name: "Shown off" },
  ],
};

describe("flat scope shapes", () => {
  it("reads true entries from a map-shaped scope", () => {
    const selected = computeSelectedFromScope(
      groups,
      {
        groupIndexing: {
          "shown-on@g.us": true,
          "shown-off@g.us": false,
          "not-displayed@g.us": true,
        },
      },
      "groupIndexing",
      "map",
    );

    expect([...selected]).toEqual(["shown-on@g.us"]);
  });

  it("writes a boolean map containing only displayed items", () => {
    expect(buildScopeFromSelection(groups, new Set(["shown-on@g.us"]), "groupIndexing", "map")).toEqual({
      groupIndexing: {
        "shown-on@g.us": true,
        "shown-off@g.us": false,
      },
    });
  });
});
