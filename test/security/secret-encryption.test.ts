// SEC-16 (spec 13, 18.1): provider secrets are encrypted in the database with a key kept outside it (AES-256-GCM). A row
// copied without the key cannot be read, a row moved to another store or name cannot be read, and rotating the key
// re-encrypts the rows while the old key still reads them, so nothing stops while it runs.
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseKeyring, type Keyring } from '../../src/kernel/secrets/keyring.ts';
import { openSecret, sealSecret } from '../../src/kernel/secrets/envelope.ts';
import { rotateSecrets } from '../../src/kernel/secrets/rotate.ts';
import { createSecretStore, type SecretStore } from '../../src/kernel/secrets/store.ts';
import { insertStore } from '../support/tenant-tables.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

const newKey = (): string => randomBytes(32).toString('base64');
const ring = (active: string, keys: Record<string, string>): Keyring =>
  parseKeyring(Object.entries(keys).map(([id, key]) => `${id}:${key}`).join(','), active);

const K1 = newKey();
const K2 = newKey();
const PLAINTEXT = 'sk_live_provider-credential-0123456789';

let td: TestDatabase;
let storeA: string;
let storeB: string;
beforeAll(async () => {
  td = await createTestDatabase();
  storeA = await insertStore(td, 'secrets-a');
  storeB = await insertStore(td, 'secrets-b');
});
afterAll(async () => {
  await td.drop();
});

const rowsOf = async (): Promise<pg.QueryResultRow[]> => (await td.admin.query('SELECT store_id, name, key_id, envelope FROM store_secrets ORDER BY store_id, name')).rows;

describe('the keys', () => {
  it('reads a list of id:base64 keys and names the active one', () => {
    const keyring = ring('k2', { k1: K1, k2: K2 });
    expect(keyring.activeId).toBe('k2');
    expect(keyring.has('k1')).toBe(true);
    expect(keyring.has('k3')).toBe(false);
  });

  it.each([
    ['a key that is not 32 bytes', `k1:${randomBytes(16).toString('base64')}`, 'k1'],
    ['an active id that is not in the list', `k1:${K1}`, 'k9'],
    ['the same id twice', `k1:${K1},k1:${K2}`, 'k1'],
    ['an empty list', '', 'k1'],
    ['an id with a bad shape', `K 1:${K1}`, 'K 1'],
  ])('refuses %s, and says nothing of the key material', (_what, keys, active) => {
    let message = '';
    try {
      parseKeyring(keys, active);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).not.toBe('');
    expect(message).not.toContain(K1);
    expect(message).not.toContain(K2);
  });
});

describe('the envelope', () => {
  const owner = { storeId: '11111111-1111-4111-8111-111111111111', name: 'gateway_key' };
  const keyring = ring('k1', { k1: K1 });

  it('does not contain the secret, and carries the id of the key that sealed it', () => {
    const envelope = sealSecret(keyring, owner, PLAINTEXT);
    expect(envelope).not.toContain(PLAINTEXT);
    expect(envelope.split(':')[1]).toBe('k1');
    expect(openSecret(keyring, owner, envelope)).toBe(PLAINTEXT);
  });

  it('uses a fresh random IV for each value, so equal secrets look different', () => {
    const a = sealSecret(keyring, owner, PLAINTEXT);
    const b = sealSecret(keyring, owner, PLAINTEXT);
    expect(a).not.toBe(b);
    expect(a.split(':')[2]).not.toBe(b.split(':')[2]);
    expect(Buffer.from(a.split(':')[2] ?? '', 'base64url')).toHaveLength(12);
  });

  it('cannot be read without the key, with another key, or after any byte changed', () => {
    const envelope = sealSecret(keyring, owner, PLAINTEXT);
    expect(() => openSecret(ring('k1', { k1: newKey() }), owner, envelope)).toThrow();
    expect(() => openSecret(ring('k2', { k2: K2 }), owner, envelope)).toThrow();
    const parts = envelope.split(':');
    const flipped = Buffer.from(parts[3] ?? '', 'base64url');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(() => openSecret(keyring, owner, [...parts.slice(0, 3), flipped.toString('base64url')].join(':'))).toThrow();
  });

  it('is bound to its owner: another store or another name fails to open it', () => {
    const envelope = sealSecret(keyring, owner, PLAINTEXT);
    expect(() => openSecret(keyring, { ...owner, storeId: '22222222-2222-4222-8222-222222222222' }, envelope)).toThrow();
    expect(() => openSecret(keyring, { ...owner, name: 'other_key' }, envelope)).toThrow();
  });

  it('never puts the secret or a key into an error', () => {
    const envelope = sealSecret(keyring, owner, PLAINTEXT);
    let message = '';
    try {
      openSecret(keyring, { ...owner, name: 'other_key' }, envelope);
    } catch (error) {
      message = String(error);
    }
    expect(message).not.toContain(PLAINTEXT);
    expect(message).not.toContain(K1);
  });
});

