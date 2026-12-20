// CSV the way Excel in Arabic opens it (spec 14, EXP-1, EXP-2): UTF-8 with a byte order mark, CRLF line ends,
// and every text cell that could run as a formula written as text.
export type Cell = string | number | bigint | Date | null;

export const BOM = '﻿';

// A cell that starts with one of these is a formula to a spreadsheet: = + - @, and the tab and the carriage
// return that some programs strip before looking (OWASP "CSV injection").
const FORMULA_START = /^[=+\-@\t\r]/u;

/** The text of one cell: a formula-looking text gets an apostrophe in front, and a cell that needs it is quoted. */
export function cellText(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  const text = value instanceof Date ? value.toISOString() : value;
  const safe = FORMULA_START.test(text) ? `'${text}` : text;
  return /[",\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function toCsv(headers: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const lines = [headers, ...rows].map((row) => row.map(cellText).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}
