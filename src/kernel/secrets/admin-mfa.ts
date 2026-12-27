// The admin's second-step secret at rest (spec 8, SEC-16; table admin_mfa, migrations 0026 and 0048). New secrets are written
// sealed by the admin module; these two steps cover what already exists: rows from before sealing, and rows on an old key.
// Both are safe to run again and beside a live program (a row is locked while it is changed). The table has no store and no
// row security, and only the application role reads it, so the work runs under the reserved platform scope.
import { sql } from 'kysely';
import type { Database } from '../db/index.ts';
import { envelopeKeyId } from './envelope.ts';
import type { Keyring } from './keyring.ts';
import { openPlatformSecret, sealPlatformSecret } from './platform.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';
const KIND = 'admin_mfa';
const BATCH = 100;

type Dependencies = { readonly db: Pick<Database, 'withStore'>; readonly keyring: Keyring };

/** Seals every secret still stored as plain text, and clears the plain text. */
export async function sealLegacyAdminMfa({ db, keyring }: Dependencies): Promise<{ readonly sealed: number }> {
  let sealed = 0;
  for (;;) {
    const moved = await db.withStore(PLATFORM_SCOPE, async (tx) => {
      const rows = (await sql<{ account_id: string; secret: string }>`
        SELECT account_id, secret FROM admin_mfa WHERE secret IS NOT NULL AND secret_envelope IS NULL ORDER BY account_id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`.execute(tx)).rows;
      for (const row of rows) {
        const envelope = sealPlatformSecret(keyring, KIND, row.account_id, row.secret);
        await sql`UPDATE admin_mfa SET secret_envelope = ${envelope}, secret_key_id = ${envelopeKeyId(envelope)}, secret = NULL WHERE account_id = ${row.account_id}`.execute(tx);
      }
      return rows.length;
    });
    sealed += moved;
    if (moved === 0) return { sealed };
  }
}

/** The merchants' second-step secrets (spec 18.13), sealed from the first day: only rotation applies to them. */
export async function rotateAccountMfa(dependencies: Dependencies): Promise<{ readonly rotated: number }> {
  return rotateSealed(dependencies, 'account_mfa', 'account_mfa');
}

/** Re-seals every sealed secret whose key is not the active one. */
export async function rotateAdminMfa(dependencies: Dependencies): Promise<{ readonly rotated: number }> {
  return rotateSealed(dependencies, 'admin_mfa', KIND);
}

async function rotateSealed({ db, keyring }: Dependencies, table: 'admin_mfa' | 'account_mfa', kind: string): Promise<{ readonly rotated: number }> {
  let rotated = 0;
  for (;;) {
    const moved = await db.withStore(PLATFORM_SCOPE, async (tx) => {
      const rows = (await sql<{ account_id: string; secret_envelope: string; secret_key_id: string }>`
        SELECT account_id, secret_envelope, secret_key_id FROM ${sql.table(table)} WHERE secret_envelope IS NOT NULL AND secret_key_id <> ${keyring.activeId}
         ORDER BY account_id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`.execute(tx)).rows;
      for (const row of rows) {
        if (!keyring.has(row.secret_key_id)) throw new Error(`cannot rotate the second-step secret of account ${row.account_id}: its key "${row.secret_key_id}" is not in the list`);
        const envelope = sealPlatformSecret(keyring, kind, row.account_id, openPlatformSecret(keyring, kind, row.account_id, row.secret_envelope));
        await sql`UPDATE ${sql.table(table)} SET secret_envelope = ${envelope}, secret_key_id = ${envelopeKeyId(envelope)} WHERE account_id = ${row.account_id}`.execute(tx);
      }
      return rows.length;
    });
    rotated += moved;
    if (moved === 0) return { rotated };
  }
}
