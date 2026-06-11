import { mkdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { loadConfig } from "../packages/server/src/config";
import { createDatabase } from "../packages/server/src/db";
import { runMigrations } from "../packages/server/src/db/migrate";

type Snapshot = {
  tables: Record<string, { columns: string[]; rows: Record<string, unknown>[]; rowCount: number }>;
};

const importOrder = [
  "users",
  "connector_configs",
  "indexed_files",
  "connector_files",
  "access_scopes",
  "access_scope_members",
  "file_access",
  "file_share_emails",
  "entities",
  "entity_source_refs",
  "entity_mentions",
  "entity_domains",
  "indexed_file_facts",
  "entity_relationships",
  "entity_relationship_evidence",
  "document_chunks",
  "document_timeframes",
  "crm_object_summaries",
];

function getArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  return resolve(process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) || fallback);
}

function quoteIdent(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

function tableExists(sqlite: Database.Database, tableName: string): boolean {
  const row = sqlite
    .prepare("select name from sqlite_master where type in ('table', 'view') and name = ?")
    .get(tableName);
  return Boolean(row);
}

function tableColumns(sqlite: Database.Database, tableName: string): Set<string> {
  const rows = sqlite.prepare(`pragma table_info(${quoteIdent(tableName)})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function importTable(sqlite: Database.Database, tableName: string, rows: Record<string, unknown>[]): number {
  if (rows.length === 0 || !tableExists(sqlite, tableName)) return 0;

  const columns = tableColumns(sqlite, tableName);
  const selectedColumns = Object.keys(rows[0] ?? {}).filter((column) => columns.has(column));
  if (selectedColumns.length === 0) return 0;

  const statement = sqlite.prepare(
    `insert or ignore into ${quoteIdent(tableName)} (${selectedColumns.map(quoteIdent).join(", ")}) values (${selectedColumns.map(() => "?").join(", ")})`,
  );

  const insertMany = sqlite.transaction((records: Record<string, unknown>[]) => {
    for (const row of records) {
      statement.run(selectedColumns.map((column) => normalizeValue(row[column])));
    }
  });

  insertMany(rows);
  return rows.length;
}

async function main() {
  const snapshotPath = getArg("snapshot", "tmp/daily-brief-poc/snapshot.json");
  const sqlitePath = getArg("sqlite", "tmp/daily-brief-poc/sketch-snapshot.db");
  process.env.DB_TYPE = "sqlite";
  process.env.SQLITE_PATH = sqlitePath;

  mkdirSync(dirname(sqlitePath), { recursive: true });
  rmSync(sqlitePath, { force: true });
  rmSync(`${sqlitePath}-wal`, { force: true });
  rmSync(`${sqlitePath}-shm`, { force: true });

  const config = loadConfig();
  const db = await createDatabase(config);
  await runMigrations(db, { quiet: true });
  await db.destroy();

  const snapshot = JSON.parse(await readFile(snapshotPath, "utf8")) as Snapshot;
  const sqlite = new Database(sqlitePath);
  sqlite.pragma("foreign_keys = OFF");
  sqlite.pragma("journal_mode = WAL");

  const imported: Record<string, number> = {};
  for (const tableName of importOrder) {
    imported[tableName] = importTable(sqlite, tableName, snapshot.tables[tableName]?.rows ?? []);
  }

  sqlite.pragma("foreign_keys = ON");
  sqlite.close();

  console.log(JSON.stringify({ sqlitePath, imported }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
