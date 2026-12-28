-- Spec 18.14 (m27 part A): gift cards in the reports. Adds only.

-- The newest report_facts_of (0160), whole, with gift cards kept out of sales and out of the money by method (spec 18.14).
CREATE OR REPLACE FUNCTION report_facts_of(p_store uuid, p_order uuid, p_zone text, p_collections jsonb)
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
  gift bigint;
BEGIN
  SELECT * INTO o FROM public.orders x WHERE x.store_id = p_store AND x.id = p_order;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT coalesce(sum(CASE x.kind WHEN 'capture' THEN x.amount_minor WHEN 'correction' THEN -x.amount_minor ELSE 0 END), 0)::bigint INTO net_captured
    FROM public.payment_transactions x WHERE x.store_id = p_store AND x.order_id = p_order;
  sale := NOT (o.status IN ('rejected', 'expired', 'cancelled', 'returned') AND net_captured = 0);
  -- Selling a gift card is money held for later, not a sale: its lines are left out of every sales figure, and an order of gift
  -- cards only is no sale at all. The goods bought later with the card are the sale (spec 18.14).
  gift := public.gift_cents_of_lines(p_store, p_order);
  IF gift > 0 AND gift >= o.subtotal_minor THEN sale := false; END IF;
  placed := date_trunc('hour', o.created_at, 'UTC');

  IF sale THEN
    RETURN QUERY
      SELECT 'hours'::text, placed, ''::text, zero, x.m, x.v
        FROM (VALUES ('orders', 1::bigint), ('gross', o.subtotal_minor - gift), ('discounts', o.discount_minor), ('shipping', o.delivery_minor),
                     ('cod_fees', o.cod_fee_minor), ('tax', o.tax_minor), ('total', o.total_minor - gift),
                     (CASE WHEN o.customer_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.orders e WHERE e.store_id = p_store AND e.customer_id = o.customer_id AND e.number < o.number)
                           THEN 'returning_orders' ELSE 'new_orders' END, 1::bigint)) AS x(m, v);

    -- Products, variants and collections: each line's gross and its share of the order's discount.
    RETURN QUERY
      WITH lines AS (
        SELECT l.variant_id, l.product_id, l.quantity::bigint AS units, l.line_total_minor AS gross,
               CASE WHEN o.tax_registered THEN l.discount_share_minor
                    ELSE l.line_total_minor - public.order_line_net_amount(p_store, l.id, 0, l.quantity) END AS discount
          FROM public.order_lines l WHERE l.store_id = p_store AND l.order_id = p_order
           AND NOT EXISTS (SELECT 1 FROM public.order_gift_lines g WHERE g.store_id = p_store AND g.line_id = l.id)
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
      RETURN QUERY SELECT 'customer'::text, placed, o.customer_id::text, zero, x.m, x.v FROM (VALUES ('orders', 1::bigint), ('gross', o.total_minor - gift)) AS x(m, v);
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
        -- Money the merchant received or gave back: what a gift card paid is money received when the card was sold.
        ('collected', CASE p.kind WHEN 'capture' THEN p.amount_minor - p.gift_minor WHEN 'correction' THEN -(p.amount_minor - p.gift_minor) ELSE 0 END),
        ('captures', CASE WHEN p.amount_minor = p.gift_minor THEN 0 WHEN p.kind = 'capture' THEN 1::bigint WHEN p.kind = 'correction' THEN -1 ELSE 0 END),
        ('refunded', CASE p.kind WHEN 'refund' THEN p.amount_minor - p.gift_minor ELSE 0 END),
        ('refunds', CASE WHEN p.kind = 'refund' AND p.amount_minor > p.gift_minor THEN 1::bigint ELSE 0 END)) AS x(m, v)
     WHERE p.store_id = p_store AND p.order_id = p_order AND x.v <> 0;

  -- Refunds: the goods part of each, by line. A refund with its own record is its lines; a refund that ends the order
  -- (cancel, return, back) is what each line still held after the partial refunds.
  RETURN QUERY
    WITH refunds AS (
      SELECT p.at, p.amount_minor - CASE WHEN p.refund_id IS NULL THEN least(gift, p.amount_minor) ELSE 0 END AS amount_minor, p.refund_id
        FROM public.payment_transactions p WHERE p.store_id = p_store AND p.order_id = p_order AND p.kind = 'refund' AND NOT (gift > 0 AND gift >= o.subtotal_minor)
    ), remaining AS (
      SELECT l.id, l.variant_id, l.product_id,
             greatest(CASE WHEN o.tax_registered THEN l.line_total_minor - l.discount_share_minor + CASE WHEN o.tax_inclusive THEN 0 ELSE l.tax_minor END
                           ELSE public.order_line_net_amount(p_store, l.id, 0, l.quantity) END
                      - coalesce((SELECT sum(f.amount_minor) FROM public.order_refund_lines f WHERE f.store_id = p_store AND f.line_id = l.id), 0), 0)::bigint AS amount
        FROM public.order_lines l WHERE l.store_id = p_store AND l.order_id = p_order
         AND NOT EXISTS (SELECT 1 FROM public.order_gift_lines g WHERE g.store_id = p_store AND g.line_id = l.id)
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
