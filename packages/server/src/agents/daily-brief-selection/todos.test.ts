import { describe, expect, it } from "vitest";
import { type TodoTaskRow, bucketTodoTasks, buildStaleDigestNotes, overdueDaysAt } from "./todos";

const WINDOW_END = "2026-07-29T00:00:00.000Z";
const WINDOW_END_MS = Date.parse(WINDOW_END);
const DAY_MS = 24 * 60 * 60 * 1000;

function isoDaysAgo(days: number): string {
  return new Date(WINDOW_END_MS - days * DAY_MS).toISOString();
}

function task(overrides: Partial<TodoTaskRow> & { id: string }): TodoTaskRow {
  return {
    title: overrides.id,
    status: "open",
    priority: null,
    dueAt: null,
    provenance: "structural",
    parentEntityId: null,
    parentName: null,
    assigneeEntityId: null,
    updatedAt: isoDaysAgo(0),
    latestEvidenceAt: null,
    moved: false,
    ...overrides,
  };
}

describe("bucketTodoTasks: bucket ordering", () => {
  it("orders moved > overdue<=14d > high-priority-recent > recent backlog", () => {
    const moved = task({ id: "moved", moved: true, updatedAt: isoDaysAgo(0) });
    const overdue = task({ id: "overdue", dueAt: isoDaysAgo(5), updatedAt: isoDaysAgo(5) });
    const highPriority = task({ id: "high-pri", priority: "high", updatedAt: isoDaysAgo(3) });
    const backlog = task({ id: "backlog", updatedAt: isoDaysAgo(3) });

    const result = bucketTodoTasks({
      rows: [backlog, highPriority, overdue, moved],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });

    expect(result.selected.map((entry) => entry.row.id)).toEqual(["moved", "overdue", "high-pri", "backlog"]);
    expect(result.selected.map((entry) => entry.bucket)).toEqual([
      "moved",
      "overdue_recent",
      "high_priority",
      "backlog",
    ]);
  });
});

describe("bucketTodoTasks: claims-expire at the 14-day boundary", () => {
  it("keeps an overdue task exactly 14 days overdue in overdue_recent", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", dueAt: isoDaysAgo(14) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].bucket).toBe("overdue_recent");
    expect(result.staleCounts.overdue).toBe(0);
  });

  it("collapses an overdue task 15 days overdue into the stale digest", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", dueAt: isoDaysAgo(15) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(0);
    expect(result.staleCounts.overdue).toBe(1);
  });

  it("keeps a high-priority task with a signal exactly 14 days old", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", priority: "urgent", updatedAt: isoDaysAgo(14) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].bucket).toBe("high_priority");
    expect(result.staleCounts.highPriority).toBe(0);
  });

  it("collapses a high-priority task with a signal 15 days old into the stale digest", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", priority: "urgent", updatedAt: isoDaysAgo(15) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(0);
    expect(result.staleCounts.highPriority).toBe(1);
  });

  it("keeps a signal-less backlog task with activity exactly 14 days old", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", updatedAt: isoDaysAgo(14) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].bucket).toBe("backlog");
    expect(result.staleCounts.backlog).toBe(0);
  });

  it("collapses a backlog task with activity 15 days old into the stale digest", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", updatedAt: isoDaysAgo(15) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(0);
    expect(result.staleCounts.backlog).toBe(1);
  });

  /** updated_at is fresh (bulk re-extraction stamp) but the real evidence is stale. */
  it("uses the latest task-evidence date over updated_at for signal age", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "t", updatedAt: isoDaysAgo(0), latestEvidenceAt: isoDaysAgo(15) })],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(0);
    expect(result.staleCounts.backlog).toBe(1);
  });
});

