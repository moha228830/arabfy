// The search query (spec 9.3): a length limit, and the characters LIKE would
// read as wildcards made plain. The folding itself is the database's own
// function, applied to the stored text and to the query alike (the LIKE
// characters are made plain in the SQL, after the folding).
import { AppError } from '../../../kernel/errors.ts';

export const MAX_QUERY = 100;
export const MAX_RESULTS = 50;

export function requireQuery(q: string): string {
  const trimmed = q.trim();
  if (trimmed === '' || trimmed.length > MAX_QUERY) throw new AppError('invalid', 'catalog.query_invalid');
  return trimmed;
}
