// The first platform admin (and any after): `pnpm admin:promote -- <email> [--revoke]`, run on the server
// as the migrator role. The application itself cannot set the flag, so nobody can become an admin by any
// request; this is the one door, and it leaves a line in the account audit log. The admin then signs in on
// the admin host and enrols the two-step code on the first sign-in.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { writeOperatorAuditLine } from '../kernel/audit-lines.ts';
import { directConnectionConfig } from '../kernel/db/config.ts';
import { revokeAdminSessions } from '../modules/admin/infra/revoke-sessions-sql.ts';
import { setPlatformAdminFlag } from '../modules/identity/infra/platform-admin-sql.ts';

export async function setPlatformAdmin(client: Pick<pg.Client, 'query'>, email: string, on: boolean, now: Date): Promise<boolean> {
  const id = await setPlatformAdminFlag(client, email, on);
  if (id === undefined) return false;
  await writeOperatorAuditLine(client, { id: randomUUID(), actorId: id, name: on ? 'admin.promoted' : 'admin.revoked', tool: 'promote-cli', at: now });
  if (!on) await revokeAdminSessions(client, id, now);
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
