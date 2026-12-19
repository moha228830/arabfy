// A subdomain made from the store's name (spec 8): Latin letters and digits
// kept, Arabic letters transliterated, everything else a hyphen. The use case
// tries the plain name first and then the name with a short random suffix; the
// database decides which are free, so two stores never race for one.
import { isValidSubdomain } from '../../../kernel/http/subdomain.ts';

const ARABIC: Readonly<Record<string, string>> = {
  ا: 'a', أ: 'a', إ: 'a', آ: 'a', ء: '', ؤ: 'w', ئ: 'y', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh',
  د: 'd', ذ: 'dh', ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh',
  ف: 'f', ق: 'q', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w', ي: 'y', ى: 'a', ة: 'a',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

/** Room for "-" and a five-character suffix inside the 40 characters. */
const BASE_MAX = 34;
export const SUFFIX_LENGTH = 5;
const SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** What a name that makes nothing usable becomes before its suffix. */
const FALLBACK_BASE = 'shop';

function trimHyphens(text: string): string {
  return text.replace(/^-+|-+$/g, '');
}

/** The name as lower case latin letters, digits and single hyphens; possibly empty. */
export function slugOf(name: string): string {
  const latin = Array.from(name.normalize('NFKD').replace(/\p{M}/gu, ''))
    .map((ch) => ARABIC[ch] ?? ch)
    .join('')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  return trimHyphens(trimHyphens(latin).slice(0, BASE_MAX));
}

/** Five random characters, from bytes the caller supplies. */
export function suffixFrom(bytes: Uint8Array): string {
  return Array.from(bytes.slice(0, SUFFIX_LENGTH), (b) => SUFFIX_ALPHABET.charAt(b % SUFFIX_ALPHABET.length)).join('');
}

/**
 * The names to try, in order: the plain slug when it is a valid name, then the
 * slug with a fresh suffix each time. `suffix` is called once per attempt.
 */
export function* subdomainAttempts(name: string, suffix: () => string, attempts: number): Generator<string> {
  const slug = slugOf(name);
  if (isValidSubdomain(slug)) yield slug;
  const base = slug === '' ? FALLBACK_BASE : slug;
  for (let i = 0; i < attempts; i += 1) yield `${base}-${suffix()}`;
}
