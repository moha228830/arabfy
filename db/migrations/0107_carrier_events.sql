-- Spec 18.7 (m21, SHP-10, SHP-11): what a carrier told us about a parcel, written once. The carrier reports a fact (picked up,
-- delivered, failed, cash collected); the base decides whether the parcel's table allows it, and the outcome is kept here: the same
-- notification again finds its row and does nothing. Runs as arabfy_migrator. Adds only.

CREATE TABLE shipment_carrier_events (
  store_id uuid NOT NULL REFERENCES stores (id),
  carrier_app text NOT NULL,
  event_id text NOT NULL,
  shipment_id uuid,
  fact text NOT NULL,
  outcome text NOT NULL,
  detail text NOT NULL DEFAULT '',
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, carrier_app, event_id),
  CONSTRAINT shipment_carrier_events_fact_check CHECK (fact IN ('picked_up', 'out_for_delivery', 'delivered', 'failed', 'returned', 'cash_collected')),
  CONSTRAINT shipment_carrier_events_outcome_check CHECK (outcome IN ('applied', 'ignored', 'refused')),
  CONSTRAINT shipment_carrier_events_text_check CHECK (char_length(event_id) BETWEEN 1 AND 200 AND char_length(detail) <= 200)
);
ALTER TABLE shipment_carrier_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_carrier_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON shipment_carrier_events USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE ON shipment_carrier_events FROM arabfy_app;
