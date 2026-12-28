import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CODE_ALPHABET, codeHash, grouped, newCode, normalizeCode } from '../../src/modules/giftcards/index.ts';

describe('gift card codes (GFT-1)', () => {
  it('has sixteen characters of an alphabet without look-alikes, in groups of four', () => {
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/u);
    const codes = new Set(Array.from({ length: 2000 }, () => newCode(randomBytes)));
    expect(codes.size).toBe(2000);
    for (const code of codes) expect(code).toMatch(/^[23456789A-HJKMNP-Z]{16}$/u);
    expect(grouped('ABCDEFGHJKMNPQRS')).toBe('ABCD-EFGH-JKMN-PQRS');
  });

  it('reads what a shopper types: dashes, spaces, small letters and Arabic digits', () => {
    expect(normalizeCode(' abcd-efgh jkmn-pq٢٣ ')).toBe('ABCDEFGHJKMNPQ23');
    expect(normalizeCode('ABCD')).toBeUndefined();
    expect(normalizeCode('ABCDEFGHJKMNPQR0')).toBeUndefined();
  });

  it('keeps a hash that is the store’s own', () => {
    expect(codeHash('a', 'ABCDEFGHJKMNPQRS')).not.toBe(codeHash('b', 'ABCDEFGHJKMNPQRS'));
  });
});
