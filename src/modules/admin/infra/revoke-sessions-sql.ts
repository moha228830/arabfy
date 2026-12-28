// Ends the admin sessions of an account from a plain connection (the operator's tool).
import type pg from 'pg';

export async function revokeAdminSessions(client: Pick<pg.Client, 'query'>, accountId: string, now: Date): Promise<void> {
  await client.query('UPDATE admin_sessions SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL', [accountId, now]);
}
