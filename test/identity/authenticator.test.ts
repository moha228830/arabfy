// The SessionAuthenticator the HTTP edge uses (src/kernel/http/auth.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionAuthenticator } from '../../src/kernel/http/auth.ts';
import { DAY, createHarness, makeAdmin, openSignups, registerAccount, type Harness } from './kit.ts';

let h: Harness;
let authenticator: SessionAuthenticator;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
  authenticator = h.identity.authenticator;
});

afterAll(async () => {
  await h.td.drop();
});

describe('SessionAuthenticator', () => {
  it('turns a live token into the account principal', async () => {
    const a = await registerAccount(h);
    expect(await authenticator.authenticate(a.sessionToken)).toEqual({ kind: 'account', id: a.accountId });
  });

  // The merchant surface (/api and /v1) knows only accounts: an admin who owns a
  // store must be able to manage it as its owner. The platform_admin Principal
  // comes from the admin host alone (m7), through platformAdminOf.
  it('turns an admin account token into an ordinary account principal (merchant surface)', async () => {
    const a = await registerAccount(h);
    await makeAdmin(h, a.accountId);
    expect(await authenticator.authenticate(a.sessionToken)).toEqual({ kind: 'account', id: a.accountId });
  });

  it('turns an admin ticket for the live stream into an account principal too', async () => {
    const a = await registerAccount(h);
    await makeAdmin(h, a.accountId);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    expect(await h.identity.redeemStreamTicket(ticket)).toEqual({ kind: 'account', id: a.accountId });
  });

  it('answers undefined for an unknown, revoked or expired token', async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h);
    await h.identity.logout(b.sessionToken);
    expect(await authenticator.authenticate('A'.repeat(43))).toBeUndefined();
    expect(await authenticator.authenticate(b.sessionToken)).toBeUndefined();
    h.clock.advance(31 * DAY);
    expect(await authenticator.authenticate(a.sessionToken)).toBeUndefined();
  });

  it('answers undefined, never throws, for anything that is not a token', async () => {
    for (const junk of ['', ' ', 'Bearer abc', 'x'.repeat(42), 'x'.repeat(44), 'x'.repeat(100_000), '\u0000'.repeat(43), '"; DROP TABLE sessions; --', '../../etc/passwd', 'é'.repeat(43)]) {
      expect(await authenticator.authenticate(junk)).toBeUndefined();
    }
  });

  it('is case sensitive: a token in another case is another token', async () => {
    const a = await registerAccount(h);
    const swapped = a.sessionToken.replaceAll(/[a-z]/g, (c) => c.toUpperCase());
    if (swapped !== a.sessionToken) expect(await authenticator.authenticate(swapped)).toBeUndefined();
  });

  it('refreshes the idle timer on each use', async () => {
    const a = await registerAccount(h);
    for (let i = 0; i < 4; i += 1) {
      h.clock.advance(20 * DAY);
      expect(await authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
    }
  });

  it('serves many requests at once', async () => {
    const a = await registerAccount(h);
    const results = await Promise.all(Array.from({ length: 25 }, () => authenticator.authenticate(a.sessionToken)));
    expect(results.every((r) => r?.id === a.accountId)).toBe(true);
  });
});

describe('the admin-side lookup (for the admin host, m7)', () => {
  it('gives the platform_admin principal of an account that holds the flag', async () => {
    const a = await registerAccount(h);
    await makeAdmin(h, a.accountId);
    expect(await h.identity.platformAdminOf(a.accountId)).toEqual({ kind: 'platform_admin', id: a.accountId });
  });

  it('gives nothing for an ordinary account, an unknown id, or anything that is not an id', async () => {
    const a = await registerAccount(h);
    expect(await h.identity.platformAdminOf(a.accountId)).toBeUndefined();
    expect(await h.identity.platformAdminOf('0192f0a0-0000-7000-8000-0000000000ff')).toBeUndefined();
    for (const junk of ['', 'x', "' OR true --", 'é'.repeat(36)]) expect(await h.identity.platformAdminOf(junk)).toBeUndefined();
  });

  it('a demoted admin is nothing on the very next lookup', async () => {
    const a = await registerAccount(h);
    await makeAdmin(h, a.accountId);
    await h.td.admin.query('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [a.accountId]);
    expect(await h.identity.platformAdminOf(a.accountId)).toBeUndefined();
  });
});
