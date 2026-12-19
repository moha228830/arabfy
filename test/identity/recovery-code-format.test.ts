// The recovery sheet must match nobel's page exactly, because the page is copied
// unchanged (spec 8, 13.1): five codes of twelve characters in three groups of
// four, from nobel's alphabet, made with an unbiased randomInt, and typed back
// in any case, with or without dashes or spaces.
import { createHash, randomInt } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('node:crypto', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:crypto')>();
  return { ...original, randomInt: vi.fn(original.randomInt) };
});

const { RECOVERY_ALPHABET, RECOVERY_CODE_COUNT, RECOVERY_CODE_LENGTH, hashRecoveryCode, newRecoveryCode, newRecoveryCodes, normalizeRecoveryCode, verifyRecoveryCode } =
  await import('../../src/modules/identity/domain/recovery-code.ts');

// What src/platform/gateway.ts of nobel declares (origin/main).
const NOBEL_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
// scrypt$N$r$p$salt$key, the form nobel's panel writes its password hashes in.
const STORED_FORMAT = /^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[0-9a-f]{32}\$[0-9a-f]{128}$/;
const SHAPE = /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTVWXYZ23456789]{4}$/;

describe('the recovery sheet', () => {
  it('is five codes of twelve characters', () => {
    expect(RECOVERY_CODE_COUNT).toBe(5);
    expect(RECOVERY_CODE_LENGTH).toBe(12);
    expect(newRecoveryCodes()).toHaveLength(5);
  });

  it("uses nobel's alphabet, with no I, L, O, U, 0 or 1", () => {
    expect(RECOVERY_ALPHABET).toBe(NOBEL_ALPHABET);
  });

  it('writes a code as three groups of four', () => {
    for (let i = 0; i < 500; i += 1) expect(newRecoveryCode()).toMatch(SHAPE);
  });

  it('asks randomInt for every character, over the whole alphabet (no modulo bias)', () => {
    const spy = vi.mocked(randomInt);
    spy.mockClear();
    newRecoveryCodes();
    expect(spy).toHaveBeenCalledTimes(RECOVERY_CODE_COUNT * RECOVERY_CODE_LENGTH);
    for (const call of spy.mock.calls) expect(call).toEqual([NOBEL_ALPHABET.length]);
  });

  it('never repeats a code across a thousand sheets', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i += 1) for (const code of newRecoveryCodes()) seen.add(code);
    expect(seen.size).toBe(5000);
  });
});

describe('typing a code back', () => {
  it('drops dashes, spaces and case, and keeps nothing else', () => {
    expect(normalizeRecoveryCode(' abcd-efgh jk23 ')).toBe('ABCDEFGHJK23');
    expect(normalizeRecoveryCode('ABCD–EFGH\tJK23\n')).toBe('ABCDEFGHJK23');
  });

  it('verifies the normalised form, so every spelling of a code is one code', async () => {
    const code = newRecoveryCode();
    const stored = await hashRecoveryCode(code);
    for (const typed of [code, code.toLowerCase(), code.replaceAll('-', ' '), code.replaceAll('-', ''), ` ${code} `]) {
      expect(await verifyRecoveryCode(typed, stored)).toBe(true);
    }
    expect(await verifyRecoveryCode(newRecoveryCode(), stored)).toBe(false);
  });

  it('salts every stored value: the same code never gives the same stored text twice', async () => {
    const code = newRecoveryCode();
    const [one, two] = [await hashRecoveryCode(code), await hashRecoveryCode(code)];
    expect(one).not.toBe(two);
    expect(one).toMatch(STORED_FORMAT);
    expect(await verifyRecoveryCode(code, one)).toBe(true);
    expect(await verifyRecoveryCode(code, two)).toBe(true);
    // Not the unsalted SHA-256 of the code, which a leaked database could be brute-forced against.
    expect(one).not.toContain(createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex'));
  });

  it('reads a stored value that is not the format as a wrong code, never as a crash', async () => {
    const code = newRecoveryCode();
    for (const junk of ['', 'x', createHash('sha256').update(code).digest('hex'), 'scrypt$a$b$c$d$e', 'scrypt$16384$8$1$zz$zz']) {
      expect(await verifyRecoveryCode(code, junk)).toBe(false);
    }
  });
});
