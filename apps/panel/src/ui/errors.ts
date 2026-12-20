// What a merchant is told when a call fails (spec 13.6: every screen has an error state). The server's own
// sentence is used when it spoke, in the language the panel asked for; the panel writes only for the cases
// where nothing came back.
import { ApiError } from '../api/http.ts';
import { t, type Lang } from '../lib/i18n.ts';

export function messageOf(lang: Lang, error: unknown): string {
  if (!(error instanceof ApiError)) return t(lang, 'error.unknown');
  if (error.code === 'network') return t(lang, 'error.network');
  if (error.code === 'bad_response') return t(lang, 'error.bad_response');
  if (error.message !== '') return error.message;
  if (error.status === 403) return t(lang, 'error.forbidden');
  if (error.status === 404) return t(lang, 'error.not_found');
  return t(lang, 'error.unknown');
}

/** The field a refusal names (`content.value_invalid` carries `details.field`), or undefined. */
export function fieldOf(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const field = error.details?.['field'];
  return typeof field === 'string' ? field : undefined;
}

export const isUnauthorized = (error: unknown): boolean => error instanceof ApiError && error.status === 401;
