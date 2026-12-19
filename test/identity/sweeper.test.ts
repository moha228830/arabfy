// The identity sweeper: deletes what has expired (sessions, stream tickets,
// confirmation codes, old attempt counters) and nothing else. It is a use case
// the worker will call later; nothing schedules it yet. It must never delete
// something a rule still reads: the hourly cap on confirmation codes counts
// rows from the last hour, so a code expired for under an hour stays.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY, HOUR, MINUTE, SECOND, count, createHarness, freshIp, openSignups, refusal, registerAccount, wrongCode, type Harness } from './kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

async function fail(email: string, times: number): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await h.identity.recover({ email, code: wrongCode(i), newPassword: 'another long secret', ip: freshIp() }).catch(() => undefined);
  }
}

describe('sessions', () => {
  it('deletes a session that has been idle past its 30 days, and keeps the live ones', async () => {
    const idle = await registerAccount(h);
    h.clock.advance(20 * DAY);
    const live = await registerAccount(h);
    h.clock.advance(11 * DAY);
    const before = await count(h, 'sessions');
    const result = await h.identity.sweepExpired();
    expect(result.sessions).toBe(1);
    expect(await count(h, 'sessions')).toBe(before - 1);
    expect(await count(h, 'sessions', `account_id = '${idle.accountId}'`)).toBe(0);
    expect(await count(h, 'sessions', `account_id = '${live.accountId}'`)).toBe(1);
    expect(await h.identity.authenticator.authenticate(live.sessionToken)).toEqual(live.principal);
  });

  it('keeps a revoked session until it would have expired anyway', async () => {
    const a = await registerAccount(h);
    await h.identity.logout(a.sessionToken);
    await h.identity.sweepExpired();
    expect(await count(h, 'sessions', `account_id = '${a.accountId}'`)).toBe(1);
    h.clock.advance(31 * DAY);
    await h.identity.sweepExpired();
    expect(await count(h, 'sessions', `account_id = '${a.accountId}'`)).toBe(0);
  });

  it('never deletes an account, its recovery codes or the sign-up settings', async () => {
    const a = await registerAccount(h);
    h.clock.advance(400 * DAY);
    const codes = await count(h, 'recovery_codes', `account_id = '${a.accountId}'`);
    await h.identity.sweepExpired();
    expect(await count(h, 'accounts', `id = '${a.accountId}'`)).toBe(1);
    expect(await count(h, 'recovery_codes', `account_id = '${a.accountId}'`)).toBe(codes);
    expect(await count(h, 'identity_settings')).toBe(1);
  });
});

describe('stream tickets', () => {
  it('deletes a ticket past its 60 seconds, used or not, and keeps a live one', async () => {
    const a = await registerAccount(h);
    const old = await h.identity.issueStreamTicket(a.sessionToken);
    await h.identity.redeemStreamTicket(old.ticket);
    await h.identity.issueStreamTicket(a.sessionToken);
    h.clock.advance(61 * SECOND);
    const fresh = await h.identity.issueStreamTicket(a.sessionToken);
    const result = await h.identity.sweepExpired();
    expect(result.streamTickets).toBeGreaterThanOrEqual(2);
    expect(await count(h, 'stream_tickets', `session_id = (SELECT id FROM sessions WHERE account_id = '${a.accountId}')`)).toBe(1);
    expect((await h.identity.redeemStreamTicket(fresh.ticket))?.id).toBe(a.accountId);
  });

  it('deletes the tickets of a session it deletes, so the session can go', async () => {
    const a = await registerAccount(h);
    await h.identity.issueStreamTicket(a.sessionToken);
    h.clock.advance(31 * DAY);
    const result = await h.identity.sweepExpired();
    expect(result.sessions).toBeGreaterThanOrEqual(1);
    expect(await count(h, 'sessions', `account_id = '${a.accountId}'`)).toBe(0);
    expect(await count(h, 'stream_tickets', `session_id NOT IN (SELECT id FROM sessions)`)).toBe(0);
  });
});

describe('e-mail confirmation codes', () => {
  it('deletes a code that expired more than an hour ago', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    h.clock.advance(30 * MINUTE + HOUR + SECOND);
    const result = await h.identity.sweepExpired();
    expect(result.emailConfirmations).toBeGreaterThanOrEqual(1);
    expect(await count(h, 'email_confirmations', `account_id = '${a.accountId}'`)).toBe(0);
  });

  it('keeps a code that expired minutes ago: the hourly cap of five still counts it', async () => {
    const a = await registerAccount(h);
    for (let i = 0; i < 5; i += 1) {
      await h.identity.requestEmailConfirmation(a.principal);
      h.clock.advance(SECOND);
    }
    h.clock.advance(31 * MINUTE);
    await h.identity.sweepExpired();
    expect(await count(h, 'email_confirmations', `account_id = '${a.accountId}'`)).toBe(5);
    const error = await refusal(h.identity.requestEmailConfirmation(a.principal));
    expect(error.code).toBe('email_confirmation.too_many_requests');
  });

  it('keeps a live code', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    await h.identity.sweepExpired();
    expect(await count(h, 'email_confirmations', `account_id = '${a.accountId}'`)).toBe(1);
  });
});

describe('attempt counters', () => {
  it('deletes a counter whose window is over and that is not blocked, and keeps one still counting', async () => {
    const quiet = await registerAccount(h);
    await fail(quiet.email, 2);
    h.clock.advance(16 * MINUTE);
    const counting = await registerAccount(h);
    await fail(counting.email, 2);
    const before = await count(h, 'auth_attempts');
    const result = await h.identity.sweepExpired();
    expect(result.authAttempts).toBeGreaterThanOrEqual(1);
    expect(await count(h, 'auth_attempts')).toBeLessThan(before);
    expect(await count(h, 'auth_attempts', 'failures = 2')).toBeGreaterThanOrEqual(1);
  });

  it('keeps a block that has not ended, even when its window is over, and deletes it after', async () => {
    const a = await registerAccount(h);
    await fail(a.email, 6);
    const blocked = await count(h, 'auth_attempts', 'blocked_until IS NOT NULL');
    expect(blocked).toBeGreaterThanOrEqual(1);
    h.clock.advance(5 * MINUTE);
    await h.identity.sweepExpired();
    expect(await count(h, 'auth_attempts', 'blocked_until IS NOT NULL')).toBe(blocked);
    h.clock.advance(16 * MINUTE);
    await h.identity.sweepExpired();
    expect(await count(h, 'auth_attempts', 'blocked_until IS NOT NULL')).toBe(0);
  });
});

describe('the sweep itself', () => {
  it('is idempotent: a second run finds nothing', async () => {
    h.clock.advance(400 * DAY);
    await h.identity.sweepExpired();
    expect(await h.identity.sweepExpired()).toEqual({ sessions: 0, streamTickets: 0, emailConfirmations: 0, authAttempts: 0 });
  });

  it('works through a backlog in batches, and counts what it removed', async () => {
    for (let i = 0; i < 5; i += 1) await registerAccount(h);
    h.clock.advance(31 * DAY);
    const total = await count(h, 'sessions', `expires_at <= '${h.clock.now().toISOString()}'`);
    const result = await h.identity.sweepExpired({ batchSize: 2 });
    expect(result.sessions).toBe(total);
    expect(await count(h, 'sessions', `expires_at <= '${h.clock.now().toISOString()}'`)).toBe(0);
  });

  it('refuses a batch size that is not a positive whole number', async () => {
    for (const batchSize of [0, -1, 1.5, Number.NaN]) {
      await expect(h.identity.sweepExpired({ batchSize })).rejects.toThrow();
    }
  });
});
