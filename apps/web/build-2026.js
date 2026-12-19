/**
 * The 2026-11 «Build» design (#212): what the pages before a project draw that depends on the brand and the language.
 *
 * The brand is the operator's (`NOBEL_BRAND`, written onto `<html data-brand>` by the server). Snoonu's name, logo and
 * mascot are a partner's marks, so they appear only when it is named; otherwise the same design wears Sawiha's.
 *
 * A sentence that holds the brand's name is written here whole, in the page's language, and marked `translate="no"`:
 * the catalogue translates text node by text node, and a sentence split around a name would come out in pieces.
 * Everything here is presentation; no control's behaviour lives in this file except the two the landing owns
 * (its language button and its site/app choice), which only set what the page already reads.
 */
/** Read the way the head script reads it, so Arabic loads nothing more (i18n.js stays unfetched for an Arabic page). */
const LANGUAGE_KEY = 'nobel.uiLanguage';

const root = document.documentElement;
const snoonu = root.dataset.brand === 'snoonu';
const english = root.lang === 'en';

/**
 * The company's name, and the product's: under Snoonu the platform a merchant signs up to is «Snoonu Build» everywhere
 * (owner, 2026-12-04, #253), the company only where a sentence speaks of it. The server names the platform the same way
 * (`PLATFORM_NAME` in src/platform/brand.ts).
 */
const NAME = snoonu ? { ar: 'سنونو', en: 'Snoonu' } : { ar: 'سويها', en: 'Sawiha' };
const PRODUCT = snoonu ? { ar: 'سنونو للبناء', en: 'Snoonu Build' } : NAME;
const SENTENCES = {
  brand: { ar: NAME.ar, en: NAME.en },
  product: { ar: PRODUCT.ar, en: PRODUCT.en },
  powered: { ar: `بقوة ${NAME.ar}.`, en: `Powered by ${NAME.en}.` },
  buildWord: { ar: 'للبناء', en: 'Build' },
};

for (const node of document.querySelectorAll('[data-bt]')) {
  const sentence = SENTENCES[node.dataset.bt];
  if (sentence !== undefined) node.textContent = english ? sentence.en : sentence.ar;
}

/**
 * Snoonu's marks: the product's logo wherever the platform's name is drawn (the landing, the app, the sign-in sheet),
 * its mascot where the design keeps a place for one. The sign-in sheet's name was once two pieces («سو» and «يها»),
 * which no rewrite of words could find, and an investor read the old name there (#253).
 */
if (snoonu) {
  const logo = (file) => Object.assign(document.createElement('img'), { src: `/brand/${file}`, alt: PRODUCT.en, className: 'brand-logo', decoding: 'async' });
  for (const mark of document.querySelectorAll('#landing .ld-brand, #app .brand, #auth .auth-brand')) mark.replaceChildren(logo('snoonu-build.png'));
  for (const spot of document.querySelectorAll('.brand-mascot')) {
    spot.replaceChildren(Object.assign(document.createElement('img'), { src: '/brand/snoonu-mascot.png', alt: '', decoding: 'async' }));
  }
}

/** In-page links scroll; the hash belongs to the router. The «build with AI» ones also put the cursor in the box. */
const STILL = window.matchMedia('(prefers-reduced-motion: reduce)');
const BOX_FOR = { 'ld-ai': 'ld-input', 'home-ai': 'hero-input' };
for (const link of document.querySelectorAll('[data-scroll]')) {
  link.addEventListener('click', (event) => {
    const target = document.querySelector(`#${link.dataset.scroll}`);
    if (target === null) return;
    event.preventDefault();
    // A section with nothing to show is hidden; its link then leads to the full template store instead of doing nothing.
    if (target.classList.contains('hidden') || target.getClientRects().length === 0) {
      if (link.dataset.scroll === 'ld-templates') location.hash = '#/store';
      return;
    }
    target.scrollIntoView({ behavior: STILL.matches ? 'auto' : 'smooth', block: 'start' });
    const box = BOX_FOR[link.dataset.scroll] === undefined ? null : document.querySelector(`#${BOX_FOR[link.dataset.scroll]}`);
    box?.focus({ preventScroll: true });
  });
}