describe("bucketTodoTasks: cap and dedupe", () => {
  it("caps the selected list even when more tasks qualify", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "a", moved: true }), task({ id: "b", moved: true }), task({ id: "c", moved: true })],
      cap: 2,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(2);
  });

  it("collapses near-duplicate titles by normalized title, keeping the higher-ranked row", () => {
    const result = bucketTodoTasks({
      rows: [
        task({ id: "dup-a", title: "Follow up with the customer", dueAt: isoDaysAgo(1) }),
        task({ id: "dup-b", title: "follow up with customer.", dueAt: isoDaysAgo(2) }),
      ],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].row.id).toBe("dup-a");
  });

  /**
   * Sorting by due date before dedupe would let this stale, overdue twin
   * (which has a due date, so it sorts ahead of the no-due-date moved row)
   * win the normalized-title slot and discard the moved signal entirely.
   * Bucket priority must decide the winner instead.
   */
  it("keeps a fresh moved task over a same-title stale task that has a later due date", () => {
    const result = bucketTodoTasks({
      rows: [
        task({ id: "stale-twin", title: "renew contract", dueAt: isoDaysAgo(20), updatedAt: isoDaysAgo(20) }),
        task({ id: "moved-twin", title: "Renew contract", moved: true, dueAt: null, updatedAt: isoDaysAgo(0) }),
      ],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected.map((entry) => entry.row.id)).toEqual(["moved-twin"]);
    expect(result.selected[0].bucket).toBe("moved");
    expect(result.staleCounts).toEqual({ overdue: 0, highPriority: 0, backlog: 0 });
  });

  it("picks a deterministic single survivor between two same-title rows in the same bucket", () => {
    const result = bucketTodoTasks({
      rows: [
        task({ id: "backlog-old", title: "Ping vendor", updatedAt: isoDaysAgo(3) }),
        task({ id: "backlog-new", title: "ping vendor", updatedAt: isoDaysAgo(1) }),
      ],
      cap: 10,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0].row.id).toBe("backlog-new");
    expect(result.selected[0].bucket).toBe("backlog");
  });
});

describe("bucketTodoTasks: post-window updated_at is not a signal", () => {
  /**
   * updated_at is destructive: an edit after windowEnd overwrites whatever
   * the in-window value was, so it cannot prove in-window freshness. It
   * falls to the stale digest instead of jumping into backlog - claims must
   * be earned inside the window. In-window evidence still wins normally.
   */
  it("treats a post-window updatedAt as stale, never as fresh backlog", () => {
    const result = bucketTodoTasks({
      rows: [task({ id: "edited-late", updatedAt: new Date(WINDOW_END_MS + 60 * 60 * 1000).toISOString() })],
      cap: 5,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });

    expect(result.selected).toHaveLength(0);
    expect(result.staleCounts.backlog).toBe(1);
  });

  it("still admits the task when it has in-window evidence alongside a post-window edit", () => {
    const result = bucketTodoTasks({
      rows: [
        task({
          id: "edited-late",
          updatedAt: new Date(WINDOW_END_MS + 60 * 60 * 1000).toISOString(),
          latestEvidenceAt: isoDaysAgo(1),
        }),
      ],
      cap: 5,
      windowEnd: WINDOW_END,
      timezone: "UTC",
    });

    expect(result.selected.map((entry) => entry.bucket)).toEqual(["backlog"]);
  });
});

describe("overdueDaysAt: date-only deadlines", () => {
  it("keeps a date-only deadline actionable through its due day", () => {
    expect(overdueDaysAt("2026-07-29", Date.parse("2026-07-29T08:00:00.000Z"), "UTC")).toBeNull();
  });

  it("marks a date-only deadline overdue the morning after its due day", () => {
    expect(overdueDaysAt("2026-07-28", Date.parse("2026-07-29T08:00:00.000Z"), "UTC")).toBe(0);
  });

  it("compares a timestamped deadline as-is", () => {
    expect(overdueDaysAt("2026-07-29T06:00:00.000Z", Date.parse("2026-07-29T08:00:00.000Z"), "UTC")).toBe(0);
  });

  it("returns null for a missing or unparseable due date", () => {
    expect(overdueDaysAt(null, WINDOW_END_MS, "UTC")).toBeNull();
    expect(overdueDaysAt("not-a-date", WINDOW_END_MS, "UTC")).toBeNull();
  });
});

describe("buildStaleDigestNotes", () => {
  it("emits no notes when every stale count is zero", () => {
    expect(buildStaleDigestNotes({ overdue: 0, highPriority: 0, backlog: 0 })).toEqual([]);
  });

  it("emits one note per non-zero stale class", () => {
    const notes = buildStaleDigestNotes({ overdue: 2, highPriority: 0, backlog: 3 });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain("2 commitment(s)");
    expect(notes[1]).toContain("3 open item(s)");
  });
});
