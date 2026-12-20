-- m7 policies and product metrics: the store's own policy texts (return, privacy,
-- contact) and the funnel_events table of spec 18. Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6): two new tables, nothing
-- renamed or dropped.

-- ---------------------------------------------------------------------------
-- store_policies (spec 14, "policy pages"): one row per store and kind, written
-- by the merchant in both languages. A store with no row shows the template the
-- application builds from its profile; the row is what the merchant changed.
-- Plain text, never HTML: the storefront escapes it when it draws it.
-- ---------------------------------------------------------------------------
CREATE TABLE store_policies (
  store_id uuid NOT NULL REFERENCES stores (id),
  kind text NOT NULL,
  body_ar text NOT NULL DEFAULT '',
  body_en text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL,
  updated_by uuid,
  PRIMARY KEY (store_id, kind),
  CONSTRAINT store_policies_kind_check CHECK (kind IN ('return', 'privacy', 'contact')),
  CONSTRAINT store_policies_body_ar_check CHECK (char_length(body_ar) <= 20000),
  CONSTRAINT store_policies_body_en_check CHECK (char_length(body_en) <= 20000)
);

ALTER TABLE store_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_policies
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- funnel_events (spec 18, "product metrics"): ids and instants only, never a
-- name, a phone, an address or an e-mail. A PLATFORM table on purpose: it spans
-- stores (a sign-up happens before any store exists) and is read only by the
-- platform admin through the platform role, so it has no store_id column; the
-- store an event is about is `store_ref`, a plain reference with no foreign key
-- so the numbers outlive a deleted store.
--
--   kind        what happened (the list below)
--   account_id  the merchant account, where the event is about one
--   store_ref   the store the event is about
--   subject_id  the order or build job the event is about
--   value       a count the kind defines: for ai_cost the cost in micro-dollars
--               spent by one model call or build; 0 for every other kind
--
-- Append only: the application role may INSERT and nothing else, and cannot read
-- it back (a read of every store's funnel is the platform role's, never a
-- tenant's; the id column alone is readable). `id` is given by the writer so a replayed event is a no-op.
-- ---------------------------------------------------------------------------
CREATE TABLE funnel_events (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  account_id uuid,
  store_ref uuid,
  subject_id uuid,
  value bigint NOT NULL DEFAULT 0,
  at timestamptz NOT NULL,
  CONSTRAINT funnel_events_kind_check CHECK (kind IN (
    'signed_up', 'store_created', 'store_published', 'product_added', 'cart_started',
    'order_placed', 'order_confirmed', 'order_expired', 'build_succeeded', 'build_failed',
    'ai_edit', 'ai_cost', 'rollback_used', 'merchant_active'
  )),
  CONSTRAINT funnel_events_value_check CHECK (value >= 0)
);
CREATE INDEX funnel_events_kind_at_idx ON funnel_events (kind, at);
CREATE INDEX funnel_events_store_idx ON funnel_events (store_ref, kind);

REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON funnel_events FROM arabfy_app, arabfy_render;
-- SELECT on the id column alone: ON CONFLICT (id) needs it to find the row it must not duplicate.
GRANT INSERT, SELECT (id) ON funnel_events TO arabfy_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON funnel_events FROM arabfy_platform;
GRANT SELECT ON funnel_events TO arabfy_platform;
