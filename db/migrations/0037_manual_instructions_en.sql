-- Manual-payment instructions in two languages (audit round 5): the merchant writes the words a shopper follows to pay by
-- transfer once for Arabic (the column that was always there) and once for English, so an English store shows English words.
-- A language with no text shows the other one's, so nothing a merchant already wrote goes missing.

ALTER TABLE order_settings
  ADD COLUMN manual_payment_instructions_en text NOT NULL DEFAULT '',
  ADD CONSTRAINT order_settings_instructions_en_check CHECK (char_length(manual_payment_instructions_en) <= 2000);
