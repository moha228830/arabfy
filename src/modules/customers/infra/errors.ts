// What the database refuses, in the module's words.
import { AppError } from '../../../kernel/errors.ts';

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

export function translate(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const { code, constraint } = error as { code?: string; constraint?: string };
  if (code === UNIQUE_VIOLATION && constraint === 'customer_segments_name_key') return new AppError('conflict', 'customers.segment_name_taken', { cause: error });
  if (code === FOREIGN_KEY_VIOLATION && constraint === 'coupons_segment_fkey') return new AppError('conflict', 'customers.segment_in_use', { cause: error });
  return error;
}
