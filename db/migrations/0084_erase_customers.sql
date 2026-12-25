-- Spec 18.6 (m23; CUS-6): erasing a shopper reaches the customer too. erase_shopper (migration 0031) keeps
-- what it did (the orders, their addresses, the block list entry, the returns count, the messages) and now also:
--   * the customer of that phone: name, e-mail, notes, tags and consent are cleared, the phone becomes the
--     nameless one (+00000000) and the row is marked erased; the row stays because the orders point at it, and
--     the totals and the invoices stay with them;
--   * the customer's addresses are deleted;
--   * what a discount remembers of the phone (the count of uses of one customer) is deleted, and the phone in
--     the uses is blanked, so a coupon limit cannot be used to find a person again;
--   * the carts that were left with that phone, or with the e-mail of one of the erased orders, are deleted with their lines.
-- The store's deletion (purge_store_data) is extended the same way by a trigger on stores, so that function
-- is left as it is: when the store's `data_purged_at` is set, the same personal data of every customer goes.
CREATE OR REPLACE FUNCTION erase_shopper(p_store uuid, p_phone text) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  affected uuid[];
  emails text[];
  erased integer;
  tail text := right(translate(p_phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), 8);
BEGIN
  IF p_store IS DISTINCT FROM NULLIF(current_setting('app.store_id', true), '')::uuid THEN
    RAISE EXCEPTION 'erase_shopper: not the store of this transaction' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT coalesce(array_agg(id), '{}'), coalesce(array_agg(DISTINCT lower(contact_email)) FILTER (WHERE contact_email <> ''), '{}')
    INTO affected, emails FROM orders WHERE store_id = p_store AND phone = p_phone;
  PERFORM set_config('app.order_erasure', 'on', true);
  UPDATE orders SET phone = '+00000000', contact_name = '—', contact_email = '', placed_ip = '0.0.0.0'
   WHERE store_id = p_store AND id = ANY (affected);
  GET DIAGNOSTICS erased = ROW_COUNT;
  PERFORM set_config('app.order_erasure', 'off', true);
  UPDATE order_addresses SET city = '—', line1 = '—', line2 = '', notes = ''
   WHERE store_id = p_store AND order_id = ANY (affected);
  DELETE FROM order_blocklist WHERE store_id = p_store AND phone = p_phone;
  DELETE FROM order_phone_returns WHERE store_id = p_store AND phone = p_phone;
  DELETE FROM form_submissions
   WHERE store_id = p_store
     AND ((length(tail) = 8 AND right(translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), 8) = tail
           AND phone ~ '[0-9٠-٩۰-۹]')
          OR (email <> '' AND lower(email) = ANY (emails)));
  -- The customer.
  DELETE FROM customer_addresses WHERE store_id = p_store AND customer_id IN
    (SELECT id FROM customers WHERE store_id = p_store AND phone = p_phone AND erased_at IS NULL);
  UPDATE customers
     SET name = '—', email = '', notes = '', tags = '{}', language = 'ar',
         marketing_consent = 'unknown', marketing_consent_at = NULL, marketing_consent_source = NULL,
         phone = '+00000000', erased_at = now(), updated_at = now()
   WHERE store_id = p_store AND phone = p_phone AND erased_at IS NULL;
  -- What the discounts remember of the phone, and the carts that were left with it.
  DELETE FROM discount_customer_uses WHERE store_id = p_store AND phone = p_phone;
  UPDATE discount_uses SET phone = '' WHERE store_id = p_store AND phone = p_phone;
  DELETE FROM carts WHERE store_id = p_store AND (phone = p_phone OR (email IS NOT NULL AND lower(email) = ANY (emails)));
  RETURN erased;
END
$$;
REVOKE ALL ON FUNCTION erase_shopper(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_shopper(uuid, text) TO arabfy_app;

-- The personal data every customer of a store holds, gone when the store's data is purged.
CREATE FUNCTION m23_purge_customers() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.data_purged_at IS NOT NULL AND OLD.data_purged_at IS NULL THEN
    PERFORM set_config('app.store_id', NEW.id::text, true);
    DELETE FROM customer_addresses WHERE store_id = NEW.id;
    UPDATE customers
       SET name = '—', email = '', notes = '', tags = '{}', marketing_consent = 'unknown', marketing_consent_at = NULL,
           marketing_consent_source = NULL, phone = '+00000000', erased_at = coalesce(erased_at, now()), updated_at = now()
     WHERE store_id = NEW.id;
    DELETE FROM discount_customer_uses WHERE store_id = NEW.id;
    UPDATE discount_uses SET phone = '' WHERE store_id = NEW.id AND phone <> '';
    DELETE FROM carts WHERE store_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION m23_purge_customers() FROM PUBLIC;
CREATE TRIGGER m23_purge_customers AFTER UPDATE OF data_purged_at ON stores FOR EACH ROW EXECUTE FUNCTION m23_purge_customers();
