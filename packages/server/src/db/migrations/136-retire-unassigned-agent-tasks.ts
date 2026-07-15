import type { Kysely } from "kysely";

/**
 * Intentionally empty: unassigned brief and summary tasks remain valid because task ownership is tracked by creator.
 */
export async function up(_db: Kysely<unknown>): Promise<void> {}

export async function down(_db: Kysely<unknown>): Promise<void> {}
