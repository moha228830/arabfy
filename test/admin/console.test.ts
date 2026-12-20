// The console's words and the one hand-off to the panel. UI-1: every sentence in both languages, Arabic in
// Arabic letters. And the entry fragment (UI-9): the token moves from the address into this tab's storage.
import { describe, expect, it } from 'vitest';
import { t } from '../../apps/admin/src/i18n.ts';
import { STRINGS } from '../../apps/admin/src/strings.ts';
import { ENTRY_KEY, captureEntryFragment, clearEntryToken, readEntryToken } from '../../apps/panel/src/lib/session.ts';
import { ENTRY } from '../../apps/panel/src/strings/entry.ts';

const ARABIC = /\p{Script=Arabic}/u;
const LATIN = /\p{Script=Latin}/u;
const gaps = (text: string): string[] => [...text.matchAll(/\{([a-zA-Z]+)\}/gu)].map((m) => m[1] ?? '').toSorted();
const bare = (text: string): string => text.replaceAll(/\{[a-zA-Z]+\}/gu, '');

describe.each([
  ['the console', Object.entries(STRINGS)],
  ['the entry banner', Object.entries(ENTRY)],
])('%s catalogue', (_name, entries) => {
  it('has both sentences, Arabic in Arabic letters and English without any', () => {
    expect(entries.length).toBeGreaterThan(3);
    for (const [key, text] of entries) {
      expect(ARABIC.test(bare(text.ar)), `${key} ar`).toBe(true);
      expect(LATIN.test(bare(text.ar)), `${key}: «${text.ar}»`).toBe(false);
      expect(text.en.trim(), `${key} en`).not.toBe('');
      expect(ARABIC.test(text.en), `${key} en`).toBe(false);
      expect(gaps(text.ar), key).toEqual(gaps(text.en));
    }
  });
});

describe('t', () => {
  it('fills the gaps', () => {
    expect(t('en', 'page.of', { from: 1, to: 25, total: 90 })).toBe('1–25 of 90');
    expect(t('ar', 'brand')).toContain('أرابفاي');
  });
});

function fakeStorage() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}
const TOKEN = `imp_${'A1b2'.repeat(10)}`;

describe('the entry fragment', () => {
  it('moves the token into session storage, takes it out of the address, and leaves the path and query alone', () => {
    const storage = fakeStorage();
    const replaced: string[] = [];
    const taken = captureEntryFragment({ hash: `#imp=${TOKEN}`, pathname: '/panel/', search: '?a=1' }, storage, { replaceState: (_s, _t, url) => void replaced.push(String(url)) });
    expect(taken).toBe(true);
    expect(readEntryToken(storage)).toBe(TOKEN);
    expect(replaced).toEqual(['/panel/?a=1#/']);
    clearEntryToken(storage);
    expect(readEntryToken(storage)).toBeUndefined();
  });

  it('takes nothing else: no other fragment, no token without the prefix, nothing too short or with stray characters', () => {
    for (const hash of ['', '#/stores', '#imp=', '#imp=abc', `#imp=${'A'.repeat(40)}`, `#imp=${TOKEN}&x=1`, `#x=1#imp=${TOKEN}`, `#imp=${TOKEN}<script>`]) {
      const storage = fakeStorage();
      expect(captureEntryFragment({ hash, pathname: '/panel/', search: '' }, storage, { replaceState: () => undefined }), hash).toBe(false);
      expect(storage.data.has(ENTRY_KEY), hash).toBe(false);
    }
  });

  it('survives a browser that refuses storage', () => {
    const refusing = { setItem: () => { throw new Error('no'); }, getItem: () => { throw new Error('no'); }, removeItem: () => { throw new Error('no'); } };
    expect(captureEntryFragment({ hash: `#imp=${TOKEN}`, pathname: '/panel/', search: '' }, refusing, { replaceState: () => undefined })).toBe(false);
    expect(readEntryToken(refusing)).toBeUndefined();
    expect(() => clearEntryToken(refusing)).not.toThrow();
  });
});
