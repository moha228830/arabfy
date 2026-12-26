// SHP-6: the exhaustive check of the order together with its parcels (spec 18.7), as ORD-22 is for the order alone. It generates every
// state reachable from a new order with one parcel, through the parcel buttons, the split, the order's own buttons that remain
// (confirm, reject, cancel, collect, the corrections, the return after delivery) and the passing of the week, and proves:
// every state reaches an end, the five invariants of spec 10.3 hold in each, and so do the ones the parcels add (a parcel's cash only
// when it is delivered; a cash-on-delivery order collected only when every parcel that stayed has its cash; the parcels hold the
// order's units exactly; the order's delivery status is the derived one). It then proves the parcel table of the code is the table
// of the database, and that the derived rule of the code is the database's function over every combination of up to three parcels.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invariantProblems, transitionFor, applyTransition, type OrderState } from '../../src/modules/orders/domain/machines.ts';
import {
  SHIPMENT_BUTTONS,
  SHIPMENT_STATUSES,
  SHIPMENT_TRANSITIONS,
  applyShipmentTransition,
  deriveFulfilment,
  mayGoBack,
  needsRedraft,
  orderAfterSync,
  shipmentTransitionFor,
  type ShipmentStatus,
} from '../../src/modules/orders/domain/shipments.ts';
import { PAYMENT_METHOD_IDS } from '../../src/modules/orders/domain/payment-methods.ts';
import { createShippingRig, type ShippingRig } from '../shipping/kit.ts';

interface Parcel {
  readonly status: ShipmentStatus;
  readonly attempts: number;
  readonly cash: boolean;
  /** How many of the order's units it holds. */
  readonly units: number;
  /** A returned parcel whose units wait in a new draft. */
  readonly redrafted: boolean;
}
interface World {
  readonly status: OrderState['status'];
  readonly payment: OrderState['payment'];
  readonly method: OrderState['method'];
  readonly late: boolean;
  readonly parcels: readonly Parcel[];
}

const UNITS = 2;
const MAX_PARCELS = 5;
const parcelKey = (p: Parcel): string => `${p.status}.${String(p.attempts)}.${String(p.cash)}.${String(p.units)}.${String(p.redrafted)}`;
/** Parcels are a set: two worlds that differ only by the order of their parcels are one state. */
const normal = (w: World): World => ({ ...w, parcels: w.parcels.toSorted((a, b) => parcelKey(a).localeCompare(parcelKey(b))) });
const key = (w: World): string => `${w.status}/${w.payment}/${w.method}/${String(w.late)}/${normal(w).parcels.map(parcelKey).join(',')}`;
const isCod = (w: World): boolean => w.method === 'cod';
const isOpen = (p: Parcel): boolean => p.status !== 'cancelled' && p.status !== 'returned_to_merchant';

function projected(w: World): OrderState {
  const facts = deriveFulfilment(w.parcels);
  return { status: w.status, fulfilment: facts.fulfilment, payment: w.payment, method: w.method, attempts: facts.attempts, late: w.late };
}
const settle = (w: World): World => {
  const next = orderAfterSync(projected(w), w.parcels);
  return { ...w, status: next.status, payment: next.payment };
};

/** After a parcel moved: the order follows (sync), and a cash-on-delivery order whose every parcel has its cash is collected. */
function after(w: World): World {
  let next = settle(w);
  const staying = next.parcels.filter(isOpen);
  if (isCod(next) && next.status === 'confirmed' && next.payment === 'pending' && staying.length > 0 && staying.every((p) => p.status === 'delivered' && p.cash)) {
    const t = transitionFor(projected(next), 'collect');
    if (t !== undefined) {
      const s = applyTransition(projected(next), t);
      next = { ...next, status: s.status, payment: s.payment };
    }
  }
  return next;
}

