-- m1 catalog and content read model: the minimal tables the theme renderer
-- needs, and the pub_* views the render role reads (spec sections 5.2, 7.1, 9,
-- 11.3, 11.6). Runs as arabfy_migrator. Backward-compatible by construction
-- (spec section 6): m4 adds columns and tables to these, it never renames them.
--
-- Naming follows the modules that will own them: catalog_*, content_*, and
-- store_profile (the stores module). Text exists in both languages (_ar, _en);
-- a reader falls back to the other language where one is empty.
--
-- Money is an integer in the smallest unit of the store's currency; the currency
-- is store_profile.currency, one per store (spec section 6).
--
-- The views are owned by arabfy_migrator and are NOT security_invoker (spec
-- section 5.2): their tables force row level security, so the policy applies to
-- the owner too, and the reader needs a privilege on the view alone. They are
-- security_barrier so a reader's own filter, which could raise an error on a row
-- the view hides (a division by zero on a draft's title), runs only on rows the
-- view lets through. They expose published data only and no stock count: a
-- variant shows `in_stock`, never `available`.

-- ---------------------------------------------------------------------------
-- Search text (spec section 9.3): hamza forms to alef, ta marbuta to ha, alef
-- maksura to ya, no diacritics or tatweel, Arabic-Indic and Persian digits to
-- Latin, lower case, one space between words. The same function normalises the
-- query. Written with unicode escapes so the file stays plain ASCII.
-- ---------------------------------------------------------------------------
CREATE FUNCTION catalog_search_normalize(input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
AS $$
  SELECT btrim(regexp_replace(
    translate(
      lower(input),
      -- from: alef with hamza above, below, madda, wasla; ta marbuta; alef maksura;
      -- the ten Arabic-Indic digits; the ten Persian digits; then what is deleted:
      -- tatweel, the eight harakat and the dagger alef.
      U&'\0623\0625\0622\0671\0629\0649\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9\0640\064B\064C\064D\064E\064F\0650\0651\0652\0670',
      U&'\0627\0627\0627\0627\0647\064A' || '01234567890123456789'
    ),
    '\s+', ' ', 'g'
  ))
$$;

GRANT EXECUTE ON FUNCTION catalog_search_normalize(text) TO arabfy_app, arabfy_render;

-- ---------------------------------------------------------------------------
-- store_profile: what a storefront shows about the store itself. One row per store.
-- ---------------------------------------------------------------------------
CREATE TABLE store_profile (
  store_id uuid NOT NULL REFERENCES stores (id),
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  currency text NOT NULL,
  locales text[] NOT NULL DEFAULT ARRAY['ar', 'en'],
  primary_locale text NOT NULL DEFAULT 'ar',
  email text,
  phone text,
  whatsapp text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id),
  CONSTRAINT store_profile_name_check CHECK (btrim(name_ar) <> '' OR btrim(name_en) <> ''),
  CONSTRAINT store_profile_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT store_profile_locales_check CHECK (
    cardinality(locales) BETWEEN 1 AND 2 AND locales <@ ARRAY['ar', 'en']
  ),
  CONSTRAINT store_profile_primary_locale_check CHECK (primary_locale = ANY (locales))
);

-- ---------------------------------------------------------------------------
-- catalog: products, variants, images, collections and their links.
-- ---------------------------------------------------------------------------
CREATE TABLE catalog_products (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  handle text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  title_ar text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  description_ar text NOT NULL DEFAULT '',
  description_en text NOT NULL DEFAULT '',
  -- Up to three option names, in both languages; the variants hold the values.
  option_names_ar text[] NOT NULL DEFAULT '{}',
  option_names_en text[] NOT NULL DEFAULT '{}',
  -- Extra fields (spec section 9.4): { "<key>": { "t": "<type>", ... } }, read by the
  -- storefront reader; unknown or malformed values are ignored there.
  fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  search_text text GENERATED ALWAYS AS (
    catalog_search_normalize(title_ar || ' ' || title_en || ' ' || description_ar || ' ' || description_en)
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- How many variants the product has: kept by the trigger on catalog_variants below, never
  -- written by hand. Not a stock count; no view shows it.
  variant_count integer NOT NULL DEFAULT 0,
  -- Published: active, and with a variant (without one it has no price and cannot be bought).
  -- Stored so the storefront views filter on one indexed column instead of probing the
  -- variants of every product (spec section 16: that probe was most of a page's database time).
  published boolean GENERATED ALWAYS AS (status = 'active' AND variant_count > 0) STORED,
  PRIMARY KEY (store_id, id),
  CONSTRAINT catalog_products_handle_key UNIQUE (store_id, handle),
  CONSTRAINT catalog_products_handle_check CHECK (handle ~ '^[^[:space:]/?#%]+$' AND char_length(handle) <= 200),
  CONSTRAINT catalog_products_status_check CHECK (status IN ('draft', 'active', 'archived')),
  CONSTRAINT catalog_products_title_check CHECK (btrim(title_ar) <> '' OR btrim(title_en) <> ''),
  CONSTRAINT catalog_products_options_check CHECK (
    cardinality(option_names_ar) <= 3 AND cardinality(option_names_en) <= 3
  ),
  CONSTRAINT catalog_products_fields_check CHECK (jsonb_typeof(fields) = 'object')
);

-- Newest first among the published ones: the order of "all products", read with a
-- limit, so the planner can stop after one page instead of sorting the store.
CREATE INDEX catalog_products_published_idx ON catalog_products (store_id, created_at DESC, id DESC)
  WHERE published;

CREATE TABLE catalog_variants (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  title_ar text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  option_values_ar text[] NOT NULL DEFAULT '{}',
  option_values_en text[] NOT NULL DEFAULT '{}',
  price_amount bigint NOT NULL,
  compare_at_amount bigint,
  sku text,
  -- NULL means the stock is not tracked (unlimited). The theme never sees this
  -- column, only whether it is NULL or positive (spec section 9.2).
  available integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_variants_price_check CHECK (price_amount >= 0),
  CONSTRAINT catalog_variants_compare_at_check CHECK (compare_at_amount IS NULL OR compare_at_amount >= 0),
  CONSTRAINT catalog_variants_available_check CHECK (available IS NULL OR available >= 0),
  CONSTRAINT catalog_variants_options_check CHECK (
    cardinality(option_values_ar) <= 3 AND cardinality(option_values_en) <= 3
  )
);
CREATE INDEX catalog_variants_product_idx ON catalog_variants (store_id, product_id, position);

-- Keeps catalog_products.variant_count (and so .published) true as variants come and go. It
-- runs as the writer: its UPDATE is under the same row level security as the writer's own, so
-- it can only touch the writer's store. A product deleted together with its variants is gone
-- by then, and the UPDATE finds nothing.
CREATE FUNCTION catalog_variants_count() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE catalog_products SET variant_count = variant_count - 1
     WHERE store_id = OLD.store_id AND id = OLD.product_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE catalog_products SET variant_count = variant_count + 1
     WHERE store_id = NEW.store_id AND id = NEW.product_id;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER catalog_variants_count_ins_del AFTER INSERT OR DELETE ON catalog_variants
  FOR EACH ROW EXECUTE FUNCTION catalog_variants_count();
CREATE TRIGGER catalog_variants_count_upd AFTER UPDATE OF product_id ON catalog_variants
  FOR EACH ROW WHEN (OLD.product_id IS DISTINCT FROM NEW.product_id)
  EXECUTE FUNCTION catalog_variants_count();

CREATE TABLE catalog_product_images (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  src text NOT NULL,
  alt_ar text NOT NULL DEFAULT '',
  alt_en text NOT NULL DEFAULT '',
  width integer NOT NULL,
  height integer NOT NULL,
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE,
  CONSTRAINT catalog_product_images_src_check CHECK (btrim(src) <> ''),
  CONSTRAINT catalog_product_images_size_check CHECK (width > 0 AND height > 0)
);
CREATE INDEX catalog_product_images_product_idx ON catalog_product_images (store_id, product_id, position);

CREATE TABLE catalog_collections (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  handle text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  position integer NOT NULL DEFAULT 0,
  title_ar text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  description_ar text NOT NULL DEFAULT '',
  description_en text NOT NULL DEFAULT '',
  image_src text,
  image_alt_ar text,
  image_alt_en text,
  image_width integer,
  image_height integer,
  fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT catalog_collections_handle_key UNIQUE (store_id, handle),
  CONSTRAINT catalog_collections_handle_check CHECK (handle ~ '^[^[:space:]/?#%]+$' AND char_length(handle) <= 200),
  CONSTRAINT catalog_collections_status_check CHECK (status IN ('draft', 'active', 'archived')),
  CONSTRAINT catalog_collections_title_check CHECK (btrim(title_ar) <> '' OR btrim(title_en) <> ''),
  CONSTRAINT catalog_collections_image_check CHECK (
    (image_src IS NULL) = (image_width IS NULL) AND (image_src IS NULL) = (image_height IS NULL)
    AND (image_width IS NULL OR (image_width > 0 AND image_height > 0 AND btrim(image_src) <> ''))
  ),
  CONSTRAINT catalog_collections_fields_check CHECK (jsonb_typeof(fields) = 'object')
);

CREATE TABLE catalog_collection_products (
  store_id uuid NOT NULL REFERENCES stores (id),
  collection_id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, collection_id, product_id),
  FOREIGN KEY (store_id, collection_id) REFERENCES catalog_collections (store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (store_id, product_id) REFERENCES catalog_products (store_id, id) ON DELETE CASCADE
);
CREATE INDEX catalog_collection_products_product_idx ON catalog_collection_products (store_id, product_id);

-- ---------------------------------------------------------------------------
-- content: types, entries, pages (spec section 9.4).
-- ---------------------------------------------------------------------------
CREATE TABLE content_types (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  handle text NOT NULL,
  name_ar text NOT NULL DEFAULT '',
  name_en text NOT NULL DEFAULT '',
  -- The type's field definitions; the admin form is generated from them.
  field_defs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT content_types_handle_key UNIQUE (store_id, handle),
  CONSTRAINT content_types_handle_check CHECK (handle ~ '^[a-z][a-z0-9_]{0,62}$'),
  CONSTRAINT content_types_field_defs_check CHECK (jsonb_typeof(field_defs) = 'array')
);

CREATE TABLE content_entries (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  type_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  position integer NOT NULL DEFAULT 0,
  -- { "<field key>": { "t": "text", "ar": "", "en": "" } | { "t": "number", "v": 1 }
  --   | { "t": "money", "v": "1500" } | { "t": "bool", "v": true } | { "t": "date", "v": "2026-01-31" }
  --   | { "t": "url", "v": "https://..." } | { "t": "image", "src": "", "alt_ar": "", "alt_en": "", "width": 1, "height": 1 }
  --   | { "t": "product" | "collection" | "entry", "id": "<uuid>" } }
  field_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  FOREIGN KEY (store_id, type_id) REFERENCES content_types (store_id, id),
  CONSTRAINT content_entries_status_check CHECK (status IN ('draft', 'active', 'archived')),
  CONSTRAINT content_entries_values_check CHECK (jsonb_typeof(field_values) = 'object')
);
CREATE INDEX content_entries_type_idx ON content_entries (store_id, type_id, position);

CREATE TABLE content_pages (
  store_id uuid NOT NULL REFERENCES stores (id),
  id uuid NOT NULL,
  handle text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  title_ar text NOT NULL DEFAULT '',
  title_en text NOT NULL DEFAULT '',
  body_ar text NOT NULL DEFAULT '',
  body_en text NOT NULL DEFAULT '',
  -- The theme template this page uses: "page", or a variant such as "page.faq".
  template text NOT NULL DEFAULT 'page',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, id),
  CONSTRAINT content_pages_handle_key UNIQUE (store_id, handle),
  CONSTRAINT content_pages_handle_check CHECK (handle ~ '^[^[:space:]/?#%]+$' AND char_length(handle) <= 200),
  CONSTRAINT content_pages_status_check CHECK (status IN ('draft', 'active', 'archived')),
  CONSTRAINT content_pages_template_check CHECK (template ~ '^[a-z0-9_]+(\.[a-z0-9_-]+)?$')
);

-- ---------------------------------------------------------------------------
-- Row level security on every table above (spec section 7.1).
-- ---------------------------------------------------------------------------
ALTER TABLE store_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_profile FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON store_profile
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_products
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_variants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_variants
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_product_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_product_images FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_product_images
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_collections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_collections
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE catalog_collection_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_collection_products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON catalog_collection_products
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE content_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON content_types
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE content_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON content_entries
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

ALTER TABLE content_pages ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON content_pages
  USING (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid)
  WITH CHECK (store_id = NULLIF(current_setting('app.store_id', true), '')::uuid);

-- ---------------------------------------------------------------------------
-- The public read views (spec section 5.2). Published data only. Each is
-- readable by the application role (other modules read views, not tables) and
-- by the render role, and writable by nobody: the default privileges of
-- migration 0001 give the application role write access to every new relation,
-- so it is taken away here, view by view.
-- ---------------------------------------------------------------------------
CREATE VIEW pub_stores_profile WITH (security_barrier = true) AS
SELECT store_id, name_ar, name_en, currency, locales, primary_locale, email, phone, whatsapp
FROM store_profile;

-- A product is published when it is active and has at least one variant: without
-- a variant it has no price and cannot be bought.
--
-- Shape, for speed (measured, see test/themes/data-plans.test.ts): "published" is
-- the stored column catalog_products.published, so a view filters on it instead of
-- probing the variants of every product; and the views read the tables directly and
-- never one another, because a view over a view made the planner join the
-- published-products set twice and scan it once per row of the other side (500
-- products: 500 ms for one page). in_stock is a correlated scalar subquery, not
-- EXISTS: an EXISTS in a select list can be planned as a hash of every variant of
-- the store, built for each page.
CREATE VIEW pub_catalog_products WITH (security_barrier = true) AS
SELECT p.store_id, p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
       p.option_names_ar, p.option_names_en, p.fields, p.search_text, p.created_at,
       COALESCE((
         SELECT bool_or(v.available IS NULL OR v.available > 0)
         FROM catalog_variants v
         WHERE v.store_id = p.store_id AND v.product_id = p.id
       ), false) AS in_stock
FROM catalog_products p
WHERE p.published;

CREATE VIEW pub_catalog_variants WITH (security_barrier = true) AS
SELECT v.store_id, v.id, v.product_id, v.position, v.title_ar, v.title_en,
       v.option_values_ar, v.option_values_en, v.price_amount, v.compare_at_amount, v.sku,
       (v.available IS NULL OR v.available > 0) AS in_stock,
       s.currency
FROM catalog_variants v
JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id AND p.published
JOIN store_profile s ON s.store_id = v.store_id;

CREATE VIEW pub_catalog_product_images WITH (security_barrier = true) AS
SELECT i.store_id, i.id, i.product_id, i.position, i.src, i.alt_ar, i.alt_en, i.width, i.height
FROM catalog_product_images i
JOIN catalog_products p ON p.store_id = i.store_id AND p.id = i.product_id AND p.published;

-- The collection's handle and the product's creation time travel with the link, so a
-- reader can list and order a collection's products from this view alone, one scan,
-- without joining the products view again (that join doubled the work).
CREATE VIEW pub_catalog_collection_products WITH (security_barrier = true) AS
SELECT cp.store_id, cp.collection_id, cp.product_id, cp.position,
       c.handle AS collection_handle, p.created_at AS product_created_at
FROM catalog_collection_products cp
JOIN catalog_collections c ON c.store_id = cp.store_id AND c.id = cp.collection_id AND c.status = 'active'
JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id AND p.published;

CREATE VIEW pub_catalog_collections WITH (security_barrier = true) AS
SELECT c.store_id, c.id, c.handle, c.position, c.title_ar, c.title_en, c.description_ar, c.description_en,
       c.image_src, c.image_alt_ar, c.image_alt_en, c.image_width, c.image_height, c.fields, c.created_at,
       (SELECT count(*)::integer
          FROM catalog_collection_products cp
          JOIN catalog_products p ON p.store_id = cp.store_id AND p.id = cp.product_id AND p.published
         WHERE cp.store_id = c.store_id AND cp.collection_id = c.id
       ) AS product_count
FROM catalog_collections c
WHERE c.status = 'active';

CREATE VIEW pub_content_types WITH (security_barrier = true) AS
SELECT store_id, id, handle, name_ar, name_en
FROM content_types;

CREATE VIEW pub_content_entries WITH (security_barrier = true) AS
SELECT e.store_id, e.id, e.type_id, t.handle AS type_handle, e.position, e.field_values, e.created_at
FROM content_entries e
JOIN content_types t ON t.store_id = e.store_id AND t.id = e.type_id
WHERE e.status = 'active';

CREATE VIEW pub_content_pages WITH (security_barrier = true) AS
SELECT store_id, id, handle, title_ar, title_en, body_ar, body_en, template
FROM content_pages
WHERE status = 'active';

REVOKE ALL ON pub_stores_profile, pub_catalog_products, pub_catalog_variants, pub_catalog_product_images,
  pub_catalog_collection_products, pub_catalog_collections, pub_content_types, pub_content_entries,
  pub_content_pages FROM PUBLIC, arabfy_app, arabfy_platform, arabfy_render;
GRANT SELECT ON pub_stores_profile, pub_catalog_products, pub_catalog_variants, pub_catalog_product_images,
  pub_catalog_collection_products, pub_catalog_collections, pub_content_types, pub_content_entries,
  pub_content_pages TO arabfy_app, arabfy_render;
