// Affiliates against the whole program (spec 18.14).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAffiliateService } from '../../src/modules/affiliates/index.ts';
import { createPostgresAffiliates } from '../../src/modules/affiliates/infra/postgres-affiliates.ts';
import { act, boot, complete, nextShopper, one, ownerOf, view, type Rig } from '../marketing/kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await boot();
}, 120_000);
afterAll(async () => {
  await rig.stop();
});

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const cookieOf = (answer: { headers: Readonly<Record<string, string | string[] | undefined>> }, name: string): string =>
  new RegExp(`__Host-${name}=[^;]+`, 'u').exec(String(answer.headers['set-cookie']))?.[0] ?? '';

/** A shopper who follows the given links, fills a cart and places a cash order through the pages. */
async function shopperOrder(links: readonly string[], options: { readonly phone?: string; readonly ref?: string } = {}): Promise<string> {
  let ref = options.ref ?? '';
  for (const code of links) ref = cookieOf(await rig.p.send({ host: rig.shop.host, path: `/?ref=${code}`, ...(ref === '' ? {} : { headers: { cookie: ref } }) }), 'ref') || ref;
  const added = await rig.p.send({ host: rig.shop.host, path: '/cart/add', method: 'POST', headers: FORM, body: `id=${rig.shop.variantId}&quantity=1` });
  const cart = cookieOf(added, 'cart');
  const started = await rig.p.send({ host: rig.shop.host, path: '/checkout', method: 'POST', headers: { ...FORM, cookie: [cart, ref].filter(Boolean).join('; ') }, body: '' });
  const path = new URL(String(started.headers['location'])).pathname;
  const host = `checkout.${rig.p.domains.stores}`;
  const key = /name="idempotency_key" value="([^"]+)"/u.exec((await rig.p.send({ host, path })).body)?.[1] ?? '';
  const phone = options.phone ?? nextShopper().phone;
  const placed = await rig.p.send({ host, path, method: 'POST', headers: FORM, body: new URLSearchParams({ idempotency_key: key, zone_id: rig.shop.zoneId, payment_method: 'cod', name: 'Secret Shopper Name', phone, city: 'Riyadh', line1: 'Test 1' }).toString() });
  expect(placed.status).toBe(303);
  const token = String(placed.headers['location']).split('?')[0]?.split('/').at(-1) ?? '';
  return (await one<{ id: string }>(rig, 'SELECT id FROM orders WHERE tracking_token = $1', [token])).id;
}

const affiliate = (code: string, extra: Record<string, unknown> = {}) => rig.m.affiliates.create(rig.owner, { name: `Partner ${code}`, ratePercent: '10', code, ...extra });
const statement = (id: string) => rig.m.affiliates.statement(rig.owner, id);

describe('attribution (AFF-1, AFF-2)', () => {
  it('gives the order to the last link followed, and counts the visits', async () => {
    const first = await affiliate('first1');
    const last = await affiliate('last11');
    const order = await shopperOrder(['first1', 'last11']);
    expect((await statement(last.id)).lines.map((l) => l.orderId)).toEqual([order]);
    expect((await statement(first.id)).lines).toEqual([]);
    const list = await rig.m.affiliates.list(rig.owner);
    expect(list.find((a) => a.id === first.id)?.clicks).toBe(1);
  });

  it('forgets a link older than the store’s days, and a code that names nobody', async () => {
    const a = await affiliate('oldie1');
    const old = `__Host-ref=oldie1.${Math.floor(Date.now() / 1000) - 31 * 86_400}`;
    await shopperOrder([], { ref: old });
    await shopperOrder(['nobody9']);
    expect((await statement(a.id)).lines).toEqual([]);
  });

  it('AFF-6: gives nothing for the affiliate’s own order', async () => {
    const a = await affiliate('selfie', { phone: '0506660001' });
    await shopperOrder(['selfie'], { phone: '0506660001' });
    expect((await statement(a.id)).lines).toMatchObject([{ selfReferral: true, commissionMinor: '0' }]);
  });
});

