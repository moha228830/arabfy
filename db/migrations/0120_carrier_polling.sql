-- Spec 18.7.1 (m21 part B, CAR-10): the background sweep that asks a carrier about open parcels when the carrier sends no
-- notifications. Runs as arabfy_migrator. Adds only.
--
--   carrier_waybill_at  when the parcel's current waybill was made: the sweep stops 30 days after it
--   carrier_polled_at   when the sweep last claimed the parcel: the claim is ONE conditional update on this column, so two
--                       workers (two instances, two sweeps at once) never ask a carrier about the same parcel in the same wait
--
-- The worker sees, across stores, the few columns of the parcels with a waybill that are not finished, and nothing more.

ALTER TABLE shipments ADD COLUMN carrier_waybill_at timestamptz;
ALTER TABLE shipments ADD COLUMN carrier_polled_at timestamptz;
CREATE INDEX shipments_carrier_poll_idx ON shipments (carrier_polled_at NULLS FIRST, store_id, id) WHERE waybill <> '' AND status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed');

REVOKE SELECT ON shipments FROM arabfy_platform;
GRANT SELECT (store_id, id, order_id, status, carrier_app, waybill, courier_tracking, created_at, carrier_waybill_at, carrier_polled_at) ON shipments TO arabfy_platform;
CREATE POLICY platform_read ON shipments FOR SELECT TO arabfy_platform
  USING (waybill <> '' AND status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivery_failed'));
