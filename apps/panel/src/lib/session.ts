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
