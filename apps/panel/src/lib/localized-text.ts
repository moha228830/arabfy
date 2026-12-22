// The two forms of a text setting (spec 11.4.1): one plain string for both languages, or `{ ar?, en? }`.
export interface LocalizedValue {
  readonly ar: string;
  readonly en: string;
}

/** What the two inputs show for a stored value: a plain string reads the same in both, as the pages draw it. */
export function localizedOf(value: unknown): LocalizedValue {
  if (typeof value === 'string') return { ar: value, en: value };
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const { ar, en } = value as { readonly ar?: unknown; readonly en?: unknown };
    return { ar: typeof ar === 'string' ? ar : '', en: typeof en === 'string' ? en : '' };
  }
  return { ar: '', en: '' };
}

/** The value to store: nothing typed in either language is the empty string, otherwise only the languages with text. */
export function localizedToStore(next: LocalizedValue): string | Partial<LocalizedValue> {
  if (next.ar === '' && next.en === '') return '';
  return { ...(next.ar === '' ? {} : { ar: next.ar }), ...(next.en === '' ? {} : { en: next.en }) };
}
