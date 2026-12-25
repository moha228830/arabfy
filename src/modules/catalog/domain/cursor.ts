// The place a list page stops: the creation time and id of its last row. A page after it is the rows strictly
// before that pair in the list's order, so a row added or removed elsewhere moves no other row across a page edge
// (CAT-12). It travels as one opaque string; the time keeps the database's own precision, as text.
import { AppError } from '../../../kernel/errors.ts';
import { isUuid } from './stock.ts';

export interface Cursor {
  /** `YYYY-MM-DDTHH:MM:SS.ffffffZ`, written by the database. */
  readonly at: string;
  readonly id: string;
}

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.at}|${cursor.id}`, 'utf8').toString('base64url');
}

/** The cursor a page made; anything else is refused, never guessed at. */
export function decodeCursor(text: string): Cursor {
  const [at = '', id = '', ...rest] = Buffer.from(text, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !AT.test(at) || !isUuid(id)) throw new AppError('invalid', 'catalog.cursor_invalid');
  return { at, id };
}
