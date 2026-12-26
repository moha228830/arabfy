-- Spec 18.7 (m21, SHP-4, SHP-6, SHP-7): the shipments of an order. Runs as arabfy_migrator. Adds only, and redefines the order
-- guard so that it keeps every move it knew and learns one more, `sync`.
--
--   shipments            a parcel with some of the order's lines: its own delivery status, attempts, courier and cash
--   shipment_lines       which order line, and how much of it, travels in which shipment
--   shipment_events      one row per move of a shipment (who, when, what)
--   shipment_transitions the table of moves of a shipment, written once; test/orders/shipments-model.test.ts compares it to the code
--
-- The order's own fulfilment status and attempts stay as columns (everything reads them) but they are DERIVED from its shipments:
-- `orders_shipments_derive` is the rule, `sync` is the only move of the order that follows from it, and a deferred check says that
-- after every write the two agree. The old order buttons still exist (they move every shipment the same way), so the old table
-- of order moves is untouched.

CREATE TABLE shipment_transitions (
  action text PRIMARY KEY,
  from_status text[] NOT NULL,
  to_status text NOT NULL,
  attempts_delta smallint NOT NULL,
  attempts_below smallint,
  needs_cash boolean,
  cash text NOT NULL,
  correction boolean NOT NULL,
  CONSTRAINT shipment_transitions_cash_check CHECK (cash IN ('keep', 'collect', 'uncollect'))
);
INSERT INTO shipment_transitions (action, from_status, to_status, attempts_delta, attempts_below, needs_cash, cash, correction) VALUES
  ('prepare', '{unfulfilled}', 'preparing', 0, NULL, NULL, 'keep', false),
  ('ship', '{unfulfilled,preparing}', 'out_for_delivery', 1, NULL, NULL, 'keep', false),
  ('deliver', '{out_for_delivery}', 'delivered', 0, NULL, NULL, 'keep', false),
  ('fail', '{out_for_delivery}', 'delivery_failed', 0, NULL, NULL, 'keep', false),
  ('retry', '{delivery_failed}', 'out_for_delivery', 1, 3, NULL, 'keep', false),
  ('back', '{delivery_failed}', 'returned_to_merchant', 0, NULL, NULL, 'keep', false),
  ('cancel', '{unfulfilled,preparing}', 'cancelled', 0, NULL, NULL, 'keep', false),
  ('undeliver', '{delivered}', 'out_for_delivery', 0, NULL, false, 'keep', true),
  ('collect_cash', '{delivered}', 'delivered', 0, NULL, false, 'collect', false),
  ('uncollect_cash', '{delivered}', 'delivered', 0, NULL, true, 'uncollect', true);

CREATE TABLE shipments (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  number smallint NOT NULL,
  status text NOT NULL DEFAULT 'unfulfilled',
  attempts smallint NOT NULL DEFAULT 0,
  cash_collected boolean NOT NULL DEFAULT false,
  courier_name text NOT NULL DEFAULT '',
  courier_tracking text NOT NULL DEFAULT '',
  carrier_app text NOT NULL DEFAULT '',
  waybill text NOT NULL DEFAULT '',
  label_url text NOT NULL DEFAULT '',
  -- Set on a parcel that came back while another was delivered: the draft that took its lines (the lines then count there, not here).
  redraft_id uuid,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  FOREIGN KEY (store_id, redraft_id) REFERENCES shipments (store_id, id),
  CONSTRAINT shipments_redraft_check CHECK (redraft_id IS NULL OR status = 'returned_to_merchant'),
  CONSTRAINT shipments_number_key UNIQUE (store_id, order_id, number),
  CONSTRAINT shipments_status_check CHECK (status IN ('unfulfilled', 'preparing', 'out_for_delivery', 'delivered', 'delivery_failed', 'returned_to_merchant', 'cancelled')),
  CONSTRAINT shipments_attempts_check CHECK (attempts BETWEEN 0 AND 3
    AND (CASE WHEN status IN ('unfulfilled', 'preparing') THEN attempts = 0 WHEN status = 'cancelled' THEN true ELSE attempts >= 1 END)),
  CONSTRAINT shipments_cash_check CHECK (NOT cash_collected OR status = 'delivered'),
  CONSTRAINT shipments_text_check CHECK (char_length(courier_name) <= 120 AND char_length(courier_tracking) <= 120 AND char_length(carrier_app) <= 60
    AND char_length(waybill) <= 120 AND char_length(label_url) <= 500)
);
CREATE INDEX shipments_order_idx ON shipments (store_id, order_id);
CREATE INDEX shipments_waybill_idx ON shipments (store_id, carrier_app, waybill) WHERE waybill <> '';