describe('commission and payment (AFF-3, AFF-4, AFF-5)', () => {
  it('is on the goods, pending until completed, payable, paid, and a later return is carried as a negative line', async () => {
    const a = await affiliate('payme1');
    const order = await shopperOrder(['payme1']);
    // 45.00 of goods at 10%: the delivery earns nothing.
    expect(await statement(a.id)).toMatchObject({ pendingMinor: '450', payableMinor: '0' });
    await complete(rig, order);
    expect(await statement(a.id)).toMatchObject({ pendingMinor: '0', payableMinor: '450' });
    const paid = await rig.m.affiliates.pay(rig.owner, a.id, { reference: 'bank-1', paidOn: new Date().toISOString().slice(0, 10) });
    expect(paid).toMatchObject({ paidMinor: '450', payableMinor: '0', payouts: [{ reference: 'bank-1', amountMinor: '450' }] });
    await expect(rig.m.affiliates.pay(rig.owner, a.id, { paidOn: new Date().toISOString().slice(0, 10) })).rejects.toMatchObject({ code: 'affiliates.nothing_payable' });

    await act(rig, order, 'return_after');
    expect((await statement(a.id)).lines).toMatchObject([{ status: 'reversal', dueMinor: '-450' }]);
    const next = await shopperOrder(['payme1']);
    await complete(rig, next);
    // The next payment would carry the new commission less what was taken back: nothing is left to pay.
    expect((await statement(a.id)).payableMinor).toBe('0');
    await expect(rig.m.affiliates.pay(rig.owner, a.id, { paidOn: new Date().toISOString().slice(0, 10) })).rejects.toMatchObject({ code: 'affiliates.nothing_payable' });
  });

  it('gives nothing for an order cancelled before completion, and reduces with a partial refund', async () => {
    const a = await affiliate('partia');
    const cancelled = await shopperOrder(['partia']);
    await act(rig, cancelled, 'cancel').catch(() => act(rig, cancelled, 'reject'));
    expect((await statement(a.id)).lines).toMatchObject([{ commissionMinor: '0', status: 'none' }]);
    const order = await shopperOrder(['partia']);
    await complete(rig, order);
    const detail = await view(rig, order);
    await rig.p.app.orders.refundOrder(rig.owner, order, { lines: [{ lineId: detail.lines[0]?.id ?? '', quantity: 1 }] });
    expect((await statement(a.id)).lines.find((l) => l.orderId === order)).toMatchObject({ commissionMinor: '0' });
  });
});

describe('the affiliate’s own page (AFF-7)', () => {
  const page = (token: string) => rig.p.send({ host: `checkout.${rig.p.domains.stores}`, path: `/partner/${token}` });

  it('shows counts and money and no shopper, and stops when the link is taken back', async () => {
    const a = await affiliate('paged1');
    await shopperOrder(['paged1'], { phone: '0504440009' });
    const { token } = await rig.m.affiliates.issueLink(rig.owner, a.id);
    const shown = await page(token);
    expect(shown.status).toBe(200);
    expect(shown.headers['cache-control']).toBe('no-store');
    expect(shown.body).toContain('Partner paged1');
    expect(shown.body).not.toContain('Secret Shopper');
    expect(shown.body).not.toContain('504440009');
    expect(shown.body).not.toContain('Test 1');
    await rig.m.affiliates.revokeLink(rig.owner, a.id);
    expect((await page(token)).status).toBe(404);
  });
});

describe('the merchant (AFF-8, AFF-9)', () => {
  it('needs the marketing scopes, sees only the store’s own, and erasing an affiliate takes their data and link', async () => {
    const a = await affiliate('erase1', { phone: '0505550002', email: 'partner@example.com' });
    const { token } = await rig.m.affiliates.issueLink(rig.owner, a.id);
    const other = await rig.p.shop();
    await expect(rig.m.affiliates.statement(ownerOf(other), a.id)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.m.affiliates.remove({ ...rig.owner, scopes: new Set(['read_marketing'] as const) }, a.id)).rejects.toMatchObject({ kind: 'forbidden' });
    await rig.m.affiliates.remove(rig.owner, a.id);
    const row = await one<{ whole: string }>(rig, 'SELECT to_jsonb(a)::text AS whole FROM affiliates a WHERE id = $1', [a.id]);
    expect(row.whole).not.toContain('partner@example.com');
    expect(row.whole).not.toContain('505550002');
    expect(await rig.m.affiliates.publicStatement(token)).toBeUndefined();
    await expect(affiliate('erase1')).resolves.toBeDefined();
    const service = createAffiliateService({ repository: createPostgresAffiliates(rig.p.td.db) });
    await expect(service.create(rig.owner, { name: 'x', ratePercent: '101' })).rejects.toMatchObject({ code: 'affiliates.rate_invalid' });
  });
});
