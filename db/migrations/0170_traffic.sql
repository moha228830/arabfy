-- Spec 18.11 (m25 part B): visits counted without personal data. A visitor is a hash of the day's salt, the store, the
-- address and the browser; the address and the browser are never kept. A hit is one upsert of the visitor's live
-- session and one append to a table split by day of an eight-day ring with a tiny block index; a job rolls the hits into
-- sessions and hourly numbers, and empties the days that are old. No table is made or removed while the program runs. Runs as arabfy_migrator. Adds only.

-- The salt of each day. A past day's salt is deleted, so an old hash cannot be computed again. A PLATFORM table: no store_id.
CREATE TABLE traffic_salts (
  day date PRIMARY KEY,
  salt bytea NOT NULL,
  CONSTRAINT traffic_salts_length_check CHECK (octet_length(salt) = 32)
);
REVOKE ALL ON traffic_salts FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT ON traffic_salts TO arabfy_app;

-- The session a visitor is in now. One row per visitor per store, updated in place (no index on what changes).
CREATE TABLE traffic_live (
  store_id uuid NOT NULL,
  visitor bytea NOT NULL,
  session_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  source text NOT NULL,
  utm_source text NOT NULL,
  utm_medium text NOT NULL,
  utm_campaign text NOT NULL,
  PRIMARY KEY (store_id, visitor),
  CONSTRAINT traffic_live_visitor_check CHECK (octet_length(visitor) = 16)
) WITH (fillfactor = 80);
ALTER TABLE traffic_live ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_live FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_live USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_live TO arabfy_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON traffic_live FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON traffic_live TO arabfy_app;

-- The hits themselves, append only. Kept a few days; no visitor hash and no address in them. `slot` is the day of `at`
-- on a ring of eight (the check holds it to that), so an old day is emptied with TRUNCATE and nothing is ever created.
CREATE TABLE traffic_hits (
  store_id uuid NOT NULL,
  slot smallint NOT NULL,
  at timestamptz NOT NULL,
  session_id uuid NOT NULL,
  kind text NOT NULL,
  page text,
  subject_id uuid,
  product_id uuid,
  source text NOT NULL,
  utm_source text NOT NULL,
  utm_medium text NOT NULL,
  utm_campaign text NOT NULL,
  device text NOT NULL,
  first_of_day boolean NOT NULL,
  CONSTRAINT traffic_hits_kind_check CHECK (kind IN ('view', 'cart_add', 'checkout')),
  CONSTRAINT traffic_hits_slot_check CHECK (slot = (((at AT TIME ZONE 'UTC')::date - DATE '2000-01-01') % 8)::smallint)
) PARTITION BY LIST (slot);
CREATE INDEX traffic_hits_at_brin ON traffic_hits USING brin (at);
ALTER TABLE traffic_hits ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_hits FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_hits USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_hits TO arabfy_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON traffic_hits FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
-- A read is bound to the store by the policy like any tenant table's: with no store id it finds nothing.
GRANT SELECT, INSERT ON traffic_hits TO arabfy_app;

-- The eight days of the ring. A partition is reached through its parent only; each is closed like the parent all the same.
DO $$
DECLARE
  part text;
BEGIN
  FOR n IN 0..7 LOOP
    part := 'traffic_hits_' || n;
    EXECUTE format('CREATE TABLE %I PARTITION OF traffic_hits FOR VALUES IN (%s)', part, n);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', part);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', part);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)$p$, part);
    EXECUTE format('CREATE POLICY traffic_maintenance ON %I TO arabfy_migrator USING (true) WITH CHECK (true)', part);
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render', part);
    EXECUTE format('GRANT SELECT ON %I TO arabfy_app', part);
  END LOOP;
END
$$;

-- One row per session, made by the roll-up from the hits. `orders` counts the orders placed from it.
CREATE TABLE traffic_sessions (
  store_id uuid NOT NULL,
  session_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  source text NOT NULL,
  utm_source text NOT NULL,
  utm_medium text NOT NULL,
  utm_campaign text NOT NULL,
  device text NOT NULL,
  landing_page text,
  landing_id uuid,
  first_of_day boolean NOT NULL,
  viewed_product boolean NOT NULL,
  carted boolean NOT NULL,
  checkout boolean NOT NULL,
  orders integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, session_id)
);
CREATE INDEX traffic_sessions_time_idx ON traffic_sessions (store_id, started_at);
CREATE INDEX traffic_sessions_age_idx ON traffic_sessions (started_at);

