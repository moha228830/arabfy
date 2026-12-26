// What a merchant may write about a customer, checked before it reaches the database (which holds the same
// floor). Notes and tags are the merchant's; the consent is only ever what a person said, with where it came from.
import { AppError } from '../../../kernel/errors.ts';
import { CONSENT_SOURCES, type Consent, type ConsentSource } from './types.ts';

export const NOTES_MAX = 4000;
export const TAG_MAX = 40;
export const TAGS_MAX = 30;

export interface CustomerPatchInput {
  readonly notes?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly marketingConsent?: string | undefined;
  readonly consentSource?: string | undefined;
}

export interface CustomerPatch {
  readonly notes?: string;
  readonly tags?: readonly string[];
  readonly consent?: { readonly value: Consent; readonly source: ConsentSource | null };
}

/** A control character or a comma cannot be in a tag (tags travel as a comma-free list). */
const hasControlOrComma = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) if (text[i] === ',' || text.charCodeAt(i) < 32) return true;
  return false;
};
const invalid = (code: string): AppError => new AppError('invalid', code);

/** Tags are trimmed, kept once each (without regard to case), in the order written. */
export function cleanTags(tags: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    if (tag === '' || tag.length > TAG_MAX || hasControlOrComma(tag)) throw invalid('customers.tag_invalid');
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(tag);
  }
  if (kept.length > TAGS_MAX) throw invalid('customers.tags_too_many');
  return kept;
}

export function parsePatch(input: CustomerPatchInput): CustomerPatch {
  const patch: { -readonly [K in keyof CustomerPatch]: CustomerPatch[K] } = {};
  if (input.notes !== undefined) {
    if (input.notes.length > NOTES_MAX) throw invalid('customers.notes_too_long');
    patch.notes = input.notes;
  }
  if (input.tags !== undefined) patch.tags = cleanTags(input.tags);
  if (input.marketingConsent !== undefined) {
    const value = input.marketingConsent;
    if (value !== 'yes' && value !== 'no' && value !== 'unknown') throw invalid('customers.consent_invalid');
    if (value === 'unknown') {
      patch.consent = { value, source: null };
    } else {
      const source = input.consentSource ?? 'merchant';
      const known = CONSENT_SOURCES.find((s) => s === source);
      if (known === undefined) throw invalid('customers.consent_source_invalid');
      patch.consent = { value, source: known };
    }
  } else if (input.consentSource !== undefined) {
    throw invalid('customers.consent_invalid');
  }
  return patch;
}

export function cleanSegmentName(name: string): string {
  const text = name.trim();
  if (text === '' || text.length > 80) throw invalid('customers.segment_name_invalid');
  return text;
}
