// CUS-3: the merchant's notes and tags, and the marketing consent, which is never assumed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCustomersKit, type CustomersKit, type Shop } from './kit.ts';

async function refusedWith(kit: CustomersKit, shop: Shop, customerId: string, input: Parameters<CustomersKit['customers']['updateCustomer']>[2]): Promise<string> {
  try {
    await kit.customers.updateCustomer(shop.merchant.actor, customerId, input);
    return 'accepted';
  } catch (error) {
    return error instanceof AppError ? error.code : 'other';
  }
}

let kit: CustomersKit;
let shop: Shop;
let customerId: string;

beforeAll(async () => {
  kit = await createCustomersKit();
  shop = await kit.newShop();
});
afterAll(async () => {
  await kit.close();
});

async function fresh(phone: string): Promise<string> {
  const placed = await kit.place(shop, { phone });
  const r = await kit.admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [placed.orderId]);
  return r.rows[0]?.customer_id ?? '';
}

describe('CUS-3: notes, tags and consent', () => {
  it('starts with no consent assumed: unknown, with no time and no source', async () => {
    customerId = await fresh('0541000001');
    const detail = await kit.customers.getCustomer(shop.merchant.actor, customerId);
    expect(detail).toMatchObject({ marketingConsent: 'unknown', consentAt: null, consentSource: null, notes: '', tags: [] });
  });

  it('saves notes and tags, keeping a tag once however it is cased', async () => {
    const saved = await kit.customers.updateCustomer(shop.merchant.actor, customerId, { notes: 'يفضّل التوصيل مساءً', tags: ['VIP', ' vip ', 'جملة'] });
    expect(saved.notes).toBe('يفضّل التوصيل مساءً');
    expect(saved.tags).toEqual(['VIP', 'جملة']);
  });

  it('records a consent with when and where it came from, and clears it when asked', async () => {
    const at = kit.http.h.clock.now();
    const yes = await kit.customers.updateCustomer(shop.merchant.actor, customerId, { marketingConsent: 'yes' });
    expect(yes).toMatchObject({ marketingConsent: 'yes', consentSource: 'merchant' });
    expect(yes.consentAt?.toISOString()).toBe(at.toISOString());
    const no = await kit.customers.updateCustomer(shop.merchant.actor, customerId, { marketingConsent: 'no', consentSource: 'import' });
    expect(no).toMatchObject({ marketingConsent: 'no', consentSource: 'import' });
    const cleared = await kit.customers.updateCustomer(shop.merchant.actor, customerId, { marketingConsent: 'unknown' });
    expect(cleared).toMatchObject({ marketingConsent: 'unknown', consentAt: null, consentSource: null });
  });

  it('never lets the database hold a consent without its time and source, or a time without a consent', async () => {
    await expect(kit.admin.query("UPDATE customers SET marketing_consent = 'yes' WHERE id = $1", [customerId])).rejects.toMatchObject({ constraint: 'customers_consent_check' });
    await expect(kit.admin.query('UPDATE customers SET marketing_consent_at = now() WHERE id = $1', [customerId])).rejects.toMatchObject({ constraint: 'customers_consent_check' });
  });

  it('refuses what is not a note, a tag or a consent, with a code', async () => {
    expect(await refusedWith(kit, shop, customerId, { notes: 'x'.repeat(4001) })).toBe('customers.notes_too_long');
    expect(await refusedWith(kit, shop, customerId, { tags: ['a,b'] })).toBe('customers.tag_invalid');
    expect(await refusedWith(kit, shop, customerId, { tags: [''] })).toBe('customers.tag_invalid');
    expect(await refusedWith(kit, shop, customerId, { tags: Array.from({ length: 31 }, (_, i) => `t${String(i)}`) })).toBe('customers.tags_too_many');
    expect(await refusedWith(kit, shop, customerId, { marketingConsent: 'maybe' })).toBe('customers.consent_invalid');
    expect(await refusedWith(kit, shop, customerId, { consentSource: 'merchant' })).toBe('customers.consent_invalid');
    expect(await refusedWith(kit, shop, customerId, { marketingConsent: 'yes', consentSource: 'whatsapp' })).toBe('customers.consent_source_invalid');
  });

  it('is the merchant\'s to write: a staff member who can only read cannot', async () => {
    const reader = { ...shop.merchant.actor, kind: 'staff' as const, scopes: new Set(['read_customers'] as const) };
    await expect(kit.customers.updateCustomer(reader, customerId, { notes: 'x' })).rejects.toMatchObject({ kind: 'forbidden' });
    expect((await kit.customers.getCustomer(reader, customerId)).id).toBe(customerId);
  });
});
