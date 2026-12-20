// Reading what a cart form or a script posted: a urlencoded body (repeated names
// kept, `updates[]` once per line) or a JSON object. Only the names the cart door
// asks for are ever read; the rest is ignored, which is how a price or a total a
// browser adds goes nowhere (ORD-1).
import { AppError } from '../../../kernel/errors.ts';

export interface Fields {
  first(name: string): string | undefined;
  all(name: string): readonly string[];
  has(name: string): boolean;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function listOf(value: unknown): string[] {
  const many = Array.isArray(value) ? value : [value];
  return many.flatMap((item) => textOf(item) ?? []);
}

export function fieldsOf(body: unknown): Fields {
  const record = typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {};
  const all = (name: string): readonly string[] => (Object.hasOwn(record, name) ? listOf(Reflect.get(record, name)) : []);
  return { first: (name) => all(name)[0], all, has: (name) => all(name).length > 0 };
}

/** A whole number as typed; anything else is a bad quantity, never a guess. */
export function integerOf(text: string | undefined): number {
  const trimmed = text?.trim();
  if (trimmed === undefined || !/^-?\d{1,6}$/u.test(trimmed)) throw new AppError('invalid', 'checkout.quantity_invalid');
  return Number(trimmed);
}

const RETURN_MAX = 200;

/** Where to send the browser after the change: a path on this store, nothing else (never an open redirect). */
export function returnPath(wanted: string | undefined, fallback: string): string {
  if (wanted === undefined || wanted === '' || wanted.length > RETURN_MAX) return fallback;
  if (!wanted.startsWith('/') || wanted.startsWith('//') || /[\\\s]/u.test(wanted) || wanted.includes('://')) return fallback;
  for (const char of wanted) if ((char.codePointAt(0) ?? 0) < 32) return fallback;
  return wanted;
}