describe('the table', () => {
  let secrets: SecretStore;
  beforeAll(() => {
    secrets = createSecretStore({ db: td.db, keyring: ring('k1', { k1: K1 }) });
  });

  it('keeps only ciphertext: a copied row without the key reads as nothing', async () => {
    await secrets.put(storeA, 'gateway_key', PLAINTEXT);
    const [row] = await rowsOf();
    expect(JSON.stringify(row)).not.toContain(PLAINTEXT);
    expect(row?.['key_id']).toBe('k1');
    expect(() => openSecret(ring('k1', { k1: newKey() }), { storeId: storeA, name: 'gateway_key' }, String(row?.['envelope']))).toThrow();
    expect(await secrets.get(storeA, 'gateway_key')).toBe(PLAINTEXT);
  });

  it('replaces a value, and finds none for a name never stored', async () => {
    await secrets.put(storeA, 'gateway_key', 'second-value');
    expect(await secrets.get(storeA, 'gateway_key')).toBe('second-value');
    expect(await secrets.get(storeA, 'never_stored')).toBeUndefined();
  });

  it('shows a store only its own secrets', async () => {
    await secrets.put(storeB, 'gateway_key', 'store-b-value');
    expect(await secrets.get(storeA, 'gateway_key')).toBe('second-value');
    expect(await secrets.get(storeB, 'gateway_key')).toBe('store-b-value');
    const seen = await td.db.withStore(storeB, async (tx) => (await sql<{ store_id: string }>`SELECT store_id FROM store_secrets`.execute(tx)).rows);
    expect(seen).toEqual([{ store_id: storeB }]);
  });

  it('does not open a row moved to another store', async () => {
    await td.admin.query('UPDATE store_secrets SET name = $1 WHERE store_id = $2 AND name = $3', ['moved_key', storeA, 'gateway_key']);
    await expect(secrets.get(storeA, 'moved_key')).rejects.toThrow();
    await td.admin.query('UPDATE store_secrets SET name = $1 WHERE store_id = $2 AND name = $3', ['gateway_key', storeA, 'moved_key']);
    await td.admin.query('DELETE FROM store_secrets WHERE store_id = $1', [storeB]);
    await td.admin.query(
      `INSERT INTO store_secrets (store_id, name, key_id, envelope) SELECT $1, name, key_id, envelope FROM store_secrets WHERE store_id = $2`,
      [storeB, storeA],
    );
    await expect(secrets.get(storeB, 'gateway_key')).rejects.toThrow();
    await td.admin.query('DELETE FROM store_secrets WHERE store_id = $1', [storeB]);
  });

  it('removes a secret', async () => {
    await secrets.remove(storeA, 'gateway_key');
    expect(await secrets.get(storeA, 'gateway_key')).toBeUndefined();
  });
});

describe('rotating the key', () => {
  const names = ['a_key', 'b_key', 'c_key'];
  beforeAll(async () => {
    await td.admin.query('DELETE FROM store_secrets');
    const old = createSecretStore({ db: td.db, keyring: ring('k1', { k1: K1 }) });
    for (const storeId of [storeA, storeB]) for (const name of names) await old.put(storeId, name, `${name}-of-${storeId}`);
  });

  it('keeps every secret readable while both keys are in the list, before any row is moved', async () => {
    const both = createSecretStore({ db: td.db, keyring: ring('k2', { k1: K1, k2: K2 }) });
    expect(await both.get(storeA, 'a_key')).toBe(`a_key-of-${storeA}`);
    await both.put(storeA, 'new_key', 'written-with-the-new-key');
    expect((await rowsOf()).find((r) => r['name'] === 'new_key')?.['key_id']).toBe('k2');
    await both.remove(storeA, 'new_key');
  });

  it('re-encrypts the rows in batches, reads keep working meanwhile, and a second run has nothing to do', async () => {
    const keyring = ring('k2', { k1: K1, k2: K2 });
    const reader = createSecretStore({ db: td.db, keyring });
    const reading = (async (): Promise<string[]> => {
      const seen: string[] = [];
      for (let i = 0; i < 20; i += 1) for (const name of names) seen.push((await reader.get(storeA, name)) ?? 'MISSING');
      return seen;
    })();
    const first = await rotateSecrets({ db: td.db, keyring, batchSize: 2 });
    expect(first).toEqual({ rotated: 6 });
    expect((await reading).filter((value) => !value.endsWith(storeA))).toEqual([]);
    expect((await rowsOf()).map((r) => r['key_id'])).toEqual(Array(6).fill('k2'));
    expect(await rotateSecrets({ db: td.db, keyring, batchSize: 2 })).toEqual({ rotated: 0 });
  });

  it('reads with the old key gone from the list once every row is moved', async () => {
    const alone = createSecretStore({ db: td.db, keyring: ring('k2', { k2: K2 }) });
    expect(await alone.get(storeB, 'c_key')).toBe(`c_key-of-${storeB}`);
  });

  it('stops and names the row, not the secret, when a row needs a key that is not in the list', async () => {
    const lone = createSecretStore({ db: td.db, keyring: ring('k3', { k3: newKey() }) });
    await lone.put(storeA, 'orphan_key', PLAINTEXT);
    let message = '';
    try {
      await rotateSecrets({ db: td.db, keyring: ring('k2', { k2: K2 }), batchSize: 2 });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('orphan_key');
    expect(message).toContain('k3');
    expect(message).not.toContain(PLAINTEXT);
  });
});
