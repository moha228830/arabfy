// The platform-scoped statements of the admin module. Its tables have no store, so the transaction
// is opened under the reserved all-zero scope (as the identity module's are): it names no real store,
// so a tenant table touched by mistake from here matches no row at all.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { envelopeKeyId, openPlatformSecret, sealPlatformSecret, type Keyring } from '../../../kernel/secrets/index.ts';
import type { AdminStore, AdminTx } from '../application/ports.ts';

export const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

interface MfaRow {
  account_id: string;
  secret: string | null;
  secret_envelope: string | null;
  confirmed_at: Date | null;
  last_step: string;
}

const NO_KEYS = 'the second-step secret cannot be kept or read: SECRETS_KEYS and SECRETS_ACTIVE_KEY_ID are not set';

/** The second-step secret is only ever stored sealed (SEC-16); without keys there is no way to enrol or to check a code. */
function statements(tx: Tx, keyring: Keyring | undefined): AdminTx {
  const keys = (): Keyring => {
    if (keyring === undefined) throw new Error(NO_KEYS);
    return keyring;
  };
  return {
    async mfa(accountId) {
      const r = await sql<MfaRow>`SELECT account_id, secret, secret_envelope, confirmed_at, last_step::text AS last_step FROM admin_mfa WHERE account_id = ${accountId} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      if (row.secret_envelope === null) throw new Error('the second-step secret of this account is not sealed yet: run src/kernel/secrets/rotate-cli.ts');
      return { accountId: row.account_id, secret: openPlatformSecret(keys(), 'admin_mfa', accountId, row.secret_envelope), confirmedAt: row.confirmed_at ?? undefined, lastStep: Number(row.last_step) };
    },

    async saveSecret(accountId, secret, now) {
      // A secret nobody confirmed is replaced by a new try; a confirmed one is never touched.
      const envelope = sealPlatformSecret(keys(), 'admin_mfa', accountId, secret);
      const r = await sql`
        INSERT INTO admin_mfa (account_id, secret_envelope, secret_key_id, created_at) VALUES (${accountId}, ${envelope}, ${envelopeKeyId(envelope)}, ${now})
        ON CONFLICT (account_id) DO UPDATE SET secret_envelope = EXCLUDED.secret_envelope, secret_key_id = EXCLUDED.secret_key_id, secret = NULL WHERE admin_mfa.confirmed_at IS NULL`.execute(tx);
      return (r.numAffectedRows ?? 0n) > 0n;
    },

    async confirmMfa(accountId, now) {
      await sql`UPDATE admin_mfa SET confirmed_at = ${now} WHERE account_id = ${accountId} AND confirmed_at IS NULL`.execute(tx);
    },

    async takeStep(accountId, step) {
      const r = await sql`UPDATE admin_mfa SET last_step = ${step} WHERE account_id = ${accountId} AND last_step < ${step}`.execute(tx);
      return (r.numAffectedRows ?? 0n) > 0n;
    },

    async replaceRecoveryCodes(accountId, codes, now) {
      await sql`UPDATE admin_recovery_codes SET revoked_at = ${now} WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      for (const code of codes) {
        await sql`INSERT INTO admin_recovery_codes (id, account_id, code_hash, created_at) VALUES (${code.id}, ${accountId}, ${code.hash}, ${now})`.execute(tx);
      }
    },

    async unspentRecoveryCodes(accountId) {
      const r = await sql<{ id: string; code_hash: string }>`
        SELECT id, code_hash FROM admin_recovery_codes WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, hash: row.code_hash }));
    },

    async spendRecoveryCode(id, now) {
      const r = await sql`UPDATE admin_recovery_codes SET used_at = ${now} WHERE id = ${id} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      return (r.numAffectedRows ?? 0n) === 1n;
    },

    async insertSession(s) {
      await sql`
        INSERT INTO admin_sessions (id, account_id, token_hash, created_at, last_seen_at, expires_at)
        VALUES (${s.id}, ${s.accountId}, ${s.tokenHash}, ${s.now}, ${s.now}, ${s.expiresAt})`.execute(tx);
    },

    async touchSession(tokenHash, now, expiresAt) {
      const r = await sql<{ id: string; account_id: string }>`
        UPDATE admin_sessions SET last_seen_at = ${now}, expires_at = ${expiresAt}
         WHERE token_hash = ${tokenHash} AND revoked_at IS NULL AND expires_at > ${now}
        RETURNING id, account_id`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { id: row.id, accountId: row.account_id };
    },

    async revokeSession(tokenHash, now) {
      await sql`UPDATE admin_sessions SET revoked_at = ${now} WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`.execute(tx);
    },

    async revokeSessionsOf(accountId, now) {
      await sql`UPDATE admin_sessions SET revoked_at = ${now} WHERE account_id = ${accountId} AND revoked_at IS NULL`.execute(tx);
    },

    async setRequestStatus(id, status, now) {
      const r = await sql<{ ok: boolean }>`SELECT set_service_request_status(${id}::uuid, ${status}, ${now}) AS ok`.execute(tx);
      return r.rows[0]?.ok === true;
    },

    async setPlatformDailyLimit(limit, id, now) {
      await sql`
        INSERT INTO usage_limits (id, kind, limit_micro_usd, updated_at) VALUES (${id}, 'platform_daily', ${limit.toString()}::bigint, ${now})
        ON CONFLICT (kind) WHERE kind = 'platform_daily' DO UPDATE SET limit_micro_usd = EXCLUDED.limit_micro_usd, updated_at = EXCLUDED.updated_at`.execute(tx);
    },
  };
}

export function createAdminStore(db: Pick<Database, 'withStore'>, keyring?: Keyring): AdminStore {
  return { transaction: (work) => db.withStore(PLATFORM_SCOPE, (tx) => work(statements(tx, keyring))) };
}
