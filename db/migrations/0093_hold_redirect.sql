-- Spec 18.4 (m20): a hold keeps the address of the provider's payment page it sent the shopper to. Runs as arabfy_migrator.
-- Backward-compatible by construction (spec section 6): one new nullable column; a version still running never reads it.
--
-- A second submit of the same checkout form finds the hold and sends the shopper to the SAME page, without asking the gateway
-- for a second payment: a hosted payment page cannot be asked for again from its reference alone, and two pages would be two
-- ways to pay one order. The address is the shopper's own payment session, kept only as long as the hold is.
ALTER TABLE payment_holds ADD COLUMN redirect_url text;
ALTER TABLE payment_holds ADD CONSTRAINT payment_holds_redirect_check CHECK (redirect_url IS NULL OR char_length(redirect_url) BETWEEN 1 AND 2000);
