// The tracking page and the lookup form (spec 10.4): the order's state, its lines and its zone; never the
// address, never the phone. Also the page every refusal of these hosts shows when there is no form to go back to.
import type { Language } from '../../../kernel/http/messages.ts';
import { textIn } from '../../../kernel/localized-text.ts';
import { shopperLead, shopperStage } from '../../orders/index.ts';
import type { TrackedPage } from '../application/tracking.ts';
import { lineExtrasHtml } from './line-extras-html.ts';
import { amount, esc, pick, shell, type Say } from './pages-layout.ts';

/** The sentence under the order number: what the order is now (a state the shopper reads, not the greeting of the moment it was placed). */
export function leadCodeOf(view: Pick<TrackedPage['view'], 'status' | 'fulfilmentStatus'>): string {
  const lead = shopperLead(view.status, view.fulfilmentStatus);
  return lead === undefined ? 'pages.thanks' : `pages.lead.${lead}`;
}

/** The title of the card: what the order is now. A confirmed order is only «confirmed» until the store moves it on; then the title is where its delivery stands. */
export function cardCodeOf(view: Pick<TrackedPage['view'], 'status' | 'fulfilmentStatus'>): string {
  return `pages.status.${shopperStage(view.status, view.fulfilmentStatus)}`;
}

/** How the order reaches the shopper: the method, or the place to collect it from, and the window when one was booked. */
function deliveryHtml(view: TrackedPage['view'], language: Language, say: Say): string {
  const d = view.delivery;
  const where = d.mode === 'pickup' && d.pickup !== null ? `${say('pages.pickup_at')}: ${pick(language, d.pickup.name.ar, d.pickup.name.en)}${d.pickup.address === '' ? '' : ` (${d.pickup.address})`}` : d.method.ar === '' && d.method.en === '' ? '' : `${say('pages.delivery_via')}: ${pick(language, d.method.ar, d.method.en)}`;
  const when = d.slot === null ? '' : `${say('pages.window')}: ${d.slot.date} ${d.slot.starts}-${d.slot.ends}`;
  return [where, when].filter((p) => p !== '').map((p) => `<p class="delivery">${esc(p)}</p>`).join('\n');
}

/** Each parcel of an order that went in more than one: where it stands, who carries it, what is in it. */
function parcelsHtml(view: TrackedPage['view'], language: Language, say: Say): string {
  if (view.shipments.length < 2) return '';
  const items = view.shipments.map((p) => {
    const carrier = [p.courierName === '' ? '' : `${say('pages.courier')}: ${p.courierName}`, p.trackingNumber === '' ? '' : `${say('pages.shipment_number')}: ${p.trackingNumber}`].filter((x) => x !== '');
    const things = p.lines.map((l) => {
      const variant = pick(language, l.variantTitleAr, l.variantTitleEn);
      return `<li>${esc(pick(language, l.titleAr, l.titleEn))}${variant === '' ? '' : ` <span class="muted">${esc(variant)}</span>`} <span class="muted">&times; ${l.quantity}</span></li>`;
    });
    return `<li class="parcel"><strong>${esc(say('pages.parcel'))} ${p.number}</strong> &middot; <span class="parcel-status">${esc(say(`pages.fulfilment.${p.status}`))}</span>${carrier.length === 0 ? '' : `<br><span class="muted">${carrier.map(esc).join(' &middot; ')}</span>`}<ul class="lines">${things.join('')}</ul></li>`;
  });
  return `<section class="card" aria-label="${esc(say('pages.parcels'))}">\n<h2>${esc(say('pages.parcels'))}</h2>\n<ul class="parcels">\n${items.join('\n')}\n</ul>\n</section>\n`;
}

/** `extra` is what other modules put on the order's page (m27 B: the review link and the offer), already escaped. */
export function trackingPageHtml(page: TrackedPage, language: Language, say: Say, extra = ''): string {
  const { view } = page;
  const lines = view.lines.map((l) => {
    const variant = pick(language, l.variantTitleAr, l.variantTitleEn);
    return `<li><span>${esc(pick(language, l.titleAr, l.titleEn))}${variant === '' ? '' : ` <span class="muted">${esc(variant)}</span>`} <span class="muted">&times; ${l.quantity}</span>${lineExtrasHtml(language, l.addons, l.note)}</span><span>${esc(amount((BigInt(l.unitPriceMinor) * BigInt(l.quantity)).toString(), view.currency, language))}</span></li>`;
  });
  const zone = page.zone === undefined ? '' : `<p>${esc(say('pages.zone_label'))}: ${esc(pick(language, page.zone.nameAr, page.zone.nameEn))}</p>`;
  const parts = [view.courierName === '' ? '' : `${say('pages.courier')}: ${view.courierName}`, view.trackingNumber === '' ? '' : `${say('pages.shipment_number')}: ${view.trackingNumber}`].filter((p) => p !== '');
  const courier = parts.length === 0 ? '' : `<p class="courier">${parts.map(esc).join(' &middot; ')}</p>\n`;
  const instructions = page.paymentInstructions === undefined ? '' : `<section class="card"><h2>${esc(say('pages.payment_instructions'))}</h2><p class="instructions">${esc(textIn(language, page.paymentInstructions.ar, page.paymentInstructions.en))}</p></section>`;
  const body = `<h1>${esc(say('pages.order_number'))} #${view.number}</h1>
<p class="lead">${esc(say(leadCodeOf(view)))} ${esc(say('pages.keep_link'))}</p>
<section class="card">
<p class="status">${esc(say(cardCodeOf(view)))}</p>
<p class="muted">${esc(say(`pages.fulfilment.${view.fulfilmentStatus}`))} &middot; ${esc(say(`pages.payment_status.${view.paymentStatus}`))} &middot; ${esc(say(`pages.method.${view.paymentMethod}`))}</p>
${courier}</section>
${instructions}
${parcelsHtml(view, language, say)}<section class="card">
<h2>${esc(say('pages.items'))}</h2>
<ul class="lines">
${lines.join('\n')}
</ul>
${zone}
${deliveryHtml(view, language, say)}
<table class="totals">${view.tax === undefined ? '' : `<tr class="tax"><td>${esc(say(view.tax.inclusive ? 'pages.tax_included' : 'pages.tax_added'))} ${esc(view.tax.rate)}%</td><td>${esc(amount(view.tax.taxMinor, view.currency, language))}</td></tr>`}<tr class="grand"><td>${esc(say('pages.total'))}</td><td>${esc(amount(view.totalMinor, view.currency, language))}</td></tr></table>
</section>
${extra}<p><a href="/track/${esc(page.subdomain)}?lang=${language}">${esc(say('pages.track_link'))}</a></p>`;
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
${input.error === undefined ? '' : `<p class="error" role="alert">${esc(input.error)}</p>\n`}<form method="post" action="/track/${esc(input.subdomain)}?lang=${input.language}" class="card" accept-charset="utf-8">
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
