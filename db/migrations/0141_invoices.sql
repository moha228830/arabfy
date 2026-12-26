-- Spec 18.8 (m24 part A, INV-1 to INV-9): the simplified tax invoice and the credit note. Runs as arabfy_migrator. Adds only.
--
--   document_counters  the next number of each store's own sequence (invoice, credit note), moved inside the issuing transaction
--   invoices           one per order of a registered store, issued when the order is paid or its cash collected
--   credit_notes       one per refund of an order that has an invoice
--
-- The database says what no code may get around:
--   * an invoice is issued once per order, inside the transaction that moves the order to `collected`, and its number is the
--     counter's, taken there: a rollback gives the number back, so a store's numbers have no hole;
--   * an invoice and a credit note are never changed or removed, by any role (no grant, and a trigger that refuses);
--   * a refund of an order that has an invoice writes one credit note in the same transaction, once (a unique key on the refund),
--     and the credit notes of an invoice never add up to more than the invoice, in the total and in the tax, under the order's lock.

CREATE TABLE document_counters (
  store_id uuid NOT NULL REFERENCES stores (id),
  kind text NOT NULL,
  last_number bigint NOT NULL,
  PRIMARY KEY (store_id, kind),
  CONSTRAINT document_counters_kind_check CHECK (kind IN ('invoice', 'credit_note')),
  CONSTRAINT document_counters_number_check CHECK (last_number >= 1)
);
ALTER TABLE document_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_counters USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

CREATE TABLE invoices (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint NOT NULL,
  number text NOT NULL,
  order_id uuid NOT NULL,
  order_number bigint NOT NULL,
  issued_at timestamptz NOT NULL,
  currency text NOT NULL,
  payment_method text NOT NULL,
  country text NOT NULL,
  tax_number text NOT NULL,
  seller_name_ar text NOT NULL,
  seller_name_en text NOT NULL,
  seller_address_ar text NOT NULL,
  seller_address_en text NOT NULL,
  buyer_name text NOT NULL,
  buyer_phone text NOT NULL,
  buyer_address text NOT NULL,
  rate text NOT NULL,
  inclusive boolean NOT NULL,
  lines jsonb NOT NULL,
  subtotal_minor bigint NOT NULL,
  discount_minor bigint NOT NULL,
  delivery_minor bigint NOT NULL,
  delivery_tax_minor bigint NOT NULL,
  cod_fee_minor bigint NOT NULL,
  cod_fee_tax_minor bigint NOT NULL,
  tax_minor bigint NOT NULL,
  tax_added_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT invoices_order_key UNIQUE (store_id, order_id),
  CONSTRAINT invoices_seq_key UNIQUE (store_id, seq),
  CONSTRAINT invoices_number_check CHECK (number = 'INV-' || lpad(seq::text, 6, '0')),
  CONSTRAINT invoices_money_check CHECK (
    subtotal_minor >= 0 AND discount_minor >= 0 AND delivery_minor >= 0 AND cod_fee_minor >= 0 AND tax_minor >= 0 AND total_minor >= 0
    AND total_minor = subtotal_minor - discount_minor + delivery_minor + cod_fee_minor + tax_added_minor
    AND tax_added_minor = CASE WHEN inclusive THEN 0 ELSE tax_minor END)
);
CREATE INDEX invoices_list_idx ON invoices (store_id, seq DESC);

CREATE TABLE credit_notes (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint NOT NULL,
  number text NOT NULL,
  invoice_id uuid NOT NULL,
  order_id uuid NOT NULL,
  -- The ledger row of the refund this note corrects: one note per refund.
  refund_transaction_id uuid NOT NULL,
  kind text NOT NULL,
  reason text NOT NULL,
  issued_at timestamptz NOT NULL,
  currency text NOT NULL,
  lines jsonb NOT NULL,
  shipping_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  tax_minor bigint NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, invoice_id) REFERENCES invoices (store_id, id),
  -- No foreign key to payment_transactions: the ledger refuses TRUNCATE with its own error (payments.ledger_immutable), and a table another
  -- table references cannot be truncated at all, so the ledger would answer with the database's error instead. The note is written by the
  -- trigger that fires on the ledger row itself, so the id it keeps is always a row that exists, and the ledger is append only.
  CONSTRAINT credit_notes_refund_key UNIQUE (store_id, refund_transaction_id),
  CONSTRAINT credit_notes_seq_key UNIQUE (store_id, seq),
  CONSTRAINT credit_notes_number_check CHECK (number = 'CN-' || lpad(seq::text, 6, '0')),
  CONSTRAINT credit_notes_kind_check CHECK (kind IN ('partial', 'return', 'close')),
  CONSTRAINT credit_notes_money_check CHECK (total_minor > 0 AND tax_minor >= 0 AND tax_minor <= total_minor AND shipping_minor >= 0 AND shipping_minor <= total_minor),
  CONSTRAINT credit_notes_reason_check CHECK (char_length(reason) <= 500)
);
CREATE INDEX credit_notes_invoice_idx ON credit_notes (store_id, invoice_id, seq);
CREATE INDEX credit_notes_list_idx ON credit_notes (store_id, seq DESC);

