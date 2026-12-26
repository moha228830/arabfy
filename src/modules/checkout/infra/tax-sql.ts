// What pricing reads of a store's tax (spec 18.8): the settings row and the products it exempts. Both belong to the tax
// module; checkout only reads them, on the transaction it is given, as it reads the store's other settings.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { defaultSettings, setupOf, type TaxCountry, type TaxSettings } from '../../tax/index.ts';
import type { TaxFacts } from '../application/ports.ts';

interface SettingsRow {
  readonly currency: string;
  readonly registered: boolean;
  readonly country: string | null;
  readonly tax_number: string;
  readonly rate: string;
  readonly prices_include_tax: boolean;
  readonly tax_shipping: boolean;
  readonly tax_cod_fee: boolean;
  readonly seller_name_ar: string;
  readonly seller_name_en: string;
  readonly seller_address_ar: string;
  readonly seller_address_en: string;
}

function countryOf(value: string | null): TaxCountry | null {
  return value === 'SA' || value === 'EG' ? value : null;
}

export async function taxFacts(tx: Tx, storeId: string, productIds: readonly string[]): Promise<TaxFacts> {
  const r = await sql<SettingsRow>`
    SELECT s.currency, t.registered, t.country, t.tax_number, t.rate, t.prices_include_tax, t.tax_shipping, t.tax_cod_fee,
           t.seller_name_ar, t.seller_name_en, t.seller_address_ar, t.seller_address_en
      FROM store_tax_settings t JOIN current_store() s ON true
     WHERE t.store_id = ${storeId} AND t.registered`.execute(tx);
  const row = r.rows[0];
  if (row === undefined) return { setup: undefined, exemptProductIds: new Set() };
  const settings: TaxSettings = {
    ...defaultSettings(row.currency),
    registered: row.registered,
    country: countryOf(row.country),
    taxNumber: row.tax_number,
    rate: row.rate,
    pricesIncludeTax: row.prices_include_tax,
    taxShipping: row.tax_shipping,
    taxCodFee: row.tax_cod_fee,
    sellerNameAr: row.seller_name_ar,
    sellerNameEn: row.seller_name_en,
    sellerAddressAr: row.seller_address_ar,
    sellerAddressEn: row.seller_address_en,
  };
  if (productIds.length === 0) return { setup: setupOf(settings), exemptProductIds: new Set() };
  const exempt = await sql<{ product_id: string }>`
    SELECT product_id FROM product_tax_classes WHERE store_id = ${storeId} AND tax_class = 'exempt' AND product_id = ANY(${[...productIds]}::uuid[])`.execute(tx);
  return { setup: setupOf(settings), exemptProductIds: new Set(exempt.rows.map((e) => e.product_id)) };
}
