// The offer after a purchase (spec 18.15): what a merchant may write, which order sees which version, and when the
// numbers are enough to name a winner.
import { createHash } from 'node:crypto';
import { AppError } from '../../../kernel/errors.ts';

export const NAME_MAX = 120;
export const HEADLINE_MAX = 120;
export const PERCENT_MAX = 90;
export const DEFAULT_SPLIT = 50;
/** An offer is shown only right after the order was placed. */
export const SHOW_WINDOW_MS = 30 * 60 * 1000;
/** Each version must have been shown this often before a winner is named. */
export const MIN_SHOWN = 100;

export type VersionCode = 'a' | 'b';
export type TriggerKind = 'any' | 'product' | 'category';
export type OfferStatus = 'draft' | 'active' | 'paused';
export type Verdict = 'single' | 'too_few' | 'even' | VersionCode;

export interface Trigger {
  readonly kind: TriggerKind;
  readonly id: string | null;
}

export interface Version {
  readonly code: VersionCode;
  readonly productId: string;
  /** null: the product's first variant. */
  readonly variantId: string | null;
  readonly percent: number;
  readonly headlineAr: string;
  readonly headlineEn: string;
}

export interface OfferDraft {
  readonly name: string;
  readonly trigger: Trigger;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly splitPercent: number;
  readonly versions: readonly Version[];
}

export interface VersionInput {
  readonly productId: string;
  readonly variantId?: string | null | undefined;
  readonly percent: number;
  readonly headlineAr?: string | undefined;
  readonly headlineEn?: string | undefined;
}

export interface OfferInput {
  readonly name: string;
  readonly trigger: { readonly kind: TriggerKind; readonly id?: string | null | undefined };
  readonly startsAt?: string | null | undefined;
  readonly endsAt?: string | null | undefined;
  readonly splitPercent?: number | undefined;
  readonly versions: readonly VersionInput[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const invalid = (code: string): AppError => new AppError('invalid', code);

function dateOf(value: string | null | undefined): Date | null {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalid('offers.dates_invalid');
  return date;
}

function versionOf(input: VersionInput, code: VersionCode): Version {
  const variantId = input.variantId ?? null;
  if (!UUID.test(input.productId) || (variantId !== null && !UUID.test(variantId))) throw invalid('offers.product_unknown');
  // Two decimals at most: what the column holds.
  if (!(input.percent > 0 && input.percent <= PERCENT_MAX) || Math.round(input.percent * 100) !== input.percent * 100) throw invalid('offers.percent_invalid');
  const headlineAr = (input.headlineAr ?? '').trim();
  const headlineEn = (input.headlineEn ?? '').trim();
  if (headlineAr.length > HEADLINE_MAX || headlineEn.length > HEADLINE_MAX) throw invalid('offers.headline_too_long');
  return { code, productId: input.productId, variantId, percent: input.percent, headlineAr, headlineEn };
}

export function cleanOffer(input: OfferInput): OfferDraft {
  const name = input.name.trim();
  if (name === '' || name.length > NAME_MAX) throw invalid('offers.name_invalid');
  const id = input.trigger.id ?? null;
  if ((input.trigger.kind === 'any') !== (id === null) || (id !== null && !UUID.test(id))) throw invalid('offers.trigger_invalid');
  const [first, second, ...rest] = input.versions;
  if (first === undefined || rest.length > 0) throw invalid('offers.versions_invalid');
  const startsAt = dateOf(input.startsAt);
  const endsAt = dateOf(input.endsAt);
  if (startsAt !== null && endsAt !== null && startsAt >= endsAt) throw invalid('offers.dates_invalid');
  const splitPercent = input.splitPercent ?? DEFAULT_SPLIT;
  if (!Number.isInteger(splitPercent) || splitPercent < 1 || splitPercent > 99) throw invalid('offers.split_invalid');
  return {
    name,
    trigger: { kind: input.trigger.kind, id },
    startsAt,
    endsAt,
    splitPercent,
    versions: [versionOf(first, 'a'), ...(second === undefined ? [] : [versionOf(second, 'b')])],
  };
}

/** The version an order sees: the same every time it asks, from a hash of its id. */
export function versionFor(orderId: string, splitPercent: number, versions: number): VersionCode {
  if (versions < 2) return 'a';
  return createHash('sha256').update(orderId.toLowerCase()).digest().readUInt32BE(0) % 100 < splitPercent ? 'a' : 'b';
}

export interface TriggerFacts {
  readonly productIds: ReadonlySet<string>;
  readonly categoryIds: ReadonlySet<string>;
}

const RANK: Readonly<Record<TriggerKind, number>> = { product: 2, category: 1, any: 0 };

/** The live offer an order gets: the most specific trigger it meets (product, then category, then any order). */
export function chooseOffer<T extends { readonly trigger: Trigger; readonly startsAt: Date | null; readonly endsAt: Date | null }>(offers: readonly T[], order: TriggerFacts, at: Date): T | undefined {
  const met = offers.filter((o) => {
    if ((o.startsAt !== null && at < o.startsAt) || (o.endsAt !== null && at >= o.endsAt)) return false;
    if (o.trigger.kind === 'any') return true;
    return (o.trigger.kind === 'product' ? order.productIds : order.categoryIds).has(o.trigger.id ?? '');
  });
  return met.toSorted((a, b) => RANK[b.trigger.kind] - RANK[a.trigger.kind])[0];
}

export function verdict(versions: readonly { readonly code: VersionCode; readonly shown: number; readonly accepted: number }[]): Verdict {
  const [a, b] = versions;
  if (a === undefined || b === undefined) return 'single';
  if (a.shown < MIN_SHOWN || b.shown < MIN_SHOWN) return 'too_few';
  // The two rates compared without dividing.
  const difference = a.accepted * b.shown - b.accepted * a.shown;
  if (difference === 0) return 'even';
  return difference > 0 ? a.code : b.code;
}
