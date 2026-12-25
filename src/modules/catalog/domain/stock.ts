// Stock rules the use cases check before the database is asked (the database
// holds the same lines: a count is never below zero, an order names a positive
// whole quantity for each variant).
import { AppError } from '../../../kernel/errors.ts';
import type { StockLine } from './model.ts';

export const MAX_STOCK = 1_000_000_000;
export const MAX_ORDER_LINES = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function isUuid(value: string): boolean {
  return UUID.test(value);
}

export function requireCount(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_STOCK) throw new AppError('invalid', 'catalog.stock_invalid');
  return value;
}

/** A change to a count: a whole number other than zero, not larger than a count can be. */
export function requireDelta(value: number): number {
  if (!Number.isInteger(value) || value === 0 || Math.abs(value) > MAX_STOCK) throw new AppError('invalid', 'catalog.stock_invalid');
  return value;
}

export function requireLines(lines: readonly StockLine[]): readonly StockLine[] {
  if (lines.length === 0 || lines.length > MAX_ORDER_LINES) throw new AppError('invalid', 'catalog.stock_invalid');
  for (const line of lines) {
    if (!isUuid(line.variantId) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_STOCK) {
      throw new AppError('invalid', 'catalog.stock_invalid');
    }
  }
  return lines;
}

/** Stock fell through the threshold with this change: it was above it (or unlimited) and now is not. */
export function crossedLow(before: number | null, after: number, threshold: number): boolean {
  return after <= threshold && (before === null || before > threshold);
}
