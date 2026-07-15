/**
 * E2E test 3 — gating + visibility invariants over REAL task rows.
 *
 * Read-only. Runs against a copy of the dev DB and checks the guarantees that
 * PR #360 (Structured Tasks With Gated Agent Writers) is supposed to hold:
 *
 *   1. Brief/summary file-gate — every minted brief/summary task carries the
 *      file evidence that promoteBriefTask/promoteSummaryTask require.
 *   2. LLM reachability gap — llm-provenance tasks are excluded by
 *      visibleTaskQuery, so they never surface through the parent listing
 *      (the "minted but invisible until task-home" behaviour). Quantified,
 *      not asserted, because it's expected-by-design today.
 *   3. Cross-user isolation — driving the REAL listTasksByParent, no user sees
 *      another user's local brief/summary task unless they are the assignee or
 *      an admin; and creators/assignees DO see their own (no over-restriction).
 *
 * Usage (Node 24, absolute path, no migrations):
 *   export NVM_DIR=~/.nvm; . ~/.nvm/nvm.sh; nvm use 24
 *   SQLITE_PATH=/abs/path/to/sketch-e2e.db \
 *     tsx packages/server/scripts/validate-task-gating-visibility.ts
 */
import type { Selectable } from "kysely";
import type { Config } from "../src/config";
import { createDatabase } from "../src/db";
import { createEntityRepository } from "../src/db/repositories/entities";
import { createTaskRepository } from "../src/db/repositories/tasks";
import { createUserRepository } from "../src/db/repositories/users";
import type { DB, TasksTable } from "../src/db/schema";
import type { FileViewer } from "../src/db/repositories/connectors";

function resolveDbPath(): string {
  const p = process.env.SQLITE_PATH ?? process.argv[2];
  if (!p || !p.startsWith("/")) {
    throw new Error(
      "Pass an ABSOLUTE SQLITE_PATH (env or argv[2]). Relative paths resolve against packages/server and silently miss the DB.",
    );
  }
  return p;
}

interface UserAccess {
  userId: string;
  email: string | null;
  viewer: FileViewer;
  assigneeEntityIds: string[];
  canReadAllLocalTasks: boolean;
}

/** Mirror of api/entities/task-routes.ts loadViewerPersonEntityIds + isAdmin. */
async function buildUserAccess(
  entityRepo: ReturnType<typeof createEntityRepository>,
  userRepo: ReturnType<typeof createUserRepository>,
  user: { id: string; email: string | null; auth_role: string | null },
): Promise<UserAccess> {
  const verifiedEmails = await userRepo.getVerifiedEmailsForUser(user.id).catch(() => []);
  const emails = [...new Set([...verifiedEmails, ...(user.email ? [user.email] : [])])];
  const people = (
    await Promise.all(emails.map((email) => entityRepo.getPersonEntitiesByEmail(email).catch(() => [])))
  ).flat();
  const assigneeEntityIds = [...new Set(people.map((p) => p.id))];
  const isAdmin = user.auth_role === "admin";
  return {
    userId: user.id,
    email: user.email,
    viewer: { email: user.email, isAdmin },
    assigneeEntityIds,
    canReadAllLocalTasks: isAdmin,
  };
}

function shouldSee(task: Selectable<TasksTable>, access: UserAccess): boolean {
  if (access.canReadAllLocalTasks) return true;
  if (task.created_by_user_id === access.userId) return true;
  return Boolean(task.assignee_entity_id && access.assigneeEntityIds.includes(task.assignee_entity_id));
}

