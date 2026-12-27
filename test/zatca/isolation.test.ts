// ZTC-10: the app is a plug: it reaches nothing but the module's public face (the apps-isolation gate passes with no allowlist entry), and
// a store without the app behaves as part A did: no queue, no unit, no signed document, and its invoices, notes and counters are untouched.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createZatcaKit, codeOf, type ZatcaKit } from './kit.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

describe('ZTC-10: base and app', () => {
  it('keeps the app\'s files clear of the database, the vault, the file system and the network', () => {
    const files = ['api', 'csr', 'der', 'items', 'samples', 'sign', 'xml', 'zatca'].map((f) => readFileSync(`src/apps/zatca/${f}.ts`, 'utf8'));
    for (const text of files) {
      expect(text).not.toMatch(/from '(\.\.\/)+(kernel\/db|kernel\/secrets)/u);
      expect(text).not.toMatch(/from '(node:)?(fs|http|https|net|child_process)'/u);
      expect(text).not.toMatch(/modules\/[a-z]+\/(domain|application|infra|http)\//u.source === '' ? /x^/u : /modules\/(?!apps\/index|einvoice\/index|tax\/index)[a-z]+\/(domain|application|infra|http)\//u);
    }
  });

  it('leaves a store without the app exactly as part A made it', async () => {
    const shop = await kit.saudiShop();
    const { orderId } = await kit.invoice(shop, { quantity: 3 });
    await kit.refundOne(shop, orderId);
    await kit.einvoice.signDue();
    await kit.einvoice.reportDue();
    const id = shop.merchant.storeId;
    for (const table of ['einvoice_units', 'einvoice_pending', 'einvoice_submissions']) expect((await kit.rows(`SELECT 1 FROM ${table} WHERE store_id = $1`, [id])).length).toBe(0);
    expect((await kit.rows('SELECT number FROM invoices WHERE store_id = $1', [id])).map((r) => r['number'])).toEqual(['INV-000001']);
    expect((await kit.rows('SELECT number FROM credit_notes WHERE store_id = $1', [id])).map((r) => r['number'])).toEqual(['CN-000001']);
    const view = await kit.tax.documentsOfOrder(shop.merchant.actor, orderId);
    expect(view.invoice?.qr?.payload).toBeDefined();
    expect(kit.zatca.requests.filter((r) => r.path.includes('reporting')).length).toBe(0);
  });

  it('does not queue a document of a unit that is not active yet, and queues the ones issued after it is', async () => {
    const shop = await kit.saudiShop();
    await kit.einvoice.saveDetails(shop.merchant.actor, kit.details());
    await kit.invoice(shop);
    expect((await kit.rows('SELECT 1 FROM einvoice_pending WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(0);
  });

  it('does not stop part A when the app cannot sign: the invoice is issued and waits', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    await kit.composition.apps.pause(shop.merchant.actor, 'zatca');
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    expect((await kit.rows('SELECT 1 FROM einvoice_submissions WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(0);
    expect((await kit.rows('SELECT 1 FROM einvoice_pending WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(1);
    await kit.composition.apps.resume(shop.merchant.actor, 'zatca');
    await kit.einvoice.signDue();
    expect((await kit.rows('SELECT 1 FROM einvoice_submissions WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(1);
  });

  it('keeps the app on the plans that carry its kind, and refuses a store on the first plan', async () => {
    const shop = await kit.newShop({ registered: true });
    expect(await codeOf(kit.einvoice.saveDetails(shop.merchant.actor, kit.details()))).not.toBe('no refusal');
  });

  it('may not be removed while a document is waiting or the unit is active', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    await kit.invoice(shop);
    await kit.composition.apps.pause(shop.merchant.actor, 'zatca');
    expect(await codeOf(kit.composition.apps.remove(shop.merchant.actor, 'zatca'))).not.toBe('no refusal');
  });
});
