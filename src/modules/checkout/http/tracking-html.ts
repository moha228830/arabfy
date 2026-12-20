// The tracking page and the lookup form (spec 10.4): the order's state, its lines and its zone; never the
// address, never the phone. Also the page every refusal of these hosts shows when there is no form to go back to.
import type { Language } from '../../../kernel/http/messages.ts';
import type { TrackedPage } from '../application/tracking.ts';
import { amount, esc, pick, shell, type Say } from './pages-layout.ts';

export function trackingPageHtml(page: TrackedPage, language: Language, say: Say): string {
  const { view } = page;
  const lines = view.lines.map((l) => {
    const variant = pick(language, l.variantTitleAr, l.variantTitleEn);
    return `<li><span>${esc(pick(language, l.titleAr, l.titleEn))}${variant === '' ? '' : ` <span class="muted">${esc(variant)}</span>`} <span class="muted">&times; ${l.quantity}</span></span><span>${esc(amount((BigInt(l.unitPriceMinor) * BigInt(l.quantity)).toString(), view.currency, language))}</span></li>`;
  });
  const zone = page.zone === undefined ? '' : `<p>${esc(say('pages.zone_label'))}: ${esc(pick(language, page.zone.nameAr, page.zone.nameEn))}</p>`;
  const instructions = page.paymentInstructions === undefined ? '' : `<section class="card"><h2>${esc(say('pages.payment_instructions'))}</h2><p class="instructions">${esc(page.paymentInstructions)}</p></section>`;
  const body = `<h1>${esc(say('pages.order_number'))} #${view.number}</h1>
<p>${esc(say('pages.thanks'))} ${esc(say('pages.keep_link'))}</p>
<section class="card">
<p class="status">${esc(say(`pages.status.${view.status}`))}</p>
<p class="muted">${esc(say(`pages.fulfilment.${view.fulfilmentStatus}`))} &middot; ${esc(say(`pages.payment_status.${view.paymentStatus}`))} &middot; ${esc(say(`pages.method.${view.paymentMethod}`))}</p>
</section>
${instructions}
<section class="card">
<h2>${esc(say('pages.items'))}</h2>
<ul class="lines">
${lines.join('\n')}
</ul>
${zone}
<table class="totals"><tr class="grand"><td>${esc(say('pages.total'))}</td><td>${esc(amount(view.totalMinor, view.currency, language))}</td></tr></table>
</section>
<p><a href="/track/${esc(page.subdomain)}">${esc(say('pages.track_link'))}</a></p>`;
  return shell({ language, title: `${say('pages.order_number')} #${view.number}`, shopName: pick(language, page.shop.nameAr, page.shop.nameEn), subdomain: page.subdomain, body });
}

export interface TrackFormInput {
  readonly subdomain: string;
  readonly shopName: string;
  readonly language: Language;
  readonly say: Say;
  readonly typed: Readonly<Record<string, string>>;
  readonly error: string | undefined;
}

export function trackFormHtml(input: TrackFormInput): string {
  const { say, typed } = input;
  const body = `<h1>${esc(say('pages.track_title'))}</h1>
<p class="muted">${esc(say('pages.track_intro'))}</p>
${input.error === undefined ? '' : `<p class="error" role="alert">${esc(input.error)}</p>\n`}<form method="post" action="/track/${esc(input.subdomain)}" class="card" accept-charset="utf-8">
<label for="f-number">${esc(say('pages.order_no_field'))}</label>
<input id="f-number" name="number" type="text" inputmode="numeric" value="${esc(typed['number'] ?? '')}" maxlength="12" required>
<label for="f-phone">${esc(say('pages.phone'))}</label>
<input id="f-phone" name="phone" type="tel" value="${esc(typed['phone'] ?? '')}" autocomplete="tel" maxlength="40" required>
<button type="submit">${esc(say('pages.track_submit'))}</button>
</form>`;
  return shell({ language: input.language, title: say('pages.track_title'), shopName: input.shopName, subdomain: input.subdomain, body });
}

/** A refusal with nowhere to go back to: the session is gone, the address names nothing, something broke. */
export function noticePageHtml(language: Language, title: string, text: string): string {
  return shell({ language, title, shopName: '', body: `<h1>${esc(title)}</h1>\n<p>${esc(text)}</p>` });
}
