// The gift card part of the checkout page (spec 18.14): the code fields, why a code did not apply, and what the cards
// pay. Codes travel only in the posted form; they are never put in an address.
import { MAX_GIFT_CARDS } from '../application/tenders.ts';
import type { PageTotals } from '../application/quote-preview.ts';
import type { CheckoutView } from '../application/sessions.ts';
import { esc, type Say } from './pages-layout.ts';

export const GIFT_FIELDS = ['gift_code_1', 'gift_code_2', 'gift_code_3'] as const;

export const giftCodesOf = (typed: Readonly<Record<string, string>>): readonly string[] => GIFT_FIELDS.map((name) => (typed[name] ?? '').trim()).filter((code) => code !== '');

/** The rows under the total: what the cards pay, and what is left to pay. */
export function giftCardRowsHtml(totals: PageTotals, row: (label: string, minor: string, cls?: string) => string): string {
  if (totals.giftMinor === undefined) return '';
  return `${row('pages.gift_paid', '-' + totals.giftMinor)}\n${row('pages.gift_left', (BigInt(totals.totalMinor) - BigInt(totals.giftMinor)).toString(), 'grand')}`;
}

/** One field more than the codes already typed, up to the most an order takes. */
export function giftCardFieldHtml(view: CheckoutView, say: Say, typed: Readonly<Record<string, string>>): string {
  const codes = giftCodesOf(typed);
  const shown = Math.min(MAX_GIFT_CARDS, codes.length + 1);
  const inputs = Array.from(
    { length: shown },
    (_, i) => `<label for="f-gift-${i + 1}">${esc(say('pages.gift_card'))}${i === 0 ? '' : ` ${i + 1}`}</label>
<input id="f-gift-${i + 1}" name="${GIFT_FIELDS[i] ?? ''}" type="text" dir="ltr" value="${esc(codes[i] ?? '')}" autocomplete="off" spellcheck="false" maxlength="40">`,
  );
  const error = view.giftError === undefined ? '' : `\n<p class="error" role="alert">${esc(say(view.giftError.code))}</p>`;
  const covered = view.paidByGift ? `\n<p class="notice">${esc(say('pages.gift_covers'))}</p>` : '';
  return `${inputs.join('\n')}${error}${covered}\n<button type="submit" name="intent" value="preview" class="secondary" formnovalidate>${esc(say('pages.gift_apply'))}</button>`;
}
