-- Spec 18.16 (m27 part C): pixels. Runs as arabfy_migrator. Adds only: new tables, one view and triggers that bump the store's
-- page revision (spec 11.6), because which pixels a page carries is part of the page.
--
-- No personal data is kept here: the consent switch, which orders already fired their purchase event, and which orders still
-- wait to be reported to Meta from the server.

CREATE TABLE pixel_settings (
  store_id uuid NOT NULL REFERENCES stores (id),
  -- On: pixels load only after the shopper accepts.
  cookie_banner boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id)
);
ALTER TABLE pixel_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE pixel_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pixel_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON pixel_settings FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON pixel_settings TO arabfy_app;

-- One row per order whose Purchase event a browser already claimed (PXL: once per order).
CREATE TABLE pixel_purchase_claims (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id)
);
ALTER TABLE pixel_purchase_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE pixel_purchase_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pixel_purchase_claims
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON pixel_purchase_claims FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT ON pixel_purchase_claims TO arabfy_app;

-- The server's Purchase events for Meta (Conversions API): one per order, sent by a background job.
CREATE TABLE pixel_server_events (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  -- A code, never a message.
  last_error text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT pixel_server_events_status_check CHECK (status IN ('pending', 'sent', 'skipped', 'dead')),
  CONSTRAINT pixel_server_events_attempts_check CHECK (attempts >= 0),
  CONSTRAINT pixel_server_events_error_check CHECK (char_length(last_error) <= 200)
);
CREATE INDEX pixel_server_events_due_idx ON pixel_server_events (next_attempt_at) WHERE status = 'pending';
ALTER TABLE pixel_server_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE pixel_server_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pixel_server_events
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON pixel_server_events FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON pixel_server_events TO arabfy_app;
-- The worker sees, across stores, which rows are due and nothing more.
GRANT SELECT (store_id, order_id, status, next_attempt_at) ON pixel_server_events TO arabfy_platform;
CREATE POLICY platform_read ON pixel_server_events FOR SELECT TO arabfy_platform USING (status = 'pending');

-- The enabled tracking apps of a store: what the pages of that store may load. The settings hold IDs only, never a key.
CREATE VIEW pub_apps_tracking WITH (security_barrier = true) AS
SELECT store_id, app_id, settings, secret_hints FROM app_installs WHERE kind = 'tracking' AND state = 'enabled';
REVOKE ALL ON pub_apps_tracking FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_apps_tracking TO arabfy_app;

-- What the marketing apps read of an order and its customer: the other modules' tables are theirs, so they publish views.
CREATE VIEW pub_orders_marketing WITH (security_barrier = true) AS
SELECT store_id, id, number, status, fulfilment_status, payment_method, total_minor, currency, language, phone, contact_email,
       tracking_token, customer_id, created_at
  FROM orders;
REVOKE ALL ON pub_orders_marketing FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_orders_marketing TO arabfy_app;

CREATE VIEW pub_customers_marketing WITH (security_barrier = true) AS
SELECT store_id, id, marketing_consent FROM customers;
REVOKE ALL ON pub_customers_marketing FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_customers_marketing TO arabfy_app;

-- Which pixels a page carries is part of the page: a change to them moves the store's revision.
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON pixel_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON pixel_settings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.cookie_banner IS DISTINCT FROM NEW.cookie_banner)
  EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_app AFTER UPDATE ON app_installs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.kind = 'tracking' AND (OLD.state IS DISTINCT FROM NEW.state OR OLD.settings IS DISTINCT FROM NEW.settings))
  EXECUTE FUNCTION store_revision_bump();