/** The landing's language button: the same choice the app's own buttons make. */
const lang = document.querySelector('#ld-lang');
if (lang !== null) {
  lang.textContent = english ? 'ع' : 'EN';
  lang.title = english ? 'العربية' : 'English';
  lang.setAttribute('aria-label', english ? 'العربية' : 'English');
  lang.addEventListener('click', () => {
    // The same as i18n.js's setUiLanguage: remembered for this browser, then the page is drawn once in the new language.
    try {
      if (english) localStorage.removeItem(LANGUAGE_KEY);
      else localStorage.setItem(LANGUAGE_KEY, 'en');
    } catch { return; }
    location.reload();
  });
}

/** The landing's site/app choice: carried with the idea through sign-in (`saveIntent`). */
const PLACEHOLDER = {
  site: { ar: 'صِف الموقع الذي تريد بناءه…', en: 'Describe the website you want to build…' },
  app: { ar: 'صِف التطبيق الذي تريد بناءه…', en: 'Describe the application you want to build…' },
};
const kinds = [...document.querySelectorAll('[data-ld-what]')];
for (const kind of kinds) {
  kind.addEventListener('click', () => {
    for (const other of kinds) {
      const on = other === kind;
      other.classList.toggle('on', on);
      other.setAttribute('aria-pressed', String(on));
    }
    const input = document.querySelector('#ld-input');
    if (input !== null) input.placeholder = PLACEHOLDER[kind.dataset.ldWhat][english ? 'en' : 'ar'];
  });
}

/**
 * Every other place the interface names the platform follows the brand too (#212): one pass over what the page draws
 * and an observer for what it draws later, rather than a second copy of each sentence. Text and the attributes a person
 * reads are rewritten; what they type, the code they read and anything marked `data-brand-keep` (a name a third party
 * shows, such as the GitHub app's) are not. Arabic is rewritten only on an Arabic page: on an English one the catalogue
 * still has to find the Arabic sentence, and it is the English it writes that is rewritten.
 */
export function brandWords(text, englishPage) {
  const english = text.replaceAll('Sawiha', 'Snoonu Build');
  return englishPage ? english : english.replaceAll(/سويها|سويحا|صويحة/gu, 'سنونو للبناء');
}

if (snoonu) {
  const SKIP = '[data-brand-keep], script, style, textarea, code, pre, [contenteditable="true"]';
  const ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
  const said = (value) => /Sawiha|سويها|سويحا|صويحة/.test(value);
  const text = (node) => {
    if (!said(node.data) || node.parentElement === null || node.parentElement.closest(SKIP) !== null) return;
    const next = brandWords(node.data, english);
    if (next !== node.data) node.data = next;
  };
  const attributes = (element) => {
    // A box's placeholder is read, not typed: only what is kept by name, or code, is passed over.
    if (element.closest('[data-brand-keep], script, style') !== null) return;
    for (const name of ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value !== null && said(value)) {
        const next = brandWords(value, english);
        if (next !== value) element.setAttribute(name, next);
      }
    }
    // A support chat opens with the words it was built with: the brand the merchant sees is the one they ask about.
    if (element instanceof HTMLAnchorElement && element.href.startsWith('https://wa.me/')) {
      const href = element.getAttribute('href');
      const next = href.replaceAll(encodeURIComponent('سويها'), encodeURIComponent('سنونو للبناء'));
      if (next !== href) element.setAttribute('href', next);
    }
  };
  const walk = (start) => {
    if (start.nodeType === Node.TEXT_NODE) { text(start); return; }
    if (start.nodeType !== Node.ELEMENT_NODE) return;
    attributes(start);
    for (const element of start.querySelectorAll('*')) attributes(element);
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) text(node);
  };
  walk(root);
  const description = document.querySelector('meta[name="description"]');
  if (description !== null) description.content = brandWords(description.content, english);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') text(record.target);
      else if (record.type === 'attributes') attributes(record.target);
      else for (const added of record.addedNodes) walk(added);
    }
  }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRIBUTES, 'href'] });
}

/**
 * «عائلة سنونو» stands at the foot of the signed-in home as well as of the landing: one markup, copied, so the two never
 * drift. The copy drops the ids (they are the landing's) and the quote line (the services, with their own quote card,
 * sit directly above it on the home).
 */
export function copyFamilySection(from, to) {
  if (from === null || to === null) return false;
  const copy = from.cloneNode(true);
  copy.removeAttribute('id');
  copy.removeAttribute('aria-labelledby');
  for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');
  copy.querySelector('.ld-price-quote')?.remove();
  to.replaceChildren(copy);
  return true;
}

if (typeof document !== 'undefined') copyFamilySection(document.querySelector('#ld-family'), document.querySelector('#home-family'));
