// b10, language (spec §11.5). Two halves.
//
// Static (checkLanguageKeys): `ar` and `en` have identical key sets; every
// literal key given to the `t` filter exists; no Arabic letters in an English
// locale value and no English words in an Arabic one.
//
// Rendered (checkLanguageRender), on the SAMPLE data only: the visible text of
// each page (body text plus alt, title, placeholder and aria-label values) is
// read, every string of the sample store in that language and every string the
// merchant typed into a setting (any language) is removed from it (that is
// store data and merchant content, not theme text), and what is left is the theme's own
// text: locale-file values and literal template text. In an English page none
// of that may contain an Arabic letter (U+0600 to U+06FF and the presentation
// forms); in an Arabic page none may contain an English word (two or more Latin
// letters in a row). A key that no locale file has renders as the key itself,
// which is English text, so it fails the Arabic page too.
import type { Locale } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme, RenderedPage } from '../../application/gate/types.ts';
import { translationKeys } from './gate-liquid.ts';
import { problem } from './problem.ts';
import { removalPattern } from './sample-text.ts';
import { jsonOf, modelOf, type ThemeModel } from './theme-model.ts';
import { visibleFragments } from './visible-text.ts';

export const ARABIC_LETTER = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/u;
const ENGLISH_WORD = /[A-Za-z]{2,}/u;
/** `{{ name }}` and `%{name}` are placeholders the locale string fills in; they are not text. */
const PLACEHOLDER = /\{\{[^}]*\}\}|%\{[^}]*\}|\{[a-z_]+\}/giu;

/** Leaf strings of a locale file by dotted key. */
function flatten(value: unknown, prefix: string, into: Map<string, string>): void {
  if (typeof value === 'string') {
    into.set(prefix, value);
  } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [name, child] of Object.entries(value)) flatten(child, prefix === '' ? name : `${prefix}.${name}`, into);
  }
}

function localeStrings(model: ThemeModel, locale: Locale): Map<string, string> | undefined {
  const raw = jsonOf(model, `locales/${locale}.json`);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const out = new Map<string, string>();
  flatten(raw, '', out);
  return out;
}

export function checkLanguageKeys(theme: GateTheme): GateProblem[] {
  const model = modelOf(theme);
  const ar = localeStrings(model, 'ar');
  const en = localeStrings(model, 'en');
  const out: GateProblem[] = [];
  if (ar === undefined || en === undefined) return out;

  for (const key of ar.keys()) {
    if (!en.has(key)) out.push(problem('b10.locale_key_mismatch', 'locales/en.json', `the key "${key}" is in ar.json but not in en.json.`, `المفتاح "${key}" موجود في ar.json وغير موجود في en.json.`));
  }
  for (const key of en.keys()) {
    if (!ar.has(key)) out.push(problem('b10.locale_key_mismatch', 'locales/ar.json', `the key "${key}" is in en.json but not in ar.json.`, `المفتاح "${key}" موجود في en.json وغير موجود في ar.json.`));
  }

  const seen = new Set<string>();
  for (const file of model.liquidFiles) {
    if (file.templates === undefined) continue;
    for (const use of translationKeys(file.templates)) {
      if ((ar.has(use.key) && en.has(use.key)) || seen.has(use.key)) continue;
      seen.add(use.key);
      const where = ar.has(use.key) ? 'en.json' : en.has(use.key) ? 'ar.json' : 'ar.json and en.json';
      out.push(problem('b10.key_missing', file.path, `the key "${use.key}" is used with the t filter but is not in ${where}.`, `المفتاح "${use.key}" مستعمل مع الفلتر t وليس في ${where}.`, use.line));
    }
  }

  for (const [key, value] of en) {
    if (ARABIC_LETTER.test(value.replace(PLACEHOLDER, ''))) {
      out.push(problem('b10.arabic_in_english', 'locales/en.json', `"${key}" holds Arabic text: "${value}".`, `"${key}" يحوي نصًا عربيًا: "${value}".`));
    }
  }
  for (const [key, value] of ar) {
    if (ENGLISH_WORD.test(value.replace(PLACEHOLDER, ''))) {
      out.push(problem('b10.english_in_arabic', 'locales/ar.json', `"${key}" holds English text: "${value}".`, `"${key}" يحوي نصًا إنجليزيًا: "${value}".`));
    }
  }
  return out;
}

const excerpt = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}...` : text);

export function checkLanguageRender(sampleRenders: readonly RenderedPage[], removals: Readonly<Record<Locale, readonly string[]>>): GateProblem[] {
  const patterns: Record<Locale, RegExp | undefined> = { ar: removalPattern(removals.ar), en: removalPattern(removals.en) };
  const out: GateProblem[] = [];
  const seen = new Set<string>();
  for (const page of sampleRenders) {
    const pattern = patterns[page.locale];
    for (const fragment of visibleFragments(page.html)) {
      const theme = (pattern === undefined ? fragment : fragment.replace(pattern, ' ')).trim();
      const wrong = page.locale === 'en' ? ARABIC_LETTER.test(theme) : ENGLISH_WORD.test(theme);
      const key = `${page.locale}|${theme}`;
      if (!wrong || seen.has(key)) continue;
      seen.add(key);
      out.push(
        page.locale === 'en'
          ? problem('b10.arabic_in_english', undefined, `Arabic theme text "${excerpt(theme)}" appears in the English page "${page.target.template}".`, `نص عربي من الثيم "${excerpt(theme)}" يظهر في الصفحة الإنجليزية "${page.target.template}".`)
          : problem('b10.english_in_arabic', undefined, `English theme text "${excerpt(theme)}" appears in the Arabic page "${page.target.template}".`, `نص إنجليزي من الثيم "${excerpt(theme)}" يظهر في الصفحة العربية "${page.target.template}".`),
      );
    }
  }
  return out;
}
