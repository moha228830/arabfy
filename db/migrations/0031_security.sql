-- m8 security review (spec 17). Each change here has a test that failed without it (test/security/).
--
-- 1. SEC-10 / G-04: erasing a shopper reached the orders and their addresses, and nothing else. The same person's contact
--    messages and newsletter sign-ups (name, email, phone, the words they wrote) stayed in form_submissions for 12 months.
--    erase_shopper now removes the submissions that are theirs: the phone they gave is the phone they were erased by
--    (compared by its last eight digits, in any digit script), and the email of an order they placed is theirs too.
-- 2. The three SECURITY DEFINER functions of 0026 named `public` in their search path and no more. The temporary schema is
--    searched first for tables unless it is named, and a function that runs as the table's owner must never resolve a
--    table to something its caller made, so it is named, last.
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
  -- What the same person wrote to the shop: a message or a sign-up that names their phone or the email of their order.
  DELETE FROM form_submissions
   WHERE store_id = p_store
     AND ((length(tail) = 8 AND right(translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), 8) = tail
           AND phone ~ '[0-9٠-٩۰-۹]')
          OR (email <> '' AND lower(email) = ANY (emails)));
  RETURN erased;
END
$$;
REVOKE ALL ON FUNCTION erase_shopper(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_shopper(uuid, text) TO arabfy_app;

ALTER FUNCTION set_service_request_status(uuid, text, timestamptz) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION purge_store_data(uuid, timestamptz) SET search_path = pg_catalog, public, pg_temp;