CREATE TABLE traffic_session_products (
  store_id uuid NOT NULL,
  session_id uuid NOT NULL,
  product_id uuid NOT NULL,
  viewed boolean NOT NULL,
  carted boolean NOT NULL,
  PRIMARY KEY (store_id, session_id, product_id)
);

-- The orders placed from a session, written by the order's own insert (0171).
CREATE TABLE traffic_order_events (
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  session_id uuid NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id)
);
CREATE INDEX traffic_order_events_session_idx ON traffic_order_events (store_id, session_id);
CREATE INDEX traffic_order_events_at_idx ON traffic_order_events (at);

-- The session a cart was made in: what ties add-to-cart, checkout and the order to it.
CREATE TABLE traffic_carts (
  store_id uuid NOT NULL,
  cart_id uuid NOT NULL,
  session_id uuid NOT NULL,
  source text NOT NULL,
  utm_source text NOT NULL,
  utm_medium text NOT NULL,
  utm_campaign text NOT NULL,
  device text NOT NULL,
  bound_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, cart_id)
);
CREATE INDEX traffic_carts_age_idx ON traffic_carts (bound_at);

-- Hourly (UTC) numbers per store, by one dimension: the sessions that began in the hour.
CREATE TABLE traffic_hourly (
  store_id uuid NOT NULL,
  hour timestamptz NOT NULL,
  dim text NOT NULL,
  key text NOT NULL,
  sessions integer NOT NULL,
  visitors integer NOT NULL,
  viewed integer NOT NULL,
  carted integer NOT NULL,
  checkout integer NOT NULL,
  ordered integer NOT NULL,
  orders integer NOT NULL,
  PRIMARY KEY (store_id, hour, dim, key),
  CONSTRAINT traffic_hourly_dim_check CHECK (dim IN ('total', 'source', 'campaign', 'landing', 'device'))
);
CREATE TABLE traffic_product_hourly (
  store_id uuid NOT NULL,
  hour timestamptz NOT NULL,
  product_id uuid NOT NULL,
  viewed integer NOT NULL,
  carted integer NOT NULL,
  PRIMARY KEY (store_id, hour, product_id)
);

ALTER TABLE traffic_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_sessions USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_sessions TO arabfy_migrator USING (true) WITH CHECK (true);
ALTER TABLE traffic_session_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_session_products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_session_products USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_session_products TO arabfy_migrator USING (true) WITH CHECK (true);
ALTER TABLE traffic_order_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_order_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_order_events USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_order_events TO arabfy_migrator USING (true) WITH CHECK (true);
ALTER TABLE traffic_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_carts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_carts USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_carts TO arabfy_migrator USING (true) WITH CHECK (true);
ALTER TABLE traffic_hourly ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_hourly FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_hourly USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_hourly TO arabfy_migrator USING (true) WITH CHECK (true);
ALTER TABLE traffic_product_hourly ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_product_hourly FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_product_hourly USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_product_hourly TO arabfy_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON traffic_sessions, traffic_session_products, traffic_order_events, traffic_carts, traffic_hourly, traffic_product_hourly FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON traffic_sessions, traffic_session_products, traffic_order_events, traffic_carts, traffic_hourly, traffic_product_hourly TO arabfy_app;
GRANT INSERT ON traffic_order_events, traffic_carts TO arabfy_app;

-- What the roll-up has read so far, and the hours it is computing again (both only ever used inside it).
CREATE TABLE traffic_rollup_state (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  upto timestamptz NOT NULL
);
INSERT INTO traffic_rollup_state (upto) VALUES ('-infinity');
REVOKE ALL ON traffic_rollup_state FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
CREATE TABLE traffic_dirty_hours (store_id uuid NOT NULL, hour timestamptz NOT NULL, PRIMARY KEY (store_id, hour));
ALTER TABLE traffic_dirty_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE traffic_dirty_hours FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON traffic_dirty_hours USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid) WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY traffic_maintenance ON traffic_dirty_hours TO arabfy_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON traffic_dirty_hours FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON traffic_dirty_hours TO arabfy_app;

