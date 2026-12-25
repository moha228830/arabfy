// Every sentence the checkout host's pages print exists in both languages, and every static code the pages
// raise or print has one. The words of the three state machines are listed here, because the pages build
// those codes from the state (`pages.status.<status>`).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PAYMENT_METHOD_IDS } from '../../src/modules/orders/index.ts';
import { PAGES_MESSAGES } from '../../src/modules/checkout/http/pages-messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const ROOT = fileURLToPath(new URL('../../src/modules/checkout/', import.meta.url));
const STATUSES = ['pending_confirmation', 'confirmed', 'completed', 'rejected', 'expired', 'cancelled', 'returned', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant'];
const FULFILMENT = ['unfulfilled', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant'];
/** The sentences under the order number on the tracking page, picked by the order's state (`leadCodeOf`). */
const LEADS = ['confirmed', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant', 'returned', 'rejected', 'expired', 'cancelled'];
const PAYMENT = ['pending', 'collected', 'voided', 'refunded'];

describe('the pages of the checkout host', () => {
  it('say the same codes in both languages', () => {
    expect(Object.keys(PAGES_MESSAGES.ar).toSorted()).toEqual(Object.keys(PAGES_MESSAGES.en).toSorted());
  });

  it('have a sentence for every static code in their source, and for every state of an order', async () => {
    const used = new Set<string>([...STATUSES.map((s) => `pages.status.${s}`), ...FULFILMENT.map((s) => `pages.fulfilment.${s}`), ...PAYMENT.map((s) => `pages.payment_status.${s}`), 'pages.method.cod', 'pages.method.manual', ...PAYMENT_METHOD_IDS.map((id) => `pages.pay_${id}`), ...LEADS.map((s) => `pages.lead.${s}`)]);
    for (const file of (await listFilesRecursive(ROOT)).filter((f) => f.endsWith('.ts') && !f.endsWith('pages-messages.ts'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/'(pages\.[a-z_0-9]+)'/gu)) used.add(match[1] ?? '');
    }
    for (const code of used) {
      expect(PAGES_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(PAGES_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
    // No sentence is left for a code nothing prints.
    for (const code of Object.keys(PAGES_MESSAGES.en)) expect(used.has(code), code).toBe(true);
  });
});
