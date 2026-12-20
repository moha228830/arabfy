// UI-1 for the panel: every sentence exists in both languages, and neither language carries a word
// of the other. A string with a gap in it is a bug the catalogue refuses to build.
import { describe, expect, it } from 'vitest';
import { isMessageKey, MESSAGES, pick, t } from '../../apps/panel/src/lib/i18n.ts';

const ARABIC_LETTER = /\p{Script=Arabic}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;
/** `{name}` gaps are filled with the caller's words, so they are not part of the sentence. */
const withoutGaps = (text: string): string => text.replaceAll(/\{[a-zA-Z]+\}/gu, '');

const entries = Object.entries(MESSAGES).flatMap(([key, text]) => (isMessageKey(key) ? [[key, text] as const] : []));
const gaps = (text: string): string[] => [...text.matchAll(/\{([a-zA-Z]+)\}/gu)].map((m) => m[1] ?? '').toSorted();

describe('the catalogue', () => {
  it('is not empty', () => {
    expect(entries.length).toBeGreaterThan(150);
  });

  it('has both sentences for every key, and none blank', () => {
    for (const [key, text] of entries) {
      expect(text.ar.trim(), `${key} ar`).not.toBe('');
      expect(text.en.trim(), `${key} en`).not.toBe('');
    }
  });

  it('writes Arabic in Arabic letters and no Latin ones', () => {
    for (const [key, text] of entries) {
      const ar = withoutGaps(text.ar);
      expect(ARABIC_LETTER.test(ar), `${key}: «${text.ar}» has no Arabic`).toBe(true);
      expect(LATIN_LETTER.test(ar), `${key}: «${text.ar}» has a Latin letter`).toBe(false);
    }
  });

  it('writes English without a single Arabic letter', () => {
    for (const [key, text] of entries) expect(ARABIC_LETTER.test(text.en), `${key}: «${text.en}»`).toBe(false);
  });

  it('uses the same gaps in both languages', () => {
    for (const [key, text] of entries) expect(gaps(text.ar), key).toEqual(gaps(text.en));
  });
});

describe('t', () => {
  it('answers in the language asked', () => {
    expect(t('ar', 'nav.products')).toBe(MESSAGES['nav.products'].ar);
    expect(t('en', 'nav.products')).toBe(MESSAGES['nav.products'].en);
  });

  it('fills the gaps', () => {
    const key = entries.find(([, text]) => text.en.includes('{name}'))?.[0];
    expect(key).toBeDefined();
    if (key !== undefined) expect(t('en', key, { name: 'Tee' })).toContain('Tee');
  });
});

describe('pick', () => {
  it('prefers the language of the interface and falls back to the other when it is empty', () => {
    expect(pick('ar', 'تيشيرت', 'Tee')).toBe('تيشيرت');
    expect(pick('en', 'تيشيرت', 'Tee')).toBe('Tee');
    expect(pick('en', 'تيشيرت', '')).toBe('تيشيرت');
    expect(pick('ar', '  ', 'Tee')).toBe('Tee');
    expect(pick('ar', '', '')).toBe('');
  });
});
