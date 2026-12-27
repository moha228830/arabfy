// The panel's sentences (spec 14), made from a notice's kind and values in the reader's language.
import type { Locale, PanelKind, PanelParams } from './types.ts';

const TEXT: Readonly<Record<Locale, Readonly<Record<PanelKind, string>>>> = {
  ar: {
    new_order: 'طلب جديد رقم {number}',
    build_result: 'انتهت مهمة البناء: {outcome}',
    low_stock: 'المخزون منخفض: المتبقي {available} والحد {threshold}',
    overdue_order: 'الطلب رقم {number} مؤكَّد منذ أكثر من 7 أيام ولم يتقدّم',
    plan_allowance: 'وصل متجرك إلى {threshold}% من حد الطلبات الشهري ({used} من {allowance})',
    webhook_disabled: 'أُوقف عنوان إشعارات بعد {failures} محاولة فاشلة متتالية. راجعه من صفحة المطوّرين',
  },
  en: {
    new_order: 'New order {number}',
    build_result: 'The build job finished: {outcome}',
    low_stock: 'Stock is low: {available} left, the limit is {threshold}',
    overdue_order: 'Order {number} was confirmed over 7 days ago and has not moved',
    plan_allowance: 'Your store has reached {threshold}% of its monthly order allowance ({used} of {allowance})',
    webhook_disabled: 'A webhook address was switched off after {failures} failed attempts in a row. Check it on the Developers page',
  },
};

const OUTCOMES: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  ar: { done: 'تمت بنجاح', failed: 'فشلت', cancelled: 'أُلغيت' },
  en: { done: 'it succeeded', failed: 'it failed', cancelled: 'it was cancelled' },
};

export function panelMessage(kind: PanelKind, params: PanelParams, locale: Locale): string {
  const values: Record<string, string> = {};
  if (params.number !== undefined) values.number = String(params.number);
  if (params.available !== undefined) values.available = String(params.available);
  if (params.threshold !== undefined) values.threshold = String(params.threshold);
  if (params.used !== undefined) values.used = String(params.used);
  if (params.allowance !== undefined) values.allowance = String(params.allowance);
  if (params.failures !== undefined) values.failures = String(params.failures);
  if (params.outcome !== undefined) values.outcome = OUTCOMES[locale][params.outcome] ?? params.outcome;
  return TEXT[locale][kind].replaceAll(/\{([a-zA-Z]+)\}/gu, (_hole, key: string) => values[key] ?? '');
}

/** The scope that lets a reader see each kind (spec 8): the notice follows the data it is about. */
export const PANEL_KIND_SCOPE = {
  new_order: 'read_orders',
  overdue_order: 'read_orders',
  low_stock: 'read_inventory',
  plan_allowance: 'read_settings',
  // The owner's alone, as the webhooks are.
  webhook_disabled: 'read_staff',
  build_result: 'read_studio',
} as const satisfies Readonly<Record<PanelKind, string>>;
