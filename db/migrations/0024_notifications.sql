-- m7 notifications (spec 14): the mails the platform sends from events, and the notices the merchant
-- reads in the panel. Runs as arabfy_migrator. Backward-compatible by construction (spec 6): it only
-- adds two tables.
--
-- Both tables are tenant tables (store_id, row level security enabled and forced, one tenant policy),
-- so no platform-owned table is added.
--
-- Delivery is at least once, with a unique key per notification (spec 14): a consumer that runs twice for
-- one event, or two workers that meet, write the same key twice and the second write is refused by the
-- database, not by code that may be skipped.

-- ---------------------------------------------------------------------------
-- The mail queue. A consumer writes a row in the transaction of the event it handles; a worker sends
-- the rows that are due, so a mail service that is down never fails the order (NTF-1).
-- ---------------------------------------------------------------------------
CREATE TABLE notification_mails (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  -- 'new_order:<event id>', 'reminder_1h:<order id>': one per notification, whatever the delivery count.
  idempotency_key text NOT NULL,
  kind text NOT NULL,
  -- Who it is for: the merchant (the store's owner) or the shopper who gave an address.
  recipient text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  -- The language the mail is written in: the store's for the merchant, the order's for the shopper.
  locale text NOT NULL,
  to_address text NOT NULL,
  -- What the template needs (order number, total, currency, store name): never a name, phone or address.
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  -- An error code, never a message: messages can carry the address.
  last_error text,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT notification_mails_key UNIQUE (store_id, idempotency_key),
  CONSTRAINT notification_mails_kind_check CHECK (kind IN ('new_order', 'reminder_1h', 'reminder_12h', 'order_confirmed', 'order_updated')),
  CONSTRAINT notification_mails_recipient_check CHECK (recipient IN ('merchant', 'shopper')),
  CONSTRAINT notification_mails_locale_check CHECK (locale IN ('ar', 'en')),
  -- sent: the mail service took it; skipped: it stopped being true before it was sent (a reminder for an
  -- order confirmed meanwhile); dead: it failed too many times and waits for a person.
  CONSTRAINT notification_mails_status_check CHECK (status IN ('pending', 'sent', 'skipped', 'dead')),
  CONSTRAINT notification_mails_address_check CHECK (char_length(to_address) BETWEEN 3 AND 254),
  CONSTRAINT notification_mails_attempts_check CHECK (attempts >= 0),
  CONSTRAINT notification_mails_sent_check CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX notification_mails_due_idx ON notification_mails (next_attempt_at) WHERE status = 'pending';
CREATE INDEX notification_mails_entity_idx ON notification_mails (store_id, entity_id);

ALTER TABLE notification_mails ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_mails FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notification_mails
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- The worker that sends enumerates, across stores, which stores have mail due, and sees four columns of the
-- pending rows and nothing else: not the address, not the order.
REVOKE SELECT ON notification_mails FROM arabfy_platform;
GRANT SELECT (store_id, id, status, next_attempt_at) ON notification_mails TO arabfy_platform;
CREATE POLICY platform_read ON notification_mails FOR SELECT TO arabfy_platform USING (status = 'pending');
-- A row is never rewritten into another notification, and never deleted by the application.
REVOKE UPDATE, DELETE ON notification_mails FROM arabfy_app;
GRANT UPDATE (status, attempts, next_attempt_at, last_error, sent_at) ON notification_mails TO arabfy_app;

-- ---------------------------------------------------------------------------
-- The panel's notices (spec 14): a new order, the result of a build job, low stock, an overdue order.
-- Stored as a kind and its values; the words are made when they are listed, in the reader's language.
-- ---------------------------------------------------------------------------
CREATE TABLE panel_notifications (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  idempotency_key text NOT NULL,
  kind text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL,
  read_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT panel_notifications_key UNIQUE (store_id, idempotency_key),
  CONSTRAINT panel_notifications_kind_check CHECK (kind IN ('new_order', 'build_result', 'low_stock', 'overdue_order')),
  CONSTRAINT panel_notifications_params_check CHECK (jsonb_typeof(params) = 'object')
);
CREATE INDEX panel_notifications_list_idx ON panel_notifications (store_id, created_at DESC, id DESC);
CREATE INDEX panel_notifications_unread_idx ON panel_notifications (store_id) WHERE read_at IS NULL;

ALTER TABLE panel_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE panel_notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON panel_notifications
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
-- Nothing here is read across stores: no platform policy, so the platform role sees no row.
REVOKE UPDATE, DELETE ON panel_notifications FROM arabfy_app;
GRANT UPDATE (read_at) ON panel_notifications TO arabfy_app;
