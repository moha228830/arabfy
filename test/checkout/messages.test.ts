// Every code the checkout module can refuse with has a sentence in both languages
// (spec 15: the code is for machines, the message for the person), and no sentence
// is left for a code nothing raises. The codes are read from the source.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KERNEL_MESSAGES } from '../../src/kernel/http/messages.ts';
import { CHECKOUT_MESSAGES } from '../../src/modules/checkout/http/messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const ROOT = fileURLToPath(new URL('../../src/modules/checkout/', import.meta.url));

// Raised as a 500, or a bug no request can reach: their words never leave the server.
const INTERNAL = new Set(['checkout.coupon_malformed', 'checkout.store_currency_missing', 'checkout.coupon_vanished', 'checkout.zone_vanished']);
// Codes that are not thrown but sent to the shopper as notices (application/cart.ts).
const NOTICES = ['checkout.cart_line_removed_unavailable', 'checkout.cart_line_removed_sold_out', 'checkout.cart_quantity_capped'];

async function codes(): Promise<string[]> {
  const found = new Set<string>(NOTICES);
  for (const file of (await listFilesRecursive(ROOT)).filter((f) => f.endsWith('.ts'))) {
    if (file.endsWith('http/messages.ts')) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(/'(checkout\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
  }
  return [...found].filter((code) => !INTERNAL.has(code) && !Object.hasOwn(KERNEL_MESSAGES.en, code)).toSorted();
}

describe('the checkout refusals', () => {
  it('have a message in Arabic and in English', async () => {
    const all = await codes();
    expect(all.length).toBeGreaterThan(20);
    for (const code of all) {
      expect(CHECKOUT_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(CHECKOUT_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
  });

  it('have no message for a code nothing raises', async () => {
    const all = new Set(await codes());
    for (const language of ['ar', 'en'] as const) for (const code of Object.keys(CHECKOUT_MESSAGES[language])) expect(all.has(code), `${language} ${code}`).toBe(true);
  });

  it('say the same codes in both languages', () => {
    expect(Object.keys(CHECKOUT_MESSAGES.ar).toSorted()).toEqual(Object.keys(CHECKOUT_MESSAGES.en).toSorted());
  });
});