async function main() {
  const db = await createDatabase({ DB_TYPE: "sqlite", SQLITE_PATH: resolveDbPath() } as Config);
  const entityRepo = createEntityRepository(db);
  const userRepo = createUserRepository(db);
  const taskRepo = createTaskRepository(db);
  let failures = 0;

  try {
    const users = await db.selectFrom("users").select(["id", "email", "auth_role"]).execute();
    const accesses = await Promise.all(users.map((u) => buildUserAccess(entityRepo, userRepo, u)));
    console.log(`\n=== Users: ${users.length} (${accesses.filter((a) => a.canReadAllLocalTasks).length} admin) ===`);

    // ---- Check 1: brief/summary file-gate -------------------------------------
    console.log("\n=== Check 1: brief/summary file-gate (every minted task has file evidence) ===");
    for (const provenance of ["brief", "summary"] as const) {
      const missing = await db
        .selectFrom("tasks")
        .select(["id", "title", "created_by_user_id"])
        .where("provenance", "=", provenance)
        .where("valid_to", "is", null)
        .where((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom("task_evidence")
                .select("task_id")
                .whereRef("task_evidence.task_id", "=", "tasks.id")
                .where("task_evidence.kind", "=", "file"),
            ),
          ),
        )
        .execute();
      const total = await db
        .selectFrom("tasks")
        .select((eb) => eb.fn.countAll<number>().as("n"))
        .where("provenance", "=", provenance)
        .where("valid_to", "is", null)
        .executeTakeFirstOrThrow();
      const status = missing.length === 0 ? "PASS" : "FAIL";
      if (missing.length > 0) failures++;
      console.log(`  ${provenance}: ${total.n} tasks, ${missing.length} without file evidence — ${status}`);
      for (const m of missing.slice(0, 5)) console.log(`      - ${m.id.slice(0, 8)} "${m.title.slice(0, 60)}"`);
    }

    // ---- Check 2: reachability matrix -----------------------------------------
    // The app only lists tasks via listTasksByParent (needs a parent) or
    // listTasksByAssignee (needs an assignee AND provenance in brief/summary —
    // visibleTaskQuery excludes llm entirely). A task with neither hook is
    // "minted but invisible until task-home". Reported, not pass/fail: it's the
    // current design gap, worth quantifying on real data.
    console.log("\n=== Check 2: reachability matrix (which minted tasks any listing path can reach) ===");
    console.log("  provenance  total  via-parent  via-assignee  unreachable-by-both");
    for (const provenance of ["brief", "summary", "llm"] as const) {
      const rows = await db
        .selectFrom("tasks")
        .select(["parent_entity_id", "assignee_entity_id"])
        .where("provenance", "=", provenance)
        .where("valid_to", "is", null)
        .execute();
      const viaParent = rows.filter((r) => r.parent_entity_id !== null).length;
      // llm is excluded from visibleTaskQuery's assignee branch, so assignee never reaches it.
      const viaAssignee =
        provenance === "llm" ? 0 : rows.filter((r) => r.parent_entity_id === null && r.assignee_entity_id !== null).length;
      const unreachable = rows.length - viaParent - viaAssignee;
      console.log(
        `  ${provenance.padEnd(11)} ${String(rows.length).padStart(5)}  ${String(viaParent).padStart(10)}  ${String(viaAssignee).padStart(12)}  ${String(unreachable).padStart(19)}`,
      );
    }
    // Spot-confirm the query truly excludes llm even when it has a parent.
    const admin = accesses.find((a) => a.canReadAllLocalTasks);
    const sampleLlm = await db
      .selectFrom("tasks")
      .select(["id", "parent_entity_id"])
      .where("provenance", "=", "llm")
      .where("valid_to", "is", null)
      .where("parent_entity_id", "is not", null)
      .limit(25)
      .execute();
    let llmReachable = 0;
    if (admin) {
      for (const t of sampleLlm) {
        const visible = await taskRepo.listTasksByParent(t.parent_entity_id as string, {
          viewer: admin.viewer,
          userId: admin.userId,
          assigneeEntityIds: admin.assigneeEntityIds,
          canReadAllLocalTasks: true,
          limit: 200,
        });
        if (visible.some((v) => v.id === t.id)) llmReachable++;
      }
    }
    console.log(
      `  spot-check: ${sampleLlm.length} parented llm tasks sampled, ${llmReachable} reachable via admin parent listing (0 expected)`,
    );

    // ---- Check 3: cross-user isolation ----------------------------------------
    console.log("\n=== Check 3: cross-user isolation on local brief/summary tasks with a parent ===");
    const parented = await db
      .selectFrom("tasks")
      .selectAll()
      .where("provenance", "in", ["brief", "summary"])
      .where("status_authority", "=", "local")
      .where("valid_to", "is", null)
      .where("parent_entity_id", "is not", null)
      .execute();
    const parents = [...new Set(parented.map((t) => t.parent_entity_id as string))];
    console.log(`  ${parented.length} local parented tasks across ${parents.length} parent entities`);

    const leaks: string[] = [];
    const misses: string[] = [];
    for (const parentId of parents) {
      const visibleByUser = new Map<string, Set<string>>();
      for (const access of accesses) {
        const rows = await taskRepo.listTasksByParent(parentId, {
          viewer: access.viewer,
          userId: access.userId,
          assigneeEntityIds: access.assigneeEntityIds,
          canReadAllLocalTasks: access.canReadAllLocalTasks,
          limit: 200,
        });
        visibleByUser.set(access.userId, new Set(rows.map((r) => r.id)));
      }
      for (const task of parented.filter((t) => t.parent_entity_id === parentId)) {
        for (const access of accesses) {
          const didSee = visibleByUser.get(access.userId)?.has(task.id) ?? false;
          const expected = shouldSee(task, access);
          if (didSee && !expected) {
            leaks.push(`task ${task.id.slice(0, 8)} leaked to ${access.email ?? access.userId.slice(0, 8)}`);
          } else if (!didSee && expected) {
            misses.push(`task ${task.id.slice(0, 8)} hidden from ${access.email ?? access.userId.slice(0, 8)}`);
          }
        }
      }
    }
    const isoStatus = leaks.length === 0 && misses.length === 0 ? "PASS" : "FAIL";
    if (leaks.length > 0 || misses.length > 0) failures++;
    console.log(`  leaks (seen but shouldn't): ${leaks.length} | misses (should but didn't): ${misses.length} — ${isoStatus}`);
    for (const l of leaks.slice(0, 10)) console.log(`      LEAK  ${l}`);
    for (const m of misses.slice(0, 10)) console.log(`      MISS  ${m}`);

    console.log(`\n=== DONE — ${failures === 0 ? "ALL CHECKS PASS" : `${failures} CHECK(S) FAILED`} ===\n`);
    process.exitCode = failures === 0 ? 0 : 1;
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
