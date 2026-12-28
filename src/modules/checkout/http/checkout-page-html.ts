// The checkout page (spec 10.2): the cart's lines and the server's totals, and the form. A form of plain fields,
// no script: the idempotency key is a hidden field the server wrote when it made the session (it stays the same on
// every reload, so a second click or a second tab asks for the same order, never another one).
import type { Language } from '../../../kernel/http/messages.ts';
import type { CheckoutView } from '../application/sessions.ts';
import { giftCardFieldHtml, giftCardRowsHtml } from './gift-card-field.ts';
import { lineExtrasHtml } from './line-extras-html.ts';
import { amount, esc, pick, shell, type Say } from './pages-layout.ts';

/** What the shopper typed, to put back in the form after a refusal. */
export type Typed = Readonly<Record<string, string>>;

export interface CheckoutPageInput {
  readonly view: CheckoutView;
  readonly language: Language;
  readonly say: Say;
  readonly token: string;
  readonly typed: Typed;
  /** A sentence to show above the form: the reason the last submit was refused. */
  readonly error: string | undefined;
  /** Why the typed coupon does not apply, worded; shown next to the coupon field. */
  readonly couponNotice?: string | undefined;
  /** Set when the refusal is the hourly cap (ORD-16): how long to wait, and the page then offers the merchant's WhatsApp. */
  readonly waitMinutes?: number | undefined;
  /** Where the shopper goes back to; the store host's cart. */
  readonly storeUrl: string;
}

function field(say: Say, typed: Typed, name: string, label: string, kind: 'text' | 'tel' | 'email', autocomplete: string, required: boolean): string {
  return `<label for="f-${name}">${esc(say(label))}</label>
<input id="f-${name}" name="${name}" type="${kind}" value="${esc(typed[name] ?? '')}" autocomplete="${autocomplete}" maxlength="300"${required ? ' required' : ''}>`;
}

function linesHtml(input: CheckoutPageInput): string {
  const { view, language, say } = input;
  const items = view.lines.map((line) => {
    const title = pick(language, line.titleAr, line.titleEn);
    const variant = pick(language, line.variantTitleAr, line.variantTitleEn);
    return `<li><span>${esc(title)}${variant === '' ? '' : ` <span class="muted">${esc(variant)}</span>`} <span class="muted">&times; ${line.quantity}${line.unitAr === '' && line.unitEn === '' ? '' : ` ${esc(pick(language, line.unitAr, line.unitEn))}`}</span>${lineExtrasHtml(language, line.addons, line.note)}</span><span>${esc(amount(line.lineTotalMinor, view.currency, language))}</span></li>`;
  });
  const notices = view.notices.map((n) => `<p class="notice">${esc(say(n.code))}: ${esc(pick(language, n.titleAr, n.titleEn))}</p>`);
  return `${notices.join('\n')}<ul class="lines">\n${items.join('\n')}\n</ul>`;
}

function totalsHtml(input: CheckoutPageInput): string {
  const { view, say, language } = input;
  const t = view.totals;
  if (t === undefined) return '';
  const row = (label: string, minor: string, cls = '', suffix = ''): string => `<tr${cls === '' ? '' : ` class="${cls}"`}><td>${esc(say(label))}${suffix === '' ? '' : ` ${esc(suffix)}`}</td><td>${esc(minor.startsWith('-') ? '-' + amount(minor.slice(1), view.currency, language) : amount(minor, view.currency, language))}</td></tr>`;
  return `<table class="totals">
${row('pages.subtotal', t.subtotalMinor)}
${t.discountMinor === '0' ? '' : row('pages.discount', '-' + t.discountMinor)}
${row('pages.delivery', t.deliveryMinor)}
${t.codFeeMinor === '0' ? '' : row('pages.cod_fee', t.codFeeMinor)}
${t.tax === undefined ? '' : row(t.tax.inclusive ? 'pages.tax_included' : 'pages.tax_added', t.tax.taxMinor, 'tax', `${t.tax.rate}%`)}
${row('pages.total', t.totalMinor, 'grand')}
${giftCardRowsHtml(t, row)}
</table>
<p class="muted">${esc(say('pages.totals_note'))}</p>`;
}

