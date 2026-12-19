// The account, session, recovery-code and e-mail-confirmation statements of one
// identity transaction. Every statement is one round trip; none reads the clock.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { AccountRecord, IdentityTx, LiveSession, PendingConfirmation } from '../application/ports.ts';

interface AccountRow {
  id: string;
  email: string;
  password_hash: string;
  email_confirmed_at: Date | null;
  is_platform_admin: boolean;
  created_at: Date;
}

interface LiveSessionRow {
  session_id: string;
  account_id: string;
  is_platform_admin: boolean;
}

export function toAccount(row: AccountRow): AccountRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    emailConfirmedAt: row.email_confirmed_at ?? undefined,
    isPlatformAdmin: row.is_platform_admin,
    createdAt: row.created_at,
  };
}

export function toLiveSession(row: LiveSessionRow): LiveSession {
  return { sessionId: row.session_id, accountId: row.account_id, isPlatformAdmin: row.is_platform_admin };
}

type AccountSide = Pick<
  IdentityTx,
  | 'accountByEmail'
  | 'accountById'
  | 'lockAccount'
  | 'insertAccount'
  | 'setPassword'
  | 'markEmailConfirmed'
  | 'insertSession'
  | 'touchSession'
  | 'revokeSession'
  | 'revokeSessionsOf'
  | 'insertRecoveryCodes'
  | 'revokeRecoveryCodes'
  | 'spendRecoveryCode'
  | 'liveRecoveryCodes'
  | 'countLiveRecoveryCodes'
  | 'endConfirmations'
  | 'insertConfirmation'
  | 'confirmationsSince'
  | 'pendingConfirmation'
  | 'addConfirmationAttempt'
>;

const ACCOUNT_COLUMNS = sql.raw('id, email, password_hash, email_confirmed_at, is_platform_admin, created_at');

export function accountStatements(tx: Tx): AccountSide {
  return {
    async accountByEmail(email) {
      const r = await sql<AccountRow>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE email = ${email}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toAccount(row);
    },

    async accountById(id) {
      const r = await sql<AccountRow>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ${id}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toAccount(row);
    },

    async lockAccount(id) {
      const r = await sql<AccountRow>`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ${id} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toAccount(row);
    },

    async insertAccount(account) {
      const r = await sql`
        INSERT INTO accounts (id, email, password_hash, created_at)
        VALUES (${account.id}, ${account.email}, ${account.passwordHash}, ${account.createdAt})
        ON CONFLICT (email) DO NOTHING
        RETURNING id`.execute(tx);
      return r.rows.length === 1;
    },

    async setPassword(accountId, passwordHash, now) {
      await sql`UPDATE accounts SET password_hash = ${passwordHash}, password_changed_at = ${now} WHERE id = ${accountId}`.execute(tx);
    },

    async markEmailConfirmed(accountId, now) {
      await sql`UPDATE accounts SET email_confirmed_at = ${now} WHERE id = ${accountId} AND email_confirmed_at IS NULL`.execute(tx);
    },

    async insertSession(session) {
      await sql`
        INSERT INTO sessions (id, account_id, token_hash, created_at, last_seen_at, expires_at)
        VALUES (${session.id}, ${session.accountId}, ${session.tokenHash}, ${session.createdAt}, ${session.createdAt}, ${session.expiresAt})`.execute(
        tx,
      );
    },

    async touchSession(tokenHash, now, expiresAt) {
      const r = await sql<LiveSessionRow>`
        UPDATE sessions AS s SET last_seen_at = ${now}, expires_at = ${expiresAt}
        FROM accounts AS a
        WHERE s.token_hash = ${tokenHash} AND s.revoked_at IS NULL AND s.expires_at > ${now} AND a.id = s.account_id
        RETURNING s.id AS session_id, s.account_id, a.is_platform_admin`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toLiveSession(row);
    },

    async revokeSession(tokenHash, now) {
      await sql`UPDATE sessions SET revoked_at = ${now} WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`.execute(tx);
    },

    async revokeSessionsOf(accountId, now, exceptSessionId) {
      if (exceptSessionId === undefined) {
        await sql`UPDATE sessions SET revoked_at = ${now} WHERE account_id = ${accountId} AND revoked_at IS NULL`.execute(tx);
      } else {
        await sql`
          UPDATE sessions SET revoked_at = ${now}
          WHERE account_id = ${accountId} AND revoked_at IS NULL AND id <> ${exceptSessionId}`.execute(tx);
      }
    },

    async insertRecoveryCodes(accountId, codeHashes, now, ids) {
      for (const [i, codeHash] of codeHashes.entries()) {
        await sql`
          INSERT INTO recovery_codes (id, account_id, code_hash, created_at)
          VALUES (${ids[i] ?? ''}, ${accountId}, ${codeHash}, ${now})`.execute(tx);
      }
    },

    async revokeRecoveryCodes(accountId, now) {
      await sql`
        UPDATE recovery_codes SET revoked_at = ${now}
        WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
    },

    async spendRecoveryCode(accountId, codeId, now) {
      const r = await sql`
        UPDATE recovery_codes SET used_at = ${now}
        WHERE account_id = ${accountId} AND id = ${codeId} AND used_at IS NULL AND revoked_at IS NULL
        RETURNING id`.execute(tx);
      return r.rows.length === 1;
    },

    async liveRecoveryCodes(accountId) {
      const r = await sql<{ id: string; code_hash: string }>`
        SELECT id, code_hash FROM recovery_codes
        WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL
        ORDER BY created_at, id`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, codeHash: row.code_hash }));
    },

    async countLiveRecoveryCodes(accountId) {
      const r = await sql<{ n: string }>`
        SELECT count(*)::text AS n FROM recovery_codes
        WHERE account_id = ${accountId} AND used_at IS NULL AND revoked_at IS NULL`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async endConfirmations(accountId, now) {
      await sql`UPDATE email_confirmations SET consumed_at = ${now} WHERE account_id = ${accountId} AND consumed_at IS NULL`.execute(tx);
    },

    async insertConfirmation(c) {
      await sql`
        INSERT INTO email_confirmations (id, account_id, code_hash, created_at, expires_at)
        VALUES (${c.id}, ${c.accountId}, ${c.codeHash}, ${c.createdAt}, ${c.expiresAt})`.execute(tx);
    },

    async confirmationsSince(accountId, since) {
      const r = await sql<{ n: string }>`
        SELECT count(*)::text AS n FROM email_confirmations
        WHERE account_id = ${accountId} AND created_at >= ${since}`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async pendingConfirmation(accountId, now): Promise<PendingConfirmation | undefined> {
      const r = await sql<{ id: string; code_hash: string; attempts: number }>`
        SELECT id, code_hash, attempts FROM email_confirmations
        WHERE account_id = ${accountId} AND consumed_at IS NULL AND expires_at > ${now}
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { id: row.id, codeHash: row.code_hash, attempts: row.attempts };
    },

    async addConfirmationAttempt(id) {
      await sql`UPDATE email_confirmations SET attempts = attempts + 1 WHERE id = ${id}`.execute(tx);
    },
  };
}
