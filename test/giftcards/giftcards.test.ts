// Gift cards against the whole program on a real Postgres (spec 18.14).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemClock } from '../../src/kernel/clock.ts';
import { createReportService } from '../../src/modules/reports/index.ts';
import { createPostgresReportReader } from '../../src/modules/reports/infra/postgres-reader.ts';
import { act, balanceOf, boot, complete, issue, ledgersAgree, one, ownerOf, place, productOf, settled, view, type Rig } from '../marketing/kit.ts';
import { captureLogs } from '../security/log-capture.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await boot();
}, 120_000);
afterAll(async () => {
  await rig.stop();
});

// The order of 4500 and delivery of 1000.
const TOTAL = 5500n;
const paid = async (orderId: string): Promise<{ captured: string; gift: string; refunded: string; gift_refunded: string }> =>
  one(rig, `SELECT coalesce(sum(amount_minor) FILTER (WHERE kind = 'capture'), 0)::text AS captured, coalesce(sum(gift_minor) FILTER (WHERE kind = 'capture'), 0)::text AS gift,
                   coalesce(sum(amount_minor) FILTER (WHERE kind = 'refund'), 0)::text AS refunded, coalesce(sum(gift_minor) FILTER (WHERE kind = 'refund'), 0)::text AS gift_refunded
              FROM payment_transactions WHERE order_id = $1`, [orderId]);

describe('issuing (GFT-1)', () => {
  it('shows the code once and keeps only its hash and last four characters', async () => {
    const card = await issue(rig, '2500');
    const bare = card.code.replaceAll('-', '');
    const row = await one<{ whole: string; last4: string }>(rig, 'SELECT to_jsonb(g)::text AS whole, last4 FROM gift_cards g WHERE id = $1', [card.id]);
    expect(row.last4).toBe(bare.slice(-4));
    expect(row.whole).not.toContain(bare);
    expect(JSON.stringify(await rig.m.giftCards.get(rig.owner, card.id))).not.toContain(bare);
    expect(JSON.stringify(await rig.m.giftCards.list(rig.owner))).not.toContain(bare);
  });

  it('needs read_marketing or write_marketing, and another store finds nothing', async () => {
    const card = await issue(rig, '100');
    const reader = { ...rig.owner, scopes: new Set(['read_marketing'] as const) };
    await expect(rig.m.giftCards.issue(reader, { valueMinor: '100' })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.m.giftCards.list({ ...rig.owner, scopes: new Set<never>() })).rejects.toMatchObject({ kind: 'forbidden' });
    const other = await rig.p.shop();
    await expect(rig.m.giftCards.get(ownerOf(other), card.id)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.m.giftCards.disable(ownerOf(other), card.id)).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('paying with a card (GFT-4, GFT-7, GFT-8)', () => {
  it('pays part of an order: the card drops, the rest is collected on delivery, and both are tenders of the ledger', async () => {
    const card = await issue(rig, '2000');
    const order = await place(rig, { codes: [card.code] });
    expect(await balanceOf(rig, card.id)).toBe(0n);
    await complete(rig, order.orderId);
    expect(await paid(order.orderId)).toMatchObject({ captured: '5500', gift: '2000' });
    await ledgersAgree(rig);
  });

  it('pays a whole order with no payment method, and confirms and collects it at once', async () => {
    const card = await issue(rig, '10000');
    const order = await place(rig, { codes: [card.code] });
    expect(order).toMatchObject({ paymentMethod: 'manual', paymentStatus: 'collected', status: 'confirmed', paymentInstructions: null });
    expect(await balanceOf(rig, card.id)).toBe(10_000n - TOTAL);
    expect(await paid(order.orderId)).toMatchObject({ captured: '5500', gift: '5500' });
  });

  it('takes up to three cards, and refuses a fourth', async () => {
    const cards = await Promise.all(['1000', '1000', '1000', '1000'].map((v) => issue(rig, v)));
    await expect(place(rig, { codes: cards.map((c) => c.code) })).rejects.toMatchObject({ code: 'giftcards.too_many' });
    await place(rig, { codes: cards.slice(0, 3).map((c) => c.code) });
    expect(await Promise.all(cards.map((c) => balanceOf(rig, c.id)))).toEqual([0n, 0n, 0n, 1000n]);
    await ledgersAgree(rig);
  });

  it('refuses a wrong, spent, expired or disabled code with one answer', async () => {
    const spent = await issue(rig, '100');
    await place(rig, { codes: [spent.code] });
    const disabled = await issue(rig, '100');
    await rig.m.giftCards.disable(rig.owner, disabled.id);
    const expired = await issue(rig, '100');
    await rig.p.td.admin.query("UPDATE gift_cards SET expires_at = now() - interval '1 day' WHERE id = $1", [expired.id]);
    for (const code of ['2222-2222-2222-2222', spent.code, disabled.code, expired.code]) {
      await expect(place(rig, { codes: [code] })).rejects.toMatchObject({ kind: 'invalid', code: 'giftcards.code_invalid' });
    }
  });

  it('GFT-5: two orders racing one card never spend more than it holds', async () => {
    const card = await issue(rig, '6000');
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => place(rig, { codes: [card.code] })));
    const spent = await one<{ spent: string }>(rig, 'SELECT coalesce(sum(amount_minor), 0)::text AS spent FROM order_gift_tenders WHERE gift_card_id = $1', [card.id]);
    expect(BigInt(spent.spent)).toBeLessThanOrEqual(6000n);
    expect((await balanceOf(rig, card.id)) + BigInt(spent.spent)).toBe(6000n);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    await ledgersAgree(rig);
  });

  it('GFT-7: a cancel before collection gives the money back once, however often it is asked', async () => {
    const card = await issue(rig, '2000');
    const order = await place(rig, { codes: [card.code] });
    await act(rig, order.orderId, 'reject').catch(async () => act(rig, order.orderId, 'cancel'));
    expect(await balanceOf(rig, card.id)).toBe(2000n);
    await expect(act(rig, order.orderId, 'cancel')).rejects.toMatchObject({ kind: 'conflict' });
    await rig.p.td.db.withStore(rig.shop.storeId, (tx) => rig.p.app.checkoutHold.on(tx, rig.shop.storeId).releaseHold(order.orderId));
    expect(await balanceOf(rig, card.id)).toBe(2000n);
    await ledgersAgree(rig);
  });

  it('GFT-8: after delivery the merchant chooses the card or the original method, never more to cards than cards paid', async () => {
    for (const [refundTo, toCard] of [['gift_card', 2000n], ['original', 1000n]] as const) {
      const card = await issue(rig, '2000');
      const order = await place(rig, { codes: [card.code] });
      await complete(rig, order.orderId);
      const line = (await view(rig, order.orderId)).lines[0]?.id ?? '';
      // 4500 of 5500, of which cash paid 3500: the original method takes it first, the card only what is over.
      await rig.p.app.orders.refundOrder(rig.owner, order.orderId, { lines: [{ lineId: line, quantity: 1 }], refundTo });
      expect(await balanceOf(rig, card.id)).toBe(toCard);
      expect(await paid(order.orderId)).toMatchObject({ refunded: '4500', gift_refunded: String(toCard) });
      await ledgersAgree(rig);
    }
  });

  it('GFT-9: a cancel after collection and a return give the card back what it paid', async () => {
    const card = await issue(rig, '2000');
    const order = await place(rig, { codes: [card.code] });
    await complete(rig, order.orderId);
    await act(rig, order.orderId, 'return_after');
    expect(await balanceOf(rig, card.id)).toBe(2000n);
    expect(await paid(order.orderId)).toMatchObject({ refunded: '5500', gift_refunded: '2000' });

    const whole = await issue(rig, '9000');
    const gifted = await place(rig, { codes: [whole.code] });
    await act(rig, gifted.orderId, 'cancel');
    expect(await balanceOf(rig, whole.id)).toBe(9000n);
    await ledgersAgree(rig);
  });

  it('GFT-6: the cached balance equals the ledger after any mix of spending, cancelling and refunding', async () => {
    const card = await issue(rig, '20000');
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48_271) % 2_147_483_647) % n;
    const open: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      const pick = random(3);
      if (pick === 0 || open.length === 0) open.push((await place(rig, { codes: [card.code] }).catch(() => undefined))?.orderId ?? '');
      else {
        const [orderId = ''] = open.splice(random(open.length), 1);
        if (orderId === '') continue;
        if (pick === 1) await act(rig, orderId, 'cancel').catch(() => act(rig, orderId, 'reject'));
        else {
          await complete(rig, orderId).catch(() => undefined);
          await act(rig, orderId, 'return_after').catch(() => undefined);
        }
      }
      await ledgersAgree(rig);
    }
  }, 90_000);
});

