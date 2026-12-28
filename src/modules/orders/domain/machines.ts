// The three state machines of an order, as ONE table (spec 10.3). The order has a
// status, its delivery has a status and its payment has a status; a fourth fact,
// the number of delivery attempts, rides along. Nobody sets the order status to
// `completed` or `returned` by hand: after every action `derive` computes it.
//
// This table is written once. The migration (0017_orders.sql) holds a copy that the
// database enforces, and test/orders/model.test.ts fails if the two differ, or if
// either differs from docs/spec/order-model.py, the exhaustive model of the machines.
import { COD_METHOD, PAYMENT_METHOD_IDS, methodsCollecting, paymentMethodRule, type PaymentMethod } from './payment-methods.ts';

export type { PaymentMethod };

export const ORDER_STATUSES = ['pending_confirmation', 'confirmed', 'completed', 'rejected', 'expired', 'cancelled', 'returned'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const FULFILMENT_STATUSES = ['unfulfilled', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant'] as const;
export type FulfilmentStatus = (typeof FULFILMENT_STATUSES)[number];
export const PAYMENT_STATUSES = ['pending', 'collected', 'voided', 'refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** The orders that ended: nothing more happens to them (spec 10.3: the model's TERMINAL set). */
export const ENDED_STATUSES: readonly OrderStatus[] = ['rejected', 'expired', 'cancelled', 'returned'];
/** The order waits for the merchant to confirm or reject it. */
export const awaitsConfirmation = (status: OrderStatus): boolean => status === 'pending_confirmation';
/** The money for the order is in the merchant's hands. */
export const isCollected = (payment: PaymentStatus): boolean => payment === 'collected';
// m27 B (spec 18.15): what the offer after a purchase asks of an order.
/** Waiting for the merchant, or confirmed. */
export const stillOpen = (status: string): boolean => status === 'pending_confirmation' || status === 'confirmed';
/** Nothing of it has been prepared or sent. */
export const notStarted = (fulfilment: string): boolean => fulfilment === 'unfulfilled';
/** No money has moved. */
export const nothingCollected = (payment: string): boolean => payment === 'pending';
export const isCashOnDelivery = (method: string): boolean => method === COD_METHOD;

/**
 * Where the order stands for the shopper: its own status, or, once it is confirmed and on its way, where its delivery
 * stands. This is the title of the tracking card.
 */
export function shopperStage(status: OrderStatus, fulfilment: FulfilmentStatus): OrderStatus | FulfilmentStatus {
  return status !== 'confirmed' || fulfilment === 'unfulfilled' ? status : fulfilment;
}

/**
 * The sentence the shopper reads under the order number: an ended order says how it ended, a completed or delivered one
 * that it arrived, one out on the road where the road stands, a confirmed one that it is confirmed. A new order has no
 * stage of its own yet (undefined): the page thanks the shopper instead.
 */
export function shopperLead(status: OrderStatus, fulfilment: FulfilmentStatus): OrderStatus | FulfilmentStatus | undefined {
  if (ENDED_STATUSES.includes(status)) return status;
  if (status === 'completed' || fulfilment === 'delivered') return 'delivered';
  if (fulfilment === 'out_for_delivery' || fulfilment === 'delivery_failed' || fulfilment === 'returned_to_merchant') return fulfilment;
  return status === 'confirmed' ? 'confirmed' : undefined;
}
export const MAX_DELIVERY_ATTEMPTS = 3;
/** How long after completion the merchant may still correct a mistake (ORD-24). */
export const CORRECTION_DAYS = 7;
/** An order that waits for confirmation longer than this is late: the last reminder to the merchant goes after it (spec 14). */
export const CONFIRM_LATE_HOURS = 12;

export const ACTIONS = [
  'confirm',
  'reject',
  'expire',
  'cancel',
  'prepare',
  'ship',
  'deliver',
  'fail',
  'retry',
  'back',
  'collect',
  'fix_uncollect',
  'fix_undeliver',
  'return_after',
] as const;
export type OrderAction = (typeof ACTIONS)[number];

/** What a state is, for the table: the three statuses, how it is paid, the attempts so far, and whether the correction window has closed. */
export interface OrderState {
  readonly status: OrderStatus;
  readonly fulfilment: FulfilmentStatus;
  readonly payment: PaymentStatus;
  readonly method: PaymentMethod;
  readonly attempts: number;
  /** Completed seven days ago or more: only a return after delivery is still possible. */
  readonly late: boolean;
}

export type StockEffect = 'none' | 'release' | 'optional';

/** One row of the table: an action, where it may start, and what it does. */
export interface Transition {
  readonly action: OrderAction;
  /** Tells apart the rows of one action that differ by condition. */
  readonly variant: string;
  readonly fromStatus: readonly OrderStatus[];
  readonly fromFulfilment: readonly FulfilmentStatus[];
  readonly fromPayment: readonly PaymentStatus[];
  readonly methods: readonly PaymentMethod[];
  /** The attempts so far must be below this (a retry after three failures is refused). */
  readonly attemptsBelow: number | null;
  /** Refused once the correction window has closed. */
  readonly notLate: boolean;
  readonly toStatus: OrderStatus | null;
  readonly toFulfilment: FulfilmentStatus | null;
  readonly toPayment: PaymentStatus | null;
  readonly attemptsDelta: number;
  /** The merchant must tick that the money went back to the customer, and the amount is recorded. */
  readonly refund: 'none' | 'required';
  /** Does the stock the order took go back: always, never, or as the merchant chooses. */
  readonly stock: StockEffect;
  /** Does the coupon use the order counted go back. */
  readonly coupon: boolean;
}

const BOTH = PAYMENT_METHOD_IDS;
const LIVE_PAYMENT: readonly PaymentStatus[] = ['pending', 'collected'];
const MOVING: readonly FulfilmentStatus[] = ['unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed', 'delivered'];

function row(r: Partial<Transition> & Pick<Transition, 'action' | 'fromStatus' | 'fromFulfilment' | 'fromPayment'>): Transition {
  return {
    variant: 'any',
    methods: BOTH,
    attemptsBelow: null,
    notLate: false,
    toStatus: null,
    toFulfilment: null,
    toPayment: null,
    attemptsDelta: 0,
    refund: 'none',
    stock: 'none',
    coupon: false,
    ...r,
  };
}

const WAITING: readonly OrderStatus[] = ['pending_confirmation'];
const CONFIRMED: readonly OrderStatus[] = ['confirmed'];

/** Money is collected once delivered for a method that is paid on delivery, and any time after confirmation otherwise. */
function collectRow(method: PaymentMethod): Transition {
  const anyTime = paymentMethodRule(method).collect === 'any_time';
  return row({ action: 'collect', variant: method, fromStatus: CONFIRMED, fromFulfilment: anyTime ? MOVING : ['delivered'], fromPayment: ['pending'], methods: [method], toPayment: 'collected' });
}

/** Taking back "delivered" is only possible while the money stands in a state the earlier machine allowed: a method collected only once delivered has none yet. */
function undeliverRow(method: PaymentMethod): Transition {
  const anyTime = paymentMethodRule(method).collect === 'any_time';
  return row({
    action: 'fix_undeliver',
    variant: method,
    fromStatus: ['confirmed', 'completed'],
    fromFulfilment: ['delivered'],
    fromPayment: anyTime ? LIVE_PAYMENT : ['pending'],
    methods: [method],
    notLate: true,
    toFulfilment: 'out_for_delivery',
  });
}

export const TRANSITIONS: readonly Transition[] = [
  row({ action: 'confirm', fromStatus: WAITING, fromFulfilment: ['unfulfilled'], fromPayment: ['pending'], toStatus: 'confirmed' }),
  row({ action: 'reject', fromStatus: WAITING, fromFulfilment: ['unfulfilled'], fromPayment: ['pending'], toStatus: 'rejected', toPayment: 'voided', stock: 'release', coupon: true }),
  row({ action: 'expire', fromStatus: WAITING, fromFulfilment: ['unfulfilled'], fromPayment: ['pending'], toStatus: 'expired', toPayment: 'voided', stock: 'release', coupon: true }),
  row({ action: 'cancel', variant: 'void', fromStatus: CONFIRMED, fromFulfilment: ['unfulfilled', 'preparing'], fromPayment: ['pending'], toStatus: 'cancelled', toPayment: 'voided', stock: 'release', coupon: true }),
  row({ action: 'cancel', variant: 'refund', fromStatus: CONFIRMED, fromFulfilment: ['unfulfilled', 'preparing'], fromPayment: ['collected'], toStatus: 'cancelled', toPayment: 'refunded', refund: 'required', stock: 'release', coupon: true }),
  row({ action: 'prepare', fromStatus: CONFIRMED, fromFulfilment: ['unfulfilled'], fromPayment: LIVE_PAYMENT, toFulfilment: 'preparing' }),
  row({ action: 'ship', fromStatus: CONFIRMED, fromFulfilment: ['unfulfilled', 'preparing'], fromPayment: LIVE_PAYMENT, toFulfilment: 'out_for_delivery', attemptsDelta: 1 }),
  row({ action: 'deliver', fromStatus: CONFIRMED, fromFulfilment: ['out_for_delivery'], fromPayment: LIVE_PAYMENT, toFulfilment: 'delivered' }),
  row({ action: 'fail', fromStatus: CONFIRMED, fromFulfilment: ['out_for_delivery'], fromPayment: LIVE_PAYMENT, toFulfilment: 'delivery_failed' }),
  row({ action: 'retry', fromStatus: CONFIRMED, fromFulfilment: ['delivery_failed'], fromPayment: LIVE_PAYMENT, attemptsBelow: MAX_DELIVERY_ATTEMPTS, toFulfilment: 'out_for_delivery', attemptsDelta: 1 }),
  row({ action: 'back', variant: 'void', fromStatus: CONFIRMED, fromFulfilment: ['delivery_failed'], fromPayment: ['pending'], toFulfilment: 'returned_to_merchant', stock: 'release', coupon: true }),
  row({ action: 'back', variant: 'refund', fromStatus: CONFIRMED, fromFulfilment: ['delivery_failed'], fromPayment: ['collected'], toFulfilment: 'returned_to_merchant', refund: 'required', stock: 'release', coupon: true }),
  ...PAYMENT_METHOD_IDS.map(collectRow),
  row({ action: 'fix_uncollect', fromStatus: ['confirmed', 'completed'], fromFulfilment: MOVING, fromPayment: ['collected'], notLate: true, toPayment: 'pending' }),
  ...PAYMENT_METHOD_IDS.map(undeliverRow),
  row({ action: 'return_after', fromStatus: ['completed'], fromFulfilment: ['delivered'], fromPayment: ['collected'], toStatus: 'returned', toPayment: 'refunded', refund: 'required', stock: 'optional', coupon: true }),
];

/** The derived rule (spec 10.3): the order status after an action is computed, never set by hand. */
export function derive(status: OrderStatus, fulfilment: FulfilmentStatus, payment: PaymentStatus): { readonly status: OrderStatus; readonly payment: PaymentStatus } {
  if (status !== 'confirmed' && status !== 'completed') return { status, payment };
  if (fulfilment === 'returned_to_merchant') {
    if (payment !== 'pending' && payment !== 'collected') throw new RangeError('a returned package with money that is neither pending nor collected');
    return { status: 'returned', payment: payment === 'collected' ? 'refunded' : 'voided' };
  }
  return { status: fulfilment === 'delivered' && payment === 'collected' ? 'completed' : 'confirmed', payment };
}

/** The rows of the table that fit this state for this action (at most one: the rows of an action exclude each other). */
export function transitionFor(state: OrderState, action: OrderAction): Transition | undefined {
  return TRANSITIONS.find(
    (t) =>
      t.action === action &&
      t.fromStatus.includes(state.status) &&
      t.fromFulfilment.includes(state.fulfilment) &&
      t.fromPayment.includes(state.payment) &&
      t.methods.includes(state.method) &&
      (t.attemptsBelow === null || state.attempts < t.attemptsBelow) &&
      !(t.notLate && state.late),
  );
}

/** The state after the action, the derived rule applied. */
export function applyTransition(state: OrderState, t: Transition): OrderState {
  const derived = derive(t.toStatus ?? state.status, t.toFulfilment ?? state.fulfilment, t.toPayment ?? state.payment);
  return { ...state, status: derived.status, fulfilment: t.toFulfilment ?? state.fulfilment, payment: derived.payment, attempts: state.attempts + t.attemptsDelta };
}

/** Every action allowed from a state, with where it leads. */
export function actionsFrom(state: OrderState): readonly { readonly action: OrderAction; readonly transition: Transition; readonly next: OrderState }[] {
  const found: { action: OrderAction; transition: Transition; next: OrderState }[] = [];
  for (const action of ACTIONS) {
    const transition = transitionFor(state, action);
    if (transition !== undefined) found.push({ action, transition, next: applyTransition(state, transition) });
  }
  return found;
}

/** The five invariants of spec 10.3, and what follows from the derived rule. Empty when the state is sound. */
export function invariantProblems(s: OrderState): readonly string[] {
  const problems: string[] = [];
  if (ENDED_STATUSES.includes(s.status) && s.payment !== 'voided' && s.payment !== 'refunded') problems.push('an order that ended has a live payment');
  const done = s.fulfilment === 'delivered' && s.payment === 'collected' && (s.status === 'confirmed' || s.status === 'completed');
  if ((s.status === 'completed') !== done) problems.push('completed does not match delivered plus collected');
  if (methodsCollecting('once_delivered').includes(s.method) && s.payment === 'collected' && s.fulfilment !== 'delivered') problems.push('cash on delivery collected before delivery');
  if (s.status === 'pending_confirmation' && (s.fulfilment !== 'unfulfilled' || s.payment !== 'pending')) problems.push('an order waiting for confirmation has moved');
  if (s.attempts > MAX_DELIVERY_ATTEMPTS) problems.push('more than three delivery attempts');
  return problems;
}

export function isEnded(status: OrderStatus): boolean {
  return ENDED_STATUSES.includes(status);
}
