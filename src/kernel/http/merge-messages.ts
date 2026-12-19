// The message dictionaries of the kernel and of each module, joined into the one
// the HTTP edge looks codes up in (messages.ts). A code may be listed twice only
// when both give the same sentence: two modules that each think they own a code
// would otherwise answer differently depending on the order they are listed in.
import type { Dictionary, Language } from './messages.ts';

type Dictionaries = Readonly<Record<Language, Dictionary>>;

export function mergeMessages(...parts: readonly Dictionaries[]): Dictionaries {
  const merged: Record<Language, Record<string, string>> = { ar: {}, en: {} };
  for (const part of parts) {
    for (const language of ['ar', 'en'] as const) {
      for (const [code, sentence] of Object.entries(part[language])) {
        const existing = merged[language][code];
        if (existing !== undefined && existing !== sentence) {
          throw new Error(`message ${code} (${language}) is given two different sentences`);
        }
        merged[language][code] = sentence;
      }
    }
  }
  return merged;
}
