-- m9 merchant panel completion (spec 13.4). Runs as arabfy_migrator. Backward-compatible by construction
-- (spec 6): three columns with defaults, one view that gains columns at its end, and indexes.
--
-- store_profile gains what the general settings screen edits and the storefront may show: a short description
-- in each language and the logo (a picture of the store's own media library). The profile is already watched by
-- the page revision trigger (migration 0018), so a save here moves the store's page cache at once.
ALTER TABLE store_profile
  ADD COLUMN description_ar text NOT NULL DEFAULT '',
  ADD COLUMN description_en text NOT NULL DEFAULT '',
  ADD COLUMN logo_media_id uuid,
  ADD CONSTRAINT store_profile_description_check CHECK (char_length(description_ar) <= 500 AND char_length(description_en) <= 500),
  -- A deleted picture is no longer the logo; the store's own picture only (store_id is part of the key).
  ADD CONSTRAINT store_profile_logo_fkey FOREIGN KEY (store_id, logo_media_id) REFERENCES media_objects (store_id, id) ON DELETE SET NULL (logo_media_id);

-- Appended columns only: the storefront's reader selects its own list, and a CREATE OR REPLACE VIEW may only add at the end.
CREATE OR REPLACE VIEW pub_stores_profile WITH (security_barrier = true) AS
SELECT p.store_id, p.name_ar, p.name_en, p.currency, p.locales, p.primary_locale, p.email, p.phone, p.whatsapp,
       p.description_ar, p.description_en, p.logo_media_id,
       (SELECT m.content_type FROM media_objects m WHERE m.store_id = p.store_id AND m.id = p.logo_media_id) AS logo_content_type
FROM store_profile p;

-- The panel home counts orders waiting for confirmation and the ones that waited past the reminders: both read
-- the pending rows of one store, oldest first.
CREATE INDEX orders_pending_idx ON orders (store_id, created_at) WHERE status = 'pending_confirmation';

-- Sales are the cash that reached the merchant: the moves of a payment to `collected`, in time order.
CREATE INDEX order_status_history_collected_idx ON order_status_history (store_id, at) WHERE machine = 'payment' AND to_status = 'collected';
