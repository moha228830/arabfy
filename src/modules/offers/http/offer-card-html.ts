// The offer on the shopper's own order page (spec 18.15): one card with one button. No script: a form posts to the same page.
import type { OfferCard } from '../application/shopper.ts';

const WORDS = {
  ar: { heading: 'عرض لك', add: 'أضف إلى طلبي', pay: 'اشترِ الآن وادفع بالبطاقة', addNote: 'يُضاف إلى هذا الطلب ويُدفع معه عند الاستلام.', payNote: 'طلب جديد برسم توصيله، ولا يُخصم شيء قبل صفحة الدفع.', was: 'بدلًا من', added: 'أُضيف العرض إلى طلبك.' },
  en: { heading: 'An offer for you', add: 'Add to my order', pay: 'Buy now and pay by card', addNote: 'It joins this order and is paid with it on delivery.', payNote: 'A new order with its own delivery fee. Nothing is charged before the payment page.', was: 'instead of', added: 'The offer was added to your order.' },
} as const;

/** How the checkout host writes text and money; the composition root supplies the host's own. */
export interface CardFormat {
  readonly esc: (text: string) => string;
  readonly amount: (minor: string, currency: string, language: 'ar' | 'en') => string;
}

export function offerCardHtml(card: OfferCard, language: 'ar' | 'en', action: string, format: CardFormat): string {
  const { amount, esc } = format;
  const words = WORDS[language];
  const pick = (text: { readonly ar: string; readonly en: string }): string => (language === 'ar' ? text.ar || text.en : text.en || text.ar);
  const headline = pick(card.headline);
  return `<section class="card offer" aria-labelledby="offer-heading">
<h2 id="offer-heading">${esc(words.heading)}</h2>
${headline === '' ? '' : `<p class="lead">${esc(headline)}</p>\n`}<p><strong>${esc(pick(card.title))}</strong></p>
<p class="offer__price"><strong>${esc(amount(card.priceMinor.toString(), card.currency, language))}</strong> <span class="muted">${esc(words.was)} <s>${esc(amount(card.fullMinor.toString(), card.currency, language))}</s></span></p>
<p class="muted">${esc(card.linked ? words.payNote : words.addNote)}</p>
<form method="post" action="${esc(action)}" accept-charset="utf-8"><button type="submit">${esc(card.linked ? words.pay : words.add)}</button></form>
</section>
`;
}