-- Row level security, and no UPDATE or DELETE for the application; the triggers say it again for any role.
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoices USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON credit_notes USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE, TRUNCATE ON invoices, credit_notes FROM arabfy_app;

CREATE FUNCTION tax_documents_immutable() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'tax.document_immutable: an invoice or a credit note is issued, never changed or removed' USING ERRCODE = 'check_violation';
END
$$;
CREATE TRIGGER invoices_no_change BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION tax_documents_immutable();
CREATE TRIGGER invoices_no_truncate BEFORE TRUNCATE ON invoices FOR EACH STATEMENT EXECUTE FUNCTION tax_documents_immutable();
CREATE TRIGGER credit_notes_no_change BEFORE UPDATE OR DELETE ON credit_notes FOR EACH ROW EXECUTE FUNCTION tax_documents_immutable();
CREATE TRIGGER credit_notes_no_truncate BEFORE TRUNCATE ON credit_notes FOR EACH STATEMENT EXECUTE FUNCTION tax_documents_immutable();

-- The next number of a store's sequence. The counter row is locked until the transaction ends, so numbers are taken one at a time
-- and a rollback leaves no hole.
CREATE FUNCTION tax_next_number(p_store uuid, p_kind text) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  n bigint;
BEGIN
  INSERT INTO public.document_counters AS c (store_id, kind, last_number) VALUES (p_store, p_kind, 1)
  ON CONFLICT (store_id, kind) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO n;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION tax_next_number(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tax_next_number(uuid, text) TO arabfy_app;

-- The invoice, issued in the transaction that moves a registered order to `collected`: the order's own frozen tax, seller, and buyer.
CREATE FUNCTION orders_issue_invoice() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  n bigint;
  buyer_address text;
  copied jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.store_id = NEW.store_id AND i.order_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  n := public.tax_next_number(NEW.store_id, 'invoice');
  SELECT concat_ws(', ', nullif(a.city, ''), nullif(a.line1, ''), nullif(a.line2, '')) INTO buyer_address
    FROM public.order_addresses a WHERE a.store_id = NEW.store_id AND a.order_id = NEW.id;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'title_ar', l.title_ar, 'title_en', l.title_en, 'variant_title_ar', l.variant_title_ar, 'variant_title_en', l.variant_title_en,
           'sku', l.sku, 'quantity', l.quantity, 'unit_price_minor', l.unit_price_minor, 'line_total_minor', l.line_total_minor,
           'discount_share_minor', l.discount_share_minor, 'taxable_minor', l.taxable_minor, 'tax_minor', l.tax_minor,
           'rate', CASE WHEN l.tax_exempt THEN '0' ELSE NEW.tax_rate END, 'exempt', l.tax_exempt) ORDER BY l.position), '[]'::jsonb)
    INTO copied FROM public.order_lines l WHERE l.store_id = NEW.store_id AND l.order_id = NEW.id;
  INSERT INTO public.invoices (store_id, seq, number, order_id, order_number, issued_at, currency, payment_method, country, tax_number,
                               seller_name_ar, seller_name_en, seller_address_ar, seller_address_en, buyer_name, buyer_phone, buyer_address,
                               rate, inclusive, lines, subtotal_minor, discount_minor, delivery_minor, delivery_tax_minor, cod_fee_minor,
                               cod_fee_tax_minor, tax_minor, tax_added_minor, total_minor)
  VALUES (NEW.store_id, n, 'INV-' || lpad(n::text, 6, '0'), NEW.id, NEW.number, NEW.updated_at, NEW.currency, NEW.payment_method, NEW.tax_country, NEW.tax_number,
          NEW.seller_name_ar, NEW.seller_name_en, NEW.seller_address_ar, NEW.seller_address_en, NEW.contact_name, NEW.phone, coalesce(buyer_address, ''),
          NEW.tax_rate, NEW.tax_inclusive, copied, NEW.subtotal_minor, NEW.discount_minor, NEW.delivery_minor, NEW.tax_delivery_minor, NEW.cod_fee_minor,
          NEW.tax_cod_fee_minor, NEW.tax_minor, NEW.tax_added_minor, NEW.total_minor);
  RETURN NULL;
END
$$;
CREATE TRIGGER orders_issue_invoice AFTER UPDATE ON orders FOR EACH ROW
  WHEN (OLD.payment_status <> 'collected' AND NEW.payment_status = 'collected' AND NEW.tax_registered)
  EXECUTE FUNCTION orders_issue_invoice();

-- The credit note, written with the refund's own ledger row. The tax is the tax of what was refunded (lines and delivery, from the frozen
-- order), and the note that takes the last of the total takes the last of the tax; the sums are checked again here, under the order's lock.
CREATE FUNCTION payment_transactions_credit_note() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  inv public.invoices%ROWTYPE;
  done_total bigint;
  done_tax bigint;
  part_tax bigint;
  n bigint;
  r public.order_refunds%ROWTYPE;
  note_kind text;
  note_reason text;
  copied jsonb := '[]'::jsonb;
  ship bigint := 0;
  ship_cap bigint;
  ship_before bigint;
  ord record;
