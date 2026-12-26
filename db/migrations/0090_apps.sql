-- Spec 18.4 (m20): the apps a store has installed. Runs as arabfy_migrator. Backward-compatible by construction
-- (spec section 6): new tables and one new function; no existing object changes.
--
-- An app is code in this repository (src/apps). This table holds only what a store chose: which app, in which step of its
-- life, with which non-secret settings. The keys are NOT here: they are sealed in store_secrets (0047) under the name
-- `app.<app id>.<field>`, and only the last four characters of each (when the key is long enough to hide the rest) are kept
-- here as a hint for the panel.
--
--   state   installed -> configured -> enabled <-> paused -> removed; a removed app can be installed again (the row is reused)
--   method  for a payment app, the payment method it takes (`card`); at most one app per store takes a method while it
--           is enabled or paused, so a notification always has one provider to read it
CREATE TABLE app_installs (
  store_id uuid NOT NULL REFERENCES stores (id),
  app_id text NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL,
  method text,
  state text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}',
  secret_hints jsonb NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1,
  installed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, app_id),
  CONSTRAINT app_installs_id_key UNIQUE (store_id, id),
  CONSTRAINT app_installs_app_check CHECK (app_id ~ '^[a-z][a-z0-9_]{0,39}$'),
  CONSTRAINT app_installs_kind_check CHECK (kind IN ('payment', 'shipping', 'tax_invoice', 'notifications', 'tracking')),
  CONSTRAINT app_installs_state_check CHECK (state IN ('installed', 'configured', 'enabled', 'paused', 'removed')),
  CONSTRAINT app_installs_method_check CHECK (method IS NULL OR method IN ('card')),
  CONSTRAINT app_installs_settings_check CHECK (jsonb_typeof(settings) = 'object' AND jsonb_typeof(secret_hints) = 'object'),
  CONSTRAINT app_installs_version_check CHECK (version >= 1)
);

CREATE UNIQUE INDEX app_installs_one_provider_per_method ON app_installs (store_id, method) WHERE method IS NOT NULL AND state IN ('enabled', 'paused');

ALTER TABLE app_installs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_installs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app_installs
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON app_installs FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON app_installs TO arabfy_app;

-- Which app kinds a plan allows (spec 14, 18.4). Payment and shipping are in every plan (owner decision); the other kinds
-- start on the second plan. A platform table like plans: the same for every store, changed only by a migration.
CREATE TABLE plan_app_kinds (
  plan_code text NOT NULL REFERENCES plans (code),
  kind text NOT NULL,
  PRIMARY KEY (plan_code, kind),
  CONSTRAINT plan_app_kinds_kind_check CHECK (kind IN ('payment', 'shipping', 'tax_invoice', 'notifications', 'tracking'))
);
INSERT INTO plan_app_kinds (plan_code, kind) VALUES
  ('starter', 'payment'), ('starter', 'shipping'),
  ('growth', 'payment'), ('growth', 'shipping'), ('growth', 'tax_invoice'), ('growth', 'notifications'), ('growth', 'tracking'),
  ('scale', 'payment'), ('scale', 'shipping'), ('scale', 'tax_invoice'), ('scale', 'notifications'), ('scale', 'tracking');
REVOKE ALL ON plan_app_kinds FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON plan_app_kinds TO arabfy_app, arabfy_platform;
