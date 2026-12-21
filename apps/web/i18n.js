/**
 * The interface in English (#200).
 *
 * Arabic is the source and stays exactly as it is for everyone who has not chosen English: this module then does
 * nothing at all — the catalogue is not even fetched. With English chosen, the catalogue (`i18n-en.js`), keyed by the
 * Arabic text itself (gettext's way), is applied to the page's text and to the attributes a person reads or hears
 * (`placeholder`, `title`, `aria-label`, `alt`), and an observer applies it to whatever the page draws later. So the
 * thousands of places that write Arabic need no key of their own; the guard in `test/ui-english.test.ts` is what keeps
 * a new sentence from shipping without its English.
 *
 * A key with `{0}`, `{1}`… is a template: it matches a text with anything in those places, and each captured piece is
 * itself looked up, so «منذ ٣ د · الخطوة ٢ من ٦» needs one entry, not one per number.
 *
 * Never translated: anything inside `translate="no"` (the standard attribute) — the merchant's project names, their
 * messages and the agent's, file names, code — and what a person is typing (`input`, `textarea` values).
 *
 * The choice is per browser for now (`nobel.uiLanguage`); `<html lang dir>` are set from it before the first paint by
 * the script at the top of index.html, so no frame is drawn in the wrong direction. Changing it reloads the page:
 * every screen is then drawn once, in one language, rather than translated back and forth in place.
 */
export const UI_LANGUAGE_KEY = 'nobel.uiLanguage';

/** The interface's language: English only when chosen, Arabic otherwise (storage refused included). */
export function uiLanguage() {
  try { return localStorage.getItem(UI_LANGUAGE_KEY) === 'en' ? 'en' : 'ar'; } catch { return 'ar'; }
}

/** Remembers the choice and redraws the page in it. */
export function setUiLanguage(language) {
  try {
    if (language === 'en') localStorage.setItem(UI_LANGUAGE_KEY, 'en');
    else localStorage.removeItem(UI_LANGUAGE_KEY);
  } catch { /* storage refused: the page simply stays as it is */ return; }
  location.reload();
}

const ARABIC = /[؀-ۿ]/;
const ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
/** Bidi isolates and marks wrap numbers and amounts; they are not part of what a sentence says. */
const MARKS = /[⁦-⁩‎‏؜]/g;

const norm = (text) => text.replaceAll(MARKS, '').replaceAll(/\s+/g, ' ').trim();
const escape = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The lookup over one catalogue: exact first, then templates, the longest first so the most specific one wins.
 * Exported for the tests; the page uses it through `startI18n`.
 */
export function translator(catalogue) {
  const exact = new Map();
  const templates = [];
  for (const [key, value] of Object.entries(catalogue)) {
    const source = norm(key);
    if (/\{\d\}/.test(source)) {
      const pattern = escape(source).replaceAll(/\\\{(\d)\\\}/g, (_, n) => `(?<p${n}>.+?)`);
      // A template with two Arabic letters of its own or fewer («{0} من {1}», «{0} · {1}») is a joiner, not a sentence.
      const own = source.replaceAll(/\{\d\}/g, '').replaceAll(/[^\u0600-\u06FF]/g, '').length;
      templates.push({ match: new RegExp(`^${pattern}$`, 'u'), value, length: source.length, joiner: own <= 2 });
    } else {
      exact.set(source, value);
    }
  }
  templates.sort((a, b) => b.length - a.length);

  const tr = (text) => {
    const said = norm(text);
    if (!ARABIC.test(said)) return undefined;
    const known = exact.get(said);
    if (known !== undefined) return known;
    for (const template of templates) {
      const found = template.match.exec(said);
      if (found === null) continue;
      // A joiner holds only pieces that are themselves known (or not Arabic at all): otherwise it would match any
      // sentence that merely contains its word, and leave that sentence half translated.
      if (template.joiner && Object.values(found.groups ?? {}).some((piece) => ARABIC.test(piece) && tr(piece) === undefined)) continue;
      return template.value.replaceAll(/\{(\d)\}/g, (_, n) => {
        const piece = found.groups?.[`p${n}`] ?? '';
        return tr(piece) ?? piece;
      });
    }
    return undefined;
  };
  return tr;
}