-- Empties the days of the ring that are older than three days and that the roll-up has read, and forgets what has no
-- use any more. Safe to run again at any time. Returns how many days it emptied.
CREATE FUNCTION traffic_maintain(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  today date := (p_now AT TIME ZONE 'UTC')::date;
  done timestamptz;
  newest timestamptz;
  part text;
  emptied integer := 0;
BEGIN
  SELECT upto INTO done FROM public.traffic_rollup_state;
  FOR n IN 0..7 LOOP
    part := 'traffic_hits_' || n;
    EXECUTE format('SELECT max(at) FROM public.%I', part) INTO newest;
    IF newest IS NOT NULL AND (newest AT TIME ZONE 'UTC')::date < today - 3 AND newest < done THEN
      EXECUTE format('TRUNCATE public.%I', part);
      emptied := emptied + 1;
    END IF;
  END LOOP;

  DELETE FROM public.traffic_salts WHERE day < today;
  DELETE FROM public.traffic_live WHERE last_at < p_now - interval '24 hours';
  DELETE FROM public.traffic_carts WHERE bound_at < p_now - interval '40 days';
  DELETE FROM public.traffic_order_events WHERE at < p_now - interval '40 days';
  -- A whole day goes at once, so an hour that is computed again is never computed from half of its sessions.
  DELETE FROM public.traffic_session_products p USING public.traffic_sessions s
   WHERE p.store_id = s.store_id AND p.session_id = s.session_id AND s.started_at < date_trunc('day', p_now - interval '40 days', 'UTC');
  DELETE FROM public.traffic_sessions WHERE started_at < date_trunc('day', p_now - interval '40 days', 'UTC');
  RETURN emptied;
END
$$;

-- Reads the hits (and orders) since the last run, at most one hour of them and none newer than 15 seconds (a hit still
-- committing), into sessions, then computes again the hours those sessions began in. Returns how many hours it computed,
-- or -1 when there is nothing new. Running it twice over the same window changes nothing.
CREATE FUNCTION traffic_rollup(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  from_at timestamptz;
  to_at timestamptz;
  first_at timestamptz;
  hours integer;
BEGIN
  SELECT upto INTO from_at FROM public.traffic_rollup_state FOR UPDATE;
  to_at := p_now - interval '15 seconds';
  -- Skip the quiet time: start at the first hit or order not yet read.
  SELECT least((SELECT min(at) FROM public.traffic_hits WHERE at >= from_at), (SELECT min(at) FROM public.traffic_order_events WHERE at >= from_at)) INTO first_at;
  IF first_at IS NULL OR first_at >= to_at THEN
    -- Nothing to read up to here: the days before are read, so their days can be emptied.
    UPDATE public.traffic_rollup_state SET upto = greatest(upto, to_at);
    RETURN -1;
  END IF;
  from_at := greatest(from_at, first_at);
  to_at := least(to_at, from_at + interval '1 hour');

  INSERT INTO public.traffic_sessions AS s (store_id, session_id, started_at, source, utm_source, utm_medium, utm_campaign, device, landing_page, landing_id, first_of_day, viewed_product, carted, checkout)
  SELECT h.store_id, h.session_id, min(h.at),
         (array_agg(h.source ORDER BY h.at))[1], (array_agg(h.utm_source ORDER BY h.at))[1], (array_agg(h.utm_medium ORDER BY h.at))[1], (array_agg(h.utm_campaign ORDER BY h.at))[1],
         (array_agg(h.device ORDER BY h.at))[1],
         (array_agg(h.page ORDER BY h.at) FILTER (WHERE h.kind = 'view'))[1], (array_agg(h.subject_id ORDER BY h.at) FILTER (WHERE h.kind = 'view'))[1],
         bool_or(h.first_of_day), bool_or(h.kind = 'view' AND h.page = 'product'), bool_or(h.kind = 'cart_add'), bool_or(h.kind = 'checkout')
    FROM public.traffic_hits h WHERE h.at >= from_at AND h.at < to_at
   GROUP BY h.store_id, h.session_id
  ON CONFLICT (store_id, session_id) DO UPDATE
    SET started_at = least(s.started_at, excluded.started_at),
        landing_page = CASE WHEN s.landing_page IS NULL THEN excluded.landing_page ELSE s.landing_page END,
        landing_id = CASE WHEN s.landing_page IS NULL THEN excluded.landing_id ELSE s.landing_id END,
        first_of_day = s.first_of_day OR excluded.first_of_day,
        viewed_product = s.viewed_product OR excluded.viewed_product,
        carted = s.carted OR excluded.carted,
        checkout = s.checkout OR excluded.checkout;

  INSERT INTO public.traffic_session_products AS p (store_id, session_id, product_id, viewed, carted)
  SELECT h.store_id, h.session_id, h.product_id, bool_or(h.kind = 'view'), bool_or(h.kind = 'cart_add')
    FROM public.traffic_hits h WHERE h.at >= from_at AND h.at < to_at AND h.product_id IS NOT NULL
   GROUP BY h.store_id, h.session_id, h.product_id
  ON CONFLICT (store_id, session_id, product_id) DO UPDATE SET viewed = p.viewed OR excluded.viewed, carted = p.carted OR excluded.carted;

  UPDATE public.traffic_sessions s SET orders = (SELECT count(*) FROM public.traffic_order_events e WHERE e.store_id = s.store_id AND e.session_id = s.session_id)
   WHERE (s.store_id, s.session_id) IN (SELECT e.store_id, e.session_id FROM public.traffic_order_events e WHERE e.at >= from_at AND e.at < to_at);

  INSERT INTO public.traffic_dirty_hours (store_id, hour)
  SELECT DISTINCT s.store_id, date_trunc('hour', s.started_at, 'UTC') FROM public.traffic_sessions s
   WHERE (s.store_id, s.session_id) IN (SELECT h.store_id, h.session_id FROM public.traffic_hits h WHERE h.at >= from_at AND h.at < to_at
                                        UNION SELECT e.store_id, e.session_id FROM public.traffic_order_events e WHERE e.at >= from_at AND e.at < to_at)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS hours = ROW_COUNT;

  DELETE FROM public.traffic_hourly t USING public.traffic_dirty_hours d WHERE t.store_id = d.store_id AND t.hour = d.hour;
  INSERT INTO public.traffic_hourly (store_id, hour, dim, key, sessions, visitors, viewed, carted, checkout, ordered, orders)
  SELECT d.store_id, d.hour, v.dim, v.key,
         count(*), count(*) FILTER (WHERE s.first_of_day),
         -- A step counts a session that reached it or a later one, so the funnel never widens downwards.
         count(*) FILTER (WHERE s.viewed_product OR s.carted OR s.checkout OR s.orders > 0),
         count(*) FILTER (WHERE s.carted OR s.checkout OR s.orders > 0),
         count(*) FILTER (WHERE s.checkout OR s.orders > 0),
         count(*) FILTER (WHERE s.orders > 0),
         sum(s.orders)
    FROM public.traffic_dirty_hours d
    JOIN public.traffic_sessions s ON s.store_id = d.store_id AND s.started_at >= d.hour AND s.started_at < d.hour + interval '1 hour'
   CROSS JOIN LATERAL (VALUES
           ('total', ''),
           ('source', s.source),
           ('device', s.device),
           ('landing', CASE WHEN s.landing_page IS NULL THEN NULL ELSE s.landing_page || ':' || coalesce(s.landing_id::text, '') END),
           ('campaign', CASE WHEN s.utm_campaign = '' THEN NULL ELSE s.utm_campaign || chr(9) || s.utm_source || chr(9) || s.utm_medium END)
         ) AS v(dim, key)
   WHERE v.key IS NOT NULL
   GROUP BY d.store_id, d.hour, v.dim, v.key;

  DELETE FROM public.traffic_product_hourly t USING public.traffic_dirty_hours d WHERE t.store_id = d.store_id AND t.hour = d.hour;
  INSERT INTO public.traffic_product_hourly (store_id, hour, product_id, viewed, carted)
  SELECT d.store_id, d.hour, p.product_id, count(*) FILTER (WHERE p.viewed), count(*) FILTER (WHERE p.carted)
    FROM public.traffic_dirty_hours d
    JOIN public.traffic_sessions s ON s.store_id = d.store_id AND s.started_at >= d.hour AND s.started_at < d.hour + interval '1 hour'
    JOIN public.traffic_session_products p ON p.store_id = s.store_id AND p.session_id = s.session_id
   GROUP BY d.store_id, d.hour, p.product_id;

  DELETE FROM public.traffic_dirty_hours;
  UPDATE public.traffic_rollup_state SET upto = to_at;
  RETURN hours;
END
$$;

REVOKE ALL ON FUNCTION traffic_maintain(timestamptz), traffic_rollup(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION traffic_maintain(timestamptz), traffic_rollup(timestamptz) TO arabfy_app;
