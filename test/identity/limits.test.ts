// IDN-4: after 5 failed logins or recoveries the 6th is refused for a time,
// per address and per account.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppError } from '../../src/kernel/errors.ts';
import {
  GOOD_PASSWORD,
  MINUTE,
  count,
  createHarness,
  freshEmail,
  freshIp,
  openSignups,
  outcomeOf,
  refusal,
  registerAccount,
  wrongCode,
  type Harness,
} from './kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

const WRONG = 'definitely not it';

async function failLogins(email: string, times: number, ip: () => string = freshIp): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    const error = await refusal(h.identity.login({ email, password: WRONG, ip: ip() }));
    expect(error.code).toBe('auth.refused');
  }
}

function expectRateLimited(error: AppError): void {
  expect(error.kind).toBe('limit');
  expect(error.code).toBe('auth.rate_limited');
  const wait = error.details?.['retryAfterSeconds'];
  expect(typeof wait === 'number' && wait > 0).toBe(true);
}

describe('IDN-4: attempt limits', () => {
  it('the 6th login for one account is refused, even with the right password', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 5);
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
  });

  it('the 5th failure is still an ordinary refusal, not yet a block', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 4);
    expect((await refusal(h.identity.login({ email: a.email, password: WRONG, ip: freshIp() }))).code).toBe(
      'auth.refused',
    );
  });

  it('the block lifts after its time', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 5);
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
    h.clock.advance(14 * MINUTE);
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
    h.clock.advance(2 * MINUTE);
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('refused attempts during the block do not extend it', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 5);
    for (let i = 0; i < 4; i += 1) {
      h.clock.advance(3 * MINUTE);
      expectRateLimited(await refusal(h.identity.login({ email: a.email, password: WRONG, ip: freshIp() })));
    }
    h.clock.advance(4 * MINUTE); // 16 minutes after the 5th failure
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('the limit is per account: other accounts are not blocked by it', async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h);
    await failLogins(a.email, 5);
    expect((await h.identity.login({ email: b.email, password: b.password, ip: freshIp() })).accountId).toBe(
      b.accountId,
    );
  });

  it('the limit is per address: one address failing against many accounts is blocked', async () => {
    const accounts = [await registerAccount(h), await registerAccount(h), await registerAccount(h)];
    const victim = await registerAccount(h);
    const ip = '203.0.113.7';
    for (let i = 0; i < 5; i += 1) {
      const target = accounts[i % accounts.length];
      if (target === undefined) throw new Error('no account');
      await refusal(h.identity.login({ email: target.email, password: WRONG, ip }));
    }
    expectRateLimited(await refusal(h.identity.login({ email: victim.email, password: victim.password, ip })));
    // The same person from another address is not blocked.
    expect((await h.identity.login({ email: victim.email, password: victim.password, ip: freshIp() })).accountId).toBe(
      victim.accountId,
    );
  });

  it('an address nobody registered is limited the same way, so the limit tells nothing', async () => {
    const email = freshEmail('ghost');
    await failLogins(email, 5);
    expectRateLimited(await refusal(h.identity.login({ email, password: WRONG, ip: freshIp() })));
  });

  it('spelling the address in another case does not dodge the limit', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 5);
    expectRateLimited(
      await refusal(h.identity.login({ email: `  ${a.email.toUpperCase()} `, password: a.password, ip: freshIp() })),
    );
  });

  it('failures older than the window are forgotten', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 4);
    h.clock.advance(16 * MINUTE);
    await failLogins(a.email, 4);
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('a successful login clears the account counter', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 4);
    await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    await failLogins(a.email, 4);
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('failed logins and failed recoveries share one budget', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 3);
    for (let i = 0; i < 2; i += 1) {
      const error = await refusal(
        h.identity.recover({ email: a.email, code: wrongCode(i), newPassword: GOOD_PASSWORD, ip: freshIp() }),
      );
      expect(error.code).toBe('auth.refused');
    }
    const code = a.recoveryCodes[0];
    if (code === undefined) throw new Error('no code');
    expectRateLimited(
      await refusal(h.identity.recover({ email: a.email, code, newPassword: GOOD_PASSWORD, ip: freshIp() })),
    );
  });

  it('5 wrong recovery codes block the 6th recovery, even with a right code', async () => {
    const a = await registerAccount(h);
    for (let i = 0; i < 5; i += 1) {
      await refusal(
        h.identity.recover({ email: a.email, code: wrongCode(i), newPassword: GOOD_PASSWORD, ip: freshIp() }),
      );
    }
    const code = a.recoveryCodes[0];
    if (code === undefined) throw new Error('no code');
    expectRateLimited(
      await refusal(h.identity.recover({ email: a.email, code, newPassword: GOOD_PASSWORD, ip: freshIp() })),
    );
    // And logging in is blocked too: it is the same account budget.
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
  });

  it('refused registrations count against the address', async () => {
    const taken = await registerAccount(h);
    const ip = '203.0.113.99';
    for (let i = 0; i < 5; i += 1) {
      await refusal(h.identity.register({ email: taken.email, password: GOOD_PASSWORD, ip }));
    }
    expectRateLimited(await refusal(h.identity.register({ email: freshEmail(), password: GOOD_PASSWORD, ip })));
  });

  it('a wrong current password on a password change counts too', async () => {
    const a = await registerAccount(h);
    for (let i = 0; i < 5; i += 1) {
      await refusal(
        h.identity.changePassword(a.principal, {
          sessionToken: a.sessionToken,
          currentPassword: WRONG,
          newPassword: 'a brand new password',
          ip: freshIp(),
        }),
      );
    }
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
  });

  it('parallel wrong logins cannot slip past the count', async () => {
    const a = await registerAccount(h);
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, () =>
        outcomeOf(h.identity.login({ email: a.email, password: WRONG, ip: freshIp() })),
      ),
    );
    expect(outcomes).not.toContain('ok');
    expectRateLimited(await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() })));
    const stored = await h.td.admin.query<{ failures: number }>(
      "SELECT failures FROM auth_attempts WHERE kind = 'account' ORDER BY failures DESC LIMIT 1",
    );
    expect(stored.rows[0]?.failures).toBeGreaterThanOrEqual(5);
  });

  it('the counters hold no e-mail address', async () => {
    const a = await registerAccount(h);
    await failLogins(a.email, 1);
    const r = await h.td.admin.query<{ subject: string }>('SELECT subject FROM auth_attempts');
    for (const row of r.rows) expect(row.subject).not.toContain('@');
    expect(await count(h, 'auth_attempts')).toBeGreaterThan(0);
  });
});
