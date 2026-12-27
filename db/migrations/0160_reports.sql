-- Spec 18.10 (m25 part A, RPT-1 to RPT-12): the report aggregates. Runs as arabfy_migrator. Adds only.
--
--   report_hours / report_method_hours / report_carrier_hours / report_tax_hours   buckets of one UTC hour per store
--   report_items         products, variants, collections, discounts and customers, by the store's local day (many keys)
--   report_order_facts   what each order has contributed to the tables above, so that a change applies only its difference
--   report_state         the backfill of a store: the version of the definition and how far it got
--
-- report_facts_of is THE definition of what an order adds to the reports; report_apply writes the difference between what it says
-- now and what the order added before, so a redelivery adds nothing and the order of events does not matter. Money is bigint minor units.

CREATE TABLE report_hours (
  store_id uuid NOT NULL REFERENCES stores (id),
  bucket timestamptz NOT NULL,
  orders bigint NOT NULL DEFAULT 0,
  cancelled bigint NOT NULL DEFAULT 0,
  gross bigint NOT NULL DEFAULT 0,
  discounts bigint NOT NULL DEFAULT 0,
  shipping bigint NOT NULL DEFAULT 0,
  cod_fees bigint NOT NULL DEFAULT 0,
  tax bigint NOT NULL DEFAULT 0,
  total bigint NOT NULL DEFAULT 0,
  goods_refunded bigint NOT NULL DEFAULT 0,
  refunded bigint NOT NULL DEFAULT 0,
  refunds bigint NOT NULL DEFAULT 0,
  returns bigint NOT NULL DEFAULT 0,
  returned_minor bigint NOT NULL DEFAULT 0,
  returned_orders bigint NOT NULL DEFAULT 0,
  new_orders bigint NOT NULL DEFAULT 0,
  returning_orders bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, bucket)
);

CREATE TABLE report_method_hours (
  store_id uuid NOT NULL REFERENCES stores (id),
  bucket timestamptz NOT NULL,
  method text NOT NULL,
  collected bigint NOT NULL DEFAULT 0,
  captures bigint NOT NULL DEFAULT 0,
  refunded bigint NOT NULL DEFAULT 0,
  refunds bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, bucket, method)
);

CREATE TABLE report_carrier_hours (
  store_id uuid NOT NULL REFERENCES stores (id),
  bucket timestamptz NOT NULL,
  carrier text NOT NULL,
  parcels bigint NOT NULL DEFAULT 0,
  cod_collected bigint NOT NULL DEFAULT 0,
  settled bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, bucket, carrier)
);

CREATE TABLE report_tax_hours (
  store_id uuid NOT NULL REFERENCES stores (id),
  bucket timestamptz NOT NULL,
  rate text NOT NULL,
  taxable bigint NOT NULL DEFAULT 0,
  vat bigint NOT NULL DEFAULT 0,
  credit_taxable bigint NOT NULL DEFAULT 0,
  credit_vat bigint NOT NULL DEFAULT 0,
  invoices bigint NOT NULL DEFAULT 0,
  credit_notes bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, bucket, rate)
);

CREATE TABLE report_items (
  store_id uuid NOT NULL REFERENCES stores (id),
  kind text NOT NULL,
  day date NOT NULL,
  key uuid NOT NULL,
  -- The product of a variant; the zero id for every other kind.
  sub uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  units bigint NOT NULL DEFAULT 0,
  orders bigint NOT NULL DEFAULT 0,
  gross bigint NOT NULL DEFAULT 0,
  discounts bigint NOT NULL DEFAULT 0,
  refunded bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, kind, day, key, sub),
  CONSTRAINT report_items_kind_check CHECK (kind IN ('product', 'variant', 'collection', 'discount', 'customer'))
);
-- The top customers are read straight off this index, however many customers the store has.
CREATE INDEX report_items_top_customers_idx ON report_items (store_id, ((gross - discounts - refunded)) DESC, key) WHERE kind = 'customer';

CREATE TABLE report_order_facts (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  -- [{ "t", "at", "k", "sub", "m", "v" }]: what this order added.
  facts jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- { "<product id>": ["<collection id>", ...] } as the products were when the order was first counted.
  collections jsonb,
  PRIMARY KEY (store_id, order_id)
);

CREATE TABLE report_state (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  version integer NOT NULL,
  cursor_number bigint NOT NULL DEFAULT 0,
  backfilled_at timestamptz
);

