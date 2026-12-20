// PoliciesRepository on Postgres through the kernel's withStore (the app role,
// row level security on, one transaction). The profile is read through the same
// public view the storefront reads (pub_stores_profile), on the same transaction.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { isStorePolicyKind, type PolicyProfile } from '../domain/store-policies.ts';
import type { PoliciesRepository, PolicyRecord } from '../application/ports.ts';

interface PolicyRow {
  readonly kind: string;
  readonly body_ar: string;
  readonly body_en: string;
  readonly updated_at: Date;
}

interface ProfileRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly whatsapp: string | null;
  readonly primary_locale: string;
}


/** The table's own check keeps `kind` to the three; a row that somehow is not one is left out. */
function recordsOf(rows: readonly PolicyRow[]): PolicyRecord[] {
  return rows.flatMap((row) => (isStorePolicyKind(row.kind) ? [{ kind: row.kind, bodyAr: row.body_ar, bodyEn: row.body_en, updatedAt: row.updated_at }] : []));
}

export function createPostgresPolicies(db: Pick<Database, 'withStore'>): PoliciesRepository {
  return {
    inStore: (storeId, work) =>
      db.withStore(storeId, (tx) =>
        work({
          async policies() {
            const r = await sql<PolicyRow>`SELECT kind, body_ar, body_en, updated_at FROM store_policies ORDER BY kind`.execute(tx);
            return recordsOf(r.rows);
          },
          async policy(kind) {
            const r = await sql<PolicyRow>`SELECT kind, body_ar, body_en, updated_at FROM store_policies WHERE kind = ${kind}`.execute(tx);
            return recordsOf(r.rows)[0];
          },
          async save(kind, bodyAr, bodyEn, at, by) {
            await sql`
              INSERT INTO store_policies (store_id, kind, body_ar, body_en, updated_at, updated_by)
              VALUES (current_setting('app.store_id')::uuid, ${kind}, ${bodyAr}, ${bodyEn}, ${at}, ${by ?? null}::uuid)
              ON CONFLICT (store_id, kind) DO UPDATE
                SET body_ar = EXCLUDED.body_ar, body_en = EXCLUDED.body_en, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`.execute(tx);
          },
          async profile(): Promise<PolicyProfile | undefined> {
            const r = await sql<ProfileRow>`SELECT name_ar, name_en, email, phone, whatsapp, primary_locale FROM pub_stores_profile`.execute(tx);
            const row = r.rows[0];
            if (row === undefined) return undefined;
            return {
              nameAr: row.name_ar,
              nameEn: row.name_en,
              email: row.email,
              phone: row.phone,
              whatsapp: row.whatsapp,
              primaryLocale: row.primary_locale === 'en' ? 'en' : 'ar',
            };
          },
        }),
      ),
  };
}
