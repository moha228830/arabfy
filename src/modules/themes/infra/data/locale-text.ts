// Text exists in Arabic and English; the reader gets the language asked for and
// falls back to the other where that one is empty (spec 9.1).
import type { Locale } from '../../domain/contract.ts';

export function pickText(locale: Locale, ar: string | null | undefined, en: string | null | undefined): string {
  const first = locale === 'ar' ? ar : en;
  const second = locale === 'ar' ? en : ar;
  if (first !== null && first !== undefined && first.trim() !== '') return first;
  return second ?? '';
}

export function pickList(
  locale: Locale,
  ar: readonly string[] | null | undefined,
  en: readonly string[] | null | undefined,
): readonly string[] {
  const first = locale === 'ar' ? ar : en;
  const second = locale === 'ar' ? en : ar;
  if (first !== null && first !== undefined && first.length > 0) return first;
  return second ?? [];
}

/** Handles, types and queries come from a URL: no NUL (Postgres refuses it) and no absurd length. */
export function safeText(value: string, maxLength: number): string | undefined {
  if (value.length > maxLength || value.includes('\u0000')) return undefined;
  return value;
}