ALTER TABLE report_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_hours USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_method_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_method_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_method_hours USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_carrier_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_carrier_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_carrier_hours USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_tax_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_tax_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_tax_hours USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_items USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_order_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_order_facts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_order_facts USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE report_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_state FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_state USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY platform_read ON report_state FOR SELECT TO arabfy_platform USING (true);

-- What «an earlier order of this customer» reads.
CREATE INDEX orders_customer_number_idx ON orders (store_id, customer_id, number) WHERE customer_id IS NOT NULL;

-- The local day of a bucket: the day in which the hour starts where the store is (a half-hour zone is rounded to the hour).
CREATE FUNCTION report_local_day(p_bucket timestamptz, p_zone text) RETURNS date
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$ SELECT (p_bucket AT TIME ZONE p_zone)::date $$;

-- What one order adds to the reports, as it stands now.
CREATE FUNCTION report_facts_of(p_store uuid, p_order uuid, p_zone text, p_collections jsonb)
RETURNS TABLE (t text, at timestamptz, k text, sub uuid, m text, v bigint)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
DECLARE
  o record;
  net_captured bigint;
  sale boolean;
  placed timestamptz;
  zero constant uuid := '00000000-0000-0000-0000-000000000000';
  inv public.invoices%ROWTYPE;
  note record;
  exempt_total bigint;
  exempt_part bigint;
  exempt_done bigint := 0;
