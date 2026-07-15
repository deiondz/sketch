/**
 * E2E test 2 (+ 1b) — LIVE run of the summariser then the daily brief on REAL data.
 *
 * 1. Configures the conversation_summary agent for a real user with a real
 *    indexed WhatsApp group as its source (wide first-run window so the group's
 *    real message history is in-window), createTasks on, delivery off.
 * 2. Runs the summariser live (Claude via Bedrock) → real conversation_summary
 *    output + items land in agent_outputs, and onOutputSaved mints summary tasks
 *    (exercises the assignee ladder / proposed_assignee_name — test 1b).
 * 3. Runs the daily brief live → augmentRuntimeContext reads the fresh summary
 *    via listCompletedForUserSince (the reading half of test 2).
 * 4. Prints both outputs + the minted summary tasks so the no-duplication and
 *    assignee-resolution behaviour can be inspected on real content.
 *
 * LLM: uses whatever llm_provider the settings row says (this DB = bedrock).
 * Provide credentials via env (AWS_* for bedrock). Delivery is never wired
 * (no outputDelivery dep), so nothing is pushed to Slack/WhatsApp.
 *
 * Usage (Node 24, absolute path, canvas-ai bedrock creds, us-east-1):
 *   export NVM_DIR=~/.nvm; . ~/.nvm/nvm.sh; nvm use 24
 *   eval "$(aws configure export-credentials --profile canvas-ai --format env)"
 *   AWS_REGION=us-east-1 SQLITE_PATH=/abs/path/sketch-e2e.db \
 *     tsx packages/server/scripts/run-summariser-then-brief.ts <userId> <groupJid>
 */
import { loadConfig } from "../src/config";
import { runAgent } from "../src/agent/runner";
import type { RunAgentParams, RunAgentResult } from "../src/agent/runner";
import { resolveAgentRuntimeProviderConfigFromSettings } from "../src/agent/runtime/provider";
import { AgentRunService } from "../src/agents/service";
import { createAgentOutputRepository } from "../src/db/repositories/agent-outputs";
import { createDatabase } from "../src/db";
import { createSettingsRepository } from "../src/db/repositories/settings";
import { createUserRepository } from "../src/db/repositories/users";
import { createLogger } from "../src/logger";

const SUMMARY_KEY = "conversation_summary";
const BRIEF_KEY = "daily_brief";
// The summariser's first-run window is driven by the route schedule frequency,
// and normalizeRouteSchedule caps every_n_hours at 12h — so a weekly schedule
// (168h) is the widest window config can express. Pick a source whose messages
// fall within it.
const LOOKBACK_HOURS = 168;

function requireAbs(p: string | undefined, what: string): string {
  if (!p || !p.startsWith("/")) throw new Error(`Pass an ABSOLUTE ${what}.`);
  return p;
}

