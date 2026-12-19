// THM-17, the data half: a preview token that expired, or belongs to another
// store, resolves to nothing. (The HTTP half, the 404 and the no-store header,
// is the edge's.) Also: the token is random, 20 hex characters, stored only as
// a hash, bound to one store and one version, and lives two hours.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { classifyHost } from '../../src/kernel/http/hosts.ts';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { createPreviewTokens, type PreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { seedStore, seedVersion, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let a: SeededStore;
let b: SeededStore;
let versionA: string;
let versionB: string;
let clock: FixedClock;
let tokens: PreviewTokens;

beforeAll(async () => {
  td = await createTestDatabase();
  a = await seedStore(td, 'alpha-shop');
  b = await seedStore(td, 'beta-shop');
  versionA = await seedVersion(td, a.id);
  versionB = await seedVersion(td, b.id);
  clock = createFixedClock(new Date());
  tokens = createPreviewTokens({ store: createPostgresPreviewTokenStore(td.db), clock });
});

afterAll(async () => {
  await td.drop();
});

describe('creating a token', () => {
  it('is 20 lowercase hex characters, and different every time', async () => {
    const first = await tokens.create({ storeId: a.id, versionId: versionA });
    const second = await tokens.create({ storeId: a.id, versionId: versionA });
    expect(first.token).toMatch(/^[0-9a-f]{20}$/);
    expect(second.token).toMatch(/^[0-9a-f]{20}$/);
    expect(first.token).not.toBe(second.token);
  });

  it('lives two hours from now', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    expect(made.expiresAt.getTime() - clock.now().getTime()).toBe(LIMITS.previewTokenTtlMs);
    expect(LIMITS.previewTokenTtlMs).toBe(2 * 60 * 60 * 1000);
  });

  it('is stored as a hash: the token itself is nowhere in the database', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    const rows = await td.admin.query<{ whole: string; token_hash: string }>(
      'SELECT p::text AS whole, token_hash FROM preview_tokens p WHERE store_id = $1 ORDER BY created_at DESC',
      [a.id],
    );
    expect(rows.rows.some((r) => r.whole.includes(made.token))).toBe(false);
    expect(rows.rows.map((r) => r.token_hash)).toContain(createHash('sha256').update(made.token).digest('hex'));
  });

  it('cannot be bound to a version of another store', async () => {
    await expect(tokens.create({ storeId: a.id, versionId: versionB })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tokens.create({ storeId: a.id, versionId: '00000000-0000-7000-8000-000000000000' })).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});

describe('THM-17: resolving a token', () => {
  it('finds the version of a valid token, in its own store', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBe(versionA);
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBe(versionA);
  });

  it('finds nothing once it expired, and not a moment before', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    clock.advance(LIMITS.previewTokenTtlMs - 1);
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBe(versionA);
    clock.advance(1);
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBeUndefined();
    clock.advance(24 * 60 * 60 * 1000);
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBeUndefined();
  });

  it("finds nothing for another store's token", async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    expect(await tokens.resolve({ storeId: b.id, token: made.token })).toBeUndefined();
    const mineB = await tokens.create({ storeId: b.id, versionId: versionB });
    expect(await tokens.resolve({ storeId: a.id, token: mineB.token })).toBeUndefined();
    expect(await tokens.resolve({ storeId: b.id, token: mineB.token })).toBe(versionB);
  });

  it('finds nothing for a token that never existed or is not shaped like one, and does not throw', async () => {
    for (const token of ['', 'abc', '0'.repeat(20), 'g'.repeat(20), 'A'.repeat(20), 'f'.repeat(21), `${'a'.repeat(19)}'`, '%'.repeat(20)]) {
      expect(await tokens.resolve({ storeId: a.id, token }), token).toBeUndefined();
    }
  });

  it('an expired token is also invisible to the database query the edge would run', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    await td.admin.query(`UPDATE preview_tokens SET expires_at = created_at + interval '1 second' WHERE store_id = $1`, [a.id]);
    clock.advance(60_000);
    expect(await tokens.resolve({ storeId: a.id, token: made.token })).toBeUndefined();
  });
});

const insert = (hash: string, expires: string, version: string) =>
  td.admin.query(
    `INSERT INTO preview_tokens (store_id, id, token_hash, theme_version_id, created_at, expires_at)
     VALUES ($1, gen_random_uuid(), $2, $3, now(), $4::timestamptz)`,
    [a.id, hash, version, expires],
  );

describe('the table', () => {
  it('refuses a hash that is not sha256 hex, an expiry before creation, and a version of another store', async () => {
    await expect(insert('plain-token', '2999-01-01', versionA)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('a'.repeat(64), '2000-01-01', versionA)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('b'.repeat(64), '2999-01-01', versionB)).rejects.toMatchObject({ code: '23503' });
    await expect(insert('c'.repeat(64), '2999-01-01', versionA)).resolves.toBeDefined();
    await expect(insert('c'.repeat(64), '2999-01-01', versionA)).rejects.toMatchObject({ code: '23505' });
  });

  it('is isolated by store for the app role', async () => {
    const pool = td.rawPool('arabfy_app');
    expect((await pool.query('SELECT 1 FROM preview_tokens')).rowCount).toBe(0);
  });

  it('is gone with its version', async () => {
    const draft = await seedVersion(td, a.id);
    await tokens.create({ storeId: a.id, versionId: draft });
    await td.admin.query('DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [a.id, draft]);
    const left = await td.admin.query('SELECT 1 FROM preview_tokens WHERE theme_version_id = $1', [draft]);
    expect(left.rowCount).toBe(0);
  });
});

describe('from a preview host to a version', () => {
  it('<token>--<store> resolves to the store, then the token to its version', async () => {
    const made = await tokens.create({ storeId: a.id, versionId: versionA });
    const host = classifyHost(`${made.token}--${a.subdomain}.stores.localhost`, {
      platformDomain: 'arabfy.localhost',
      storesDomain: 'stores.localhost',
    });
    expect(host).toEqual({ kind: 'preview', token: made.token, subdomain: a.subdomain });
    if (host.kind !== 'preview') throw new Error('not a preview host');
    const store = await td.db.resolveStore(host.subdomain);
    expect(store?.id).toBe(a.id);
    expect(await tokens.resolve({ storeId: store?.id ?? '', token: host.token })).toBe(versionA);
    // The same token on the other store's host finds nothing.
    const other = await td.db.resolveStore(b.subdomain);
    expect(await tokens.resolve({ storeId: other?.id ?? '', token: host.token })).toBeUndefined();
  });
});