describe('a card a shopper buys (GFT-2, GFT-3)', () => {
  async function giftShop(): Promise<{ variantId: string }> {
    const variantId = rig.shop.variantId;
    await rig.m.giftCards.markProduct(rig.owner, await productOf(rig, variantId));
    return { variantId };
  }
  const unmark = async (): Promise<void> => rig.m.giftCards.unmarkProduct(rig.owner, await productOf(rig, rig.shop.variantId));
  const cardsOf = async (orderId: string) => (await rig.m.giftCards.ofOrder(rig.owner, orderId)).bought;

  it('is issued once per unit when the money is collected, shown to whoever holds the order’s link, and mailed', async () => {
    const { variantId } = await giftShop();
    try {
      const order = await place(rig, { variantId, quantity: 2, email: 'buyer@example.com' });
      // A gift card order alone has no delivery and no tax.
      expect(order.totalMinor).toBe('9000');
      await settled(rig);
      expect(await cardsOf(order.orderId)).toEqual([]);
      await complete(rig, order.orderId);
      await vi.waitFor(async () => expect(await cardsOf(order.orderId)).toHaveLength(2), { timeout: 10_000 });
      await rig.m.giftCards.issueForOrder(rig.shop.storeId, order.orderId);
      expect(await cardsOf(order.orderId)).toHaveLength(2);

      const shown = await rig.m.giftCards.shopperView(rig.shop.subdomain, order.trackingToken);
      expect(shown.cards).toHaveLength(2);
      expect((await rig.m.giftCards.shopperView(rig.shop.subdomain, 'not-the-token-of-it')).cards).toEqual([]);
      const page = await rig.p.send({ host: `checkout.${rig.p.domains.stores}`, path: `/o/${rig.shop.subdomain}/${order.trackingToken}` });
      expect(page.body).toContain(shown.cards[0]?.code);

      rig.mails.length = 0;
      await rig.m.sendCardMails();
      expect(rig.mails.map((mail) => mail.to)).toEqual(['buyer@example.com', 'buyer@example.com']);
      expect(rig.mails.map((mail) => mail.text).join('\n')).toContain(shown.cards[0]?.code);

      // The code bought works at the checkout.
      const spent = await place(rig, { codes: [shown.cards[0]?.code ?? ''], variantId: rig.shop.scarceVariantId });
      expect(spent.paymentStatus).toBe('collected');

      // GFT-3: a spent card refuses the cancel of the order that bought it.
      await expect(act(rig, order.orderId, 'return_after')).rejects.toMatchObject({ code: 'giftcards.already_spent' });
    } finally {
      await unmark();
    }
  });

  it('is disabled when the order that bought it is cancelled, and no card pays for a card', async () => {
    const { variantId } = await giftShop();
    try {
      const existing = await issue(rig, '50000');
      const order = await place(rig, { variantId, codes: [existing.code] });
      expect(await balanceOf(rig, existing.id)).toBe(50_000n);
      await complete(rig, order.orderId);
      await vi.waitFor(async () => expect(await cardsOf(order.orderId)).toHaveLength(1), { timeout: 10_000 });
      const line = (await view(rig, order.orderId)).lines[0]?.id ?? '';
      await expect(rig.p.app.orders.refundOrder(rig.owner, order.orderId, { lines: [{ lineId: line, quantity: 1 }] })).rejects.toBeInstanceOf(Error);
      await act(rig, order.orderId, 'return_after');
      expect((await cardsOf(order.orderId))[0]?.status).toBe('disabled');
      await ledgersAgree(rig);
    } finally {
      await unmark();
    }
  });
});