/**
 * The page has no script, so a choice that moves the total (the delivery zone, the payment method) is a SUBMIT BUTTON of the order
 * form itself: pressing it posts what the shopper has typed so far together with the choice, the server quotes the new total, and
 * the page comes back with that choice marked, its total, and every typed value still in its field. Nothing is stored on the way
 * (the typed values travel in the request and the answer only). What the shopper sees chosen is what the form carries, together
 * with the total it was quoted for, so the first press of "place order" is accepted (spec 10.2).
 */
const item = (label: string, press: { readonly name: string; readonly value: string } | undefined): string =>
  `<li>${press === undefined ? `<strong aria-current="true">${label}</strong>` : `<button type="submit" name="${press.name}" value="${esc(press.value)}" class="choice-button" formnovalidate>${label}</button>`}</li>`;

const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${esc(value)}">`;

const choices = (items: readonly string[]): string => `<ul class="choices" role="list">\n${items.join('\n')}\n</ul>`;

/** The ways to get the goods: the zone and its methods with their fees, or a pickup location; then the windows of what is chosen. */
function deliveryHtml(input: CheckoutPageInput): string {
  const { view, say, language } = input;
  const d = view.delivery;
  const money = (minor: string): string => esc(amount(minor, view.currency, language));
  const zones = view.zones.map((z) => item(`${esc(pick(language, z.nameAr, z.nameEn))} - ${money(z.feeMinor)}`, d.mode === 'delivery' && z.id === view.zoneId ? undefined : { name: 'pick_zone', value: z.id }));
  const methods = d.mode === 'delivery' && d.methods.length > 1 ? d.methods.map((m) => item(`${esc(pick(language, m.nameAr, m.nameEn))} - ${money(m.feeMinor)}`, m.id === d.methodId ? undefined : { name: 'pick_delivery_method', value: m.id === '' ? 'default' : m.id })) : [];
  const pickups = d.pickups.map((p) => item(`${esc(pick(language, p.nameAr, p.nameEn))}${p.address === '' ? '' : ` <span class="muted">${esc(p.address)}</span>`}`, p.id === d.pickupId ? undefined : { name: 'pick_pickup', value: p.id }));
  const slots = d.slots.map((x) => item(`${esc(x.date)} ${esc(x.starts)}-${esc(x.ends)}`, x.id === d.slotId ? undefined : { name: 'pick_slot', value: x.id }));
  return `${view.zones.length === 0 ? '' : `<h2>${esc(say('pages.zone'))}</h2>\n${choices(zones)}\n`}${methods.length === 0 ? '' : `<h2>${esc(say('pages.delivery_method'))}</h2>\n${choices(methods)}\n`}${pickups.length === 0 ? '' : `<h2>${esc(say('pages.pickup'))}</h2>\n${choices(pickups)}\n`}${slots.length === 0 ? '' : `<h2>${esc(say(d.mode === 'pickup' ? 'pages.pickup_window' : 'pages.delivery_window'))}</h2>\n${choices(slots)}\n`}`;
}

function pickHtml(input: CheckoutPageInput): string {
  const { view, say } = input;
  const methods = view.methods.map((m) => item(esc(say(`pages.pay_${m}`)), m === view.method ? undefined : { name: 'pick_method', value: m }));
  return `<div class="picks">
${deliveryHtml(input)}${view.methods.length > 1 && !view.paidByGift ? `<h2>${esc(say('pages.payment'))}</h2>\n${choices(methods)}\n` : ''}</div>`;
}

