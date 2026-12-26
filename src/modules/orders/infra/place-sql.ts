// The statements of placing an order (spec 10.2): the idempotency row, the caps, the
// stock, the number and the insert. Each runs on the order's own transaction.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { DEFAULT_SETTINGS, type OrderSettings, type Who } from '../domain/types.ts';
import type { KeyClaim, OrdersTransaction } from '../application/ports.ts';
import type { QuotedLine } from '../application/checkout.ts';
import { placedOf } from './rows.ts';

/** The add-ons as the order line keeps them (migration 0071): the names and the price differences of that moment. */
function copyOf(line: QuotedLine): readonly object[] {
  return (line.addons ?? []).map((a) => ({ group_ar: a.groupNameAr, group_en: a.groupNameEn, name_ar: a.nameAr, name_en: a.nameEn, delta_minor: a.deltaMinor.toString() }));
}

/** The part of the unit price that the add-ons make. */
function addonsMinor(line: QuotedLine): bigint {
  return (line.addons ?? []).reduce((sum, a) => sum + a.deltaMinor, 0n);
}

type PlaceMethods = Pick<
  OrdersTransaction,
  'currency' | 'settings' | 'saveSettings' | 'claimKey' | 'finishKey' | 'lockShopper' | 'pendingFor' | 'placedTimes' | 'isBlocked' | 'phoneReturns' | 'reserve' | 'release' | 'nextNumber' | 'insertOrder'
>;

interface SettingsRow {
  readonly confirm_timeout_hours: number;
  readonly line_quantity_cap: number;
  readonly auto_confirm: boolean;
  readonly manual_payment_instructions: string;
  readonly manual_payment_instructions_en: string;
  readonly whatsapp_button: boolean;
  readonly whatsapp_number: string;
}

function settingsOf(row: SettingsRow | undefined): OrderSettings {
  if (row === undefined) return DEFAULT_SETTINGS;
  return {
    confirmTimeoutHours: row.confirm_timeout_hours,
    lineQuantityCap: row.line_quantity_cap,
    autoConfirm: row.auto_confirm,
    manualPaymentInstructions: row.manual_payment_instructions,
    manualPaymentInstructionsEn: row.manual_payment_instructions_en,
    whatsappButton: row.whatsapp_button,
    whatsappNumber: row.whatsapp_number,
  };
}

