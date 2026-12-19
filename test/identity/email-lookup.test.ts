// The stores module asks whether an account's address is proved (spec 8: a store
// is not approved before). The composition root fills that port from this lookup.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, freshIp, openSignups, registerAccount, type Harness } from './kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

describe('isEmailConfirmed', () => {
  it('is false for a new account, true once the code is confirmed', async () => {
    const a = await registerAccount(h);
    expect(await h.identity.isEmailConfirmed(a.accountId)).toBe(false);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = h.mail.sent.at(-1)?.code ?? '';
    await h.identity.confirmEmail(a.principal, { code });
    expect(await h.identity.isEmailConfirmed(a.accountId)).toBe(true);
  });

  it('is false for an unknown account and for anything that is not an id', async () => {
    expect(await h.identity.isEmailConfirmed('0192f0a0-0000-7000-8000-0000000000ff')).toBe(false);
    for (const junk of ['', 'x', "' OR true --"]) expect(await h.identity.isEmailConfirmed(junk)).toBe(false);
  });

  it('does not depend on the caller: another account confirming changes nothing', async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h, { ip: freshIp() });
    await h.identity.requestEmailConfirmation(b.principal);
    await h.identity.confirmEmail(b.principal, { code: h.mail.sent.at(-1)?.code ?? '' });
    expect(await h.identity.isEmailConfirmed(a.accountId)).toBe(false);
  });
});
