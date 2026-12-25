-- Spec 18.6 (m23): abandoned carts. A cart that has a way to reach its shopper (a phone or an e-mail, given at the
-- store's cart door) and that nobody finished is marked abandoned by a background job, with a recovery link
-- that puts its lines back into the shopper's own cart. Expand only: nullable columns, one flag with a default.
--
-- `has_contact` is what the job's list of stores reads: the platform role reads no phone or e-mail, so its
-- table grant is narrowed to the columns the sweepers need.
ALTER TABLE carts
  ADD COLUMN phone text,
  ADD COLUMN email text,
  ADD COLUMN has_contact boolean NOT NULL DEFAULT false,
  ADD COLUMN contact_at timestamptz,
  ADD COLUMN abandoned_at timestamptz,
  -- Random, 128 bits. It only ever copies this cart's lines into the visitor's own cart; the cart's session token is never it.
  ADD COLUMN recovery_token text,
  ADD COLUMN recovered_at timestamptz,
  ADD COLUMN recovered_order_id uuid,
  -- On the visitor's own cart: the abandoned cart whose lines were brought into it, so the order it makes is counted for that cart.
  ADD COLUMN recovered_from uuid;

ALTER TABLE carts
  ADD CONSTRAINT carts_contact_check CHECK (
    (phone IS NULL OR phone ~ '^\+[0-9]{8,15}$') AND (email IS NULL OR (char_length(email) <= 254 AND email ~ '^[^@\s]+@[^@\s]+$'))
    AND has_contact = (phone IS NOT NULL OR email IS NOT NULL)
  ),
  ADD CONSTRAINT carts_recovery_check CHECK (recovery_token IS NULL OR recovery_token ~ '^[A-Za-z0-9_-]{22}$'),
  ADD CONSTRAINT carts_recovery_key UNIQUE (store_id, recovery_token);

-- What the job scans: carts with a contact that are not yet marked, oldest activity first.
CREATE INDEX carts_abandon_idx ON carts (store_id, updated_at) WHERE has_contact AND abandoned_at IS NULL;
-- What the merchant lists.
CREATE INDEX carts_abandoned_idx ON carts (store_id, abandoned_at DESC) WHERE abandoned_at IS NOT NULL;

REVOKE SELECT ON carts FROM arabfy_platform;
GRANT SELECT (store_id, id, updated_at, has_contact, abandoned_at) ON carts TO arabfy_platform;