BEGIN
  SELECT * INTO o FROM public.orders x WHERE x.store_id = p_store AND x.id = p_order;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(CASE x.kind WHEN 'capture' THEN x.amount_minor WHEN 'correction' THEN -x.amount_minor ELSE 0 END), 0)::bigint INTO net_captured
    FROM public.payment_transactions x WHERE x.store_id = p_store AND x.order_id = p_order;
  sale := NOT (o.status IN ('rejected', 'expired', 'cancelled', 'returned') AND net_captured = 0);
  placed := date_trunc('hour', o.created_at, 'UTC');

  IF sale THEN
    RETURN QUERY
      SELECT 'hours'::text, placed, ''::text, zero, x.m, x.v
        FROM (VALUES ('orders', 1::bigint), ('gross', o.subtotal_minor), ('discounts', o.discount_minor), ('shipping', o.delivery_minor),
                     ('cod_fees', o.cod_fee_minor), ('tax', o.tax_minor), ('total', o.total_minor),
                     (CASE WHEN o.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.orders e WHERE e.store_id = p_store AND e.customer_id = o.customer_id AND e.number < o.number)
                           THEN 'returning_orders' ELSE 'new_orders' END, 1::bigint)) AS x(m, v);

    -- Products, variants and collections: each line's gross and its share of the order's discount.
    RETURN QUERY
      WITH lines AS (
        SELECT l.variant_id, l.product_id, l.quantity::bigint AS units, l.line_total_minor AS gross,
               CASE WHEN o.tax_registered THEN l.discount_share_minor
                    ELSE l.line_total_minor - public.order_line_net_amount(p_store, l.id, 0, l.quantity) END AS discount
          FROM public.order_lines l WHERE l.store_id = p_store AND l.order_id = p_order
      ), keyed AS (
        SELECT 'variant'::text AS kind, variant_id AS key, product_id AS sub, units, gross, discount FROM lines
        UNION ALL
        SELECT 'product', product_id, zero, units, gross, discount FROM lines
        UNION ALL
        SELECT 'collection', c.id::uuid, zero, lines.units, lines.gross, lines.discount
          FROM lines CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(p_collections -> (lines.product_id::text), '[]'::jsonb)) AS c(id)
      ), grouped AS (
        SELECT kind, key, sub, sum(units)::bigint AS units, sum(gross)::bigint AS gross, sum(discount)::bigint AS discount FROM keyed GROUP BY kind, key, sub
      )
      SELECT g.kind, placed, g.key::text, g.sub, x.m, x.v
        FROM grouped g CROSS JOIN LATERAL (VALUES ('units', g.units), ('orders', 1::bigint), ('gross', g.gross), ('discounts', g.discount)) AS x(m, v);

    IF o.customer_id IS NOT NULL THEN
      RETURN QUERY SELECT 'customer'::text, placed, o.customer_id::text, zero, x.m, x.v FROM (VALUES ('orders', 1::bigint), ('gross', o.total_minor)) AS x(m, v);
    END IF;
    RETURN QUERY
      SELECT 'discount'::text, placed, u.coupon_id::text, zero, x.m, x.v
        FROM public.discount_uses u CROSS JOIN LATERAL (VALUES ('orders', 1::bigint), ('discounts', u.amount_minor)) AS x(m, v)
       WHERE u.store_id = p_store AND u.order_id = p_order AND u.released_at IS NULL;
  END IF;

  IF o.status = 'cancelled' THEN
    RETURN QUERY SELECT 'hours'::text, placed, ''::text, zero, 'cancelled'::text, 1::bigint;
  END IF;

  -- Money collected and given back, by method.
  RETURN QUERY
    SELECT 'method'::text, date_trunc('hour', p.at, 'UTC'), p.provider, zero, x.m, x.v
      FROM public.payment_transactions p
      CROSS JOIN LATERAL (VALUES
        ('collected', CASE p.kind WHEN 'capture' THEN p.amount_minor WHEN 'correction' THEN -p.amount_minor ELSE 0 END),
        ('captures', CASE p.kind WHEN 'capture' THEN 1::bigint WHEN 'correction' THEN -1 ELSE 0 END),
        ('refunded', CASE p.kind WHEN 'refund' THEN p.amount_minor ELSE 0 END),
        ('refunds', CASE p.kind WHEN 'refund' THEN 1::bigint ELSE 0 END)) AS x(m, v)
     WHERE p.store_id = p_store AND p.order_id = p_order AND x.v <> 0;

  -- Refunds: the goods part of each, by line. A refund with its own record is its lines; a refund that ends the order
  -- (cancel, return, back) is what each line still held after the partial refunds.
  RETURN QUERY
    WITH refunds AS (
      SELECT p.at, p.amount_minor, p.refund_id FROM public.payment_transactions p WHERE p.store_id = p_store AND p.order_id = p_order AND p.kind = 'refund'
    ), remaining AS (
      SELECT l.id, l.variant_id, l.product_id,
             greatest(CASE WHEN o.tax_registered THEN l.line_total_minor - l.discount_share_minor + CASE WHEN o.tax_inclusive THEN 0 ELSE l.tax_minor END
                           ELSE public.order_line_net_amount(p_store, l.id, 0, l.quantity) END
                      - coalesce((SELECT sum(f.amount_minor) FROM public.order_refund_lines f WHERE f.store_id = p_store AND f.line_id = l.id), 0), 0)::bigint AS amount
        FROM public.order_lines l WHERE l.store_id = p_store AND l.order_id = p_order
    ), parts AS (
      SELECT r.at, l.variant_id, l.product_id, f.amount_minor AS amount
        FROM refunds r
        JOIN public.order_refund_lines f ON f.store_id = p_store AND f.refund_id = r.refund_id
        JOIN public.order_lines l ON l.store_id = p_store AND l.id = f.line_id
      UNION ALL
      SELECT r.at, m.variant_id, m.product_id, m.amount FROM refunds r CROSS JOIN remaining m WHERE r.refund_id IS NULL AND m.amount > 0
    ), goods AS (
      SELECT r.at, coalesce((SELECT sum(p.amount) FROM parts p WHERE p.at = r.at), 0)::bigint AS goods, r.amount_minor, r.refund_id FROM refunds r
    ), totals AS (
      SELECT g.at, CASE WHEN g.refund_id IS NULL THEN least(g.goods, g.amount_minor)
                        ELSE g.amount_minor - coalesce((SELECT x.shipping_minor FROM public.order_refunds x WHERE x.store_id = p_store AND x.id = g.refund_id), 0) END AS goods, g.amount_minor
        FROM goods g
    ), rows AS (
      SELECT 'hours'::text AS t, date_trunc('hour', tt.at, 'UTC') AS at, ''::text AS k, zero AS sub, x.m, x.v
        FROM totals tt CROSS JOIN LATERAL (VALUES ('goods_refunded', tt.goods), ('refunded', tt.amount_minor), ('refunds', 1::bigint)) AS x(m, v)
      UNION ALL
      SELECT 'variant', date_trunc('hour', p.at, 'UTC'), p.variant_id::text, p.product_id, 'refunded', p.amount FROM parts p
      UNION ALL
      SELECT 'product', date_trunc('hour', p.at, 'UTC'), p.product_id::text, zero, 'refunded', p.amount FROM parts p
      UNION ALL
      SELECT 'collection', date_trunc('hour', p.at, 'UTC'), c.id, zero, 'refunded', p.amount
        FROM parts p CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(p_collections -> (p.product_id::text), '[]'::jsonb)) AS c(id)
      UNION ALL
      SELECT 'customer', date_trunc('hour', tt.at, 'UTC'), o.customer_id::text, zero, 'refunded', tt.amount_minor FROM totals tt WHERE o.customer_id IS NOT NULL
    )
    SELECT rows.t, rows.at, rows.k, rows.sub, rows.m, rows.v FROM rows;

  RETURN QUERY
    SELECT 'hours'::text, date_trunc('hour', r.received_at, 'UTC'), ''::text, zero, x.m, x.v
      FROM public.returns r CROSS JOIN LATERAL (VALUES ('returns', 1::bigint), ('returned_minor', r.refunded_minor)) AS x(m, v)
     WHERE r.store_id = p_store AND r.order_id = p_order AND r.status = 'received';
  RETURN QUERY
    SELECT 'hours'::text, date_trunc('hour', h.at, 'UTC'), ''::text, zero, 'returned_orders'::text, 1::bigint
      FROM public.order_status_history h WHERE h.store_id = p_store AND h.order_id = p_order AND h.machine = 'order' AND h.to_status = 'returned';

  -- Parcels and carriers: the cash a parcel collected is its share of the order's total by the value of its lines.
  RETURN QUERY
    WITH parcels AS (
      SELECT s.id, s.carrier_app, s.status, s.cash_collected, s.created_at, s.updated_at,
             coalesce((SELECT sum(l.unit_price_minor * sl.quantity) FROM public.shipment_lines sl JOIN public.order_lines l ON l.store_id = sl.store_id AND l.id = sl.order_line_id
                        WHERE sl.store_id = p_store AND sl.shipment_id = s.id), 0)::bigint AS gross,
             coalesce((SELECT min(l.position) FROM public.shipment_lines sl JOIN public.order_lines l ON l.store_id = sl.store_id AND l.id = sl.order_line_id
                        WHERE sl.store_id = p_store AND sl.shipment_id = s.id), 32767) AS first_position
        FROM public.shipments s WHERE s.store_id = p_store AND s.order_id = p_order AND s.status <> 'cancelled'
    ), open AS (
      SELECT p.*, sum(p.gross) OVER () AS all_gross, row_number() OVER (ORDER BY p.first_position, p.id) AS place FROM parcels p WHERE p.status <> 'returned_to_merchant'
    ), shares AS (
      SELECT op.id, CASE WHEN op.all_gross = 0 THEN CASE WHEN op.place = 1 THEN o.total_minor ELSE 0 END
                        ELSE div(o.total_minor::numeric * op.gross, op.all_gross)::bigint END AS share, op.place, op.all_gross
        FROM open op
    ), due AS (
      SELECT s.id, s.share + CASE WHEN s.place = 1 THEN o.total_minor - (SELECT sum(share) FROM shares) ELSE 0 END AS amount FROM shares s
    ), rows AS (
      SELECT 'carrier'::text AS t, date_trunc('hour', p.created_at, 'UTC') AS at, p.carrier_app AS k, zero AS sub, 'parcels'::text AS m, 1::bigint AS v FROM parcels p
      UNION ALL
      SELECT 'carrier', date_trunc('hour', coalesce((SELECT max(e.at) FROM public.shipment_events e WHERE e.store_id = p_store AND e.shipment_id = p.id AND e.action = 'collect_cash'), p.updated_at), 'UTC'),
             p.carrier_app, zero, 'cod_collected', d.amount::bigint
        FROM open p JOIN due d ON d.id = p.id WHERE o.payment_method = 'cod' AND p.status = 'delivered' AND p.cash_collected
      UNION ALL
      SELECT 'carrier', date_trunc('hour', (c.settled_on + time '12:00') AT TIME ZONE p_zone, 'UTC'), c.carrier_app, zero, 'settled', sp.collected_minor
        FROM public.carrier_settlement_parcels sp
        JOIN public.carrier_settlements c ON c.store_id = sp.store_id AND c.id = sp.settlement_id
        JOIN public.shipments s ON s.store_id = sp.store_id AND s.id = sp.shipment_id
       WHERE sp.store_id = p_store AND s.order_id = p_order
    )
    SELECT rows.t, rows.at, rows.k, rows.sub, rows.m, rows.v FROM rows;

  -- The tax of the invoice and of its credit notes (not of the order). Rate '0' is what carries no tax: exempt lines and fees that are not taxed.
  SELECT * INTO inv FROM public.invoices i WHERE i.store_id = p_store AND i.order_id = p_order;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum((l ->> 'line_total_minor')::bigint - (l ->> 'discount_share_minor')::bigint), 0)::bigint INTO exempt_total
    FROM jsonb_array_elements(inv.lines) AS l WHERE (l ->> 'exempt')::boolean;
  IF inv.rate::numeric > 0 THEN
    exempt_total := exempt_total + CASE WHEN inv.delivery_tax_minor = 0 THEN inv.delivery_minor ELSE 0 END
                                 + CASE WHEN inv.cod_fee_tax_minor = 0 THEN inv.cod_fee_minor ELSE 0 END;
  END IF;
  RETURN QUERY
    SELECT 'tax'::text, date_trunc('hour', inv.issued_at, 'UTC'), x.k, zero, x.m, x.v
      FROM (VALUES (inv.rate, 'taxable', inv.total_minor - inv.tax_minor - exempt_total), (inv.rate, 'vat', inv.tax_minor),
                   (inv.rate, 'invoices', 1::bigint), ('0', 'taxable', exempt_total)) AS x(k, m, v)
     WHERE x.v <> 0;
  FOR note IN
    SELECT c.total_minor, c.tax_minor, c.issued_at, c.shipping_minor, p.refund_id
      FROM public.credit_notes c LEFT JOIN public.payment_transactions p ON p.store_id = c.store_id AND p.id = c.refund_transaction_id
     WHERE c.store_id = p_store AND c.invoice_id = inv.id ORDER BY c.seq
  LOOP
    IF note.refund_id IS NULL THEN
      exempt_part := exempt_total - exempt_done;
    ELSE
      SELECT coalesce(sum(f.amount_minor), 0)::bigint INTO exempt_part
        FROM public.order_refund_lines f JOIN public.order_lines l ON l.store_id = f.store_id AND l.id = f.line_id
       WHERE f.store_id = p_store AND f.refund_id = note.refund_id AND l.tax_exempt;
      IF inv.rate::numeric > 0 AND inv.delivery_tax_minor = 0 THEN exempt_part := exempt_part + note.shipping_minor; END IF;
    END IF;
    exempt_part := greatest(least(exempt_part, note.total_minor - note.tax_minor), 0);
    exempt_done := exempt_done + exempt_part;
    RETURN QUERY
      SELECT 'tax'::text, date_trunc('hour', note.issued_at, 'UTC'), x.k, zero, x.m, x.v
        FROM (VALUES (inv.rate, 'credit_taxable', note.total_minor - note.tax_minor - exempt_part), (inv.rate, 'credit_vat', note.tax_minor),
                     (inv.rate, 'credit_notes', 1::bigint), ('0', 'credit_taxable', exempt_part)) AS x(k, m, v)
       WHERE x.v <> 0;
  END LOOP;
