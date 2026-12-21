// A platform policy as a page (spec 14): fixed text, never from the AI, never
// from a request. The only inputs are a kind and a language, both checked
// against closed lists before they get here.
import { ACCEPTABLE_USE } from './legal-aup.ts';
import { PRIVACY } from './legal-privacy.ts';
import { REFUND } from './legal-refund.ts';
import { TERMS } from './legal-terms.ts';
import { escapeHtml, pageHtml, paragraphsOf } from './html.ts';
import { LEGAL_KINDS, type LegalDocument, type LegalKind, type LegalLanguage } from './legal-types.ts';

const DOCUMENTS: Readonly<Record<LegalKind, LegalDocument>> = {
  terms: TERMS,
  privacy: PRIVACY,
  refund: REFUND,
  'acceptable-use': ACCEPTABLE_USE,
};

export const LEGAL_BASE_PATH = '/legal';

/** The stable address of one policy in one language. */
export function legalPath(kind: LegalKind, lang: LegalLanguage): string {
  return `${LEGAL_BASE_PATH}/${lang}/${kind}`;
}

export function legalPageHtml(kind: LegalKind, lang: LegalLanguage): string {
  const doc = DOCUMENTS[kind];
  const text = doc[lang];
  const other: LegalLanguage = lang === 'ar' ? 'en' : 'ar';
  const body = text.sections
    .map((section) => `<section>\n<h2>${escapeHtml(section.heading)}</h2>\n${paragraphsOf(section.paragraphs.join('\n\n'))}\n</section>`)
    .join('\n');
  const others = LEGAL_KINDS.filter((k) => k !== kind)
    .map((k) => `<a href="${legalPath(k, lang)}">${escapeHtml(DOCUMENTS[k][lang].title)}</a>`)
    .join(' | ');
  return pageHtml({
    lang,
    title: text.title,
    heading: text.title,
    bodyHtml: `${body}\n<p>${others}</p>`,
    alternate: { lang: other, href: legalPath(kind, other), label: other === 'ar' ? 'العربية' : 'English' },
  });
}