CREATE TABLE shipment_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  shipment_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  quantity integer NOT NULL,
  PRIMARY KEY (store_id, shipment_id, order_line_id),
  FOREIGN KEY (store_id, shipment_id) REFERENCES shipments (store_id, id),
  FOREIGN KEY (store_id, order_line_id) REFERENCES order_lines (store_id, id),
  CONSTRAINT shipment_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000)
);
CREATE INDEX shipment_lines_line_idx ON shipment_lines (store_id, order_line_id);

CREATE TABLE shipment_events (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  shipment_id uuid NOT NULL,
  order_id uuid NOT NULL,
  at timestamptz NOT NULL,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  note text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, shipment_id) REFERENCES shipments (store_id, id),
  CONSTRAINT shipment_events_actor_check CHECK (btrim(actor_kind) <> '' AND btrim(actor_id) <> '')
);
CREATE INDEX shipment_events_idx ON shipment_events (store_id, shipment_id, seq);

ALTER TABLE shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON shipments USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE shipment_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON shipment_lines USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE shipment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON shipment_events USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE ON shipments, shipment_events FROM arabfy_app;
REVOKE UPDATE ON shipment_events FROM arabfy_app;
REVOKE INSERT, UPDATE, DELETE ON shipment_transitions FROM arabfy_app, arabfy_platform;

-- The rule: the order's delivery status and attempts from its shipments (the same as `deriveFulfilment` in
-- src/modules/orders/domain/shipments.ts; test/orders/shipments-model.test.ts makes them agree). Cancelled shipments do not count;
-- a returned one counts only when every shipment is returned.
CREATE FUNCTION orders_shipments_derive(p_store uuid, p_order uuid, OUT out_fulfilment text, OUT out_attempts integer)
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  live integer;
  opn integer;
  n_out integer;
  n_failed integer;
  n_delivered integer;
  n_preparing integer;
BEGIN
  SELECT count(*) FILTER (WHERE s.status <> 'cancelled'),
         count(*) FILTER (WHERE s.status NOT IN ('cancelled', 'returned_to_merchant')),
         count(*) FILTER (WHERE s.status = 'out_for_delivery'),
         count(*) FILTER (WHERE s.status = 'delivery_failed'),
         count(*) FILTER (WHERE s.status = 'delivered'),
         count(*) FILTER (WHERE s.status = 'preparing'),
         coalesce(max(s.attempts) FILTER (WHERE s.status NOT IN ('cancelled', 'returned_to_merchant')), 0)
    INTO live, opn, n_out, n_failed, n_delivered, n_preparing, out_attempts
    FROM public.shipments s WHERE s.store_id = p_store AND s.order_id = p_order;
  IF live = 0 THEN
    out_fulfilment := 'unfulfilled'; out_attempts := 0;
  ELSIF opn = 0 THEN
    out_fulfilment := 'returned_to_merchant';
    SELECT coalesce(max(s.attempts), 0) INTO out_attempts FROM public.shipments s WHERE s.store_id = p_store AND s.order_id = p_order AND s.status <> 'cancelled';
  ELSIF n_out > 0 THEN out_fulfilment := 'out_for_delivery';
  ELSIF n_failed > 0 THEN out_fulfilment := 'delivery_failed';
  ELSIF n_delivered = opn THEN out_fulfilment := 'delivered';
  ELSIF n_delivered > 0 THEN out_fulfilment := 'out_for_delivery';
  ELSIF n_preparing > 0 THEN out_fulfilment := 'preparing';
  ELSE out_fulfilment := 'unfulfilled';
  END IF;
END
$$;
GRANT EXECUTE ON FUNCTION orders_shipments_derive(uuid, uuid) TO arabfy_app, arabfy_platform;