function steps(w: World): readonly { readonly action: string; readonly next: World }[] {
  const out: { action: string; next: World }[] = [];
  const state = projected(w);
  const live = w.status === 'confirmed';
  const replace = (i: number, p: Parcel, extra: readonly Parcel[] = []): readonly Parcel[] => [...w.parcels.slice(0, i), p, ...w.parcels.slice(i + 1), ...extra];

  // The order's own buttons that remain.
  for (const action of ['confirm', 'reject', 'expire', 'cancel', 'return_after', 'fix_uncollect'] as const) {
    const t = transitionFor(state, action);
    if (t === undefined) continue;
    const s = applyTransition(state, t);
    const ends = action === 'reject' || action === 'expire' || action === 'cancel';
    const parcels = ends ? w.parcels.map((p) => (p.status === 'unfulfilled' || p.status === 'preparing' ? { ...p, status: 'cancelled' as const } : p)) : action === 'fix_uncollect' && isCod(w) ? w.parcels.map((p) => ({ ...p, cash: false })) : w.parcels;
    if (ends && parcels.some((p) => p.status !== 'cancelled' && p.status !== 'returned_to_merchant')) continue;
    out.push({ action, next: { ...w, status: s.status, payment: s.payment, parcels } });
  }
  if (w.status === 'completed' && !w.late) out.push({ action: 'age7d', next: { ...w, late: true } });
  if (!isCod(w)) {
    const t = transitionFor(state, 'collect');
    if (t !== undefined) {
      const s = applyTransition(state, t);
      out.push({ action: 'collect', next: { ...w, status: s.status, payment: s.payment } });
    }
  } else {
    const t = transitionFor(state, 'collect');
    if (t !== undefined) out.push({ action: 'collect', next: after({ ...w, parcels: w.parcels.map((p) => (p.status === 'delivered' ? { ...p, cash: true } : p)) }) });
  }

  // The split of a draft that holds more than one unit.
  w.parcels.forEach((p, i) => {
    if (p.status === 'unfulfilled' && p.units > 1 && ['pending_confirmation', 'confirmed'].includes(w.status) && w.parcels.length < 4) {
      out.push({ action: 'split', next: { ...w, parcels: replace(i, { ...p, units: p.units - 1 }, [{ status: 'unfulfilled', attempts: 0, cash: false, units: 1, redrafted: false }]) } });
    }
  });

  // The parcel buttons.
  if (live || w.status === 'completed') {
    w.parcels.forEach((p, i) => {
      for (const action of SHIPMENT_BUTTONS) {
        const t = shipmentTransitionFor({ status: p.status, attempts: p.attempts, cash: p.cash }, action);
        if (t === undefined) continue;
        if (w.status === 'completed' && !t.correction) continue;
        if (t.correction && w.late) continue;
        if (t.cash !== 'keep' && !isCod(w)) continue;
        if (action === 'uncollect_cash' && w.payment === 'collected') continue;
        if (action === 'back' && !mayGoBack(w.parcels, i)) continue;
        const moved = applyShipmentTransition({ status: p.status, attempts: p.attempts, cash: p.cash }, t);
        const redraft = action === 'back' && needsRedraft(w.parcels, i);
        const parcel: Parcel = { ...p, status: moved.status, attempts: moved.attempts, cash: moved.cash, redrafted: redraft };
        const extra: readonly Parcel[] = redraft ? [{ status: 'unfulfilled', attempts: 0, cash: false, units: p.units, redrafted: false }] : [];
        const moved2 = { ...w, parcels: replace(i, parcel, extra) };
        const next = after(moved2);
        // A sync that would return a collected order needs the money ticked back; the model does it, as the merchant must.
        out.push({ action: `${action}#${String(i)}`, next });
      }
    });
  }
  // Going back and being sent again can go on for ever; the model looks as far as five parcels.
  return out.filter((e) => e.next.parcels.length <= MAX_PARCELS);
}

function problems(w: World): readonly string[] {
  const found = [...invariantProblems(projected(w))];
  for (const p of w.parcels) if (p.cash && p.status !== 'delivered') found.push('cash on a parcel that is not delivered');
  const staying = w.parcels.filter(isOpen);
  if (isCod(w) && w.payment === 'collected' && w.status !== 'returned' && staying.some((p) => !(p.status === 'delivered' && p.cash))) found.push('cash on delivery collected before every parcel has its cash');
  const counted = w.parcels.filter((p) => p.status !== 'cancelled' && !(p.status === 'returned_to_merchant' && p.redrafted));
  if (w.status !== 'rejected' && w.status !== 'expired' && w.status !== 'cancelled' && counted.reduce((n, p) => n + p.units, 0) !== UNITS) found.push('the parcels do not hold the order exactly');
  if ((w.status === 'rejected' || w.status === 'expired' || w.status === 'cancelled') && w.parcels.some((p) => p.status !== 'cancelled' && p.status !== 'returned_to_merchant')) found.push('an order ended with a parcel still alive');
  if (w.status === 'returned' && w.payment === 'voided' && w.parcels.some(isOpen)) found.push('returned with a parcel that stayed');
  if (w.parcels.some((p) => p.attempts > 3)) found.push('more than three attempts on a parcel');
  return found;
}

const isEnd = (w: World): boolean => ['rejected', 'expired', 'cancelled', 'returned'].includes(w.status) || (w.status === 'completed' && w.late);

function explore(): Map<string, { world: World; next: readonly string[] }> {
  const seen = new Map<string, { world: World; next: readonly string[] }>();
  const queue: World[] = PAYMENT_METHOD_IDS.map((method) => ({ status: 'pending_confirmation', payment: 'pending', method, late: false, parcels: [{ status: 'unfulfilled', attempts: 0, cash: false, units: UNITS, redrafted: false }] }));
  for (let w = queue.shift(); w !== undefined; w = queue.shift()) {
    if (seen.has(key(w))) continue;
    const edges = steps(w);
    seen.set(key(w), { world: w, next: edges.map((e) => key(e.next)) });
    for (const e of edges) queue.push(e.next);
  }
  return seen;
}