/** Inside a merchant's own content, or a field being typed in: left exactly as it is. */
function untouched(element) {
  if (element === null) return true;
  const nearest = element.closest('[translate], script, style, textarea, code, pre');
  return nearest !== null && nearest.getAttribute('translate') !== 'yes';
}

/**
 * Starts the English interface when it is the chosen one; does nothing otherwise. Returns the lookup (or undefined),
 * so script that builds a sentence the DOM pass cannot see — a `confirm()`, a canvas — can ask for it.
 */
/** Both catalogues as one: what the page writes, and what the server says; the page's wins where both know a sentence. */
async function catalogues() {
  const [page, server] = await Promise.all([import('./i18n-en.js'), import('./i18n-en-server.js')]);
  return { EN: { ...server.EN_SERVER, ...page.EN } };
}

export async function startI18n(load = catalogues) {
  if (uiLanguage() !== 'en') return undefined;
  let catalogue;
  try {
    ({ EN: catalogue } = await load());
  } catch {
    // Without its catalogue the page stays Arabic and left to right would only be wrong: put the direction back.
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
    return undefined;
  }
  const tr = translator(catalogue);
  // For what the page matches against what it shows, such as the store's search (#253): the same words the reader sees.
  globalThis.nobelTranslate = tr;
  // The browser's own dialogs are not in the DOM, so the observer never sees what they ask: translate on the way in.
  for (const name of ['confirm', 'alert', 'prompt']) {
    const native = globalThis[name];
    if (typeof native !== 'function') continue;
    globalThis[name] = (message, ...rest) => native.call(globalThis, typeof message === 'string' ? (tr(message) ?? message) : message, ...rest);
  }
  /** What was drawn in Arabic and had no English: read by the audits, never shown. */
  const missing = new Set();
  globalThis.__i18nMissing = missing;

  const text = (node) => {
    if (untouched(node.parentElement)) return;
    const value = node.nodeValue ?? '';
    if (!ARABIC.test(value)) return;
    const english = tr(value);
    if (english === undefined) { missing.add(norm(value)); return; }
    const lead = /^\s*/.exec(value)?.[0] ?? '';
    const tail = /\s*$/.exec(value)?.[0] ?? '';
    node.nodeValue = lead + english + tail;
  };
  const attributes = (element) => {
    if (element.closest('[translate="no"], script, style') !== null) return;
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value === null || !ARABIC.test(value)) continue;
      const english = tr(value);
      if (english === undefined) missing.add(norm(value));
      else element.setAttribute(name, english);
    }
  };
  const walk = (root) => {
    if (root.nodeType === Node.TEXT_NODE) { text(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    attributes(root);
    for (const element of root.querySelectorAll(ATTRIBUTES.map((name) => `[${name}]`).join(','))) attributes(element);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) text(node);
  };

  walk(document.documentElement);
  // The policies have an English edition the server draws on `?lang=en` (#253); the links in the page are static.
  for (const link of document.querySelectorAll('a[href="/terms"], a[href="/privacy"], a[href="/refund"]')) link.setAttribute('href', `${link.getAttribute('href')}?lang=en`);
  // The guide is drawn the same way, in the language of the page it is opened from; its parts keep their `#` address.
  for (const link of document.querySelectorAll('a[href^="/guide"]')) {
    const url = new URL(link.getAttribute('href') ?? '/guide', location.origin);
    url.searchParams.set('lang', 'en');
    link.setAttribute('href', `${url.pathname}${url.search}${url.hash}`);
  }
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') text(record.target);
      else if (record.type === 'attributes') attributes(record.target);
      else for (const added of record.addedNodes) walk(added);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  return tr;
}
