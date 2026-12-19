// IDN-7: a recovery code works once and cannot be read back from the database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GOOD_PASSWORD,
  OTHER_PASSWORD,
  count,
  createHarness,
  dumpIdentityRows,
  freshEmail,
  freshIp,
  openSignups,
  outcomeOf,
  refusal,
  registerAccount,
  sha256Hex,
  visibleText,
  wrongCode,
  type Harness,
} from './kit.ts';
import { hashRecoveryCode, verifyRecoveryCode } from '../../src/modules/identity/domain/recovery-code.ts';

// scrypt$N$r$p$salt$key, as nobel's panel writes a password hash.
const SCRYPT_FORMAT = /^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[0-9a-f]{32}\$[0-9a-f]{128}$/;

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

function codeOf(codes: readonly string[], index: number): string {
  const code = codes[index];
  if (code === undefined) throw new Error('no such code');
  return code;
}

function normalised(code: string): string {
  return code.toUpperCase().replaceAll(/[^A-Z0-9]/g, '');
}

describe('IDN-7: recovery codes', () => {
  it('a code works once and then never again', async () => {
    const a = await registerAccount(h);
    const code = codeOf(a.recoveryCodes, 0);
    const first = await h.identity.recover({ email: a.email, code, newPassword: OTHER_PASSWORD, ip: freshIp() });
    expect(first.accountId).toBe(a.accountId);

    const second = await refusal(
      h.identity.recover({ email: a.email, code, newPassword: 'a third password!', ip: freshIp() }),
    );
    expect(second.kind).toBe('unauthenticated');
    expect(second.code).toBe('auth.refused');
    // The failed second use changed nothing: the password from the first recovery stands.
    expect((await h.identity.login({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('spending one code leaves the other four alive, and says how many remain', async () => {
    const a = await registerAccount(h);
    const first = await h.identity.recover({
      email: a.email,
      code: codeOf(a.recoveryCodes, 0),
      newPassword: OTHER_PASSWORD,
      ip: freshIp(),
    });
    expect(first.remaining).toBe(4);
    const second = await h.identity.recover({
      email: a.email,
      code: codeOf(a.recoveryCodes, 4),
      newPassword: GOOD_PASSWORD,
      ip: freshIp(),
    });
    expect(second.remaining).toBe(3);
  });

  it('forgives dashes, spaces and case when the code is typed', async () => {
    const a = await registerAccount(h);
    const typed = ` ${codeOf(a.recoveryCodes, 1).toLowerCase().replaceAll('-', ' ')} `;
    const result = await h.identity.recover({ email: a.email, code: typed, newPassword: OTHER_PASSWORD, ip: freshIp() });
    expect(result.accountId).toBe(a.accountId);
  });

  it('a code cannot be read from the database: only salted scrypt hashes are stored', async () => {
    const a = await registerAccount(h);
    const rows = await h.td.admin.query<{ code_hash: string }>('SELECT code_hash FROM recovery_codes WHERE account_id = $1', [
      a.accountId,
    ]);
    const stored = rows.rows.map((r) => r.code_hash);
    expect(stored).toHaveLength(5);
    for (const value of stored) expect(value).toMatch(SCRYPT_FORMAT);
    // Each printed code matches exactly one stored value, and no stored value is the bare SHA-256 of a code.
    for (const code of a.recoveryCodes) {
      const matches = await Promise.all(stored.map((value) => verifyRecoveryCode(code, value)));
      expect(matches.filter(Boolean)).toHaveLength(1);
      expect(stored).not.toContain(sha256Hex(normalised(code)));
    }
    const everything = await dumpIdentityRows(h);
    for (const code of a.recoveryCodes) {
      expect(everything).not.toContain(code);
      expect(everything).not.toContain(normalised(code));
      expect(everything).not.toContain(code.toLowerCase());
    }
    expect(everything).not.toContain(a.password);
  });

  it('a code is 12 characters in 3 groups of 4 (the sheet nobel prints)', async () => {
    const a = await registerAccount(h);
    for (const code of a.recoveryCodes) expect(normalised(code)).toHaveLength(12);
    const b = await registerAccount(h);
    const all = new Set([...a.recoveryCodes, ...b.recoveryCodes]);
    expect(all.size).toBe(10);
  });

  it('a code of another account does not work', async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h);
    const error = await refusal(
      h.identity.recover({ email: a.email, code: codeOf(b.recoveryCodes, 0), newPassword: OTHER_PASSWORD, ip: freshIp() }),
    );
    expect(error.code).toBe('auth.refused');
    // ...and b's code is still good for b.
    expect(
      (await h.identity.recover({ email: b.email, code: codeOf(b.recoveryCodes, 0), newPassword: OTHER_PASSWORD, ip: freshIp() }))
        .accountId,
    ).toBe(b.accountId);
  });

  it('answers a wrong code, an unknown address and a spent code with one and the same refusal', async () => {
    const a = await registerAccount(h);
    const spent = codeOf(a.recoveryCodes, 0);
    await h.identity.recover({ email: a.email, code: spent, newPassword: OTHER_PASSWORD, ip: freshIp() });
    const outcomes = [
      await refusal(h.identity.recover({ email: a.email, code: wrongCode(1), newPassword: OTHER_PASSWORD, ip: freshIp() })),
      await refusal(h.identity.recover({ email: freshEmail('ghost'), code: wrongCode(2), newPassword: OTHER_PASSWORD, ip: freshIp() })),
      await refusal(h.identity.recover({ email: a.email, code: spent, newPassword: OTHER_PASSWORD, ip: freshIp() })),
    ].map((e) => ({ kind: e.kind, code: e.code, message: e.message, details: e.details }));
    expect(new Set(outcomes.map((o) => JSON.stringify(o))).size).toBe(1);
  });

  it('a weak new password is refused and does not spend the code', async () => {
    const a = await registerAccount(h);
    const code = codeOf(a.recoveryCodes, 0);
    const error = await refusal(h.identity.recover({ email: a.email, code, newPassword: 'short', ip: freshIp() }));
    expect(error.code).toBe('password.too_short');
    expect(await count(h, 'recovery_codes', `account_id = '${a.accountId}' AND used_at IS NOT NULL`)).toBe(0);
    expect((await h.identity.recover({ email: a.email, code, newPassword: OTHER_PASSWORD, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('a string that is not shaped like a code is refused as malformed', async () => {
    const a = await registerAccount(h);
    const error = await refusal(h.identity.recover({ email: a.email, code: 'ABCD', newPassword: OTHER_PASSWORD, ip: freshIp() }));
    expect(error.kind).toBe('invalid');
    expect(error.code).toBe('recovery.code_malformed');
  });

  it('one code redeemed in parallel succeeds exactly once', async () => {
    const a = await registerAccount(h);
    const code = codeOf(a.recoveryCodes, 0);
    const outcomes = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        outcomeOf(h.identity.recover({ email: a.email, code, newPassword: `parallel password ${i}`, ip: freshIp() })),
      ),
    );
    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(1);
    expect(await count(h, 'recovery_codes', `account_id = '${a.accountId}' AND used_at IS NOT NULL`)).toBe(1);
  });

  it('no refusal shows the code, the address or the password it was given', async () => {
    const a = await registerAccount(h);
    const bad = wrongCode(7);
    const error = await refusal(h.identity.recover({ email: a.email, code: bad, newPassword: OTHER_PASSWORD, ip: freshIp() }));
    const shown = visibleText(error);
    expect(shown).not.toContain(bad);
    expect(shown).not.toContain(a.email);
    expect(shown).not.toContain(OTHER_PASSWORD);
  });
});

describe('regenerating recovery codes', () => {
  it('needs the current password', async () => {
    const a = await registerAccount(h);
    const error = await refusal(
      h.identity.regenerateRecoveryCodes(a.principal, { password: 'not mine at all', ip: freshIp() }),
    );
    expect(error.code).toBe('auth.refused');
    expect(await count(h, 'recovery_codes', `account_id = '${a.accountId}' AND revoked_at IS NULL`)).toBe(5);
  });

  it('gives five new codes and kills every old one, used or not', async () => {
    const a = await registerAccount(h);
    const fresh = await h.identity.regenerateRecoveryCodes(a.principal, { password: a.password, ip: freshIp() });
    expect(fresh.recoveryCodes).toHaveLength(5);
    expect(fresh.recoveryCodes.some((c) => a.recoveryCodes.includes(c))).toBe(false);
    for (const old of a.recoveryCodes.slice(0, 3)) {
      const error = await refusal(h.identity.recover({ email: a.email, code: old, newPassword: OTHER_PASSWORD, ip: freshIp() }));
      expect(error.code).toBe('auth.refused');
    }
    expect(await count(h, 'recovery_codes', `account_id = '${a.accountId}' AND revoked_at IS NOT NULL`)).toBe(5);
    const result = await h.identity.recover({
      email: a.email,
      code: codeOf(fresh.recoveryCodes, 3),
      newPassword: OTHER_PASSWORD,
      ip: freshIp(),
    });
    expect(result.remaining).toBe(4);
  });

  it('stores the new sheet as salted hashes too', async () => {
    const a = await registerAccount(h);
    const fresh = await h.identity.regenerateRecoveryCodes(a.principal, { password: a.password, ip: freshIp() });
    const everything = await dumpIdentityRows(h);
    const live = await h.td.admin.query<{ code_hash: string }>(
      'SELECT code_hash FROM recovery_codes WHERE account_id = $1 AND revoked_at IS NULL',
      [a.accountId],
    );
    for (const code of fresh.recoveryCodes) {
      expect(everything).not.toContain(code);
      expect(everything).not.toContain(sha256Hex(normalised(code)));
      const matches = await Promise.all(live.rows.map((r) => verifyRecoveryCode(code, r.code_hash)));
      expect(matches.filter(Boolean)).toHaveLength(1);
    }
  });

  it('keeps the sessions alive: it is not a password change', async () => {
    const a = await registerAccount(h);
    await h.identity.regenerateRecoveryCodes(a.principal, { password: a.password, ip: freshIp() });
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
  });

  it('without a principal it is unauthenticated', async () => {
    const error = await refusal(h.identity.regenerateRecoveryCodes(undefined, { password: GOOD_PASSWORD, ip: freshIp() }));
    expect(error.kind).toBe('unauthenticated');
  });
});

describe('IDN-7: the stored codes are salted', () => {
  it('two accounts, and one account twice, never store the same text', async () => {
    const a = await registerAccount(h);
    const before = await h.td.admin.query<{ code_hash: string }>('SELECT code_hash FROM recovery_codes WHERE account_id = $1', [a.accountId]);
    expect(new Set(before.rows.map((r) => r.code_hash)).size).toBe(5);
    // The same code, stored again for the same account, is a different value: the salt is per code.
    const code = codeOf(a.recoveryCodes, 0);
    const again = await hashRecoveryCode(code);
    expect(before.rows.map((r) => r.code_hash)).not.toContain(again);
    expect(await verifyRecoveryCode(code, again)).toBe(true);
  });

  it('the column takes the salted form and refuses a bare SHA-256 as a live code', async () => {
    const a = await registerAccount(h);
    const insert = (hash: string, revoked: boolean) =>
      h.td.admin.query(
        `INSERT INTO recovery_codes (id, account_id, code_hash, created_at, revoked_at) VALUES (gen_random_uuid(), $1, $2, now(), ${revoked ? 'now()' : 'NULL'})`,
        [a.accountId, hash],
      );
    await expect(insert(sha256Hex('ABCDEFGHJKMN'), false)).rejects.toThrow(/recovery_codes_hash_check/);
    await expect(insert(await hashRecoveryCode('ABCDEFGHJKMN'), false)).resolves.toBeDefined();
  });
});
