export type Lang = 'ar' | 'en';

/** What separates the items of a list written in a sentence: the Arabic comma on an Arabic screen, the Latin one on an English one. */
export const listSeparator = (lang: Lang): string => (lang === 'ar' ? '، ' : ', ');
