// A text a merchant wrote once per language: the one asked for, or the other's when that language was left empty,
// so a store with words in one language only never shows a blank in the other.
export function textIn(language: 'ar' | 'en', ar: string, en: string): string {
  const [own, other] = language === 'ar' ? [ar, en] : [en, ar];
  return own.trim() === '' ? other : own;
}
