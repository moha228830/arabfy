// The store doors (cart, forms, checkout start) are posted by pages that send `Referrer-Policy: no-referrer`, so the
// browser writes `Origin: null` on them. Reading the origin from `Origin` refused every real shopper's "add to cart"
// (seen in the UI-3 journey); `Sec-Fetch-Site` is what tells a page of the store from a page of another store.
import { describe, expect, it } from 'vitest';
import { fromOtherSite } from '../../src/kernel/http/same-origin.ts';

const OWN = 'https://shop.stores.example';
const request = (headers: Record<string, string>): { headers: Record<string, string> } => ({ headers });

describe('fromOtherSite', () => {
  it('accepts a form of the store itself even though its Origin is null', () => {
    expect(fromOtherSite(request({ 'sec-fetch-site': 'same-origin', origin: 'null' }), OWN)).toBe(false);
  });
  it('refuses another store of the same stores domain (same-site is not same-origin)', () => {
    expect(fromOtherSite(request({ 'sec-fetch-site': 'same-site', origin: 'null' }), OWN)).toBe(true);
  });
  it('refuses another site', () => {
    expect(fromOtherSite(request({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), OWN)).toBe(true);
  });
  it('without Sec-Fetch-Site, refuses any Origin but its own (null included) and lets a request with none through', () => {
    expect(fromOtherSite(request({ origin: 'https://evil.example' }), OWN)).toBe(true);
    expect(fromOtherSite(request({ origin: 'null' }), OWN)).toBe(true);
    expect(fromOtherSite(request({ origin: OWN }), OWN)).toBe(false);
    expect(fromOtherSite(request({}), OWN)).toBe(false);
  });
});
