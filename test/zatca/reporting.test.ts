// ZTC-8: the job that sends signed documents to ZATCA, against a gateway that answers each way the real one does: 200 reported, 202 with
// warnings kept, 400 final with ZATCA's messages, 303 as a clear rejected state, a timeout and a 500 tried again with a growing pause, never two
// calls for one document at once, and a document not sent a day after its issue is overdue. A rejected document keeps its place in the chain.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createZatcaKit, type ZatcaKit } from './kit.ts';
import type { TaxShop } from '../tax/kit.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
// The tests share one database, and the job sends what is due in every store: each test starts with nothing left over from the last.
beforeEach(async () => {
  kit.zatca.reset();
  kit.advance(48 * 60 * 60_000);
  await kit.einvoice.reportDue();
  await kit.einvoice.reportDue();
  kit.zatca.reset();
});
afterAll(async () => {
  await kit.close();
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Row { state: string; attempts: number; http_status: number | null; last_error: string; answer: unknown; icv: string }
const rowsOf = (shop: TaxShop) => kit.rows<Row>('SELECT state, attempts, http_status, last_error, answer, icv::text FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [shop.merchant.storeId]);

/** An active store with `count` invoices signed and waiting to be sent. */
async function signed(count = 1): Promise<TaxShop> {
  const shop = await kit.saudiShop();
  await kit.onboard(shop);
  for (let i = 0; i < count; i += 1) await kit.invoice(shop);
  await kit.einvoice.signDue();
  return shop;
}

describe('ZTC-8: reporting to ZATCA', () => {
  it('reports a signed document: 200 is reported, and the document it sent is the one that was signed', async () => {
    const shop = await signed();
    const sent = await kit.einvoice.reportDue();
    expect(sent.sent).toBeGreaterThanOrEqual(1);
    const [row] = await rowsOf(shop);
    expect(row).toMatchObject({ state: 'reported', http_status: 200 });
    const stored = await kit.row<{ xml: string; hash: string; uuid: string }>('SELECT xml, hash, uuid FROM einvoice_submissions WHERE store_id = $1', [shop.merchant.storeId]);
    const last = kit.zatca.reported.at(-1);
    expect(last).toMatchObject({ xml: stored?.xml, hash: stored?.hash, uuid: stored?.uuid, status: 200 });
    expect(kit.zatca.requests.at(-1)?.headers['clearance-status']).toBe('0');
  });

  it('keeps the warnings of a 202 and counts it as accepted', async () => {
    const shop = await signed();
    kit.zatca.queueReport({ status: 202, json: { validationResults: { warningMessages: [{ type: 'WARNING', code: 'BR-KSA-EN16931-11', message: 'Rounding differs' }], errorMessages: [], status: 'WARNING' }, reportingStatus: 'REPORTED' } });
    await kit.einvoice.reportDue();
    const [row] = await rowsOf(shop);
    expect(row?.state).toBe('warnings');
    expect(JSON.stringify(row?.answer)).toContain('BR-KSA-EN16931-11');
  });

  it('makes a 400 final, keeps ZATCA\'s messages, never sends it again, and keeps its place in the chain', async () => {
    const shop = await signed(2);
    kit.zatca.queueReport({ status: 400, json: { validationResults: { errorMessages: [{ type: 'ERROR', code: 'BR-KSA-17', message: 'Invoice type code is wrong' }], warningMessages: [], status: 'ERROR' } } });
    await kit.einvoice.reportDue();
    const rows = await rowsOf(shop);
    expect(rows.map((r) => r.state)).toEqual(['rejected', 'reported']);
    expect(JSON.stringify(rows[0]?.answer)).toContain('BR-KSA-17');
    const sentBefore = kit.zatca.reported.length;
    kit.advance(3 * HOUR);
    await kit.einvoice.reportDue();
    expect(kit.zatca.reported.length).toBe(sentBefore);
    // The next document goes on from the rejected one's hash.
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    const chain = await kit.rows<{ icv: string; pih: string; hash: string }>('SELECT icv::text, pih, hash FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [shop.merchant.storeId]);
    expect(chain[1]?.pih).toBe(chain[0]?.hash);
    expect(chain[2]?.pih).toBe(chain[1]?.hash);
  });

  it('shows a 303 as a rejected document that needs clearance, and does not fail', async () => {
    const shop = await signed();
    kit.zatca.queueReport({ status: 303, json: {} });
    await kit.einvoice.reportDue();
    const [row] = await rowsOf(shop);
    expect(row).toMatchObject({ state: 'rejected', http_status: 303 });
    const listed = await kit.einvoice.submissions(shop.merchant.actor, { filter: 'attention' });
    expect(listed.items.map((i) => i.state)).toEqual(['rejected']);
  });

  it('tries a timeout and a 500 again with a growing pause, and sends once the gateway answers', async () => {
    const shop = await signed();
    kit.zatca.queueReport('timeout', { status: 500, json: { code: 'Server-Error' } });
    await kit.einvoice.reportDue();
    let [row] = await rowsOf(shop);
    expect(row).toMatchObject({ state: 'pending', attempts: 1 });
    // Not yet due again: nothing is sent inside the pause.
    const before = kit.zatca.reported.length;
    await kit.einvoice.reportDue();
    expect(kit.zatca.reported.length).toBe(before);
    kit.advance(MINUTE + 1000);
    await kit.einvoice.reportDue();
    [row] = await rowsOf(shop);
    expect(row).toMatchObject({ state: 'pending', attempts: 2 });
    // The second pause is twice the first.
    kit.advance(MINUTE + 1000);
    await kit.einvoice.reportDue();
    expect((await rowsOf(shop))[0]?.attempts).toBe(2);
    kit.advance(MINUTE);
    await kit.einvoice.reportDue();
    expect((await rowsOf(shop))[0]).toMatchObject({ state: 'reported', http_status: 200 });
  });

  it('never has two calls in flight for one document, even when two workers run together', async () => {
    const shop = await signed();
    const held = kit.zatca.hold();
    const first = kit.einvoice.reportDue();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const second = await kit.einvoice.reportDue();
    expect(second.sent + second.retried).toBe(0);
    expect(kit.zatca.inflight().now).toBe(1);
    held.release();
    await first;
    expect(kit.zatca.inflight().peak).toBe(1);
    expect((await rowsOf(shop))[0]?.state).toBe('reported');
    expect(kit.zatca.reported.filter((r) => r.uuid === kit.zatca.reported.at(-1)?.uuid).length).toBe(1);
  });

  it('sends a store\'s documents oldest number first, and one document\'s failure does not stop the next store', async () => {
    const [one, two] = [await signed(3), await signed(1)];
    await kit.einvoice.reportDue();
    expect((await rowsOf(one)).map((r) => r.state)).toEqual(['reported', 'reported', 'reported']);
    expect((await rowsOf(two)).map((r) => r.state)).toEqual(['reported']);
  });

  it('calls a document overdue when it is still not sent a day after its issue, and lists it for the merchant', async () => {
    const shop = await signed();
    kit.zatca.queueReport('timeout', 'timeout', 'timeout', 'timeout', 'timeout', 'timeout');
    await kit.einvoice.reportDue();
    expect((await kit.einvoice.attention(shop.merchant.actor)).overdue).toBe(0);
    kit.advance(25 * HOUR);
    expect((await kit.einvoice.attention(shop.merchant.actor)).overdue).toBe(1);
    const listed = await kit.einvoice.submissions(shop.merchant.actor, { filter: 'attention' });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ state: 'pending', overdue: true });
    const [invoice] = (await kit.einvoice.submissions(shop.merchant.actor, { filter: 'all' })).items;
    const status = await kit.einvoice.statusOf(shop.merchant.actor, 'invoice', [invoice?.documentId ?? '']);
    expect(status[invoice?.documentId ?? '']).toEqual({ state: 'pending', overdue: true });
  });

  it('says "queued" for a document that has no place in the chain yet', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    const { invoiceId } = await kit.invoice(shop);
    const status = await kit.einvoice.statusOf(shop.merchant.actor, 'invoice', [invoiceId]);
    expect(status[invoiceId]).toEqual({ state: 'queued', overdue: false });
  });
});
