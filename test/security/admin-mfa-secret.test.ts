// SEC-16 (spec 8, 13): the second-step (TOTP) secret of an admin is sealed in the database like every secret, bound to its
// account: a copied row cannot be read without the key, an envelope moved to another account does not open, enrolment refuses
// when no key is configured, rows written before sealing are sealed by a re-runnable step, and a key rotation moves them too.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../../src/modules/admin/domain/totp.ts';
import { openPlatformSecret } from '../../src/kernel/secrets/platform.ts';
import { parseKeyring } from '../../src/kernel/secrets/keyring.ts';
import { rotateAdminMfa, sealLegacyAdminMfa } from '../../src/kernel/secrets/admin-mfa.ts';
import { createAdminRig, makeAdminAccount, PASSWORD, signInAdmin, freshIp, type AdminRig } from '../admin/kit.ts';

const key = (): string => randomBytes(32).toString('base64');
const K1 = key();
const K2 = key();
const ring = (active: string, keys: Record<string, string>) => parseKeyring(Object.entries(keys).map(([id, k]) => `${id}:${k}`).join(','), active);

let rig: AdminRig;
beforeAll(async () => {
  rig = await createAdminRig(undefined, ring('k1', { k1: K1 }));
});
afterAll(async () => {
  await rig.stores.td.drop();
});

const rowOf = async (accountId: string) => (await rig.stores.td.admin.query('SELECT secret, secret_envelope, secret_key_id FROM admin_mfa WHERE account_id = $1', [accountId])).rows[0];

describe('the sealed second-step secret', () => {
  it('is stored as an envelope only: no plaintext, unreadable without the key, and sign-in still works', async () => {
    const signed = await signInAdmin(rig);
    const row = await rowOf(signed.account.accountId);
    expect(row?.secret).toBeNull();
    expect(JSON.stringify(row)).not.toContain(signed.secret);
    expect(row?.secret_key_id).toBe('k1');
    expect(() => openPlatformSecret(ring('k1', { k1: key() }), 'admin_mfa', signed.account.accountId, row?.secret_envelope)).toThrow();
    expect(openPlatformSecret(ring('k1', { k1: K1 }), 'admin_mfa', signed.account.accountId, row?.secret_envelope)).toBe(signed.secret);
    expect(signed.sessionToken).not.toBe('');
  });

  it('does not open for another account: an envelope moved between rows fails the sign-in', async () => {
    const first = await signInAdmin(rig);
    const second = await signInAdmin(rig);
    const own = (await rowOf(second.account.accountId))?.secret_envelope;
    const moved = (await rowOf(first.account.accountId))?.secret_envelope;
    await rig.stores.td.admin.query('UPDATE admin_mfa SET secret_envelope = $1 WHERE account_id = $2', [moved, second.account.accountId]);
    rig.stores.clock.advance(60_000);
    await expect(rig.admin.signIn({ email: second.account.email, password: PASSWORD, ip: freshIp(), code: totpCode(first.secret, rig.stores.clock.now()) })).rejects.toThrow();
    await rig.stores.td.admin.query('UPDATE admin_mfa SET secret_envelope = $1 WHERE account_id = $2', [own, second.account.accountId]);
  });

  it('refuses to enrol when no key is configured, and says why', async () => {
    const bare = await createAdminRig(undefined, null);
    try {
      const account = await makeAdminAccount(bare);
      await expect(bare.admin.signIn({ email: account.email, password: PASSWORD, ip: freshIp() })).rejects.toThrow(/SECRETS_KEYS/u);
    } finally {
      await bare.stores.td.drop();
    }
  });
});

describe('rows from before sealing, and rotation', () => {
  const PLAIN = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  let accountId = '';
  beforeAll(async () => {
    accountId = (await makeAdminAccount(rig)).accountId;
    await rig.stores.td.admin.query('INSERT INTO admin_mfa (account_id, secret, created_at, confirmed_at) VALUES ($1, $2, now(), now())', [accountId, PLAIN]);
  });

  it('are sealed by a step that can be run again', async () => {
    const keyring = ring('k1', { k1: K1 });
    expect((await sealLegacyAdminMfa({ db: rig.stores.td.db, keyring })).sealed).toBeGreaterThanOrEqual(1);
    const row = await rowOf(accountId);
    expect(row?.secret).toBeNull();
    expect(openPlatformSecret(keyring, 'admin_mfa', accountId, row?.secret_envelope)).toBe(PLAIN);
    expect(await sealLegacyAdminMfa({ db: rig.stores.td.db, keyring })).toEqual({ sealed: 0 });
  });

  it('are moved to the active key by the rotation, which can also be run again', async () => {
    const keyring = ring('k2', { k1: K1, k2: K2 });
    expect((await rotateAdminMfa({ db: rig.stores.td.db, keyring })).rotated).toBeGreaterThanOrEqual(1);
    const row = await rowOf(accountId);
    expect(row?.secret_key_id).toBe('k2');
    expect(openPlatformSecret(ring('k2', { k2: K2 }), 'admin_mfa', accountId, row?.secret_envelope)).toBe(PLAIN);
    expect(await rotateAdminMfa({ db: rig.stores.td.db, keyring })).toEqual({ rotated: 0 });
  });
});