function formHtml(input: CheckoutPageInput): string {
  const { view, say, typed, language } = input;
  return `<form method="post" action="/c/${esc(input.token)}?lang=${language}" class="card" accept-charset="utf-8">
<button type="submit" name="intent" value="update" class="default-action" tabindex="-1" aria-hidden="true" formnovalidate></button>
<input type="hidden" name="idempotency_key" value="${esc(view.formKey)}">
${view.totals === undefined ? '' : hidden('seen_total', view.totals.totalMinor)}
${hidden('zone_id', view.zoneId ?? '')}
${hidden('method_id', view.delivery.methodId)}
${hidden('pickup_id', view.delivery.pickupId)}
${hidden('slot_id', view.delivery.slotId)}
${hidden('payment_method', view.method)}
${pickHtml(input)}
<h2>${esc(say('pages.your_details'))}</h2>
${field(say, typed, 'name', 'pages.name', 'text', 'name', true)}
${field(say, typed, 'phone', 'pages.phone', 'tel', 'tel', true)}
${field(say, typed, 'email', 'pages.email', 'email', 'email', false)}
${field(say, typed, 'city', 'pages.city', 'text', 'address-level2', true)}
${field(say, typed, 'line1', 'pages.address', 'text', 'address-line1', true)}
${field(say, typed, 'line2', 'pages.address2', 'text', 'address-line2', false)}
${field(say, typed, 'coupon', 'pages.coupon', 'text', 'off', false)}
${input.couponNotice === undefined ? '' : `<p class="error" role="alert">${esc(input.couponNotice)}</p>`}
${giftCardFieldHtml(view, say, typed)}
<button type="submit" name="intent" value="preview" class="secondary" formnovalidate>${esc(say('pages.preview'))}</button>
<label for="f-notes">${esc(say('pages.notes'))}</label>
<textarea id="f-notes" name="notes" maxlength="1000">${esc(typed['notes'] ?? '')}</textarea>
<label class="choice"><input type="checkbox" name="marketing_consent" value="yes"${typed['marketing_consent'] === 'yes' ? ' checked' : ''}> ${esc(say('pages.marketing_consent'))}</label>
<button type="submit" name="intent" value="place">${esc(say('pages.place_order'))}</button>
</form>`;
}

function waitText(input: CheckoutPageInput): string {
  return input.waitMinutes === undefined ? '' : ` ${esc(input.say('pages.rate_wait').replace('{minutes}', String(input.waitMinutes)))}`;
}

/** A link to the merchant's WhatsApp, for a refusal typing again cannot fix (the same plain wa.me link the themes use). */
function whatsappButton(input: CheckoutPageInput): string {
  const digits = input.view.whatsapp.replaceAll(/\D/gu, '');
  return input.waitMinutes === undefined || digits === '' ? '' : `<p><a class="button" href="https://wa.me/${digits}" rel="noopener">${esc(input.say('pages.rate_whatsapp'))}</a></p>\n`;
}

export function checkoutPageHtml(input: CheckoutPageInput): string {
  const { view, language, say } = input;
  const closed = (view.zones.length === 0 && view.delivery.pickups.length === 0) || view.lines.length === 0;
  const error = input.error === undefined ? '' : `<p class="error" role="alert">${esc(input.error)}${waitText(input)}</p>\n${whatsappButton(input)}`;
  const warning = view.zones.length === 0 ? `<p class="notice">${esc(say('pages.no_zones_notice'))}</p>\n` : view.lines.length === 0 ? `<p class="notice">${esc(say('pages.empty_notice'))}</p>\n` : '';
  const body = `<h1>${esc(say('pages.checkout_title'))}</h1>
${error}${warning}<section class="card" aria-label="${esc(say('pages.order_summary'))}">
<h2>${esc(say('pages.order_summary'))}</h2>
${linesHtml(input)}
${totalsHtml(input)}
</section>
${closed ? '' : formHtml(input)}
<p><a href="${esc(input.storeUrl)}">${esc(say('pages.back_to_cart'))}</a></p>`;
  return shell({ language, title: say('pages.checkout_title'), shopName: pick(language, view.shop.nameAr, view.shop.nameEn), subdomain: view.subdomain, body });
}
