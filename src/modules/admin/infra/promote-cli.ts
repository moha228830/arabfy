// The first platform admin (and any after): `pnpm admin:promote -- <email> [--revoke]`, run on the server
// as the migrator role. The application itself cannot set the flag, so nobody can become an admin by any
// request; this is the one door, and it leaves a line in the account audit log. The admin then signs in on
// the admin host and enrols the two-step code on the first sign-in.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { directConnectionConfig } from '../../../kernel/db/config.ts';

export async function setPlatformAdmin(client: Pick<pg.Client, 'query'>, email: string, on: boolean, now: Date): Promise<boolean> {
  const found = await client.query<{ id: string }>('UPDATE accounts SET is_platform_admin = $2 WHERE lower(email) = lower($1) RETURNING id', [email.trim(), on]);
  const id = found.rows[0]?.id;
  if (id === undefined) return false;
  await client.query(`INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at) VALUES ($1, 'platform_admin', $2, $3, 'ok', 200, 'promote-cli', $4)`, [
    randomUUID(),
    id,
    on ? 'admin.promoted' : 'admin.revoked',
    now,
  ]);
  if (!on) await client.query('UPDATE admin_sessions SET revoked_at = $2 WHERE account_id = $1 AND revoked_at IS NULL', [id, now]);
  return true;
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replaceAll('\\', '/').split('/').slice(-1)[0] ?? '')) {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const email = args.find((a) => !a.startsWith('--'));
  if (email === undefined) {
    process.stderr.write('usage: pnpm admin:promote -- <email> [--revoke]\n');
    process.exit(2);
  }
  const client = new pg.Client(directConnectionConfig('arabfy_migrator'));
  await client.connect();
  try {
    const done = await setPlatformAdmin(client, email, !args.includes('--revoke'), new Date());
    process.stdout.write(done ? 'ok\n' : 'no account with that email\n');
    process.exitCode = done ? 0 : 1;
  } finally {
    await client.end();
  }
}
