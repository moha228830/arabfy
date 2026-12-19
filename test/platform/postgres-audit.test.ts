// PLT-2 on Postgres: the AuditLog port writes a store-level line through the
// store's own transaction (row level security applies) and an account-level
// line, which has no store, to account_audit_log. Neither holds a secret.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import type { AuditLog } from '../../src/kernel/http/audit.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const AT = new Date('2031-03-04T05:06:07.000Z');
const HASH = `$argon2id$v=19$m=16,t=2,p=1$${'a'.repeat(22)}$${'b'.repeat(43)}`;

let td: TestDatabase;
let audit: AuditLog;

beforeAll(async () => {
  td = await createTestDatabase();
  audit = createPostgresAudit({ db: td.db, clock: createFixedClock(AT) });
});

afterAll(async () => {
  await td.drop();
});

async function makeAccount(): Promise<string> {
  const id = randomUUID();
  await td.admin.query('INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, $2, $3, now())', [id, `${id}@example.com`, HASH]);
  return id;
}

describe('a line with a store', () => {
  it('lands in audit_log with who, kind, route pattern, outcome, scope, status and request', async () => {
    const store = await insertStore(td, 'pg-audit-a');
    const actorId = randomUUID();
    await audit.append({
      actorKind: 'staff',
      actorId,
      storeId: store,
      action: 'POST /v1/stores/:storeId/members',
      outcome: 'denied',
      scope: 'write_staff',
      status: 403,
      requestId: 'req-abc',
    });
    const rows = await td.admin.query(
      'SELECT store_id, actor_id, actor_kind, action, entity_type, outcome, scope, request_id, details, created_at FROM audit_log WHERE store_id = $1',
      [store],
    );
    expect(rows.rows).toEqual([
      {
        store_id: store,
        actor_id: actorId,
        actor_kind: 'staff',
        action: 'POST /v1/stores/:storeId/members',
        entity_type: 'route',
        outcome: 'denied',
        scope: 'write_staff',
        request_id: 'req-abc',
        details: { status: 403 },
        created_at: AT,
      },
    ]);
  });

  it('is written inside the store: another store never sees it', async () => {
    const a = await insertStore(td, 'pg-audit-b');
    const b = await insertStore(td, 'pg-audit-c');
    await audit.append({ actorKind: 'owner', actorId: randomUUID(), storeId: a, action: 'PATCH /v1/stores/:storeId', outcome: 'ok', status: 200, requestId: 'r' });
    const seen = await td.db.withStore(b, (tx) => sql`SELECT 1 FROM audit_log WHERE action = 'PATCH /v1/stores/:storeId'`.execute(tx));
    expect(seen.rows).toHaveLength(0);
  });

  it('keeps who acted even when the actor id is not a uuid (an app installation), without inventing one', async () => {
    const store = await insertStore(td, 'pg-audit-d');
    await audit.append({ actorKind: 'app', actorId: 'installation-7', storeId: store, action: 'GET /v1/stores/:storeId/products', outcome: 'denied', scope: 'read_products', status: 403, requestId: 'r2' });
    const row = await td.admin.query('SELECT actor_id, details FROM audit_log WHERE store_id = $1', [store]);
    expect(row.rows[0]).toEqual({ actor_id: null, details: { status: 403, actorRef: 'installation-7' } });
  });

  it('fails, and says so, for a store that does not exist (the caller logs it; a request is never failed by its audit)', async () => {
    await expect(
      audit.append({ actorKind: 'owner', actorId: randomUUID(), storeId: randomUUID(), action: 'POST /v1/x', outcome: 'ok', status: 200, requestId: 'r3' }),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe('a line with no store', () => {
  it('lands in account_audit_log, not in audit_log', async () => {
    const account = await makeAccount();
    const before = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM audit_log');
    await audit.append({ actorKind: 'account', actorId: account, action: 'POST /v1/account/password', outcome: 'ok', status: 204, requestId: 'req-pw' });
    const rows = await td.admin.query('SELECT actor_kind, actor_id, action, outcome, status, request_id, created_at FROM account_audit_log WHERE actor_id = $1', [account]);
    expect(rows.rows).toEqual([
      { actor_kind: 'account', actor_id: account, action: 'POST /v1/account/password', outcome: 'ok', status: 204, request_id: 'req-pw', created_at: AT },
    ]);
    const after = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM audit_log');
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('records a refusal of a platform admin route for an ordinary account', async () => {
    const account = await makeAccount();
    await audit.append({ actorKind: 'account', actorId: account, action: 'GET /v1/admin/stats', outcome: 'denied', status: 403, requestId: 'req-adm' });
    const row = await td.admin.query('SELECT outcome, status FROM account_audit_log WHERE actor_id = $1', [account]);
    expect(row.rows).toEqual([{ outcome: 'denied', status: 403 }]);
  });
});
