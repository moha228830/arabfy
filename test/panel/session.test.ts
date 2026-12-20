// The panel shares the page's session and language through the page's own storage keys (spec 8):
// it never signs anyone in, it reads what the page wrote.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LANGUAGE_KEY, SESSION_KEY, applyDocumentLanguage, readLanguage, readToken, writeLanguage } from '../../apps/panel/src/lib/session.ts';

const WEB = fileURLToPath(new URL('../../apps/web/', import.meta.url));

function storage(initial: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> & { readonly data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}

const BROKEN: Pick<Storage, 'getItem' | 'setItem'> = {
  getItem: () => {
    throw new Error('storage refused');
  },
  setItem: () => {
    throw new Error('storage refused');
  },
};

describe('the keys', () => {
  it('are the ones the page reads and writes', async () => {
    expect(await readFile(`${WEB}index.html`, 'utf8')).toContain(`'${SESSION_KEY}'`);
    expect(await readFile(`${WEB}i18n.js`, 'utf8')).toContain(`'${LANGUAGE_KEY}'`);
  });
});

describe('readToken', () => {
  it('reads the token the page stored', () => {
    expect(readToken(storage({ [SESSION_KEY]: 'abc' }))).toBe('abc');
  });
  it('is undefined with no token, an empty one, or a storage the browser refuses', () => {
    expect(readToken(storage())).toBeUndefined();
    expect(readToken(storage({ [SESSION_KEY]: '' }))).toBeUndefined();
    expect(readToken(BROKEN)).toBeUndefined();
  });
});

describe('language', () => {
  it('is Arabic unless the page chose English', () => {
    expect(readLanguage(storage())).toBe('ar');
    expect(readLanguage(storage({ [LANGUAGE_KEY]: 'en' }))).toBe('en');
    expect(readLanguage(storage({ [LANGUAGE_KEY]: 'fr' }))).toBe('ar');
    expect(readLanguage(BROKEN)).toBe('ar');
  });

  it('is written for the page to read', () => {
    const s = storage();
    writeLanguage(s, 'en');
    expect(readLanguage(s)).toBe('en');
    writeLanguage(s, 'ar');
    expect(s.data.get(LANGUAGE_KEY)).toBe('ar');
    expect(() => writeLanguage(BROKEN, 'en')).not.toThrow();
  });

  it('sets the direction of the document: right to left for Arabic, left to right for English', () => {
    const root = { lang: '', dir: '' };
    applyDocumentLanguage({ documentElement: root }, 'ar');
    expect(root).toEqual({ lang: 'ar', dir: 'rtl' });
    applyDocumentLanguage({ documentElement: root }, 'en');
    expect(root).toEqual({ lang: 'en', dir: 'ltr' });
  });
});
