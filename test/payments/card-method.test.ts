// PAY-8: the card method is a third method of the registry, of the database's checks and of the three machines
// (walked here as the model walks the other two), and it is never offered to a shopper, nor paid, while no gateway is
// installed: a program that has only the built-in providers has no way to start a card payment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOf } from '../../src/modules/checkout/application/quote-preview.ts';
import {
  PAYMENT_METHOD_IDS,
  TRANSITIONS,
  actionsFrom,
  invariantProblems,
  isPaymentMethod,
  methodsCollecting,
  methodsShown,
  paidOnline,
  paymentMethodRule,
  type OrderState,
} from '../../src/modules/orders/index.ts';
import { BUILTIN_PROVIDERS } from '../../src/modules/payments/infra/builtin-providers.ts';
import { closeRig, createPaymentsRig, deliver, captured, countOf, makeVariant, placeInput, startCard, startInput, stockOf, type PaymentsRig } from './kit.ts';

const key = (s: OrderState): string => `${s.status}/${s.fulfilment}/${s.payment}/${String(s.attempts)}/${String(s.late)}`;
const rowsOf = (method: string): string[] => TRANSITIONS.filter((t) => (t.methods as readonly string[]).includes(method)).map((t) => `${t.action}/${t.fromStatus.join()}/${t.fromPayment.join()}/${t.toPayment ?? ''}`);

describe('PAY-8: the registry', () => {
  it('has card, collected at any time after confirmation, shown only with a gateway', () => {
    expect(PAYMENT_METHOD_IDS).toContain('card');
    expect(isPaymentMethod('card')).toBe(true);
    expect(paymentMethodRule('card')).toMatchObject({ shown: 'with_gateway', collect: 'any_time', carriesCodFee: false });
    expect(methodsCollecting('any_time')).toEqual(['manual', 'card']);
    expect(paidOnline('card')).toBe(true);
    expect(paidOnline('cod') || paidOnline('manual')).toBe(false);
  });

  it('is offered to nobody while no gateway is installed, whatever the merchant has written', () => {
    const setup = setupOf({ manualInstructionsAr: 'حوّل المبلغ', manualInstructionsEn: 'Transfer the amount' });
    expect(setup.hasGateway).toBe(false);
    expect(methodsShown(setup)).toEqual(['cod', 'manual']);
    expect(methodsShown({ hasInstructions: false, hasGateway: false })).toEqual(['cod']);
    expect(methodsShown({ hasInstructions: true, hasGateway: true })).toEqual(['cod', 'manual', 'card']);
  });

  it('has no provider among the built-in ones', () => {
    expect(BUILTIN_PROVIDERS.map((p) => p.method)).toEqual(['cod', 'manual']);
  });
});

describe('PAY-8: the machines walk it', () => {
  it('reaches an end from every state, keeps the invariants, and collects any time after confirmation', () => {
    const start: OrderState = { status: 'pending_confirmation', fulfilment: 'unfulfilled', payment: 'pending', method: 'card', attempts: 0, late: false };
    const seen = new Map<string, OrderState>();
    const queue = [start];
    for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
      if (seen.has(key(s))) continue;
      seen.set(key(s), s);
      for (const a of actionsFrom(s)) queue.push(a.next);
    }
    expect(seen.size).toBeGreaterThan(10);
    for (const s of seen.values()) {
      expect(invariantProblems(s), key(s)).toEqual([]);
      if (!['rejected', 'expired', 'cancelled', 'returned', 'completed'].includes(s.status)) expect(actionsFrom(s).length, key(s)).toBeGreaterThan(0);
    }
    const confirmed: OrderState = { ...start, status: 'confirmed' };
    expect(actionsFrom(confirmed).map((a) => a.action)).toContain('collect');
    expect(actionsFrom(start).map((a) => a.action)).not.toContain('collect');
    expect([...seen.values()].some((s) => s.status === 'completed' && s.payment === 'collected')).toBe(true);
  });

  it('has a card row wherever the table has manual, and no row for card that manual does not have', () => {
    expect(rowsOf('card')).toEqual(rowsOf('manual'));
  });
});

describe('PAY-8: the database', () => {
  let rig: PaymentsRig;
  beforeAll(async () => {
    rig = await createPaymentsRig({ providers: 'builtin' });
  });
  afterAll(async () => {
    await closeRig(rig);
  });

  it('takes card in its method check and in the table of moves, as the domain table says', async () => {
    const check = await rig.admin.query<{ def: string }>("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'orders_method_check'");
    expect(check.rows[0]?.def).toContain("'card'");
    const db = await rig.admin.query<{ action: string; variant: string; methods: string[] }>("SELECT action, variant, methods FROM order_transitions WHERE 'card' = ANY (methods)");
    const domain = TRANSITIONS.filter((t) => (t.methods as readonly string[]).includes('card'));
    expect(db.rows.length).toBe(domain.length);
    expect(db.rows.map((r) => `${r.action}/${r.variant}`).toSorted()).toEqual(domain.map((t) => `${t.action}/${t.variant}`).toSorted());
  });

  it('cannot be paid with the built-in providers only: no order, no hold, no stock taken', async () => {
    const variantId = await makeVariant(rig, { stock: 3 });
    await expect(rig.payments.startPayment(startInput(rig, { variantId }))).rejects.toMatchObject({ code: 'payments.method_unavailable' });
    const asCard = placeInput(rig, { variantId });
    await expect(rig.orders.placeOrder({ ...asCard, request: { ...asCard.request, paymentMethod: 'card' } })).rejects.toMatchObject({ code: 'orders.payment_method_invalid' });
    expect(await stockOf(rig, variantId)).toBe(3);
    expect(await countOf(rig, 'payment_holds')).toBe(0);
    expect(await countOf(rig, 'orders', "payment_method = 'card'")).toBe(0);
  });

  it('hears nothing for it either: a notification for the card method is refused with nothing to read it', async () => {
    await expect(rig.payments.receiveNotification({ storeId: rig.shop.storeId, method: 'card', body: new Uint8Array(), headers: {} })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(rig.payments.receiveNotification({ storeId: rig.shop.storeId, method: 'cod', body: new Uint8Array(), headers: {} })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('is startable once a gateway is handed in (the fake, in a test)', async () => {
    const withGateway = await createPaymentsRig();
    try {
      const variantId = await makeVariant(withGateway, { stock: 2 });
      const started = await startCard(withGateway, { variantId });
      await deliver(withGateway, captured(started));
      expect(await countOf(withGateway, 'orders', "payment_method = 'card' AND payment_status = 'collected'")).toBe(1);
    } finally {
      await closeRig(withGateway);
    }
  });
});