describe('SHP-6: the order with its parcels, every reachable state', () => {
  const reachable = explore();

  it('reaches a good number of states, and keeps every invariant in each', () => {
    expect(reachable.size).toBeGreaterThan(500);
    const bad = [...reachable.values()].flatMap(({ world }) => problems(world).map((p) => `${key(world)}: ${p}`));
    expect(bad).toEqual([]);
  });

  it('leaves no state without a way forward, and from every state an end can be reached', () => {
    const stuck = [...reachable.values()].filter(({ world, next }) => !isEnd(world) && next.length === 0).map(({ world }) => key(world));
    expect(stuck).toEqual([]);
    const endsAt = new Set([...reachable.entries()].filter(([, v]) => isEnd(v.world)).map(([k]) => k));
    let grew = true;
    while (grew) {
      grew = false;
      for (const [k, v] of reachable) if (!endsAt.has(k) && v.next.some((n) => endsAt.has(n))) {
        endsAt.add(k);
        grew = true;
      }
    }
    const trapped = [...reachable.keys()].filter((k) => !endsAt.has(k));
    expect(trapped).toEqual([]);
  });

  it('reaches every parcel status, a partial delivery, a redraft and a return of the whole order', () => {
    const worlds = [...reachable.values()].map((v) => v.world);
    for (const status of SHIPMENT_STATUSES) expect(worlds.some((w) => w.parcels.some((p) => p.status === status)), status).toBe(true);
    expect(worlds.some((w) => w.parcels.some((p) => p.status === 'delivered') && w.parcels.some((p) => p.status === 'unfulfilled') && w.status === 'confirmed')).toBe(true);
    expect(worlds.some((w) => w.parcels.some((p) => p.redrafted))).toBe(true);
    expect(worlds.some((w) => w.status === 'returned' && w.parcels.every((p) => p.status === 'returned_to_merchant' || p.status === 'cancelled'))).toBe(true);
    expect(worlds.some((w) => w.status === 'completed' && w.parcels.filter((p) => p.status === 'delivered').length === 2)).toBe(true);
  });
});

describe('SHP-6: the code and the database say the same', () => {
  let t: ShippingRig;
  beforeAll(async () => {
    t = await createShippingRig();
  });
  afterAll(async () => {
    await t.close();
  });

  it('holds the table of parcel moves of the code row for row', async () => {
    const rows = await t.sql<{ action: string; from_status: string[]; to_status: string; attempts_delta: number; attempts_below: number | null; needs_cash: boolean | null; cash: string; correction: boolean }>(
      'SELECT action, from_status, to_status, attempts_delta, attempts_below, needs_cash, cash, correction FROM shipment_transitions ORDER BY action',
    );
    const code = SHIPMENT_TRANSITIONS.map((r) => ({ action: r.action, from_status: [...r.fromStatus], to_status: r.toStatus, attempts_delta: r.attemptsDelta, attempts_below: r.attemptsBelow, needs_cash: r.needsCash, cash: r.cash, correction: r.correction })).toSorted((a, b) => a.action.localeCompare(b.action));
    expect(rows).toEqual(code);
  });

  it('derives the order\'s delivery status and attempts as the database does, for every combination of up to three parcels', async () => {
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }] });
    const kinds: readonly { status: ShipmentStatus; attempts: number }[] = SHIPMENT_STATUSES.flatMap((status): { status: ShipmentStatus; attempts: number }[] =>
      status === 'cancelled' || status === 'unfulfilled' || status === 'preparing' ? [{ status, attempts: 0 }] : [1, 2].map((attempts) => ({ status, attempts })),
    );
    const client = await t.rig.catalog.stores.td.admin.connect();
    let checked = 0;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      const combos: (typeof kinds)[] = [];
      for (const a of kinds) {
        combos.push([a]);
        for (const b of kinds) {
          combos.push([a, b]);
          for (const c of kinds) combos.push([a, b, c]);
        }
      }
      for (const combo of combos) {
        await client.query('DELETE FROM shipments WHERE order_id = $1', [placed.orderId]);
        let n = 0;
        for (const p of combo) {
          n += 1;
          await client.query('INSERT INTO shipments (store_id, order_id, number, status, attempts) VALUES ($1, $2, $3, $4, $5)', [t.shop.storeId, placed.orderId, n, p.status, p.attempts]);
        }
        const r = await client.query<{ f: string; a: number }>('SELECT out_fulfilment AS f, out_attempts AS a FROM orders_shipments_derive($1, $2)', [t.shop.storeId, placed.orderId]);
        const expected = deriveFulfilment(combo);
        expect({ f: r.rows[0]?.f, a: r.rows[0]?.a }, JSON.stringify(combo)).toEqual({ f: expected.fulfilment, a: expected.attempts });
        checked += 1;
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(checked).toBeGreaterThan(1400);
  });
});
