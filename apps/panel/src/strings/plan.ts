// The words of the plan and export screen (spec 14), Arabic and English written together. Arabic has no
// Latin letter in it, so «CSV» is spelt «سي إس في». The panel's catalogue takes these with one spread.
import type { Sentence } from './common.ts';

export const PLAN = {
  'plan.title': { ar: 'الباقة والاستهلاك', en: 'Plan and usage' },
  'plan.current': { ar: 'باقتك: {name}', en: 'Your plan: {name}' },
  'plan.hint': { ar: 'تتغيّر الباقة بطلب إلى إدارة المنصة. سرعة المتجر وحمايته واحدة في كل الباقات.', en: 'Plans change on request to the platform team. Speed and protection are the same on every plan.' },
  'plan.unlimited': { ar: 'بلا حد', en: 'Unlimited' },
  'plan.orders': { ar: 'طلبات هذه الدورة', en: 'Orders this cycle' },
  'plan.orders.cycle': { ar: 'من {from} إلى {to}', en: 'From {from} to {to}' },
  'plan.orders.notice': { ar: 'وصلت إلى {percent}% من حصة طلباتك. المتجر يواصل البيع ولا يُرفض طلب أي زبون.', en: 'You used {percent}% of your order allowance. Your store keeps selling and no customer order is refused.' },
  'plan.orders.over': { ar: 'تجاوزت الحصة بـ {count} طلبًا. فكّر في ترقية الباقة.', en: 'You went over the allowance by {count} orders. Consider upgrading your plan.' },
  'plan.products': { ar: 'المنتجات', en: 'Products' },
  'plan.staff': { ar: 'الموظفون', en: 'Staff' },
  'plan.stores': { ar: 'المتاجر في حسابك', en: 'Stores on your account' },
  'plan.storage': { ar: 'مساحة الملفات (ميغابايت)', en: 'File storage (MB)' },
  'plan.of': { ar: '{used} من {limit}', en: '{used} of {limit}' },
  'export.title': { ar: 'تصدير البيانات', en: 'Export your data' },
  'export.hint': { ar: 'ملفات سي إس في تُفتح في إكسل بالعربية. تحتوي بيانات متجرك وحده.', en: 'CSV files that open in Excel in Arabic. They hold your store data only.' },
  'export.products': { ar: 'تصدير المنتجات', en: 'Export products' },
  'export.orders': { ar: 'تصدير الطلبات', en: 'Export orders' },
  'export.shoppers': { ar: 'تصدير الزبائن', en: 'Export shoppers' },
  'export.failed': { ar: 'تعذّر تنزيل الملف، حاول مرة أخرى', en: 'The file could not be downloaded, try again' },
} as const satisfies Readonly<Record<string, Sentence>>;

export type PlanKey = keyof typeof PLAN;

export function planText(lang: 'ar' | 'en', key: PlanKey, gaps: Readonly<Record<string, string | number>> = {}): string {
  return PLAN[key][lang].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => String(gaps[name] ?? whole));
}
