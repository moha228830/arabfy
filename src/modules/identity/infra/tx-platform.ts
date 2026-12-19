// The stream-ticket, sign-up-policy and attempt-counter statements of one
// identity transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { AttemptState } from '../domain/attempts.ts';
import type { SignupMode } from '../domain/rules.ts';
import type { IdentityTx } from '../application/ports.ts';
import { toLiveSession } from './tx-accounts.ts';

type PlatformSide = Pick<
  IdentityTx,
  | 'insertStreamTicket'
  | 'redeemStreamTicket'
  | 'signupMode'
  | 'setSignupMode'
  | 'isAllowed'
  | 'addAllowed'
  | 'removeAllowed'
  | 'listAllowed'
  | 'attemptState'
  | 'lockAttempt'
  | 'saveAttempt'
  | 'clearAttempt'
  | 'sweepStreamTickets'
  | 'sweepSessions'
  | 'sweepConfirmations'
  | 'sweepAttempts'
>;

interface AttemptRow {
  failures: number;
  window_started_at: Date;
  blocked_until: Date | null;
}

function toState(row: AttemptRow): AttemptState {
  return { failures: row.failures, windowStartedAt: row.window_started_at, blockedUntil: row.blocked_until ?? undefined };
}

function toMode(value: string | undefined): SignupMode {
  // The table's check allows nothing else; the closed beta is the safe reading of a missing row.
  return value === 'open' ? 'open' : 'list';
}

export function platformStatements(tx: Tx): PlatformSide {
  return {
    async insertStreamTicket(t) {
      await sql`
        INSERT INTO stream_tickets (id, session_id, ticket_hash, created_at, expires_at)
        VALUES (${t.id}, ${t.sessionId}, ${t.ticketHash}, ${t.createdAt}, ${t.expiresAt})`.execute(tx);
    },

    async redeemStreamTicket(ticketHash, now) {
      const r = await sql<{ session_id: string; account_id: string; is_platform_admin: boolean }>`
        UPDATE stream_tickets AS t SET used_at = ${now}
        FROM sessions AS s, accounts AS a
        WHERE t.ticket_hash = ${ticketHash} AND t.used_at IS NULL AND t.expires_at > ${now}
          AND s.id = t.session_id AND s.revoked_at IS NULL AND s.expires_at > ${now}
          AND a.id = s.account_id
        RETURNING s.id AS session_id, s.account_id, a.is_platform_admin`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toLiveSession(row);
    },

    async signupMode() {
      const r = await sql<{ value: string }>`SELECT value FROM identity_settings WHERE key = 'signup_mode'`.execute(tx);
      return toMode(r.rows[0]?.value);
    },

    async setSignupMode(mode, now) {
      await sql`UPDATE identity_settings SET value = ${mode}, updated_at = ${now} WHERE key = 'signup_mode'`.execute(tx);
    },

    async isAllowed(email) {
      const r = await sql`SELECT 1 FROM signup_allowlist WHERE email = ${email}`.execute(tx);
      return r.rows.length > 0;
    },

    async addAllowed(email, addedBy, now) {
      await sql`
        INSERT INTO signup_allowlist (email, added_by, created_at) VALUES (${email}, ${addedBy}, ${now})
        ON CONFLICT (email) DO NOTHING`.execute(tx);
    },

    async removeAllowed(email) {
      await sql`DELETE FROM signup_allowlist WHERE email = ${email}`.execute(tx);
    },

    async listAllowed() {
      const r = await sql<{ email: string }>`SELECT email FROM signup_allowlist ORDER BY email COLLATE "C"`.execute(tx);
      return r.rows.map((row) => row.email);
    },

    async attemptState(kind, subject) {
      const r = await sql<AttemptRow>`
        SELECT failures, window_started_at, blocked_until FROM auth_attempts
        WHERE kind = ${kind} AND subject = ${subject}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toState(row);
    },

    async lockAttempt(kind, subject, now) {
      await sql`
        INSERT INTO auth_attempts (kind, subject, failures, window_started_at)
        VALUES (${kind}, ${subject}, 0, ${now}) ON CONFLICT (kind, subject) DO NOTHING`.execute(tx);
      const r = await sql<AttemptRow>`
        SELECT failures, window_started_at, blocked_until FROM auth_attempts
        WHERE kind = ${kind} AND subject = ${subject} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('an attempt row just written is not there');
      return toState(row);
    },

    async saveAttempt(kind, subject, state) {
      await sql`
        UPDATE auth_attempts
        SET failures = ${state.failures}, window_started_at = ${state.windowStartedAt}, blocked_until = ${state.blockedUntil ?? null}
        WHERE kind = ${kind} AND subject = ${subject}`.execute(tx);
    },

    async clearAttempt(kind, subject) {
      await sql`DELETE FROM auth_attempts WHERE kind = ${kind} AND subject = ${subject}`.execute(tx);
    },

    async sweepStreamTickets(now, limit) {
      const r = await sql`
        DELETE FROM stream_tickets WHERE id IN (
          SELECT t.id FROM stream_tickets AS t
          WHERE t.expires_at <= ${now} OR t.session_id IN (SELECT s.id FROM sessions AS s WHERE s.expires_at <= ${now})
          LIMIT ${limit})`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    },

    async sweepSessions(now, limit) {
      const r = await sql`
        DELETE FROM sessions WHERE id IN (
          SELECT s.id FROM sessions AS s
          WHERE s.expires_at <= ${now} AND NOT EXISTS (SELECT 1 FROM stream_tickets AS t WHERE t.session_id = s.id)
          LIMIT ${limit})`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    },

    async sweepConfirmations(expiredBefore, limit) {
      const r = await sql`
        DELETE FROM email_confirmations WHERE id IN (
          SELECT c.id FROM email_confirmations AS c WHERE c.expires_at <= ${expiredBefore} LIMIT ${limit})`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    },

    async sweepAttempts(windowStartedBefore, now, limit) {
      const r = await sql`
        DELETE FROM auth_attempts WHERE (kind, subject) IN (
          SELECT a.kind, a.subject FROM auth_attempts AS a
          WHERE a.window_started_at <= ${windowStartedBefore} AND (a.blocked_until IS NULL OR a.blocked_until <= ${now})
          LIMIT ${limit})`.execute(tx);
      return Number(r.numAffectedRows ?? 0);
    },
  };
}
