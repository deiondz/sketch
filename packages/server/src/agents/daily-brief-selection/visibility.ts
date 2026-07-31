import type { Kysely } from "kysely";
import type { DB } from "../../db/schema";

/**
 * Direct-visibility filter for brief evidence.
 *
 * Mirrors the search-time file access filter tier by tier (archived,
 * share_with_everyone, unrestricted no-scope-no-ACL, scope membership,
 * per-file access, manual share) but deliberately DROPS the entity-share
 * propagation tier. Propagation ("a file mentioning a shared entity is
 * readable by everyone") is a search-time convenience; for the brief it
 * manufactures customer updates from files the reader cannot actually open —
 * validated hands-on against a production snapshot, where one org-shared
 * person entity made every standup transcript count as evidence for every
 * reader despite the files' own narrow ACLs.
 */
export async function filterDirectlyAccessibleFileIds(
  db: Kysely<DB>,
  fileIds: string[],
  userEmails: string[] | undefined,
): Promise<Set<string>> {
  if (fileIds.length === 0) return new Set();
  if (userEmails === undefined) {
    /**
     * Admin read-all bypasses ACLs, never the archive flag: some callers
     * (task evidence) query file ids without their own archive predicate, so
     * skipping this check would let archived files count as evidence for
     * bypass admins only.
     */
    const rows = await db
      .selectFrom("indexed_files")
      .select("id")
      .where("id", "in", fileIds)
      .where("is_archived", "=", 0)
      .execute();
    return new Set(rows.map((row) => row.id));
  }
  if (userEmails.length === 0) return new Set();

  const files = await db
    .selectFrom("indexed_files")
    .select(["id", "access_scope_id", "share_with_everyone", "is_archived"])
    .where("id", "in", fileIds)
    .execute();

  const [fileAccessRows, scopeMemberRows, shareRows] = await Promise.all([
    db.selectFrom("file_access").select(["indexed_file_id", "email"]).where("indexed_file_id", "in", fileIds).execute(),
    (async () => {
      const scopeIds = files.map((f) => f.access_scope_id).filter((s): s is string => Boolean(s));
      if (scopeIds.length === 0) return [];
      return db
        .selectFrom("access_scope_members")
        .select(["access_scope_id", "email"])
        .where("access_scope_id", "in", scopeIds)
        .where("email", "in", userEmails)
        .execute();
    })(),
    db
      .selectFrom("file_share_emails")
      .select(["indexed_file_id", "email"])
      .where("indexed_file_id", "in", fileIds)
      .where("email", "in", userEmails)
      .execute(),
  ]);

  const fileAccessByFile = new Map<string, Set<string>>();
  for (const row of fileAccessRows) {
    const set = fileAccessByFile.get(row.indexed_file_id) ?? new Set<string>();
    set.add(row.email);
    fileAccessByFile.set(row.indexed_file_id, set);
  }
  const scopeMemberByScope = new Map<string, number>();
  for (const row of scopeMemberRows) {
    scopeMemberByScope.set(row.access_scope_id, (scopeMemberByScope.get(row.access_scope_id) ?? 0) + 1);
  }
  const manualSharesByFile = new Set(shareRows.map((row) => row.indexed_file_id));

  const emailSet = new Set(userEmails);
  const allowed = new Set<string>();
  for (const file of files) {
    if (file.is_archived === 1) continue;
    if (file.share_with_everyone === 1) {
      allowed.add(file.id);
      continue;
    }
    const perFile = fileAccessByFile.get(file.id);
    const hasScope = file.access_scope_id != null;
    const hasFileAccess = (perFile?.size ?? 0) > 0;
    if (!hasScope && !hasFileAccess) {
      allowed.add(file.id);
      continue;
    }
    if (hasScope && file.access_scope_id && (scopeMemberByScope.get(file.access_scope_id) ?? 0) > 0) {
      allowed.add(file.id);
      continue;
    }
    if (hasFileAccess && perFile && [...emailSet].some((email) => perFile.has(email))) {
      allowed.add(file.id);
      continue;
    }
    if (manualSharesByFile.has(file.id)) {
      allowed.add(file.id);
    }
  }
  return allowed;
}
