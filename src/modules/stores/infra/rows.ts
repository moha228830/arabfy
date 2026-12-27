// Database rows read back as the module's typed values.
import { STAFF_GROUP_NAMES, type StaffGroup } from '../../../kernel/actor.ts';
import { grantedScopes } from '../domain/roles.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import type { MemberRecord, ProfileRecord, StoreListing, StoreRecord } from '../application/ports.ts';
import { toStaffGroups } from '../domain/groups.ts';
import { STORE_STATUSES, type ClosedFrom, type StoreStatus } from '../domain/lifecycle.ts';
import { MEMBER_ROLES, parseLocale, type MemberRole } from '../domain/store.ts';

export interface StoreRow {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly status: string;
  readonly currency: string;
  readonly default_locale: string;
  readonly starred: boolean;
  readonly paused_at: Date | null;
  readonly owner_account_id: string | null;
  readonly created_at: Date;
  readonly closed_at: Date | null;
  readonly closed_from: string | null;
}

export interface MemberRow {
  readonly account_id: string;
  readonly role: string;
  readonly staff_groups: readonly string[];
  readonly role_ids: readonly string[] | null;
  readonly created_at: Date;
}

function corrupt(what: string, value: string): AppError {
  return new AppError('internal', 'stores.unreadable_row', { details: { what, value } });
}

export function toStatus(value: string): StoreStatus {
  const status = STORE_STATUSES.find((s) => s === value);
  if (status === undefined) throw corrupt('status', value);
  return status;
}

export function toRole(value: string): MemberRole {
  const role = MEMBER_ROLES.find((r) => r === value);
  if (role === undefined) throw corrupt('role', value);
  return role;
}

export function toGroups(values: readonly string[]): readonly StaffGroup[] {
  // The table's own check keeps these to the five names; read back in their order.
  return toStaffGroups(values.filter((v) => STAFF_GROUP_NAMES.some((g) => g === v)));
}

export function toStoreRecord(row: StoreRow): StoreRecord {
  const locale = parseLocale(row.default_locale);
  if (locale === undefined) throw corrupt('locale', row.default_locale);
  if (!isCurrencyCode(row.currency)) throw corrupt('currency', row.currency);
  return {
    id: row.id,
    name: row.name,
    subdomain: row.subdomain,
    status: toStatus(row.status),
    currency: row.currency,
    locale,
    starred: row.starred,
    pausedAt: row.paused_at ?? undefined,
    ownerAccountId: row.owner_account_id ?? undefined,
    createdAt: row.created_at,
    closedAt: row.closed_at ?? undefined,
    closedFrom: toClosedFrom(row.closed_from),
  };
}

export function toListing(row: StoreRow & { readonly role: string; readonly staff_groups: readonly string[] | null; readonly role_scopes: readonly string[] | null; readonly require_mfa: boolean | null }): StoreListing {
  return { ...toStoreRecord(row), role: toRole(row.role), groups: toGroups(row.staff_groups ?? []), roleScopes: grantedScopes(row.role_scopes ?? []), requiresMfa: row.require_mfa === true };
}

export function toMemberRecord(row: MemberRow): MemberRecord {
  return { accountId: row.account_id, role: toRole(row.role), groups: toGroups(row.staff_groups), roleIds: row.role_ids ?? [], createdAt: row.created_at };
}

export function toClosedFrom(value: string | null): ClosedFrom | undefined {
  if (value === null) return undefined;
  if (value === 'active' || value === 'suspended') return value;
  throw corrupt('closed_from', value);
}

export interface ProfileRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly currency: string;
  readonly locales: readonly string[];
  readonly primary_locale: string;
  readonly logo_media_id: string | null;
  readonly logo_content_type: string | null;
}

export function toProfileRecord(row: ProfileRow): ProfileRecord {
  const currency = isCurrencyCode(row.currency) ? row.currency : undefined;
  const primary = parseLocale(row.primary_locale);
  if (currency === undefined) throw corrupt('currency', row.currency);
  if (primary === undefined) throw corrupt('primary_locale', row.primary_locale);
  return {
    nameAr: row.name_ar,
    nameEn: row.name_en,
    descriptionAr: row.description_ar,
    descriptionEn: row.description_en,
    currency,
    locales: row.locales.flatMap((l) => parseLocale(l) ?? []),
    primaryLocale: primary,
    logo: row.logo_media_id === null || row.logo_content_type === null ? null : { mediaId: row.logo_media_id, contentType: row.logo_content_type },
  };
}
