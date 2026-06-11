import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { Kysely, PostgresDialect } from "kysely";
import "dotenv/config";
import pg from "pg";
import { z } from "zod/v4";
import { createSearchTools } from "../packages/server/src/agent/tools/search";
import { type SketchMcpDeps, UploadCollector } from "../packages/server/src/agent/tools/types";
import { loadConfig } from "../packages/server/src/config";
import { createDatabase } from "../packages/server/src/db";
import type { DB, UsersTable } from "../packages/server/src/db/schema";

type BriefItem = z.infer<typeof briefItemSchema>;
type RefKind = "entityIds" | "fileIds" | "relationshipIds" | "mentionIds" | "sourceRefIds" | "factIds";

const knowledgeRefsSchema = z.object({
  entityIds: z.array(z.string()).default([]),
  fileIds: z.array(z.string()).default([]),
  relationshipIds: z.array(z.string()).default([]),
  mentionIds: z.array(z.string()).default([]),
  sourceRefIds: z.array(z.string()).default([]),
  factIds: z.array(z.string()).default([]),
});

const briefItemSchema = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
  priority: z.enum(["high", "medium", "low"]),
  dedupeKey: z.string().min(1),
  actionPrompt: z.string().optional(),
  knowledgeRefs: knowledgeRefsSchema,
});

const saveBriefSchema = z.object({
  masthead: z.object({
    title: z.string().min(1),
    summary: z.string().min(1),
    generatedFor: z.string().optional(),
  }),
  todos: z.array(briefItemSchema),
  customerUpdates: z.array(briefItemSchema),
  activeProjects: z.array(briefItemSchema),
});

function getArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  return resolve(process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) || fallback);
}

async function createDb(): Promise<Kysely<DB>> {
  if (process.env.DB_TYPE === "sqlite") {
    return createDatabase(loadConfig());
  }

  const ssl = process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined;
  const pool = process.env.DATABASE_URL
    ? new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl })
    : new pg.Pool({
        host: process.env.PGHOST,
        port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
        user: process.env.PGUSER,
        password: process.env.PGPASSWORD,
        database: process.env.PGDATABASE,
        ssl,
      });

  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}

function refCount(item: BriefItem): number {
  const refs = item.knowledgeRefs;
  return (
    refs.entityIds.length +
    refs.fileIds.length +
    refs.relationshipIds.length +
    refs.mentionIds.length +
    refs.sourceRefIds.length +
    refs.factIds.length
  );
}

async function findKnownIds(db: Kysely<DB>, kind: RefKind, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  if (kind === "entityIds") {
    const rows = await db.selectFrom("entities").select("id").where("id", "in", ids).execute();
    return new Set(rows.map((row) => row.id));
  }
  if (kind === "fileIds") {
    const rows = await db.selectFrom("indexed_files").select("id").where("id", "in", ids).execute();
    return new Set(rows.map((row) => row.id));
  }
  if (kind === "relationshipIds") {
    const rows = await db.selectFrom("entity_relationships").select("id").where("id", "in", ids).execute();
    return new Set(rows.map((row) => row.id));
  }
  if (kind === "mentionIds") {
    const rows = await db.selectFrom("entity_mentions").select("id").where("id", "in", ids).execute();
    return new Set(rows.map((row) => row.id));
  }
  if (kind === "sourceRefIds") {
    const rows = await db.selectFrom("entity_source_refs").select("id").where("id", "in", ids).execute();
    return new Set(rows.map((row) => row.id));
  }

  const rows = await db.selectFrom("indexed_file_facts").select("id").where("id", "in", ids).execute();
  return new Set(rows.map((row) => row.id));
}

async function validateRefs(db: Kysely<DB>, items: BriefItem[]): Promise<string[]> {
  const errors: string[] = [];
  for (const item of items) {
    if (refCount(item) === 0) {
      errors.push(`${item.dedupeKey} has no knowledgeRefs`);
      continue;
    }

    for (const kind of ["entityIds", "fileIds", "relationshipIds", "mentionIds", "sourceRefIds", "factIds"] as const) {
      const ids = item.knowledgeRefs[kind];
      const known = await findKnownIds(db, kind, ids);
      for (const id of ids) {
        if (!known.has(id)) errors.push(`${item.dedupeKey} references unknown ${kind}: ${id}`);
      }
    }
  }
  return errors;
}

async function loadUser(db: Kysely<DB>, email: string) {
  const user = await db.selectFrom("users").selectAll().where("email", "=", email).executeTakeFirst();

  if (user) return user;
  const fallback = await db.selectFrom("users").selectAll().orderBy("created_at", "asc").executeTakeFirst();
  if (fallback) return fallback;
  throw new Error("No users found in tenant DB");
}

