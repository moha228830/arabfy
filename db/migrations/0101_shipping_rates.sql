-- Spec 18.7 (m21, SHP-1 to SHP-3): shipping rates. Runs as arabfy_migrator. Backward-compatible by construction
-- (spec section 6): it only adds tables and columns. Nothing existing changes: a zone keeps its own fee and free
-- threshold and stays the zone's default method, so every zone gives the fee it always gave.
--
--   delivery_methods        more methods of a zone, each of one rate kind: fixed, by weight, or by order value
--   delivery_method_bands   the bands of a weight or value method: inclusive upper bound, open at the top when NULL
--   delivery_zone_areas     where a zone reaches: a country, and optionally a region and a city of it
--   orders (columns)        the method the order was placed with: its name, its rate kind, copied once and never changed

CREATE TABLE delivery_methods (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  zone_id uuid NOT NULL,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  kind text NOT NULL,
  fee_amount bigint,
  free_threshold bigint,
  active boolean NOT NULL DEFAULT true,
  position smallint NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, zone_id) REFERENCES delivery_zones (store_id, id),
  CONSTRAINT delivery_methods_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT delivery_methods_name_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100),
  CONSTRAINT delivery_methods_kind_check CHECK (kind IN ('fixed', 'weight', 'value')),
  CONSTRAINT delivery_methods_fee_check CHECK ((kind = 'fixed') = (fee_amount IS NOT NULL) AND (fee_amount IS NULL OR fee_amount >= 0)),
  CONSTRAINT delivery_methods_threshold_check CHECK (free_threshold IS NULL OR free_threshold >= 0)
);
CREATE INDEX delivery_methods_zone_idx ON delivery_methods (store_id, zone_id, position, id) WHERE archived_at IS NULL;

CREATE TABLE delivery_method_bands (
  store_id uuid NOT NULL REFERENCES stores (id),
  method_id uuid NOT NULL,
  position smallint NOT NULL,
  up_to bigint,
  fee_amount bigint NOT NULL,
  PRIMARY KEY (store_id, method_id, position),
  FOREIGN KEY (store_id, method_id) REFERENCES delivery_methods (store_id, id) ON DELETE CASCADE,
  CONSTRAINT delivery_method_bands_check CHECK (position >= 0 AND (up_to IS NULL OR up_to > 0) AND fee_amount >= 0)
);

CREATE TABLE delivery_zone_areas (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  zone_id uuid NOT NULL,
  country text NOT NULL,
  region text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, zone_id) REFERENCES delivery_zones (store_id, id),
  CONSTRAINT delivery_zone_areas_check CHECK (btrim(country) <> '' AND char_length(country) <= 80 AND char_length(region) <= 80 AND char_length(city) <= 80)
);
CREATE INDEX delivery_zone_areas_zone_idx ON delivery_zone_areas (store_id, zone_id);

ALTER TABLE delivery_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON delivery_methods
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE delivery_method_bands ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_method_bands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON delivery_method_bands
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE delivery_zone_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_zone_areas FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON delivery_zone_areas
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The order keeps the method it was placed with (the zone's own default method has no id and the name of the zone).
ALTER TABLE orders
  ADD COLUMN delivery_method_id uuid,
  ADD COLUMN delivery_method_name_ar text NOT NULL DEFAULT '',
  ADD COLUMN delivery_method_name_en text NOT NULL DEFAULT '',
  ADD COLUMN delivery_rate_kind text NOT NULL DEFAULT 'fixed';
ALTER TABLE orders ADD CONSTRAINT orders_delivery_method_check CHECK (
  delivery_rate_kind IN ('fixed', 'weight', 'value', 'pickup') AND char_length(delivery_method_name_ar) <= 100 AND char_length(delivery_method_name_en) <= 100);

-- Once placed, what the order was placed with does not change (the same rule as the zone's own copy, 0054).
CREATE FUNCTION orders_guard_delivery_snapshot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.delivery_method_id IS DISTINCT FROM OLD.delivery_method_id OR NEW.delivery_method_name_ar <> OLD.delivery_method_name_ar
     OR NEW.delivery_method_name_en <> OLD.delivery_method_name_en OR NEW.delivery_rate_kind <> OLD.delivery_rate_kind THEN
    RAISE EXCEPTION 'orders.immutable: what an order was placed with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_guard_delivery_snapshot BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_delivery_snapshot();