describe('reports (GFT-10)', () => {
  it('counts a sale when the card is spent, not when it is sold', async () => {
    const other = await rig.p.shop();
    const store: Rig = { ...rig, shop: other, owner: ownerOf(other) };
    const reports = createReportService({ reader: createPostgresReportReader(rig.p.td.db), clock: systemClock });
    const gross = async (): Promise<bigint> => {
      await settled(store);
      return BigInt((await reports.read(store.owner, 'sales', {})).totals?.['gross'] ?? '0');
    };
    const product = await productOf(store, other.variantId);
    await store.m.giftCards.markProduct(store.owner, product);
    const sold = await place(store, { variantId: other.variantId, email: 'b@example.com' });
    await complete(store, sold.orderId);
    expect(await gross()).toBe(0n);
    await vi.waitFor(async () => expect((await store.m.giftCards.shopperView(other.subdomain, sold.trackingToken)).cards).toHaveLength(1), { timeout: 10_000 });
    const [card] = (await store.m.giftCards.shopperView(other.subdomain, sold.trackingToken)).cards;
    await store.m.giftCards.unmarkProduct(store.owner, product);
    const bought = await place(store, { codes: [card?.code ?? ''] });
    await complete(store, bought.orderId).catch(() => undefined);
    expect(await gross()).toBe(4500n);
  });
});

describe('codes stay out of logs, audit and events (GFT-12)', () => {
  it('writes a code nowhere it could be read again', async () => {
    const logs = captureLogs();
    try {
      const card = await issue(rig, '3000');
      await place(rig, { codes: [card.code] });
      await settled(rig);
      const bare = card.code.replaceAll('-', '');
      const stored = await one<{ found: string }>(rig, `SELECT count(*)::text AS found FROM (SELECT to_jsonb(a)::text AS t FROM audit_log a UNION ALL SELECT to_jsonb(e)::text FROM outbox_events e UNION ALL SELECT to_jsonb(i)::text FROM order_idempotency i) x WHERE x.t LIKE '%' || $1 || '%' OR x.t LIKE '%' || $2 || '%'`, [bare, card.code]);
      expect(stored.found).toBe('0');
      expect(logs.text()).not.toContain(bare);
      expect(logs.text()).not.toContain(card.code);
    } finally {
      logs.stop();
    }
  });
});

describe('erasing a shopper (GFT-13)', () => {
  it('takes the note and the customer off their cards', async () => {
    const order = await place(rig, { phone: '0509990001' });
    const customer = await one<{ customer_id: string }>(rig, 'SELECT customer_id FROM orders WHERE id = $1', [order.orderId]);
    const made = await rig.m.giftCards.issue(rig.owner, { valueMinor: '500', note: 'for Zahra', customerId: customer.customer_id });
    await rig.p.app.orders.eraseShopper(rig.owner, { phone: '0509990001' });
    expect(await rig.m.giftCards.get(rig.owner, made.card.id)).toMatchObject({ note: '', customerId: null });
  });
});
