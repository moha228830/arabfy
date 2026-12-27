// The statements of two-step sign-in (spec 18.13), and the sealing of the secret (SEC-16): only the sealed envelope
// reaches the table, bound to its account. Without a keyring nothing can be enrolled and no secret can be read, which
// closes the door rather than opening it.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import { envelopeKeyId, openPlatformSecret, sealPlatformSecret, type Keyring } from '../../../kernel/secrets/index.ts';
import type { MfaTx } from '../application/mfa-ports.ts';

/** What the envelope of this kind is bound to (kernel/secrets/platform.ts). */
export const ACCOUNT_MFA_KIND = 'account_mfa';

export function mfaStatements(tx: Tx, keyring: Keyring | undefined): MfaTx {
  const keys = (): Keyring => {
    if (keyring === undefined) throw new AppError('unavailable', 'mfa.unavailable');
    return keyring;
  };
  return {
    async get(accountId) {
      const r = await sql<{ secret_envelope: string; confirmed_at: Date | null }>`
        SELECT secret_envelope, confirmed_at FROM account_mfa WHERE account_id = ${accountId} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      return { secret: openPlatformSecret(keys(), ACCOUNT_MFA_KIND, accountId, row.secret_envelope), confirmedAt: row.confirmed_at ?? undefined };
    },

    async enabledAmong(accountIds) {
      const r = await sql<{ account_id: string }>`
        SELECT account_id FROM account_mfa WHERE confirmed_at IS NOT NULL AND account_id = ANY (${[...accountIds]}::uuid[])`.execute(tx);
      return r.rows.map((row) => row.account_id);
    },

    async saveSecret(accountId, secret, now) {
      const envelope = sealPlatformSecret(keys(), ACCOUNT_MFA_KIND, accountId, secret);
      const r = await sql`
        INSERT INTO account_mfa (account_id, secret_envelope, secret_key_id, created_at) VALUES (${accountId}, ${envelope}, ${envelopeKeyId(envelope)}, ${now})
        ON CONFLICT (account_id) DO UPDATE SET secret_envelope = EXCLUDED.secret_envelope, secret_key_id = EXCLUDED.secret_key_id, last_step = 0, created_at = EXCLUDED.created_at
        WHERE account_mfa.confirmed_at IS NULL`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    },

    async confirm(accountId, now) {
      await sql`UPDATE account_mfa SET confirmed_at = ${now} WHERE account_id = ${accountId} AND confirmed_at IS NULL`.execute(tx);
    },

    async takeStep(accountId, step) {
      const r = await sql`UPDATE account_mfa SET last_step = ${step} WHERE account_id = ${accountId} AND last_step < ${step}`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    },

    async replaceRecoveryCodes(accountId, codes, now) {
      await sql`UPDATE account_mfa_recovery_codes SET revoked_at = ${now} WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      for (const code of codes) {
        await sql`INSERT INTO account_mfa_recovery_codes (id, account_id, code_hash, created_at) VALUES (${code.id}, ${accountId}, ${code.codeHash}, ${now})`.execute(tx);
      }
    },

    async liveRecoveryCodes(accountId) {
      const r = await sql<{ id: string; code_hash: string }>`
        SELECT id, code_hash FROM account_mfa_recovery_codes WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL ORDER BY created_at, id`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, codeHash: row.code_hash }));
    },

    async spendRecoveryCode(accountId, codeId, now) {
      const r = await sql`
        UPDATE account_mfa_recovery_codes SET used_at = ${now} WHERE id = ${codeId} AND account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      return Number(r.numAffectedRows ?? 0) === 1;
    },

    async disable(accountId, now) {
      await sql`UPDATE account_mfa_recovery_codes SET revoked_at = ${now} WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      await sql`DELETE FROM account_mfa WHERE account_id = ${accountId}`.execute(tx);
    },
  };
}
