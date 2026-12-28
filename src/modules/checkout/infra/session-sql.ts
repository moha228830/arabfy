// The checkout sessions on Postgres (migration 0019). The shop's name, currency and manual payment
// instructions and the published theme's settings are read from the profile and the order settings the way the pricing reads the
// catalog (hold-sql.ts): the other modules' public surface has no read for a shopper without an actor.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { SessionData, SessionLine, SessionRecord } from '../application/session-ports.ts';

interface SessionRow {
  readonly id: string;
  readonly cart_id: string | null;
  readonly form_key: string;
  readonly lines: unknown;
  readonly expires_at: Date;
  readonly consumed_at: Date | null;
  readonly consumed_key: string | null;
}

function linesOf(value: unknown): readonly SessionLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const get = (key: string): unknown => (typeof item === 'object' && item !== null ? Reflect.get(item, key) : undefined);
    const variantId = get('variantId');
    const quantity = get('quantity');
    if (typeof variantId !== 'string' || typeof quantity !== 'number') return [];
    const ids = get('addonOptionIds');
    const note = get('note');
    const ceiling = get('ceiling');
    return [
      {
        variantId,
        quantity,
        ...(Array.isArray(ids) && ids.length > 0 ? { addonOptionIds: ids.filter((id): id is string => typeof id === 'string') } : {}),
        ...(typeof note === 'string' && note !== '' ? { note } : {}),
        ...(typeof ceiling === 'number' ? { ceiling } : {}),
      },
    ];
  });
}

export function sessionMethods(tx: Tx, storeId: string): SessionData {
  return {
    async deleteOpenSessions(cartId) {
      await sql`DELETE FROM checkout_sessions WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid AND consumed_at IS NULL`.execute(tx);
    },

    async insertSession({ id, cartId, tokenHash, formKey, lines, at, expiresAt }) {
      await sql`
        INSERT INTO checkout_sessions (store_id, id, cart_id, token_hash, form_key, lines, created_at, expires_at)
        VALUES (${storeId}, ${id}::uuid, ${cartId}::uuid, ${tokenHash}, ${formKey}, ${JSON.stringify(lines)}::jsonb, ${at}::timestamptz, ${expiresAt}::timestamptz)`.execute(tx);
    },

    async lockSession(tokenHash) {
      const r = await sql<SessionRow>`
        SELECT id, cart_id, form_key, lines, expires_at, consumed_at, consumed_key
          FROM checkout_sessions WHERE store_id = ${storeId} AND token_hash = ${tokenHash} FOR UPDATE`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      const record: SessionRecord = { id: row.id, cartId: row.cart_id, formKey: row.form_key, lines: linesOf(row.lines), expiresAt: row.expires_at, consumedAt: row.consumed_at, consumedKey: row.consumed_key };
      return record;
    },

    async recordMarketingConsent(orderId, at) {
      await sql`
        UPDATE customers c SET marketing_consent = 'yes', marketing_consent_source = 'checkout', marketing_consent_at = ${at}, updated_at = ${at}
          FROM orders o
         WHERE o.store_id = ${storeId} AND o.id = ${orderId} AND c.store_id = o.store_id AND c.id = o.customer_id AND c.erased_at IS NULL AND c.marketing_consent <> 'yes'`.execute(tx);
    },
    async consumeSession(id, key, at) {
      await sql`UPDATE checkout_sessions SET consumed_at = ${at}::timestamptz, consumed_key = ${key} WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
    },

    async attributeOrder(cartId) {
      await sql`SELECT set_config('app.traffic_cart', ${cartId ?? ''}, true)`.execute(tx);
    },

    async clearCart(cartId) {
      await sql`DELETE FROM cart_lines WHERE store_id = ${storeId} AND cart_id = ${cartId}::uuid`.execute(tx);
    },

    async deleteExpiredSessions(before) {
      const r = await sql`DELETE FROM checkout_sessions WHERE store_id = ${storeId} AND expires_at < ${before}::timestamptz RETURNING id`.execute(tx);
      return r.rows.length;
    },

    async themeSettings() {
      const r = await sql<{ content: string }>`
        SELECT f.content FROM theme_files f JOIN theme_versions v ON v.store_id = f.store_id AND v.id = f.version_id
         WHERE f.store_id = ${storeId} AND v.status = 'published' AND f.path = 'config/settings_data.json'`.execute(tx);
      return r.rows[0]?.content;
    },

    async storePaused() {
      const r = await sql<{ paused: boolean }>`SELECT paused_at IS NOT NULL AS paused FROM current_store()`.execute(tx);
      return r.rows[0]?.paused === true;
    },

    async shopFacts() {
      const profile = await sql<{ name_ar: string; name_en: string; currency: string; whatsapp: string | null }>`SELECT name_ar, name_en, currency, whatsapp FROM store_profile WHERE store_id = ${storeId}`.execute(tx);
      const settings = await sql<{ manual_payment_instructions: string; manual_payment_instructions_en: string; whatsapp_number: string }>`SELECT manual_payment_instructions, manual_payment_instructions_en, whatsapp_number FROM order_settings WHERE store_id = ${storeId}`.execute(tx);
      return {
        nameAr: profile.rows[0]?.name_ar ?? '',
        nameEn: profile.rows[0]?.name_en ?? '',
        currency: profile.rows[0]?.currency,
        manualInstructionsAr: settings.rows[0]?.manual_payment_instructions ?? '',
        manualInstructionsEn: settings.rows[0]?.manual_payment_instructions_en ?? '',
        // The number the order settings name, else the one the store's profile shows in its footer: a merchant who filled only the profile has a number.
        whatsappNumber: (settings.rows[0]?.whatsapp_number ?? '') || (profile.rows[0]?.whatsapp ?? ''),
      };
    },
  };
}
