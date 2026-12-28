-- Spec 18.15 (m27 B; REV-1 to REV-12): product reviews. Runs as arabfy_migrator. Adds only.
-- A review is of one delivered order line, written by the buyer through a link signed with a secret of that order.
CREATE TABLE review_settings (
  store_id uuid PRIMARY KEY REFERENCES stores (id),
  -- 'hold': every review waits for the merchant; 'auto': published at once unless the word list or a link holds it.
  publish_mode text NOT NULL DEFAULT 'hold',
  blocked_words text[] NOT NULL DEFAULT '{}',
  invites boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT review_settings_mode_check CHECK (publish_mode IN ('hold', 'auto')),
  CONSTRAINT review_settings_words_check CHECK (cardinality(blocked_words) <= 200)
);

CREATE TABLE review_links (
  store_id uuid NOT NULL REFERENCES stores (id),
  order_id uuid NOT NULL,
  -- The key the link of this order is signed with: the link itself is never stored.
  secret text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  -- When the invitation e-mail was taken to be sent; null for an order with no address or when invitations are off.
  invited_at timestamptz,
  -- How many times the form of this link was submitted: the limit per link.
  submissions integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, order_id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT review_links_secret_check CHECK (char_length(secret) >= 32)
);

CREATE TABLE product_reviews (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  product_id uuid NOT NULL,
  rating smallint NOT NULL,
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  -- The name shown, fixed when the review is written: «first name, last initial», or empty for «verified buyer».
  author text NOT NULL DEFAULT '',
  status text NOT NULL,
  reply text NOT NULL DEFAULT '',
  replied_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (store_id, id),
  CONSTRAINT product_reviews_line_key UNIQUE (store_id, order_line_id),
  FOREIGN KEY (store_id, order_id) REFERENCES orders (store_id, id),
  CONSTRAINT product_reviews_rating_check CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT product_reviews_text_check CHECK (char_length(title) <= 100 AND char_length(body) <= 2000 AND char_length(author) <= 130 AND char_length(reply) <= 1000),
  CONSTRAINT product_reviews_status_check CHECK (status IN ('pending', 'approved', 'hidden', 'deleted'))
);
CREATE INDEX product_reviews_product_idx ON product_reviews (store_id, product_id, created_at DESC) WHERE status = 'approved';
CREATE INDEX product_reviews_list_idx ON product_reviews (store_id, created_at DESC, id);

CREATE TABLE review_photos (
  store_id uuid NOT NULL REFERENCES stores (id),
  review_id uuid NOT NULL,
  position smallint NOT NULL,
  media_id uuid NOT NULL,
  src text NOT NULL,
  -- True when this upload made the file: only then may the file be deleted with the review.
  owned boolean NOT NULL,
  PRIMARY KEY (store_id, review_id, position),
  FOREIGN KEY (store_id, review_id) REFERENCES product_reviews (store_id, id) ON DELETE CASCADE,
  CONSTRAINT review_photos_position_check CHECK (position BETWEEN 0 AND 2)
);

-- Photo files whose review is gone, to be deleted from the blob store by the job.
CREATE TABLE review_photo_purge (
  store_id uuid NOT NULL REFERENCES stores (id),
  media_id uuid NOT NULL,
  PRIMARY KEY (store_id, media_id)
);
ALTER TABLE review_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_settings
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE review_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_links
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE product_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_reviews
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE review_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_photos FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_photos
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
ALTER TABLE review_photo_purge ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_photo_purge FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON review_photo_purge
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);
REVOKE DELETE ON product_reviews FROM arabfy_platform;
GRANT SELECT (store_id) ON review_photo_purge TO arabfy_platform;
-- The invitation job (platform role) finds the stores with a delivered order that has no link yet.
CREATE INDEX order_status_history_delivered_idx ON order_status_history (at) WHERE machine = 'fulfilment' AND to_status = 'delivered';
GRANT SELECT (store_id, order_id, at, machine, to_status) ON order_status_history TO arabfy_platform;
CREATE POLICY platform_read ON order_status_history FOR SELECT TO arabfy_platform USING (machine = 'fulfilment' AND to_status = 'delivered');
CREATE POLICY platform_read ON review_photo_purge FOR SELECT TO arabfy_platform USING (true);

-- What the storefront reads: approved reviews of published products only, with no id of an order.
CREATE VIEW pub_product_reviews WITH (security_barrier = true) AS
SELECT r.store_id, r.id, r.product_id, r.rating, r.title, r.body, r.author, r.reply, r.created_at,
       coalesce((SELECT array_agg(p.src ORDER BY p.position) FROM review_photos p WHERE p.store_id = r.store_id AND p.review_id = r.id), '{}') AS photos
  FROM product_reviews r
 WHERE r.status = 'approved';
CREATE VIEW pub_product_ratings WITH (security_barrier = true) AS
SELECT store_id, product_id, count(*)::integer AS review_count, round(avg(rating)::numeric, 1)::text AS average
  FROM product_reviews WHERE status = 'approved' GROUP BY store_id, product_id;
REVOKE ALL ON pub_product_reviews, pub_product_ratings FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_product_reviews, pub_product_ratings TO arabfy_app, arabfy_render;

-- The revision moves with every table a page is read from (spec 11.6).
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON product_reviews DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON product_reviews DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_ins_del AFTER INSERT OR DELETE ON review_photos DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION store_revision_bump();
CREATE CONSTRAINT TRIGGER store_revision_upd AFTER UPDATE ON review_photos DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION store_revision_bump();

-- A shopper's review text and photos are theirs (spec 18.6, «keep invoices, erase personal data»): when erase_shopper (or the
-- store's purge) marks a customer erased, the reviews of the customer's orders go, and their files are queued for deletion.
CREATE FUNCTION m27b_erase_reviews() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  INSERT INTO public.review_photo_purge (store_id, media_id)
  SELECT p.store_id, p.media_id FROM public.review_photos p
    JOIN public.product_reviews r ON r.store_id = p.store_id AND r.id = p.review_id
    JOIN public.orders o ON o.store_id = r.store_id AND o.id = r.order_id
   WHERE o.store_id = NEW.store_id AND o.customer_id = NEW.id AND p.owned
  ON CONFLICT DO NOTHING;
  DELETE FROM public.product_reviews r USING public.orders o
   WHERE o.store_id = r.store_id AND o.id = r.order_id AND o.store_id = NEW.store_id AND o.customer_id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION m27b_erase_reviews() FROM PUBLIC;
CREATE TRIGGER m27b_erase_reviews AFTER UPDATE OF erased_at ON customers FOR EACH ROW
  WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL) EXECUTE FUNCTION m27b_erase_reviews();
