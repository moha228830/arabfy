/**
 * Prices in the visitor's currency, and the public «الباقات والأسعار» section (#253).
 *
 * The server (`GET /api/pricing`) says which currency this visitor reads — it places their address, and nothing here
 * guesses a country — and what the platform costs. A visitor may pick another in the top bar (`[data-currency-pick]`),
 * kept in this browser. A visitor in another currency reads prices in it alone, with no dollar figure beside them (the
 * owner's decision, #253): whole numbers, and two decimals in a dinar or an Omani rial; a dollar visitor reads dollars. This file only writes; it holds no price of its own.
 *
 * The page hooks in at two points: `balanceText` appends `window.localPrice(units, dollars)` to a balance or an example's
 * price, and `#ld-pricing` is filled once the answer arrives (then `pricing-ready` is fired so figures drawn before it
 * are drawn again).
 */
const ISOLATE_START = '\u2066';
const ISOLATE_END = '\u2069';

/**
 * `units` (thousandths of a dollar) in the visitor's currency, as «309 ر.ق»: a whole number, rounded to the nearest. Only an
 * amount under half a unit that is not zero keeps the currency's own decimals, so a small balance does not read as nothing.
 * A currency whose one unit is worth more than two dollars (the Kuwaiti and Bahraini dinar, the Omani rial) is written with
 * two decimals (the owner's decision, #253): as a whole number a $2 top-up read «1 د.ك» for 0.61, and $5.99 read «2».
 * Empty for a dollar visitor and before the server has answered: the caller then writes dollars.
 */
export function localText(units, currency, language) {
  if (currency === undefined || currency.code === 'USD' || !Number.isFinite(units)) return '';
  const amount = (Math.abs(units) / 1000) * currency.perUsd;
  const whole = Math.round(amount);
  const digits = currency.perUsd < 0.5 ? (amount === 0 ? 0 : amount < 0.005 ? currency.fractionDigits : 2) : whole === 0 && amount > 0 ? currency.fractionDigits : 0;
  const figure = (digits === 0 ? whole : amount).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = units < 0 && (whole !== 0 || amount > 0) ? '-' : '';
  const body = language === 'en' ? `${sign}${currency.symbol.en} ${figure}` : `${sign}${figure} ${currency.symbol.ar}`;
  return `${ISOLATE_START}${body}${ISOLATE_END}`;
}

/** A figure in the visitor's currency in place of the dollars; the dollars when the visitor reads dollars. */
export function withLocal(units, dollars, currency, language) {
  const local = localText(units, currency, language);
  return local === '' ? dollars : local;
}

const dollarsText = (amount) => `${ISOLATE_START}$${amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}${ISOLATE_END}`;

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A price in the visitor's currency, or in dollars for a dollar visitor. */
function priceNode(dollars, currency, language) {
  const box = element('span', 'ld-price-amount');
  const local = localText(dollars * 1000, currency, language);
  box.append(element('b', undefined, local === '' ? dollarsText(dollars) : local));
  return box;
}

function gridOf(cards) {
  const grid = element('div', 'ld-price-grid');
  grid.append(...cards);
  return grid;
}

function card(title, ...children) {
  const node = element('article', 'ld-price-card');
  node.append(element('h4', undefined, title), ...children);
  return node;
}

