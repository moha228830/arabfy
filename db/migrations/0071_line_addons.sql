-- m22 catalog (spec 18.5, CAT-14, CAT-16, CAT-18): a cart line is the variant, the add-ons chosen and the shopper's
-- note; an order line keeps a copy of what was chosen. Runs as arabfy_migrator.
--
-- cart_lines: `line_key` is '' for a plain line and a digest of the sorted add-on ids and the note for any other, written by
-- the application, so the same variant with other add-ons is another line. The primary key gains the key;
-- the key is the old one plus a column that is '' for every row that exists, so no row changes.
-- Known cost of the change: a running older version that adds to a cart with
-- `ON CONFLICT (store_id, cart_id, variant_id)` finds no such key until it is replaced; the cart is the one table
-- whose identity had to change, and the deployment of m22 replaces both versions within one release.
--
-- Quantities: a line sold by weight counts grams, so the ceiling of one line rises from 1000 to 1000000.
-- The merchant's own cap (order_settings.line_quantity_cap, default 10) is still what limits an ordinary product.
ALTER TABLE cart_lines
  ADD COLUMN addon_option_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN note text NOT NULL DEFAULT '',
  ADD COLUMN line_key text NOT NULL DEFAULT '',
  ADD CONSTRAINT cart_lines_note_check CHECK (char_length(note) <= 200),
  ADD CONSTRAINT cart_lines_addons_check CHECK (cardinality(addon_option_ids) <= 50),
  ADD CONSTRAINT cart_lines_key_check CHECK (line_key ~ '^[0-9a-f]{0,64}$' AND (line_key = '') = (cardinality(addon_option_ids) = 0 AND note = ''));

ALTER TABLE cart_lines DROP CONSTRAINT cart_lines_pkey;
ALTER TABLE cart_lines ADD PRIMARY KEY (store_id, cart_id, variant_id, line_key);
ALTER TABLE cart_lines DROP CONSTRAINT cart_lines_quantity_check;
ALTER TABLE cart_lines ADD CONSTRAINT cart_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000000);

-- The copy an order keeps: [{ "group_ar", "group_en", "name_ar", "name_en", "delta_minor" }], one entry per option chosen.
-- `addons_minor` is their sum: the part of `unit_price_minor` that is not the variant's own price.
-- `unit_ar` / `unit_en` is the unit a line sold by weight counts in ('' for a piece).
ALTER TABLE order_lines
  ADD COLUMN addons jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN addons_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN note text NOT NULL DEFAULT '',
  ADD COLUMN unit_ar text NOT NULL DEFAULT '',
  ADD COLUMN unit_en text NOT NULL DEFAULT '',
  ADD CONSTRAINT order_lines_addons_check CHECK (jsonb_typeof(addons) = 'array' AND jsonb_array_length(addons) <= 50),
  ADD CONSTRAINT order_lines_addons_minor_check CHECK (addons_minor >= 0 AND addons_minor <= unit_price_minor),
  ADD CONSTRAINT order_lines_note_check CHECK (char_length(note) <= 200);

ALTER TABLE order_lines DROP CONSTRAINT order_lines_quantity_check;
ALTER TABLE order_lines ADD CONSTRAINT order_lines_quantity_check CHECK (quantity BETWEEN 1 AND 1000000);
