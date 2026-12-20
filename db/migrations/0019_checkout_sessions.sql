-- m5 checkout pages: the checkout session (spec 10.2). The store host's "checkout"
-- form makes one; the shopper is sent to checkout.<stores domain>/c/<token>, which is
-- the only place the token exists. Runs as arabfy_migrator, backward-compatible: it
-- adds a table and touches no existing one.
--
--   * the token is 128 random bits, kept as its SHA-256 only (like a cart's), unique
--     across stores because the checkout host does not know the store before it
--     looks the session up;
--   * the lines are copied from the cart when the session is made, so what the
--     shopper confirms is what they saw, and a second submit of the same order can be
--     replayed whatever happened to the cart since. Prices are never kept: they are
--     read when the order is made (spec 10.1);
--   * single use: `consumed_at` and `consumed_key` are set in the same transaction
--     that makes the order, so a session has made at most one order and only the
--     idempotency key that made it may ask again (the answer is the same order);
--   * `form_key` is the idempotency key the page puts in its hidden field.

CREATE TABLE checkout_sessions (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  cart_id uuid,
  token_hash text NOT NULL,
  form_key text NOT NULL,
  lines jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  consumed_key text,
  PRIMARY KEY (store_id, id),
  CONSTRAINT checkout_sessions_token_key UNIQUE (token_hash),
  CONSTRAINT checkout_sessions_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT checkout_sessions_form_key_check CHECK (char_length(form_key) BETWEEN 16 AND 100),
  CONSTRAINT checkout_sessions_lines_check CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) BETWEEN 1 AND 100),
  CONSTRAINT checkout_sessions_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT checkout_sessions_consumed_check CHECK ((consumed_at IS NULL) = (consumed_key IS NULL)),
  CONSTRAINT checkout_sessions_cart_fkey FOREIGN KEY (store_id, cart_id)
    REFERENCES carts (store_id, id) ON DELETE SET NULL (cart_id)
);
CREATE INDEX checkout_sessions_cart_idx ON checkout_sessions (store_id, cart_id);
CREATE INDEX checkout_sessions_expiry_idx ON checkout_sessions (expires_at);

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_sessions
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The checkout host knows a token and no store: the platform role finds the store
-- from the hash, then everything else runs inside withStore (spec 7.1). It reads
-- three columns and nothing else (the third is the sweeper's list).
REVOKE SELECT ON checkout_sessions FROM arabfy_platform;
GRANT SELECT (store_id, token_hash, expires_at) ON checkout_sessions TO arabfy_platform;
CREATE POLICY platform_read ON checkout_sessions FOR SELECT TO arabfy_platform USING (true);
