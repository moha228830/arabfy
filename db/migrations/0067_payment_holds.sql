-- Spec 18.3 (m19): a method paid through a gateway does not make its order when the shopper
-- clicks. It makes a hold: the stock and the coupon use are taken under the order's id, fixed in
-- advance, and everything needed to make the order later is kept in `snapshot`. Success makes
-- the order, confirms it and collects it; failure and the end of the time give the stock and
-- the coupon back, once (the rows are moved by the application and the database refuses any
-- move that does not go forward).
--
--   awaiting  -> paid | failed | expired
--   expired   -> paid | refunded_late     (the money arrived after the time was up)
--   paid, failed, refunded_late           end here
--
-- A hold is history: the application role adds and moves it, and nobody removes it.
CREATE TABLE payment_holds (
  store_id uuid NOT NULL REFERENCES stores (id),
  -- The id the order will have; the provider is told it.
  id uuid NOT NULL,
  method text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  -- Everything the order is made from, as the shopper asked and as it was priced.
  snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'awaiting',
  provider_ref text,
  -- What makes a second submit of the same form the same hold, and the hash of what was asked under it.
  start_key text NOT NULL,
  request_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  settled_at timestamptz,
  reason text NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, id),
  CONSTRAINT payment_holds_method_check CHECK (method IN ('card')),
  CONSTRAINT payment_holds_status_check CHECK (status IN ('awaiting', 'paid', 'failed', 'expired', 'refunded_late')),
  CONSTRAINT payment_holds_amount_check CHECK (amount_minor > 0),
  CONSTRAINT payment_holds_snapshot_check CHECK (jsonb_typeof(snapshot) = 'object'),
  CONSTRAINT payment_holds_settled_check CHECK ((status = 'awaiting') = (settled_at IS NULL)),
  CONSTRAINT payment_holds_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT payment_holds_key_check CHECK (char_length(start_key) BETWEEN 1 AND 500 AND char_length(request_hash) BETWEEN 1 AND 100),
  CONSTRAINT payment_holds_ref_check CHECK (provider_ref IS NULL OR char_length(provider_ref) BETWEEN 1 AND 200),
  CONSTRAINT payment_holds_reason_check CHECK (char_length(reason) <= 500)
);

-- One live attempt per form submit: a failed or expired attempt lets the shopper try again with the same form key.
CREATE UNIQUE INDEX payment_holds_start_key ON payment_holds (store_id, start_key) WHERE status IN ('awaiting', 'paid');
CREATE INDEX payment_holds_due_idx ON payment_holds (expires_at) WHERE status = 'awaiting';

ALTER TABLE payment_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_holds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment_holds
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE, TRUNCATE ON payment_holds FROM arabfy_app;

-- The sweeper sees, across stores, which holds are past their time, and nothing more.
REVOKE SELECT ON payment_holds FROM arabfy_platform;
GRANT SELECT (store_id, id, status, expires_at) ON payment_holds TO arabfy_platform;
CREATE POLICY platform_read ON payment_holds FOR SELECT TO arabfy_platform USING (status = 'awaiting');

-- The rules of a move, in the table itself: forward only, what was asked never changes, the provider's
-- reference is written once, and a hold that ends in an order has an order.
CREATE FUNCTION payment_holds_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.store_id IS DISTINCT FROM OLD.store_id OR NEW.id IS DISTINCT FROM OLD.id OR NEW.method IS DISTINCT FROM OLD.method
     OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.snapshot IS DISTINCT FROM OLD.snapshot OR NEW.start_key IS DISTINCT FROM OLD.start_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'payments.hold_fixed: what a hold was asked for does not change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS DISTINCT FROM OLD.provider_ref THEN
    RAISE EXCEPTION 'payments.hold_fixed: the provider reference is written once' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'awaiting' AND NEW.status IN ('paid', 'failed', 'expired'))
         OR (OLD.status = 'expired' AND NEW.status IN ('paid', 'refunded_late'))) THEN
      RAISE EXCEPTION 'payments.hold_backwards: % to % is not a move of a hold', OLD.status, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'paid' AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.store_id = NEW.store_id AND o.id = NEW.id) THEN
      RAISE EXCEPTION 'payments.hold_paid_without_order: a paid hold has its order' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.status <> 'awaiting' AND (NEW.settled_at IS DISTINCT FROM OLD.settled_at OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.provider_ref IS DISTINCT FROM OLD.provider_ref) THEN
    RAISE EXCEPTION 'payments.hold_backwards: a settled hold does not change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payment_holds_guard BEFORE UPDATE ON payment_holds FOR EACH ROW EXECUTE FUNCTION payment_holds_guard();