END
$$;

-- Adds a set of differences to the tables. `p_delta` is [{ t, at, k, sub, m, v }].
CREATE FUNCTION report_add(p_store uuid, p_zone text, p_delta jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF p_delta IS NULL THEN RETURN; END IF;
  -- Rows are written in key order, so two writers take the same locks in the same order.
  INSERT INTO public.report_hours AS h (store_id, bucket, orders, cancelled, gross, discounts, shipping, cod_fees, tax, total,
      goods_refunded, refunded, refunds, returns, returned_minor, returned_orders, new_orders, returning_orders)
  SELECT p_store, d.at,
         coalesce(sum(d.v) FILTER (WHERE d.m = 'orders'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'cancelled'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'gross'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'discounts'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'shipping'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'cod_fees'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'tax'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'total'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'goods_refunded'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'refunded'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'refunds'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'returns'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'returned_minor'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'returned_orders'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'new_orders'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'returning_orders'), 0)
    FROM jsonb_to_recordset(p_delta) AS d(t text, at timestamptz, k text, sub uuid, m text, v bigint)
   WHERE d.t = 'hours' GROUP BY d.at ORDER BY d.at
  ON CONFLICT (store_id, bucket) DO UPDATE SET
    orders = h.orders + excluded.orders, cancelled = h.cancelled + excluded.cancelled, gross = h.gross + excluded.gross,
    discounts = h.discounts + excluded.discounts, shipping = h.shipping + excluded.shipping, cod_fees = h.cod_fees + excluded.cod_fees,
    tax = h.tax + excluded.tax, total = h.total + excluded.total, goods_refunded = h.goods_refunded + excluded.goods_refunded,
    refunded = h.refunded + excluded.refunded, refunds = h.refunds + excluded.refunds, returns = h.returns + excluded.returns,
    returned_minor = h.returned_minor + excluded.returned_minor, returned_orders = h.returned_orders + excluded.returned_orders,
    new_orders = h.new_orders + excluded.new_orders, returning_orders = h.returning_orders + excluded.returning_orders;

  INSERT INTO public.report_method_hours AS h (store_id, bucket, method, collected, captures, refunded, refunds)
  SELECT p_store, d.at, d.k,
         coalesce(sum(d.v) FILTER (WHERE d.m = 'collected'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'captures'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'refunded'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'refunds'), 0)
    FROM jsonb_to_recordset(p_delta) AS d(t text, at timestamptz, k text, sub uuid, m text, v bigint)
   WHERE d.t = 'method' GROUP BY d.at, d.k ORDER BY d.at, d.k
  ON CONFLICT (store_id, bucket, method) DO UPDATE SET collected = h.collected + excluded.collected, captures = h.captures + excluded.captures,
    refunded = h.refunded + excluded.refunded, refunds = h.refunds + excluded.refunds;

  INSERT INTO public.report_carrier_hours AS h (store_id, bucket, carrier, parcels, cod_collected, settled)
  SELECT p_store, d.at, d.k,
         coalesce(sum(d.v) FILTER (WHERE d.m = 'parcels'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'cod_collected'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'settled'), 0)
    FROM jsonb_to_recordset(p_delta) AS d(t text, at timestamptz, k text, sub uuid, m text, v bigint)
   WHERE d.t = 'carrier' GROUP BY d.at, d.k ORDER BY d.at, d.k
  ON CONFLICT (store_id, bucket, carrier) DO UPDATE SET parcels = h.parcels + excluded.parcels,
    cod_collected = h.cod_collected + excluded.cod_collected, settled = h.settled + excluded.settled;

  INSERT INTO public.report_tax_hours AS h (store_id, bucket, rate, taxable, vat, credit_taxable, credit_vat, invoices, credit_notes)
  SELECT p_store, d.at, d.k,
         coalesce(sum(d.v) FILTER (WHERE d.m = 'taxable'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'vat'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'credit_taxable'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'credit_vat'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'invoices'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'credit_notes'), 0)
    FROM jsonb_to_recordset(p_delta) AS d(t text, at timestamptz, k text, sub uuid, m text, v bigint)
   WHERE d.t = 'tax' GROUP BY d.at, d.k ORDER BY d.at, d.k
  ON CONFLICT (store_id, bucket, rate) DO UPDATE SET taxable = h.taxable + excluded.taxable, vat = h.vat + excluded.vat,
    credit_taxable = h.credit_taxable + excluded.credit_taxable, credit_vat = h.credit_vat + excluded.credit_vat,
    invoices = h.invoices + excluded.invoices, credit_notes = h.credit_notes + excluded.credit_notes;

  INSERT INTO public.report_items AS h (store_id, kind, day, key, sub, units, orders, gross, discounts, refunded)
  -- A customer has one row for all time: the top customers are ranked since the beginning (spec 18.10).
  SELECT p_store, d.t, CASE WHEN d.t = 'customer' THEN date '1970-01-01' ELSE public.report_local_day(d.at, p_zone) END AS day, d.k::uuid, d.sub,
         coalesce(sum(d.v) FILTER (WHERE d.m = 'units'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'orders'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'gross'), 0), coalesce(sum(d.v) FILTER (WHERE d.m = 'discounts'), 0),
         coalesce(sum(d.v) FILTER (WHERE d.m = 'refunded'), 0)
    FROM jsonb_to_recordset(p_delta) AS d(t text, at timestamptz, k text, sub uuid, m text, v bigint)
   WHERE d.t IN ('product', 'variant', 'collection', 'discount', 'customer') GROUP BY d.t, 3, d.k, d.sub ORDER BY d.t, 3, d.k, d.sub
  ON CONFLICT (store_id, kind, day, key, sub) DO UPDATE SET units = h.units + excluded.units, orders = h.orders + excluded.orders,
    gross = h.gross + excluded.gross, discounts = h.discounts + excluded.discounts, refunded = h.refunded + excluded.refunded;
END
$$;

-- Counts one order: the difference between what it adds now and what it added before. Safe to run again at any time.
CREATE FUNCTION report_apply(p_store uuid, p_order uuid, p_zone text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  old_facts jsonb;
  old_collections jsonb;
  new_facts jsonb;
  delta jsonb;
BEGIN
  -- Writers of one store share this lock; a rebuild of the store takes it alone.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('report:' || p_store::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('report:' || p_store::text || ':' || p_order::text, 0));
  SELECT f.facts, f.collections INTO old_facts, old_collections FROM public.report_order_facts f WHERE f.store_id = p_store AND f.order_id = p_order;
  IF old_collections IS NULL THEN
    SELECT coalesce(jsonb_object_agg(x.product_id, x.ids), '{}'::jsonb) INTO old_collections
      FROM (SELECT l.product_id::text AS product_id, jsonb_agg(DISTINCT c.collection_id) AS ids
              FROM public.order_lines l JOIN public.catalog_collection_products c ON c.store_id = l.store_id AND c.product_id = l.product_id
             WHERE l.store_id = p_store AND l.order_id = p_order GROUP BY l.product_id) x;
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO new_facts
    FROM (SELECT f.t, f.at, f.k, f.sub, f.m, sum(f.v)::bigint AS v
            FROM public.report_facts_of(p_store, p_order, p_zone, old_collections) f GROUP BY f.t, f.at, f.k, f.sub, f.m HAVING sum(f.v) <> 0) x;
  SELECT jsonb_agg(to_jsonb(x)) INTO delta
    FROM (SELECT y.t, y.at, y.k, y.sub, y.m, sum(y.v)::bigint AS v
            FROM (SELECT n.t, n.at, n.k, n.sub, n.m, n.v FROM jsonb_to_recordset(new_facts) AS n(t text, at timestamptz, k text, sub uuid, m text, v bigint)
                  UNION ALL
                  SELECT o.t, o.at, o.k, o.sub, o.m, -o.v FROM jsonb_to_recordset(coalesce(old_facts, '[]'::jsonb)) AS o(t text, at timestamptz, k text, sub uuid, m text, v bigint)) y
           GROUP BY y.t, y.at, y.k, y.sub, y.m HAVING sum(y.v) <> 0) x;
  PERFORM public.report_add(p_store, p_zone, delta);
  INSERT INTO public.report_order_facts AS f (store_id, order_id, facts, collections) VALUES (p_store, p_order, new_facts, old_collections)
  ON CONFLICT (store_id, order_id) DO UPDATE SET facts = excluded.facts, collections = excluded.collections;
END
$$;

-- Empties a store's aggregates to build them again; what products were in which collections is kept.
CREATE FUNCTION report_reset(p_store uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('report:' || p_store::text, 0));
  DELETE FROM public.report_hours WHERE store_id = p_store;
  DELETE FROM public.report_method_hours WHERE store_id = p_store;
  DELETE FROM public.report_carrier_hours WHERE store_id = p_store;
  DELETE FROM public.report_tax_hours WHERE store_id = p_store;
  DELETE FROM public.report_items WHERE store_id = p_store;
  UPDATE public.report_order_facts SET facts = '[]'::jsonb WHERE store_id = p_store;
END
$$;

GRANT EXECUTE ON FUNCTION report_local_day(timestamptz, text), report_facts_of(uuid, uuid, text, jsonb), report_add(uuid, text, jsonb), report_apply(uuid, uuid, text), report_reset(uuid) TO arabfy_app, arabfy_platform;

-- The staff group that reads the reports (spec 18.10): the two checks that list the groups take one more word, under their own names.
ALTER TABLE store_members DROP CONSTRAINT store_members_groups_check,
  ADD CONSTRAINT store_members_groups_check CHECK (staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings', 'reports']::text[] AND store_groups_distinct(staff_groups));
ALTER TABLE store_invites DROP CONSTRAINT store_invites_groups_check,
  ADD CONSTRAINT store_invites_groups_check CHECK (staff_groups <@ ARRAY['catalog', 'orders', 'content', 'theme', 'settings', 'reports']::text[] AND store_groups_distinct(staff_groups));
