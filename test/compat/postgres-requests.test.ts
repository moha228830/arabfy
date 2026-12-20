// The service requests, their files and the start operations on a real database
// (migration 0021): what the in-memory doubles of the other tests promise, kept
// by Postgres, and who may read what (only the account that made a request
// lists it; the platform role sees the requests and the files' metadata, never a
// file's bytes).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresOperations, createPostgresRequests } from '../../src/modules/compat/infra/postgres-requests.ts';
import type { ServiceRequestRow } from '../../src/modules/compat/application/start-ports.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

const AT = new Date('2030-03-01T09:00:00.000Z');

async function account(): Promise<string> {
  const id = randomUUID();
  await td.admin.query("INSERT INTO accounts (id, email, password_hash, created_at) VALUES ($1, $2, '$argon2id$x', now())", [id, `${id}@example.test`]);
  return id;
}

function row(change: Partial<ServiceRequestRow> = {}): ServiceRequestRow {
  return {
    id: randomUUID(),
    kind: 'build',
    status: 'pending',
    accountId: undefined,
    source: 'abcdef0123456789',
    name: 'مطعم الندى',
    phone: '+97450001234',
    need: 'أحتاج متجرًا لمطعمي',
    logo: undefined,
    voice: undefined,
    createdAt: AT,
    updatedAt: AT,
    ...change,
  };
}

describe('service requests', () => {
  it('keeps a request and lists it for the account that made it, and no other', async () => {
    const requests = createPostgresRequests(td.db);
    const [mine, other] = [await account(), await account()];
    const first = row({ accountId: mine });
    await requests.insert(first);
    await requests.insert(row({ accountId: other, id: randomUUID() }));
    await requests.insert(row({ accountId: undefined, id: randomUUID() }));
    expect((await requests.listForAccount(mine)).map((one) => one.id)).toEqual([first.id]);
    expect(await requests.listForAccount(randomUUID())).toEqual([]);
  });

  it('lists newest first and answers a repeat only inside the window, from the same source', async () => {
    const requests = createPostgresRequests(td.db);
    const owner = await account();
    const older = row({ accountId: owner, source: 'repeat0000000000', createdAt: new Date(AT.getTime() - 3_600_000), need: 'طلب قديم جدًا' });
    const newer = row({ accountId: owner, source: 'repeat0000000000', need: 'طلب جديد جدًا' });
    await requests.insert(older);
    await requests.insert(newer);
    expect((await requests.listForAccount(owner)).map((one) => one.id)).toEqual([newer.id, older.id]);
    const since = new Date(AT.getTime() - 600_000);
    expect((await requests.findRepeat('repeat0000000000', 'build', newer.phone, newer.need, since))?.id).toBe(newer.id);
    expect(await requests.findRepeat('repeat0000000000', 'build', older.phone, older.need, since)).toBeUndefined();
    expect(await requests.findRepeat('someoneelse00000', 'build', newer.phone, newer.need, since)).toBeUndefined();
  });

  it('keeps a file once, hands it to one request, and then no longer offers it', async () => {
    const requests = createPostgresRequests(td.db);
    const id = randomUUID();
    await requests.putUpload({ id, kind: 'logo', mediaType: 'image/png', bytes: new Uint8Array([1, 2, 3]), accountId: undefined, source: 'abcdef0123456789', at: AT });
    expect(await requests.findFreeUpload(id, 'voice')).toBeUndefined();
    expect(await requests.findFreeUpload('su_not-an-id', 'logo')).toBeUndefined();
    expect(await requests.findFreeUpload(id, 'logo')).toEqual({ id, mediaType: 'image/png' });
    const kept = row({ logo: { id, mediaType: 'image/png' }, need: 'طلب بشعار مرفق' });
    await requests.insert(kept);
    expect(await requests.findFreeUpload(id, 'logo')).toBeUndefined();
    const found = await requests.findRepeat(kept.source, kept.kind, kept.phone, kept.need, new Date(0));
    expect(found?.logo).toEqual({ id, mediaType: 'image/png' });
  });

  it('refuses a request no table rule allows: an unknown kind, a short need, a phone with letters', async () => {
    const requests = createPostgresRequests(td.db);
    await expect(requests.insert(row({ kind: 'free-money' }))).rejects.toThrow();
    await expect(requests.insert(row({ need: 'قصير' }))).rejects.toThrow();
    await expect(requests.insert(row({ phone: 'call me' }))).rejects.toThrow();
  });

  it('lets the platform role read the requests and the files’ metadata, never the bytes', async () => {
    const requests = createPostgresRequests(td.db);
    const id = randomUUID();
    await requests.putUpload({ id, kind: 'voice', mediaType: 'audio/webm', bytes: new Uint8Array([9, 9]), accountId: undefined, source: 'abcdef0123456789', at: AT });
    const platform = td.rawPool('arabfy_platform');
    expect((await platform.query('SELECT count(*)::int AS n FROM service_requests')).rows[0]?.n).toBeGreaterThan(0);
    expect((await platform.query('SELECT id, kind, media_type, byte_size FROM service_uploads WHERE id = $1', [id])).rows).toHaveLength(1);
    await expect(platform.query('SELECT bytes FROM service_uploads')).rejects.toThrow(/permission denied/u);
    await expect(platform.query("UPDATE service_requests SET status = 'closed'")).rejects.toThrow(/permission denied/u);
  });

  it('lets the program role neither change nor delete a request', async () => {
    const app = td.rawPool('arabfy_app');
    await expect(app.query("UPDATE service_requests SET status = 'closed'")).rejects.toThrow(/permission denied/u);
    await expect(app.query('DELETE FROM service_requests')).rejects.toThrow(/permission denied/u);
  });
});

describe('start operations', () => {
  it('records the first store of an operation and answers it to every later claim', async () => {
    const operations = createPostgresOperations(td.db);
    const owner = await account();
    const [first, second] = [await insertStore(td, 'first-store'), await insertStore(td, 'second-store')];
    expect(await operations.find(owner, 'op-1')).toBeUndefined();
    expect(await operations.claim(owner, 'op-1', first, AT)).toBe(first);
    expect(await operations.claim(owner, 'op-1', second, AT)).toBe(first);
    expect(await operations.find(owner, 'op-1')).toBe(first);
  });

  it('keeps one account’s operation ids apart from another’s', async () => {
    const operations = createPostgresOperations(td.db);
    const [one, two] = [await account(), await account()];
    const [a, b] = [await insertStore(td, 'store-aa'), await insertStore(td, 'store-bb')];
    await operations.claim(one, 'same-id', a, AT);
    expect(await operations.find(two, 'same-id')).toBeUndefined();
    expect(await operations.claim(two, 'same-id', b, AT)).toBe(b);
  });

  it('goes with the store when the worker deletes it', async () => {
    const operations = createPostgresOperations(td.db);
    const owner = await account();
    const gone = await insertStore(td, 'store-cc');
    await operations.claim(owner, 'op-gone', gone, AT);
    await td.admin.query('DELETE FROM stores WHERE id = $1', [gone]);
    expect(await operations.find(owner, 'op-gone')).toBeUndefined();
  });
});
