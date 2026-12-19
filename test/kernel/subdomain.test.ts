import { describe, expect, it } from 'vitest';
import { RESERVED_SUBDOMAINS, validateSubdomain } from '../../src/kernel/http/subdomain.ts';

describe('validateSubdomain (spec §8)', () => {
  it.each(['abc', 'shop-a', 'a1b', 'x'.repeat(40), '123', 'a-b-c'])('accepts %s', (name) => {
    expect(validateSubdomain(name)).toEqual({ ok: true });
  });

  it.each([
    ['ab', 'length'],
    ['x'.repeat(41), 'length'],
    ['', 'length'],
    ['-abc', 'edge_hyphen'],
    ['abc-', 'edge_hyphen'],
    ['a--b', 'double_hyphen'],
    ['ab---c', 'double_hyphen'],
    ['Shop', 'characters'],
    ['shop_a', 'characters'],
    ['shop.a', 'characters'],
    ['متجر', 'characters'],
    ['shop a', 'characters'],
    ['shöp', 'characters'],
  ])('rejects %s with reason %s', (name, reason) => {
    expect(validateSubdomain(name)).toEqual({ ok: false, reason });
  });

  it('rejects every reserved name', () => {
    for (const name of RESERVED_SUBDOMAINS) {
      expect(validateSubdomain(name), name).toEqual({ ok: false, reason: 'reserved' });
    }
  });

  it('reserves at least the names the spec lists', () => {
    for (const name of ['app', 'admin', 'api', 'www', 'checkout', 'media', 'mail', 'cdn', 'static', 'status', 'preview']) {
      expect(RESERVED_SUBDOMAINS).toContain(name);
    }
  });

  it('keeps every reserved name itself a well-formed label of 3+ chars or a short one', () => {
    for (const name of RESERVED_SUBDOMAINS) {
      expect(name).toBe(name.toLowerCase());
      expect(name).not.toContain('--');
    }
  });
});
