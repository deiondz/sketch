import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";

interface TableSpec {
  name: string;
  excludeColumns?: string[];
  includeColumns?: string[];
}

const tableSpecs: TableSpec[] = [
  { name: "connector_configs", excludeColumns: ["credentials", "sync_cursor"] },
  { name: "indexed_files" },
  { name: "connector_files" },
  { name: "access_scopes" },
  { name: "access_scope_members" },
  { name: "file_access" },
  { name: "file_share_emails" },
  {
    name: "users",
    includeColumns: ["id", "name", "email", "auth_role", "role", "email_verified_at", "created_at", "updated_at"],
  },
  { name: "entities" },
  { name: "entity_source_refs" },
  { name: "entity_mentions" },
  { name: "entity_domains" },
  { name: "entity_relationships" },
  { name: "entity_relationship_evidence" },
  { name: "indexed_file_facts" },
  { name: "document_chunks" },
  { name: "document_timeframes" },
  { name: "crm_object_summaries" },
  { name: "chunk_embeddings" },
  { name: "file_embeddings" },
];

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function getOutputPath(): string {
  const arg = process.argv.find((value) => value.startsWith("--out="));
  return resolve(arg?.slice("--out=".length) || "tmp/daily-brief-poc/snapshot.json");
}

function createClient(): Client {
  const ssl = process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined;
  if (process.env.DATABASE_URL) {
    return new Client({ connectionString: process.env.DATABASE_URL, ssl });
  }

  return new Client({
    host: process.env.PGHOST,
    port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
    ssl,
  });
}

async function tableExists(client: Client, tableName: string): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>("select to_regclass($1) is not null as exists", [tableName]);
  return result.rows[0]?.exists ?? false;
}

async function listColumns(client: Client, tableName: string): Promise<string[]> {
  const result = await client.query<{ column_name: string }>(
    `
      select column_name
      from information_schema.columns
      where table_schema = 'public' and table_name = $1
      order by ordinal_position
    `,
    [tableName],
  );
  return result.rows.map((row) => row.column_name);
}

async function exportTable(client: Client, spec: TableSpec): Promise<{ columns: string[]; rows: unknown[] }> {
  const columns = await listColumns(client, spec.name);
  const includeSet = spec.includeColumns ? new Set(spec.includeColumns) : null;
  const excludeSet = new Set(spec.excludeColumns ?? []);
  const selectedColumns = columns.filter(
    (column) => (!includeSet || includeSet.has(column)) && !excludeSet.has(column),
  );

  if (selectedColumns.length === 0) {
    return { columns: [], rows: [] };
  }

  const selectList = selectedColumns.map(quoteIdent).join(", ");
  const result = await client.query(`select ${selectList} from ${quoteIdent(spec.name)}`);
  return { columns: selectedColumns, rows: result.rows };
}

async function main() {
  const outPath = getOutputPath();
  const client = createClient();
  await client.connect();

  const tables: Record<string, { columns: string[]; rows: unknown[]; rowCount: number; skipped?: boolean }> = {};
  for (const spec of tableSpecs) {
    if (!(await tableExists(client, spec.name))) {
      tables[spec.name] = { columns: [], rows: [], rowCount: 0, skipped: true };
      continue;
    }

    const exported = await exportTable(client, spec);
    tables[spec.name] = { ...exported, rowCount: exported.rows.length };
  }

  const snapshot = {
    exportedAt: new Date().toISOString(),
    tenant: process.env.DAILY_BRIEF_POC_TENANT ?? null,
    source: {
      host: process.env.PGHOST ?? null,
      database: process.env.PGDATABASE ?? null,
    },
    exclusions: {
      connector_configs: ["credentials", "sync_cursor"],
      users: ["password_hash", "magic_link_token", "magic_link_expires_at"],
    },
    tables,
  };

  await mkdir(resolve(outPath, ".."), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 });
  await client.end();

  const counts = Object.fromEntries(Object.entries(tables).map(([name, table]) => [name, table.rowCount]));
  console.log(JSON.stringify({ outPath, counts }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
