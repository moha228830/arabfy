// Spec 18: /healthz (the program is alive) and /readyz (the database and the dispatcher work), on the running program.
// The dispatcher's timer is set far away here so an old event stays waiting: that is what a stopped dispatcher looks like.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { startApplication, type Application } from '../../src/main.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let app: Application;
let base = '';
const SAVED_DATABASE = process.env['PGDATABASE'];

beforeAll(async () => {
  td = await createTestDatabase();
  process.env['PGDATABASE'] = td.name;
  app = await startApplication(loadConfig({ APP_PORT: '0', STOREFRONT_PORT: '0' }), { background: { dispatchMs: 3_600_000, retentionMs: 3_600_000, retentionFirstMs: 3_600_000, buildSuccessMs: 3_600_000 } });
  base = `http://127.0.0.1:${String(app.listeners.addresses().find((b) => b.name === 'app')?.port)}`;
});

afterAll(async () => {
  await app.stop();
  if (SAVED_DATABASE === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = SAVED_DATABASE;
  await td.drop();
});

describe('health paths', () => {
  it('answers /healthz with nothing asked of the database', async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('is ready when the database answers and nothing waits too long in the outbox', async () => {
    const r = await fetch(`${base}/readyz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ready', checks: { database: 'ok', outbox: 'ok', draining: 'no' } });
  });

  it('is not ready when the oldest waiting event is older than five minutes, and says why in words only', async () => {
    const store = await insertStore(td, `hz-${randomUUID().slice(0, 8)}`);
    await td.admin.query(
      "INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at) VALUES ($1, $2, 'store.created', 'store', $1, 1, '{}', now() - interval '10 minutes', now())",
      [store, randomUUID()],
    );
    const r = await fetch(`${base}/readyz`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ status: 'not_ready', checks: { database: 'ok', outbox: 'late', draining: 'no' } });
  });
});
