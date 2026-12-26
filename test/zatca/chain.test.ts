// ZTC-6 and ZTC-16: the counter (ICV) and the previous hash (PIH) of a store's chain. Documents issued together take 1..N with no gap and
// each carries the hash of the one before; a signing that fails takes nothing; two stores have two chains; and the database itself refuses
// a counter or a hash that is not the next link, a change to a signed document, and a change to ZATCA's final answer.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INITIAL_PIH } from '../../src/apps/zatca/sign.ts';
import { createZatcaKit, type ZatcaKit } from './kit.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

const chainOf = (storeId: string) => kit.rows<{ icv: string; pih: string; hash: string; document_number: string }>('SELECT icv::text, pih, hash, document_number FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [storeId]);

describe('ZTC-6: the ICV and PIH chain', () => {
  it('queues nothing for a store that has not turned the app on, and one document per invoice once it has', async () => {
    const shop = await kit.saudiShop();
    await kit.invoice(shop);
    expect((await kit.rows('SELECT 1 FROM einvoice_pending WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(0);
    await kit.onboard(shop);
    await kit.invoice(shop);
    expect((await kit.rows('SELECT 1 FROM einvoice_pending WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(1);
    await kit.einvoice.signDue();
    expect((await chainOf(shop.merchant.storeId)).length).toBe(1);
  });

  it('takes the first previous hash from the published start, then each document\'s hash after the one before', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    for (let i = 0; i < 3; i += 1) await kit.invoice(shop);
    await kit.einvoice.signDue();
    const chain = await chainOf(shop.merchant.storeId);
    expect(chain.map((c) => c.icv)).toEqual(['1', '2', '3']);
    expect(chain[0]?.pih).toBe(INITIAL_PIH);
    expect(chain[1]?.pih).toBe(chain[0]?.hash);
    expect(chain[2]?.pih).toBe(chain[1]?.hash);
    const unit = await kit.row<{ icv: string; pih: string }>('SELECT icv::text, pih FROM einvoice_units WHERE store_id = $1', [shop.merchant.storeId]);
    expect(unit).toEqual({ icv: '3', pih: chain[2]?.hash });
  });

  it('gives parallel workers no repeated counter and no gap', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    for (let i = 0; i < 8; i += 1) await kit.invoice(shop);
    await Promise.all(Array.from({ length: 6 }, () => kit.einvoice.signDue()));
    const chain = await chainOf(shop.merchant.storeId);
    expect(chain.map((c) => c.icv)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    chain.forEach((c, i) => expect(c.pih).toBe(i === 0 ? INITIAL_PIH : chain[i - 1]?.hash));
    expect(new Set(chain.map((c) => c.document_number)).size).toBe(8);
  });

  it('leaves no gap when a signing fails: the counter is not taken and the document waits', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    await kit.invoice(shop);
    // The private key goes missing: the second document cannot be signed.
    const stored = await kit.rows<{ name: string; ciphertext: unknown }>('SELECT name FROM store_secrets WHERE store_id = $1 AND name = $2', [shop.merchant.storeId, 'app.zatca.private_key']);
    expect(stored.length).toBe(1);
    await kit.admin.query('DELETE FROM store_secrets WHERE store_id = $1 AND name = $2', [shop.merchant.storeId, 'app.zatca.private_key']);
    await kit.einvoice.signDue().catch(() => undefined);
    expect((await chainOf(shop.merchant.storeId)).length).toBe(1);
    expect((await kit.rows('SELECT 1 FROM einvoice_pending WHERE store_id = $1', [shop.merchant.storeId])).length).toBe(1);
    const unit = await kit.row<{ icv: string }>('SELECT icv::text FROM einvoice_units WHERE store_id = $1', [shop.merchant.storeId]);
    expect(unit?.icv).toBe('1');
  });

  it('keeps two stores\' chains apart', async () => {
    const [one, two] = [await kit.saudiShop(), await kit.saudiShop()];
    await kit.onboard(one);
    await kit.onboard(two);
    await kit.invoice(one);
    await kit.invoice(one);
    await kit.invoice(two);
    await Promise.all([kit.einvoice.signDue(), kit.einvoice.signDue()]);
    expect((await chainOf(one.merchant.storeId)).map((c) => c.icv)).toEqual(['1', '2']);
    const second = await chainOf(two.merchant.storeId);
    expect(second.map((c) => c.icv)).toEqual(['1']);
    expect(second[0]?.pih).toBe(INITIAL_PIH);
  });

  it('puts a credit note in the same chain as invoices, after them, and refers to its invoice', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const { orderId, number } = await kit.invoice(shop, { quantity: 3 });
    await kit.refundOne(shop, orderId);
    await kit.einvoice.signDue();
    const rows = await kit.rows<{ icv: string; kind: string; xml: string }>('SELECT icv::text, document_kind AS kind, xml FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [shop.merchant.storeId]);
    expect(rows.map((r) => [r.icv, r.kind])).toEqual([['1', 'invoice'], ['2', 'credit_note']]);
    expect(rows[1]?.xml).toContain(`<cac:InvoiceDocumentReference><cbc:ID>${number}</cbc:ID>`);
  });
});

describe('ZTC-16: the database holds the chain', () => {
  async function chained() {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    await kit.invoice(shop);
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    return shop;
  }
  const refused = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return 'no refusal';
  };

  it('refuses a counter that is not the next one, and a previous hash that is not the last hash', async () => {
    const shop = await chained();
    const id = shop.merchant.storeId;
    expect(await refused(kit.admin.query('UPDATE einvoice_units SET icv = icv + 2 WHERE store_id = $1', [id]))).not.toBe('no refusal');
    expect(await refused(kit.admin.query("UPDATE einvoice_units SET pih = 'abc' WHERE store_id = $1", [id]))).not.toBe('no refusal');
    expect(await refused(kit.admin.query('UPDATE einvoice_units SET icv = icv - 1 WHERE store_id = $1', [id]))).not.toBe('no refusal');
  });

  it('refuses to change a signed document or to delete it', async () => {
    const shop = await chained();
    const id = shop.merchant.storeId;
    expect(await refused(kit.admin.query("UPDATE einvoice_submissions SET xml = xml || ' ' WHERE store_id = $1", [id]))).not.toBe('no refusal');
    expect(await refused(kit.admin.query("UPDATE einvoice_submissions SET hash = 'x' WHERE store_id = $1", [id]))).not.toBe('no refusal');
    expect(await refused(kit.admin.query('DELETE FROM einvoice_submissions WHERE store_id = $1', [id]))).not.toBe('no refusal');
    expect(await refused(kit.admin.query('TRUNCATE einvoice_submissions'))).not.toBe('no refusal');
  });

  it('refuses a document that skips a counter or breaks the chain', async () => {
    const shop = await chained();
    const id = shop.merchant.storeId;
    const unit = await kit.row<{ id: string }>('SELECT id FROM einvoice_units WHERE store_id = $1', [id]);
    const insert = (icv: number, pih: string) =>
      kit.admin.query(
        "INSERT INTO einvoice_submissions (id, store_id, unit_id, icv, pih, document_kind, document_id, document_number, uuid, issued_at, xml, hash, qr) VALUES (gen_random_uuid(), $1, $2, $3, $4, 'invoice', gen_random_uuid(), 'X', gen_random_uuid(), now(), '<x/>', 'h', 'q')",
        [id, unit?.id, icv, pih],
      );
    expect(await refused(insert(5, createHash('sha256').update('x').digest('base64')))).not.toBe('no refusal');
    expect(await refused(insert(3, 'not-the-last-hash'))).not.toBe('no refusal');
  });
});
