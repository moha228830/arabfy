-- Spec 18.15 (m27 B; UPS-1 to UPS-12): the offer after a purchase and its two-version test. Runs as arabfy_migrator. Adds only.
CREATE TABLE offers (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name text NOT NULL,
  trigger_kind text NOT NULL,
  -- The product or the collection (category) of the trigger; null for any order.
  trigger_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  status text NOT NULL DEFAULT 'draft',
  -- The share of orders shown version a, in percent; ignored with one version.
  split_percent smallint NOT NULL DEFAULT 50,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT offers_name_check CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  CONSTRAINT offers_trigger_check CHECK (trigger_kind IN ('any', 'product', 'category') AND ((trigger_kind = 'any') = (trigger_id IS NULL))),
  CONSTRAINT offers_status_check CHECK (status IN ('draft', 'active', 'paused')),
  CONSTRAINT offers_split_check CHECK (split_percent BETWEEN 1 AND 99)
);
-- One live offer per trigger.
CREATE UNIQUE INDEX offers_live_key ON offers (store_id, trigger_kind, coalesce(trigger_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE status = 'active';

CREATE TABLE offer_versions (
  store_id uuid NOT NULL REFERENCES stores (id),
  offer_id uuid NOT NULL,
  code text NOT NULL,
  product_id uuid NOT NULL,
  -- null: the first variant of the product.
  variant_id uuid,
  percent numeric(5, 2) NOT NULL,
  headline_ar text NOT NULL DEFAULT '',
  headline_en text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, offer_id, code),
  FOREIGN KEY (store_id, offer_id) REFERENCES offers (store_id, id) ON DELETE CASCADE,
  CONSTRAINT offer_versions_code_check CHECK (code IN ('a', 'b')),
  CONSTRAINT offer_versions_percent_check CHECK (percent > 0 AND percent <= 90),
  CONSTRAINT offer_versions_text_check CHECK (char_length(headline_ar) <= 120 AND char_length(headline_en) <= 120)
);

-- One row per order shown the offer: a reload adds nothing.
CREATE TABLE offer_views (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  version text NOT NULL,
  shown_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_kind text,
  -- The order that carries the accepted line: the same one (cash on delivery), or the linked one that a card payment makes.
  accepted_order_id uuid,
  amount_minor bigint,
  PRIMARY KEY (store_id, order_id),
  FOREIGN KEY (store_id, offer_id) REFERENCES offers (store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT offer_views_kind_check CHECK (accepted_kind IS NULL OR accepted_kind IN ('same_order', 'linked'))
);
CREATE INDEX offer_views_offer_idx ON offer_views (store_id, offer_id, version);
ALTER TABLE offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE offers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offers
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE offer_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offer_versions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE offer_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer_views FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON offer_views
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
