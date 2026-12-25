// The cursor of the orders list: where the last order of a page was, as the opaque text a client sends back to ask for
// the page after it. It names an instant at microsecond precision (the database's own, which a JavaScript date would
// cut) and an order id; nothing in it is trusted, it is parsed and checked like any input.
import { AppError } from '../../../kernel/errors.ts';
import type { OrderPosition } from '../domain/types.ts';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function encodeCursor(position: OrderPosition): string {
  return Buffer.from(JSON.stringify([position.at, position.id])).toString('base64url');
}

export function decodeCursor(cursor: string): OrderPosition {
  const invalid = new AppError('invalid', 'orders.page_invalid');
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) throw invalid;
  const [at, id] = parsed as unknown[];
  if (typeof at !== 'string' || !INSTANT.test(at) || typeof id !== 'string' || !UUID.test(id)) throw invalid;
  return { at, id };
}
