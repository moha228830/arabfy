-- Spec 18.16 (m27 part C): cash-on-delivery confirmation. Runs as arabfy_migrator. Adds only. A table of its own: the order's
-- state machine is not touched. No name, phone or text is kept.

CREATE TABLE confirmation_settings (
  store_id uuid NOT NULL REFERENCES stores (id),
  mode text NOT NULL DEFAULT 'off',
  risk_threshold integer NOT NULL DEFAULT 60,
  -- On: a «confirm» reply confirms the order, a «cancel» reply rejects it. Off: the order is only marked.
  auto_confirm boolean NOT NULL DEFAULT false,
  auto_cancel boolean NOT NULL DEFAULT false,
  no_reply_hours integer NOT NULL DEFAULT 24,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id),
  CONSTRAINT confirmation_settings_mode_check CHECK (mode IN ('off', 'all', 'risk')),
  CONSTRAINT confirmation_settings_threshold_check CHECK (risk_threshold BETWEEN 1 AND 100),
  CONSTRAINT confirmation_settings_hours_check CHECK (no_reply_hours BETWEEN 1 AND 168)
);
ALTER TABLE confirmation_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE confirmation_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON confirmation_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON confirmation_settings FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON confirmation_settings TO arabfy_app;

CREATE TABLE order_confirmations (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  -- queued: a new order waiting for the decision and the send; requested: the message went out; delivered: it reached the
  -- phone; confirmed, declined: the shopper answered; no_reply: the time passed; failed: it could not be sent.
  state text NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  -- When a message was last handed to the queue (the resend limit).
  last_request_at timestamptz,
  requested_at timestamptz,
  delivered_at timestamptz,
  confirmed_at timestamptz,
  declined_at timestamptz,
  no_reply_at timestamptz,
  -- What the base did with the shopper's answer.
  outcome text,
  PRIMARY KEY (store_id, order_id),
  CONSTRAINT order_confirmations_state_check CHECK (state IN ('queued', 'requested', 'delivered', 'confirmed', 'declined', 'no_reply', 'failed')),
  CONSTRAINT order_confirmations_outcome_check CHECK (outcome IS NULL OR outcome IN ('confirmed_order', 'rejected_order', 'marked', 'order_moved'))
);
CREATE INDEX order_confirmations_state_idx ON order_confirmations (store_id, state, created_at DESC);
CREATE INDEX order_confirmations_queued_idx ON order_confirmations (next_attempt_at) WHERE state = 'queued';
CREATE INDEX order_confirmations_waiting_idx ON order_confirmations (requested_at) WHERE state IN ('requested', 'delivered');
ALTER TABLE order_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_confirmations
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON order_confirmations FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE, DELETE ON order_confirmations TO arabfy_app;
GRANT SELECT (store_id, order_id, state, next_attempt_at, requested_at) ON order_confirmations TO arabfy_platform;
CREATE POLICY platform_read ON order_confirmations FOR SELECT TO arabfy_platform USING (state IN ('queued', 'requested', 'delivered'));
