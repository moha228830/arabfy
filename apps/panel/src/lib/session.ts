// What the panel shares with the merchant page (spec 8, 13.4): the session token and the interface
// language, both kept by the page in this browser's storage under its own keys. The panel never signs
// anyone in: it reads the token the page stored and sends it in `Authorization`, like the page does.
// A browser that refuses storage is the signed-out, Arabic default.
import type { Lang } from './lang.ts';

export const SESSION_KEY = 'nobel.session';
export const LANGUAGE_KEY = 'nobel.uiLanguage';

type Reader = Pick<Storage, 'getItem'>;
type Writer = Pick<Storage, 'setItem'>;

export function readToken(storage: Reader): string | undefined {
  try {
    const token = storage.getItem(SESSION_KEY);
    return token === null || token === '' ? undefined : token;
  } catch {
    return undefined;
  }
}

export function readLanguage(storage: Reader): Lang {
  try {
    return storage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

export function writeLanguage(storage: Writer, lang: Lang): void {
  try {
    storage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // The choice then lasts until the panel is closed, which is all a refusing browser allows.
  }
}

/** The page's own rule: Arabic reads right to left, English left to right, set on the root element. */
export function applyDocumentLanguage(doc: { readonly documentElement: { lang: string; dir: string } }, lang: Lang): void {
  doc.documentElement.lang = lang;
  doc.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

// The platform team's entry into a store (UI-9): the admin console opens the panel with the entry's
// bearer token in the address fragment (never sent to a server, never logged). The panel keeps it for
// this tab only, takes it before the merchant's own token, and takes it out of the address.
export const ENTRY_KEY = 'arabfy.entry';
const ENTRY_FRAGMENT = /^#imp=(imp_[A-Za-z0-9_-]{20,128})$/u;

export function readEntryToken(storage: Reader): string | undefined {
  try {
    const token = storage.getItem(ENTRY_KEY);
    return token === null || token === '' ? undefined : token;
  } catch {
    return undefined;
  }
}

export function clearEntryToken(storage: Pick<Storage, 'removeItem'>): void {
  try {
    storage.removeItem(ENTRY_KEY);
  } catch {
    // A refusing browser keeps nothing, which is the same.
  }
}

/** Moves a `#imp=` token from the address into this tab's session storage; any other fragment is left alone. */
export function captureEntryFragment(location: Pick<Location, 'hash' | 'pathname' | 'search'>, storage: Writer, history: Pick<History, 'replaceState'>): boolean {
  const found = ENTRY_FRAGMENT.exec(location.hash);
  if (found === null) return false;
  try {
    storage.setItem(ENTRY_KEY, found[1] ?? '');
  } catch {
    return false;
  }
  history.replaceState(null, '', `${location.pathname}${location.search}#/`);
  return true;
}
