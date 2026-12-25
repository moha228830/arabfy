-- ORD-28: every return of an order writes a row that says how it ended: before delivery (the package
-- came back) or after it, whether the stock went back, and how much was paid back. The three
-- machines keep their `returned` status as they are (moving it out is m21); this is the outcome beside it.
-- One row per order: an order is returned once. History, so the application role may add and read it.
CREATE TABLE order_returns (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind text NOT NULL,
  restocked boolean NOT NULL,
  refund_minor bigint NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT order_returns_order_key UNIQUE (store_id, order_id),
  CONSTRAINT order_returns_order_fkey FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT order_returns_kind_check CHECK (kind IN ('undelivered', 'after_delivery')),
  CONSTRAINT order_returns_refund_check CHECK (refund_minor >= 0),
  CONSTRAINT order_returns_reason_check CHECK (char_length(reason) <= 500)
);

ALTER TABLE order_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_returns
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE UPDATE, DELETE ON order_returns FROM arabfy_app;
