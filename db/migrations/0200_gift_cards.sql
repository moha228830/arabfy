-- Spec 18.14 (m27 part A): gift cards as a tender of an order. Runs as arabfy_migrator. Adds only.
--
-- A card's balance is a cache of its ledger (append only), moved in the same transaction by a conditional update that cannot
-- go below zero. An order keeps what each card paid (order_gift_tenders). The order's payment ledger carries, on each of its
-- rows, how much of the row is gift card money (gift_minor): the three machines and the ledger's invariants are unchanged.

CREATE TABLE gift_card_products (
  store_id uuid NOT NULL REFERENCES stores (id),
  product_id uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, product_id),
  CONSTRAINT gift_card_products_product_fkey FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE
);

CREATE TABLE gift_cards (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  -- SHA-256 of the store id and the normalised code: the only way a typed code is found. The code itself is never kept in the clear.
  code_hash text NOT NULL,
  last4 text NOT NULL,
  -- The code sealed with the platform's keys, only for a card a shopper bought: the order page and the mail show it again.
  code_sealed text,
  initial_minor bigint NOT NULL,
  balance_minor bigint NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  disabled_reason text NOT NULL DEFAULT '',
  expires_at timestamptz,
  note text NOT NULL DEFAULT '',
  customer_id uuid,
  -- The order that bought it, when a shopper did.
  order_id uuid,
  order_line_id uuid,
  unit_index integer,
  -- 'none' (issued by the merchant), 'due' (the buyer is to be mailed), 'sent', 'failed'.
  mail_state text NOT NULL DEFAULT 'none',
  mail_attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT gift_cards_code_key UNIQUE (store_id, code_hash),
  CONSTRAINT gift_cards_unit_key UNIQUE (store_id, order_line_id, unit_index),
  CONSTRAINT gift_cards_customer_fkey FOREIGN KEY (store_id, customer_id) REFERENCES customers (store_id, id),
  CONSTRAINT gift_cards_amounts_check CHECK (initial_minor > 0 AND balance_minor >= 0 AND balance_minor <= initial_minor),
  CONSTRAINT gift_cards_status_check CHECK (status IN ('active', 'disabled')),
  CONSTRAINT gift_cards_mail_check CHECK (mail_state IN ('none', 'due', 'sent', 'failed')),
  CONSTRAINT gift_cards_last4_check CHECK (char_length(last4) = 4),
  CONSTRAINT gift_cards_note_check CHECK (char_length(note) <= 500)
);
CREATE INDEX gift_cards_list_idx ON gift_cards (store_id, created_at DESC, id);
CREATE INDEX gift_cards_order_idx ON gift_cards (store_id, order_id);
CREATE INDEX gift_cards_mail_idx ON gift_cards (created_at) WHERE mail_state = 'due';

CREATE TABLE gift_card_ledger (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  gift_card_id uuid NOT NULL,
  kind text NOT NULL,
  -- Signed: the balance is the sum.
  amount_minor bigint NOT NULL,
  order_id uuid,
  actor_kind text NOT NULL,
  actor_id text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT gift_card_ledger_card_fkey FOREIGN KEY (store_id, gift_card_id) REFERENCES gift_cards (store_id, id),
  CONSTRAINT gift_card_ledger_kind_check CHECK (kind IN ('issue', 'redeem', 'release', 'refund')),
  CONSTRAINT gift_card_ledger_amount_check CHECK (amount_minor <> 0)
);
CREATE INDEX gift_card_ledger_card_idx ON gift_card_ledger (store_id, gift_card_id, seq);

CREATE TABLE order_gift_tenders (
  store_id uuid NOT NULL REFERENCES stores (id),
  -- No foreign key to orders: the tender is taken before the order row is written, in its transaction (or held for a payment).
  order_id uuid NOT NULL,
  gift_card_id uuid NOT NULL,
  amount_minor bigint NOT NULL,
  returned_minor bigint NOT NULL DEFAULT 0,
  at timestamptz NOT NULL,
  PRIMARY KEY (store_id, order_id, gift_card_id),
  CONSTRAINT order_gift_tenders_card_fkey FOREIGN KEY (store_id, gift_card_id) REFERENCES gift_cards (store_id, id),
  CONSTRAINT order_gift_tenders_amount_check CHECK (amount_minor > 0 AND returned_minor >= 0 AND returned_minor <= amount_minor)
);

-- The lines of an order that are gift cards, written with the line: what a product is later does not change what an order was.
CREATE TABLE order_gift_lines (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  line_id uuid NOT NULL,
  PRIMARY KEY (store_id, line_id)
);
CREATE INDEX order_gift_lines_order_idx ON order_gift_lines (store_id, order_id);

ALTER TABLE gift_card_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE gift_card_products FORCE ROW LEVEL SECURITY;
ALTER TABLE gift_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE gift_cards FORCE ROW LEVEL SECURITY;
ALTER TABLE gift_card_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE gift_card_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE order_gift_tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_gift_tenders FORCE ROW LEVEL SECURITY;
ALTER TABLE order_gift_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_gift_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON gift_card_products
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON gift_cards
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON gift_card_ledger
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON order_gift_tenders
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
CREATE POLICY tenant_isolation ON order_gift_lines
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- The mail job asks, across stores, only which store has a card waiting.
CREATE POLICY platform_read ON gift_cards FOR SELECT TO arabfy_platform USING (mail_state = 'due');
REVOKE SELECT ON gift_cards FROM arabfy_platform;
GRANT SELECT (store_id, mail_state) ON gift_cards TO arabfy_platform;

REVOKE UPDATE, DELETE, TRUNCATE ON gift_card_ledger, order_gift_lines FROM arabfy_app;
REVOKE DELETE, TRUNCATE ON gift_cards, order_gift_tenders FROM arabfy_app;