-- A shipment moves only by a row of its table; its lines and its cash move with it or not at all.
CREATE FUNCTION shipments_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  act text := coalesce(NULLIF(current_setting('app.shipment_action', true), ''), '');
  who_kind text := coalesce(NULLIF(current_setting('app.order_actor_kind', true), ''), '');
  who_id text := coalesce(NULLIF(current_setting('app.order_actor_id', true), ''), '');
  at timestamptz := public.orders_now();
  t public.shipment_transitions%ROWTYPE;
  o_status text;
  o_method text;
  e_cash boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user <> 'arabfy_migrator' AND (NEW.status <> 'unfulfilled' OR NEW.attempts <> 0 OR NEW.cash_collected OR NEW.version <> 1) THEN
      RAISE EXCEPTION 'shipments.initial_state: a shipment is born in preparation, with no attempt and no cash' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.store_id <> OLD.store_id OR NEW.id <> OLD.id OR NEW.order_id <> OLD.order_id OR NEW.number <> OLD.number OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'shipments.immutable: what a shipment was made with does not change' USING ERRCODE = 'check_violation';
  END IF;
  NEW.version := OLD.version + 1;
  NEW.updated_at := at;
  IF NEW.status = OLD.status AND NEW.attempts = OLD.attempts AND NEW.cash_collected = OLD.cash_collected THEN
    RETURN NEW;
  END IF;
  IF who_kind = '' OR who_id = '' THEN
    RAISE EXCEPTION 'shipments.actor_missing: a change says who made it' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO t FROM public.shipment_transitions tr
   WHERE tr.action = act AND OLD.status = ANY (tr.from_status)
     AND (tr.attempts_below IS NULL OR OLD.attempts < tr.attempts_below)
     AND (tr.needs_cash IS NULL OR tr.needs_cash = OLD.cash_collected);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'shipments.transition_refused: % is not allowed from % (attempts %)', act, OLD.status, OLD.attempts USING ERRCODE = 'check_violation';
  END IF;
  e_cash := CASE t.cash WHEN 'collect' THEN true WHEN 'uncollect' THEN false ELSE OLD.cash_collected END;
  IF NEW.status <> t.to_status OR NEW.attempts <> OLD.attempts + t.attempts_delta OR NEW.cash_collected <> e_cash THEN
    RAISE EXCEPTION 'shipments.transition_mismatch: % leads to %/%/%, not to %/%/%', act, t.to_status, OLD.attempts + t.attempts_delta, e_cash,
      NEW.status, NEW.attempts, NEW.cash_collected USING ERRCODE = 'check_violation';
  END IF;
  SELECT o.status, o.payment_method INTO o_status, o_method FROM public.orders o WHERE o.store_id = OLD.store_id AND o.id = OLD.order_id;
  IF act <> 'cancel' AND NOT (o_status = 'confirmed' OR (t.correction AND o_status = 'completed')) THEN
    RAISE EXCEPTION 'shipments.order_not_live: % needs a confirmed order, not %', act, o_status USING ERRCODE = 'check_violation';
  END IF;
  IF t.cash <> 'keep' AND o_method <> 'cod' THEN
    RAISE EXCEPTION 'shipments.cash_unexpected: only cash on delivery is collected by shipment' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.shipment_events (store_id, shipment_id, order_id, at, actor_kind, actor_id, action, from_status, to_status, note)
  VALUES (NEW.store_id, NEW.id, NEW.order_id, at, who_kind, who_id, act, OLD.status, NEW.status, coalesce(current_setting('app.order_reason', true), ''));
  RETURN NEW;
END
$$;
CREATE TRIGGER shipments_guard BEFORE INSERT OR UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION shipments_guard();

-- Lines move only while their shipment is still a draft, and only inside the order they belong to.
CREATE FUNCTION shipment_lines_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  s_status text;
  s_order uuid;
  l_order uuid;
  l_qty integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT s.status INTO s_status FROM public.shipments s WHERE s.store_id = OLD.store_id AND s.id = OLD.shipment_id;
    IF s_status <> 'unfulfilled' THEN
      RAISE EXCEPTION 'shipments.lines_locked: the lines of a shipment that left do not change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  SELECT s.status, s.order_id INTO s_status, s_order FROM public.shipments s WHERE s.store_id = NEW.store_id AND s.id = NEW.shipment_id;
  SELECT l.order_id, l.quantity INTO l_order, l_qty FROM public.order_lines l WHERE l.store_id = NEW.store_id AND l.id = NEW.order_line_id;
  IF s_order IS DISTINCT FROM l_order THEN
    RAISE EXCEPTION 'shipments.line_foreign: a shipment holds lines of its own order only' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.shipment_id <> OLD.shipment_id OR NEW.order_line_id <> OLD.order_line_id) THEN
    RAISE EXCEPTION 'shipments.immutable: a line row keeps its shipment and its order line' USING ERRCODE = 'check_violation';
  END IF;
  IF s_status <> 'unfulfilled' AND current_user <> 'arabfy_migrator' THEN
    RAISE EXCEPTION 'shipments.lines_locked: the lines of a shipment that left do not change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.quantity > l_qty THEN
    RAISE EXCEPTION 'shipments.quantity_above_ordered: a shipment cannot hold more than the order has' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER shipment_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON shipment_lines FOR EACH ROW EXECUTE FUNCTION shipment_lines_guard();

