// The shape of a platform policy text: a title and sections, in one language.
// Pure data; the texts live beside it (legal-terms.ts, legal-privacy.ts,
// legal-aup.ts) so a reviewer reads one document in one file.

export const LEGAL_KINDS = ['terms', 'privacy', 'refund', 'acceptable-use'] as const;
export type LegalKind = (typeof LEGAL_KINDS)[number];

export const LEGAL_LANGUAGES = ['ar', 'en'] as const;
export type LegalLanguage = (typeof LEGAL_LANGUAGES)[number];

export interface LegalSection {
  readonly heading: string;
  /** Each entry is one paragraph of plain text; it is escaped when drawn. */
  readonly paragraphs: readonly string[];
}

export interface LegalText {
  readonly title: string;
  readonly updated: string;
  readonly sections: readonly LegalSection[];
}

export type LegalDocument = Readonly<Record<LegalLanguage, LegalText>>;

export function isLegalKind(value: string): value is LegalKind {
  return (LEGAL_KINDS as readonly string[]).includes(value);
}

export function isLegalLanguage(value: string): value is LegalLanguage {
  return (LEGAL_LANGUAGES as readonly string[]).includes(value);
}
