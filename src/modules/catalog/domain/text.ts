// Handles, titles and the one input rule they share. A handle is a segment of a
// url: no space and none of / ? # % (the same rule as the table's CHECK).
import { AppError } from '../../../kernel/errors.ts';

const HANDLE = /^[^\s/?#%]+$/u;
const MAX_HANDLE = 200;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 20_000;

export function isValidHandle(handle: string): boolean {
  return handle.length > 0 && handle.length <= MAX_HANDLE && HANDLE.test(handle);
}

/** A handle the caller gave, or an error. Letters of any script are fine; case is kept. */
export function requireHandle(handle: string): string {
  const trimmed = handle.trim();
  if (!isValidHandle(trimmed)) throw new AppError('invalid', 'catalog.handle_invalid');
  return trimmed;
}

/** `Blue Mug!` becomes `blue-mug`; a title with no latin letters or digits gives nothing. */
export function slugOf(title: string): string {
  return title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 80)
    .replaceAll(/-+$/gu, '');
}

/** A title in at least one language; each is cut at no more than 200 characters by refusal, not silently. */
export function requireTitles(titleAr: string, titleEn: string): void {
  if (titleAr.trim() === '' && titleEn.trim() === '') throw new AppError('invalid', 'catalog.title_required');
  if (titleAr.length > MAX_TITLE || titleEn.length > MAX_TITLE) throw new AppError('invalid', 'catalog.text_too_long');
}

export function requireLength(text: string, max: number = MAX_DESCRIPTION): string {
  if (text.length > max) throw new AppError('invalid', 'catalog.text_too_long');
  return text;
}
