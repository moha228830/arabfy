/**
 * The interface's language (#296), read from the document line the page sets before its first paint, and the locale
 * its numbers and dates are written in. Constants, because changing the language reloads the page. en-GB keeps the
 * day before the month, as the Arabic beside it does.
 */
export const UI_LANGUAGE = globalThis.document?.documentElement?.lang === 'en' ? 'en' : 'ar';
export const UI_LOCALE = UI_LANGUAGE === 'en' ? 'en-GB' : 'ar';

/** A preview address that tells the draft door the interface's language; the door keeps it and takes it out again. */
export function withUiLanguage(address) {
  const url = new URL(address);
  url.searchParams.set('__nobel_ui', UI_LANGUAGE);
  return url.href;
}

// The one way these panels make an element: a tag, a class and text set as text, never as markup.
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * An amount the server sends as `{ amountMinor, currency }`, in words: dollars through the page's own `formatter`, any other
 * currency the browser's way. One helper for the infrastructure centre and the operator's copy of it (#220).
 */
export function money(value, formatter) {
  if (!value) return '—';
  const amount = value.amountMinor / 100;
  if (value.currency === 'USD') return formatter(amount);
  return new Intl.NumberFormat(UI_LOCALE, { style: 'currency', currency: value.currency }).format(amount);
}

/**
 * A link in the agent's text (#122), drawn as a button that opens in a new tab.
 *
 * Only to this site: the text is the model's, and an address of anyone else's is not a thing the page makes clickable. The
 * short link to a running app is ours (`/m/<code>`), and so is every link the agent is told to write. Returns `null` for any
 * other address, and the caller shows it as plain text.
 */
export function ownLink(label, href) {
  let url;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  const node = el('a', 'md-link', label);
  node.href = url.href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}
