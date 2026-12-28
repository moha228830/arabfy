-- Spec 18.16 (m27 part C): the WhatsApp messages about an order. Runs as arabfy_migrator. Adds only.
--
-- The row holds no name, no phone and no text: the number is read from the order when the message goes out, so erasing a
-- shopper leaves nothing here to erase.

CREATE TABLE whatsapp_messages (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  idempotency_key text NOT NULL,
  order_id uuid NOT NULL,
  kind text NOT NULL,
  locale text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  -- Meta's id of the accepted message, which a reply names as its context.
  wamid text,
  delivery_status text,
  -- A code, never a message: messages can carry the number.
  last_error text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  CONSTRAINT whatsapp_messages_once UNIQUE (store_id, idempotency_key),
  CONSTRAINT whatsapp_messages_kind_check CHECK (kind IN ('order_received', 'order_shipped', 'order_delivered', 'cod_confirm')),
  CONSTRAINT whatsapp_messages_locale_check CHECK (locale IN ('ar', 'en')),
  CONSTRAINT whatsapp_messages_status_check CHECK (status IN ('pending', 'sent', 'skipped', 'dead')),
  CONSTRAINT whatsapp_messages_delivery_check CHECK (delivery_status IS NULL OR delivery_status IN ('sent', 'delivered', 'read', 'failed')),
  CONSTRAINT whatsapp_messages_sent_check CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT whatsapp_messages_attempts_check CHECK (attempts >= 0),
  CONSTRAINT whatsapp_messages_error_check CHECK (char_length(last_error) <= 200),
  CONSTRAINT whatsapp_messages_wamid_check CHECK (wamid IS NULL OR char_length(wamid) BETWEEN 1 AND 200)
);
CREATE UNIQUE INDEX whatsapp_messages_wamid_key ON whatsapp_messages (store_id, wamid) WHERE wamid IS NOT NULL;
CREATE INDEX whatsapp_messages_due_idx ON whatsapp_messages (next_attempt_at) WHERE status = 'pending';
CREATE INDEX whatsapp_messages_sent_idx ON whatsapp_messages (store_id, sent_at) WHERE sent_at IS NOT NULL;

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON whatsapp_messages
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE ALL ON whatsapp_messages FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT, INSERT, UPDATE ON whatsapp_messages TO arabfy_app;
GRANT SELECT (store_id, id, status, next_attempt_at) ON whatsapp_messages TO arabfy_platform;
CREATE POLICY platform_read ON whatsapp_messages FOR SELECT TO arabfy_platform USING (status = 'pending');

-- Whether a store has a messaging app enabled: with none, nothing about its orders is queued.
CREATE VIEW pub_apps_messaging WITH (security_barrier = true) AS
SELECT store_id, app_id, id AS install_id FROM app_installs WHERE kind = 'notifications' AND state = 'enabled';
REVOKE ALL ON pub_apps_messaging FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_apps_messaging TO arabfy_app;
