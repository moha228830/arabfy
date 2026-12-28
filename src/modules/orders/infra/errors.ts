// What the database says when one of its rules refuses, turned into the module's own
// errors. The rules are the database's (migration 0017, and the catalog's 0011 for the
// stock); this only gives each refusal the code the page and the tests know.
import { AppError } from '../../../kernel/errors.ts';

interface PgFailure {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly message: string;
}

function pgFailure(error: unknown): PgFailure | undefined {
  if (typeof error !== 'object' || error === null || !('message' in error) || typeof error.message !== 'string') return undefined;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined;
  return { code, constraint, message: error.message };
}

const UNIQUE_VIOLATION = '23505';

const UNIQUE: Readonly<Record<string, readonly [AppError['kind'], string]>> = {
  order_blocklist_phone_key: ['conflict', 'orders.phone_already_blocked'],
  carrier_settlement_parcel_once: ['conflict', 'orders.settlement_parcel_invalid'],
};

// `<code>: <detail>` raised by the triggers of 0017 and by the stock functions of 0011.
const RAISED: readonly (readonly [string, AppError['kind'], string])[] = [
  ['orders.transition_refused', 'conflict', 'orders.transition_refused'],
  ['orders.refund_required', 'invalid', 'orders.refund_required'],
  ['payments.ledger_exceeds', 'conflict', 'payments.ledger_exceeds'],
  ['payments.ledger_mismatch', 'conflict', 'payments.ledger_mismatch'],
  ['payments.refund_everything_by_action', 'conflict', 'payments.refund_everything_by_action'],
  ['payments.refund_not_collected', 'conflict', 'payments.refund_not_collected'],
  ['payments.refund_shipping_exceeds', 'conflict', 'payments.refund_shipping_exceeds'],
  ['payments.refund_line_exceeds', 'conflict', 'payments.refund_quantity_exceeds'],
  ['payments.refund_line_amount', 'conflict', 'payments.refund_line_amount'],
  ['payments.refund_mismatch', 'conflict', 'payments.refund_mismatch'],
  ['giftcards.already_spent', 'conflict', 'giftcards.already_spent'],
  ['giftcards.line_not_refundable', 'conflict', 'giftcards.line_not_refundable'],
  ['orders.settlement_exceeds', 'conflict', 'orders.settlement_exceeds'],
  ['orders.settlement_parcel_invalid', 'conflict', 'orders.settlement_parcel_invalid'],
  ['catalog.out_of_stock', 'conflict', 'orders.out_of_stock'],
  ['catalog.variant_not_found', 'invalid', 'orders.variant_not_found'],
  ['catalog.stock_invalid', 'invalid', 'orders.lines_invalid'],
];

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u;

/** The module's error for a refusal by the database, or the error itself when it is not one. */
export function translate(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const failure = pgFailure(error);
  if (failure === undefined) return error;
  const { code, constraint, message } = failure;
  if (code === UNIQUE_VIOLATION && constraint !== undefined) {
    const known = UNIQUE[constraint];
    if (known !== undefined) return new AppError(known[0], known[1], { cause: error });
  }
  for (const [prefix, kind, appCode] of RAISED) {
    if (!message.startsWith(`${prefix}:`)) continue;
    // The id after the colon is the variant the refusal is about: the shopper's page may name it.
    const id = UUID.exec(message)?.[0];
    return new AppError(kind, appCode, { cause: error, ...(id === undefined ? {} : { details: { variantId: id } }) });
  }
  return error;
}