export function placeMethods(tx: Tx, storeId: string, who: Who, at: Date): PlaceMethods {
  async function readSettings(): Promise<OrderSettings> {
    const r = await sql<SettingsRow>`
      SELECT confirm_timeout_hours, line_quantity_cap, auto_confirm, manual_payment_instructions, manual_payment_instructions_en, whatsapp_button, whatsapp_number
        FROM order_settings WHERE store_id = ${storeId}`.execute(tx);
    return settingsOf(r.rows[0]);
  }

  return {
    async currency(): Promise<CurrencyCode> {
      const r = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
      const currency = r.rows[0]?.currency ?? '';
      if (!isCurrencyCode(currency)) throw new AppError('internal', 'orders.unreadable_row', { details: { what: 'currency' } });
      return currency;
    },

    settings: readSettings,

    async saveSettings(patch) {
      const next = { ...(await readSettings()), ...patch };
      await sql`
        INSERT INTO order_settings (store_id, confirm_timeout_hours, line_quantity_cap, auto_confirm, manual_payment_instructions, manual_payment_instructions_en, whatsapp_button, whatsapp_number, updated_at)
        VALUES (${storeId}, ${next.confirmTimeoutHours}, ${next.lineQuantityCap}, ${next.autoConfirm}, ${next.manualPaymentInstructions}, ${next.manualPaymentInstructionsEn}, ${next.whatsappButton}, ${next.whatsappNumber}, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET
          confirm_timeout_hours = EXCLUDED.confirm_timeout_hours, line_quantity_cap = EXCLUDED.line_quantity_cap, auto_confirm = EXCLUDED.auto_confirm,
          manual_payment_instructions = EXCLUDED.manual_payment_instructions, manual_payment_instructions_en = EXCLUDED.manual_payment_instructions_en, whatsapp_button = EXCLUDED.whatsapp_button,
          whatsapp_number = EXCLUDED.whatsapp_number, updated_at = EXCLUDED.updated_at`.execute(tx);
      return next;
    },

    // The row is inserted first. A second request with the same key meets the unique key and WAITS here until the first
    // commits (then it reads the answer) or rolls back (then it inserts and does the work itself).
    async claimKey(input): Promise<KeyClaim> {
      await sql`
        DELETE FROM order_idempotency
         WHERE store_id = ${storeId} AND checkout_session = ${input.session} AND idem_key = ${input.key} AND expires_at <= ${at}::timestamptz`.execute(tx);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const inserted = await sql`
          INSERT INTO order_idempotency (store_id, checkout_session, idem_key, request_hash, created_at, expires_at)
          VALUES (${storeId}, ${input.session}, ${input.key}, ${input.hash}, ${at}::timestamptz, ${input.expiresAt}::timestamptz)
          ON CONFLICT (store_id, checkout_session, idem_key) DO NOTHING
          RETURNING idem_key`.execute(tx);
        if (inserted.rows.length > 0) return { kind: 'fresh' };
        const found = await sql<{ request_hash: string; response: unknown }>`
          SELECT request_hash, response FROM order_idempotency
           WHERE store_id = ${storeId} AND checkout_session = ${input.session} AND idem_key = ${input.key}`.execute(tx);
        const row = found.rows[0];
        if (row === undefined) continue;
        if (row.request_hash !== input.hash) return { kind: 'mismatch' };
        return { kind: 'replay', response: placedOf(row.response) };
      }
      throw new AppError('conflict', 'orders.idempotency_busy');
    },

    async finishKey(session, key, orderId, response) {
      await sql`
        UPDATE order_idempotency SET response = ${JSON.stringify(response)}::jsonb, order_id = ${orderId}
         WHERE store_id = ${storeId} AND checkout_session = ${session} AND idem_key = ${key}`.execute(tx);
    },

    // Phone first, address second, always in that order, so two orders cannot wait on each other.
    async lockShopper(phone, ip) {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${storeId}:phone:${phone}`}, 0))`.execute(tx);
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${storeId}:ip:${ip}`}, 0))`.execute(tx);
    },

    async pendingFor(phone) {
      const r = await sql<{ n: string }>`SELECT count(*) AS n FROM orders WHERE store_id = ${storeId} AND phone = ${phone} AND status = 'pending_confirmation'`.execute(tx);
      return Number(r.rows[0]?.n ?? 0);
    },

    async placedTimes(ip, phone, since) {
      const r =
        phone === undefined
          ? await sql<{ created_at: Date }>`SELECT created_at FROM orders WHERE store_id = ${storeId} AND placed_ip = ${ip} AND created_at > ${since}::timestamptz ORDER BY created_at`.execute(tx)
          : await sql<{ created_at: Date }>`SELECT created_at FROM orders WHERE store_id = ${storeId} AND placed_ip = ${ip} AND phone = ${phone} AND created_at > ${since}::timestamptz ORDER BY created_at`.execute(tx);
      return r.rows.map((row) => row.created_at);
    },

    async isBlocked(phone) {
      const r = await sql`SELECT 1 FROM order_blocklist WHERE store_id = ${storeId} AND phone = ${phone}`.execute(tx);
      return r.rows.length > 0;
    },

    async phoneReturns(phone) {
      const r = await sql<{ returns: number }>`SELECT returns FROM order_phone_returns WHERE store_id = ${storeId} AND phone = ${phone}`.execute(tx);
      return r.rows[0]?.returns ?? 0;
    },

    // The catalog's function: one atomic statement per variant, the variants locked in the order of their id.
    async reserve(input) {
      await sql`
        SELECT * FROM stock_reserve(${input.orderId}::uuid, NULL::uuid, ${[...input.variantIds]}::uuid[], ${[...input.quantities]}::integer[],
                                    ${who.kind}, ${who.id}, ${at}::timestamptz)`.execute(tx);
    },

    async release(orderId, by) {
      await sql`SELECT * FROM stock_release(${orderId}::uuid, ${by.kind}, ${by.id}, ${at}::timestamptz)`.execute(tx);
    },

    // The counter row is locked until this transaction ends: the numbers are taken one at a time, last of all the locks.
    async nextNumber() {
      const r = await sql<{ last_number: string }>`
        INSERT INTO order_counters (store_id, last_number) VALUES (${storeId}, 1001)
        ON CONFLICT (store_id) DO UPDATE SET last_number = order_counters.last_number + 1
        RETURNING last_number`.execute(tx);
      return Number(r.rows[0]?.last_number);
    },

    async insertOrder(order) {
      const q = order.quote;
      const d = q.delivery;
      const tax = q.tax;
      const linesTax = (tax?.lines ?? []).reduce((sum, l) => sum + l.taxMinor, 0n);
      await sql`
        INSERT INTO orders (store_id, id, number, channel, status, fulfilment_status, payment_status, payment_method, delivery_attempts, currency,
                            subtotal_minor, discount_minor, delivery_minor, cod_fee_minor, total_minor, zone_id, zone_name_ar, zone_name_en, zone_fee_minor,
                            payment_method_name_ar, payment_method_name_en, coupon_id, phone, contact_name, contact_email, language, placed_ip, tracking_token, confirm_deadline, version, created_at, updated_at,
                            delivery_method_id, delivery_method_name_ar, delivery_method_name_en, delivery_rate_kind, fulfilment_mode, pickup_location_id, pickup_name_ar, pickup_name_en, pickup_address,
                            slot_id, slot_date, slot_starts, slot_ends,
                            tax_registered, tax_rate, tax_inclusive, tax_lines_minor, tax_delivery_minor, tax_cod_fee_minor, tax_minor, tax_added_minor, tax_country, tax_number,
                            seller_name_ar, seller_name_en, seller_address_ar, seller_address_en)
        VALUES (${storeId}, ${order.id}, ${order.number}, ${order.channel}, 'pending_confirmation', 'unfulfilled', 'pending', ${order.paymentMethod}, 0, ${q.currency},
                ${q.subtotalMinor.toString()}, ${q.discountMinor.toString()}, ${q.deliveryMinor.toString()}, ${q.codFeeMinor.toString()}, ${q.totalMinor.toString()},
                ${q.zoneId === '' ? null : q.zoneId}::uuid, ${q.zoneNameAr}, ${q.zoneNameEn}, ${q.zoneFeeMinor.toString()}, ${order.paymentMethodName.ar}, ${order.paymentMethodName.en}, ${q.couponId}, ${order.phone}, ${order.name}, ${order.email}, ${order.language}, ${order.ip}, ${order.trackingToken},
                ${order.confirmDeadline}::timestamptz, 1, ${at}::timestamptz, ${at}::timestamptz,
                ${d?.methodId ?? null}::uuid, ${d?.methodNameAr ?? ''}, ${d?.methodNameEn ?? ''}, ${d?.rateKind ?? 'fixed'}, ${d?.mode ?? 'delivery'}, ${d?.pickup?.locationId ?? null}::uuid,
                ${d?.pickup?.nameAr ?? ''}, ${d?.pickup?.nameEn ?? ''}, ${d?.pickup?.address ?? ''},
                ${d?.slot?.id ?? null}::uuid, ${d?.slot?.date ?? null}::date, ${d?.slot?.starts ?? null}::time, ${d?.slot?.ends ?? null}::time,
                ${tax !== undefined}, ${tax?.rate ?? '0'}, ${tax?.inclusive ?? true}, ${linesTax.toString()}, ${(tax?.deliveryTaxMinor ?? 0n).toString()}, ${(tax?.codFeeTaxMinor ?? 0n).toString()}, ${(tax?.taxMinor ?? 0n).toString()}, ${(tax?.taxAddedMinor ?? 0n).toString()}, ${tax?.seller.country ?? ''}, ${tax?.seller.taxNumber ?? ''},
                ${tax?.seller.nameAr ?? ''}, ${tax?.seller.nameEn ?? ''}, ${tax?.seller.addressAr ?? ''}, ${tax?.seller.addressEn ?? ''})`.execute(tx);
      for (const [index, line] of q.lines.entries()) {
        await sql`
          INSERT INTO order_lines (store_id, id, order_id, position, variant_id, product_id, quantity, unit_price_minor, line_total_minor,
                                   title_ar, title_en, variant_title_ar, variant_title_en, sku, addons, addons_minor, note, unit_ar, unit_en, discount_share_minor, taxable_minor, tax_minor, tax_exempt)
          VALUES (${storeId}, ${order.lineIds[index] ?? ''}, ${order.id}, ${index}, ${line.variantId}, ${line.productId}, ${line.quantity},
                  ${line.unitPriceMinor.toString()}, ${line.lineTotalMinor.toString()}, ${line.titleAr}, ${line.titleEn}, ${line.variantTitleAr},
                  ${line.variantTitleEn}, ${line.sku}, ${JSON.stringify(copyOf(line))}::jsonb, ${addonsMinor(line).toString()}::bigint, ${line.note ?? ''}, ${line.unitAr ?? ''}, ${line.unitEn ?? ''},
                  ${(tax?.lines[index]?.discountShareMinor ?? 0n).toString()}, ${(tax?.lines[index]?.taxableMinor ?? 0n).toString()}, ${(tax?.lines[index]?.taxMinor ?? 0n).toString()}, ${tax?.lines[index]?.exempt ?? false})`.execute(tx);
      }
      await sql`
        INSERT INTO order_addresses (store_id, order_id, city, line1, line2, notes)
        VALUES (${storeId}, ${order.id}, ${order.address.city}, ${order.address.line1}, ${order.address.line2 ?? ''}, ${order.address.notes ?? ''})`.execute(tx);
    },
  };
}
