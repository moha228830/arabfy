// The three files a merchant can export (spec 14), with the scope each needs and its columns in both languages.
import type { Scope } from '../../../kernel/actor.ts';

export const EXPORT_KINDS = ['products', 'orders', 'shoppers'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

export type ExportLanguage = 'ar' | 'en';

export function parseExportKind(value: unknown): ExportKind | undefined {
  return EXPORT_KINDS.find((kind) => kind === value);
}

/** Who may export what: the same right that reads it in the panel. */
export const EXPORT_SCOPE: Readonly<Record<ExportKind, Scope>> = {
  products: 'read_products',
  orders: 'read_orders',
  shoppers: 'read_customers',
};

/** The column keys, in file order. The English header is the key itself. */
export const COLUMNS: Readonly<Record<ExportKind, readonly string[]>> = {
  products: ['handle', 'status', 'title_ar', 'title_en', 'variant_ar', 'variant_en', 'sku', 'currency', 'price_minor', 'compare_at_minor', 'available', 'created_at'],
  orders: ['number', 'created_at', 'status', 'fulfilment_status', 'payment_status', 'payment_method', 'currency', 'subtotal_minor', 'discount_minor', 'delivery_minor', 'cod_fee_minor', 'total_minor', 'name', 'phone', 'email', 'city', 'address', 'channel'],
  shoppers: ['name', 'phone', 'email', 'orders', 'currency', 'total_minor', 'first_order_at', 'last_order_at'],
};

const AR: Readonly<Record<string, string>> = {
  handle: 'المعرّف',
  status: 'الحالة',
  title_ar: 'العنوان بالعربية',
  title_en: 'العنوان بالإنجليزية',
  variant_ar: 'الخيار بالعربية',
  variant_en: 'الخيار بالإنجليزية',
  sku: 'رمز المنتج',
  currency: 'العملة',
  price_minor: 'السعر (بأصغر وحدة)',
  compare_at_minor: 'السعر قبل الخصم (بأصغر وحدة)',
  available: 'المتوفر',
  created_at: 'تاريخ الإنشاء',
  number: 'رقم الطلب',
  fulfilment_status: 'حالة التجهيز',
  payment_status: 'حالة الدفع',
  payment_method: 'طريقة الدفع',
  subtotal_minor: 'المجموع الفرعي (بأصغر وحدة)',
  discount_minor: 'الخصم (بأصغر وحدة)',
  delivery_minor: 'التوصيل (بأصغر وحدة)',
  cod_fee_minor: 'رسم الدفع عند الاستلام (بأصغر وحدة)',
  total_minor: 'الإجمالي (بأصغر وحدة)',
  name: 'الاسم',
  phone: 'الجوال',
  email: 'البريد',
  city: 'المدينة',
  address: 'العنوان',
  channel: 'القناة',
  orders: 'عدد الطلبات',
  first_order_at: 'أول طلب',
  last_order_at: 'آخر طلب',
};

export function headersOf(kind: ExportKind, language: ExportLanguage): readonly string[] {
  return COLUMNS[kind].map((key) => (language === 'ar' ? (AR[key] ?? key) : key));
}
