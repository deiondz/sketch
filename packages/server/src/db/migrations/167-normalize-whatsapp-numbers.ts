import type { Kysely } from "kysely";

type MigrationDb = {
  users: { id: string; name: string; whatsapp_number: string | null };
};

/**
 * Normalises `users.whatsapp_number` to E.164.
 *
 * Production held one number in several shapes — `+91 9101299347`,
 * `+91-9667704669`, `+917007413075` — while lookups compared the column
 * exactly. Two rows spelling the same number differently therefore passed the
 * unique constraint and then resolved to the same person's WhatsApp groups.
 *
 * The normalisation is inlined rather than imported from
 * `identity-normalization` because a migration is a historical artifact: it has
 * to keep producing the same result after the application helper changes.
 */
function normalizeE164(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/gu, "");
  const withPlus = compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
  return /^\+[1-9]\d{7,14}$/u.test(withPlus) ? withPlus : null;
}

export async function up(db: Kysely<unknown>): Promise<void> {
  const typed = db as Kysely<MigrationDb>;

  const rows = await typed
    .selectFrom("users")
    .select(["id", "whatsapp_number"])
    .where("whatsapp_number", "is not", null)
    .execute();

  const taken = new Set(rows.map((row) => row.whatsapp_number).filter((value): value is string => value !== null));

  for (const row of rows) {
    if (row.whatsapp_number === null) continue;
    const normalized = normalizeE164(row.whatsapp_number);
    if (normalized === null || normalized === row.whatsapp_number) continue;

    /**
     * `whatsapp_number` is unique from migration 001, so a row whose normalised
     * form is already held by someone else cannot be rewritten. Leave it in its
     * original spelling and keep both rows: a duplicated number is an operator's
     * problem to reconcile, not a reason to fail the migration or discard the
     * only contact detail on that record.
     */
    if (taken.has(normalized)) continue;

    await typed.updateTable("users").set({ whatsapp_number: normalized }).where("id", "=", row.id).execute();

    taken.delete(row.whatsapp_number);
    taken.add(normalized);
  }
}

export async function down(): Promise<void> {
  /** Not reversible — the original spellings are not recorded anywhere. */
}
