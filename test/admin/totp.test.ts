// The second step's arithmetic (spec 8): RFC 6238 test vectors, the window, and the step a code belongs to.
import { describe, expect, it } from 'vitest';
import { acceptStep, base32Decode, base32Encode, cleanCode, codeOfStep, newSecret, otpauthUri, SECRET_PATTERN, stepOf, totpCode } from '../../src/modules/admin/domain/totp.ts';

// RFC 6238 appendix B: the SHA-1 secret is the ASCII "12345678901234567890"; its eight-digit codes end in the six we keep.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC 6238 vector at %i', (seconds, expected) => {
    expect(totpCode(RFC_SECRET, new Date(seconds * 1000))).toBe(expected);
  });

  it('base32 round-trips', () => {
    const bytes = Uint8Array.from({ length: 20 }, (_, i) => i * 13);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(() => base32Decode('1')).toThrow();
  });

  it('makes a 32 character secret from 20 random bytes', () => {
    expect(newSecret((n) => new Uint8Array(n).fill(7))).toMatch(SECRET_PATTERN);
  });

  it('accepts the step now and one either side, and names the step it matched', () => {
    const at = new Date(1_700_000_010_000);
    const step = stepOf(at);
    expect(acceptStep(RFC_SECRET, codeOfStep(RFC_SECRET, step), at)).toBe(step);
    expect(acceptStep(RFC_SECRET, codeOfStep(RFC_SECRET, step - 1), at)).toBe(step - 1);
    expect(acceptStep(RFC_SECRET, codeOfStep(RFC_SECRET, step + 1), at)).toBe(step + 1);
    expect(acceptStep(RFC_SECRET, codeOfStep(RFC_SECRET, step + 2), at)).toBeUndefined();
    expect(acceptStep(RFC_SECRET, codeOfStep(RFC_SECRET, step - 2), at)).toBeUndefined();
  });

  it('ignores spaces, and refuses anything that is not six digits', () => {
    expect(cleanCode('287 082')).toBe('287082');
    for (const typed of ['', '12345', '1234567', 'abcdef', '287-08x']) expect(cleanCode(typed)).toBeUndefined();
    expect(acceptStep(RFC_SECRET, 'abcdef', new Date())).toBeUndefined();
  });

  it('says what an authenticator app scans', () => {
    const uri = otpauthUri(RFC_SECRET, 'a@example.com', 'Arabfy');
    expect(uri).toBe(`otpauth://totp/Arabfy%3Aa%40example.com?secret=${RFC_SECRET}&issuer=Arabfy&algorithm=SHA1&digits=6&period=30`);
  });
});
