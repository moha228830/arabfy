// Input is checked at the edge (spec 17): every body, query and param passes a
// zod schema before a use case sees it, and what does not match is refused with
// the paths that failed, never the values (they may be personal data).
import type { ZodType } from 'zod';
import { AppError } from '../errors.ts';

export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.slice(0, 20).map((issue) => ({ path: issue.path.join('.'), code: issue.code }));
  throw new AppError('invalid', 'request.invalid', { details: { issues } });
}
