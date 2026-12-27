// Every aggregate table of a store as rows, without the rows that add nothing, so two builds of them can be compared.
import type { ReportKit, TaxShop } from './kit.ts';

const TABLES = {
  report_hours: { key: 'bucket', values: ['orders', 'cancelled', 'gross', 'discounts', 'shipping', 'cod_fees', 'tax', 'total', 'goods_refunded', 'refunded', 'refunds', 'returns', 'returned_minor', 'returned_orders', 'new_orders', 'returning_orders'] },
  report_method_hours: { key: 'bucket, method', values: ['collected', 'captures', 'refunded', 'refunds'] },
  report_carrier_hours: { key: 'bucket, carrier', values: ['parcels', 'cod_collected', 'settled'] },
  report_tax_hours: { key: 'bucket, rate', values: ['taxable', 'vat', 'credit_taxable', 'credit_vat', 'invoices', 'credit_notes'] },
  report_items: { key: 'kind, day, key, sub', values: ['units', 'orders', 'gross', 'discounts', 'refunded'] },
} as const;

export async function aggregatesOf(kit: ReportKit, shop: TaxShop): Promise<Record<string, unknown[]>> {
  const all: Record<string, unknown[]> = {};
  for (const [table, { key, values }] of Object.entries(TABLES)) {
    const nonZero = values.map((v) => `${v} <> 0`).join(' OR ');
    all[table] = await kit.rows(`SELECT ${key}, ${values.join(', ')} FROM ${table} WHERE store_id = $1 AND (${nonZero}) ORDER BY ${key}`, [shop.merchant.storeId]);
  }
  return all;
}
