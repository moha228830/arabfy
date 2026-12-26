-- Spec 18.7.1 (m21 part B, CAR-12): what a carrier owes the merchant for the cash it collected on delivery, recorded by the merchant by
-- hand (Bosta and Aramex document no settlement interface). Runs as arabfy_migrator. Adds only.
--
--   carrier_settlements         one payment from a carrier: amount, date, the carrier's own reference
--   carrier_settlement_parcels  which parcels it paid for, and the cash each had collected when it was recorded
--
-- The database says what no code may get around:
--   * a parcel is settled ONCE (a unique key on the parcel);
--   * a parcel is settled only when it is delivered, its cash is collected, and it is the settling carrier's;
--   * what is settled for the parcels of one order never exceeds that order's total;
--   * a settlement never exceeds the cash of its parcels (checked at the end of the transaction, after the parcels are written).
-- Both tables are written once: nobody updates or deletes a row.

CREATE TABLE carrier_settlements (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  carrier_app text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  settled_on date NOT NULL,
  reference text NOT NULL DEFAULT '',
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT carrier_settlements_amount_check CHECK (amount_minor > 0),
  CONSTRAINT carrier_settlements_text_check CHECK (char_length(carrier_app) BETWEEN 1 AND 60 AND char_length(reference) <= 120 AND char_length(recorded_by) <= 80 AND currency ~ '^[A-Z]{3}$')
);
CREATE INDEX carrier_settlements_idx ON carrier_settlements (store_id, carrier_app, settled_on DESC);

CREATE TABLE carrier_settlement_parcels (
  store_id uuid NOT NULL REFERENCES stores (id),
  settlement_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  collected_minor bigint NOT NULL,
  PRIMARY KEY (store_id, settlement_id, shipment_id),
  CONSTRAINT carrier_settlement_parcel_once UNIQUE (store_id, shipment_id),
  FOREIGN KEY (store_id, settlement_id) REFERENCES carrier_settlements (store_id, id),
  FOREIGN KEY (store_id, shipment_id) REFERENCES shipments (store_id, id),
  CONSTRAINT carrier_settlement_parcels_amount_check CHECK (collected_minor > 0)
);

ALTER TABLE carrier_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_settlements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON carrier_settlements USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE carrier_settlement_parcels ENABLE ROW LEVEL SECURITY;
ALTER TABLE carrier_settlement_parcels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON carrier_settlement_parcels USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE ON carrier_settlements, carrier_settlement_parcels FROM arabfy_app;

-- A parcel joins a settlement only when it is the carrier's, delivered, cash collected, and the order's settled sum stays within its total.
CREATE FUNCTION carrier_settlement_parcel_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  parcel public.shipments%ROWTYPE;
  settlement public.carrier_settlements%ROWTYPE;
  order_total bigint;
  settled bigint;
BEGIN
  SELECT * INTO settlement FROM public.carrier_settlements WHERE store_id = NEW.store_id AND id = NEW.settlement_id;
  SELECT * INTO parcel FROM public.shipments WHERE store_id = NEW.store_id AND id = NEW.shipment_id;
  IF parcel.id IS NULL OR parcel.status <> 'delivered' OR NOT parcel.cash_collected OR parcel.carrier_app <> settlement.carrier_app THEN
    RAISE EXCEPTION 'orders.settlement_parcel_invalid: the parcel is not one this carrier collected cash for';
  END IF;
  SELECT total_minor INTO order_total FROM public.orders WHERE store_id = NEW.store_id AND id = parcel.order_id;
  SELECT coalesce(sum(p.collected_minor), 0) INTO settled
    FROM public.carrier_settlement_parcels p JOIN public.shipments s ON s.store_id = p.store_id AND s.id = p.shipment_id
   WHERE p.store_id = NEW.store_id AND s.order_id = parcel.order_id;
  IF settled + NEW.collected_minor > order_total THEN
    RAISE EXCEPTION 'orders.settlement_exceeds: more than the order collected';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER carrier_settlement_parcel_guard BEFORE INSERT ON carrier_settlement_parcels FOR EACH ROW EXECUTE FUNCTION carrier_settlement_parcel_guard();

-- A settlement never exceeds the cash of its parcels, and has parcels. Deferred: the parcels are written after the settlement row.
CREATE FUNCTION carrier_settlement_total_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  collected bigint;
BEGIN
  SELECT coalesce(sum(collected_minor), 0) INTO collected FROM public.carrier_settlement_parcels WHERE store_id = NEW.store_id AND settlement_id = NEW.id;
  IF NEW.amount_minor > collected THEN
    RAISE EXCEPTION 'orders.settlement_exceeds: more than the parcels collected';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER carrier_settlement_total_guard AFTER INSERT ON carrier_settlements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION carrier_settlement_total_guard();
