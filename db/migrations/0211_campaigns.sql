-- Spec 18.15 (m27 B; CNS-1 to CNS-5, CMP-1 to CMP-12): marketing consent and e-mail campaigns. Runs as arabfy_migrator. Adds only.
-- The consent sources take `unsubscribe` and `campaign`; «unknown has no time and no source» stays as it was.
ALTER TABLE customers DROP CONSTRAINT customers_consent_check,
  ADD CONSTRAINT customers_consent_check CHECK (
    marketing_consent IN ('unknown', 'yes', 'no')
    AND ((marketing_consent = 'unknown') = (marketing_consent_at IS NULL AND marketing_consent_source IS NULL))
    AND (marketing_consent_source IS NULL OR marketing_consent_source IN ('merchant', 'checkout', 'import', 'unsubscribe', 'campaign'))
  );

CREATE TABLE campaigns (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  name text NOT NULL,
  -- null: every customer with consent; otherwise a segment of spec 18.6.
  segment_id uuid,
  -- {"ar": {"subject": …, "blocks": […]}, "en": {…}}: at least one of the two.
  content jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  scheduled_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT campaigns_name_check CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  CONSTRAINT campaigns_content_check CHECK (jsonb_typeof(content) = 'object'),
  CONSTRAINT campaigns_status_check CHECK (status IN ('draft', 'scheduled', 'sending', 'paused', 'finished'))
);
CREATE INDEX campaigns_due_idx ON campaigns (scheduled_at) WHERE status IN ('scheduled', 'sending');

-- One row per customer and campaign: never two mails to one person, whatever retries or workers do.
CREATE TABLE campaign_recipients (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  email text NOT NULL,
  language text NOT NULL,
  -- What the unsubscribe link carries.
  token text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  reason text NOT NULL DEFAULT '',
  attempts smallint NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL,
  claimed_at timestamptz,
  sent_at timestamptz,
  PRIMARY KEY (store_id, id),
  CONSTRAINT campaign_recipients_one_key UNIQUE (store_id, campaign_id, customer_id),
  CONSTRAINT campaign_recipients_token_key UNIQUE (store_id, token),
  FOREIGN KEY (store_id, campaign_id) REFERENCES campaigns (store_id, id) ON DELETE CASCADE,
  CONSTRAINT campaign_recipients_status_check CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'unsubscribed'))
);
CREATE INDEX campaign_recipients_due_idx ON campaign_recipients (store_id, next_at) WHERE status = 'queued';
CREATE INDEX campaign_recipients_sent_idx ON campaign_recipients (store_id, sent_at) WHERE sent_at IS NOT NULL;

-- The orders that came from a campaign: a visit that carried its UTM bound the order's cart at most five days before the order.
CREATE TABLE campaign_orders (
  store_id uuid NOT NULL REFERENCES stores (id),
  campaign_id uuid NOT NULL,
  order_id uuid NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id),
  FOREIGN KEY (store_id, campaign_id) REFERENCES campaigns (store_id, id) ON DELETE CASCADE
);
CREATE INDEX campaign_orders_campaign_idx ON campaign_orders (store_id, campaign_id);
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON campaigns
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE campaign_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_recipients FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON campaign_recipients
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE campaign_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON campaign_orders
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
GRANT SELECT (store_id, status, scheduled_at) ON campaigns TO arabfy_platform;
CREATE POLICY platform_read ON campaigns FOR SELECT TO arabfy_platform USING (status IN ('scheduled', 'sending'));

-- Runs after orders_m25_attribute (by name), which wrote the order's campaign from the cart's visit.
CREATE FUNCTION m27b_attribute_campaign() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  cart uuid := NULLIF(current_setting('app.traffic_cart', true), '')::uuid;
  bound timestamptz;
BEGIN
  IF cart IS NULL OR NEW.utm_source IS DISTINCT FROM 'arabfy' OR NEW.utm_medium IS DISTINCT FROM 'email'
     OR NEW.utm_campaign !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  SELECT c.bound_at INTO bound FROM public.traffic_carts c WHERE c.store_id = NEW.store_id AND c.cart_id = cart;
  IF bound IS NULL OR NEW.created_at > bound + interval '5 days' THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.campaign_orders (store_id, campaign_id, order_id, at)
  SELECT NEW.store_id, c.id, NEW.id, NEW.created_at FROM public.campaigns c WHERE c.store_id = NEW.store_id AND c.id = NEW.utm_campaign::uuid
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
CREATE TRIGGER orders_m27b_attribute AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION m27b_attribute_campaign();

-- erase_shopper: the address a campaign was sent to goes; the row stays so the counts stay.
CREATE FUNCTION m27b_erase_recipients() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.campaign_recipients
     SET email = '', status = CASE WHEN status IN ('queued', 'sending') THEN 'failed' ELSE status END,
         reason = CASE WHEN status IN ('queued', 'sending') THEN 'erased' ELSE reason END
   WHERE store_id = NEW.store_id AND customer_id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION m27b_erase_recipients() FROM PUBLIC;
CREATE TRIGGER m27b_erase_recipients AFTER UPDATE OF erased_at ON customers FOR EACH ROW
  WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION m27b_erase_recipients();