-- Every order is born with one draft shipment holding all its lines: a line added to an order joins it.
CREATE FUNCTION order_lines_shipment() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  sid uuid;
BEGIN
  SELECT s.id INTO sid FROM public.shipments s WHERE s.store_id = NEW.store_id AND s.order_id = NEW.order_id AND s.number = 1;
  IF sid IS NULL THEN
    sid := gen_random_uuid();
    INSERT INTO public.shipments (store_id, id, order_id, number, created_at, updated_at)
    VALUES (NEW.store_id, sid, NEW.order_id, 1, public.orders_now(), public.orders_now());
  END IF;
  INSERT INTO public.shipment_lines (store_id, shipment_id, order_line_id, quantity) VALUES (NEW.store_id, sid, NEW.id, NEW.quantity);
  RETURN NEW;
END
$$;
CREATE TRIGGER order_lines_shipment AFTER INSERT ON order_lines FOR EACH ROW EXECUTE FUNCTION order_lines_shipment();

-- At the end of the transaction: the lines of the order are split exactly (no more, no less, none empty), the order's delivery
-- status is the derived one, and cash on delivery is collected only when every parcel that stayed has its cash.
CREATE FUNCTION shipments_check() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  sid uuid;
  oid uuid;
  o public.orders%ROWTYPE;
  d record;
BEGIN
  IF TG_TABLE_NAME = 'shipments' THEN
    sid := coalesce(NEW.id, OLD.id); oid := coalesce(NEW.order_id, OLD.order_id);
  ELSE
    sid := coalesce(NEW.shipment_id, OLD.shipment_id);
    SELECT s.order_id INTO oid FROM public.shipments s WHERE s.store_id = coalesce(NEW.store_id, OLD.store_id) AND s.id = sid;
  END IF;
  SELECT * INTO o FROM public.orders x WHERE x.store_id = coalesce(NEW.store_id, OLD.store_id) AND x.id = oid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (
    SELECT 1 FROM public.order_lines l
     WHERE l.store_id = o.store_id AND l.order_id = o.id
       AND l.quantity <> coalesce((SELECT sum(sl.quantity) FROM public.shipment_lines sl JOIN public.shipments s ON s.store_id = sl.store_id AND s.id = sl.shipment_id
                                    WHERE sl.store_id = l.store_id AND sl.order_line_id = l.id AND s.status <> 'cancelled' AND NOT (s.status = 'returned_to_merchant' AND s.redraft_id IS NOT NULL)), 0)
  ) AND o.status NOT IN ('rejected', 'expired', 'cancelled')
    AND EXISTS (SELECT 1 FROM public.shipments s WHERE s.store_id = o.store_id AND s.order_id = o.id AND s.status NOT IN ('cancelled', 'returned_to_merchant')) THEN
    RAISE EXCEPTION 'shipments.lines_not_split: the shipments of an order hold exactly what it ordered' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.shipments s WHERE s.store_id = o.store_id AND s.order_id = o.id AND s.status <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM public.shipment_lines sl WHERE sl.store_id = s.store_id AND sl.shipment_id = s.id)
  ) THEN
    RAISE EXCEPTION 'shipments.empty: a shipment holds at least one line' USING ERRCODE = 'check_violation';
  END IF;
  IF o.status IN ('pending_confirmation', 'confirmed', 'completed', 'returned') THEN
    SELECT * INTO d FROM public.orders_shipments_derive(o.store_id, o.id);
    IF o.status <> 'returned' AND (o.fulfilment_status <> d.out_fulfilment OR o.delivery_attempts <> d.out_attempts) THEN
      RAISE EXCEPTION 'shipments.order_out_of_step: the order is % (%), its shipments say % (%)', o.fulfilment_status, o.delivery_attempts, d.out_fulfilment, d.out_attempts
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF o.payment_method = 'cod' AND o.payment_status = 'collected' AND o.status IN ('confirmed', 'completed') AND EXISTS (
    SELECT 1 FROM public.shipments s WHERE s.store_id = o.store_id AND s.order_id = o.id AND s.status NOT IN ('cancelled', 'returned_to_merchant')
       AND NOT (s.status = 'delivered' AND s.cash_collected)
  ) THEN
    RAISE EXCEPTION 'shipments.cash_missing: the cash of the order is collected only when every parcel that stayed has its cash' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER shipments_check AFTER INSERT OR UPDATE ON shipments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipments_check();
CREATE CONSTRAINT TRIGGER shipment_lines_check AFTER INSERT OR UPDATE OR DELETE ON shipment_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipments_check();
