// The column headers of the report files (spec 18.10). The English header is the column's key.
const AR: Readonly<Record<string, string>> = {
  period: 'الفترة', orders: 'عدد الطلبات', gross: 'إجمالي المبيعات', discounts: 'الخصومات', goods_refunded: 'بضاعة مستردة', net: 'صافي المبيعات',
  shipping: 'التوصيل', cod_fees: 'رسم الدفع عند الاستلام', tax: 'الضريبة', total: 'الإجمالي', name: 'الاسم', units: 'الوحدات', refunded: 'المسترد',
  method: 'طريقة الدفع', collected: 'المقبوض', captures: 'عدد المقبوضات', refunds: 'عدد الاستردادات', returns: 'عدد الإرجاعات', returned_minor: 'قيمة الإرجاع',
  returned_orders: 'طلبات مرتجعة', carrier: 'شركة الشحن', parcels: 'الطرود', cod_collected: 'المحصّل عند الاستلام', settled: 'المسوَّى',
  new_orders: 'طلبات عملاء جدد', returning_orders: 'طلبات عملاء عائدين', rate: 'النسبة', taxable: 'الخاضع للضريبة', vat: 'ضريبة الفواتير',
  credit_taxable: 'الخاضع في الإشعارات الدائنة', credit_vat: 'ضريبة الإشعارات الدائنة', net_taxable: 'صافي الخاضع', net_vat: 'صافي الضريبة',
};

export function headerOf(key: string, lang: 'ar' | 'en'): string {
  return lang === 'ar' ? (AR[key] ?? key) : key;
}
