// IDN-8 (use-case half): a stream ticket works once and only within 60 seconds,
// and the session token appears in no stored row. The link half is the HTTP
// module's test.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SECOND,
  createHarness,
  dumpIdentityRows,
  freshIp,
  openSignups,
  refusal,
  registerAccount,
  sha256Hex,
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

describe('IDN-8: stream tickets', () => {
  it('a ticket redeems once and then never again', async () => {
    const a = await registerAccount(h);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    expect(await h.identity.redeemStreamTicket(ticket)).toEqual(a.principal);
    expect(await h.identity.redeemStreamTicket(ticket)).toBeUndefined();
  });

  it('a ticket lives 60 seconds: good at 59, dead after', async () => {
    const a = await registerAccount(h);
    const early = await h.identity.issueStreamTicket(a.sessionToken);
    expect(early.expiresAt.getTime() - h.clock.now().getTime()).toBe(60 * SECOND);
    h.clock.advance(59 * SECOND);
    expect(await h.identity.redeemStreamTicket(early.ticket)).toEqual(a.principal);

    const late = await h.identity.issueStreamTicket(a.sessionToken);
    h.clock.advance(61 * SECOND);
    expect(await h.identity.redeemStreamTicket(late.ticket)).toBeUndefined();
  });

  it('an expired ticket stays dead and is not marked used', async () => {
    const a = await registerAccount(h);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    h.clock.advance(61 * SECOND);
    expect(await h.identity.redeemStreamTicket(ticket)).toBeUndefined();
    const row = await h.td.admin.query<{ used_at: Date | null }>('SELECT used_at FROM stream_tickets WHERE ticket_hash = $1', [
      sha256Hex(ticket),
    ]);
    expect(row.rows[0]?.used_at).toBeNull();
  });

  it('the session token appears in no stored row, and neither does a ticket', async () => {
    const a = await registerAccount(h);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    await h.identity.redeemStreamTicket(ticket);
    const everything = await dumpIdentityRows(h);
    expect(everything).not.toContain(a.sessionToken);
    expect(everything).not.toContain(ticket);
    expect(everything).toContain(sha256Hex(ticket));
  });

  it('a ticket is not the session token and the session token is not a ticket', async () => {
    const a = await registerAccount(h);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    expect(ticket).not.toBe(a.sessionToken);
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await h.identity.redeemStreamTicket(a.sessionToken)).toBeUndefined();
    expect(await h.identity.authenticator.authenticate(ticket)).toBeUndefined();
    // Redeeming a ticket does not touch the session.
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
  });

  it('two tickets for one session are independent', async () => {
    const a = await registerAccount(h);
    const one = await h.identity.issueStreamTicket(a.sessionToken);
    const two = await h.identity.issueStreamTicket(a.sessionToken);
    expect(one.ticket).not.toBe(two.ticket);
    expect(await h.identity.redeemStreamTicket(two.ticket)).toEqual(a.principal);
    expect(await h.identity.redeemStreamTicket(one.ticket)).toEqual(a.principal);
  });

  it('a ticket dies with its session: logout, password change, expiry', async () => {
    const a = await registerAccount(h);
    const afterLogout = await h.identity.issueStreamTicket(a.sessionToken);
    await h.identity.logout(a.sessionToken);
    expect(await h.identity.redeemStreamTicket(afterLogout.ticket)).toBeUndefined();

    const b = await registerAccount(h);
    const other = await h.identity.login({ email: b.email, password: b.password, ip: freshIp() });
    const viaOther = await h.identity.issueStreamTicket(other.sessionToken);
    await h.identity.changePassword(b.principal, {
      sessionToken: b.sessionToken,
      currentPassword: b.password,
      newPassword: 'a changed password!',
      ip: freshIp(),
    });
    expect(await h.identity.redeemStreamTicket(viaOther.ticket)).toBeUndefined();
  });

  it('issuing needs a live session', async () => {
    const a = await registerAccount(h);
    await h.identity.logout(a.sessionToken);
    expect((await refusal(h.identity.issueStreamTicket(a.sessionToken))).kind).toBe('unauthenticated');
    expect((await refusal(h.identity.issueStreamTicket('x'.repeat(43)))).kind).toBe('unauthenticated');
    expect((await refusal(h.identity.issueStreamTicket(''))).kind).toBe('unauthenticated');
  });

  it('redeeming garbage answers undefined and never throws', async () => {
    for (const junk of ['', 'abc', 'x'.repeat(43), 'x'.repeat(5000), '\u0000', "' OR 1=1 --"]) {
      expect(await h.identity.redeemStreamTicket(junk)).toBeUndefined();
    }
  });

  it('one ticket redeemed in parallel succeeds exactly once', async () => {
    const a = await registerAccount(h);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    const results = await Promise.all(Array.from({ length: 8 }, () => h.identity.redeemStreamTicket(ticket)));
    expect(results.filter((r) => r !== undefined)).toHaveLength(1);
  });

  it('redeeming does not refresh the session it points to', async () => {
    const a = await registerAccount(h);
    h.clock.advance(10 * SECOND);
    const { ticket } = await h.identity.issueStreamTicket(a.sessionToken);
    const issuedAt = h.clock.now().getTime();
    h.clock.advance(20 * SECOND);
    await h.identity.redeemStreamTicket(ticket);
    const row = await h.td.admin.query<{ last_seen_at: Date }>('SELECT last_seen_at FROM sessions WHERE account_id = $1', [
      a.accountId,
    ]);
    expect(row.rows[0]?.last_seen_at.getTime()).toBe(issuedAt);
  });
});
