-- ORD-27: an order keeps what it was placed with. The zone's name and fee and the payment
-- method's name are copied into the order, so renaming a zone changes no old order, and a zone
-- the merchant removes is archived (the row stays) instead of deleted. Adds only: every new
-- column has a default or may be empty, and the version still running ignores them.
ALTER TABLE orders
  ADD COLUMN zone_name_ar text NOT NULL DEFAULT '',
  ADD COLUMN zone_name_en text NOT NULL DEFAULT '',
  ADD COLUMN zone_fee_minor bigint,
  ADD COLUMN payment_method_name_ar text NOT NULL DEFAULT '',
  ADD COLUMN payment_method_name_en text NOT NULL DEFAULT '';
ALTER TABLE orders ADD CONSTRAINT orders_snapshot_check CHECK (
  char_length(zone_name_ar) <= 100 AND char_length(zone_name_en) <= 100 AND char_length(payment_method_name_ar) <= 100
  AND char_length(payment_method_name_en) <= 100 AND (zone_fee_minor IS NULL OR zone_fee_minor >= 0));

ALTER TABLE delivery_zones ADD COLUMN archived_at timestamptz;

-- Once written, the snapshot does not change. An empty one may be filled (the backfill of the next migration).
CREATE FUNCTION orders_guard_snapshot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (OLD.zone_name_ar <> '' AND NEW.zone_name_ar <> OLD.zone_name_ar)
     OR (OLD.zone_name_en <> '' AND NEW.zone_name_en <> OLD.zone_name_en)
     OR (OLD.zone_fee_minor IS NOT NULL AND NEW.zone_fee_minor IS DISTINCT FROM OLD.zone_fee_minor)
     OR (OLD.payment_method_name_ar <> '' AND NEW.payment_method_name_ar <> OLD.payment_method_name_ar)
     OR (OLD.payment_method_name_en <> '' AND NEW.payment_method_name_en <> OLD.payment_method_name_en) THEN
    RAISE EXCEPTION 'orders.immutable: what an order was placed with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_guard_snapshot BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_snapshot();