async function main() {
  const outPath = getArg("out", "tmp/daily-brief-poc/brief-output.json");
  const snapshotPath = getArg("snapshot", "tmp/daily-brief-poc/snapshot.json");
  const db = await createDb();
  const requestedEmail = process.env.DAILY_BRIEF_POC_USER_EMAIL ?? "roopak@canvasx.ai";
  const user = await loadUser(db, requestedEmail);
  const userEmail = user.email || requestedEmail;

  const userRepo = {
    list: async () => db.selectFrom("users").selectAll().execute(),
    findById: async (id: string) => db.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst(),
    getAllEmailsForUser: async () => [userEmail],
  };

  const deps: SketchMcpDeps = {
    uploadCollector: new UploadCollector(),
    workspaceDir: process.cwd(),
    db,
    userRepo: userRepo as {
      list: () => Promise<UsersTable[]>;
      findById: (id: string) => Promise<UsersTable | undefined>;
      getAllEmailsForUser: (id: string) => Promise<string[]>;
    },
    currentUserId: user.id,
  };

  const searchTools = createSearchTools(deps);
  const saveTool = tool(
    "SaveDailyBriefDraft",
    "Validate and save the fixed-section daily brief draft JSON.",
    saveBriefSchema.shape,
    async (args) => {
      const parsed = saveBriefSchema.parse(args);
      const allItems = [...parsed.todos, ...parsed.customerUpdates, ...parsed.activeProjects];
      const errors = await validateRefs(db, allItems);
      if (errors.length > 0) throw new Error(`Brief validation failed:\n${errors.join("\n")}`);

      const output = {
        generatedAt: new Date().toISOString(),
        snapshot: {
          path: snapshotPath,
          tenant: process.env.DAILY_BRIEF_POC_TENANT ?? "canvas-ai",
        },
        user: {
          id: user.id,
          email: userEmail,
        },
        masthead: parsed.masthead,
        sections: {
          todos: parsed.todos,
          customer_updates: parsed.customerUpdates,
          active_projects: parsed.activeProjects,
        },
      };

      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600 });
      return { content: [{ type: "text", text: `Saved daily brief draft to ${outPath}` }] };
    },
  );

  const server = createSdkMcpServer({ name: "sketch", tools: [...searchTools, saveTool] });
  const allowedTools = new Set([
    "mcp__sketch__Search",
    "mcp__sketch__SearchEntities",
    "mcp__sketch__GetEntityContext",
    "mcp__sketch__GetFileContent",
    "mcp__sketch__SaveDailyBriefDraft",
  ]);

  const prompt = `
Generate a daily brief for the Home page from the canvas-ai production knowledge graph.

You have the existing Sketch knowledge tools available:
- Search
- SearchEntities
- GetEntityContext
- GetFileContent

Use those existing tools first. Do not ask for or rely on any synthetic helper data. Call SaveDailyBriefDraft exactly once when the brief is ready.

Hard requirements:
- Keep exactly three fixed sections: todos, customerUpdates, activeProjects.
- Do not create a meetings/calendar section.
- Every item must include real knowledge graph IDs in knowledgeRefs.
- Prefer entityIds and fileIds because those are exposed by the existing knowledge tools.
- Include relationshipIds, mentionIds, sourceRefIds, or factIds only when you have the exact IDs.
- Do not invent IDs. Use only IDs returned by tools.
- Make concise, useful items for someone at Canvas AI starting their day.

Section guidance:
- todos: concrete follow-ups, blockers, unanswered asks, or decisions that appear actionable from recent transcripts.
- customerUpdates: customer/company/account changes, risks, asks, demos, or decisions.
- activeProjects: internal project/workstream/product movement and next steps.

Start with broad searches by recency and entity search for hot companies, projects, products, and teams. Drill into entities/files only where needed. Save the best grounded draft.
`;

  try {
    const run = query({
      prompt,
      options: {
        cwd: process.cwd(),
        maxTurns: Number(process.env.DAILY_BRIEF_POC_MAX_TURNS ?? 35),
        ...(process.env.DAILY_BRIEF_POC_MODEL ? { model: process.env.DAILY_BRIEF_POC_MODEL } : {}),
        tools: [],
        permissionMode: "default",
        mcpServers: { sketch: server },
        canUseTool: async (toolName, input) => {
          if (allowedTools.has(toolName)) return { behavior: "allow", updatedInput: input };
          return {
            behavior: "deny",
            message: "Only the existing Sketch knowledge tools and SaveDailyBriefDraft are allowed.",
          };
        },
      },
    });

    for await (const message of run) {
      if (message.type === "assistant") {
        const blocks = (message.message.content ?? []).filter((block) => block.type === "tool_use");
        for (const block of blocks) console.log(`tool:${block.name}`);
      }
      if (message.type === "result") {
        console.log(
          JSON.stringify(
            {
              subtype: message.subtype,
              sessionId: message.session_id,
              costUsd: message.total_cost_usd,
              outPath,
            },
            null,
            2,
          ),
        );
      }
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
