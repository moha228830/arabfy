// The platform-admin flag of an account, set from a plain connection: the application's role cannot set it (spec 14).
import type pg from 'pg';

/** The id of the account that was changed, or undefined when no account has this address. */
export async function setPlatformAdminFlag(client: Pick<pg.Client, 'query'>, email: string, on: boolean): Promise<string | undefined> {
  const found = await client.query<{ id: string }>('UPDATE accounts SET is_platform_admin = $2 WHERE lower(email) = lower($1) RETURNING id', [email.trim(), on]);
  return found.rows[0]?.id;
}
