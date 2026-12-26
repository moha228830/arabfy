// The shipments of an order and the machine each one follows (spec 18.7). An order has one or more shipments; each holds some
// quantity of the order's lines. The order's own delivery status and attempts are NOT set by hand: they are `deriveFulfilment`
// of its shipments, a function the database holds a copy of (0103_shipments.sql), and a test makes sure the two agree.
//
// A shipment's table of moves is, like the order's, written once. The migration holds the copy the database enforces and
// test/orders/model.test.ts fails if the two differ, or if either differs from docs/spec/order-model.py.
import { derive, type FulfilmentStatus, type OrderAction, type OrderState } from './machines.ts';

export const SHIPMENT_STATUSES = ['unfulfilled', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant', 'cancelled'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/** The statuses by name, so the code asks for `SHIPPED.delivered` and never compares a status to a text of its own. */
export const SHIPPED: { readonly [K in ShipmentStatus]: K } = {
  unfulfilled: 'unfulfilled',
  preparing: 'preparing',
  out_for_delivery: 'out_for_delivery',
  delivered: 'delivered',
  delivery_failed: 'delivery_failed',
  returned_to_merchant: 'returned_to_merchant',
  cancelled: 'cancelled',
};

/** The most times one shipment goes out for delivery. */
export const MAX_SHIPMENT_ATTEMPTS = 3;

export const SHIPMENT_ACTIONS = ['prepare', 'ship', 'deliver', 'fail', 'retry', 'back', 'cancel', 'undeliver', 'collect_cash', 'uncollect_cash'] as const;
export type ShipmentAction = (typeof SHIPMENT_ACTIONS)[number];

/** What a shipment is, for the table: its status, the times it went out, and whether its cash was collected (cash on delivery only). */
export interface ShipmentState {
  readonly status: ShipmentStatus;
  readonly attempts: number;
  readonly cash: boolean;
}

/** What the move does to the cash of the shipment: nothing, takes it, or gives it back. */
export type CashEffect = 'keep' | 'collect' | 'uncollect';

export interface ShipmentTransition {
  readonly action: ShipmentAction;
  readonly fromStatus: readonly ShipmentStatus[];
  readonly toStatus: ShipmentStatus;
  readonly attemptsDelta: number;
  /** The attempts so far must be below this. */
  readonly attemptsBelow: number | null;
  /** The cash must be as said before the move: collected (true), not collected (false), or either (null). */
  readonly needsCash: boolean | null;
  readonly cash: CashEffect;
  /** The move belongs to the merchant's corrections (owner only, with a reason, inside the week). */
  readonly correction: boolean;
}

function row(r: Partial<ShipmentTransition> & Pick<ShipmentTransition, 'action' | 'fromStatus' | 'toStatus'>): ShipmentTransition {
  return { attemptsDelta: 0, attemptsBelow: null, needsCash: null, cash: 'keep', correction: false, ...r };
}

const DRAFT: readonly ShipmentStatus[] = ['unfulfilled'];
const EARLY: readonly ShipmentStatus[] = ['unfulfilled', 'preparing'];
const OUT: readonly ShipmentStatus[] = ['out_for_delivery'];
const DELIVERED: readonly ShipmentStatus[] = ['delivered'];
const FAILED: readonly ShipmentStatus[] = ['delivery_failed'];

export const SHIPMENT_TRANSITIONS: readonly ShipmentTransition[] = [
  row({ action: 'prepare', fromStatus: DRAFT, toStatus: 'preparing' }),
  row({ action: 'ship', fromStatus: EARLY, toStatus: 'out_for_delivery', attemptsDelta: 1 }),
  row({ action: 'deliver', fromStatus: OUT, toStatus: 'delivered' }),
  row({ action: 'fail', fromStatus: OUT, toStatus: 'delivery_failed' }),
  row({ action: 'retry', fromStatus: FAILED, toStatus: 'out_for_delivery', attemptsDelta: 1, attemptsBelow: MAX_SHIPMENT_ATTEMPTS }),
  row({ action: 'back', fromStatus: FAILED, toStatus: 'returned_to_merchant' }),
  row({ action: 'cancel', fromStatus: EARLY, toStatus: 'cancelled' }),
  row({ action: 'undeliver', fromStatus: DELIVERED, toStatus: 'out_for_delivery', needsCash: false, correction: true }),
  row({ action: 'collect_cash', fromStatus: DELIVERED, toStatus: 'delivered', needsCash: false, cash: 'collect' }),
  row({ action: 'uncollect_cash', fromStatus: DELIVERED, toStatus: 'delivered', needsCash: true, cash: 'uncollect', correction: true }),
];

/** The row of the table that fits this shipment for this action, or undefined. */
export function shipmentTransitionFor(state: ShipmentState, action: ShipmentAction): ShipmentTransition | undefined {
  return SHIPMENT_TRANSITIONS.find(
    (t) =>
      t.action === action &&
      t.fromStatus.includes(state.status) &&
      (t.attemptsBelow === null || state.attempts < t.attemptsBelow) &&
      (t.needsCash === null || t.needsCash === state.cash),
  );
}

export function applyShipmentTransition(state: ShipmentState, t: ShipmentTransition): ShipmentState {
  return { status: t.toStatus, attempts: state.attempts + t.attemptsDelta, cash: t.cash === 'collect' ? true : t.cash === 'uncollect' ? false : state.cash };
}

/** What a shipment says of itself to the order: where it stands and how many times it went out. */
export interface ShipmentFacts {
  readonly status: ShipmentStatus;
  readonly attempts: number;
}

/**
 * The order's delivery status and attempts from its shipments (spec 18.7). Cancelled shipments are not counted. A shipment that
 * came back is not counted either, unless every shipment came back: then the order's package is back with the merchant.
 * Of the rest: any out for delivery means out; else any failed means failed; else all delivered means delivered; else, if one was
 * delivered and the others wait, the order is still on its way; else any being prepared means preparing; else not begun.
 */
export function deriveFulfilment(shipments: readonly ShipmentFacts[]): { readonly fulfilment: FulfilmentStatus; readonly attempts: number } {
  const live = shipments.filter((s) => s.status !== SHIPPED.cancelled);
  const open = live.filter((s) => s.status !== SHIPPED.returned_to_merchant);
  const most = (list: readonly ShipmentFacts[]): number => list.reduce((m, s) => Math.max(m, s.attempts), 0);
  const has = (status: ShipmentStatus): boolean => open.some((s) => s.status === status);
  if (live.length === 0) return { fulfilment: 'unfulfilled', attempts: 0 };
  if (open.length === 0) return { fulfilment: 'returned_to_merchant', attempts: most(live) };
  const attempts = most(open);
  if (has(SHIPPED.out_for_delivery)) return { fulfilment: 'out_for_delivery', attempts };
  if (has(SHIPPED.delivery_failed)) return { fulfilment: 'delivery_failed', attempts };
  if (open.every((s) => s.status === SHIPPED.delivered)) return { fulfilment: 'delivered', attempts };
  if (has(SHIPPED.delivered)) return { fulfilment: 'out_for_delivery', attempts };
  return { fulfilment: has(SHIPPED.preparing) ? 'preparing' : 'unfulfilled', attempts };
}

/**
 * May the shipment `index` go back to the merchant? Only when every other shipment is settled for now: failed, back already, or delivered.
 * A shipment that waits or is on its way is finished first, so the order never has a hole in it.
 */
export function mayGoBack(shipments: readonly ShipmentFacts[], index: number): boolean {
  return shipments.every((s, i) => i === index || s.status === SHIPPED.delivery_failed || s.status === SHIPPED.returned_to_merchant || s.status === SHIPPED.delivered);
}

/** When a shipment goes back and another was delivered, its lines are not lost: they wait in a new draft shipment. */
export function needsRedraft(shipments: readonly ShipmentFacts[], index: number): boolean {
  return shipments.some((s, i) => i !== index && s.status === SHIPPED.delivered);
}

/**
 * The cash due on each shipment of a cash-on-delivery order (spec 18.7): the order's total shared by the value of each shipment's lines,
 * rounded down, with what is left over on the shipment that holds the earliest line. `grossMinor` is the value of each shipment's lines.
 */
export function shareOfTotal(totalMinor: bigint, subtotalMinor: bigint, grossMinor: readonly bigint[], firstIndex: number): readonly bigint[] {
  if (subtotalMinor === 0n) return grossMinor.map((_, i) => (i === firstIndex ? totalMinor : 0n));
  const shares = grossMinor.map((gross) => (totalMinor * gross) / subtotalMinor);
  const left = totalMinor - shares.reduce((sum, s) => sum + s, 0n);
  return shares.map((s, i) => (i === firstIndex ? s + left : s));
}

/**
 * The shipment move each old order button makes on every shipment it can reach (the buttons are shortcuts for "all of them").
 * `collect` is the cash of a cash-on-delivery order, `fix_uncollect` gives it back.
 */
export const MIRRORED: Readonly<Partial<Record<OrderAction, ShipmentAction>>> = {
  prepare: 'prepare',
  ship: 'ship',
  deliver: 'deliver',
  fail: 'fail',
  retry: 'retry',
  back: 'back',
  fix_undeliver: 'undeliver',
  cancel: 'cancel',
  reject: 'cancel',
  expire: 'cancel',
  collect: 'collect_cash',
  fix_uncollect: 'uncollect_cash',
};

/** The moves a merchant makes on one shipment by its own button; `cancel` is the order's (or a merge's), never a button. */
export const SHIPMENT_BUTTONS: readonly ShipmentAction[] = SHIPMENT_ACTIONS.filter((a) => a !== 'cancel');

/** Where the order goes once its shipments say so: its status and payment by the derived rule of spec 10.3. */
export function orderAfterSync(order: OrderState, shipments: readonly ShipmentFacts[]): OrderState {
  const facts = deriveFulfilment(shipments);
  const next = derive(order.status, facts.fulfilment, order.payment);
  return { ...order, status: next.status, fulfilment: facts.fulfilment, payment: next.payment, attempts: facts.attempts };
}
