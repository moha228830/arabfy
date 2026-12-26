-- Spec 18.7 (m21, SHP-8, SHP-9): store pickup and booked slots. Runs as arabfy_migrator. Adds only.
--
--   pickup_locations   where a shopper may collect an order; `pickup_hours` holds one opening window per weekday (0 = Sunday)
--   delivery_slots     a day and a time window with a capacity, for delivery or for one pickup location
--   slot_bookings      one row per order that holds a slot; released once when the order ends before it is delivered
--   orders (columns)   what the order was placed with: delivery or pickup, the location and the slot, copied and never changed
-- A slot is never booked above its capacity: the CHECK holds for every writer, and the application books with one
-- conditional UPDATE (booked < capacity), so two checkouts at once cannot both take the last place.

CREATE TABLE pickup_locations (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT pickup_locations_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT pickup_locations_length_check CHECK (char_length(name_ar) <= 100 AND char_length(name_en) <= 100 AND char_length(address) <= 300 AND char_length(phone) <= 30)
);

CREATE TABLE pickup_hours (
  store_id uuid NOT NULL REFERENCES stores (id),
  location_id uuid NOT NULL,
  weekday smallint NOT NULL,
  opens time NOT NULL,
  closes time NOT NULL,
  PRIMARY KEY (store_id, location_id, weekday),
  FOREIGN KEY (store_id, location_id) REFERENCES pickup_locations (store_id, id) ON DELETE CASCADE,
  CONSTRAINT pickup_hours_check CHECK (weekday BETWEEN 0 AND 6 AND closes > opens)
);

CREATE TABLE delivery_slots (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  kind text NOT NULL,
  location_id uuid,
  slot_date date NOT NULL,
  starts time NOT NULL,
  ends time NOT NULL,
  capacity integer NOT NULL,
  booked integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, location_id) REFERENCES pickup_locations (store_id, id),
  CONSTRAINT delivery_slots_kind_check CHECK (kind IN ('delivery', 'pickup') AND (kind = 'pickup') = (location_id IS NOT NULL)),
  CONSTRAINT delivery_slots_window_check CHECK (ends > starts),
  CONSTRAINT delivery_slots_capacity_check CHECK (capacity BETWEEN 1 AND 10000 AND booked >= 0 AND booked <= capacity)
);
CREATE UNIQUE INDEX delivery_slots_window_key ON delivery_slots (store_id, kind, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid), slot_date, starts);
CREATE INDEX delivery_slots_day_idx ON delivery_slots (store_id, slot_date, kind) WHERE active;

CREATE TABLE slot_bookings (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  slot_id uuid NOT NULL,
  booked_at timestamptz NOT NULL,
  released_at timestamptz,
  PRIMARY KEY (store_id, order_id),
  FOREIGN KEY (store_id, slot_id) REFERENCES delivery_slots (store_id, id)
);
CREATE INDEX slot_bookings_slot_idx ON slot_bookings (store_id, slot_id) WHERE released_at IS NULL;

ALTER TABLE pickup_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pickup_locations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pickup_locations
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE pickup_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE pickup_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pickup_hours
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE delivery_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_slots FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON delivery_slots
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE slot_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE slot_bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON slot_bookings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE ON slot_bookings FROM arabfy_app;

ALTER TABLE orders
  ADD COLUMN fulfilment_mode text NOT NULL DEFAULT 'delivery',
  ADD COLUMN pickup_location_id uuid,
  ADD COLUMN pickup_name_ar text NOT NULL DEFAULT '',
  ADD COLUMN pickup_name_en text NOT NULL DEFAULT '',
  ADD COLUMN pickup_address text NOT NULL DEFAULT '',
  ADD COLUMN slot_id uuid,
  ADD COLUMN slot_date date,
  ADD COLUMN slot_starts time,
  ADD COLUMN slot_ends time;
ALTER TABLE orders ADD CONSTRAINT orders_fulfilment_mode_check CHECK (
  fulfilment_mode IN ('delivery', 'pickup') AND (fulfilment_mode = 'pickup' OR pickup_location_id IS NULL)
  AND (slot_id IS NULL) = (slot_date IS NULL) AND (slot_id IS NULL) = (slot_starts IS NULL) AND (slot_id IS NULL) = (slot_ends IS NULL)
  AND char_length(pickup_name_ar) <= 100 AND char_length(pickup_name_en) <= 100 AND char_length(pickup_address) <= 300);

CREATE FUNCTION orders_guard_pickup_snapshot() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.fulfilment_mode <> OLD.fulfilment_mode OR NEW.pickup_location_id IS DISTINCT FROM OLD.pickup_location_id
     OR NEW.pickup_name_ar <> OLD.pickup_name_ar OR NEW.pickup_name_en <> OLD.pickup_name_en OR NEW.pickup_address <> OLD.pickup_address
     OR NEW.slot_id IS DISTINCT FROM OLD.slot_id OR NEW.slot_date IS DISTINCT FROM OLD.slot_date
     OR NEW.slot_starts IS DISTINCT FROM OLD.slot_starts OR NEW.slot_ends IS DISTINCT FROM OLD.slot_ends THEN
    RAISE EXCEPTION 'orders.immutable: what an order was placed with does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER orders_guard_pickup_snapshot BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION orders_guard_pickup_snapshot();
