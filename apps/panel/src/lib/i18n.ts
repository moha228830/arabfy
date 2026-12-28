// The panel's words, Arabic and English (spec 16, UI-1). Every sentence lives in strings/ with both
// languages beside each other; this file joins the catalogues, refuses a key written twice, and
// answers `t(lang, key, gaps)`.
import { CATALOG } from '../strings/catalog.ts';
import { CUSTOMIZE } from '../strings/customize.ts';
import { CUSTOMIZE_REVIEW } from '../strings/customize-review.ts';
import { COMMON, type Sentence } from '../strings/common.ts';
import { CONTENT } from '../strings/content.ts';
import { ENTRY } from '../strings/entry.ts';
import { ERASURE } from '../strings/erasure.ts';
import { APPS } from '../strings/apps.ts';
import { BULK } from '../strings/bulk.ts';
import { STAFF } from '../strings/staff.ts';
import { DEVELOPERS } from '../strings/developers.ts';
import { HOME } from '../strings/home.ts';
import { M18 } from '../strings/m18.ts';
import { M22 } from '../strings/m22.ts';
import { M23 } from '../strings/m23.ts';
import { M23_DISCOUNTS } from '../strings/m23-discounts.ts';
import { M24 } from '../strings/m24.ts';
import { M24B } from '../strings/m24b.ts';
import { M25 } from '../strings/m25.ts';
import { TRAFFIC } from '../strings/traffic.ts';
import { M27C } from '../strings/m27c.ts';
import { M26B } from '../strings/m26b.ts';
import { M27A } from '../strings/m27a.ts';
import { M27B } from '../strings/m27b.ts';
import { PAY_METHODS } from '../strings/pay-methods.ts';
import { NOTICES } from '../strings/notices.ts';
import { PAYMENTS } from '../strings/payments.ts';
import { PLAN } from '../strings/plan.ts';
import { POLICIES } from '../strings/policies.ts';
import { SALES } from '../strings/sales.ts';
import { SHIPPING } from '../strings/shipping.ts';
import type { Lang } from './lang.ts';
import { currencyName } from './money.ts';

function assertDistinct(...parts: readonly Readonly<Record<string, Sentence>>[]): void {
  const seen = new Set<string>();
  for (const part of parts) {
    for (const key of Object.keys(part)) {
      if (seen.has(key)) throw new Error(`the key ${key} is written in two catalogues`);
      seen.add(key);
    }
  }
}

type Catalogue = typeof COMMON & typeof CATALOG & typeof CONTENT & typeof SALES & typeof ENTRY & typeof PLAN & typeof POLICIES & typeof NOTICES & typeof ERASURE & typeof HOME & typeof STAFF & typeof BULK & typeof CUSTOMIZE & typeof CUSTOMIZE_REVIEW & typeof M18 & typeof M22 & typeof PAY_METHODS & typeof PAYMENTS & typeof M23 & typeof M23_DISCOUNTS & typeof M24 & typeof M24B & typeof M25 & typeof TRAFFIC & typeof APPS & typeof SHIPPING & typeof DEVELOPERS & typeof M26B & typeof M27A & typeof M27B & typeof M27C;

/** The two catalogues are typed apart and joined here, so `MessageKey` is every key of every screen. */
export const MESSAGES: Readonly<Catalogue> = { ...COMMON, ...CATALOG, ...CONTENT, ...SALES, ...ENTRY, ...PLAN, ...POLICIES, ...NOTICES, ...ERASURE, ...HOME, ...STAFF, ...BULK, ...CUSTOMIZE, ...CUSTOMIZE_REVIEW, ...M18, ...M22, ...PAY_METHODS, ...PAYMENTS, ...M23, ...M23_DISCOUNTS, ...M24, ...M24B, ...M25, ...TRAFFIC, ...APPS, ...SHIPPING, ...DEVELOPERS, ...M26B, ...M27A, ...M27B, ...M27C };
assertDistinct(COMMON, CATALOG, CONTENT, SALES, ENTRY, PLAN, POLICIES, NOTICES, ERASURE, HOME, STAFF, BULK, CUSTOMIZE, CUSTOMIZE_REVIEW, M18, M22, PAY_METHODS, PAYMENTS, M23, M23_DISCOUNTS, M24, M24B, M25, TRAFFIC, APPS, SHIPPING, DEVELOPERS, M26B, M27A, M27B, M27C);

export type MessageKey = keyof Catalogue;
export type { Lang };

/** A sentence of the interface, with its `{gaps}` filled. */
export function t(lang: Lang, key: MessageKey, gaps: Readonly<Record<string, string | number>> = {}): string {
  return MESSAGES[key][lang].replaceAll(/\{([a-zA-Z]+)\}/gu, (whole, name: string) => {
    const given = gaps[name];
    // A currency is named as the language's reader writes it (a price on an Arabic screen holds no Latin letters).
    return given === undefined ? whole : name === 'currency' ? currencyName(lang, String(given)) : String(given);
  });
}

/** A merchant's own text in two languages: the one of the interface when it is written, else the other. */
export function pick(lang: Lang, ar: string, en: string): string {
  const [first, second] = lang === 'ar' ? [ar, en] : [en, ar];
  return first.trim() !== '' ? first : second.trim() !== '' ? second : '';
}

export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(MESSAGES, key);
}

/** The sentence for a word the server or a stored value names (a status, a field type), or the word itself when the catalogue lacks it. */
export function named(lang: Lang, prefix: string, name: string): string {
  const key = `${prefix}${name}`;
  return isMessageKey(key) ? t(lang, key) : name;
}
