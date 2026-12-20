import { createContext, useContext } from 'react';
import { STRINGS, type Key } from './strings.ts';

export type Lang = 'ar' | 'en';
export const LANGUAGE_KEY = 'arabfy.adminLanguage';

export function readLanguage(): Lang {
  try {
    return globalThis.localStorage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'ar';
  } catch {
    return 'ar';
  }
}

export function writeLanguage(lang: Lang): void {
  try {
    globalThis.localStorage.setItem(LANGUAGE_KEY, lang);
  } catch {
    // The choice then lasts until the tab closes.
  }
}

export function t(lang: Lang, key: Key, gaps: Readonly<Record<string, string | number>> = {}): string {
  return STRINGS[key][lang].replaceAll(/\{([a-zA-Z]+)\}/gu, (whole, name: string) => String(gaps[name] ?? whole));
}

const isKey = (key: string): key is Key => Object.hasOwn(STRINGS, key);

/** The sentence for a word the server names (a status), or the word itself when the console lacks it. */
export function named(lang: Lang, prefix: string, name: string): string {
  const key = `${prefix}${name}`;
  return isKey(key) ? t(lang, key) : name;
}

export interface Console {
  readonly lang: Lang;
  readonly setLang: (lang: Lang) => void;
  readonly tr: (key: Key, gaps?: Readonly<Record<string, string | number>>) => string;
  readonly notify: (message: string) => void;
}
export const ConsoleContext = createContext<(Console & { readonly http: import('./http.ts').Http }) | undefined>(undefined);

export function useConsole() {
  const value = useContext(ConsoleContext);
  if (value === undefined) throw new Error('useConsole outside the console');
  return value;
}

export function money(microUsd: string): string {
  return `$${(Number(microUsd) / 1_000_000).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}
