// E-mail confirmation (spec section 8): a 6-digit code goes to the account's
// own address through the MailSender port, lives 30 minutes, dies after too
// many wrong tries, and is stored only as a hash.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MINUTE,
  count,
  createHarness,
  dumpIdentityRows,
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

function lastCode(to: string): string {
  const mail = h.mail.sent.toReversed().find((m) => m.to === to);
  if (mail === undefined) throw new Error('no mail was sent');
  return mail.code;
}

describe('email confirmation', () => {
  it('a new account is unconfirmed and nothing is pending', async () => {
    const a = await registerAccount(h);
    expect(await h.identity.emailConfirmationStatus(a.principal)).toEqual({
      email: a.email,
      confirmed: false,
      pending: false,
    });
  });

  it('sends a 6-digit code to the account address only, and confirms with it', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = lastCode(a.email);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(h.mail.sent.filter((m) => m.to === a.email)).toHaveLength(1);
    expect((await h.identity.emailConfirmationStatus(a.principal)).pending).toBe(true);

    await h.identity.confirmEmail(a.principal, { code });
    expect(await h.identity.emailConfirmationStatus(a.principal)).toEqual({ email: a.email, confirmed: true, pending: false });
    expect((await h.identity.me(a.principal)).emailConfirmed).toBe(true);
  });

  it('stores the code as a hash, not the code', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = lastCode(a.email);
    const rows = await h.td.admin.query<{ code_hash: string }>('SELECT code_hash FROM email_confirmations WHERE account_id = $1', [
      a.accountId,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.rows[0]?.code_hash).not.toBe(code);
    expect(await dumpIdentityRows(h)).not.toContain(`"${code}"`);
    expect(rows.rows[0]?.code_hash).toBe(sha256Hex(`${a.accountId}:${code}`));
  });

  it('a wrong code is refused and the right one still works after it', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = lastCode(a.email);
    const wrong = code === '000000' ? '000001' : '000000';
    const error = await refusal(h.identity.confirmEmail(a.principal, { code: wrong }));
    expect(error.kind).toBe('invalid');
    expect(error.code).toBe('email_confirmation.code_refused');
    await h.identity.confirmEmail(a.principal, { code });
    expect((await h.identity.emailConfirmationStatus(a.principal)).confirmed).toBe(true);
  });

  it('the code dies after five wrong tries, even for the right code', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = lastCode(a.email);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i += 1) {
      await refusal(h.identity.confirmEmail(a.principal, { code: wrong }));
    }
    expect((await refusal(h.identity.confirmEmail(a.principal, { code }))).code).toBe(
      'email_confirmation.code_refused',
    );
    expect((await h.identity.emailConfirmationStatus(a.principal)).confirmed).toBe(false);
    // A new code starts again.
    await h.identity.requestEmailConfirmation(a.principal);
    await h.identity.confirmEmail(a.principal, { code: lastCode(a.email) });
    expect((await h.identity.emailConfirmationStatus(a.principal)).confirmed).toBe(true);
  });

  it('the code lasts 30 minutes', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const early = lastCode(a.email);
    h.clock.advance(29 * MINUTE);
    await h.identity.confirmEmail(a.principal, { code: early });
    expect((await h.identity.emailConfirmationStatus(a.principal)).confirmed).toBe(true);

    const b = await registerAccount(h);
    await h.identity.requestEmailConfirmation(b.principal);
    const late = lastCode(b.email);
    h.clock.advance(31 * MINUTE);
    expect((await refusal(h.identity.confirmEmail(b.principal, { code: late }))).code).toBe(
      'email_confirmation.code_refused',
    );
    expect((await h.identity.emailConfirmationStatus(b.principal)).pending).toBe(false);
  });

  it('a new request replaces the old code', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const first = lastCode(a.email);
    await h.identity.requestEmailConfirmation(a.principal);
    const second = lastCode(a.email);
    if (first !== second) {
      expect((await refusal(h.identity.confirmEmail(a.principal, { code: first }))).code).toBe(
        'email_confirmation.code_refused',
      );
    }
    await h.identity.confirmEmail(a.principal, { code: second });
    expect(await count(h, 'email_confirmations', `account_id = '${a.accountId}' AND consumed_at IS NULL`)).toBe(0);
  });

  it('a code works once', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    const code = lastCode(a.email);
    await h.identity.confirmEmail(a.principal, { code });
    expect((await refusal(h.identity.confirmEmail(a.principal, { code }))).kind).toBe('conflict');
  });

  it("one account's code does not confirm another account", async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    await h.identity.requestEmailConfirmation(b.principal);
    const error = await refusal(h.identity.confirmEmail(b.principal, { code: lastCode(a.email) }));
    // Unless the two random codes happen to be equal, which is the same code for a different row.
    if (lastCode(a.email) !== lastCode(b.email)) expect(error.code).toBe('email_confirmation.code_refused');
    expect((await h.identity.emailConfirmationStatus(a.principal)).confirmed).toBe(false);
  });

  it('asking again once confirmed is a conflict, and sends nothing', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    await h.identity.confirmEmail(a.principal, { code: lastCode(a.email) });
    const sent = h.mail.sent.length;
    expect((await refusal(h.identity.requestEmailConfirmation(a.principal))).code).toBe('email_confirmation.already_confirmed');
    expect(h.mail.sent).toHaveLength(sent);
  });

  it('a mail that cannot be sent leaves no pending code and says so', async () => {
    const a = await registerAccount(h);
    h.mail.failNext();
    const error = await refusal(h.identity.requestEmailConfirmation(a.principal));
    expect(error.kind).toBe('unavailable');
    expect(error.code).toBe('email_confirmation.send_failed');
    expect((await h.identity.emailConfirmationStatus(a.principal)).pending).toBe(false);
    // The cause is not shown to the caller.
    expect(JSON.stringify({ m: error.message, d: error.details })).not.toContain('mail is down');
  });

  it('allows a few sends an hour and then asks to wait', async () => {
    const a = await registerAccount(h);
    for (let i = 0; i < 5; i += 1) await h.identity.requestEmailConfirmation(a.principal);
    const error = await refusal(h.identity.requestEmailConfirmation(a.principal));
    expect(error.kind).toBe('limit');
    expect(error.code).toBe('email_confirmation.too_many_requests');
    h.clock.advance(61 * MINUTE);
    await h.identity.requestEmailConfirmation(a.principal);
  });

  it('needs a principal', async () => {
    expect((await refusal(h.identity.requestEmailConfirmation(undefined))).kind).toBe('unauthenticated');
    expect((await refusal(h.identity.confirmEmail(undefined, { code: '123456' }))).kind).toBe('unauthenticated');
    expect((await refusal(h.identity.emailConfirmationStatus(undefined))).kind).toBe('unauthenticated');
  });

  it('a code that is not six digits is refused without touching the database', async () => {
    const a = await registerAccount(h);
    await h.identity.requestEmailConfirmation(a.principal);
    for (const bad of ['', '12345', '1234567', 'abcdef', ' 123456 x']) {
      expect((await refusal(h.identity.confirmEmail(a.principal, { code: bad }))).code).toBe(
        'email_confirmation.code_refused',
      );
    }
    expect(await count(h, 'email_confirmations', `account_id = '${a.accountId}' AND attempts > 0`)).toBe(0);
  });
});
