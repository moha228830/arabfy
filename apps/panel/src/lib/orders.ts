// What an order action asks of the merchant and what it sends (spec 10.3, 10.5). The table of moves lives on the
// server; the panel only knows, for each action, which inputs its route takes: a reason, the refund tick, the stock
// choice, the courier. The server decides which actions an order may take now and the panel draws those alone.
import type { ActionBody, OrderAction } from '../api/api.ts';
import { assertNever } from './never.ts';

export type { OrderAction };

/** The order the buttons are drawn in: the forward moves first, then the ones that end or undo. */
export const ACTION_ORDER: readonly OrderAction[] = ['confirm', 'prepare', 'ship', 'deliver', 'collect', 'retry', 'fail', 'reject', 'cancel', 'back', 'return_after', 'fix_uncollect', 'fix_undeliver'];

/** The corrections are the store owner's alone (ORD-24): staff would only be refused. */
const OWNER_ONLY: readonly OrderAction[] = ['fix_uncollect', 'fix_undeliver'];

export function visibleActions(allowed: readonly string[], role: string): readonly OrderAction[] {
  return ACTION_ORDER.filter((action) => allowed.includes(action) && (role !== 'staff' || !OWNER_ONLY.includes(action)));
}

export interface ActionNeeds {
  readonly reason: 'none' | 'optional' | 'required';
  /** The merchant must tick that the money went back to the customer. */
  readonly refund: boolean;
  /** The merchant chooses whether the stock goes back. */
  readonly restock: boolean;
  readonly courier: boolean;
  /** The move ends or undoes something: it is asked for twice before it is sent. */
  readonly confirm: boolean;
}

const NOTHING: ActionNeeds = { reason: 'none', refund: false, restock: false, courier: false, confirm: false };

/** `paymentStatus` decides the refund of a cancel and of a return to the store: money collected has to go back. */
export function needsOf(action: OrderAction, order: { readonly paymentStatus: string }): ActionNeeds {
  const collected = order.paymentStatus === 'collected';
  switch (action) {
    case 'confirm':
    case 'prepare':
    case 'deliver':
    case 'collect':
      return NOTHING;
    case 'ship':
    case 'retry':
      return { ...NOTHING, courier: true };
    case 'reject':
    case 'fail':
      return { ...NOTHING, reason: 'optional', confirm: true };
    case 'cancel':
      return { ...NOTHING, reason: 'optional', refund: collected, confirm: true };
    case 'back':
      return { ...NOTHING, refund: collected, confirm: true };
    case 'fix_uncollect':
    case 'fix_undeliver':
      return { ...NOTHING, reason: 'required', confirm: true };
    case 'return_after':
      return { ...NOTHING, reason: 'optional', refund: true, restock: true, confirm: true };
  }
  return assertNever(action);
}

/** Does the action open a form before it is sent, or go at once. */
export const asksFirst = (needs: ActionNeeds): boolean => needs.confirm || needs.reason !== 'none' || needs.refund || needs.restock || needs.courier;

export interface ActionForm {
  readonly reason: string;
  readonly refunded: boolean;
  readonly restock: boolean;
  readonly courierName: string;
  readonly trackingNumber: string;
}

export const EMPTY_FORM: ActionForm = { reason: '', refunded: false, restock: false, courierName: '', trackingNumber: '' };

/** What is missing before the server would refuse it: a written reason, or the refund tick. */
export function problemOf(needs: ActionNeeds, form: ActionForm): 'reason' | 'refund' | undefined {
  if (needs.reason === 'required' && form.reason.trim() === '') return 'reason';
  if (needs.refund && !form.refunded) return 'refund';
  return undefined;
}

/** The body of the call: only the fields the action's route takes, and no blank text. */
export function actionBody(needs: ActionNeeds, form: ActionForm): ActionBody {
  const reason = form.reason.trim();
  const courierName = form.courierName.trim();
  const trackingNumber = form.trackingNumber.trim();
  return {
    ...(needs.reason !== 'none' && reason !== '' ? { reason } : {}),
    ...(needs.refund ? { refundedToCustomer: form.refunded } : {}),
    ...(needs.restock ? { restock: form.restock } : {}),
    ...(needs.courier && courierName !== '' ? { courierName } : {}),
    ...(needs.courier && trackingNumber !== '' ? { trackingNumber } : {}),
  };
}

const ENDED = ['rejected', 'expired', 'cancelled', 'returned', 'delivery_failed', 'returned_to_merchant', 'voided', 'refunded'];
const DONE = ['completed', 'delivered', 'collected'];

/** The pill of a status: green when it went well, red when it ended badly, amber when it waits for the merchant. */
export function toneOf(status: string): 'live' | 'warn' | 'fail' | '' {
  if (DONE.includes(status)) return 'live';
  if (ENDED.includes(status)) return 'fail';
  if (status === 'pending_confirmation') return 'warn';
  return '';
}
