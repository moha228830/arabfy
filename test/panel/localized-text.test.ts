// EDT-15: how the customizer reads and writes a text setting that may be one string or one per language.
import { describe, expect, it } from 'vitest';
import { localizedOf, localizedToStore } from '../../apps/panel/src/lib/localized-text.ts';

describe('localizedOf', () => {
  it('shows a plain string in both inputs, as both pages draw it', () => {
    expect(localizedOf('Hello')).toEqual({ ar: 'Hello', en: 'Hello' });
  });
  it('shows each language in its own input, blank when missing', () => {
    expect(localizedOf({ ar: 'مرحبا', en: 'Hello' })).toEqual({ ar: 'مرحبا', en: 'Hello' });
    expect(localizedOf({ ar: 'مرحبا' })).toEqual({ ar: 'مرحبا', en: '' });
  });
  it('shows nothing for anything else', () => {
    for (const odd of [undefined, null, 5, ['a'], { ar: 1 }]) expect(localizedOf(odd)).toEqual({ ar: '', en: '' });
  });
});

describe('localizedToStore', () => {
  it('stores nothing typed as the empty string, so the theme default shows in both', () => {
    expect(localizedToStore({ ar: '', en: '' })).toBe('');
  });
  it('stores only the languages with text', () => {
    expect(localizedToStore({ ar: 'مرحبا', en: '' })).toEqual({ ar: 'مرحبا' });
    expect(localizedToStore({ ar: '', en: 'Hello' })).toEqual({ en: 'Hello' });
    expect(localizedToStore({ ar: 'مرحبا', en: 'Hello' })).toEqual({ ar: 'مرحبا', en: 'Hello' });
  });
});
