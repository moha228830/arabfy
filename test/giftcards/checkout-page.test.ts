// The gift card field of the checkout page, and the limit on wrong codes (spec 18.14).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, balanceOf, issue, type Rig } from '../marketing/kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await boot();
}, 120_000);
afterAll(async () => {
  await rig.stop();
});

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

async function openPage(): Promise<{ readonly host: string; readonly path: string; readonly key: string }> {
  const added = await rig.p.send({ host: rig.shop.host, path: '/cart/add', method: 'POST', headers: FORM, body: `id=${rig.shop.variantId}&quantity=1` });
  const cart = /__Host-cart=[^;]+/u.exec(String(added.headers['set-cookie']))?.[0] ?? '';
  const started = await rig.p.send({ host: rig.shop.host, path: '/checkout', method: 'POST', headers: { ...FORM, cookie: cart }, body: '' });
  const path = new URL(String(started.headers['location'])).pathname;
  const host = `checkout.${rig.p.domains.stores}`;
  const key = /name="idempotency_key" value="([^"]+)"/u.exec((await rig.p.send({ host, path })).body)?.[1] ?? '';
  return { host, path, key };
}

const post = (page: { readonly host: string; readonly path: string; readonly key: string }, fields: Record<string, string>) =>
  rig.p.send({ host: page.host, path: page.path, method: 'POST', headers: FORM, body: new URLSearchParams({ idempotency_key: page.key, zone_id: rig.shop.zoneId, payment_method: 'cod', name: 'مشترٍ', phone: '0507770001', city: 'Riyadh', line1: 'Test 1', ...fields }).toString() });

describe('the checkout page (GFT-4)', () => {
  it('shows what the card pays and what is left, and places the order with it', async () => {
    const card = await issue(rig, '2000');
    const page = await openPage();
    const quoted = await post(page, { intent: 'preview', gift_code_1: card.code });
    expect(quoted.body).toContain('مدفوع ببطاقة الهدية');
    expect(quoted.body).toContain('المتبقي للدفع');
    expect(await balanceOf(rig, card.id)).toBe(2000n);
    const placed = await post(page, { intent: 'place', gift_code_1: card.code });
    expect(placed.status).toBe(303);
    expect(String(placed.headers['location'])).not.toContain(card.code.replaceAll('-', '').slice(0, 8));
    expect(await balanceOf(rig, card.id)).toBe(0n);
  });

  it('needs no payment method when the card covers the order', async () => {
    const card = await issue(rig, '90000');
    const page = await openPage();
    const quoted = await post(page, { intent: 'preview', gift_code_1: card.code });
    expect(quoted.body).toContain('لا تحتاج إلى طريقة دفع');
    const placed = await post(page, { intent: 'place', gift_code_1: card.code });
    expect(placed.status).toBe(303);
    expect(await balanceOf(rig, card.id)).toBe(90_000n - 5500n);
  });

  it('GFT-11: says one thing for every code that does not work, and stops looking after five failures', async () => {
    const spent = await issue(rig, '100');
    await rig.m.giftCards.disable(rig.owner, spent.id);
    const good = await issue(rig, '2000');
    const page = await openPage();
    const messages: string[] = [];
    for (const code of ['2222-2222-2222-2222', spent.code, 'nonsense', '3333-3333-3333-3333', '4444-4444-4444-4444']) {
      const answer = await post(page, { intent: 'preview', gift_code_1: code });
      messages.push(/<p class="error" role="alert">([^<]+)<\/p>/u.exec(answer.body)?.[1] ?? '');
    }
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).not.toBe('');
    // Past the limit even a good code is not looked at, and an order with it is refused.
    const after = await post(page, { intent: 'preview', gift_code_1: good.code });
    expect(after.body).not.toContain('مدفوع ببطاقة الهدية');
    expect(/<p class="error" role="alert">([^<]+)<\/p>/u.exec(after.body)?.[1]).not.toBe(messages[0]);
    expect((await post(page, { intent: 'place', gift_code_1: good.code })).status).toBe(429);
    expect(await balanceOf(rig, good.id)).toBe(2000n);
  });
});
