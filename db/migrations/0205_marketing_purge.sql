-- Spec 18.14 (m27 part A): a purged store (SEC-12) keeps no text anyone typed about a card, a points adjustment or an
-- affiliate, and no card code that could still be read.
CREATE FUNCTION m27a_purge_marketing() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.data_purged_at IS NOT NULL AND OLD.data_purged_at IS NULL THEN
    PERFORM set_config('app.store_id', NEW.id::text, true);
    UPDATE public.gift_cards SET note = '', customer_id = NULL, code_sealed = NULL, mail_state = 'none' WHERE store_id = NEW.id;
    UPDATE public.loyalty_ledger SET reason = '' WHERE store_id = NEW.id AND reason <> '';
    DELETE FROM public.affiliate_carts WHERE store_id = NEW.id;
    UPDATE public.affiliates SET name = '—', phone = '', email = '', enabled = false, page_token_hash = NULL, deleted_at = coalesce(deleted_at, now()) WHERE store_id = NEW.id;
  END IF;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION m27a_purge_marketing() FROM PUBLIC;
CREATE TRIGGER m27a_purge_marketing AFTER UPDATE OF data_purged_at ON stores FOR EACH ROW EXECUTE FUNCTION m27a_purge_marketing();