/** Draws the section from the server's answer. Pure of storage and of the network: the tests call it with a fixture. */
export function renderPricing(mount, data, language) {
  const { currency } = data;
  const groups = [];
  if (data.themeTiers.length > 0) {
    groups.push(['قوالب جاهزة', data.themeTiers.map((row) => {
      const free = row.fromUnits === 0;
      return card(row.label[language === 'en' ? 'en' : 'ar'], ...(free
        // The free tier is named «مجاني» already; under the name goes what that means, not the same word again (#253).
        ? [element('span', 'ld-price-from', 'بلا مقابل، للأبد')]
        : [element('span', 'ld-price-from', 'ابتداءً من'), priceNode(row.fromUnits / 1000, currency, language)]));
    })]);
  }
  if (data.hosting.length > 0) {
    groups.push(['الاستضافة', data.hosting.map((plan) => {
      const lines = element('ul', 'ld-price-list');
      lines.append(element('li', undefined, plan.alwaysOn ? 'يعمل دائمًا، بلا انتظار' : 'ينام عند الخمول'));
      if (plan.customDomain) lines.append(element('li', undefined, 'ربط نطاق تملكه'));
      if (plan.priceMonthUsd === 0) return card(plan.label, element('span', 'ld-price-amount', 'مجاني'), lines);
      const month = priceNode(plan.priceMonthUsd, currency, language);
      month.append(element('em', undefined, 'شهريًّا'));
      const year = priceNode(plan.priceYearUsd, currency, language);
      year.append(element('em', undefined, 'سنويًّا'));
      return card(plan.label, month, year, lines);
    })]);
  }
  if (data.topUps.length > 0) {
    groups.push(['شحن الرصيد', data.topUps.map((pack) => {
      const parts = [priceNode(pack.priceUsd, currency, language)];
      if (pack.creditUsd !== undefined) parts.push(element('span', 'ld-price-from', 'يضاف إلى رصيدك'), priceNode(pack.creditUsd, currency, language));
      return card('تدفع', ...parts);
    })]);
  }
  const quote = element('div', 'ld-price-quote');
  const ask = element('a', 'sb-link', 'اطلب عرض سعر');
  ask.href = '#/store/quote';
  quote.append(element('span', undefined, 'لمشروعٍ بمتطلبات خاصّة؟'), ask);
  mount.replaceChildren(
    ...groups.flatMap(([title, cards]) => [element('h3', 'ld-price-group', title), gridOf(cards)]),
    quote,
  );
  return groups.length > 0;
}

/** A currency's one name in the top-bar picker: «د.ك» on the Arabic page, «KWD» on the English one, «$» for dollars in Arabic. */
export function currencyLabel(currency, language) {
  return language === 'en' ? currency.code : currency.symbol.ar;
}

/** The currency to write: the one the visitor picked in the top bar when the server still offers it, else their country's. */
export function chosenCurrency(data, saved) {
  return (data.currencies ?? []).find((row) => row.code === saved) ?? data.currency;
}

const SAVED = 'nobel.currency';
const savedCode = () => { try { return localStorage.getItem(SAVED); } catch { return null; } };

async function boot() {
  const language = document.documentElement.lang === 'en' ? 'en' : 'ar';
  let currency;
  window.localPrice = (units, dollars) => withLocal(units, dollars, currency, language);
  try {
    const response = await fetch('/api/pricing', { credentials: 'same-origin' });
    if (!response.ok) return;
    const data = await response.json();
    const draw = () => {
      currency = chosenCurrency(data, savedCode());
      const section = document.querySelector('#ld-pricing');
      if (section !== null) section.classList.toggle('hidden', !renderPricing(document.querySelector('#ld-pricing-mount'), { ...data, currency }, language));
      for (const pick of document.querySelectorAll('[data-currency-pick]')) pick.value = currency.code;
      // Figures the page drew in dollars before the answer, or before another currency was picked: `data-usd` holds the dollars.
      for (const node of document.querySelectorAll('[data-usd]')) {
        node.dataset.usdText ??= node.textContent;
        node.textContent = withLocal(Number(node.dataset.usd) * 1000, node.dataset.usdText, currency, language);
      }
      window.dispatchEvent(new Event('pricing-ready'));
    };
    // The top-bar pickers: every currency the server offers; the choice is kept in this browser and only changes what is written.
    for (const pick of document.querySelectorAll('[data-currency-pick]')) {
      // One name per currency (#253): its symbol on the Arabic page, its code on the English one — «KWD د.ك» read as the currency twice.
      pick.replaceChildren(...(data.currencies ?? [data.currency]).map((row) => Object.assign(element('option', undefined, currencyLabel(row, language)), { value: row.code })));
      pick.hidden = false;
      pick.addEventListener('change', () => {
        try { localStorage.setItem(SAVED, pick.value); } catch { /* this visit only */ }
        draw();
      });
    }
    draw();
  } catch { /* no answer: dollars, and no section */ }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') await boot();
