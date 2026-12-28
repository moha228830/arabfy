// What a review may be (spec 18.15, REV): the lengths, the word list, the name shown, and the signature of the link a
// buyer writes it through. Pure: no database, no clock.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';

export const REVIEW_LINK_DAYS = 60;
export const TITLE_MAX = 100;
export const BODY_MAX = 2000;
export const REPLY_MAX = 1000;
export const PHOTOS_MAX = 3;
/** Submissions of one link in all: far more than an honest buyer's edits. */
export const SUBMISSIONS_MAX = 40;
export const WORDS_MAX = 200;

export type PublishMode = 'hold' | 'auto';
export type ReviewStatus = 'pending' | 'approved' | 'hidden' | 'deleted';
export type NameMode = 'name' | 'verified';

export interface ReviewText {
  readonly rating: number;
  readonly title: string;
  readonly body: string;
}

const invalid = (code: string): AppError => new AppError('invalid', code);

/** Control characters other than a newline are not text. */
function clean(text: string, newlines: boolean): string {
  return Array.from(text.replaceAll('\r\n', '\n')).filter((c) => (newlines && c === '\n') || !/\p{Cc}/u.test(c)).join('').trim();
}

export function cleanReview(input: { readonly rating: unknown; readonly title: string; readonly body: string }): ReviewText {
  const rating = Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw invalid('reviews.rating_invalid');
  const title = clean(input.title, false);
  const body = clean(input.body, true);
  if (title.length > TITLE_MAX || body.length > BODY_MAX) throw invalid('reviews.text_too_long');
  return { rating, title, body };
}

/** «First name L.», or the whole of a single word; empty (the page writes «verified buyer») when the buyer prefers. */
export function authorName(fullName: string, mode: NameMode): string {
  if (mode === 'verified') return '';
  const words = clean(fullName, false).split(/\s+/u).filter((w) => w !== '' && w !== '—');
  const first = words[0]?.slice(0, 40) ?? '';
  const last = words.length > 1 ? (words.at(-1) ?? '') : '';
  const initial = Array.from(last.replace(/^ال(?=\p{L}{2})/u, ''))[0] ?? '';
  return initial === '' ? first : `${first} ${initial}.`;
}

/** The same Arabic word written with another hamza, teh marbuta or tashkeel is the same word; Latin letters ignore case. */
function normalise(text: string): string {
  return text
    .normalize('NFKC')
    .replaceAll(/[\u064B-\u065F\u0670\u0640]/gu, '')
    .replaceAll(/[أإآ]/gu, 'ا')
    .replaceAll('ة', 'ه')
    .replaceAll('ى', 'ي')
    .toLowerCase();
}

const LINK = /https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(?:com|net|org|io|co|me|sa|eg|shop|store|info|xyz|ly)\b/iu;

/** A listed word, or a link, holds a review whatever the store's setting. */
export function mustHold(text: ReviewText, blockedWords: readonly string[]): boolean {
  const all = `${text.title}\n${text.body}`;
  if (LINK.test(all)) return true;
  const words = normalise(all);
  return blockedWords.some((word) => {
    const needle = normalise(word.trim());
    return needle !== '' && words.includes(needle);
  });
}

export function statusOf(text: ReviewText, mode: PublishMode, blockedWords: readonly string[]): ReviewStatus {
  return mode === 'auto' && !mustHold(text, blockedWords) ? 'approved' : 'pending';
}

export function cleanWords(words: readonly string[]): readonly string[] {
  const cleaned = [...new Set(words.map((w) => clean(w, false)).filter((w) => w !== ''))];
  if (cleaned.length > WORDS_MAX || cleaned.some((w) => w.length > 60)) throw invalid('reviews.words_invalid');
  return cleaned;
}

/** The signature of an order's review link: the secret of the order over the order and the moment the link ends. */
export function signLink(secret: string, orderId: string, expiresAt: Date): string {
  return createHmac('sha256', secret).update(`${orderId}.${expiresAt.getTime()}`).digest('base64url').slice(0, 32);
}

export function signatureHolds(secret: string, orderId: string, expiresAt: Date, signature: string): boolean {
  const wanted = Buffer.from(signLink(secret, orderId, expiresAt));
  const given = Buffer.from(signature);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
