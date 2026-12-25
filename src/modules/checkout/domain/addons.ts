// Add-ons on a cart or order line (spec 18.5, CAT-14, CAT-15). The shopper names option ids and a note; everything
// else, the names and the price differences, is read from the catalog now (ORD-1). A choice is checked against
// the product's groups: every option belongs to the product, a group gets at least its minimum and at most its maximum.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';
import { isUuid } from './refs.ts';
import type { QuotedAddon } from './quote.ts';

export const MAX_NOTE_LENGTH = 200;

export interface AddonOptionFacts {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly deltaMinor: bigint;
}

export interface AddonGroupFacts {
  readonly id: string;
  readonly productId: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly minChoices: number;
  readonly maxChoices: number;
  readonly options: readonly AddonOptionFacts[];
}

/** The shopper's note: control characters become spaces, the ends are trimmed, and it is kept short. */
export function cleanNote(raw: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  const note = (raw ?? '').replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
  if (note.length > MAX_NOTE_LENGTH) throw new AppError('invalid', 'checkout.note_too_long');
  return note;
}

/** The option ids as a set: lower case, once each, in a fixed order, so the same choice is always the same key. */
export function normalIds(ids: readonly string[] | undefined): readonly string[] {
  return [...new Set((ids ?? []).map((id) => id.toLowerCase()))].toSorted();
}

/** '' for a line with no add-ons and no note; else a digest of both. Two lines of one variant are one line only when this is equal. */
export function lineKeyOf(optionIds: readonly string[], note: string): string {
  const ids = normalIds(optionIds);
  if (ids.length === 0 && note === '') return '';
  return createHash('sha256').update(`${ids.join(',')}\n${note}`).digest('hex');
}

/** The key the theme calls a cart line by: the variant for a plain line, the variant and the start of the key for another. */
export function cartKeyOf(variantId: string, lineKey: string): string {
  return lineKey === '' ? variantId : `${variantId}:${lineKey.slice(0, 16)}`;
}

/** The options chosen, as the copy a quote keeps; or the refusal. */
export function chooseAddons(groups: readonly AddonGroupFacts[], optionIds: readonly string[] | undefined): readonly QuotedAddon[] {
  const ids = normalIds(optionIds);
  if (ids.some((id) => !isUuid(id))) throw new AppError('invalid', 'checkout.addon_unknown');
  const taken = new Set(ids);
  const chosen: QuotedAddon[] = [];
  for (const group of groups) {
    const mine = group.options.filter((o) => taken.has(o.id));
    if (mine.length > group.maxChoices) throw new AppError('invalid', 'checkout.addon_too_many', { details: { group: group.id, max: group.maxChoices } });
    if (mine.length < group.minChoices) throw new AppError('invalid', 'checkout.addon_required', { details: { group: group.id, min: group.minChoices } });
    for (const o of mine) chosen.push({ optionId: o.id, groupNameAr: group.nameAr, groupNameEn: group.nameEn, nameAr: o.nameAr, nameEn: o.nameEn, deltaMinor: o.deltaMinor });
  }
  // An id that no group of this product has is somebody else's option, or one deleted since.
  if (chosen.length !== ids.length) throw new AppError('invalid', 'checkout.addon_unknown');
  return chosen;
}

export function addonsTotal(addons: readonly QuotedAddon[]): bigint {
  return addons.reduce((sum, a) => sum + a.deltaMinor, 0n);
}