BEGIN
  IF NEW.kind <> 'refund' THEN RETURN NULL; END IF;
  SELECT * INTO inv FROM public.invoices i WHERE i.store_id = NEW.store_id AND i.order_id = NEW.order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.order_id FOR UPDATE;
  SELECT coalesce(sum(c.total_minor), 0)::bigint, coalesce(sum(c.tax_minor), 0)::bigint INTO done_total, done_tax
    FROM public.credit_notes c WHERE c.store_id = NEW.store_id AND c.invoice_id = inv.id;
  IF done_total + NEW.amount_minor > inv.total_minor THEN
    RAISE EXCEPTION 'tax.credit_exceeds: the credit notes of an invoice never add up to more than the invoice' USING ERRCODE = 'check_violation';
  END IF;
  -- The tax is the tax of WHAT was refunded: each line's frozen tax in proportion to the units given back (half up on the units refunded so
  -- far, so the last units take the remainder), the delivery's tax in proportion to the delivery given back, nothing for an exempt line.
  -- A note that closes the order, or that takes the last of the total, takes all the tax not yet credited.
  IF NEW.refund_id IS NULL OR done_total + NEW.amount_minor >= inv.total_minor THEN
    part_tax := greatest(inv.tax_minor - done_tax, 0);
  ELSE
    SELECT coalesce(sum(div(2 * l.tax_minor::numeric * (p.before + f.quantity) + l.quantity, 2 * l.quantity)
                      - div(2 * l.tax_minor::numeric * p.before + l.quantity, 2 * l.quantity)), 0)::bigint
      INTO part_tax
      FROM public.order_refund_lines f
      JOIN public.order_lines l ON l.store_id = f.store_id AND l.id = f.line_id
      CROSS JOIN LATERAL (SELECT coalesce(sum(z.quantity), 0) AS before FROM public.order_refund_lines z
                           WHERE z.store_id = f.store_id AND z.line_id = f.line_id AND z.refund_id <> f.refund_id) p
     WHERE f.store_id = NEW.store_id AND f.refund_id = NEW.refund_id;
    SELECT o.delivery_minor, o.tax_delivery_minor, o.tax_inclusive INTO ord FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.order_id;
    ship_cap := ord.delivery_minor + CASE WHEN ord.tax_inclusive THEN 0 ELSE ord.tax_delivery_minor END;
    SELECT coalesce(sum(x.shipping_minor), 0)::bigint INTO ship_before FROM public.order_refunds x
     WHERE x.store_id = NEW.store_id AND x.order_id = NEW.order_id AND x.id <> NEW.refund_id;
    SELECT shipping_minor INTO ship FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = NEW.refund_id;
    IF ship_cap > 0 AND ship > 0 THEN
      part_tax := part_tax + div(2 * ord.tax_delivery_minor::numeric * (ship_before + ship) + ship_cap, 2 * ship_cap)::bigint
                           - div(2 * ord.tax_delivery_minor::numeric * ship_before + ship_cap, 2 * ship_cap)::bigint;
    END IF;
    part_tax := least(part_tax, greatest(inv.tax_minor - done_tax, 0));
  END IF;
  IF done_tax + part_tax > inv.tax_minor THEN
    RAISE EXCEPTION 'tax.credit_exceeds: the credit notes of an invoice never carry more tax than the invoice' USING ERRCODE = 'check_violation';
  END IF;
  note_kind := 'close';
  note_reason := coalesce(NULLIF(current_setting('app.order_reason', true), ''), '');
  IF NEW.refund_id IS NOT NULL THEN
    SELECT * INTO r FROM public.order_refunds x WHERE x.store_id = NEW.store_id AND x.id = NEW.refund_id;
    note_kind := CASE WHEN r.return_id IS NULL THEN 'partial' ELSE 'return' END;
    note_reason := r.reason;
    ship := r.shipping_minor;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'title_ar', l.title_ar, 'title_en', l.title_en, 'variant_title_ar', l.variant_title_ar, 'variant_title_en', l.variant_title_en,
             'quantity', f.quantity, 'amount_minor', f.amount_minor) ORDER BY l.position), '[]'::jsonb)
      INTO copied FROM public.order_refund_lines f JOIN public.order_lines l ON l.store_id = f.store_id AND l.id = f.line_id
     WHERE f.store_id = NEW.store_id AND f.refund_id = NEW.refund_id;
  END IF;
  n := public.tax_next_number(NEW.store_id, 'credit_note');
  INSERT INTO public.credit_notes (store_id, seq, number, invoice_id, order_id, refund_transaction_id, kind, reason, issued_at, currency, lines, shipping_minor, total_minor, tax_minor)
  VALUES (NEW.store_id, n, 'CN-' || lpad(n::text, 6, '0'), inv.id, NEW.order_id, NEW.id, note_kind, left(note_reason, 500), NEW.at, NEW.currency, copied,
          least(ship, NEW.amount_minor), NEW.amount_minor, part_tax);
  RETURN NULL;
END
$$;
CREATE TRIGGER payment_transactions_credit_note AFTER INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_transactions_credit_note();
