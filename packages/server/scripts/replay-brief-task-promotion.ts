/**
 * E2E test 1a — replay brief-task promotion over REAL daily_brief outputs.
 *
 * Re-runs the exact onOutputSaved path from daily-brief.ts (promoteBriefTask on
 * every "todos" item) against the real completed daily_brief outputs stored in
 * the dev DB, and reports a reconciliation of what mints / collates / skips.
 *
 * What this exercises on real data: minting, the file-gate (todos with no
 * fileIds skip as missing_file_id), collation with existing structural/brief
 * tasks, and parent resolution. The assignee ladder (proposed_assignee_name,
 * provider-id/email/name resolution) is NOT exercised here because real brief
 * todos carry no assignee hints in structuredPayload — that ladder gets its
 * real test from summariser task_candidates (test 1b, after the live run).
 *
 * Mutating. ALWAYS run against a COPY. With RESET_BRIEF_TASKS=1 it first deletes
 * existing brief tasks (+their evidence) so you observe fresh minting rather
 * than pure idempotent collation; structural/llm/linear/clickup tasks are left
 * intact so collation-with-structural still fires.
 *
 * Usage (Node 24, absolute path, no migrations):
 *   export NVM_DIR=~/.nvm; . ~/.nvm/nvm.sh; nvm use 24
 *   RESET_BRIEF_TASKS=1 SQLITE_PATH=/abs/path/to/sketch-e2e.db \
 *     tsx packages/server/scripts/replay-brief-task-promotion.ts
 */
import type { Config } from "../src/config";
import type { AgentKnowledgeRefs, AgentOutputItemInput } from "../src/db/repositories/agent-outputs";
import { createDatabase } from "../src/db";
import { createTaskRepository } from "../src/db/repositories/tasks";
import type { DB } from "../src/db/schema";

function resolveDbPath(): string {
  const p = process.env.SQLITE_PATH ?? process.argv[2];
  if (!p || !p.startsWith("/")) {
    throw new Error(
      "Pass an ABSOLUTE SQLITE_PATH (env or argv[2]). Relative paths resolve against packages/server and silently miss the DB.",
    );
  }
  return p;
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Rebuild the AgentOutputItemInput the brief passed to promoteBriefTask at save time. */
function toItemInput(row: {
  section_key: string;
  title: string;
  summary: string;
  priority: string;
  label: string;
  display_ref: string | null;
  action_type: string | null;
  action_label: string | null;
  action_prompt: string | null;
  source_url: string | null;
  sort_order: number;
  knowledge_refs_json: string | null;
  structured_payload_json: string | null;
}): AgentOutputItemInput {
  return {
    sectionKey: row.section_key,
    title: row.title,
    summary: row.summary,
    priority: row.priority as AgentOutputItemInput["priority"],
    label: row.label,
    displayRef: row.display_ref,
    actionType: row.action_type,
    actionLabel: row.action_label,
    actionPrompt: row.action_prompt,
    sourceUrl: row.source_url,
    structuredPayload: parseJson<Record<string, unknown>>(row.structured_payload_json),
    knowledgeRefs: parseJson<AgentKnowledgeRefs>(row.knowledge_refs_json) ?? { entityIds: [], fileIds: [] },
    sortOrder: row.sort_order,
  };
}

async function main() {
  const db = await createDatabase({ DB_TYPE: "sqlite", SQLITE_PATH: resolveDbPath() } as Config);
  const taskRepo = createTaskRepository(db);
  const reset = process.env.RESET_BRIEF_TASKS === "1";

  try {
    const preBrief = await db
      .selectFrom("tasks")
      .select((eb) => [
        eb.fn.countAll<number>().as("n"),
        eb.fn.count<number>("assignee_entity_id").as("assigned"),
        eb.fn.count<number>("proposed_assignee_name").as("proposed"),
      ])
      .where("provenance", "=", "brief")
      .where("valid_to", "is", null)
      .executeTakeFirstOrThrow();
    console.log(
      `\n=== Pre-state: ${preBrief.n} brief tasks (${preBrief.assigned} assigned, ${preBrief.proposed} proposed-name) ===`,
    );

    if (reset) {
      const ids = (
        await db.selectFrom("tasks").select("id").where("provenance", "=", "brief").execute()
      ).map((r) => r.id);
      if (ids.length > 0) {
        await db.deleteFrom("task_evidence").where("task_id", "in", ids).execute();
        await db.deleteFrom("tasks").where("id", "in", ids).execute();
      }
      console.log(`  RESET_BRIEF_TASKS=1 — deleted ${ids.length} brief tasks + their evidence before replay`);
    } else {
      console.log("  (idempotency mode — set RESET_BRIEF_TASKS=1 to observe fresh minting)");
    }

    const outputs = await db
      .selectFrom("agent_outputs")
      .select(["id", "user_id"])
      .where("agent_key", "=", "daily_brief")
      .where("status", "=", "completed")
      .execute();
    console.log(`\n=== Replaying ${outputs.length} completed daily_brief outputs ===`);

    const tally: Record<string, number> = {
      upserted_created: 0,
      upserted_existing: 0,
      collated: 0,
      skipped_missing_file_id: 0,
      skipped_ineligible_assignee: 0,
      error: 0,
    };
    let todosSeen = 0;
    let resolvedAssignee = 0;
    let proposedName = 0;

    for (const output of outputs) {
      const rows = await db
        .selectFrom("agent_output_items")
        .selectAll()
        .where("agent_output_id", "=", output.id)
        .where("section_key", "=", "todos")
        .orderBy("sort_order", "asc")
        .execute();
      for (const row of rows) {
        todosSeen++;
        const item = toItemInput(row);
        try {
          const result = await taskRepo.promoteBriefTask({
            userId: output.user_id,
            todo: item,
            knowledgeRefs: item.knowledgeRefs,
          });
          if (result.status === "upserted") {
            tally[result.created ? "upserted_created" : "upserted_existing"]++;
            const task = await db
              .selectFrom("tasks")
              .select(["assignee_entity_id", "proposed_assignee_name"])
              .where("id", "=", result.taskId)
              .executeTakeFirst();
            if (task?.assignee_entity_id) resolvedAssignee++;
            else if (task?.proposed_assignee_name) proposedName++;
          } else if (result.status === "collated") {
            tally.collated++;
          } else if (result.status === "skipped") {
            tally[`skipped_${result.reason}`]++;
          }
        } catch (err) {
          tally.error++;
          console.error(`  error on output ${output.id.slice(0, 8)} "${item.title.slice(0, 50)}":`, err);
        }
      }
    }

    console.log(`\n=== Reconciliation (${todosSeen} todo items replayed) ===`);
    for (const [k, v] of Object.entries(tally)) console.log(`  ${k.padEnd(28)} ${v}`);
    console.log("  ---");
    console.log(`  minted tasks resolved to entity   ${resolvedAssignee}`);
    console.log(`  minted tasks with proposed name    ${proposedName}`);

    const postBrief = await db
      .selectFrom("tasks")
      .select((eb) => eb.fn.countAll<number>().as("n"))
      .where("provenance", "=", "brief")
      .where("valid_to", "is", null)
      .executeTakeFirstOrThrow();
    console.log(`\n=== Post-state: ${postBrief.n} brief tasks ===`);

    const droppedWithFiles = tally.skipped_missing_file_id;
    console.log(
      `\nNote: ${droppedWithFiles} todos skipped for missing_file_id — expected for todos whose ` +
        "knowledgeRefs carried no fileIds. Any todo that HAD fileIds but still skipped would be the bug to chase.\n",
    );
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
