// What the page of an order shows about gift cards (spec 18.14): the codes the order bought, to whoever holds its link,
// and what cards paid of it.
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import type { GiftCardService } from '../application/service.ts';

const escapeHtml = (text: string): string => text.replaceAll(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

const WORDS = {
  ar: { cards: 'بطاقات الهدايا التي اشتريتها', keep: 'من يملك الرمز يستطيع استعماله، فاحفظه.', paid: 'دُفع ببطاقة هدية' },
  en: { cards: 'Your gift cards', keep: 'Anyone who has a code can use it, so keep it safe.', paid: 'Paid by gift card' },
} as const;

const amount = (minor: string, currency: string): string => (isCurrencyCode(currency) ? `${formatMoney(money(BigInt(minor), currency))} ${currency}` : minor);

export function giftCardOrderExtras(cards: Pick<GiftCardService, 'shopperView'>) {
  return async (input: { readonly subdomain: string; readonly token: string; readonly currency: string; readonly language: 'ar' | 'en' }): Promise<string> => {
    const view = await cards.shopperView(input.subdomain, input.token);
    const words = WORDS[input.language];
    const paid = view.paidMinor === '0' ? '' : `<p class="notice">${words.paid}: ${escapeHtml(amount(view.paidMinor, input.currency))}</p>\n`;
    if (view.cards.length === 0) return paid;
    const items = view.cards.map((c) => `<li><span dir="ltr"><strong>${escapeHtml(c.code)}</strong></span><span>${escapeHtml(amount(c.valueMinor, c.currency))}</span></li>`);
    return `${paid}<section class="card">\n<h2>${words.cards}</h2>\n<p class="muted">${words.keep}</p>\n<ul class="lines">\n${items.join('\n')}\n</ul>\n</section>\n`;
  };
}
