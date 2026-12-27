// What a store is, as the page and the other modules see it (spec 13.2, 17).
// Pure code: parsing of the few fields a merchant types, and the shapes.
import type { Scope, StaffGroup } from '../../../kernel/actor.ts';
import { isCurrencyCode, type CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { StoreStatus } from './lifecycle.ts';

export const STORE_LOCALES = ['ar', 'en'] as const;
export type StoreLocale = (typeof STORE_LOCALES)[number];
export const DEFAULT_LOCALE: StoreLocale = 'ar';

export const MEMBER_ROLES = ['owner', 'staff'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** What the caller is in the store it asked about: a member, or a platform admin passing through. */
export type StoreRole = MemberRole | 'platform_admin';

export const STORE_NAME_MAX = 80;
/** The short description of the store, in each language (spec 13.4). */
export const STORE_DESCRIPTION_MAX = 500;
/** The name of the location every store is born with (spec 15.1); the panel shows it translated. */
export const DEFAULT_LOCATION_NAME = 'main';

/** One store as the project list needs it. */
export interface StoreSummary {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly status: StoreStatus;
  readonly starred: boolean;
  /** The owner paused the store: it stays active, and visitors read that it is closed for now. */
  readonly paused: boolean;
  readonly currency: CurrencyCode;
  readonly locale: StoreLocale;
  readonly role: StoreRole;
  /** What the caller may do in it: the panel hides what the caller cannot reach (spec 3). */
  readonly scopes: readonly Scope[];
  /** Present and true when the store requires two-step sign-in and this account has not turned it on: it may do nothing there (spec 18.13). */
  readonly mfaRequired?: true;
  readonly createdAt: Date;
}

export interface Member {
  readonly accountId: string;
  readonly role: MemberRole;
  readonly groups: readonly StaffGroup[];
  /** The roles of this store's own that the member holds (spec 18.13). */
  readonly roleIds: readonly string[];
  readonly createdAt: Date;
}

/** A name of 1 to 80 characters once trimmed (the database counts code points, so does this). */
export function parseStoreName(raw: string): string | undefined {
  const name = raw.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= STORE_NAME_MAX ? name : undefined;
}

export function parseCurrency(raw: string): CurrencyCode | undefined {
  return isCurrencyCode(raw) ? raw : undefined;
}

export function parseLocale(raw: string): StoreLocale | undefined {
  return STORE_LOCALES.find((l) => l === raw);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The id in its one spelling (lower case), or undefined when it is not a UUID. */
export function parseUuid(raw: string): string | undefined {
  const id = raw.toLowerCase();
  return UUID.test(id) ? id : undefined;
}

/** What the general settings screen shows and saves about the store itself (spec 13.4). */
export interface StoreProfile {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  /** Fixed when the store is made: every price is kept in this currency's smallest unit. */
  readonly currency: CurrencyCode;
  readonly locales: readonly StoreLocale[];
  readonly primaryLocale: StoreLocale;
  readonly subdomain: string;
  readonly status: StoreStatus;
  readonly logo: { readonly mediaId: string; readonly contentType: string } | null;
}

/** The languages offered, without repeats, in the order of STORE_LOCALES; undefined when empty or not ours. */
export function parseLocales(raw: readonly string[]): readonly StoreLocale[] | undefined {
  const known = STORE_LOCALES.filter((l) => raw.includes(l));
  if (known.length === 0 || known.length !== new Set(raw).size) return undefined;
  return known;
}