async function main() {
  const userId = process.argv[2];
  const groupJid = process.argv[3];
  if (!userId || !groupJid) throw new Error("Usage: run-summariser-then-brief.ts <userId> <groupJid>");
  process.env.SQLITE_PATH = requireAbs(process.env.SQLITE_PATH, "SQLITE_PATH");
  process.env.DB_TYPE = "sqlite";

  const config = loadConfig();
  const logger = createLogger(config);
  const db = await createDatabase(config);
  const users = createUserRepository(db);
  const settingsRepo = createSettingsRepository(db, config.ENCRYPTION_KEY);
  const outputRepo = createAgentOutputRepository(db);

  const wrappedRunAgent = async (params: RunAgentParams): Promise<RunAgentResult> =>
    runAgent({
      ...params,
      loadAgentRuntimeProviderConfig: async () =>
        resolveAgentRuntimeProviderConfigFromSettings(await settingsRepo.get()),
    });

  const service = new AgentRunService({
    db,
    config,
    logger,
    users,
    settings: settingsRepo,
    runAgent: wrappedRunAgent,
    // Source-accessibility check only requires this to be non-null; the summariser
    // reads messages from conversation_messages, not from the live WhatsApp client.
    getWhatsApp: (() => ({ getGroupMetadata: async () => null })) as never,
  });

  try {
    // ---- Configure the summariser for this user + group -----------------------
    const summaryPrefs = {
      sources: [{ platform: "whatsapp", targetType: "group", targetId: groupJid, label: null }],
      createTasks: true,
      routes: [
        {
          id: "e2e-live",
          sources: [`whatsapp:group:${groupJid}`],
          focus: null,
          sections: null,
          maxItemsPerSection: null,
          schedule: { frequency: "weekly", hour: 0, minute: 0, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] },
          destination: { kind: "off" },
          enabled: true,
        },
      ],
    };
    const now = new Date().toISOString();
    for (const [agentKey, prefs] of [
      [SUMMARY_KEY, JSON.stringify(summaryPrefs)],
      [BRIEF_KEY, JSON.stringify({ createTasks: true })],
    ] as const) {
      await db
        .insertInto("agent_user_configs")
        .values({
          agent_key: agentKey,
          user_id: userId,
          enabled: 1,
          schedule_hour: 8,
          schedule_minute: 0,
          prefs_json: prefs,
          created_at: now,
          updated_at: now,
        })
        .onConflict((oc) => oc.columns(["agent_key", "user_id"]).doUpdateSet({ enabled: 1, prefs_json: prefs, updated_at: now }))
        .execute();
    }
    console.log(`Configured ${SUMMARY_KEY} (source ${groupJid}, lookback ${LOOKBACK_HOURS}h, createTasks) + ${BRIEF_KEY} for ${userId.slice(0, 8)}`);

    const summaryTasksBefore = await countTasks(db, "summary");

    // ---- 1. Run the summariser live -------------------------------------------
    console.log(`\n=== Running ${SUMMARY_KEY} live ===`);
    const summaryRows = await service.requestGenerationForUser({
      agentKey: SUMMARY_KEY,
      userId,
      triggerType: "manual",
      skipIfCompleted: false,
    });
    console.log(`  ${summaryRows.length} scope(s) queued`);
    for (const row of summaryRows) {
      await waitForOutput(db, SUMMARY_KEY, row.id);
      const out = await outputRepo.getByIdForHumanUser(SUMMARY_KEY, row.id);
      console.log(`  output ${row.id.slice(0, 8)} → ${out?.output.status}`);
      if (out?.output.status === "completed") {
        console.log(`  masthead: ${out.masthead?.title ?? "(none)"}`);
        for (const it of out.items) console.log(`    [${it.section_key}] ${it.title}`);
      } else {
        console.log(`  FAILED: ${out?.output.error_message ?? "unknown"}`);
      }
    }

    // ---- reading half: exactly the query the brief makes ----------------------
    const since = new Date(Date.now() - LOOKBACK_HOURS * 3600_000).toISOString();
    const retrievable = await outputRepo.listCompletedForUserSince(SUMMARY_KEY, userId, since, { limit: 10 });
    console.log(`\n=== Reading half: brief's listCompletedForUserSince returns ${retrievable.length} summary(ies) ===`);

    // ---- 2. Run the daily brief live ------------------------------------------
    console.log(`\n=== Running ${BRIEF_KEY} live (should read the summary above) ===`);
    const briefRows = await service.requestGenerationForUser({
      agentKey: BRIEF_KEY,
      userId,
      triggerType: "manual",
      skipIfCompleted: false,
    });
    for (const row of briefRows) {
      await waitForOutput(db, BRIEF_KEY, row.id);
      const out = await outputRepo.getByIdForHumanUser(BRIEF_KEY, row.id);
      console.log(`  output ${row.id.slice(0, 8)} → ${out?.output.status}`);
      if (out?.output.status === "completed") {
        for (const it of out.items.filter((i) => i.section_key === "todos")) console.log(`    [todo] ${it.title}`);
      } else {
        console.log(`  FAILED: ${out?.output.error_message ?? "unknown"}`);
      }
    }

    // ---- test 1b: summary tasks minted, with assignee resolution ---------------
    const summaryTasksAfter = await countTasks(db, "summary");
    console.log(`\n=== Test 1b: summary tasks ${summaryTasksBefore} → ${summaryTasksAfter} (minted ${summaryTasksAfter - summaryTasksBefore}) ===`);
    const minted = await db
      .selectFrom("tasks")
      .select(["title", "assignee_entity_id", "assignee_name", "proposed_assignee_name", "parent_entity_id"])
      .where("provenance", "=", "summary")
      .where("valid_to", "is", null)
      .orderBy("created_at", "desc")
      .limit(20)
      .execute();
    for (const t of minted) {
      const who = t.assignee_entity_id
        ? `resolved→${t.assignee_name ?? t.assignee_entity_id.slice(0, 8)}`
        : t.proposed_assignee_name
          ? `proposed→${t.proposed_assignee_name}`
          : "unassigned";
      console.log(`  ${who.padEnd(28)} parent:${t.parent_entity_id ? "yes" : "null"}  "${t.title.slice(0, 60)}"`);
    }
    console.log("\n=== DONE ===\n");
  } finally {
    await db.destroy();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * requestGenerationForUser enqueues the run as a background promise (no queueManager),
 * so we poll the row to completion instead of invoking generateExistingOutput ourselves
 * (which would double-run and race db.destroy()).
 */
async function waitForOutput(
  db: Awaited<ReturnType<typeof createDatabase>>,
  agentKey: string,
  outputId: string,
  timeoutMs = 300_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = await db
      .selectFrom("agent_outputs")
      .select("status")
      .where("id", "=", outputId)
      .where("agent_key", "=", agentKey)
      .executeTakeFirst();
    if (row && row.status !== "running") {
      // completeOutput flips status to "completed" BEFORE onOutputSaved runs task
      // promotion and before generateExistingOutput's tail returns. Wait out that
      // tail so task minting finishes and no background write races db.destroy().
      await sleep(8000);
      return row.status;
    }
    await sleep(2000);
  }
  return "timeout";
}

async function countTasks(db: Awaited<ReturnType<typeof createDatabase>>, provenance: string): Promise<number> {
  const row = await db
    .selectFrom("tasks")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("provenance", "=", provenance)
    .where("valid_to", "is", null)
    .executeTakeFirstOrThrow();
  return row.n;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
